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
    db.remove_media_items(&[1], true, false).unwrap();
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
fn entry_snapshots_follow_title_updates_and_freeze_on_remove() {
    let (db, path) = test_movie_db("snapshot_follow");
    db.save_entry(&entry_input(Some("completed"), Some("A"), Some("Log")), &[])
        .unwrap();

    // A rename (Fix Match / inline edit) shows up in entry views at once and
    // is carried into the detached snapshot when the title is removed.
    db.conn
        .lock()
        .unwrap()
        .execute(
            "UPDATE media_items
             SET title = 'Renamed Title', year = 2024, runtime = 95,
                 poster_local_path = '/posters/r.jpg'
             WHERE id = 1",
            [],
        )
        .unwrap();

    let live = db.list_all_entries(&empty_entries_query()).unwrap();
    assert_eq!(live.len(), 1);
    assert!(live[0].media_exists);
    assert_eq!(live[0].title, "Renamed Title");
    assert_eq!(live[0].year, Some(2024));
    assert_eq!(live[0].poster_local_path.as_deref(), Some("/posters/r.jpg"));

    let diary = db.get_unified_diary(&empty_diary_query()).unwrap();
    assert_eq!(diary.items[0].title, "Renamed Title");
    assert_eq!(diary.items[0].year, Some(2024));

    db.remove_media_items(&[1], true, false).unwrap();

    let detached = db.list_all_entries(&empty_entries_query()).unwrap();
    assert_eq!(detached.len(), 1);
    assert!(!detached[0].media_exists);
    assert_eq!(detached[0].title, "Renamed Title");
    assert_eq!(detached[0].year, Some(2024));
    assert_eq!(detached[0].poster_local_path.as_deref(), Some("/posters/r.jpg"));

    drop(db);
    remove_db_files(&path);
}

#[test]
fn removing_title_without_ignoring_does_not_add_ignored_path() {
    let (db, path) = test_movie_db("snapshot_no_ignore");
    db.save_entry(&entry_input(Some("completed"), None, Some("Log")), &[])
        .unwrap();

    db.remove_media_items(&[1], false, false).unwrap();

    assert!(db.list_ignored_paths().unwrap().is_empty());
    let entries = db.list_all_entries(&empty_entries_query()).unwrap();
    assert_eq!(entries.len(), 1);
    assert!(!entries[0].media_exists);
    assert_eq!(entries[0].title, "Test Movie");

    drop(db);
    remove_db_files(&path);
}

