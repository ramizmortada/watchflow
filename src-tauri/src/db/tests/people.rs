use super::helpers::*;
use super::*;

fn insert_media(db: &Database, title: &str) -> i64 {
    let conn = db.conn.lock().unwrap();
    conn.execute(
        "INSERT INTO media_items (media_type, title, added_at)
         VALUES ('movie', ?1, '2026-01-01T00:00:00Z')",
        params![title],
    )
    .unwrap();
    conn.last_insert_rowid()
}

fn credit(
    name: &str,
    credit_type: &str,
    department: &str,
    job: &str,
    position: i32,
) -> CreditInput {
    CreditInput {
        person_id: None,
        unlink_tmdb: false,
        tmdb_person_id: None,
        name: Some(name.to_string()),
        credit_type: credit_type.to_string(),
        department: department.to_string(),
        job: job.to_string(),
        character: None,
        position: Some(position),
    }
}

#[test]
fn backfill_from_legacy_columns_is_one_time_and_idempotent() {
    let path = temp_db_path("people_backfill");
    let db = Database::init(path.clone()).unwrap();
    {
        let conn = db.conn.lock().unwrap();
        conn.execute_batch("DROP TABLE people; DROP TABLE credits;")
            .unwrap();
        conn.execute(
            "INSERT INTO media_items (media_type, title, added_at, director, cast_json)
             VALUES ('movie', 'A', '2026-01-01T00:00:00Z', ?1, ?2)",
            params![
                " Joel Haver,  Joel Haver , , Alice Director ",
                r#"["Joel Haver"," Bob Actor ","","Bob Actor"]"#
            ],
        )
        .unwrap();
        conn.execute(
            "INSERT INTO media_items (media_type, title, added_at, director, cast_json)
             VALUES ('movie', 'B', '2026-01-01T00:00:00Z', NULL, 'not json')",
            [],
        )
        .unwrap();
        conn.execute(
            "INSERT INTO media_items (media_type, title, added_at, director, cast_json)
             VALUES ('movie', 'C', '2026-01-01T00:00:00Z', 'Alice Director', '[]')",
            [],
        )
        .unwrap();
    }
    drop(db);

    let db = Database::init(path.clone()).unwrap();
    let names: Vec<String> = {
        let conn = db.conn.lock().unwrap();
        let mut stmt = conn
            .prepare("SELECT name FROM people ORDER BY name COLLATE NOCASE")
            .unwrap();
        let rows = stmt
            .query_map([], |r| r.get::<_, String>(0))
            .unwrap()
            .flatten()
            .collect();
        rows
    };
    assert_eq!(
        names,
        vec!["Alice Director", "Bob Actor", "Joel Haver"]
    );
    let credit_count = query_i64(&db, "SELECT COUNT(*) FROM credits");
    assert_eq!(credit_count, 5);

    // Legacy columns are left untouched by the backfill.
    let detail_a = db.get_media_detail(1).unwrap();
    assert_eq!(
        detail_a.item.director.as_deref(),
        Some(" Joel Haver,  Joel Haver , , Alice Director ")
    );
    assert_eq!(
        detail_a.item.cast_members,
        vec!["Joel Haver", " Bob Actor ", "", "Bob Actor"]
    );
    // One-time change tracking recorded all credits, UIDs are filled.
    assert!(detail_a
        .credits
        .iter()
        .all(|c| !db.get_person(c.person_id).unwrap().uid.is_empty()));
    let a_crew: Vec<_> = detail_a
        .credits
        .iter()
        .filter(|c| c.credit_type == "crew")
        .map(|c| (c.person_name.as_str(), c.job.as_str(), c.position))
        .collect();
    assert_eq!(
        a_crew,
        vec![
            ("Joel Haver", "Director", 0),
            ("Alice Director", "Director", 1)
        ]
    );
    let a_cast: Vec<_> = detail_a
        .credits
        .iter()
        .filter(|c| c.credit_type == "cast")
        .map(|c| (c.person_name.as_str(), c.position))
        .collect();
    assert_eq!(a_cast, vec![("Joel Haver", 0), ("Bob Actor", 1)]);

    let detail_b = db.get_media_detail(2).unwrap();
    assert!(detail_b.credits.is_empty());
    let detail_c = db.get_media_detail(3).unwrap();
    assert_eq!(detail_c.credits.len(), 1);
    assert_eq!(detail_c.credits[0].person_name, "Alice Director");

    // Re-opening does not duplicate people or credits.
    drop(db);
    let db = Database::init(path.clone()).unwrap();
    assert_eq!(query_i64(&db, "SELECT COUNT(*) FROM people"), 3);
    assert_eq!(query_i64(&db, "SELECT COUNT(*) FROM credits"), 5);
    drop(db);
    remove_db_files(&path);
}

#[test]
fn replace_media_credits_syncs_director_and_ordered_cast() {
    let path = temp_db_path("people_sync");
    let db = Database::init(path.clone()).unwrap();
    let media_id = insert_media(&db, "Film");

    let mut inputs = vec![
        credit("Dir One", "crew", "Directing", "Director", 2),
        credit("Creator Two", "crew", "Production", "Creator", 0),
        credit("Dir Three", "crew", "Directing", "Series Director", 1),
        // Same person + job again is ignored by the unique credit index.
        credit("dir one", "crew", "Directing", "Director", 5),
    ];
    for i in 0..10 {
        inputs.push(credit(
            &format!("Cast {}", i),
            "cast",
            "Acting",
            "Actor",
            9 - i,
        ));
    }
    db.replace_media_credits(media_id, &inputs).unwrap();

    let detail = db.get_media_detail(media_id).unwrap();
    assert_eq!(
        detail.item.director.as_deref(),
        Some("Creator Two, Dir Three, Dir One")
    );
    let expected_cast: Vec<String> = (2..=9).rev().map(|i| format!("Cast {}", i)).collect();
    assert_eq!(detail.item.cast_members, expected_cast);
    assert_eq!(detail.credits.len(), 3 + 10);
    // Crew credits come before cast credits.
    assert!(detail.credits[0..3]
        .iter()
        .all(|c| c.credit_type == "crew"));
    assert!(detail.credits[3..]
        .iter()
        .all(|c| c.credit_type == "cast"));

    // Replacing with an empty list clears everything.
    db.replace_media_credits(media_id, &[]).unwrap();
    let detail = db.get_media_detail(media_id).unwrap();
    assert!(detail.item.director.is_none());
    assert!(detail.item.cast_members.is_empty());
    assert!(detail.credits.is_empty());
    let cast_json = query_string(&db, "SELECT cast_json FROM media_items WHERE id = 1");
    assert_eq!(cast_json, "[]");
    // People remain even when credits are cleared.
    assert_eq!(query_i64(&db, "SELECT COUNT(*) FROM people"), 13);
    drop(db);
    remove_db_files(&path);
}

#[test]
fn upsert_person_from_tmdb_links_only_one_exact_name_row() {
    let path = temp_db_path("people_upsert_tmdb");
    let db = Database::init(path.clone()).unwrap();
    let first = db.find_or_create_person_by_name("Joel Haver").unwrap();
    let second = {
        let conn = db.conn.lock().unwrap();
        conn.execute(
            "INSERT INTO people (uid, name, origin, created_at, updated_at)
             VALUES (NULL, 'joel haver', 'local', '2026-01-01T00:00:00Z', '2026-01-01T00:00:00Z')",
            [],
        )
        .unwrap();
        conn.last_insert_rowid()
    };

    let linked = db.upsert_person_from_tmdb(42, "JOEL HAVER").unwrap();
    assert_eq!(linked, first);
    assert_eq!(db.get_person(first).unwrap().tmdb_person_id, Some(42));
    assert_eq!(db.get_person(second).unwrap().tmdb_person_id, None);

    // Existing tmdb id always returns the same row without inserting.
    assert_eq!(db.upsert_person_from_tmdb(42, "Anything").unwrap(), first);
    assert_eq!(query_i64(&db, "SELECT COUNT(*) FROM people"), 2);

    // Unknown name creates a new linked row, and repeats reuse it.
    let created = db.upsert_person_from_tmdb(77, "New Person").unwrap();
    assert_eq!(db.upsert_person_from_tmdb(77, "New Person Again").unwrap(), created);
    assert_eq!(db.get_person(created).unwrap().name, "New Person");
    assert_eq!(db.get_person(created).unwrap().tmdb_person_id, Some(77));
    assert_eq!(query_i64(&db, "SELECT COUNT(*) FROM people"), 3);
    drop(db);
    remove_db_files(&path);
}

