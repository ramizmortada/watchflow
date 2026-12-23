use super::helpers::*;
use super::*;

#[test]
fn removing_title_keeps_entries_as_snapshots() {
    let (db, path) = test_movie_db("snapshot_keep");
    db.conn
        .lock()
        .unwrap()
        .execute(
            "UPDATE media_items
             SET year = 2020, poster_local_path = '/posters/m.jpg', runtime = 123
             WHERE id = 1",
            [],
        )
        .unwrap();

    let saved = db
        .save_entry(&entry_input(Some("completed"), Some("A"), Some("Great")), &[])
        .unwrap();
    let entry_id = saved.entry_id;

    // While the title exists, entries report media_exists = true and read
    // live title fields.
    let live = db.list_all_entries(&empty_entries_query()).unwrap();
    assert_eq!(live.len(), 1);
    assert!(live[0].media_exists);
    assert_eq!(live[0].title, "Test Movie");
    assert_eq!(live[0].year, Some(2020));

    // Remove the title from the library (keep files -> path ignored).
    db.remove_media_items(&[1], true).unwrap();
    assert!(db.get_media_detail(1).is_err());

    // The entry survives as a detached snapshot.
    let entries = db.list_all_entries(&empty_entries_query()).unwrap();
    assert_eq!(entries.len(), 1);
    let entry = &entries[0];
    assert!(!entry.media_exists);
    assert_eq!(entry.media_item_id, 1);
    assert_eq!(entry.title, "Test Movie");
    assert_eq!(entry.media_type, "movie");
    assert_eq!(entry.year, Some(2020));
    assert_eq!(entry.poster_local_path.as_deref(), Some("/posters/m.jpg"));
    assert_eq!(entry.status.as_deref(), Some("completed"));
    assert_eq!(entry.tier.as_deref(), Some("A"));
    assert_eq!(entry.body.as_deref(), Some("Great"));

    let diary = db.get_unified_diary(&empty_diary_query()).unwrap();
    assert_eq!(diary.items.len(), 1);
    assert!(!diary.items[0].media_exists);
    assert_eq!(diary.items[0].title, "Test Movie");
    assert_eq!(diary.items[0].year, Some(2020));

    // Editing the detached entry still works and keeps its snapshot.
    let mut edit = entry_input(Some("completed"), Some("A"), Some("Updated"));
    edit.entry_id = Some(entry_id);
    db.save_entry(&edit, &[]).unwrap();
    let entries = db.list_all_entries(&empty_entries_query()).unwrap();
    assert_eq!(entries.len(), 1);
    assert_eq!(entries[0].body.as_deref(), Some("Updated"));
    assert_eq!(entries[0].title, "Test Movie");
    assert!(!entries[0].media_exists);

    // Creating a brand new entry for a removed title is rejected.
    let fresh = db.save_entry(&entry_input(None, None, Some("New")), &[]);
    assert!(fresh.is_err());

    drop(db);
    remove_db_files(&path);
}

#[test]
fn removing_title_without_ignoring_does_not_add_ignored_path() {
    let (db, path) = test_movie_db("snapshot_no_ignore");
    db.save_entry(&entry_input(Some("completed"), None, Some("Log")), &[])
        .unwrap();

    db.remove_media_items(&[1], false).unwrap();

    assert!(db.list_ignored_paths().unwrap().is_empty());
    let entries = db.list_all_entries(&empty_entries_query()).unwrap();
    assert_eq!(entries.len(), 1);
    assert!(!entries[0].media_exists);
    assert_eq!(entries[0].title, "Test Movie");

    drop(db);
    remove_db_files(&path);
}

