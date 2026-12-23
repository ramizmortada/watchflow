use super::helpers::*;
use super::*;

#[test]
fn resume_position_rules() {
    // No row -> start from the beginning.
    assert_eq!(resume_position(None, Some(7_200_000)), 0);
    // Below 15 s -> start from the beginning; 15 s exactly resumes.
    assert_eq!(
        resume_position(Some(&progress(14_999, Some(7_200_000), false)), None),
        0
    );
    assert_eq!(
        resume_position(Some(&progress(15_000, Some(7_200_000), false)), None),
        15_000
    );
    // Saved position is returned while outside the last 60 s.
    assert_eq!(
        resume_position(Some(&progress(600_000, Some(7_200_000), false)), Some(7_200_000)),
        600_000
    );
    // Inside the last 60 s -> start from the beginning; exactly 60 s left resumes.
    assert_eq!(
        resume_position(Some(&progress(7_140_001, Some(7_200_000), false)), None),
        0
    );
    assert_eq!(
        resume_position(Some(&progress(7_140_000, Some(7_200_000), false)), None),
        7_140_000
    );
    // Finished row -> start from the beginning.
    assert_eq!(
        resume_position(Some(&progress(600_000, Some(7_200_000), true)), None),
        0
    );
    // A known duration passed in wins over the duration saved on the row.
    assert_eq!(
        resume_position(Some(&progress(600_000, Some(7_200_000), false)), Some(610_000)),
        0
    );
    // No duration anywhere -> the saved position is used.
    assert_eq!(
        resume_position(Some(&progress(600_000, None, false)), None),
        600_000
    );
}

#[test]
fn completion_rules() {
    let hour = Some(3_600_000.0);
    // The last minute of the duration completes; just before does not.
    assert!(!is_completion(3_539_999.0, hour, false));
    assert!(is_completion(3_540_000.0, hour, false));
    // 90 % is still mid-playback: with ten minutes left nothing is marked.
    assert!(!is_completion(3_240_000.0, hour, false));
    // EOF completes even when the position never reached the tail.
    assert!(is_completion(10_000.0, hour, true));
    // Duration must be known and at least 60 s.
    assert!(!is_completion(3_600_000.0, None, true));
    assert!(!is_completion(59_000.0, Some(59_000.0), true));
    assert!(!is_completion(59_999.0, Some(59_999.0), false));
    assert!(is_completion(60_000.0, Some(60_000.0), true));
    // Very short playables use the last 10 % instead of a full minute.
    assert!(!is_completion(53_999.0, Some(60_000.0), false));
    assert!(is_completion(54_000.0, Some(60_000.0), false));
}

#[test]
fn completion_tracker_reports_only_once_per_session() {
    let mut tracker = CompletionTracker::default();
    assert!(!tracker.observe(1_000.0, Some(60_000.0), false));
    assert!(!tracker.completed());
    assert!(tracker.observe(55_000.0, Some(60_000.0), false));
    assert!(tracker.completed());
    // Further observations in the same session never report again.
    assert!(!tracker.observe(56_000.0, Some(60_000.0), false));
    assert!(!tracker.observe(60_000.0, Some(60_000.0), true));
}

fn memory_db() -> Database {
    let conn = Connection::open_in_memory().expect("open in-memory db");
    conn.execute_batch(
        "PRAGMA foreign_keys = ON;
         CREATE TABLE media_items (
             id INTEGER PRIMARY KEY AUTOINCREMENT,
             media_type TEXT NOT NULL,
             title TEXT NOT NULL,
             added_at TEXT NOT NULL
         );
         INSERT INTO media_items (media_type, title, added_at)
         VALUES ('movie', 'Test Movie', '2026-01-01T00:00:00Z');",
    )
    .expect("base schema");
    conn.execute_batch(PLAYBACK_PROGRESS_SQL)
        .expect("playback schema");
    conn.execute_batch(SUBTITLE_PREFS_SQL)
        .expect("subtitle prefs schema");
    let (manual_undo, playback_undo) = new_undo_maps();
    Database {
        conn: Mutex::new(conn),
        shared_keys_path: None,
        manual_undo,
        playback_undo,
    }
}