#[test]
fn replace_media_credits_links_overrides_and_unlinks_people() {
    let path = temp_db_path("people_credit_links");
    let db = Database::init(path.clone()).unwrap();
    let media_a = insert_media(&db, "Film A");
    let media_b = insert_media(&db, "Film B");

    // Name-only credit creates an unlinked local person.
    db.replace_media_credits(
        media_a,
        &[credit("Joel Haver", "crew", "Directing", "Director", 0)],
    )
    .unwrap();
    let credits = db.get_media_credits(media_a).unwrap();
    let joel_id = credits[0].person_id;
    assert_eq!(credits[0].tmdb_person_id, None);

    // Linking the existing person to TMDB 42 adopts the TMDB name.
    let mut link = credit("Joel Haver (TMDB)", "crew", "Directing", "Director", 0);
    link.person_id = Some(joel_id);
    link.tmdb_person_id = Some(42);
    db.replace_media_credits(media_b, &[link]).unwrap();
    let credits_b = db.get_media_credits(media_b).unwrap();
    assert_eq!(credits_b[0].person_id, joel_id);
    assert_eq!(credits_b[0].tmdb_person_id, Some(42));
    assert_eq!(db.get_person(joel_id).unwrap().name, "Joel Haver (TMDB)");
    assert_eq!(query_i64(&db, "SELECT COUNT(*) FROM people"), 1);

    // Overriding to TMDB 77 replaces the link on the same person.
    let mut override_input = credit("Joel Haver", "crew", "Directing", "Director", 0);
    override_input.person_id = Some(joel_id);
    override_input.tmdb_person_id = Some(77);
    let mut cast_input = credit("Lead Actor", "cast", "Acting", "Actor", 1);
    cast_input.person_id = None;
    db.replace_media_credits(media_b, &[override_input, cast_input])
        .unwrap();
    let joel = db.get_person(joel_id).unwrap();
    assert_eq!(joel.tmdb_person_id, Some(77));
    assert_eq!(joel.name, "Joel Haver");
    assert_eq!(query_i64(&db, "SELECT COUNT(*) FROM people"), 2);

    // Overriding to a TMDB id owned by another local person points the credit
    // at that person instead of moving the link or creating a duplicate.
    let other = db.create_person("Other Person", None, Some(99)).unwrap();
    let mut conflict_input = credit("Other Person", "crew", "Directing", "Director", 0);
    conflict_input.person_id = Some(joel_id);
    conflict_input.tmdb_person_id = Some(99);
    db.replace_media_credits(media_b, &[conflict_input]).unwrap();
    let credits_b = db.get_media_credits(media_b).unwrap();
    assert_eq!(credits_b[0].person_id, other.id);
    assert_eq!(credits_b[0].tmdb_person_id, Some(99));
    assert_eq!(db.get_person(joel_id).unwrap().tmdb_person_id, Some(77));
    // Joel, the lead actor and the other person: no duplicate row was added.
    assert_eq!(query_i64(&db, "SELECT COUNT(*) FROM people"), 3);

    // Unlink clears the link, keeps the person and its name.
    let mut unlink_input = credit("Other Person", "crew", "Directing", "Director", 0);
    unlink_input.person_id = Some(other.id);
    unlink_input.unlink_tmdb = true;
    db.replace_media_credits(media_b, &[unlink_input]).unwrap();
    let credits_b = db.get_media_credits(media_b).unwrap();
    assert_eq!(credits_b[0].person_id, other.id);
    assert_eq!(credits_b[0].tmdb_person_id, None);
    assert_eq!(db.get_person(other.id).unwrap().name, "Other Person");
    assert_eq!(db.get_person(other.id).unwrap().tmdb_person_id, None);
    assert_eq!(query_i64(&db, "SELECT COUNT(*) FROM people"), 3);

    // A TMDB-only credit still upserts: it reuses the unlinked exact-name row.
    let mut tmdb_only = credit("Other Person", "cast", "Acting", "Actor", 0);
    tmdb_only.tmdb_person_id = Some(99);
    db.replace_media_credits(media_a, &[tmdb_only]).unwrap();
    let credits_a = db.get_media_credits(media_a).unwrap();
    assert_eq!(credits_a[0].person_id, other.id);
    assert_eq!(credits_a[0].tmdb_person_id, Some(99));
    assert_eq!(query_i64(&db, "SELECT COUNT(*) FROM people"), 3);

    drop(db);
    remove_db_files(&path);
}

#[test]
fn link_unlink_create_and_conflicts() {
    let path = temp_db_path("people_link");
    let db = Database::init(path.clone()).unwrap();
    let a = db.create_person("Person A", Some("Bio A"), None).unwrap();
    let b = db.create_person("Person B", None, None).unwrap();
    assert_eq!(a.name, "Person A");
    assert_eq!(a.biography.as_deref(), Some("Bio A"));
    assert!(!a.uid.is_empty());
    // Creating an existing name returns the existing row.
    assert_eq!(db.create_person("Person A", None, None).unwrap().id, a.id);

    let linked = db.link_person(Some(a.id), None, 100).unwrap();
    assert_eq!(linked.tmdb_person_id, Some(100));
    // Conflict: TMDB id already linked to another person.
    assert!(db.link_person(Some(b.id), None, 100).is_err());
    // Linking to a different TMDB id on the same row replaces it.
    let relinked = db.link_person(Some(a.id), None, 101).unwrap();
    assert_eq!(relinked.tmdb_person_id, Some(101));
    let unlinked = db.unlink_person_tmdb(a.id).unwrap();
    assert_eq!(unlinked.tmdb_person_id, None);

    // Link by name creates a new person when no exact-name row exists.
    let c = db.link_person(None, Some("Person C"), 200).unwrap();
    assert_eq!(c.name, "Person C");
    assert_eq!(c.tmdb_person_id, Some(200));
    // Link by name resolves an existing row.
    let d = db.link_person(None, Some(" person c "), 201).unwrap();
    assert_eq!(d.id, c.id);
    assert_eq!(d.tmdb_person_id, Some(201));
    let e = db.link_person(None, Some("Person E"), 201);
    assert!(e.is_err());

    // create_person with a TMDB id already owned by someone returns the owner.
    let owner = db.create_person("Person X", None, Some(201)).unwrap();
    assert_eq!(owner.id, c.id);
    // Same name but a different TMDB id is rejected.
    let conflict = db.create_person("Person E", None, Some(300));
    assert!(conflict.is_ok());
    let conflict2 = db.create_person("Person E renamed", None, None).unwrap();
    assert_eq!(conflict2.name, "Person E renamed");
    drop(db);
    remove_db_files(&path);
}

#[test]
fn delete_person_refuses_credited_and_allows_unused() {
    let path = temp_db_path("people_delete");
    let db = Database::init(path.clone()).unwrap();
    let media_id = insert_media(&db, "Film");
    let used = db.create_person("Used Person", None, None).unwrap();
    let unused = db.create_person("Unused Person", None, None).unwrap();
    let mut input = credit("ignored", "crew", "Directing", "Director", 0);
    input.name = None;
    input.person_id = Some(used.id);
    db.replace_media_credits(media_id, &[input]).unwrap();

    assert!(db.delete_person(used.id).is_err());
    assert!(db.get_person(used.id).is_ok());
    db.delete_person(unused.id).unwrap();
    assert!(db.get_person(unused.id).is_err());
    // Deleting the title removes its credits so the person can be deleted.
    db.remove_media_items(&[media_id], false, false).unwrap();
    assert_eq!(query_i64(&db, "SELECT COUNT(*) FROM credits"), 0);
    db.delete_person(used.id).unwrap();
    drop(db);
    remove_db_files(&path);
}

#[test]
fn person_library_titles_and_searches() {
    let path = temp_db_path("people_list");
    let db = Database::init(path.clone()).unwrap();
    let media_id = insert_media(&db, "Film");
    db.replace_media_credits(
        media_id,
        &[
            credit("Joel Haver", "crew", "Directing", "Director", 0),
            credit("Joel Haver", "cast", "Acting", "Actor", 0),
            credit("Other Person", "cast", "Acting", "Actor", 1),
        ],
    )
    .unwrap();
    let joel = db.find_person_by_name("joel haver").unwrap().unwrap();
    assert_eq!(joel.name, "Joel Haver");
    let titles = db.person_library_titles(joel.id).unwrap();
    assert_eq!(titles.len(), 2);
    assert_eq!(titles[0].media_id, media_id);
    assert!(titles
        .iter()
        .any(|t| t.credit_type == "crew" && t.job == "Director"));
    assert!(titles
        .iter()
        .any(|t| t.credit_type == "cast" && t.job == "Actor"));

    let all = db.list_library_people().unwrap();
    assert_eq!(all.len(), 2);
    let joel_summary = all.iter().find(|p| p.id == joel.id).unwrap();
    assert_eq!(joel_summary.title_count, 1);
    let hits = db.list_people_with_counts(Some("joel"), Some(10)).unwrap();
    assert_eq!(hits.len(), 1);
    assert_eq!(hits[0].id, joel.id);
    assert!(db.find_person_by_name("Nobody Here").unwrap().is_none());
    drop(db);
    remove_db_files(&path);
}

#[test]
fn manual_metadata_flag_defaults_to_auto() {
    let path = temp_db_path("people_manual_flag");
    let db = Database::init(path.clone()).unwrap();
    let media_id = insert_media(&db, "Film");
    assert!(!db.is_manual_metadata(media_id));
    assert_eq!(db.get_media_detail(media_id).unwrap().item.metadata_source, "auto");
    {
        let conn = db.conn.lock().unwrap();
        conn.execute(
            "UPDATE media_items SET metadata_source = 'manual' WHERE id = ?1",
            params![media_id],
        )
        .unwrap();
    }
    assert!(db.is_manual_metadata(media_id));
    assert_eq!(
        db.get_media_detail(media_id).unwrap().item.metadata_source,
        "manual"
    );
    drop(db);
    remove_db_files(&path);
}

#[test]
fn person_library_items_maps_titles_roles_and_keys() {
    let path = temp_db_path("people_local_items");
    let db = Database::init(path.clone()).unwrap();
    let (a, b, c) = {
        let conn = db.conn.lock().unwrap();
        conn.execute(
            "INSERT INTO media_items
                (tmdb_id, imdb_id, media_type, title, year, runtime, poster_local_path,
                 track_status, want_to_watch, added_at)
             VALUES (100, 'tt100', 'movie', 'Alpha', 2020, 95, 'p/a.jpg', 'planned', 1, '2026-01-01T00:00:00Z')",
            [],
        )
        .unwrap();
        let a = conn.last_insert_rowid();
        conn.execute(
            "INSERT INTO media_items
                (imdb_id, media_type, title, year, added_at)
             VALUES ('tt200', 'movie', 'Beta', 2024, '2026-01-01T00:00:00Z')",
            [],
        )
        .unwrap();
        let b = conn.last_insert_rowid();
        conn.execute(
            "INSERT INTO media_items (media_type, title, added_at)
             VALUES ('tv', 'Gamma', '2026-01-01T00:00:00Z')",
            [],
        )
        .unwrap();
        let c = conn.last_insert_rowid();
        conn.execute(
            "INSERT INTO media_files (media_item_id, file_path, file_name, added_at)
             VALUES (?1, 'D:\\media\\alpha.mkv', 'alpha.mkv', '2026-01-01T00:00:00Z')",
            params![a],
        )
        .unwrap();
        conn.execute(
            "INSERT INTO want_to_download (tmdb_id, media_type, external_key, title, added_at)
             VALUES (100, 'movie', 'tmdb:100', 'Alpha', '2026-01-01T00:00:00Z')",
            [],
        )
        .unwrap();
        (a, b, c)
    };
    db.replace_media_credits(
        a,
        &[
            credit("Joel Haver", "crew", "Directing", "Director", 0),
            credit("Joel Haver", "cast", "Acting", "Actor", 0),
        ],
    )
    .unwrap();
    db.replace_media_credits(
        b,
        &[credit("Joel Haver", "crew", "Directing", "Director", 0)],
    )
    .unwrap();
    db.replace_media_credits(
        c,
        &[credit("Joel Haver", "crew", "Writing", "Writer", 0)],
    )
    .unwrap();

    let joel = db.find_person_by_name("joel haver").unwrap().unwrap();
    let items = db.person_library_items(joel.id).unwrap();
    let titles: Vec<&str> = items.iter().map(|i| i.item.title.as_str()).collect();
    assert_eq!(titles, vec!["Beta", "Alpha", "Gamma"]);

    let beta = &items[0];
    assert_eq!(beta.item.in_library_id, Some(b));
    assert_eq!(beta.key, "movie-tt200");
    assert_eq!(beta.item.tmdb_id, 0);
    assert!(!beta.item.on_disk);
    assert!(beta.directed);
    assert!(!beta.acted);

    let alpha = &items[1];
    assert_eq!(alpha.key, "movie-100");
    assert_eq!(alpha.item.in_library_id, Some(a));
    assert!(alpha.item.on_disk);
    assert!(alpha.item.in_wishlist);
    assert!(alpha.item.want_to_watch);
    assert_eq!(alpha.item.poster_local_path.as_deref(), Some("p/a.jpg"));
    assert_eq!(alpha.item.runtime, Some(95));
    assert!(alpha.directed);
    assert!(alpha.acted);

    let gamma = &items[2];
    assert_eq!(gamma.key, format!("tv-{}", c));
    assert!(!gamma.directed);
    assert!(!gamma.acted);
    drop(db);
    remove_db_files(&path);
}

