use super::helpers::*;
use super::*;
use crate::metadata::provider::MetaTitleDetail;

fn test_cache_dir(tag: &str) -> std::path::PathBuf {
    std::env::temp_dir().join(format!(
        "watchflow-test-cache-{}-{}-{}",
        tag,
        std::process::id(),
        Utc::now().timestamp_nanos_opt().unwrap_or(0)
    ))
}

fn movie_detail(tmdb_id: Option<i64>, imdb_id: Option<&str>, title: &str, year: Option<i32>) -> MetaTitleDetail {
    MetaTitleDetail {
        imdb_id: imdb_id.map(str::to_string),
        tmdb_id,
        media_type: "movie".to_string(),
        title: title.to_string(),
        original_title: Some(title.to_string()),
        year,
        overview: Some("Provider overview".to_string()),
        director: Some("David Fincher".to_string()),
        genres: vec!["Drama".to_string()],
        cast_members: vec!["Brad Pitt".to_string(), "Edward Norton".to_string()],
        rating: Some(8.4),
        runtime: Some(139),
        poster_url: None,
        backdrop_url: None,
        total_seasons: None,
        total_episodes: None,
        seasons: vec![],
        source: "test".to_string(),
    }
}

fn credit_names(db: &Database, media_id: i64) -> Vec<String> {
    db.get_media_detail(media_id)
        .unwrap()
        .credits
        .into_iter()
        .map(|c| c.person_name)
        .collect()
}

#[tokio::test]
async fn force_match_overwrites_stale_ids_and_refreshes_entries() {
    let (db, path) = test_movie_db("fix_match_force");
    let cache_dir = test_cache_dir("force");

    // Stale, manually-edited match that should be fully replaced.
    {
        let conn = db.conn.lock().unwrap();
        conn.execute(
            "UPDATE media_items
             SET tmdb_id = 999, imdb_id = 'tt0000001', external_id = '999',
                 title = 'Wrong Title', year = 1990, metadata_source = 'manual'
             WHERE id = 1",
            [],
        )
        .unwrap();
    }
    db.save_entry(&entry_input(Some("completed"), Some("A"), Some("Logged")), &[])
        .unwrap();

    let detail = movie_detail(Some(550), Some("tt0137523"), "Fight Club", Some(1999));
    let final_id = crate::metadata::service::apply_detail_to_media_item_force(
        &db, &cache_dir, 1, &detail,
    )
    .await
    .unwrap();
    assert_eq!(final_id, 1);

    let matched = db.get_media_detail(1).unwrap();
    assert_eq!(matched.item.title, "Fight Club");
    assert_eq!(matched.item.year, Some(1999));
    assert_eq!(matched.item.tmdb_id, Some(550));
    assert_eq!(matched.item.imdb_id.as_deref(), Some("tt0137523"));
    assert_eq!(matched.item.external_id.as_deref(), Some("tt0137523"));
    assert_eq!(matched.item.metadata_source, "auto");
    assert_eq!(matched.item.director.as_deref(), Some("David Fincher"));
    assert_eq!(matched.item.runtime, Some(139));
    let names = credit_names(&db, 1);
    assert!(names.contains(&"David Fincher".to_string()));
    assert!(names.contains(&"Brad Pitt".to_string()));
    assert!(names.contains(&"Edward Norton".to_string()));

    // Entries show the matched title instead of the stale one.
    let entries = db.list_all_entries(&empty_entries_query()).unwrap();
    assert_eq!(entries.len(), 1);
    assert_eq!(entries[0].title, "Fight Club");
    assert_eq!(entries[0].year, Some(1999));
    assert!(entries[0].media_exists);

    // A later match without provider ids clears the stale ids rather than
    // keeping the previous ones.
    let no_ids = movie_detail(None, None, "Fight Club Local", Some(2000));
    let final_id = crate::metadata::service::apply_detail_to_media_item_force(
        &db, &cache_dir, 1, &no_ids,
    )
    .await
    .unwrap();
    assert_eq!(final_id, 1);
    let cleared = db.get_media_detail(1).unwrap();
    assert_eq!(cleared.item.title, "Fight Club Local");
    assert_eq!(cleared.item.year, Some(2000));
    assert_eq!(cleared.item.tmdb_id, None);
    assert_eq!(cleared.item.imdb_id, None);
    assert_eq!(cleared.item.external_id, None);

    let entries = db.list_all_entries(&empty_entries_query()).unwrap();
    assert_eq!(entries[0].title, "Fight Club Local");
    assert_eq!(entries[0].year, Some(2000));

    drop(db);
    remove_db_files(&path);
}