#[test]
fn removing_title_can_also_delete_its_entries() {
    let (db, path) = test_movie_db("remove_delete_entries");
    {
        let conn = db.conn.lock().unwrap();
        conn.execute(
            "INSERT INTO media_items (id, media_type, title, year, added_at)
             VALUES (2, 'movie', 'Other Movie', 2021, '2026-01-01T00:00:00Z')",
            [],
        )
        .unwrap();
    }
    db.save_entry(&entry_input(Some("completed"), Some("A"), Some("First")), &[])
        .unwrap();
    db.save_entry(&entry_input(Some("completed"), Some("B"), Some("Second")), &[])
        .unwrap();
    let mut other = entry_input(Some("completed"), None, Some("Unrelated"));
    other.media_item_id = 2;
    db.save_entry(&other, &[]).unwrap();

    db.remove_media_items(&[1], true, true).unwrap();

    assert!(db.get_media_detail(1).is_err());
    assert!(db.get_media_detail(2).is_ok());
    // Only the entries belonging to the removed title are gone.
    let entries = db.list_all_entries(&empty_entries_query()).unwrap();
    assert_eq!(entries.len(), 1);
    assert_eq!(entries[0].media_item_id, 2);
    assert_eq!(entries[0].title, "Other Movie");
    assert!(entries[0].media_exists);
    // Keeping files still remembers the removed path.
    let ignored = db.list_ignored_paths().unwrap();
    assert_eq!(ignored.len(), 1);
    assert_eq!(ignored[0].file_path, "C:/movies/movie.mp4");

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
    db.remove_media_items(&[1], true, false).unwrap();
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

fn diary_input(date: &str, tier: Option<&str>, body: Option<&str>) -> ImportDiaryEntryInput {
    ImportDiaryEntryInput {
        media_item_id: 1,
        logged_date: Some(date.to_string()),
        date_precision: None,
        is_rewatch: None,
        tier: tier.map(str::to_string),
        body: body.map(str::to_string),
        is_review: None,
        has_spoilers: None,
        tags: None,
    }
}

#[test]
fn import_diary_entries_dedupes_same_title_and_date() {
    let (db, path) = test_movie_db("diary_dedupe");

    let first = db
        .import_diary_entries(
            &[
                diary_input("2021-05-01", Some("loved"), Some("First watch")),
                diary_input("2021-05-01", Some("disliked"), Some("Duplicate")),
            ],
            "skip",
        )
        .unwrap();
    assert_eq!(first, ImportDiaryEntriesResult { inserted: 1, updated: 0, skipped: 1 });

    // Re-importing the same day skips and never changes tier or body.
    let again = db
        .import_diary_entries(&[diary_input("2021-05-01", Some("disliked"), Some("Replaced?"))], "skip")
        .unwrap();
    assert_eq!(again, ImportDiaryEntriesResult { inserted: 0, updated: 0, skipped: 1 });

    // A rewatch on another date is a real second entry.
    let rewatch = db
        .import_diary_entries(
            &[diary_input("2022-07-04", None, None)],
            "skip",
        )
        .unwrap();
    assert_eq!(rewatch, ImportDiaryEntriesResult { inserted: 1, updated: 0, skipped: 0 });

    let entries = db.list_entries_for_media(1).unwrap();
    assert_eq!(entries.len(), 2);
    let kept = entries
        .iter()
        .find(|e| e.logged_date.as_deref() == Some("2021-05-01"))
        .unwrap();
    assert_eq!(kept.tier.as_deref(), Some("loved"));
    assert_eq!(kept.body.as_deref(), Some("First watch"));
    assert_eq!(kept.date_precision.as_deref(), Some("day"));
    assert_eq!(kept.status.as_deref(), Some("completed"));
    assert!(kept.sync_dirty);
    // Snapshots are filled on insert.
    let (snap_title, snap_type): (String, String) = db
        .conn
        .lock()
        .unwrap()
        .query_row(
            "SELECT snapshot_title, snapshot_media_type FROM entries WHERE logged_date = '2021-05-01'",
            [],
            |r| Ok((r.get(0)?, r.get(1)?)),
        )
        .unwrap();
    assert_eq!(snap_title, "Test Movie");
    assert_eq!(snap_type, "movie");

    // The title itself is not touched by the diary batch import.
    assert_eq!(query_string(&db, "SELECT track_status FROM media_items WHERE id = 1"), "none");

    drop(db);
    remove_db_files(&path);
}

#[test]
fn import_diary_entries_fill_mode_only_fills_missing_fields() {
    let (db, path) = test_movie_db("diary_fill");

    // Existing entry with no tier and no body.
    db.save_entry(&entry_input(None, None, None), &[]).unwrap();

    let filled = db
        .import_diary_entries(
            &[ImportDiaryEntryInput {
                media_item_id: 1,
                logged_date: Some("2026-12-22".to_string()),
                date_precision: None,
                is_rewatch: Some(true),
                tier: Some("liked".to_string()),
                body: Some("  A review that was missing  ".to_string()),
                is_review: Some(true),
                has_spoilers: Some(true),
                tags: Some(vec!["sci-fi".to_string(), "  #Rewatch ".to_string(), "sci-fi".to_string()]),
            }],
            "fill",
        )
        .unwrap();
    assert_eq!(filled, ImportDiaryEntriesResult { inserted: 0, updated: 1, skipped: 0 });

    let entries = db.list_entries_for_media(1).unwrap();
    assert_eq!(entries.len(), 1);
    assert_eq!(entries[0].tier.as_deref(), Some("liked"));
    assert_eq!(entries[0].body.as_deref(), Some("A review that was missing"));
    assert!(entries[0].is_review);
    assert!(entries[0].has_spoilers);
    assert!(entries[0].is_rewatch);
    assert_eq!(entries[0].tags, vec!["sci-fi".to_string(), "Rewatch".to_string()]);
    assert_eq!(entries[0].entry_kind, "review");

    // Another fill with different values must not overwrite what is now set.
    let second = db
        .import_diary_entries(
            &[diary_input("2026-12-22", Some("disliked"), Some("Different review"))],
            "fill",
        )
        .unwrap();
    assert_eq!(second, ImportDiaryEntriesResult { inserted: 0, updated: 0, skipped: 1 });

    let entries = db.list_entries_for_media(1).unwrap();
    assert_eq!(entries[0].tier.as_deref(), Some("liked"));
    assert_eq!(entries[0].body.as_deref(), Some("A review that was missing"));

    drop(db);
    remove_db_files(&path);
}

#[test]
fn diary_import_keeps_existing_tier_and_completed_watchlist_guard() {
    let (db, path) = test_movie_db("diary_title_guard");

    // Existing entry has a tier but no body: fill adds only the body.
    db.save_entry(&entry_input(Some("completed"), Some("favorite"), None), &[]).unwrap();
    let filled = db
        .import_diary_entries(&[diary_input("2026-12-22", Some("disliked"), Some("Review body"))], "fill")
        .unwrap();
    assert_eq!(filled.updated, 1);
    let entries = db.list_entries_for_media(1).unwrap();
    assert_eq!(entries[0].tier.as_deref(), Some("favorite"));
    assert_eq!(entries[0].body.as_deref(), Some("Review body"));

    // Completed stays completed and is never put back on Want to Watch.
    db.apply_imported_tracker_fields(
        1,
        Some("completed"),
        None,
        None,
        Some("loved"),
        None,
        Some("2024-01-02"),
        false,
    )
    .unwrap();
    db.apply_imported_tracker_fields(1, None, Some(true), None, None, None, None, false)
        .unwrap();
    let row = item_row(&db, 1);
    assert_eq!(row.0, "completed");
    assert_eq!(row.1, 0);
    assert_eq!(row.7.as_deref(), Some("loved"));

    drop(db);
    remove_db_files(&path);
}

#[test]
fn entry_and_list_tags_round_trip() {
    let (db, path) = test_movie_db("tags_round_trip");

    // Save stores trimmed, deduped tags; editing without tags keeps them.
    let mut input = entry_input(None, None, None);
    input.tags = Some(vec![
        " Sci-Fi ".to_string(),
        "#sci-fi".to_string(),
        "   ".to_string(),
        "Rewatch".to_string(),
    ]);
    let saved = db.save_entry(&input, &[]).unwrap();
    let entries = db.list_entries_for_media(1).unwrap();
    assert_eq!(entries[0].tags, vec!["Sci-Fi".to_string(), "Rewatch".to_string()]);

    let mut edit = entry_input(Some("completed"), None, None);
    edit.entry_id = Some(saved.entry_id);
    db.save_entry(&edit, &[]).unwrap();
    assert_eq!(
        db.list_entries_for_media(1).unwrap()[0].tags,
        vec!["Sci-Fi".to_string(), "Rewatch".to_string()]
    );

    // Explicit empty list clears tags in the editors.
    edit.entry_id = Some(saved.entry_id);
    edit.tags = Some(vec![]);
    db.save_entry(&edit, &[]).unwrap();
    assert!(db.list_entries_for_media(1).unwrap()[0].tags.is_empty());

    // Diary listings expose tags too.
    let mut imported = diary_input("2025-01-01", Some("liked"), Some("With tags"));
    imported.tags = Some(vec!["festival".to_string()]);
    db.import_diary_entries(&[imported], "skip").unwrap();
    let all = db
        .list_all_entries(&EntriesQuery {
            media_type: None,
            entry_type: None,
            status: None,
            tier: None,
            sort_by: None,
            search: None,
        })
        .unwrap();
    let tagged = all
        .iter()
        .find(|e| e.logged_date.as_deref() == Some("2025-01-01"))
        .unwrap();
    assert_eq!(tagged.tags, vec!["festival".to_string()]);

    // Lists store tags on create/update and copy them on duplicate.
    let list = db
        .create_custom_list(
            "Tagged List",
            None,
            Some(&["favorites".to_string(), " mini ".to_string()]),
            "standard",
            "media",
        )
        .unwrap();
    assert_eq!(list.tags, vec!["favorites".to_string(), "mini".to_string()]);

    let updated = db
        .update_custom_list(
            list.id,
            "Tagged List",
            None,
            Some(&["new-tag".to_string()]),
            "standard",
            None,
            None,
        )
        .unwrap();
    assert_eq!(updated.tags, vec!["new-tag".to_string()]);

    let dup = db.duplicate_custom_list(list.id, None).unwrap();
    assert_eq!(dup.tags, vec!["new-tag".to_string()]);

    drop(db);
    remove_db_files(&path);
}

#[test]
fn tag_management_lists_renames_and_deletes() {
    let (db, path) = test_movie_db("tag_management");

    // Entry whose only content is tags (no body, tier, or status).
    let mut only_tags = entry_input(None, None, None);
    only_tags.tags = Some(vec!["Sci-Fi".to_string(), "Rewatch".to_string()]);
    let saved = db.save_entry(&only_tags, &[]).unwrap();
    let entry_id = saved.entry_id;

    // Diary entry carrying both casings plus the future merged name.
    let mut second = diary_input("2025-02-02", Some("liked"), Some("Body"));
    second.tags = Some(vec![
        "sci-fi".to_string(),
        "Science Fiction".to_string(),
    ]);
    db.import_diary_entries(&[second], "skip").unwrap();

    let list = db
        .create_custom_list(
            "Tagged",
            None,
            Some(&["sci-fi".to_string(), "Favorites".to_string()]),
            "standard",
            "media",
        )
        .unwrap();

    let tag_pairs = |db: &Database| -> Vec<(String, i64)> {
        db.list_all_tags()
            .unwrap()
            .into_iter()
            .map(|t| (t.name, t.count))
            .collect()
    };
    assert_eq!(
        tag_pairs(&db),
        vec![
            ("Sci-Fi".to_string(), 3),
            ("Favorites".to_string(), 1),
            ("Rewatch".to_string(), 1),
            ("Science Fiction".to_string(), 1),
        ]
    );

    // Rename merges case-insensitively and dedupes on items that had both names.
    db.rename_tag("sci-fi", "Science Fiction").unwrap();
    assert_eq!(
        tag_pairs(&db),
        vec![
            ("Science Fiction".to_string(), 3),
            ("Favorites".to_string(), 1),
            ("Rewatch".to_string(), 1),
        ]
    );
    let entry = db.list_entries_for_media(1).unwrap().into_iter().next().unwrap();
    assert_eq!(entry.id, entry_id);
    assert_eq!(
        entry.tags,
        vec!["Science Fiction".to_string(), "Rewatch".to_string()]
    );
    assert!(entry.body.is_none());
    assert!(entry.tier.is_none());
    let lists = db.list_custom_lists().unwrap();
    let list_tags = &lists.iter().find(|l| l.id == list.id).unwrap().tags;
    assert_eq!(
        list_tags,
        &vec!["Science Fiction".to_string(), "Favorites".to_string()]
    );

    // The merge keeps a single copy even on the diary entry that had both tags.
    let diary_entry = db
        .list_entries_for_media(1)
        .unwrap()
        .into_iter()
        .find(|e| e.id != entry_id)
        .unwrap();
    assert_eq!(diary_entry.tags, vec!["Science Fiction".to_string()]);

    // Case-only rename updates the stored casing.
    db.rename_tag("rewatch", "ReWatch").unwrap();
    assert!(tag_pairs(&db).iter().any(|(name, count)| name == "ReWatch" && *count == 1));
    assert!(!tag_pairs(&db).iter().any(|(name, _)| name == "Rewatch"));

    // Unknown / empty tags are rejected.
    assert!(db.rename_tag("", "x").is_err());
    assert!(db.rename_tag("rewatch", "  ").is_err());
    assert!(db.rename_tag("missing", "x").is_err());
    assert!(db.delete_tag("missing").is_err());

    // Deleting a tag strips it from entries and lists, leaving the rest intact.
    db.delete_tag("science fiction").unwrap();
    assert_eq!(
        tag_pairs(&db),
        vec![
            ("Favorites".to_string(), 1),
            ("ReWatch".to_string(), 1),
        ]
    );
    db.delete_tag("ReWatch").unwrap();
    let entry = db.list_entries_for_media(1).unwrap().into_iter().next().unwrap();
    // A tag-only entry still exists, just without tags.
    assert_eq!(entry.id, entry_id);
    assert!(entry.tags.is_empty());
    assert!(entry.body.is_none());
    assert_eq!(
        tag_pairs(&db),
        vec![("Favorites".to_string(), 1)]
    );

    drop(db);
    remove_db_files(&path);
}

#[test]
fn bulk_entry_and_list_tag_operations() {
    let (db, path) = test_movie_db("bulk_tags");

    let mut a = entry_input(Some("completed"), Some("A"), Some("A body"));
    a.tags = Some(vec!["Sci-Fi".to_string(), "Rewatch".to_string()]);
    let a_saved = db.save_entry(&a, &[]).unwrap();
    let mut b = entry_input(None, None, Some("B body"));
    b.tags = Some(vec!["sci-fi".to_string(), "Draft".to_string()]);
    let b_saved = db.save_entry(&b, &[]).unwrap();
    let c_saved = db.save_entry(&entry_input(None, None, None), &[]).unwrap();

    // Add to both; remove wins unless the same tag is also being added.
    let updated = db
        .bulk_update_entry_tags(
            &[a_saved.entry_id, c_saved.entry_id, 9999],
            &["Favorite".to_string(), "Rewatch".to_string()],
            &["REWATCH".to_string()],
        )
        .unwrap();
    assert_eq!(updated, 2);

    let tags_for = |entry_id: i64| -> Vec<String> {
        db.list_entries_for_media(1)
            .unwrap()
            .into_iter()
            .find(|e| e.id == entry_id)
            .unwrap()
            .tags
    };
    // Removing "Rewatch" then re-adding it keeps a single copy.
    assert_eq!(
        tags_for(a_saved.entry_id),
        vec![
            "Sci-Fi".to_string(),
            "Favorite".to_string(),
            "Rewatch".to_string()
        ]
    );
    assert_eq!(
        tags_for(c_saved.entry_id),
        vec!["Favorite".to_string(), "Rewatch".to_string()]
    );
    // Entries not in the id list are untouched.
    assert_eq!(
        tags_for(b_saved.entry_id),
        vec!["sci-fi".to_string(), "Draft".to_string()]
    );
    // Body/tier are preserved.
    let a_row = db
        .list_entries_for_media(1)
        .unwrap()
        .into_iter()
        .find(|e| e.id == a_saved.entry_id)
        .unwrap();
    assert_eq!(a_row.body.as_deref(), Some("A body"));
    assert_eq!(a_row.tier.as_deref(), Some("A"));
    // No-op calls report 0 and unknown ids don't count.
    assert_eq!(
        db.bulk_update_entry_tags(&[], &["X".to_string()], &[])
            .unwrap(),
        0
    );
    assert_eq!(
        db.bulk_update_entry_tags(&[9999], &[], &["x".to_string()])
            .unwrap(),
        0
    );

    // Lists: remove + add across two lists, leaving a third alone.
    let l1 = db
        .create_custom_list(
            "One",
            None,
            Some(&["Favorites".to_string(), "Keep".to_string()]),
            "standard",
            "media",
        )
        .unwrap();
    let l2 = db
        .create_custom_list("Two", None, Some(&["favorites".to_string()]), "standard", "person")
        .unwrap();
    let l3 = db
        .create_custom_list("Three", None, Some(&["Other".to_string()]), "standard", "media")
        .unwrap();
    let updated_lists = db
        .bulk_update_list_tags(
            &[l1.id, l2.id],
            &["Shared".to_string()],
            &["favorites".to_string()],
        )
        .unwrap();
    assert_eq!(updated_lists, 2);
    let list_tags = |list_id: i64| -> Vec<String> {
        db.list_custom_lists()
            .unwrap()
            .into_iter()
            .find(|l| l.id == list_id)
            .unwrap()
            .tags
    };
    assert_eq!(
        list_tags(l1.id),
        vec!["Keep".to_string(), "Shared".to_string()]
    );
    assert_eq!(list_tags(l2.id), vec!["Shared".to_string()]);
    assert_eq!(list_tags(l3.id), vec!["Other".to_string()]);

    // Bulk mode switch: ranked on two lists, standard back on one, unknown
    // ids and empty input are no-ops.
    let list_mode = |list_id: i64| -> String {
        db.list_custom_lists()
            .unwrap()
            .into_iter()
            .find(|l| l.id == list_id)
            .unwrap()
            .list_mode
    };
    assert_eq!(
        db.bulk_update_custom_list_mode(&[l1.id, l2.id, 9999], "ranked")
            .unwrap(),
        2
    );
    assert_eq!(list_mode(l1.id), "ranked");
    assert_eq!(list_mode(l2.id), "ranked");
    assert_eq!(list_mode(l3.id), "standard");
    assert_eq!(
        db.bulk_update_custom_list_mode(&[l2.id], "standard")
            .unwrap(),
        1
    );
    assert_eq!(list_mode(l2.id), "standard");
    // Unknown modes normalize to standard.
    assert_eq!(
        db.bulk_update_custom_list_mode(&[l1.id], "bogus").unwrap(),
        1
    );
    assert_eq!(list_mode(l1.id), "standard");
    assert_eq!(db.bulk_update_custom_list_mode(&[], "ranked").unwrap(), 0);

    // Bulk deletes only remove the requested rows.
    assert_eq!(
        db.bulk_delete_entries(&[a_saved.entry_id, c_saved.entry_id, 9999])
            .unwrap(),
        2
    );
    let remaining = db.list_entries_for_media(1).unwrap();
    assert_eq!(remaining.len(), 1);
    assert_eq!(remaining[0].id, b_saved.entry_id);

    assert_eq!(db.bulk_delete_custom_lists(&[l1.id, 9999]).unwrap(), 1);
    let remaining_lists = db.list_custom_lists().unwrap();
    assert_eq!(remaining_lists.len(), 2);
    assert!(remaining_lists.iter().all(|l| l.id != l1.id));
    assert_eq!(db.bulk_delete_custom_lists(&[]).unwrap(), 0);

    drop(db);
    remove_db_files(&path);
}

#[test]
fn imported_rating_and_ranked_list_items_apply() {
    let (db, path) = test_movie_db("rating_ranked_list");

    // A new title can be completed with a mapped tier in one import call.
    let rated_id = db
        .ensure_imported_media_item(
            None,
            Some("letterboxd:rated-one:2020"),
            "movie",
            "Rated One",
            Some(2020),
            None,
        )
        .unwrap();
    let updated = db
        .apply_imported_tracker_fields(
            rated_id,
            Some("completed"),
            Some(false),
            None,
            Some("loved"),
            None,
            Some("2024-01-15"),
            true,
        )
        .unwrap();
    assert!(updated);
    let row = item_row(&db, rated_id);
    assert_eq!(row.0, "completed");
    assert_eq!(row.1, 0);
    assert_eq!(row.3.as_deref(), Some("2024-01-15"));
    assert_eq!(row.7.as_deref(), Some("loved"));

    // Re-importing with skip_existing leaves the existing tier untouched.
    let skipped = db
        .apply_imported_tracker_fields(
            rated_id,
            Some("completed"),
            Some(false),
            None,
            Some("disliked"),
            None,
            None,
            true,
        )
        .unwrap();
    assert!(!skipped);
    assert_eq!(item_row(&db, rated_id).7.as_deref(), Some("loved"));

    // Ranked custom list keeps explicit sort order and notes, and drops duplicates.
    let list = db
        .create_custom_list(
            "Mini Favorites",
            Some("A synthetic ranked list"),
            Some(&["favorites".to_string()]),
            "ranked",
            "media",
        )
        .unwrap();
    assert_eq!(list.list_mode, "ranked");
    assert_eq!(list.tags, vec!["favorites".to_string()]);

    let second_id = {
        let conn = db.conn.lock().unwrap();
        conn.execute(
            "INSERT INTO media_items (media_type, title, added_at)
             VALUES ('movie', 'Second Movie', '2026-01-01T00:00:00Z')",
            [],
        )
        .unwrap();
        conn.last_insert_rowid()
    };

    let inserted = db
        .add_media_ids_to_list(
            list.id,
            &[
                (second_id, Some("Second note".to_string()), None, Some(2)),
                (1, Some("First note".to_string()), None, Some(1)),
                (1, Some("Duplicate ignored".to_string()), None, Some(3)),
            ],
        )
        .unwrap();
    assert_eq!(inserted, 2);

    let detail = db.get_custom_list_detail(list.id).unwrap();
    let order: Vec<(i64, i64)> = detail
        .items
        .iter()
        .map(|item| (item.media_item_id, item.sort_order))
        .collect();
    assert_eq!(order, vec![(1, 1), (second_id, 2)]);
    assert_eq!(detail.items[0].notes.as_deref(), Some("First note"));
    assert_eq!(detail.items[1].notes.as_deref(), Some("Second note"));

    drop(db);
    remove_db_files(&path);
}

#[test]
fn diary_and_entries_are_not_capped_at_500() {
    let (db, path) = test_movie_db("entries_no_cap");
    {
        let conn = db.conn.lock().unwrap();
        for i in 0..620 {
            let year = 2023 + i / 336;
            let rem = i % 336;
            let month = rem / 28 + 1;
            let day = rem % 28 + 1;
            let logged = format!("{year}-{month:02}-{day:02}");
            conn.execute(
                "INSERT INTO entries (media_item_id, status, logged_date, created_at, updated_at)
                 VALUES (1, 'completed', ?1, '2024-01-01T00:00:00Z', '2024-01-01T00:00:00Z')",
                params![logged],
            )
            .unwrap();
        }
    }

    let entries = db.list_all_entries(&empty_entries_query()).unwrap();
    assert_eq!(entries.len(), 620);

    let diary = db.get_unified_diary(&empty_diary_query()).unwrap();
    assert_eq!(diary.items.len(), 620);
    assert_eq!(diary.total_logs, 620);
    assert_eq!(diary.total_reviews, 0);
    assert_eq!(diary.available_years, vec![2024, 2023]);
    assert_eq!(
        diary.available_months.iter().map(|m| m.count).sum::<usize>(),
        620
    );

    drop(db);
    remove_db_files(&path);
}
