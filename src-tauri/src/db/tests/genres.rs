use super::helpers::*;
use super::*;
use super::super::genres as db_genres;

fn strings(items: &[&str]) -> Vec<String> {
    items.iter().map(|s| s.to_string()).collect()
}

#[test]
fn normalize_genres_maps_aliases_compounds_and_drops_non_official() {
    assert_eq!(
        normalize_genres(strings(&["Sci-Fi", "Drama"])),
        strings(&["Science Fiction", "Drama"])
    );
    assert_eq!(
        normalize_genres(strings(&[
            "Action & Adventure",
            "Sci-Fi & Fantasy",
            "War & Politics",
        ])),
        strings(&["Action", "Adventure", "Science Fiction", "Fantasy", "War"])
    );
    assert_eq!(
        normalize_genres(strings(&["Action and Adventure", "SciFi", "SF", "Science-Fiction"])),
        strings(&["Action", "Adventure", "Science Fiction"])
    );
    assert_eq!(normalize_genres(strings(&["Musical"])), strings(&["Music"]));
    assert!(normalize_genres(strings(&[
        "Talk",
        "Soap",
        "Kids",
        "News",
        "Reality",
        "TV Movie",
        "Politics",
        "",
        "  ",
    ]))
    .is_empty());
    // Dedupe while keeping first-seen order.
    assert_eq!(
        normalize_genres(strings(&["Drama", "Sci-Fi", "Science Fiction", "Drama", "Music"])),
        strings(&["Drama", "Science Fiction", "Music"])
    );
}

#[test]
fn official_genre_table_has_eighteen_movies_genres() {
    assert_eq!(db_genres::OFFICIAL_GENRES.len(), 18);
    assert_eq!(db_genres::OFFICIAL_GENRES[0].name, "Action");
    assert_eq!(db_genres::OFFICIAL_GENRES[17].name, "Western");
    let sci_fi = db_genres::OFFICIAL_GENRES
        .iter()
        .find(|g| g.name == "Science Fiction")
        .unwrap();
    assert_eq!(sci_fi.slug, "science-fiction");
    assert_eq!(sci_fi.tmdb_movie_id, 878);
    assert_eq!(sci_fi.tmdb_tv_id, 10765);
}

#[test]
fn tmdb_genre_names_and_ids_use_the_official_list() {
    assert_eq!(tmdb_genre_names(28), &["Action"]);
    assert_eq!(tmdb_genre_names(878), &["Science Fiction"]);
    assert_eq!(tmdb_genre_names(10759), &["Action", "Adventure"]);
    assert_eq!(tmdb_genre_names(10765), &["Science Fiction", "Fantasy"]);
    assert_eq!(tmdb_genre_names(10768), &["War"]);
    assert!(tmdb_genre_names(10762).is_empty());
    assert!(tmdb_genre_names(999_999).is_empty());

    assert_eq!(tmdb_genre_id("Science Fiction", "movie"), Some(878));
    assert_eq!(tmdb_genre_id("Science Fiction", "tv"), Some(10765));
    assert_eq!(tmdb_genre_id("Sci-Fi", "movie"), Some(878));
    assert_eq!(tmdb_genre_id("Action", "movie"), Some(28));
    assert_eq!(tmdb_genre_id("Action", "tv"), Some(10759));
    assert_eq!(tmdb_genre_id("Western", "tv"), Some(37));
    assert_eq!(tmdb_genre_id("War", "tv"), Some(10768));
    assert_eq!(tmdb_genre_id("Music", "movie"), Some(10402));
    assert_eq!(tmdb_genre_id("Action & Adventure", "tv"), Some(10759));
    assert_eq!(tmdb_genre_id("Talk", "tv"), None);
    assert_eq!(tmdb_genre_id("Kids", "movie"), None);
    assert_eq!(db_genres::cinemeta_genre_name("Science Fiction"), "Sci-Fi");
    assert_eq!(db_genres::cinemeta_genre_name("Drama"), "Drama");
}