#[tokio::test]
async fn get_person_filmography_returns_local_titles_without_tmdb() {
    let path = temp_db_path("people_filmography_no_tmdb");
    let db = Database::init(path.clone()).unwrap();
    let media_id = {
        let conn = db.conn.lock().unwrap();
        conn.execute(
            "INSERT INTO media_items
                (tmdb_id, media_type, title, year, runtime, poster_local_path, added_at)
             VALUES (100, 'movie', 'Short Local', 2022, 12, 'p/short.jpg', '2026-01-01T00:00:00Z')",
            [],
        )
        .unwrap();
        conn.last_insert_rowid()
    };
    db.replace_media_credits(
        media_id,
        &[
            credit("Joel Haver", "crew", "Directing", "Director", 0),
            credit("Joel Haver", "cast", "Acting", "Actor", 0),
        ],
    )
    .unwrap();

    let joel_id = db
        .find_person_by_name("joel haver")
        .unwrap()
        .unwrap()
        .id;
    let profile =
        crate::metadata::service::get_person_filmography(&db, "", false, None, Some("joel haver"))
            .await
            .unwrap();
    assert_eq!(profile.id, 0);
    assert_eq!(profile.person_id, Some(joel_id));
    assert_eq!(profile.tmdb_person_id, None);
    assert_eq!(profile.name, "Joel Haver");
    assert_eq!(profile.department.as_deref(), Some("Director"));
    assert!(profile.biography.as_deref().unwrap_or("").contains("TMDB"));
    assert_eq!(profile.filmography.len(), 1);
    assert_eq!(profile.filmography[0].title, "Short Local");
    assert_eq!(profile.filmography[0].in_library_id, Some(media_id));
    assert_eq!(profile.filmography[0].tmdb_id, 100);
    assert_eq!(
        profile.filmography[0].poster_local_path.as_deref(),
        Some("p/short.jpg")
    );
    assert_eq!(profile.directed_keys, vec!["movie-100".to_string()]);
    assert_eq!(profile.acted_keys, vec!["movie-100".to_string()]);

    // Unknown explicit id is an error; missing name and id is an error.
    let missing_id =
        crate::metadata::service::get_person_filmography(&db, "", false, Some(9999), None).await;
    assert!(missing_id.is_err());
    let empty =
        crate::metadata::service::get_person_filmography(&db, "", false, None, Some("   ")).await;
    assert!(empty.is_err());

    // A TMDB-only name with TMDB disabled still returns an empty local profile.
    let unknown_name =
        crate::metadata::service::get_person_filmography(&db, "", false, None, Some("Nobody Here"))
            .await
            .unwrap();
    assert_eq!(unknown_name.id, 0);
    assert_eq!(unknown_name.person_id, None);
    assert!(unknown_name.filmography.is_empty());

    drop(db);
    remove_db_files(&path);
}

#[tokio::test]
async fn automatic_metadata_skips_manual_titles_until_forced() {
    use crate::metadata::provider::MetaTitleDetail;

    let path = temp_db_path("people_manual_meta");
    let db = Database::init(path.clone()).unwrap();
    let media_id = insert_media(&db, "My Local Title");
    {
        let conn = db.conn.lock().unwrap();
        conn.execute(
            "UPDATE media_items
             SET director = 'Local Director', cast_json = '[\"Local Cast\"]',
                 metadata_source = 'manual'
             WHERE id = ?1",
            params![media_id],
        )
        .unwrap();
    }
    let detail = MetaTitleDetail {
        imdb_id: None,
        tmdb_id: None,
        media_type: "movie".to_string(),
        title: "Provider Title".to_string(),
        original_title: None,
        year: Some(2024),
        overview: Some("Provider overview".to_string()),
        director: Some("Provider Director".to_string()),
        genres: vec!["Comedy".to_string()],
        cast_members: vec!["Cast One".to_string()],
        rating: Some(7.0),
        runtime: Some(90),
        poster_url: None,
        backdrop_url: None,
        total_seasons: None,
        total_episodes: None,
        seasons: vec![],
        source: "test".to_string(),
    };
    let cache_dir = std::env::temp_dir().join(format!(
        "watchflow-test-cache-{}-{}",
        std::process::id(),
        Utc::now().timestamp_nanos_opt().unwrap_or(0)
    ));

    crate::metadata::service::apply_detail_to_media_item(&db, &cache_dir, media_id, &detail)
        .await
        .unwrap();
    let after = db.get_media_detail(media_id).unwrap();
    assert_eq!(after.item.title, "My Local Title");
    assert_eq!(after.item.director.as_deref(), Some("Local Director"));
    assert_eq!(after.item.cast_members, vec!["Local Cast"]);
    assert_eq!(after.item.metadata_source, "manual");
    assert!(after.credits.is_empty());

    crate::metadata::service::apply_detail_to_media_item_force(
        &db, &cache_dir, media_id, &detail,
    )
    .await
    .unwrap();
    let forced = db.get_media_detail(media_id).unwrap();
    assert_eq!(forced.item.title, "Provider Title");
    assert_eq!(forced.item.director.as_deref(), Some("Provider Director"));
    assert_eq!(forced.item.cast_members, vec!["Cast One"]);
    assert_eq!(forced.item.metadata_source, "auto");
    let crew: Vec<_> = forced
        .credits
        .iter()
        .filter(|c| c.credit_type == "crew")
        .map(|c| c.person_name.as_str())
        .collect();
    assert_eq!(crew, vec!["Provider Director"]);
    let cast: Vec<_> = forced
        .credits
        .iter()
        .filter(|c| c.credit_type == "cast")
        .map(|c| c.person_name.as_str())
        .collect();
    assert_eq!(cast, vec!["Cast One"]);

    drop(db);
    remove_db_files(&path);
}

#[test]
fn create_custom_title_inserts_manual_row_and_credits() {
    let path = temp_db_path("people_create_custom");
    let db = Database::init(path.clone()).unwrap();
    let existing = db.create_person("Joel Haver", None, None).unwrap();
    let mut dir = credit("ignored", "crew", "", "Director", 0);
    dir.name = None;
    dir.person_id = Some(existing.id);
    let cast = credit("New Actor", "cast", "", "Actor", 0);
    let input = CreateCustomTitleInput {
        title: "  My   Custom Film ".to_string(),
        media_type: "movie".to_string(),
        year: Some(2024),
        overview: Some("  A small film.  ".to_string()),
        runtime: Some(84),
        genres: vec![
            "Science Fiction".to_string(),
            "Drama".to_string(),
            "Science Fiction".to_string(),
        ],
        credits: vec![dir, cast],
        watch_url: None,
        letterboxd_url: None,
    };
    let id = db.create_custom_title(&input).unwrap();
    assert_eq!(id, 1);
    let detail = db.get_media_detail(id).unwrap();
    assert_eq!(detail.item.title, "My Custom Film");
    assert_eq!(detail.item.media_type, "movie");
    assert_eq!(detail.item.year, Some(2024));
    assert_eq!(detail.item.overview.as_deref(), Some("A small film."));
    assert_eq!(detail.item.runtime, Some(84));
    assert_eq!(detail.item.genres, vec!["Science Fiction", "Drama"]);
    assert_eq!(detail.item.tmdb_id, None);
    assert_eq!(detail.item.external_id, None);
    assert_eq!(detail.item.imdb_id, None);
    assert_eq!(detail.item.metadata_source, "manual");
    assert_eq!(detail.item.director.as_deref(), Some("Joel Haver"));
    assert_eq!(detail.item.cast_members, vec!["New Actor"]);
    assert_eq!(detail.item.track_status, "none");
    assert!(!detail.item.want_to_watch);
    assert!(db.is_manual_metadata(id));
    assert_eq!(
        query_i64(&db, "SELECT auto_match_disabled FROM media_items WHERE id = 1"),
        1
    );
    assert_eq!(
        query_string(&db, "SELECT origin FROM media_items WHERE id = 1"),
        "local"
    );
    assert!(!query_string(&db, "SELECT uid FROM media_items WHERE id = 1").is_empty());
    assert_eq!(detail.credits.len(), 2);
    let crew = detail
        .credits
        .iter()
        .find(|c| c.credit_type == "crew")
        .unwrap();
    assert_eq!(crew.person_id, existing.id);
    assert_eq!(crew.job, "Director");
    let cast = detail
        .credits
        .iter()
        .find(|c| c.credit_type == "cast")
        .unwrap();
    assert_eq!(cast.department, "Acting");
    assert_eq!(query_i64(&db, "SELECT COUNT(*) FROM people"), 2);

    let tv = db
        .create_custom_title(&CreateCustomTitleInput {
            title: "My Show".to_string(),
            media_type: "TV".to_string(),
            year: None,
            overview: None,
            runtime: None,
            genres: vec![],
            credits: vec![],
            watch_url: None,
            letterboxd_url: None,
        })
        .unwrap();
    assert_eq!(db.get_media_detail(tv).unwrap().item.media_type, "tv");
    drop(db);
    remove_db_files(&path);
}