#[test]
fn delete_files_keeps_tracked_title_and_prunes_untracked_orphans() {
    // Tracked title: files removed, title and tracking stay.
    let (db, path) = test_movie_db("delete_files_tracked");
    db.conn
        .lock()
        .unwrap()
        .execute(
            "UPDATE media_items
             SET track_status = 'completed', watch_status = 'completed',
                 tier = 'liked', is_favorite = 1
             WHERE id = 1",
            [],
        )
        .unwrap();
    let paths = db.list_media_file_paths(&[1]).unwrap();
    db.finish_delete_media_files(&[1], &paths).unwrap();

    let detail = db.get_media_detail(1).unwrap();
    assert!(detail.files.is_empty());
    assert_eq!(detail.item.track_status, "completed");
    assert_eq!(detail.item.tier.as_deref(), Some("liked"));
    assert!(detail.item.is_favorite);

    // Clearing tracking afterwards prunes the fileless untracked title.
    db.clear_media_tracking(1).unwrap();
    assert!(db.get_media_detail(1).is_err());

    drop(db);
    remove_db_files(&path);

    // Untracked title: row pruned, diary entry survives detached.
    let (db, path) = test_movie_db("delete_files_untracked");
    db.save_entry(&entry_input(None, None, Some("Log")), &[])
        .unwrap();
    let paths = db.list_media_file_paths(&[1]).unwrap();
    db.finish_delete_media_files(&[1], &paths).unwrap();

    assert!(db.get_media_detail(1).is_err());
    let entries = db.list_all_entries(&empty_entries_query()).unwrap();
    assert_eq!(entries.len(), 1);
    assert!(!entries[0].media_exists);
    assert_eq!(entries[0].title, "Test Movie");

    drop(db);
    remove_db_files(&path);
}

#[test]
fn untrack_clears_playback_progress_and_tracking_but_keeps_title_and_entries() {
    let (db, path) = test_show_db("untrack_reset");
    db.save_entry(&entry_input(Some("completed"), Some("A"), Some("Loved")), &[])
        .unwrap();
    db.save_playback_progress(1, 1, 1, 120_000, Some(2_400_000), 7)
        .unwrap();
    db.conn
        .lock()
        .unwrap()
        .execute(
            "UPDATE media_items
             SET want_to_watch = 1, planned_priority = 'up_next', is_favorite = 1
             WHERE id = 1",
            [],
        )
        .unwrap();
    assert!(query_i64(
        &db,
        "SELECT COUNT(*) FROM playback_progress WHERE media_item_id = 1"
    ) > 0);

    db.clear_media_tracking(1).unwrap();

    assert_eq!(
        query_i64(
            &db,
            "SELECT COUNT(*) FROM playback_progress WHERE media_item_id = 1"
        ),
        0
    );
    assert_eq!(
        query_i64(
            &db,
            "SELECT COUNT(*) FROM watched_episodes WHERE media_item_id = 1"
        ),
        0
    );
    assert_eq!(
        query_i64(
            &db,
            "SELECT COUNT(*) FROM media_files WHERE media_item_id = 1 AND watched != 0"
        ),
        0
    );

    let detail = db.get_media_detail(1).unwrap();
    assert_eq!(detail.item.track_status, "none");
    assert_eq!(detail.item.watch_status, "untracked");
    assert!(!detail.item.want_to_watch);
    assert!(detail.item.planned_priority.is_none());
    assert!(!detail.item.is_favorite);
    assert!(detail.item.tier.is_none());
    assert!(detail.item.paused.is_none());

    // Title and its diary entry both remain.
    let entries = db.list_all_entries(&empty_entries_query()).unwrap();
    assert_eq!(entries.len(), 1);
    assert!(entries[0].media_exists);
    assert_eq!(entries[0].body.as_deref(), Some("Loved"));

    drop(db);
    remove_db_files(&path);
}