#[tokio::test]
async fn force_match_merges_into_existing_owner_and_moves_links() {
    let (db, path) = test_movie_db("fix_match_merge");
    let cache_dir = test_cache_dir("merge");

    {
        let conn = db.conn.lock().unwrap();
        // Existing library row that already owns TMDB 550.
        conn.execute(
            "INSERT INTO media_items (id, media_type, title, year, tmdb_id, added_at)
             VALUES (2, 'movie', 'Existing Title', 1999, 550, '2026-01-01T00:00:00Z')",
            [],
        )
        .unwrap();
        conn.execute(
            "INSERT INTO media_files (media_item_id, file_path, file_name, added_at)
             VALUES (2, 'C:/movies/other.mp4', 'other.mp4', '2026-01-01T00:00:00Z')",
            [],
        )
        .unwrap();
        crate::db::people::apply_credits_from_names_conn(
            &conn,
            2,
            Some("Old Director"),
            &["Old Cast".to_string()],
        )
        .unwrap();

        // Links and rows attached to the title being fixed (id 1).
        conn.execute(
            "INSERT INTO watched_episodes (media_item_id, season_number, episode_number, watched_at)
             VALUES (1, 1, 1, '2026-01-01T00:00:00Z')",
            [],
        )
        .unwrap();
        conn.execute(
            "INSERT INTO custom_lists (id, name, slug, created_at, updated_at)
             VALUES (1, 'Favs', 'favs', '2026-01-01T00:00:00Z', '2026-01-01T00:00:00Z')",
            [],
        )
        .unwrap();
        conn.execute(
            "INSERT INTO custom_list_items (list_id, media_item_id, added_at)
             VALUES (1, 1, '2026-01-01T00:00:00Z')",
            [],
        )
        .unwrap();
        conn.execute(
            "INSERT INTO torrent_matches (hash, media_type, title, media_item_id, updated_at)
             VALUES ('hash-1', 'movie', 'Test Movie', 1, '2026-01-01T00:00:00Z')",
            [],
        )
        .unwrap();
        conn.execute(
            "INSERT INTO playback_progress
                (media_item_id, season_number, episode_number, position_ms, updated_at)
             VALUES (1, 0, 0, 1200, '2026-01-01T00:00:00Z')",
            [],
        )
        .unwrap();
        conn.execute(
            "INSERT INTO want_to_download (external_key, media_type, title, added_at)
             VALUES ('media:1', 'movie', 'Test Movie', '2026-01-01T00:00:00Z')",
            [],
        )
        .unwrap();
        conn.execute(
            "INSERT INTO screenshots (media_item_id, file_path, created_at)
             VALUES (1, '/shots/a.png', '2026-01-01T00:00:00Z')",
            [],
        )
        .unwrap();
    }
    db.save_entry(&entry_input(Some("completed"), Some("A"), Some("Great")), &[])
        .unwrap();

    let detail = movie_detail(Some(550), Some("tt0137523"), "Fight Club", Some(1999));
    let final_id = crate::metadata::service::apply_detail_to_media_item_force(
        &db, &cache_dir, 1, &detail,
    )
    .await
    .unwrap();
    assert_eq!(final_id, 2);

    // The source row is gone; the existing owner carries the chosen match.
    assert!(db.get_media_detail(1).is_err());
    let merged = db.get_media_detail(2).unwrap();
    assert_eq!(merged.item.title, "Fight Club");
    assert_eq!(merged.item.year, Some(1999));
    assert_eq!(merged.item.tmdb_id, Some(550));
    assert_eq!(merged.item.imdb_id.as_deref(), Some("tt0137523"));
    assert_eq!(merged.item.external_id.as_deref(), Some("tt0137523"));
    assert_eq!(merged.item.metadata_source, "auto");
    // Tracking state from the source is preserved when the target had none.
    assert_eq!(merged.item.track_status, "completed");

    let names = credit_names(&db, 2);
    assert!(names.contains(&"David Fincher".to_string()));
    assert!(names.contains(&"Brad Pitt".to_string()));
    assert!(!names.contains(&"Old Director".to_string()));
    assert!(!names.contains(&"Old Cast".to_string()));

    let conn = db.conn.lock().unwrap();
    let count = |sql: &str| -> i64 { conn.query_row(sql, [], |r| r.get(0)).unwrap() };
    assert_eq!(count("SELECT COUNT(*) FROM media_items WHERE id = 1"), 0);
    assert_eq!(
        count("SELECT COUNT(*) FROM media_files WHERE media_item_id = 2"),
        2
    );
    assert_eq!(
        count("SELECT COUNT(*) FROM media_files WHERE media_item_id = 1"),
        0
    );
    assert_eq!(
        count("SELECT COUNT(*) FROM watched_episodes WHERE media_item_id = 2"),
        1
    );
    assert_eq!(
        count("SELECT COUNT(*) FROM custom_list_items WHERE media_item_id = 2"),
        1
    );
    assert_eq!(
        count("SELECT COUNT(*) FROM torrent_matches WHERE media_item_id = 2"),
        1
    );
    assert_eq!(
        count("SELECT COUNT(*) FROM playback_progress WHERE media_item_id = 2"),
        1
    );
    assert_eq!(
        count("SELECT COUNT(*) FROM playback_progress WHERE media_item_id = 1"),
        0
    );
    assert_eq!(
        count("SELECT COUNT(*) FROM screenshots WHERE media_item_id = 2"),
        1
    );
    assert_eq!(
        count("SELECT COUNT(*) FROM want_to_download WHERE external_key = 'media:2'"),
        1
    );
    assert_eq!(
        count("SELECT COUNT(*) FROM want_to_download WHERE external_key = 'media:1'"),
        0
    );
    let entry_media_id: i64 = conn
        .query_row(
            "SELECT media_item_id FROM entries",
            [],
            |r| r.get(0),
        )
        .unwrap();
    assert_eq!(entry_media_id, 2);
    drop(conn);

    // The moved entry now shows the matched title.
    let entries = db.list_all_entries(&empty_entries_query()).unwrap();
    assert_eq!(entries.len(), 1);
    assert_eq!(entries[0].media_item_id, 2);
    assert_eq!(entries[0].title, "Fight Club");
    assert_eq!(entries[0].year, Some(1999));
    assert!(entries[0].media_exists);

    drop(db);
    remove_db_files(&path);
}