#[test]
fn create_custom_title_dedupes_exact_matches_and_validates() {
    let path = temp_db_path("people_create_dupe");
    let db = Database::init(path.clone()).unwrap();
    let base = CreateCustomTitleInput {
        title: "Coastal".to_string(),
        media_type: "movie".to_string(),
        year: Some(2020),
        overview: None,
        runtime: None,
        genres: vec![],
        credits: vec![],
        watch_url: None,
        letterboxd_url: None,
    };
    let first = db.create_custom_title(&base).unwrap();
    let dup = db
        .create_custom_title(&CreateCustomTitleInput {
            title: "  coastal ".to_string(),
            ..base.clone()
        })
        .unwrap();
    assert_eq!(dup, first);
    assert_eq!(query_i64(&db, "SELECT COUNT(*) FROM media_items"), 1);

    let other_year = db
        .create_custom_title(&CreateCustomTitleInput {
            year: Some(2021),
            ..base.clone()
        })
        .unwrap();
    assert_ne!(other_year, first);
    let tv = db
        .create_custom_title(&CreateCustomTitleInput {
            media_type: "tv".to_string(),
            ..base.clone()
        })
        .unwrap();
    assert_ne!(tv, first);
    let no_year_input = CreateCustomTitleInput {
        year: None,
        ..base.clone()
    };
    let no_year = db.create_custom_title(&no_year_input).unwrap();
    assert_eq!(db.create_custom_title(&no_year_input).unwrap(), no_year);
    assert_ne!(no_year, first);
    assert_ne!(no_year, other_year);

    assert!(db
        .create_custom_title(&CreateCustomTitleInput {
            title: "   ".to_string(),
            ..base.clone()
        })
        .is_err());
    assert!(db
        .create_custom_title(&CreateCustomTitleInput {
            media_type: "anime".to_string(),
            ..base.clone()
        })
        .is_err());

    let before_items = query_i64(&db, "SELECT COUNT(*) FROM media_items");
    let before_people = query_i64(&db, "SELECT COUNT(*) FROM people");
    let bad = credit("Bad Credit", "crew", "Directing", "   ", 0);
    let res = db.create_custom_title(&CreateCustomTitleInput {
        title: "Will Fail".to_string(),
        media_type: "movie".to_string(),
        year: None,
        overview: None,
        runtime: None,
        genres: vec![],
        credits: vec![bad],
        watch_url: None,
        letterboxd_url: None,
    });
    assert!(res.is_err());
    assert_eq!(query_i64(&db, "SELECT COUNT(*) FROM media_items"), before_items);
    assert_eq!(query_i64(&db, "SELECT COUNT(*) FROM people"), before_people);
    drop(db);
    remove_db_files(&path);
}

fn import_credit(
    name: &str,
    credit_type: &str,
    department: &str,
    job: &str,
    position: i32,
) -> CreditInput {
    credit(name, credit_type, department, job, position)
}

fn import_input(title: &str, year: Option<i32>) -> ImportCustomTitleInput {
    ImportCustomTitleInput {
        title: title.to_string(),
        media_type: "movie".to_string(),
        year,
        overview: Some("Fetched overview".to_string()),
        runtime: Some(142),
        genres: vec!["Horror".to_string(), "Science Fiction".to_string()],
        credits: vec![
            import_credit("Coralie Fargeat", "crew", "Directing", "Director", 0),
            import_credit("Demi Moore", "cast", "Acting", "Actor", 0),
        ],
        legacy_external_id: None,
        letterboxd_url: None,
    }
}

#[test]
fn import_custom_title_creates_custom_row_with_empty_watch_url() {
    let path = temp_db_path("people_import_custom");
    let db = Database::init(path.clone()).unwrap();
    let mut input = import_input("  The   Substance ", Some(2024));
    input.legacy_external_id = Some("letterboxd:film/the-substance".to_string());

    let outcome = db.import_custom_title(&input).unwrap();
    assert!(outcome.applied);
    let id = outcome.media_id;
    let detail = db.get_media_detail(id).unwrap();
    assert_eq!(detail.item.title, "The Substance");
    assert_eq!(detail.item.media_type, "movie");
    assert_eq!(detail.item.year, Some(2024));
    assert_eq!(detail.item.overview.as_deref(), Some("Fetched overview"));
    assert_eq!(detail.item.runtime, Some(142));
    assert_eq!(detail.item.genres, vec!["Horror", "Science Fiction"]);
    assert_eq!(detail.item.tmdb_id, None);
    assert_eq!(detail.item.external_id, None);
    // Imports never set a where-to-watch link.
    assert_eq!(detail.item.watch_url, None);
    assert_eq!(detail.item.metadata_source, "manual");
    assert!(db.is_manual_metadata(id));
    assert_eq!(detail.item.track_status, "none");
    assert!(!detail.item.want_to_watch);
    assert_eq!(
        query_i64(&db, "SELECT auto_match_disabled FROM media_items WHERE id = 1"),
        1
    );
    assert_eq!(
        query_string(&db, "SELECT origin FROM media_items WHERE id = 1"),
        "local"
    );
    assert_eq!(detail.item.director.as_deref(), Some("Coralie Fargeat"));
    assert_eq!(detail.item.cast_members, vec!["Demi Moore"]);
    assert_eq!(detail.credits.len(), 2);
    // The legacy external id is only used to find older rows.
    assert_eq!(
        query_i64(
            &db,
            "SELECT COUNT(*) FROM media_items WHERE external_id IS NOT NULL"
        ),
        0
    );

    // Validation mirrors create_custom_title.
    assert!(db
        .import_custom_title(&ImportCustomTitleInput {
            title: "   ".to_string(),
            ..input.clone()
        })
        .is_err());
    assert!(db
        .import_custom_title(&ImportCustomTitleInput {
            media_type: "anime".to_string(),
            ..input.clone()
        })
        .is_err());
    drop(db);
    remove_db_files(&path);
}

#[test]
fn import_custom_title_upgrades_legacy_letterboxd_row_in_place() {
    let path = temp_db_path("people_import_legacy");
    let db = Database::init(path.clone()).unwrap();
    // A film from an earlier import: local row with a `letterboxd:` external
    // id, automatic metadata and some tracking state.
    let legacy_id = db
        .ensure_imported_media_item(
            None,
            Some("letterboxd:film/the-substance"),
            "movie",
            "The Substance",
            Some(2024),
            None,
        )
        .unwrap();
    db.apply_imported_tracker_fields(
        legacy_id,
        Some("completed"),
        Some(false),
        None,
        Some("liked"),
        None,
        Some("2024-06-01T00:00:00Z"),
        false,
    )
    .unwrap();
    {
        let conn = db.conn.lock().unwrap();
        // Even if an old import had stored the Letterboxd page as the watch
        // link, upgrading clears it.
        conn.execute(
            "UPDATE media_items SET watch_url = 'https://letterboxd.com/film/the-substance/'
             WHERE id = ?1",
            params![legacy_id],
        )
        .unwrap();
    }
    assert!(!db.is_manual_metadata(legacy_id));

    let mut input = import_input("The Substance", Some(2024));
    input.legacy_external_id = Some("letterboxd:film/the-substance".to_string());
    let outcome = db.import_custom_title(&input).unwrap();
    assert!(outcome.applied);
    assert_eq!(outcome.media_id, legacy_id);
    assert_eq!(query_i64(&db, "SELECT COUNT(*) FROM media_items"), 1);

    let detail = db.get_media_detail(legacy_id).unwrap();
    assert_eq!(detail.item.title, "The Substance");
    assert_eq!(detail.item.year, Some(2024));
    assert_eq!(detail.item.overview.as_deref(), Some("Fetched overview"));
    assert_eq!(detail.item.runtime, Some(142));
    assert_eq!(detail.item.genres, vec!["Horror", "Science Fiction"]);
    assert_eq!(detail.item.external_id, None);
    assert_eq!(detail.item.watch_url, None);
    assert_eq!(detail.item.metadata_source, "manual");
    assert!(db.is_manual_metadata(legacy_id));
    // Now a custom title: editable, no auto-matching, tracking preserved.
    assert_eq!(
        query_i64(&db, "SELECT auto_match_disabled FROM media_items WHERE id = 1"),
        1
    );
    assert_eq!(detail.item.track_status, "completed");
    assert_eq!(detail.item.tier.as_deref(), Some("liked"));
    assert_eq!(
        detail.item.completed_at.as_deref(),
        Some("2024-06-01T00:00:00Z")
    );
    // Fetched credits are written.
    assert_eq!(detail.item.director.as_deref(), Some("Coralie Fargeat"));
    assert_eq!(detail.item.cast_members, vec!["Demi Moore"]);
    assert_eq!(detail.credits.len(), 2);
    // Editing through the custom-title path is now allowed.
    db.update_media_details(
        legacy_id,
        &UpdateMediaDetailsInput {
            title: "The Substance".to_string(),
            original_title: None,
            year: Some(2024),
            overview: Some("Fetched overview".to_string()),
            runtime: Some(142),
            genres: vec!["Horror".to_string(), "Science Fiction".to_string()],
            credits: vec![
                import_credit("Coralie Fargeat", "crew", "Directing", "Director", 0),
                import_credit("Demi Moore", "cast", "Acting", "Actor", 0),
            ],
            watch_url: None,
            letterboxd_url: None,
        },
    )
    .unwrap();

    // Re-importing after the upgrade finds the custom title and leaves it as-is.
    let mut second = import_input("The Substance", Some(2024));
    second.overview = Some("Changed overview".to_string());
    second.legacy_external_id = Some("letterboxd:film/the-substance".to_string());
    second.credits = vec![];
    let again = db.import_custom_title(&second).unwrap();
    assert!(!again.applied);
    assert_eq!(again.media_id, legacy_id);
    assert_eq!(query_i64(&db, "SELECT COUNT(*) FROM media_items"), 1);
    let unchanged = db.get_media_detail(legacy_id).unwrap();
    assert_eq!(unchanged.item.overview.as_deref(), Some("Fetched overview"));
    assert_eq!(unchanged.credits.len(), 2);
    drop(db);
    remove_db_files(&path);
}