#[test]
fn ignored_paths_manager_lists_titles_and_unignores() {
    let (db, path) = test_movie_db("ignored_mgr");
    assert_eq!(
        db.list_media_file_paths(&[1]).unwrap(),
        vec!["C:/movies/movie.mp4".to_string()]
    );
    assert!(db.list_ignored_paths().unwrap().is_empty());

    // Keep Files -> ignored path carries the title name.
    db.remove_media_items(&[1], true).unwrap();
    assert!(db.list_media_file_paths(&[1]).unwrap().is_empty());
    let ignored = db.list_ignored_paths().unwrap();
    assert_eq!(ignored.len(), 1);
    assert_eq!(ignored[0].file_path, "C:/movies/movie.mp4");
    assert_eq!(ignored[0].file_name, "movie.mp4");
    assert_eq!(ignored[0].title.as_deref(), Some("Test Movie"));
    assert!(!ignored[0].created_at.is_empty());

    // Single un-ignore removes only that path.
    db.unignore_path("C:/movies/movie.mp4").unwrap();
    assert!(db.list_ignored_paths().unwrap().is_empty());

    // Per-file ignore stores the title too.
    {
        let conn = db.conn.lock().unwrap();
        conn.execute_batch(
            "INSERT INTO media_items (id, media_type, title, year, added_at)
             VALUES (2, 'movie', 'Another Movie', 2021, '2026-01-01T00:00:00Z');
             INSERT INTO media_files (media_item_id, file_path, file_name, added_at)
             VALUES (2, 'D:/more/another.mkv', 'another.mkv', '2026-01-01T00:00:00Z');",
        )
        .unwrap();
    }
    let file_id = query_i64(&db, "SELECT MAX(id) FROM media_files");
    db.ignore_media_file(file_id).unwrap();
    let ignored = db.list_ignored_paths().unwrap();
    assert_eq!(ignored.len(), 1);
    assert_eq!(ignored[0].file_name, "another.mkv");
    assert_eq!(ignored[0].title.as_deref(), Some("Another Movie"));

    // Legacy/untitled rows show a null title but still un-ignore.
    {
        let conn = db.conn.lock().unwrap();
        conn.execute(
            "INSERT INTO ignored_paths (file_path, created_at, title)
             VALUES ('E:/legacy/old.mp4', '2026-01-01T00:00:00Z', NULL)",
            [],
        )
        .unwrap();
    }
    assert_eq!(db.list_ignored_paths().unwrap().len(), 2);
    assert_eq!(db.unignore_all_paths().unwrap(), 2);
    assert!(db.list_ignored_paths().unwrap().is_empty());

    drop(db);
    remove_db_files(&path);
}