#[tokio::test]
async fn force_match_merges_when_new_imdb_id_is_owned_by_another_row() {
    let (db, path) = test_movie_db("fix_match_merge_imdb");
    let cache_dir = test_cache_dir("merge_imdb");

    {
        let conn = db.conn.lock().unwrap();
        conn.execute(
            "INSERT INTO media_items (id, media_type, title, imdb_id, added_at)
             VALUES (2, 'movie', 'Existing By IMDb', 'tt0137523', '2026-01-01T00:00:00Z')",
            [],
        )
        .unwrap();
    }

    let detail = movie_detail(Some(777), Some("tt0137523"), "Fight Club", Some(1999));
    let final_id = crate::metadata::service::apply_detail_to_media_item_force(
        &db, &cache_dir, 1, &detail,
    )
    .await
    .unwrap();
    assert_eq!(final_id, 2);

    assert!(db.get_media_detail(1).is_err());
    let merged = db.get_media_detail(2).unwrap();
    assert_eq!(merged.item.title, "Fight Club");
    assert_eq!(merged.item.tmdb_id, Some(777));
    assert_eq!(merged.item.imdb_id.as_deref(), Some("tt0137523"));
    assert_eq!(merged.item.external_id.as_deref(), Some("tt0137523"));
    let files: i64 = db
        .conn
        .lock()
        .unwrap()
        .query_row(
            "SELECT COUNT(*) FROM media_files WHERE media_item_id = 2",
            [],
            |r| r.get(0),
        )
        .unwrap();
    assert_eq!(files, 1);

    drop(db);
    remove_db_files(&path);
}

#[test]
fn resolve_match_target_folds_every_owner_into_one_row() {
    let (db, path) = test_movie_db("fix_match_resolve");
    {
        let conn = db.conn.lock().unwrap();
        conn.execute(
            "INSERT INTO media_items (id, media_type, title, tmdb_id, added_at)
             VALUES (2, 'movie', 'Owner TMDB', 550, '2026-01-01T00:00:00Z')",
            [],
        )
        .unwrap();
        conn.execute(
            "INSERT INTO media_items (id, media_type, title, imdb_id, added_at)
             VALUES (3, 'movie', 'Owner IMDb', 'tt0137523', '2026-01-01T00:00:00Z')",
            [],
        )
        .unwrap();
        conn.execute(
            "INSERT INTO media_items (id, media_type, title, external_id, added_at)
             VALUES (4, 'movie', 'Owner External', '777', '2026-01-01T00:00:00Z')",
            [],
        )
        .unwrap();
        // Same provider id on a TV row must not be picked up for a movie match.
        conn.execute(
            "INSERT INTO media_items (id, media_type, title, tmdb_id, added_at)
             VALUES (5, 'tv', 'TV Owner', 550, '2026-01-01T00:00:00Z')",
            [],
        )
        .unwrap();
    }

    let now = "2026-01-02T00:00:00Z";
    {
        let conn = db.conn.lock().unwrap();
        // No owner yet: the item itself survives.
        let kept = crate::db::media::resolve_match_target_conn(
            &conn, 1, "movie", Some(42), None, None, now,
        )
        .unwrap();
        assert_eq!(kept, 1);

        // Owners for TMDB, IMDb and external ids all fold into the TMDB owner.
        let final_id = crate::db::media::resolve_match_target_conn(
            &conn,
            1,
            "movie",
            Some(550),
            Some("tt0137523"),
            Some("777"),
            now,
        )
        .unwrap();
        assert_eq!(final_id, 2);

        let ids: Vec<i64> = conn
            .prepare("SELECT id FROM media_items ORDER BY id")
            .unwrap()
            .query_map([], |r| r.get(0))
            .unwrap()
            .filter_map(|r| r.ok())
            .collect();
        assert_eq!(ids, vec![2, 5]);
    }

    drop(db);
    remove_db_files(&path);
}