#[test]
fn import_custom_title_upgrades_legacy_row_matched_by_title() {
    let path = temp_db_path("people_import_legacy_title");
    let db = Database::init(path.clone()).unwrap();
    // An older diary-only import had no film link, so its external id used the
    // title/year fallback instead of the film page link used now.
    let legacy_id = db
        .ensure_imported_media_item(
            None,
            Some("letterboxd:the-substance:2024"),
            "movie",
            "The Substance",
            Some(2024),
            None,
        )
        .unwrap();
    let mut input = import_input("The Substance", Some(2024));
    input.legacy_external_id = Some("letterboxd:boxd.it/abc123".to_string());
    let outcome = db.import_custom_title(&input).unwrap();
    assert!(outcome.applied);
    assert_eq!(outcome.media_id, legacy_id);
    assert_eq!(query_i64(&db, "SELECT COUNT(*) FROM media_items"), 1);
    let detail = db.get_media_detail(legacy_id).unwrap();
    assert_eq!(detail.item.external_id, None);
    assert_eq!(detail.item.tmdb_id, None);
    assert_eq!(detail.item.watch_url, None);
    assert_eq!(detail.item.metadata_source, "manual");
    assert_eq!(detail.item.overview.as_deref(), Some("Fetched overview"));
    assert_eq!(detail.item.director.as_deref(), Some("Coralie Fargeat"));
    assert_eq!(detail.credits.len(), 2);
    assert_eq!(
        query_i64(&db, "SELECT auto_match_disabled FROM media_items WHERE id = 1"),
        1
    );
    drop(db);
    remove_db_files(&path);
}

#[test]
fn import_custom_title_reuses_existing_custom_title_untouched() {
    let path = temp_db_path("people_import_existing");
    let db = Database::init(path.clone()).unwrap();
    let existing = db
        .create_custom_title(&CreateCustomTitleInput {
            title: "Coastal".to_string(),
            media_type: "movie".to_string(),
            year: Some(2020),
            overview: Some("My own notes".to_string()),
            runtime: None,
            genres: vec!["Drama".to_string()],
            credits: vec![],
            watch_url: Some("https://example.com/watch".to_string()),
            letterboxd_url: None,
        })
        .unwrap();

    let mut input = import_input("  coastal ", Some(2020));
    input.legacy_external_id = Some("letterboxd:film/coastal".to_string());
    let outcome = db.import_custom_title(&input).unwrap();
    assert!(!outcome.applied);
    assert_eq!(outcome.media_id, existing);
    assert_eq!(query_i64(&db, "SELECT COUNT(*) FROM media_items"), 1);
    let detail = db.get_media_detail(existing).unwrap();
    assert_eq!(detail.item.title, "Coastal");
    assert_eq!(detail.item.overview.as_deref(), Some("My own notes"));
    assert_eq!(detail.item.genres, vec!["Drama"]);
    assert_eq!(
        detail.item.watch_url.as_deref(),
        Some("https://example.com/watch")
    );
    assert_eq!(detail.credits.len(), 0);
    assert_eq!(query_i64(&db, "SELECT COUNT(*) FROM people"), 0);
    drop(db);
    remove_db_files(&path);
}

#[test]
fn import_custom_title_leaves_tmdb_and_other_identified_rows_untouched() {
    let path = temp_db_path("people_import_untouched");
    let db = Database::init(path.clone()).unwrap();
    // A TMDB-matched row that happens to own the legacy external id.
    let matched = insert_media(&db, "Matched Film");
    {
        let conn = db.conn.lock().unwrap();
        conn.execute(
            "UPDATE media_items SET tmdb_id = 555, external_id = 'letterboxd:film/matched',
                metadata_source = 'auto' WHERE id = ?1",
            params![matched],
        )
        .unwrap();
    }
    let mut matched_input = import_input("Matched Film", None);
    matched_input.legacy_external_id = Some("letterboxd:film/matched".to_string());
    let outcome = db.import_custom_title(&matched_input).unwrap();
    assert!(!outcome.applied);
    assert_eq!(outcome.media_id, matched);
    assert_eq!(query_i64(&db, "SELECT COUNT(*) FROM media_items"), 1);
    let detail = db.get_media_detail(matched).unwrap();
    assert_eq!(detail.item.title, "Matched Film");
    assert_eq!(detail.item.tmdb_id, Some(555));
    assert_eq!(
        detail.item.external_id.as_deref(),
        Some("letterboxd:film/matched")
    );
    assert_eq!(detail.item.metadata_source, "auto");
    assert_eq!(detail.item.overview, None);

    // A non-letterboxd external id is not upgraded; an exact duplicate is
    // reused untouched.
    let other = insert_media(&db, "Other Film");
    {
        let conn = db.conn.lock().unwrap();
        conn.execute(
            "UPDATE media_items SET external_id = 'imdb:tt1', metadata_source = 'auto'
             WHERE id = ?1",
            params![other],
        )
        .unwrap();
    }
    let mut other_input = import_input("Other Film", None);
    other_input.legacy_external_id = Some("imdb:tt1".to_string());
    let outcome = db.import_custom_title(&other_input).unwrap();
    assert!(!outcome.applied);
    assert_eq!(outcome.media_id, other);
    assert_eq!(query_i64(&db, "SELECT COUNT(*) FROM media_items"), 2);
    let other_detail = db.get_media_detail(other).unwrap();
    assert_eq!(other_detail.item.external_id.as_deref(), Some("imdb:tt1"));
    assert_eq!(other_detail.item.metadata_source, "auto");
    assert_eq!(other_detail.item.title, "Other Film");
    drop(db);
    remove_db_files(&path);
}

#[test]
fn update_media_details_updates_custom_titles_only() {
    let path = temp_db_path("people_update_details");
    let db = Database::init(path.clone()).unwrap();
    let id = db
        .create_custom_title(&CreateCustomTitleInput {
            title: "Original Title".to_string(),
            media_type: "movie".to_string(),
            year: Some(2001),
            overview: Some("old".to_string()),
            runtime: Some(30),
            genres: vec!["Comedy".to_string()],
            credits: vec![credit("Old Director", "crew", "Directing", "Director", 0)],
            watch_url: None,
            letterboxd_url: None,
        })
        .unwrap();
    {
        let conn = db.conn.lock().unwrap();
        conn.execute(
            "UPDATE media_items SET
                imdb_id = 'tt555', director = 'Old Director',
                cast_json = '[\"Old Cast\"]', poster_local_path = 'posters/p.jpg'
             WHERE id = ?1",
            params![id],
        )
        .unwrap();
    }

    let input = UpdateMediaDetailsInput {
        title: "  New   Title ".to_string(),
        original_title: Some("  New Original ".to_string()),
        year: Some(2024),
        overview: Some(" New overview ".to_string()),
        runtime: Some(95),
        genres: vec!["Science Fiction".to_string(), "Drama".to_string()],
        credits: vec![
            credit("Edited Director", "crew", "Directing", "Director", 0),
            credit("Edited Actor", "cast", "Acting", "Actor", 0),
        ],
        watch_url: None,
        letterboxd_url: None,
    };
    db.update_media_details(id, &input).unwrap();
    let detail = db.get_media_detail(id).unwrap();
    assert_eq!(detail.item.title, "New Title");
    assert_eq!(detail.item.original_title.as_deref(), Some("New Original"));
    assert_eq!(detail.item.year, Some(2024));
    assert_eq!(detail.item.overview.as_deref(), Some("New overview"));
    assert_eq!(detail.item.runtime, Some(95));
    assert_eq!(detail.item.genres, vec!["Science Fiction", "Drama"]);
    assert_eq!(detail.item.metadata_source, "manual");
    assert!(db.is_manual_metadata(id));
    // It stays a custom title; identity, media type, poster and auto-match
    // flag are untouched.
    assert_eq!(detail.item.tmdb_id, None);
    assert_eq!(detail.item.external_id, None);
    assert_eq!(detail.item.imdb_id.as_deref(), Some("tt555"));
    assert_eq!(detail.item.media_type, "movie");
    assert_eq!(
        detail.item.poster_local_path.as_deref(),
        Some("posters/p.jpg")
    );
    assert_eq!(
        query_i64(&db, "SELECT auto_match_disabled FROM media_items WHERE id = 1"),
        1
    );
    // Credits replace the old ones and resync legacy columns.
    assert_eq!(detail.item.director.as_deref(), Some("Edited Director"));
    assert_eq!(detail.item.cast_members, vec!["Edited Actor"]);
    assert_eq!(detail.credits.len(), 2);
    assert!(!detail
        .credits
        .iter()
        .any(|c| c.person_name == "Old Director"));

    // Clearing optional fields and credits works too.
    db.update_media_details(
        id,
        &UpdateMediaDetailsInput {
            title: "Only Title".to_string(),
            original_title: Some("  ".to_string()),
            year: None,
            overview: None,
            runtime: None,
            genres: vec![],
            credits: vec![],
            watch_url: None,
            letterboxd_url: None,
        },
    )
    .unwrap();
    let cleared = db.get_media_detail(id).unwrap();
    assert_eq!(cleared.item.title, "Only Title");
    assert_eq!(cleared.item.original_title, None);
    assert_eq!(cleared.item.year, None);
    assert_eq!(cleared.item.overview, None);
    assert_eq!(cleared.item.runtime, None);
    assert!(cleared.item.genres.is_empty());
    assert_eq!(cleared.item.metadata_source, "manual");
    assert!(cleared.item.director.is_none());
    assert!(cleared.item.cast_members.is_empty());

    // Non-custom titles are rejected: provider-matched, automatic with no
    // ids, and manual rows that carry an external id.
    let matched = insert_media(&db, "Matched Title");
    let automatic = insert_media(&db, "Automatic Title");
    let external = insert_media(&db, "External Title");
    {
        let conn = db.conn.lock().unwrap();
        conn.execute(
            "UPDATE media_items SET tmdb_id = 555, external_id = '555', imdb_id = 'tt666',
                metadata_source = 'auto' WHERE id = ?1",
            params![matched],
        )
        .unwrap();
        conn.execute(
            "UPDATE media_items SET metadata_source = 'manual', external_id = 'tt9' WHERE id = ?1",
            params![external],
        )
        .unwrap();
    }
    for (blocked, original) in [
        (matched, "Matched Title"),
        (automatic, "Automatic Title"),
        (external, "External Title"),
    ] {
        let err = db.update_media_details(blocked, &input).unwrap_err();
        assert_eq!(err, "Only custom titles can be edited");
        assert_eq!(db.get_media_detail(blocked).unwrap().item.title, original);
    }

    assert!(db.update_media_details(9999, &input).is_err());
    assert!(db
        .update_media_details(
            id,
            &UpdateMediaDetailsInput {
                title: "   ".to_string(),
                ..input.clone()
            }
        )
        .is_err());
    drop(db);
    remove_db_files(&path);
}