#[test]
fn v3_provider_agnostic_migration_preserves_legacy_data_and_backs_up() {
    let dir = std::env::temp_dir().join(format!(
        "watchflow_v3_mig_{}_{}",
        std::process::id(),
        Utc::now().timestamp_nanos_opt().unwrap_or(0)
    ));
    std::fs::create_dir_all(&dir).unwrap();
    let path = dir.join("watchflow.db");

    // Create a pre-v3 legacy DB with NOT NULL tmdb_id on want_to_download and an existing media_item
    {
        let conn = Connection::open(&path).unwrap();
        conn.execute_batch(
            "
            CREATE TABLE settings (key TEXT PRIMARY KEY, value TEXT NOT NULL);
            INSERT INTO settings (key, value) VALUES ('schema_v2_tracker_migrated', 'true');
            CREATE TABLE watched_folders (id INTEGER PRIMARY KEY AUTOINCREMENT, path TEXT NOT NULL UNIQUE, media_hint TEXT NOT NULL DEFAULT 'auto', created_at TEXT NOT NULL);
            CREATE TABLE media_items (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                tmdb_id INTEGER,
                media_type TEXT NOT NULL,
                title TEXT NOT NULL,
                original_title TEXT,
                year INTEGER,
                overview TEXT,
                director TEXT,
                genres_json TEXT NOT NULL DEFAULT '[]',
                keywords_json TEXT NOT NULL DEFAULT '[]',
                cast_json TEXT NOT NULL DEFAULT '[]',
                rating REAL,
                runtime INTEGER,
                poster_local_path TEXT,
                backdrop_local_path TEXT,
                watch_status TEXT NOT NULL DEFAULT 'untracked',
                mood TEXT NOT NULL DEFAULT 'uncategorized',
                mood_locked INTEGER NOT NULL DEFAULT 0,
                last_watched_at TEXT,
                added_at TEXT NOT NULL
            );
            INSERT INTO media_items (id, tmdb_id, media_type, title, year, added_at)
            VALUES (1, 278, 'movie', 'The Shawshank Redemption', 1994, '2026-01-01T00:00:00Z');
            CREATE TABLE want_to_download (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                tmdb_id INTEGER NOT NULL,
                media_type TEXT NOT NULL,
                title TEXT NOT NULL,
                year INTEGER,
                director TEXT,
                genres_json TEXT NOT NULL DEFAULT '[]',
                runtime INTEGER,
                poster_local_path TEXT,
                overview TEXT,
                preferred_quality TEXT,
                added_at TEXT NOT NULL,
                is_available INTEGER NOT NULL DEFAULT 0,
                available_at TEXT,
                notified_read INTEGER NOT NULL DEFAULT 0,
                notified_cleared INTEGER NOT NULL DEFAULT 0,
                UNIQUE(tmdb_id, media_type)
            );
            INSERT INTO want_to_download (tmdb_id, media_type, title, year, added_at)
            VALUES (603, 'movie', 'The Matrix', 1999, '2026-01-01T00:00:00Z');
            ",
        )
        .unwrap();
    }

    let db = Database::init(path.clone()).unwrap();

    // Pre-v3 backup file must have been created
    assert!(dir.join("watchflow.db.bak-pre-v3").exists());

    // Legacy media_item preserved and findable via tmdb_id, then attachable with imdb_id
    let found_id = db.find_media_item_by_external_ids(None, Some(278), None, None, None, "movie");
    assert_eq!(found_id, Some(1));
    db.attach_external_ids(1, Some("tt0111161"), None, Some("tt0111161")).unwrap();
    assert_eq!(
        db.find_media_item_by_external_ids(Some("tt0111161"), None, None, None, None, "movie"),
        Some(1)
    );

    // Legacy want_to_download row preserved with external_key = 'tmdb:603'
    let mut wishlist = db.list_want_to_download().unwrap();
    assert_eq!(wishlist.len(), 1);
    assert_eq!(wishlist[0].tmdb_id, Some(603));
    assert_eq!(wishlist[0].external_key.as_deref(), Some("tmdb:603"));

    // New imdb-only want_to_download row (tmdb_id = None) succeeds
    db.upsert_want_to_download(&WantToDownloadItem {
        id: 0,
        tmdb_id: None,
        imdb_id: Some("tt0944947".to_string()),
        external_key: Some("imdb:tt0944947".to_string()),
        media_type: "tv".to_string(),
        title: "Game of Thrones".to_string(),
        year: Some(2011),
        director: None,
        genres: vec!["Drama".to_string()],
        runtime: Some(57),
        poster_local_path: None,
        overview: None,
        preferred_quality: None,
        added_at: String::new(),
        is_available: false,
        available_at: None,
        notified_read: false,
        notified_cleared: false,
        last_seen_season: None,
        last_seen_episode: None,
        latest_release_label: None,
        original_language: None,
        origin_country: vec![],
    })
    .unwrap();

    wishlist = db.list_want_to_download().unwrap();
    assert_eq!(wishlist.len(), 2);

    drop(db);
    let _ = std::fs::remove_dir_all(&dir);
}

#[test]
fn bidirectional_imdb_tmdb_lookup_prevents_duplicates() {
    let (db, path) = test_movie_db("bidir_crosswalk");

    // Case A: Added with TMDB ON (tmdb_id=27205 + imdb_id=tt1375666) -> looked up with TMDB OFF (imdb_id only)
    let id_a = db
        .ensure_discover_media_item(27205, "movie", "Inception", Some(2010), None)
        .unwrap();
    db.attach_external_ids(id_a, Some("tt1375666"), Some(27205), None)
        .unwrap();
    assert_eq!(
        db.find_media_item_by_external_ids(Some("tt1375666"), None, None, Some("Inception"), Some(2010), "movie"),
        Some(id_a)
    );

    // Case B: Added with TMDB OFF (imdb_id=tt0816692, tmdb_id=NULL) -> looked up with TMDB ON (tmdb_id=157336)
    let id_b = db
        .ensure_imported_media_item(None, Some("tt0816692"), "movie", "Interstellar", Some(2014), None)
        .unwrap();
    db.attach_external_ids(id_b, Some("tt0816692"), None, Some("tt0816692"))
        .unwrap();
    let matched = db.find_media_item_by_external_ids(
        Some("tt0816692"),
        Some(157336),
        None,
        Some("Interstellar"),
        Some(2014),
        "movie",
    );
    assert_eq!(matched, Some(id_b));
    db.attach_external_ids(id_b, Some("tt0816692"), Some(157336), None)
        .unwrap();
    assert_eq!(db.find_library_id_by_tmdb(157336, "movie"), Some(id_b));

    drop(db);
    remove_db_files(&path);
}