#[test]
fn playback_progress_round_trips_and_accumulates_watch_time() {
    let db = memory_db();
    let empty = db.get_playback_state(1, 0, 0, None).unwrap();
    assert!(empty.progress.is_none());
    assert_eq!(empty.resume_position_ms, 0);

    db.save_playback_progress(1, 0, 0, 600_000, Some(7_200_000), 5)
        .unwrap();
    let state = db.get_playback_state(1, 0, 0, None).unwrap();
    let row = state.progress.expect("row saved");
    assert_eq!(row.media_item_id, 1);
    assert_eq!(row.position_ms, 600_000);
    assert_eq!(row.duration_ms, Some(7_200_000));
    assert_eq!(row.watch_seconds, 5);
    assert_eq!(row.finished_at, None);
    assert_eq!(state.resume_position_ms, 600_000);

    // Upsert keeps one row, replaces the position, keeps the duration when
    // none is sent and adds the played seconds.
    db.save_playback_progress(1, 0, 0, 605_000, None, 5).unwrap();
    let state = db.get_playback_state(1, 0, 0, None).unwrap();
    let row = state.progress.unwrap();
    assert_eq!(row.position_ms, 605_000);
    assert_eq!(row.duration_ms, Some(7_200_000));
    assert_eq!(row.watch_seconds, 10);
    assert_eq!(state.resume_position_ms, 605_000);

    // Episode rows are keyed separately from the movie row.
    db.save_playback_progress(1, 1, 2, 300_000, Some(2_700_000), 5)
        .unwrap();
    assert_eq!(
        db.get_playback_state(1, 1, 2, None)
            .unwrap()
            .progress
            .unwrap()
            .position_ms,
        300_000
    );
    assert_eq!(
        db.get_playback_state(1, 0, 0, None)
            .unwrap()
            .progress
            .unwrap()
            .position_ms,
        605_000
    );

    // Clearing removes only that playable's bookmark.
    db.clear_playback_state(1, 0, 0).unwrap();
    let cleared = db.get_playback_state(1, 0, 0, None).unwrap();
    assert!(cleared.progress.is_none());
    assert_eq!(cleared.resume_position_ms, 0);
    assert!(db.get_playback_state(1, 1, 2, None).unwrap().progress.is_some());
}

#[test]
fn playback_progress_heartbeat_clears_finished_and_finished_rows_do_not_resume() {
    let db = memory_db();
    db.save_playback_progress(1, 0, 0, 7_100_000, Some(7_200_000), 5)
        .unwrap();
    // A finished row (complete_playable arrives in B3).
    {
        let conn = db.conn.lock().unwrap();
        conn.execute(
            "UPDATE playback_progress
             SET finished_at = '2026-01-02T00:00:00Z', position_ms = 0
             WHERE media_item_id = 1",
            [],
        )
        .unwrap();
    }
    let finished = db.get_playback_state(1, 0, 0, Some(7_200_000)).unwrap();
    let row = finished.progress.clone().unwrap();
    assert!(row.finished_at.is_some());
    assert_eq!(finished.resume_position_ms, 0);

    // First heartbeat of a rewatch clears finished_at and keeps the watch
    // total growing; a 5 s position is below the resume threshold.
    db.save_playback_progress(1, 0, 0, 5_000, Some(7_200_000), 5)
        .unwrap();
    let rewatch = db.get_playback_state(1, 0, 0, Some(7_200_000)).unwrap();
    let row = rewatch.progress.unwrap();
    assert_eq!(row.finished_at, None);
    assert_eq!(row.position_ms, 5_000);
    assert_eq!(row.watch_seconds, 10);
    assert_eq!(rewatch.resume_position_ms, 0);
}

#[test]
fn playback_progress_schema_is_added_to_an_existing_database() {
    let unique = format!(
        "watchflow-playback-schema-{}-{}.db",
        std::process::id(),
        Utc::now().timestamp_nanos_opt().unwrap_or(0)
    );
    let path = std::env::temp_dir().join(&unique);
    {
        // Existing database from before the player existed.
        let db = Database::init(path.clone()).unwrap();
        db.conn
            .lock()
            .unwrap()
            .execute_batch("DROP TABLE playback_progress")
            .unwrap();
    }
    {
        // Reopening adds the table and index again without touching data.
        let db = Database::init(path.clone()).unwrap();
        db.conn
            .lock()
            .unwrap()
            .execute(
                "INSERT INTO media_items (media_type, title, added_at)
                 VALUES ('movie', 'Old DB Movie', '2026-01-01T00:00:00Z')",
                [],
            )
            .unwrap();
        let state = db.get_playback_state(1, 0, 0, None).unwrap();
        assert!(state.progress.is_none());
        db.save_playback_progress(1, 0, 0, 120_000, Some(3_600_000), 5)
            .unwrap();
        assert_eq!(
            db.get_playback_state(1, 0, 0, None)
                .unwrap()
                .resume_position_ms,
            120_000
        );
        let conn = db.conn.lock().unwrap();
        let table: i64 = conn
            .query_row(
                "SELECT COUNT(*) FROM sqlite_master
                 WHERE type = 'table' AND name = 'playback_progress'",
                [],
                |r| r.get(0),
            )
            .unwrap();
        assert_eq!(table, 1);
        let index: i64 = conn
            .query_row(
                "SELECT COUNT(*) FROM sqlite_master
                 WHERE type = 'index' AND name = 'idx_playback_progress_updated'",
                [],
                |r| r.get(0),
            )
            .unwrap();
        assert_eq!(index, 1);
    }
    for suffix in ["", "-wal", "-shm"] {
        let _ = std::fs::remove_file(format!("{}{}", path.display(), suffix));
    }
}