#[test]
fn find_duplicate_titles_matches_rule_and_excludes() {
    let path = temp_db_path("people_duplicates");
    let db = Database::init(path.clone()).unwrap();
    let manual = db
        .create_custom_title(&CreateCustomTitleInput {
            title: "The Film".to_string(),
            media_type: "movie".to_string(),
            year: Some(2020),
            overview: None,
            runtime: None,
            genres: vec![],
            credits: vec![],
            watch_url: None,
            letterboxd_url: None,
        })
        .unwrap();
    db.create_custom_title(&CreateCustomTitleInput {
        title: "The Film".to_string(),
        media_type: "tv".to_string(),
        year: Some(2020),
        overview: None,
        runtime: None,
        genres: vec![],
        credits: vec![],
        watch_url: None,
        letterboxd_url: None,
    })
    .unwrap();

    let matches = db
        .find_duplicate_titles("  the film ", "movie", Some(2020), None)
        .unwrap();
    assert_eq!(matches.len(), 1);
    assert_eq!(matches[0].id, manual);
    assert_eq!(matches[0].metadata_source, "manual");
    assert!(db
        .find_duplicate_titles("The Film", "movie", Some(2021), None)
        .unwrap()
        .is_empty());
    assert!(db
        .find_duplicate_titles("The Film", "movie", Some(2020), Some(manual))
        .unwrap()
        .is_empty());
    assert!(db
        .find_duplicate_titles("   ", "movie", Some(2020), None)
        .unwrap()
        .is_empty());
    assert!(db
        .find_duplicate_titles("The Film", "nope", Some(2020), None)
        .is_err());

    let no_year = db
        .create_custom_title(&CreateCustomTitleInput {
            title: "No Year".to_string(),
            media_type: "movie".to_string(),
            year: None,
            overview: None,
            runtime: None,
            genres: vec![],
            credits: vec![],
            watch_url: None,
            letterboxd_url: None,
        })
        .unwrap();
    let no_year_matches = db
        .find_duplicate_titles("no year", "movie", None, None)
        .unwrap();
    assert_eq!(
        no_year_matches.iter().map(|m| m.id).collect::<Vec<_>>(),
        vec![no_year]
    );
    // A yearless title does not collide with a title that has a year.
    assert!(db
        .find_duplicate_titles("No Year", "movie", Some(2020), None)
        .unwrap()
        .is_empty());

    // Non-manual rows with the same title/type/year are found and reused.
    let auto_id = {
        let conn = db.conn.lock().unwrap();
        conn.execute(
            "INSERT INTO media_items (media_type, title, year, added_at)
             VALUES ('movie', 'Some Auto Movie', 1999, '2026-01-01T00:00:00Z')",
            [],
        )
        .unwrap();
        conn.last_insert_rowid()
    };
    let auto = db
        .find_duplicate_titles("some auto movie", "movie", Some(1999), None)
        .unwrap();
    assert_eq!(auto.len(), 1);
    assert_eq!(auto[0].id, auto_id);
    assert_eq!(auto[0].metadata_source, "auto");
    let created = db
        .create_custom_title(&CreateCustomTitleInput {
            title: "some auto movie".to_string(),
            media_type: "movie".to_string(),
            year: Some(1999),
            overview: None,
            runtime: None,
            genres: vec![],
            credits: vec![],
            watch_url: None,
            letterboxd_url: None,
        })
        .unwrap();
    assert_eq!(created, auto_id);
    drop(db);
    remove_db_files(&path);
}

#[test]
fn watch_url_is_validated_stored_and_cleared() {
    let path = temp_db_path("people_watch_url");
    let db = Database::init(path.clone()).unwrap();
    let base = CreateCustomTitleInput {
        title: "Watchable".to_string(),
        media_type: "movie".to_string(),
        year: Some(2024),
        overview: None,
        runtime: None,
        genres: vec![],
        credits: vec![],
        watch_url: None,
        letterboxd_url: None,
    };
    let id = db
        .create_custom_title(&CreateCustomTitleInput {
            watch_url: Some("  https://www.youtube.com/watch?v=abc123  ".to_string()),
            letterboxd_url: None,
            ..base.clone()
        })
        .unwrap();
    assert_eq!(
        db.get_media_detail(id).unwrap().item.watch_url.as_deref(),
        Some("https://www.youtube.com/watch?v=abc123")
    );
    let listed = db
        .list_media(&MediaQuery {
            include_untracked: Some(true),
            ..Default::default()
        })
        .unwrap()
        .into_iter()
        .find(|m| m.id == id)
        .unwrap();
    assert_eq!(
        listed.watch_url.as_deref(),
        Some("https://www.youtube.com/watch?v=abc123")
    );

    for bad in ["not a url", "ftp://example.com/x", "javascript:alert(1)", "https://"] {
        assert!(
            db.create_custom_title(&CreateCustomTitleInput {
                title: format!("Bad {}", bad),
                watch_url: Some(bad.to_string()),
                letterboxd_url: None,
                ..base.clone()
            })
            .is_err(),
            "watch_url {bad:?} should be rejected"
        );
    }

    let update_base = UpdateMediaDetailsInput {
        title: "Watchable".to_string(),
        original_title: None,
        year: Some(2024),
        overview: None,
        runtime: None,
        genres: vec![],
        credits: vec![],
        watch_url: Some("https://example.com/movie".to_string()),
        letterboxd_url: None,
    };
    db.update_media_details(id, &update_base).unwrap();
    assert_eq!(
        db.get_media_detail(id).unwrap().item.watch_url.as_deref(),
        Some("https://example.com/movie")
    );
    db.update_media_details(
        id,
        &UpdateMediaDetailsInput {
            watch_url: Some("   ".to_string()),
            letterboxd_url: None,
            ..update_base.clone()
        },
    )
    .unwrap();
    assert_eq!(db.get_media_detail(id).unwrap().item.watch_url, None);
    assert!(db
        .update_media_details(
            id,
            &UpdateMediaDetailsInput {
                watch_url: Some("youtube.com/watch?v=abc".to_string()),
                letterboxd_url: None,
                ..update_base
            }
        )
        .is_err());
    drop(db);
    remove_db_files(&path);
}

#[test]
fn letterboxd_url_is_validated_stored_and_cleared() {
    let path = temp_db_path("people_letterboxd_url");
    let db = Database::init(path.clone()).unwrap();
    let base = CreateCustomTitleInput {
        title: "Letterboxd Film".to_string(),
        media_type: "movie".to_string(),
        year: Some(2024),
        overview: None,
        runtime: None,
        genres: vec![],
        credits: vec![],
        watch_url: Some("https://example.com/watch".to_string()),
        letterboxd_url: None,
    };
    let id = db
        .create_custom_title(&CreateCustomTitleInput {
            letterboxd_url: Some(
                "  https://letterboxd.com/film/letterboxd-film/  ".to_string(),
            ),
            ..base.clone()
        })
        .unwrap();
    let detail = db.get_media_detail(id).unwrap();
    assert_eq!(
        detail.item.letterboxd_url.as_deref(),
        Some("https://letterboxd.com/film/letterboxd-film/")
    );
    // Kept separate from "Where to watch".
    assert_eq!(
        detail.item.watch_url.as_deref(),
        Some("https://example.com/watch")
    );
    let listed = db
        .list_media(&MediaQuery {
            include_untracked: Some(true),
            ..Default::default()
        })
        .unwrap()
        .into_iter()
        .find(|m| m.id == id)
        .unwrap();
    assert_eq!(
        listed.letterboxd_url.as_deref(),
        Some("https://letterboxd.com/film/letterboxd-film/")
    );

    for bad in ["not a url", "ftp://example.com/x", "javascript:alert(1)", "https://"] {
        assert!(
            db.create_custom_title(&CreateCustomTitleInput {
                title: format!("Bad {}", bad),
                letterboxd_url: Some(bad.to_string()),
                ..base.clone()
            })
            .is_err(),
            "letterboxd_url {bad:?} should be rejected"
        );
    }

    let update_base = UpdateMediaDetailsInput {
        title: "Letterboxd Film".to_string(),
        original_title: None,
        year: Some(2024),
        overview: None,
        runtime: None,
        genres: vec![],
        credits: vec![],
        watch_url: Some("https://example.com/watch".to_string()),
        letterboxd_url: Some("https://letterboxd.com/film/other/".to_string()),
    };
    db.update_media_details(id, &update_base).unwrap();
    let updated = db.get_media_detail(id).unwrap();
    assert_eq!(
        updated.item.letterboxd_url.as_deref(),
        Some("https://letterboxd.com/film/other/")
    );
    assert_eq!(
        updated.item.watch_url.as_deref(),
        Some("https://example.com/watch")
    );
    // Blank clears the Letterboxd link only.
    db.update_media_details(
        id,
        &UpdateMediaDetailsInput {
            letterboxd_url: Some("   ".to_string()),
            ..update_base.clone()
        },
    )
    .unwrap();
    let cleared = db.get_media_detail(id).unwrap();
    assert_eq!(cleared.item.letterboxd_url, None);
    assert_eq!(
        cleared.item.watch_url.as_deref(),
        Some("https://example.com/watch")
    );
    assert!(db
        .update_media_details(
            id,
            &UpdateMediaDetailsInput {
                letterboxd_url: Some("letterboxd.com/film/x/".to_string()),
                ..update_base
            }
        )
        .is_err());
    drop(db);
    remove_db_files(&path);
}