#[test]
fn genres_table_is_seeded_and_synced_on_reopen() {
    let path = temp_db_path("genres_table");
    {
        let db = Database::init(path.clone()).unwrap();
        let conn = db.conn.lock().unwrap();
        let count: i64 = conn
            .query_row("SELECT COUNT(*) FROM genres", [], |r| r.get(0))
            .unwrap();
        assert_eq!(count, 18);
        let first: String = conn
            .query_row(
                "SELECT name FROM genres ORDER BY sort_order ASC LIMIT 1",
                [],
                |r| r.get(0),
            )
            .unwrap();
        assert_eq!(first, "Action");
        let (movie_id, tv_id): (i64, i64) = conn
            .query_row(
                "SELECT tmdb_movie_id, tmdb_tv_id FROM genres WHERE name = 'Science Fiction'",
                [],
                |r| Ok((r.get(0)?, r.get(1)?)),
            )
            .unwrap();
        assert_eq!((movie_id, tv_id), (878, 10765));
        conn.execute(
            "INSERT INTO genres (name, slug, sort_order, tmdb_movie_id, tmdb_tv_id)
             VALUES ('Talk', 'talk', 99, 10767, 10767)",
            [],
        )
        .unwrap();
    }
    let db = Database::init(path.clone()).unwrap();
    {
        let conn = db.conn.lock().unwrap();
        let count: i64 = conn
            .query_row("SELECT COUNT(*) FROM genres", [], |r| r.get(0))
            .unwrap();
        assert_eq!(count, 18);
        let rogue: i64 = conn
            .query_row("SELECT COUNT(*) FROM genres WHERE name = 'Talk'", [], |r| r.get(0))
            .unwrap();
        assert_eq!(rogue, 0);
    }
    drop(db);
    remove_db_files(&path);
}

#[test]
fn reopen_migrates_legacy_genres_in_all_tables() {
    let path = temp_db_path("genres_migrate");
    {
        let db = Database::init(path.clone()).unwrap();
        let conn = db.conn.lock().unwrap();
        conn.execute_batch(
            "INSERT INTO media_items (media_type, title, added_at, genres_json)
             VALUES ('tv', 'Legacy Show', '2026-01-01T00:00:00Z',
                     '[\"Sci-Fi\",\"Talk\",\"Action & Adventure\"]');
             INSERT INTO want_to_download (tmdb_id, media_type, external_key, title, added_at, genres_json)
             VALUES (42, 'tv', 'tmdb:42', 'Wanted Show', '2026-01-01T00:00:00Z',
                     '[\"Sci-Fi & Fantasy\",\"Soap\",\"Drama\"]');
             INSERT INTO torrent_matches (hash, media_type, title, genres_json, updated_at)
             VALUES ('abc', 'movie', 'Match', '[\"War & Politics\",\"TV Movie\",\"Sci-Fi\"]',
                     '2026-01-01T00:00:00Z');",
        )
        .unwrap();
    }
    let db = Database::init(path.clone()).unwrap();
    {
        let conn = db.conn.lock().unwrap();
        let media: String = conn
            .query_row("SELECT genres_json FROM media_items WHERE title = 'Legacy Show'", [], |r| r.get(0))
            .unwrap();
        assert_eq!(
            serde_json::from_str::<Vec<String>>(&media).unwrap(),
            strings(&["Science Fiction", "Action", "Adventure"])
        );
        let wanted: String = conn
            .query_row("SELECT genres_json FROM want_to_download WHERE title = 'Wanted Show'", [], |r| r.get(0))
            .unwrap();
        assert_eq!(
            serde_json::from_str::<Vec<String>>(&wanted).unwrap(),
            strings(&["Science Fiction", "Fantasy", "Drama"])
        );
        let matched: String = conn
            .query_row("SELECT genres_json FROM torrent_matches WHERE hash = 'abc'", [], |r| r.get(0))
            .unwrap();
        assert_eq!(
            serde_json::from_str::<Vec<String>>(&matched).unwrap(),
            strings(&["War", "Science Fiction"])
        );
    }
    drop(db);
    remove_db_files(&path);
}

#[test]
fn detail_updates_and_filter_options_are_canonical() {
    let path = temp_db_path("genres_filter_options");
    let db = Database::init(path.clone()).unwrap();
    let id = {
        let conn = db.conn.lock().unwrap();
        conn.execute(
            "INSERT INTO media_items (media_type, title, metadata_source, added_at)
             VALUES ('movie', 'Genre Film', 'manual', '2026-01-01T00:00:00Z')",
            [],
        )
        .unwrap();
        conn.last_insert_rowid()
    };
    let long_input = UpdateMediaDetailsInput {
        title: "Genre Film".to_string(),
        original_title: None,
        year: Some(2024),
        overview: None,
        runtime: None,
        genres: strings(&["Sci-Fi", "Talk", "Drama", "Action & Adventure"]),
        credits: vec![],
        watch_url: None,
        letterboxd_url: None,
    };
    db.update_media_details(id, &long_input).unwrap();
    let detail = db.get_media_detail(id).unwrap();
    assert_eq!(
        detail.item.genres,
        strings(&["Science Fiction", "Drama", "Action", "Adventure"])
    );
    let options = db.get_filter_options(Some("movie")).unwrap();
    assert_eq!(
        options.genres,
        strings(&["Action", "Adventure", "Drama", "Science Fiction"])
    );
    drop(db);
    remove_db_files(&path);
}