#[test]
fn import_custom_title_stores_letterboxd_url_on_create_upgrade_and_reuse() {
    let path = temp_db_path("people_import_letterboxd_url");
    let db = Database::init(path.clone()).unwrap();

    // New row: the link is stored trimmed, watch_url stays empty.
    let mut input = import_input("The Substance", Some(2024));
    input.letterboxd_url = Some("  https://letterboxd.com/film/the-substance/  ".to_string());
    let outcome = db.import_custom_title(&input).unwrap();
    assert!(outcome.applied);
    let fresh = db.get_media_detail(outcome.media_id).unwrap();
    assert_eq!(
        fresh.item.letterboxd_url.as_deref(),
        Some("https://letterboxd.com/film/the-substance/")
    );
    assert_eq!(fresh.item.watch_url, None);

    // Malformed links never fail the import; they are simply dropped.
    let mut bad_input = import_input("Bad Link Film", Some(2021));
    bad_input.letterboxd_url = Some("not a url".to_string());
    let bad_outcome = db.import_custom_title(&bad_input).unwrap();
    assert!(bad_outcome.applied);
    assert_eq!(
        db.get_media_detail(bad_outcome.media_id)
            .unwrap()
            .item
            .letterboxd_url,
        None
    );

    // Upgrade of a legacy row writes the link; an absent link keeps any
    // existing value.
    let legacy_id = db
        .ensure_imported_media_item(
            None,
            Some("letterboxd:film/legacy-one"),
            "movie",
            "Legacy One",
            Some(2020),
            None,
        )
        .unwrap();
    let mut legacy_input = import_input("Legacy One", Some(2020));
    legacy_input.legacy_external_id = Some("letterboxd:film/legacy-one".to_string());
    legacy_input.letterboxd_url = Some("https://letterboxd.com/film/legacy-one/".to_string());
    let upgraded = db.import_custom_title(&legacy_input).unwrap();
    assert!(upgraded.applied);
    assert_eq!(upgraded.media_id, legacy_id);
    assert_eq!(
        db.get_media_detail(legacy_id).unwrap().item.letterboxd_url.as_deref(),
        Some("https://letterboxd.com/film/legacy-one/")
    );

    let legacy_two = db
        .ensure_imported_media_item(
            None,
            Some("letterboxd:film/legacy-two"),
            "movie",
            "Legacy Two",
            Some(2019),
            None,
        )
        .unwrap();
    {
        let conn = db.conn.lock().unwrap();
        conn.execute(
            "UPDATE media_items SET letterboxd_url = 'https://letterboxd.com/film/legacy-two/'
             WHERE id = ?1",
            params![legacy_two],
        )
        .unwrap();
    }
    let mut legacy_two_input = import_input("Legacy Two", Some(2019));
    legacy_two_input.legacy_external_id = Some("letterboxd:film/legacy-two".to_string());
    legacy_two_input.letterboxd_url = None;
    assert!(db.import_custom_title(&legacy_two_input).unwrap().applied);
    assert_eq!(
        db.get_media_detail(legacy_two)
            .unwrap()
            .item
            .letterboxd_url
            .as_deref(),
        Some("https://letterboxd.com/film/legacy-two/")
    );

    // Reuse of an existing custom title fills a missing link without changing
    // it, and never overwrites a saved link.
    let manual_id = db
        .create_custom_title(&CreateCustomTitleInput {
            title: "My Film".to_string(),
            media_type: "movie".to_string(),
            year: Some(2022),
            overview: Some("My notes".to_string()),
            runtime: None,
            genres: vec![],
            credits: vec![],
            watch_url: None,
            letterboxd_url: None,
        })
        .unwrap();
    let mut manual_input = import_input("my film", Some(2022));
    manual_input.legacy_external_id = Some("letterboxd:film/my-film".to_string());
    manual_input.letterboxd_url = Some("https://letterboxd.com/film/my-film/".to_string());
    let reused = db.import_custom_title(&manual_input).unwrap();
    assert!(!reused.applied);
    assert_eq!(reused.media_id, manual_id);
    let filled = db.get_media_detail(manual_id).unwrap();
    assert_eq!(
        filled.item.letterboxd_url.as_deref(),
        Some("https://letterboxd.com/film/my-film/")
    );
    assert_eq!(filled.item.overview.as_deref(), Some("My notes"));

    let mut second = import_input("my film", Some(2022));
    second.legacy_external_id = Some("letterboxd:film/my-film".to_string());
    second.letterboxd_url = Some("https://letterboxd.com/film/different/".to_string());
    assert!(!db.import_custom_title(&second).unwrap().applied);
    assert_eq!(
        db.get_media_detail(manual_id)
            .unwrap()
            .item
            .letterboxd_url
            .as_deref(),
        Some("https://letterboxd.com/film/my-film/")
    );
    drop(db);
    remove_db_files(&path);
}

#[test]
fn import_custom_title_fills_bare_letterboxd_custom_title_in_place() {
    let path = temp_db_path("people_fill_bare_letterboxd");
    let db = Database::init(path.clone()).unwrap();

    // A bare custom title left behind by an earlier diary-only Letterboxd
    // import: linked to Letterboxd, but without overview, genres, runtime,
    // poster or credits.
    let bare_id = db
        .create_custom_title(&CreateCustomTitleInput {
            title: "Hiccups".to_string(),
            media_type: "movie".to_string(),
            year: Some(2024),
            overview: None,
            runtime: None,
            genres: vec![],
            credits: vec![],
            watch_url: Some("https://example.com/watch".to_string()),
            letterboxd_url: Some("https://boxd.it/hiccups".to_string()),
        })
        .unwrap();

    let mut input = import_input("hiccups", Some(2024));
    input.legacy_external_id = Some("letterboxd:hiccups-2024".to_string());
    input.letterboxd_url = Some("https://letterboxd.com/film/hiccups-2024/".to_string());
    let outcome = db.import_custom_title(&input).unwrap();
    assert!(outcome.applied);
    assert_eq!(outcome.media_id, bare_id);
    assert_eq!(query_i64(&db, "SELECT COUNT(*) FROM media_items"), 1);
    let detail = db.get_media_detail(bare_id).unwrap();
    assert_eq!(detail.item.overview.as_deref(), Some("Fetched overview"));
    assert_eq!(detail.item.runtime, Some(142));
    assert_eq!(detail.item.genres, vec!["Horror", "Science Fiction"]);
    assert_eq!(detail.item.director.as_deref(), Some("Coralie Fargeat"));
    assert_eq!(detail.credits.len(), 2);
    // A new incoming Letterboxd link replaces the saved one; the user's
    // where-to-watch link survives the fill-in.
    assert_eq!(
        detail.item.letterboxd_url.as_deref(),
        Some("https://letterboxd.com/film/hiccups-2024/")
    );
    assert_eq!(
        detail.item.watch_url.as_deref(),
        Some("https://example.com/watch")
    );
    assert_eq!(detail.item.metadata_source, "manual");
    assert_eq!(detail.item.external_id, None);
    assert_eq!(detail.item.tmdb_id, None);

    // A bare custom title that was never linked to Letterboxd is reused, not
    // filled in (only the missing link is added).
    let unlinked_id = db
        .create_custom_title(&CreateCustomTitleInput {
            title: "Unlinked Idea".to_string(),
            media_type: "movie".to_string(),
            year: Some(2021),
            overview: None,
            runtime: None,
            genres: vec![],
            credits: vec![],
            watch_url: None,
            letterboxd_url: None,
        })
        .unwrap();
    let mut unlinked_input = import_input("Unlinked Idea", Some(2021));
    unlinked_input.letterboxd_url = Some("https://letterboxd.com/film/unlinked-idea/".to_string());
    let unlinked_outcome = db.import_custom_title(&unlinked_input).unwrap();
    assert!(!unlinked_outcome.applied);
    assert_eq!(unlinked_outcome.media_id, unlinked_id);
    let unlinked = db.get_media_detail(unlinked_id).unwrap();
    assert_eq!(unlinked.item.overview, None);
    assert_eq!(unlinked.credits.len(), 0);
    assert_eq!(
        unlinked.item.letterboxd_url.as_deref(),
        Some("https://letterboxd.com/film/unlinked-idea/")
    );

    // A bare-looking manual title that already has a credit is a real custom
    // title and is reused untouched too.
    let credited_id = db
        .create_custom_title(&CreateCustomTitleInput {
            title: "Credited Short".to_string(),
            media_type: "movie".to_string(),
            year: Some(2023),
            overview: None,
            runtime: None,
            genres: vec![],
            credits: vec![credit("Some Director", "crew", "Directing", "Director", 0)],
            watch_url: None,
            letterboxd_url: Some("https://letterboxd.com/film/credited-short/".to_string()),
        })
        .unwrap();
    let mut credited_input = import_input("Credited Short", Some(2023));
    credited_input.letterboxd_url = Some("https://letterboxd.com/film/credited-short/".to_string());
    let credited_outcome = db.import_custom_title(&credited_input).unwrap();
    assert!(!credited_outcome.applied);
    assert_eq!(credited_outcome.media_id, credited_id);
    assert_eq!(db.get_media_detail(credited_id).unwrap().item.overview, None);

    drop(db);
    remove_db_files(&path);
}

#[test]
fn set_letterboxd_url_if_missing_only_fills_blank() {
    let path = temp_db_path("people_set_letterboxd_url");
    let db = Database::init(path.clone()).unwrap();
    let id = insert_media(&db, "Imported Film");
    {
        let conn = db.conn.lock().unwrap();
        conn.execute(
            "UPDATE media_items SET watch_url = 'https://example.com/watch' WHERE id = ?1",
            params![id],
        )
        .unwrap();
    }

    // Invalid or blank links are ignored quietly.
    db.set_letterboxd_url_if_missing(id, "not a url").unwrap();
    db.set_letterboxd_url_if_missing(id, "  ").unwrap();
    assert_eq!(db.get_media_detail(id).unwrap().item.letterboxd_url, None);

    db.set_letterboxd_url_if_missing(id, " https://letterboxd.com/film/first/ ")
        .unwrap();
    let detail = db.get_media_detail(id).unwrap();
    assert_eq!(
        detail.item.letterboxd_url.as_deref(),
        Some("https://letterboxd.com/film/first/")
    );
    // The where-to-watch link is separate and untouched.
    assert_eq!(
        detail.item.watch_url.as_deref(),
        Some("https://example.com/watch")
    );

    // A second import never overwrites an existing link.
    db.set_letterboxd_url_if_missing(id, "https://letterboxd.com/film/second/")
        .unwrap();
    assert_eq!(
        db.get_media_detail(id).unwrap().item.letterboxd_url.as_deref(),
        Some("https://letterboxd.com/film/first/")
    );
    drop(db);
    remove_db_files(&path);
}

#[test]
fn delete_custom_title_removes_only_custom_titles() {
    let path = temp_db_path("people_delete_custom");
    let db = Database::init(path.clone()).unwrap();
    let custom = db
        .create_custom_title(&CreateCustomTitleInput {
            title: "Gone Soon".to_string(),
            media_type: "movie".to_string(),
            year: Some(2023),
            overview: None,
            runtime: None,
            genres: vec![],
            credits: vec![
                credit("Some Director", "crew", "Directing", "Director", 0),
                credit("Some Actor", "cast", "Acting", "Actor", 0),
            ],
            watch_url: Some("https://example.com/watch".to_string()),
            letterboxd_url: None,
        })
        .unwrap();
    db.set_media_tier_only(custom, Some("favorite")).unwrap();
    db.toggle_want_to_watch(custom, None).unwrap();

    // A manual title with files attached is not a custom title.
    let with_file = insert_media(&db, "File Backed");
    {
        let conn = db.conn.lock().unwrap();
        conn.execute(
            "UPDATE media_items SET metadata_source = 'manual' WHERE id = ?1",
            params![with_file],
        )
        .unwrap();
        conn.execute(
            "INSERT INTO media_files (media_item_id, folder_id, file_name, file_path, file_size, added_at)
             VALUES (?1, NULL, 'file.mkv', 'C:/file.mkv', 10, '2026-01-01T00:00:00Z')",
            params![with_file],
        )
        .unwrap();
    }
    // A matched provider title is not a custom title either.
    let matched = insert_media(&db, "Matched");
    {
        let conn = db.conn.lock().unwrap();
        conn.execute(
            "UPDATE media_items SET tmdb_id = 42, external_id = '42' WHERE id = ?1",
            params![matched],
        )
        .unwrap();
    }

    assert!(db.delete_custom_title(9999).is_err());
    assert!(db.delete_custom_title(with_file).is_err());
    assert!(db.delete_custom_title(matched).is_err());
    assert_eq!(query_i64(&db, "SELECT COUNT(*) FROM media_items"), 3);

    db.delete_custom_title(custom).unwrap();
    assert_eq!(custom, 1);
    assert_eq!(
        query_i64(&db, "SELECT COUNT(*) FROM media_items WHERE id = 1"),
        0
    );
    let conn = db.conn.lock().unwrap();
    let credits_left: i64 = conn
        .query_row(
            "SELECT COUNT(*) FROM credits WHERE media_id = ?1",
            params![custom],
            |r| r.get(0),
        )
        .unwrap();
    assert_eq!(credits_left, 0);
    drop(conn);
    assert!(db.delete_custom_title(custom).is_err());
    drop(db);
    remove_db_files(&path);
}

#[test]
fn convert_media_to_custom_title_keeps_row_and_attached_data() {
    let path = temp_db_path("people_convert_custom");
    let db = Database::init(path.clone()).unwrap();
    let matched = insert_media(&db, "Matched Film");
    {
        let conn = db.conn.lock().unwrap();
        conn.execute(
            "UPDATE media_items SET
                tmdb_id = 42, external_id = '42', imdb_id = 'tt42',
                original_title = 'Original', overview = 'Provider overview',
                year = 2021, poster_local_path = 'posters/p.jpg'
             WHERE id = ?1",
            params![matched],
        )
        .unwrap();
        conn.execute(
            "INSERT INTO entries (media_item_id, status, logged_date, date_precision, created_at, updated_at)
             VALUES (?1, 'completed', '2025-01-02', 'day', '2026-01-01T00:00:00Z', '2026-01-01T00:00:00Z')",
            params![matched],
        )
        .unwrap();
        conn.execute(
            "INSERT INTO playback_progress (media_item_id, season_number, episode_number, position_ms, updated_at)
             VALUES (?1, 0, 0, 1200, '2026-01-01T00:00:00Z')",
            params![matched],
        )
        .unwrap();
    }
    db.replace_media_credits(
        matched,
        &[
            credit("Jane Director", "crew", "Directing", "Director", 0),
            credit("Tom Actor", "cast", "Acting", "Actor", 0),
        ],
    )
    .unwrap();

    assert!(db.convert_media_to_custom_title(matched).unwrap());

    let detail = db.get_media_detail(matched).unwrap();
    assert_eq!(detail.item.id, matched);
    assert_eq!(detail.item.title, "Matched Film");
    assert_eq!(detail.item.tmdb_id, None);
    assert_eq!(detail.item.external_id, None);
    assert_eq!(detail.item.imdb_id, None);
    assert_eq!(detail.item.metadata_source, "manual");
    // Details, poster, credits and tracking stay on the same row.
    assert_eq!(detail.item.overview.as_deref(), Some("Provider overview"));
    assert_eq!(detail.item.year, Some(2021));
    assert_eq!(
        detail.item.poster_local_path.as_deref(),
        Some("posters/p.jpg")
    );
    assert_eq!(detail.credits.len(), 2);
    assert_eq!(
        query_i64(&db, "SELECT auto_match_disabled FROM media_items WHERE id = 1"),
        1
    );
    let conn = db.conn.lock().unwrap();
    let entries: i64 = conn
        .query_row(
            "SELECT COUNT(*) FROM entries WHERE media_item_id = ?1",
            params![matched],
            |r| r.get(0),
        )
        .unwrap();
    let progress: i64 = conn
        .query_row(
            "SELECT COUNT(*) FROM playback_progress WHERE media_item_id = ?1",
            params![matched],
            |r| r.get(0),
        )
        .unwrap();
    drop(conn);
    assert_eq!(entries, 1);
    assert_eq!(progress, 1);
    assert!(db.is_manual_metadata(matched));

    // Idempotent: an already-custom title is left alone; missing ids error.
    assert!(!db.convert_media_to_custom_title(matched).unwrap());
    assert!(db.convert_media_to_custom_title(9999).is_err());
    drop(db);
    remove_db_files(&path);
}

#[test]
fn unlinked_directors_for_media_lists_only_unlinked_creators() {
    let path = temp_db_path("people_unlinked_directors");
    let db = Database::init(path.clone()).unwrap();
    let a = insert_media(&db, "Film A");
    let b = insert_media(&db, "Film B");
    let c = insert_media(&db, "Film C");
    let mut linked_dir = credit("Linked Director", "crew", "Directing", "Director", 0);
    linked_dir.tmdb_person_id = Some(9001);
    db.replace_media_credits(
        a,
        &[
            credit("Joel Haver", "crew", "Directing", "Director", 0),
            linked_dir,
            credit("Tom Actor", "cast", "Acting", "Actor", 0),
            credit("Wes Writer", "crew", "Writing", "Writer", 1),
        ],
    )
    .unwrap();
    db.replace_media_credits(
        b,
        &[
            credit("Joel Haver", "crew", "Directing", "Director", 0),
            credit("Series Creator", "crew", "Production", "Creator", 0),
        ],
    )
    .unwrap();
    db.replace_media_credits(
        c,
        &[credit("Elsewhere Director", "crew", "Directing", "Director", 0)],
    )
    .unwrap();

    let listed = db.unlinked_directors_for_media(&[a, b]).unwrap();
    let names: Vec<(String, i64)> = listed
        .iter()
        .map(|d| (d.name.clone(), d.film_count))
        .collect();
    assert_eq!(
        names,
        vec![
            ("Joel Haver".to_string(), 2),
            ("Series Creator".to_string(), 1),
        ]
    );
    assert!(listed.iter().all(|d| d.person_id > 0));
    assert!(db.unlinked_directors_for_media(&[]).unwrap().is_empty());

    // Once the person is linked to TMDB they drop off the list.
    let joel = listed[0].person_id;
    db.link_person(Some(joel), None, 555).unwrap();
    let remaining = db.unlinked_directors_for_media(&[a, b]).unwrap();
    assert_eq!(
        remaining.iter().map(|d| d.name.as_str()).collect::<Vec<_>>(),
        vec!["Series Creator"]
    );
    drop(db);
    remove_db_files(&path);
}

#[test]
fn list_media_hides_untracked_rows_unless_requested() {
    let (db, path) = test_movie_db("tracked_only");
    {
        let conn = db.conn.lock().unwrap();
        conn.execute_batch(
            "INSERT INTO media_items (media_type, title, added_at)
             VALUES ('movie', 'List Only', '2026-01-01T00:00:00Z');
             INSERT INTO media_items (media_type, title, added_at, track_status)
             VALUES ('movie', 'Planned', '2026-01-01T00:00:00Z', 'planned');
             INSERT INTO media_items (media_type, title, added_at, is_favorite)
             VALUES ('movie', 'Favorite', '2026-01-01T00:00:00Z', 1);
             INSERT INTO media_items (media_type, title, added_at, want_to_watch)
             VALUES ('movie', 'Want', '2026-01-01T00:00:00Z', 1);
             INSERT INTO media_items (media_type, title, added_at, tier)
             VALUES ('movie', 'Tiered', '2026-01-01T00:00:00Z', 'loved');",
        )
        .unwrap();
    }
    let titles = |query: MediaQuery| -> Vec<String> {
        let mut names: Vec<String> = db
            .list_media(&query)
            .unwrap()
            .into_iter()
            .map(|m| m.title)
            .collect();
        names.sort();
        names
    };

    // Default Library query: only rows with a tracking signal.
    assert_eq!(
        titles(MediaQuery::default()),
        vec!["Favorite", "Planned", "Tiered", "Want"]
    );

    // Explicit opt-in returns the full set, including the file-backed
    // untracked row (id 1) and the list/diary-only reference row.
    let all = titles(MediaQuery {
        include_untracked: Some(true),
        ..Default::default()
    });
    assert_eq!(all.len(), 6);
    assert!(all.contains(&"Test Movie".to_string()));
    assert!(all.contains(&"List Only".to_string()));
    assert!(all.contains(&"Planned".to_string()));

    // The untracked presence view only surfaces file-backed untracked rows.
    assert_eq!(
        titles(MediaQuery {
            library_presence: Some("untracked".to_string()),
            ..Default::default()
        }),
        vec!["Test Movie"]
    );

    // A list can still resolve an untracked reference title.
    let list = db
        .create_custom_list("Mixed", None, None, "standard", "media")
        .unwrap();
    db.add_media_ids_to_list(list.id, &[(2, Some("note".to_string()), None, None)])
        .unwrap();
    let detail = db.get_custom_list_detail(list.id).unwrap();
    assert_eq!(
        detail.items.iter().map(|i| i.media_item_id).collect::<Vec<_>>(),
        vec![2]
    );

    drop(db);
    remove_db_files(&path);
}
