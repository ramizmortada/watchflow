use super::playback::{resume_position, is_resumable_position, pick_next_episode, is_completion, CompletionTracker, PLAYBACK_PROGRESS_SQL, SUBTITLE_PREFS_SQL, SUBTITLE_DELAY_MAX_MS};
use crate::models::*;
use rusqlite::{params, Connection};
use chrono::Utc;
use std::sync::Mutex;

    use super::*;

    fn progress(position_ms: i64, duration_ms: Option<i64>, finished: bool) -> PlaybackProgress {
        PlaybackProgress {
            media_item_id: 1,
            season_number: 0,
            episode_number: 0,
            position_ms,
            duration_ms,
            watch_seconds: 0,
            finished_at: finished.then(|| "2026-01-01T00:00:00Z".to_string()),
            updated_at: "2026-01-01T00:00:00Z".to_string(),
        }
    }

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

    #[test]
    fn subtitle_prefs_schema_is_added_to_an_existing_database() {
        let unique = format!(
            "watchflow-subtitle-prefs-schema-{}-{}.db",
            std::process::id(),
            Utc::now().timestamp_nanos_opt().unwrap_or(0)
        );
        let path = std::env::temp_dir().join(&unique);
        {
            // Existing database from before C4.
            let db = Database::init(path.clone()).unwrap();
            db.conn
                .lock()
                .unwrap()
                .execute_batch("DROP TABLE subtitle_prefs")
                .unwrap();
        }
        {
            // Reopening adds the table again without touching existing data.
            let db = Database::init(path.clone()).unwrap();
            db.set_subtitle_delay_ms("c:\\videos\\movie.mkv", 750)
                .unwrap();
            assert_eq!(db.get_subtitle_delay_ms("c:\\videos\\movie.mkv").unwrap(), 750);
            let conn = db.conn.lock().unwrap();
            let cols: Vec<String> = conn
                .prepare("PRAGMA table_info(subtitle_prefs)")
                .unwrap()
                .query_map([], |r| r.get::<_, String>(1))
                .unwrap()
                .flatten()
                .collect();
            assert_eq!(cols, vec!["file_key", "delay_ms", "sub_track", "audio_track"]);
        }
        for suffix in ["", "-wal", "-shm"] {
            let _ = std::fs::remove_file(format!("{}{}", path.display(), suffix));
        }
    }

    #[test]
    fn subtitle_delay_round_trips_is_per_playable_and_clamps() {
        let db = memory_db();
        // Nothing stored: no delay.
        assert_eq!(db.get_subtitle_delay_ms("c:\\videos\\a.mkv").unwrap(), 0);

        db.set_subtitle_delay_ms("c:\\videos\\a.mkv", 1_500).unwrap();
        db.set_subtitle_delay_ms("c:\\videos\\b.mkv", -200).unwrap();
        assert_eq!(db.get_subtitle_delay_ms("c:\\videos\\a.mkv").unwrap(), 1_500);
        assert_eq!(db.get_subtitle_delay_ms("c:\\videos\\b.mkv").unwrap(), -200);

        // Upsert replaces the value; reset keeps the row at 0.
        db.set_subtitle_delay_ms("c:\\videos\\a.mkv", 900).unwrap();
        assert_eq!(db.get_subtitle_delay_ms("c:\\videos\\a.mkv").unwrap(), 900);
        db.set_subtitle_delay_ms("c:\\videos\\a.mkv", 0).unwrap();
        assert_eq!(db.get_subtitle_delay_ms("c:\\videos\\a.mkv").unwrap(), 0);
        let rows: i64 = db
            .conn
            .lock()
            .unwrap()
            .query_row("SELECT COUNT(*) FROM subtitle_prefs", [], |r| r.get(0))
            .unwrap();
        assert_eq!(rows, 2);

        // Values beyond ±60 s are clamped on save and on read.
        db.set_subtitle_delay_ms("c:\\videos\\a.mkv", 10_000_000).unwrap();
        assert_eq!(db.get_subtitle_delay_ms("c:\\videos\\a.mkv").unwrap(), SUBTITLE_DELAY_MAX_MS);
        db.set_subtitle_delay_ms("c:\\videos\\b.mkv", -10_000_000).unwrap();
        assert_eq!(db.get_subtitle_delay_ms("c:\\videos\\b.mkv").unwrap(), -SUBTITLE_DELAY_MAX_MS);
        db.conn
            .lock()
            .unwrap()
            .execute(
                "UPDATE subtitle_prefs SET delay_ms = 999999 WHERE file_key = 'c:\\videos\\a.mkv'",
                [],
            )
            .unwrap();
        assert_eq!(db.get_subtitle_delay_ms("c:\\videos\\a.mkv").unwrap(), SUBTITLE_DELAY_MAX_MS);
    }

    #[test]
    fn player_prefs_round_trip_and_clamp() {
        let path = temp_db_path("player-prefs.db");
        {
            let db = Database::init(path.clone()).unwrap();
            // Nothing stored: defaults (80 %, 1×, windowed).
            let defaults = db.get_player_prefs().unwrap();
            assert_eq!(defaults.volume, 80);
            assert_eq!(defaults.speed, 1.0);
            assert!(!defaults.fullscreen);

            db.set_player_prefs(&crate::models::PlayerPrefs {
                volume: 35,
                speed: 1.25,
                fullscreen: true,
            })
            .unwrap();
            let saved = db.get_player_prefs().unwrap();
            assert_eq!(saved.volume, 35);
            assert_eq!(saved.speed, 1.25);
            assert!(saved.fullscreen);

            // Out-of-range values are clamped on save and on read.
            db.set_player_prefs(&crate::models::PlayerPrefs {
                volume: 250,
                speed: 99.0,
                fullscreen: false,
            })
            .unwrap();
            let clamped = db.get_player_prefs().unwrap();
            assert_eq!(clamped.volume, 100);
            assert_eq!(clamped.speed, 4.0);
            assert!(!clamped.fullscreen);
            db.set_player_prefs(&crate::models::PlayerPrefs {
                volume: 10,
                speed: 0.01,
                fullscreen: false,
            })
            .unwrap();
            assert_eq!(db.get_player_prefs().unwrap().speed, 0.25);
            // Garbage in the table falls back to the defaults.
            db.conn
                .lock()
                .unwrap()
                .execute_batch(
                    "UPDATE settings SET value = 'garbage' WHERE key = 'player_volume';
                     UPDATE settings SET value = 'NaN' WHERE key = 'player_speed';",
                )
                .unwrap();
            let recovered = db.get_player_prefs().unwrap();
            assert_eq!(recovered.volume, 80);
            assert_eq!(recovered.speed, 1.0);
        }
        remove_db_files(&path);
    }

    #[test]
    fn track_prefs_round_trip_and_keep_delay() {
        let path = temp_db_path("track-prefs.db");
        {
        let db = Database::init(path.clone()).unwrap();
        let empty = db.get_track_prefs("c:\\videos\\a.mkv").unwrap();
        assert_eq!(empty.audio_track, None);
        assert_eq!(empty.sub_track, None);

        // A new row keeps the default delay (0) and round-trips both tracks.
        db.set_track_pref("c:\\videos\\a.mkv", "audio", Some("en||ac3"))
            .unwrap();
        db.set_track_pref("c:\\videos\\a.mkv", "sub", Some("ar||subrip"))
            .unwrap();
        let prefs = db.get_track_prefs("c:\\videos\\a.mkv").unwrap();
        assert_eq!(prefs.audio_track.as_deref(), Some("en||ac3"));
        assert_eq!(prefs.sub_track.as_deref(), Some("ar||subrip"));
        assert_eq!(db.get_subtitle_delay_ms("c:\\videos\\a.mkv").unwrap(), 0);

        // Setting a track keeps the stored subtitle delay, and setting a delay
        // keeps the stored tracks.
        db.set_subtitle_delay_ms("c:\\videos\\a.mkv", 500).unwrap();
        db.set_track_pref("c:\\videos\\a.mkv", "sub", Some("off")).unwrap();
        assert_eq!(db.get_subtitle_delay_ms("c:\\videos\\a.mkv").unwrap(), 500);
        assert_eq!(
            db.get_track_prefs("c:\\videos\\a.mkv").unwrap().sub_track.as_deref(),
            Some("off")
        );
        db.set_subtitle_delay_ms("c:\\videos\\a.mkv", 750).unwrap();
        let kept = db.get_track_prefs("c:\\videos\\a.mkv").unwrap();
        assert_eq!(kept.audio_track.as_deref(), Some("en||ac3"));
        assert_eq!(kept.sub_track.as_deref(), Some("off"));

        // Per-playable: another file has nothing stored.
        assert_eq!(db.get_track_prefs("c:\\videos\\b.mkv").unwrap().audio_track, None);

        // Whitespace/control characters are trimmed; blank clears the field.
        db.set_track_pref("c:\\videos\\a.mkv", "audio", Some("  en||ac3\u{0007} "))
            .unwrap();
        assert_eq!(
            db.get_track_prefs("c:\\videos\\a.mkv").unwrap().audio_track.as_deref(),
            Some("en||ac3")
        );
        db.set_track_pref("c:\\videos\\a.mkv", "audio", Some("   ")).unwrap();
        assert_eq!(db.get_track_prefs("c:\\videos\\a.mkv").unwrap().audio_track, None);
        assert!(db.set_track_pref("c:\\videos\\a.mkv", "video", Some("x")).is_err());
        }
        remove_db_files(&path);
    }

    #[test]
    fn screenshots_add_list_and_cascade_with_title() {
        let path = temp_db_path("screenshots.db");
        {
            let db = Database::init(path.clone()).unwrap();
            let media_id = {
                let conn = db.conn.lock().unwrap();
                conn.execute(
                    "INSERT INTO media_items (media_type, title, added_at)
                     VALUES ('movie', 'Screenshot Movie', '2026-01-01T00:00:00Z')",
                    [],
                )
                .unwrap();
                conn.last_insert_rowid()
            };

            // Untracked captures get a row but are not listed under any title.
            let untracked = db
                .add_screenshot(None, "  C:\\shots\\free.png  ", -50, None, None)
                .unwrap();
            assert_eq!(untracked.media_item_id, None);
            assert_eq!(untracked.file_path, "C:\\shots\\free.png");
            assert_eq!(untracked.position_ms, 0);
            assert_eq!(untracked.source_path, None);
            assert!(db.list_screenshots(media_id).unwrap().is_empty());

            let meta = crate::models::PlaybackMeta {
                media_item_id: Some(media_id),
                season: Some(0),
                episode: Some(0),
                file_id: Some(42),
                episode_title: Some("Pilot".to_string()),
                runtime: Some(45),
                ..Default::default()
            };
            let first = db
                .add_screenshot(
                    Some(media_id),
                    "C:\\videos\\movie - 1.png",
                    61_000,
                    Some("  C:\\videos\\movie.mkv  "),
                    Some(&meta),
                )
                .unwrap();
            let second = db
                .add_screenshot(
                    Some(media_id),
                    "C:\\videos\\movie - 2.png",
                    125_500,
                    None,
                    None,
                )
                .unwrap();
            assert_eq!(first.media_item_id, Some(media_id));
            assert_eq!(first.position_ms, 61_000);
            assert_eq!(first.source_path.as_deref(), Some("C:\\videos\\movie.mkv"));
            assert_eq!(first.season, Some(0));
            assert_eq!(first.episode, Some(0));
            assert_eq!(first.file_id, Some(42));
            assert_eq!(first.episode_title.as_deref(), Some("Pilot"));
            assert_eq!(first.runtime, Some(45));
            assert!(!first.created_at.is_empty());

            // Newest first; another title sees none of them.
            let listed = db.list_screenshots(media_id).unwrap();
            assert_eq!(listed.len(), 2);
            assert_eq!(listed[0].id, second.id);
            assert_eq!(listed[0].file_path, "C:\\videos\\movie - 2.png");
            assert_eq!(listed[0].source_path, None);
            assert_eq!(listed[1].id, first.id);
            assert_eq!(listed[1].source_path.as_deref(), Some("C:\\videos\\movie.mkv"));
            assert_eq!(listed[1].file_id, Some(42));

            // Deleting the title removes its screenshot rows (ON DELETE CASCADE).
            db.conn
                .lock()
                .unwrap()
                .execute("DELETE FROM media_items WHERE id = ?1", params![media_id])
                .unwrap();
            assert!(db.list_screenshots(media_id).unwrap().is_empty());
            assert!(db
                .add_screenshot(Some(999_999), "C:\\x.png", 0, None, None)
                .is_err());
            assert!(db.add_screenshot(None, "   ", 0, None, None).is_err());
        }
        remove_db_files(&path);
    }

    #[test]
    fn screenshots_delete_rows_by_id() {
        let path = temp_db_path("screenshots-delete.db");
        {
            let db = Database::init(path.clone()).unwrap();
            let a = db
                .add_screenshot(None, "C:\\shots\\a.png", 1000, None, None)
                .unwrap();
            let b = db
                .add_screenshot(None, "C:\\shots\\b.png", 2000, None, None)
                .unwrap();
            let c = db
                .add_screenshot(None, "C:\\shots\\c.png", 3000, None, None)
                .unwrap();
            let found = db.get_screenshots_by_ids(&[a.id, c.id, 999_999]).unwrap();
            assert_eq!(found.len(), 2);
            assert_eq!(found[0].id, a.id);
            assert_eq!(found[1].file_path, "C:\\shots\\c.png");
            assert!(db.get_screenshots_by_ids(&[]).unwrap().is_empty());
            assert_eq!(
                db.delete_screenshot_rows(&[a.id, c.id, 999_999]).unwrap(),
                2
            );
            let left = db.get_screenshots_by_ids(&[a.id, b.id, c.id]).unwrap();
            assert_eq!(left.len(), 1);
            assert_eq!(left[0].id, b.id);
            assert_eq!(db.delete_screenshot_rows(&[]).unwrap(), 0);
        }
        remove_db_files(&path);
    }

    #[test]
    fn screenshot_dir_round_trip() {
        let path = temp_db_path("screenshot-dir.db");
        {
            let db = Database::init(path.clone()).unwrap();
            assert_eq!(db.get_screenshot_dir().unwrap(), "");
            assert_eq!(
                db.set_screenshot_dir("  D:\\Shots\u{0007}  ").unwrap(),
                "D:\\Shots"
            );
            assert_eq!(db.get_screenshot_dir().unwrap(), "D:\\Shots");
            // Blank resets to the default (title folder beside the video).
            assert_eq!(db.set_screenshot_dir("   ").unwrap(), "");
            assert_eq!(db.get_screenshot_dir().unwrap(), "");
        }
        remove_db_files(&path);
    }

    #[test]
    fn mini_position_round_trip() {
        let path = temp_db_path("mini-position.db");
        {
            let db = Database::init(path.clone()).unwrap();
            assert_eq!(db.get_mini_position().unwrap(), None);
            db.set_mini_position(-1920, 140).unwrap();
            assert_eq!(db.get_mini_position().unwrap(), Some((-1920, 140)));
            db.set_mini_position(48, 900).unwrap();
            assert_eq!(db.get_mini_position().unwrap(), Some((48, 900)));
            // Out-of-range positions are ignored, keeping the last good value.
            db.set_mini_position(999_999, 0).unwrap();
            assert_eq!(db.get_mini_position().unwrap(), Some((48, 900)));
        }
        remove_db_files(&path);
    }

    #[test]
    fn subtitle_style_settings_round_trip_and_sanitize() {
        let path = temp_db_path("subtitle-style-settings.db");
        {
            let db = Database::init(path.clone()).unwrap();
            let defaults = db.get_settings().unwrap();
            assert_eq!(defaults.subtitle_font, "");
            assert_eq!(defaults.subtitle_font_size, 38);
            assert_eq!(defaults.subtitle_color, "#ffffff");
            assert_eq!(defaults.subtitle_outline_size, 1.65);
            assert_eq!(defaults.subtitle_outline_color, "#000000");
            assert_eq!(defaults.subtitle_background_color, "#000000");
            assert_eq!(defaults.subtitle_background_opacity, 69);
            assert_eq!(defaults.subtitle_position, 100);
            assert!(!defaults.subtitle_bold);
            assert!(!defaults.subtitle_italic);
            assert_eq!(defaults.subtitle_ass_override, "force");

            let mut settings = defaults.clone();
            settings.subtitle_font = "  Cairo  ".into();
            settings.subtitle_font_size = 58;
            settings.subtitle_color = "#F0a".into();
            settings.subtitle_outline_size = 3.5;
            settings.subtitle_outline_color = "#112233".into();
            settings.subtitle_background_color = "#445566".into();
            settings.subtitle_background_opacity = 40;
            settings.subtitle_position = 80;
            settings.subtitle_bold = true;
            settings.subtitle_italic = true;
            settings.subtitle_ass_override = "force".into();
            db.save_settings(&settings).unwrap();

            let saved = db.get_settings().unwrap();
            assert_eq!(saved.subtitle_font, "Cairo");
            assert_eq!(saved.subtitle_font_size, 58);
            assert_eq!(saved.subtitle_color, "#ff00aa");
            assert_eq!(saved.subtitle_outline_size, 3.5);
            assert_eq!(saved.subtitle_outline_color, "#112233");
            assert_eq!(saved.subtitle_background_color, "#445566");
            assert_eq!(saved.subtitle_background_opacity, 40);
            assert_eq!(saved.subtitle_position, 80);
            assert!(saved.subtitle_bold);
            assert!(saved.subtitle_italic);
            assert_eq!(saved.subtitle_ass_override, "force");

            // Out-of-range values are clamped on save and again on read.
            settings.subtitle_font = "A".repeat(300);
            settings.subtitle_font_size = 9999;
            settings.subtitle_color = "nope".into();
            settings.subtitle_outline_size = f64::NAN;
            settings.subtitle_background_opacity = 500;
            settings.subtitle_position = 500;
            settings.subtitle_ass_override = "weird".into();
            db.save_settings(&settings).unwrap();
            let clamped = db.get_settings().unwrap();
            assert_eq!(clamped.subtitle_font.len(), 100);
            assert_eq!(clamped.subtitle_font_size, 120);
            assert_eq!(clamped.subtitle_color, "#ffffff");
            assert_eq!(clamped.subtitle_outline_size, 1.65);
            assert_eq!(clamped.subtitle_background_opacity, 100);
            assert_eq!(clamped.subtitle_position, 100);
            assert_eq!(clamped.subtitle_ass_override, "force");
        }
        for suffix in ["", "-wal", "-shm"] {
            let _ = std::fs::remove_file(format!("{}{}", path.display(), suffix));
        }
    }

    #[test]
    fn player_shortcut_settings_round_trip_and_sanitize() {
        let path = temp_db_path("player-shortcut-settings.db");
        {
            let db = Database::init(path.clone()).unwrap();
            let defaults = db.get_settings().unwrap();
            assert!(defaults.player_shortcuts.is_empty());

            let mut settings = defaults.clone();
            settings.player_shortcuts.insert("play-pause".into(), "KeyK".into());
            settings.player_shortcuts.insert("cycle-subtitles".into(), "KeyX".into());
            db.save_settings(&settings).unwrap();

            let saved = db.get_settings().unwrap();
            assert_eq!(saved.player_shortcuts.len(), 2);
            assert_eq!(saved.player_shortcuts.get("play-pause").map(String::as_str), Some("KeyK"));
            assert_eq!(
                saved.player_shortcuts.get("cycle-subtitles").map(String::as_str),
                Some("KeyX")
            );

            // Unknown actions, empty/control bindings, long bindings and
            // duplicate bindings are cleaned up on save.
            let mut dirty = defaults.clone();
            dirty.player_shortcuts.insert("not-an-action".into(), "KeyZ".into());
            dirty.player_shortcuts.insert("play-pause".into(), "   ".into());
            dirty.player_shortcuts.insert("seek-back-5".into(), "  Alt+ArrowLeft\u{0007} ".into());
            dirty.player_shortcuts.insert("seek-forward-5".into(), "ALT+ArrowLeft".into());
            dirty.player_shortcuts.insert("toggle-mute".into(), "Key".repeat(80));
            dirty.player_shortcuts.insert("stop".into(), "End".into());
            db.save_settings(&dirty).unwrap();

            let clean = db.get_settings().unwrap();
            assert!(!clean.player_shortcuts.contains_key("not-an-action"));
            assert!(!clean.player_shortcuts.contains_key("play-pause"));
            assert_eq!(
                clean.player_shortcuts.get("seek-back-5").map(String::as_str),
                Some("Alt+ArrowLeft")
            );
            // "ALT+ArrowLeft" collides with seek-back-5 (case-insensitive) and is dropped.
            assert!(!clean.player_shortcuts.contains_key("seek-forward-5"));
            // Over-long bindings are capped, never rejected outright.
            assert_eq!(
                clean.player_shortcuts.get("toggle-mute").map(String::len),
                Some(48)
            );
            assert_eq!(clean.player_shortcuts.get("stop").map(String::as_str), Some("End"));

            // A corrupt stored value reads as "no overrides".
            db.conn
                .lock()
                .unwrap()
                .execute(
                    "UPDATE settings SET value = 'not json' WHERE key = 'player_shortcuts'",
                    [],
                )
                .unwrap();
            assert!(db.get_settings().unwrap().player_shortcuts.is_empty());
        }
        for suffix in ["", "-wal", "-shm"] {
            let _ = std::fs::remove_file(format!("{}{}", path.display(), suffix));
        }
    }

    #[test]
    fn player_mouse_settings_round_trip_and_sanitize() {
        let path = temp_db_path("player-mouse-settings.db");
        {
            let db = Database::init(path.clone()).unwrap();
            let defaults = db.get_settings().unwrap();
            // E1: the mapping is always stored complete, with the defaults.
            assert_eq!(defaults.player_mouse_buttons.len(), 8);
            assert_eq!(
                defaults.player_mouse_buttons.get("left").map(String::as_str),
                Some("play-pause")
            );
            assert_eq!(
                defaults.player_mouse_buttons.get("double").map(String::as_str),
                Some("toggle-fullscreen")
            );
            assert_eq!(
                defaults.player_mouse_buttons.get("right").map(String::as_str),
                Some("playback-panel")
            );
            assert_eq!(
                defaults.player_mouse_buttons.get("wheel-up").map(String::as_str),
                Some("volume-up")
            );
            assert_eq!(
                defaults.player_mouse_buttons.get("wheel-down").map(String::as_str),
                Some("volume-down")
            );

            let mut settings = defaults.clone();
            settings.player_mouse_buttons.insert("left".into(), "volume-up".into());
            settings.player_mouse_buttons.insert("back".into(), "next-episode".into());
            settings.player_mouse_buttons.insert("side".into(), "stop".into());
            settings.player_mouse_buttons.insert("wheel-down".into(), "not-an-action".into());
            settings.player_mouse_buttons.remove("forward");
            db.save_settings(&settings).unwrap();

            let saved = db.get_settings().unwrap();
            assert_eq!(saved.player_mouse_buttons.len(), 8);
            assert_eq!(
                saved.player_mouse_buttons.get("left").map(String::as_str),
                Some("volume-up")
            );
            assert_eq!(
                saved.player_mouse_buttons.get("back").map(String::as_str),
                Some("next-episode")
            );
            // Unknown gesture dropped; invalid action and missing gesture fall
            // back to their defaults.
            assert!(!saved.player_mouse_buttons.contains_key("side"));
            assert_eq!(
                saved.player_mouse_buttons.get("wheel-down").map(String::as_str),
                Some("volume-down")
            );
            assert_eq!(
                saved.player_mouse_buttons.get("forward").map(String::as_str),
                Some("nothing")
            );

            // A corrupt stored value still reads as the full default mapping.
            db.conn
                .lock()
                .unwrap()
                .execute(
                    "UPDATE settings SET value = 'not json' WHERE key = 'player_mouse_buttons'",
                    [],
                )
                .unwrap();
            let recovered = db.get_settings().unwrap();
            assert_eq!(recovered.player_mouse_buttons.len(), 8);
            assert_eq!(
                recovered.player_mouse_buttons.get("left").map(String::as_str),
                Some("play-pause")
            );
        }
        for suffix in ["", "-wal", "-shm"] {
            let _ = std::fs::remove_file(format!("{}{}", path.display(), suffix));
        }
    }

    fn temp_db_path(tag: &str) -> std::path::PathBuf {
        std::env::temp_dir().join(format!(
            "watchflow-test-{}-{}-{}.db",
            tag,
            std::process::id(),
            Utc::now().timestamp_nanos_opt().unwrap_or(0)
        ))
    }

    fn remove_db_files(path: &std::path::Path) {
        for suffix in ["", "-wal", "-shm"] {
            let _ = std::fs::remove_file(format!("{}{}", path.display(), suffix));
        }
    }

    fn test_show_db(tag: &str) -> (Database, std::path::PathBuf) {
        let path = temp_db_path(tag);
        let db = Database::init(path.clone()).unwrap();
        {
            let conn = db.conn.lock().unwrap();
            conn.execute(
                "INSERT INTO media_items (media_type, title, added_at)
                 VALUES ('tv', 'Test Show', '2026-01-01T00:00:00Z')",
                [],
            )
            .unwrap();
            conn.execute_batch(
                "INSERT INTO media_files (media_item_id, file_path, file_name, season, episode, added_at)
                 VALUES (1, 'C:/shows/s01e01.mkv', 's01e01.mkv', 1, 1, '2026-01-01T00:00:00Z'),
                        (1, 'C:/shows/s01e02.mkv', 's01e02.mkv', 1, 2, '2026-01-01T00:00:00Z');",
            )
            .unwrap();
        }
        (db, path)
    }

    fn query_i64(db: &Database, sql: &str) -> i64 {
        db.conn
            .lock()
            .unwrap()
            .query_row(sql, [], |r| r.get(0))
            .unwrap()
    }

    fn query_string(db: &Database, sql: &str) -> String {
        db.conn
            .lock()
            .unwrap()
            .query_row(sql, [], |r| r.get(0))
            .unwrap()
    }

    #[test]
    fn mark_episode_watched_is_idempotent_and_clears_only_its_bookmark() {
        let (db, path) = test_show_db("mark");
        // Paused episode 1 (next to watch) and paused episode 2.
        db.save_playback_progress(1, 1, 1, 300_000, Some(2_520_000), 5)
            .unwrap();
        db.save_playback_progress(1, 1, 2, 400_000, Some(2_520_000), 5)
            .unwrap();

        assert!(db
            .mark_episode_watched(1, 1, 1, Some("Pilot"), Some(42))
            .unwrap());
        let watched = db.get_watched_episodes(1).unwrap();
        assert_eq!(watched.len(), 1);
        assert_eq!(
            (watched[0].season_number, watched[0].episode_number),
            (1, 1)
        );
        assert_eq!(watched[0].episode_title.as_deref(), Some("Pilot"));
        assert_eq!(watched[0].runtime, Some(42));
        let first_watched_at = watched[0].watched_at.clone();

        // Episode 1's bookmark is cleared; episode 2's stays.
        assert!(db
            .get_playback_state(1, 1, 1, None)
            .unwrap()
            .progress
            .is_none());
        assert!(db
            .get_playback_state(1, 1, 2, None)
            .unwrap()
            .progress
            .is_some());

        assert_eq!(
            query_i64(&db, "SELECT watched FROM media_files WHERE id = 1"),
            1
        );
        assert_eq!(
            query_i64(&db, "SELECT watched FROM media_files WHERE id = 2"),
            0
        );
        assert_eq!(
            query_i64(
                &db,
                "SELECT last_watched_season FROM media_items WHERE id = 1"
            ),
            1
        );
        assert_eq!(
            query_i64(
                &db,
                "SELECT last_watched_episode FROM media_items WHERE id = 1"
            ),
            1
        );
        assert_eq!(
            query_string(&db, "SELECT track_status FROM media_items WHERE id = 1"),
            "in_progress"
        );

        // A paused rewatch on the already-ticked episode, then tick again: the
        // second call is a no-op (newly_watched = false, watched_at unchanged,
        // the paused rewatch bookmark is not cleared).
        db.save_playback_progress(1, 1, 1, 120_000, Some(2_520_000), 5)
            .unwrap();
        assert!(!db
            .mark_episode_watched(1, 1, 1, Some("Pilot again"), Some(50))
            .unwrap());
        let watched = db.get_watched_episodes(1).unwrap();
        assert_eq!(watched.len(), 1);
        assert_eq!(watched[0].watched_at, first_watched_at);
        assert_eq!(watched[0].episode_title.as_deref(), Some("Pilot"));
        assert_eq!(watched[0].runtime, Some(42));
        assert!(db
            .get_playback_state(1, 1, 1, None)
            .unwrap()
            .progress
            .is_some());

        // Ticking the last remaining episode completes the show; its bookmark
        // is cleared as well.
        assert!(db
            .mark_episode_watched(1, 1, 2, Some("Second"), Some(44))
            .unwrap());
        assert_eq!(
            query_string(&db, "SELECT track_status FROM media_items WHERE id = 1"),
            "completed"
        );
        assert!(db
            .get_playback_state(1, 1, 2, None)
            .unwrap()
            .progress
            .is_none());

        // Unmark removes the tick, clears media_files.watched and recomputes
        // (Completed -> Active); bookmarks are left alone.
        db.unmark_episode_watched(1, 1, 2).unwrap();
        let watched = db.get_watched_episodes(1).unwrap();
        assert_eq!(watched.len(), 1);
        assert_eq!(
            (watched[0].season_number, watched[0].episode_number),
            (1, 1)
        );
        assert_eq!(
            query_string(&db, "SELECT track_status FROM media_items WHERE id = 1"),
            "in_progress"
        );
        assert_eq!(
            query_i64(&db, "SELECT watched FROM media_files WHERE id = 2"),
            0
        );
        assert!(db
            .get_playback_state(1, 1, 1, None)
            .unwrap()
            .progress
            .is_some());

        // Unmarking something that is not ticked is a harmless no-op, and the
        // bookmark on the unticked episode survives.
        db.unmark_episode_watched(1, 1, 2).unwrap();
        db.unmark_episode_watched(1, 1, 1).unwrap();
        assert!(db.get_watched_episodes(1).unwrap().is_empty());
        assert_eq!(
            query_string(&db, "SELECT track_status FROM media_items WHERE id = 1"),
            "none"
        );
        assert_eq!(
            query_i64(&db, "SELECT watched FROM media_files WHERE id = 1"),
            0
        );
        assert!(db
            .get_playback_state(1, 1, 1, None)
            .unwrap()
            .progress
            .is_some());

        drop(db);
        remove_db_files(&path);
    }

    // --- B3: status transitions, backfill, clear and undo (plan §1.2.1) ---

    fn seed(season: i32, episode: i32, title: &str, runtime: i32) -> EpisodeSeed {
        EpisodeSeed {
            season_number: season,
            episode_number: episode,
            episode_title: Some(title.to_string()),
            runtime: Some(runtime),
        }
    }

    fn ep_ref(episode: i32, title: &str, runtime: i32) -> EpisodeRefInput {
        EpisodeRefInput {
            episode_number: episode,
            episode_title: Some(title.to_string()),
            runtime: Some(runtime),
        }
    }

    fn show_seeds() -> Vec<EpisodeSeed> {
        vec![
            seed(1, 1, "One", 40),
            seed(1, 2, "Two", 42),
            seed(1, 3, "Three", 44),
            seed(2, 1, "Four", 45),
        ]
    }

    fn watched_pairs(db: &Database, media_id: i64) -> Vec<(i32, i32)> {
        let mut v: Vec<(i32, i32)> = db
            .get_watched_episodes(media_id)
            .unwrap()
            .into_iter()
            .map(|e| (e.season_number, e.episode_number))
            .collect();
        v.sort();
        v
    }

    fn bookmark(db: &Database, media_id: i64, season: i32, episode: i32) -> Option<PlaybackProgress> {
        db.get_playback_state(media_id, season, episode, None)
            .unwrap()
            .progress
    }

    /// (track_status, want_to_watch, planned_priority, completed_at,
    ///  last_watched_at, last_watched_season, last_watched_episode, tier)
    #[allow(clippy::type_complexity)]
    fn item_row(
        db: &Database,
        media_id: i64,
    ) -> (
        String,
        i64,
        Option<String>,
        Option<String>,
        Option<String>,
        Option<i32>,
        Option<i32>,
        Option<String>,
    ) {
        db.conn
            .lock()
            .unwrap()
            .query_row(
                "SELECT track_status, want_to_watch, planned_priority, completed_at,
                        last_watched_at, last_watched_season, last_watched_episode, tier
                 FROM media_items WHERE id = ?1",
                params![media_id],
                |r| {
                    Ok((
                        r.get(0)?,
                        r.get(1)?,
                        r.get(2)?,
                        r.get(3)?,
                        r.get(4)?,
                        r.get(5)?,
                        r.get(6)?,
                        r.get(7)?,
                    ))
                },
            )
            .unwrap()
    }

    /// (id, watched, last_watched_at) for each file of a title, ordered by id.
    fn file_rows(db: &Database, media_id: i64) -> Vec<(i64, i64, Option<String>)> {
        let conn = db.conn.lock().unwrap();
        let mut stmt = conn
            .prepare(
                "SELECT id, watched, last_watched_at FROM media_files
                 WHERE media_item_id = ?1 ORDER BY id",
            )
            .unwrap();
        let rows = stmt
            .query_map(params![media_id], |r| {
                Ok((r.get(0)?, r.get(1)?, r.get(2)?))
            })
            .unwrap()
            .collect::<Result<Vec<_>, _>>()
            .unwrap();
        rows
    }

    fn test_movie_db(tag: &str) -> (Database, std::path::PathBuf) {
        let path = temp_db_path(tag);
        let db = Database::init(path.clone()).unwrap();
        {
            let conn = db.conn.lock().unwrap();
            conn.execute(
                "INSERT INTO media_items (media_type, title, added_at)
                 VALUES ('movie', 'Test Movie', '2026-01-01T00:00:00Z')",
                [],
            )
            .unwrap();
            conn.execute(
                "INSERT INTO media_files (media_item_id, file_path, file_name, added_at)
                 VALUES (1, 'C:/movies/movie.mp4', 'movie.mp4', '2026-01-01T00:00:00Z')",
                [],
            )
            .unwrap();
        }
        (db, path)
    }

    fn entry_input(status: Option<&str>, tier: Option<&str>, body: Option<&str>) -> SaveEntryInput {
        SaveEntryInput {
            entry_id: None,
            media_item_id: 1,
            status: status.map(str::to_string),
            logged_date: Some("2026-12-22".to_string()),
            date_precision: None,
            is_rewatch: None,
            tier: tier.map(str::to_string),
            body: body.map(str::to_string),
            is_review: None,
            has_spoilers: None,
        }
    }

    #[test]
    fn user_completed_backfills_tv_episodes_and_undo_restores_previous_state() {
        let (db, path) = test_show_db("b3_backfill");
        let seeds = show_seeds();

        // S1E1 already ticked (Active), with a paused rewatch on S1E1 and a
        // paused first watch on S1E2.
        assert!(db
            .mark_episode_watched(1, 1, 1, Some("One"), Some(40))
            .unwrap());
        db.save_playback_progress(1, 1, 1, 120_000, Some(2_400_000), 7)
            .unwrap();
        db.save_playback_progress(1, 1, 2, 600_000, Some(2_520_000), 12)
            .unwrap();

        let first_watched_at = db.get_watched_episodes(1).unwrap()[0].watched_at.clone();
        let item_before = item_row(&db, 1);
        let files_before = file_rows(&db, 1);
        let ep1_bookmark_before = bookmark(&db, 1, 1, 1).unwrap();
        let ep2_bookmark_before = bookmark(&db, 1, 1, 2).unwrap();
        assert_eq!(item_before.0, "in_progress");

        let outcome = db.complete_title_manually(1, None, None, &seeds).unwrap();
        assert_eq!(outcome.previous_status, "in_progress");
        assert_eq!(outcome.status, "completed");
        assert!(outcome.can_undo);
        assert_eq!(
            outcome.added_episodes,
            vec![
                AddedEpisode {
                    season_number: 1,
                    episode_number: 2,
                },
                AddedEpisode {
                    season_number: 1,
                    episode_number: 3,
                },
                AddedEpisode {
                    season_number: 2,
                    episode_number: 1,
                },
            ]
        );

        // Every missing episode is ticked; the existing tick is untouched.
        assert_eq!(watched_pairs(&db, 1), vec![(1, 1), (1, 2), (1, 3), (2, 1)]);
        let watched = db.get_watched_episodes(1).unwrap();
        let ep1 = watched
            .iter()
            .find(|e| (e.season_number, e.episode_number) == (1, 1))
            .unwrap();
        assert_eq!(ep1.watched_at, first_watched_at);
        assert_eq!(ep1.episode_title.as_deref(), Some("One"));
        assert_eq!(ep1.runtime, Some(40));
        let ep2 = watched
            .iter()
            .find(|e| (e.season_number, e.episode_number) == (1, 2))
            .unwrap();
        assert_eq!(ep2.episode_title.as_deref(), Some("Two"));
        assert_eq!(ep2.runtime, Some(42));

        // Files become watched; the last watched pair is the highest added one.
        assert_eq!(
            file_rows(&db, 1)
                .iter()
                .map(|(_, w, _)| *w)
                .collect::<Vec<_>>(),
            vec![1, 1]
        );
        let item_after = item_row(&db, 1);
        assert_eq!(item_after.0, "completed");
        assert_eq!(item_after.1, 0); // want_to_watch
        assert!(item_after.3.is_some()); // completed_at
        assert_eq!((item_after.5, item_after.6), (Some(2), Some(1)));

        // The just-ticked episode's bookmark is cleared; the rewatch bookmark
        // on the already-ticked episode stays.
        assert!(bookmark(&db, 1, 1, 2).is_none());
        assert_eq!(bookmark(&db, 1, 1, 1).unwrap().position_ms, 120_000);

        // Undo restores the exact previous title row, files, ticks and the
        // cleared bookmark.
        db.undo_manual_completion(1).unwrap();
        assert_eq!(item_row(&db, 1), item_before);
        assert_eq!(file_rows(&db, 1), files_before);
        assert_eq!(watched_pairs(&db, 1), vec![(1, 1)]);
        let watched = db.get_watched_episodes(1).unwrap();
        assert_eq!(watched[0].watched_at, first_watched_at);
        assert_eq!(watched[0].episode_title.as_deref(), Some("One"));
        let restored = bookmark(&db, 1, 1, 2).unwrap();
        assert_eq!(restored.position_ms, ep2_bookmark_before.position_ms);
        assert_eq!(restored.duration_ms, ep2_bookmark_before.duration_ms);
        assert_eq!(restored.watch_seconds, ep2_bookmark_before.watch_seconds);
        assert_eq!(restored.finished_at, ep2_bookmark_before.finished_at);
        let kept = bookmark(&db, 1, 1, 1).unwrap();
        assert_eq!(kept.position_ms, ep1_bookmark_before.position_ms);
        assert_eq!(kept.duration_ms, ep1_bookmark_before.duration_ms);
        assert_eq!(kept.watch_seconds, ep1_bookmark_before.watch_seconds);

        // A second Undo is a harmless no-op.
        db.undo_manual_completion(1).unwrap();
        assert_eq!(item_row(&db, 1), item_before);

        drop(db);
        remove_db_files(&path);
    }

    #[test]
    fn active_on_hold_and_dropped_leave_ticks_files_and_bookmarks_alone() {
        let (db, path) = test_show_db("b3_unchanged");
        let seeds = show_seeds();
        db.mark_episode_watched(1, 1, 1, Some("One"), Some(40))
            .unwrap();
        db.save_playback_progress(1, 1, 1, 120_000, Some(2_400_000), 7)
            .unwrap();
        db.save_playback_progress(1, 1, 2, 600_000, Some(2_520_000), 12)
            .unwrap();
        let files_before = file_rows(&db, 1);

        for status in ["in_progress", "on_hold", "dropped"] {
            let outcome = db.set_media_status(1, status, None, None, &seeds).unwrap();
            assert_eq!(outcome.status, status);
            assert!(!outcome.can_undo);
            assert!(outcome.added_episodes.is_empty());
            assert_eq!(item_row(&db, 1).0, status);
            assert_eq!(watched_pairs(&db, 1), vec![(1, 1)]);
            assert_eq!(file_rows(&db, 1), files_before);
            assert_eq!(bookmark(&db, 1, 1, 1).unwrap().position_ms, 120_000);
            assert_eq!(bookmark(&db, 1, 1, 2).unwrap().position_ms, 600_000);
        }
        // No undo snapshot: Undo is a no-op and on_hold/dropped stay.
        db.undo_manual_completion(1).unwrap();
        assert_eq!(item_row(&db, 1).0, "dropped");

        drop(db);
        remove_db_files(&path);
    }

    #[test]
    fn untracked_and_planned_clear_tv_ticks_and_files_but_keep_bookmarks() {
        let (db, path) = test_show_db("b3_clear");
        // Complete the show by ticking both episodes (recompute -> Completed),
        // then add paused rewatch bookmarks on both.
        db.mark_episode_watched(1, 1, 1, Some("One"), Some(40))
            .unwrap();
        db.mark_episode_watched(1, 1, 2, Some("Two"), Some(42))
            .unwrap();
        assert_eq!(item_row(&db, 1).0, "completed");
        db.save_playback_progress(1, 1, 1, 100_000, Some(2_400_000), 3)
            .unwrap();
        db.save_playback_progress(1, 1, 2, 200_000, Some(2_520_000), 4)
            .unwrap();

        // Planned clears ticks, last watched season/episode and file flags;
        // bookmarks stay.
        let outcome = db.set_media_status(1, "planned", None, None, &[]).unwrap();
        assert_eq!(outcome.previous_status, "completed");
        assert_eq!(outcome.status, "planned");
        assert!(!outcome.can_undo);
        assert!(watched_pairs(&db, 1).is_empty());
        let item = item_row(&db, 1);
        assert_eq!(item.0, "planned");
        assert_eq!(item.1, 1); // want_to_watch
        assert_eq!((item.5, item.6), (None, None));
        assert!(item.4.is_none()); // last_watched_at cleared
        assert_eq!(
            file_rows(&db, 1)
                .iter()
                .map(|(_, w, t)| (*w, t.is_none()))
                .collect::<Vec<_>>(),
            vec![(0, true), (0, true)]
        );
        assert_eq!(bookmark(&db, 1, 1, 1).unwrap().position_ms, 100_000);
        assert_eq!(bookmark(&db, 1, 1, 2).unwrap().position_ms, 200_000);

        // Ticking again clears only the ticked episode's own bookmark.
        db.mark_episode_watched(1, 1, 1, Some("One"), Some(40))
            .unwrap();
        assert_eq!(item_row(&db, 1).0, "in_progress");
        assert!(bookmark(&db, 1, 1, 1).is_none());
        assert_eq!(bookmark(&db, 1, 1, 2).unwrap().position_ms, 200_000);

        // Untracked clears ticks, file flags and the last watched pair;
        // bookmarks of the unticked episodes stay as they are.
        let outcome = db.set_media_status(1, "none", None, None, &[]).unwrap();
        assert_eq!(outcome.status, "none");
        assert!(watched_pairs(&db, 1).is_empty());
        let item = item_row(&db, 1);
        assert_eq!(item.0, "none");
        // want_to_watch keeps its previous value when not overridden (the
        // planned flag from the earlier Planned transition).
        assert_eq!(item.1, 1);
        assert_eq!((item.5, item.6), (None, None));
        assert_eq!(
            file_rows(&db, 1)
                .iter()
                .map(|(_, w, _)| *w)
                .collect::<Vec<_>>(),
            vec![0, 0]
        );
        assert!(bookmark(&db, 1, 1, 1).is_none());
        assert_eq!(bookmark(&db, 1, 1, 2).unwrap().position_ms, 200_000);

        drop(db);
        remove_db_files(&path);
    }

    #[test]
    fn completed_by_recompute_keeps_existing_ticks_and_rewatch_bookmarks() {
        let (db, path) = test_show_db("b3_recompute");
        db.mark_episode_watched(1, 1, 1, Some("One"), Some(40))
            .unwrap();
        // Rewatch of the already-ticked S1E1 paused mid-way.
        db.save_playback_progress(1, 1, 1, 90_000, Some(2_400_000), 4)
            .unwrap();
        // Final unticked episode finishes via the normal tick path.
        db.mark_episode_watched(1, 1, 2, Some("Two"), Some(42))
            .unwrap();
        let item = item_row(&db, 1);
        assert_eq!(item.0, "completed");
        assert_eq!(item.1, 0);
        assert!(item.3.is_some());
        // Recompute ticked nothing extra and left the rewatch bookmark alone.
        assert_eq!(watched_pairs(&db, 1), vec![(1, 1), (1, 2)]);
        assert_eq!(bookmark(&db, 1, 1, 1).unwrap().position_ms, 90_000);

        drop(db);
        remove_db_files(&path);
    }

    #[test]
    fn save_entry_completed_ticks_episodes_and_undo_restores_previous_state() {
        let (db, path) = test_show_db("b3_entry");
        let seeds = show_seeds();
        db.mark_episode_watched(1, 1, 1, Some("One"), Some(40))
            .unwrap();
        db.save_playback_progress(1, 1, 2, 300_000, Some(2_520_000), 9)
            .unwrap();
        let item_before = item_row(&db, 1);

        let input = entry_input(Some("completed"), Some("loved"), None);
        let result = db.save_entry(&input, &seeds).unwrap();
        assert!(result.entry_id > 0);
        assert_eq!(result.outcome.previous_status, "in_progress");
        assert_eq!(result.outcome.status, "completed");
        assert!(result.outcome.can_undo);
        assert_eq!(result.outcome.added_episodes.len(), 3);
        assert_eq!(watched_pairs(&db, 1), vec![(1, 1), (1, 2), (1, 3), (2, 1)]);
        let item_after = item_row(&db, 1);
        assert_eq!(item_after.0, "completed");
        assert_eq!(item_after.7.as_deref(), Some("loved"));
        assert!(bookmark(&db, 1, 1, 2).is_none());
        assert_eq!(
            file_rows(&db, 1)
                .iter()
                .map(|(_, w, _)| *w)
                .collect::<Vec<_>>(),
            vec![1, 1]
        );
        let entry_status: String = db
            .conn
            .lock()
            .unwrap()
            .query_row(
                "SELECT status FROM entries WHERE id = ?1",
                params![result.entry_id],
                |r| r.get(0),
            )
            .unwrap();
        assert_eq!(entry_status, "completed");

        // Undo restores the exact previous state (tier included) and the
        // cleared bookmark.
        db.undo_manual_completion(1).unwrap();
        assert_eq!(item_row(&db, 1), item_before);
        assert_eq!(watched_pairs(&db, 1), vec![(1, 1)]);
        assert_eq!(bookmark(&db, 1, 1, 2).unwrap().position_ms, 300_000);
        assert_eq!(
            file_rows(&db, 1)
                .iter()
                .map(|(_, w, _)| *w)
                .collect::<Vec<_>>(),
            vec![1, 0]
        );

        drop(db);
        remove_db_files(&path);
    }

    #[test]
    fn save_entry_without_status_changes_nothing_and_tier_on_untracked_completes() {
        let (db, path) = test_show_db("b3_entry_plain");
        let seeds = show_seeds();
        db.mark_episode_watched(1, 1, 1, Some("One"), Some(40))
            .unwrap();
        db.save_playback_progress(1, 1, 2, 300_000, Some(2_520_000), 9)
            .unwrap();
        let item_before = item_row(&db, 1);
        let files_before = file_rows(&db, 1);

        // A plain diary log changes nothing about the title.
        let result = db
            .save_entry(&entry_input(None, None, Some("Just a note.")), &seeds)
            .unwrap();
        assert!(result.entry_id > 0);
        assert_eq!(result.outcome.previous_status, "in_progress");
        assert_eq!(result.outcome.status, "in_progress");
        assert!(result.outcome.added_episodes.is_empty());
        assert!(!result.outcome.can_undo);
        assert_eq!(item_row(&db, 1), item_before);
        assert_eq!(file_rows(&db, 1), files_before);
        assert_eq!(watched_pairs(&db, 1), vec![(1, 1)]);
        assert_eq!(bookmark(&db, 1, 1, 2).unwrap().position_ms, 300_000);

        // Status "none" with a tier implies Completed on an in-progress show:
        // the remaining episodes tick, the bookmark on the newly ticked episode
        // is cleared and Undo restores the in-progress state (tier included).
        let result = db
            .save_entry(&entry_input(Some("none"), Some("liked"), None), &seeds)
            .unwrap();
        assert_eq!(result.outcome.previous_status, "in_progress");
        assert_eq!(result.outcome.status, "completed");
        assert!(result.outcome.can_undo);
        assert_eq!(result.outcome.added_episodes.len(), 3);
        let item = item_row(&db, 1);
        assert_eq!(item.0, "completed");
        assert_eq!(item.7.as_deref(), Some("liked"));
        assert_eq!(watched_pairs(&db, 1), vec![(1, 1), (1, 2), (1, 3), (2, 1)]);
        assert!(bookmark(&db, 1, 1, 2).is_none());
        db.undo_manual_completion(1).unwrap();
        assert_eq!(item_row(&db, 1), item_before);
        assert_eq!(watched_pairs(&db, 1), vec![(1, 1)]);
        assert_eq!(bookmark(&db, 1, 1, 2).unwrap().position_ms, 300_000);

        // An explicit non-Completed status in the entry still wins over the tier.
        let result = db
            .save_entry(&entry_input(Some("on_hold"), Some("loved"), None), &seeds)
            .unwrap();
        assert_eq!(result.outcome.previous_status, "in_progress");
        assert_eq!(result.outcome.status, "on_hold");
        assert!(!result.outcome.can_undo);
        assert!(result.outcome.added_episodes.is_empty());
        let item = item_row(&db, 1);
        assert_eq!(item.0, "on_hold");
        assert_eq!(item.7.as_deref(), Some("loved"));
        assert_eq!(watched_pairs(&db, 1), vec![(1, 1)]);

        // Untracked show: a tier with no status implies Completed for a TV
        // show and goes through the same backfill + Undo path.
        drop(db);
        remove_db_files(&path);

        let (db, path) = test_show_db("b3_entry_implicit");
        let result = db
            .save_entry(&entry_input(None, Some("loved"), None), &seeds)
            .unwrap();
        assert_eq!(result.outcome.previous_status, "none");
        assert_eq!(result.outcome.status, "completed");
        assert!(result.outcome.can_undo);
        assert_eq!(result.outcome.added_episodes.len(), 4);
        assert_eq!(watched_pairs(&db, 1), vec![(1, 1), (1, 2), (1, 3), (2, 1)]);
        let item = item_row(&db, 1);
        assert_eq!(item.0, "completed");
        assert_eq!(item.7.as_deref(), Some("loved"));
        assert_eq!(
            file_rows(&db, 1)
                .iter()
                .map(|(_, w, _)| *w)
                .collect::<Vec<_>>(),
            vec![1, 1]
        );
        db.undo_manual_completion(1).unwrap();
        let item = item_row(&db, 1);
        assert_eq!(item.0, "none");
        assert_eq!(item.7, None);
        assert!(watched_pairs(&db, 1).is_empty());
        assert_eq!(
            file_rows(&db, 1)
                .iter()
                .map(|(_, w, _)| *w)
                .collect::<Vec<_>>(),
            vec![0, 0]
        );

        drop(db);
        remove_db_files(&path);
    }

    #[test]
    fn set_media_tier_implies_completed_and_clearing_or_rating_completed_only_changes_tier() {
        let (db, path) = test_show_db("tier_complete");
        let seeds = show_seeds();

        // In-progress show (planned priority still set) rated Loved: Completed,
        // want-to-watch and priority cleared, every episode ticked, files
        // watched, Undo offered.
        db.set_media_status(1, "planned", None, Some("high"), &[])
            .unwrap();
        db.mark_episode_watched(1, 1, 1, Some("One"), Some(40))
            .unwrap();
        db.save_playback_progress(1, 1, 2, 300_000, Some(2_520_000), 9)
            .unwrap();
        let item_before = item_row(&db, 1);
        assert_eq!(item_before.0, "in_progress");
        assert_eq!(item_before.1, 1);
        assert_eq!(item_before.2.as_deref(), Some("high"));

        let outcome = db.set_media_tier(1, Some("loved"), &seeds).unwrap();
        assert_eq!(outcome.previous_status, "in_progress");
        assert_eq!(outcome.status, "completed");
        assert!(outcome.can_undo);
        assert_eq!(outcome.added_episodes.len(), 3);
        assert_eq!(watched_pairs(&db, 1), vec![(1, 1), (1, 2), (1, 3), (2, 1)]);
        let item = item_row(&db, 1);
        assert_eq!(item.0, "completed");
        assert_eq!(item.1, 0);
        assert_eq!(item.2, None);
        assert!(item.3.is_some());
        assert_eq!(item.7.as_deref(), Some("loved"));
        assert!(bookmark(&db, 1, 1, 2).is_none());
        assert_eq!(
            file_rows(&db, 1)
                .iter()
                .map(|(_, w, _)| *w)
                .collect::<Vec<_>>(),
            vec![1, 1]
        );

        // Undo restores the in-progress show, priority, previous tier, ticks
        // and bookmark.
        db.undo_manual_completion(1).unwrap();
        assert_eq!(item_row(&db, 1), item_before);
        assert_eq!(watched_pairs(&db, 1), vec![(1, 1)]);
        assert_eq!(bookmark(&db, 1, 1, 2).unwrap().position_ms, 300_000);

        // Rating again completes; explicitly setting another status afterward
        // sticks and keeps the tier.
        db.set_media_tier(1, Some("liked"), &seeds).unwrap();
        db.set_media_status(1, "on_hold", None, None, &[])
            .unwrap();
        let item = item_row(&db, 1);
        assert_eq!(item.0, "on_hold");
        assert_eq!(item.7.as_deref(), Some("liked"));
        assert_eq!(watched_pairs(&db, 1), vec![(1, 1), (1, 2), (1, 3), (2, 1)]);

        // Clearing the tier never touches status, ticks or files.
        let outcome = db.set_media_tier(1, None, &[]).unwrap();
        assert_eq!(outcome.previous_status, "on_hold");
        assert_eq!(outcome.status, "on_hold");
        assert!(!outcome.can_undo);
        let item = item_row(&db, 1);
        assert_eq!(item.0, "on_hold");
        assert_eq!(item.7, None);
        assert_eq!(watched_pairs(&db, 1), vec![(1, 1), (1, 2), (1, 3), (2, 1)]);

        // Rating an On Hold show whose episodes are all ticked still marks it
        // Completed, with nothing new to tick and nothing to undo.
        let outcome = db.set_media_tier(1, Some("favorite"), &seeds).unwrap();
        assert_eq!(outcome.previous_status, "on_hold");
        assert_eq!(outcome.status, "completed");
        assert!(outcome.added_episodes.is_empty());
        assert!(!outcome.can_undo);

        // Rating an already-Completed title only changes the tier.
        let before = item_row(&db, 1);
        let watched_before = watched_pairs(&db, 1);
        let outcome = db.set_media_tier(1, Some("mixed"), &seeds).unwrap();
        assert_eq!(outcome.previous_status, "completed");
        assert_eq!(outcome.status, "completed");
        assert!(outcome.added_episodes.is_empty());
        assert!(!outcome.can_undo);
        let after = item_row(&db, 1);
        assert_eq!(after.0, "completed");
        assert_eq!(after.7.as_deref(), Some("mixed"));
        assert_eq!(after.3, before.3);
        assert_eq!(after.4, before.4);
        assert_eq!(watched_pairs(&db, 1), watched_before);

        // Clearing the tier on a Completed title keeps it Completed.
        let outcome = db.set_media_tier(1, None, &[]).unwrap();
        assert_eq!(outcome.status, "completed");
        assert!(!outcome.can_undo);
        let after = item_row(&db, 1);
        assert_eq!(after.0, "completed");
        assert_eq!(after.7, None);

        // Invalid tier is rejected.
        assert!(db.set_media_tier(1, Some("bogus"), &[]).is_err());

        drop(db);
        remove_db_files(&path);

        // Movie: rating a planned movie marks it Completed and watches its file.
        let (db, path) = test_movie_db("tier_movie");
        db.set_media_status(1, "planned", None, None, &[]).unwrap();
        let outcome = db.set_media_tier(1, Some("liked"), &[]).unwrap();
        assert_eq!(outcome.previous_status, "planned");
        assert_eq!(outcome.status, "completed");
        assert!(!outcome.can_undo);
        let item = item_row(&db, 1);
        assert_eq!(item.0, "completed");
        assert_eq!(item.7.as_deref(), Some("liked"));
        assert_eq!(
            file_rows(&db, 1)
                .iter()
                .map(|(_, w, _)| *w)
                .collect::<Vec<_>>(),
            vec![1]
        );
        drop(db);
        remove_db_files(&path);
    }

    #[test]
    fn manual_ticks_clear_only_newly_ticked_bookmarks() {
        // Mark season: ticking a season clears only the bookmarks of the
        // episodes it newly ticks.
        let (db, path) = test_show_db("b3_season");
        db.mark_episode_watched(1, 1, 1, Some("One"), Some(40))
            .unwrap();
        db.save_playback_progress(1, 1, 1, 120_000, Some(2_400_000), 7)
            .unwrap();
        db.save_playback_progress(1, 1, 2, 600_000, Some(2_520_000), 12)
            .unwrap();
        db.mark_season_watched(
            1,
            1,
            &[ep_ref(1, "One", 40), ep_ref(2, "Two", 42)],
            true,
        )
        .unwrap();
        assert_eq!(watched_pairs(&db, 1), vec![(1, 1), (1, 2)]);
        assert_eq!(item_row(&db, 1).0, "completed");
        // S1E1's bookmark is a paused rewatch on an already-ticked episode: kept.
        assert_eq!(bookmark(&db, 1, 1, 1).unwrap().position_ms, 120_000);
        // S1E2 was just ticked: its bookmark is cleared.
        assert!(bookmark(&db, 1, 1, 2).is_none());
        assert_eq!(
            file_rows(&db, 1)
                .iter()
                .map(|(_, w, _)| *w)
                .collect::<Vec<_>>(),
            vec![1, 1]
        );
        drop(db);
        remove_db_files(&path);

        // Fresh show where both episodes are missing: both bookmarks clear.
        let (db, path) = test_show_db("b3_season_all");
        db.save_playback_progress(1, 1, 1, 120_000, Some(2_400_000), 7)
            .unwrap();
        db.save_playback_progress(1, 1, 2, 600_000, Some(2_520_000), 12)
            .unwrap();
        db.mark_season_watched(
            1,
            1,
            &[ep_ref(1, "One", 40), ep_ref(2, "Two", 42)],
            true,
        )
        .unwrap();
        assert!(bookmark(&db, 1, 1, 1).is_none());
        assert!(bookmark(&db, 1, 1, 2).is_none());
        assert_eq!(item_row(&db, 1).0, "completed");
        drop(db);
        remove_db_files(&path);

        // set_file_watched on TV: same rules, idempotent on an already ticked
        // episode (no bookmark clear, no recompute).
        let (db, path) = test_show_db("b3_file_tv");
        db.save_playback_progress(1, 1, 1, 120_000, Some(2_400_000), 7)
            .unwrap();
        db.save_playback_progress(1, 1, 2, 600_000, Some(2_520_000), 12)
            .unwrap();
        db.set_file_watched(1, true).unwrap();
        assert_eq!(watched_pairs(&db, 1), vec![(1, 1)]);
        assert!(bookmark(&db, 1, 1, 1).is_none());
        assert_eq!(bookmark(&db, 1, 1, 2).unwrap().position_ms, 600_000);
        assert_eq!(item_row(&db, 1).0, "in_progress");

        // Paused rewatch on the ticked episode, then tick again: untouched.
        db.save_playback_progress(1, 1, 1, 50_000, Some(2_400_000), 2)
            .unwrap();
        db.set_file_watched(1, true).unwrap();
        assert_eq!(bookmark(&db, 1, 1, 1).unwrap().position_ms, 50_000);

        db.set_file_watched(2, true).unwrap();
        assert_eq!(watched_pairs(&db, 1), vec![(1, 1), (1, 2)]);
        assert!(bookmark(&db, 1, 1, 2).is_none());
        assert_eq!(bookmark(&db, 1, 1, 1).unwrap().position_ms, 50_000);
        assert_eq!(item_row(&db, 1).0, "completed");
        assert_eq!(
            file_rows(&db, 1)
                .iter()
                .map(|(_, w, _)| *w)
                .collect::<Vec<_>>(),
            vec![1, 1]
        );

        // Unticking recomputes; bookmarks are untouched.
        db.set_file_watched(2, false).unwrap();
        assert_eq!(watched_pairs(&db, 1), vec![(1, 1)]);
        assert_eq!(item_row(&db, 1).0, "in_progress");
        assert_eq!(bookmark(&db, 1, 1, 1).unwrap().position_ms, 50_000);
        drop(db);
        remove_db_files(&path);

        // set_file_watched on a movie: ticking clears the movie's (0, 0)
        // bookmark and recomputes; unticking restores the recomputed status.
        let (db, path) = test_movie_db("b3_file_movie");
        db.save_playback_progress(1, 0, 0, 300_000, Some(7_200_000), 20)
            .unwrap();
        db.set_file_watched(1, true).unwrap();
        assert_eq!(item_row(&db, 1).0, "completed");
        assert_eq!(file_rows(&db, 1)[0].1, 1);
        assert!(bookmark(&db, 1, 0, 0).is_none());
        db.set_file_watched(1, false).unwrap();
        assert_eq!(file_rows(&db, 1)[0].1, 0);
        assert_eq!(item_row(&db, 1).0, "none");
        drop(db);
        remove_db_files(&path);
    }

    #[test]
    fn completed_movie_marks_files_watched_without_undo() {
        let (db, path) = test_movie_db("b3_movie_complete");
        let outcome = db.complete_title_manually(1, None, None, &[]).unwrap();
        assert_eq!(outcome.previous_status, "none");
        assert_eq!(outcome.status, "completed");
        assert!(outcome.added_episodes.is_empty());
        assert!(!outcome.can_undo);
        assert_eq!(file_rows(&db, 1)[0].1, 1);
        db.undo_manual_completion(1).unwrap();
        assert_eq!(item_row(&db, 1).0, "completed");
        assert_eq!(file_rows(&db, 1)[0].1, 1);
        drop(db);
        remove_db_files(&path);
    }

    #[test]
    fn complete_playable_ticks_new_episode_once_and_undo_restores_bookmark() {
        let (db, path) = test_show_db("b3_play_tv");
        db.mark_episode_watched(1, 1, 1, Some("One"), Some(40))
            .unwrap();
        let ep1_watched_at = db.get_watched_episodes(1).unwrap()[0].watched_at.clone();
        // S1E2 is paused; the player then finishes it.
        db.save_playback_progress(1, 1, 2, 500_000, Some(2_520_000), 30)
            .unwrap();

        let outcome = db
            .complete_playable(1, 1, 2, Some("Two"), Some(42), Some(2), Some(2_520_000))
            .unwrap();
        assert!(outcome.newly_watched);
        assert!(outcome.can_undo);
        assert_eq!(watched_pairs(&db, 1), vec![(1, 1), (1, 2)]);
        assert_eq!(item_row(&db, 1).0, "completed");
        assert_eq!(item_row(&db, 1).5, Some(1));
        assert_eq!(item_row(&db, 1).6, Some(2));
        assert_eq!(
            file_rows(&db, 1)
                .iter()
                .map(|(_, w, _)| *w)
                .collect::<Vec<_>>(),
            vec![1, 1]
        );
        let done = bookmark(&db, 1, 1, 2).unwrap();
        assert!(done.finished_at.is_some());
        assert_eq!(done.position_ms, 0);
        assert_eq!(done.watch_seconds, 30); // watch time preserved
        assert_eq!(
            db.get_playback_state(1, 1, 2, Some(2_520_000))
                .unwrap()
                .resume_position_ms,
            0
        );

        // Undo removes the tick, restores the bookmark as paused and
        // recomputes (Completed -> Active).
        db.undo_playback_completion(1, 1, 2, 500_000).unwrap();
        assert_eq!(watched_pairs(&db, 1), vec![(1, 1)]);
        assert_eq!(item_row(&db, 1).0, "in_progress");
        assert_eq!(
            file_rows(&db, 1)
                .iter()
                .map(|(_, w, _)| *w)
                .collect::<Vec<_>>(),
            vec![1, 0]
        );
        let restored = bookmark(&db, 1, 1, 2).unwrap();
        assert_eq!(restored.position_ms, 500_000);
        assert!(restored.finished_at.is_none());
        assert_eq!(restored.watch_seconds, 30);
        assert_eq!(
            db.get_playback_state(1, 1, 2, Some(2_520_000))
                .unwrap()
                .resume_position_ms,
            500_000
        );

        // Rewatch of the already-ticked S1E1: no new tick, no undo, no status
        // change, watched_at untouched; the row is only stamped finished.
        let item_before = item_row(&db, 1);
        db.save_playback_progress(1, 1, 1, 200_000, Some(2_400_000), 6)
            .unwrap();
        let rewatch = db
            .complete_playable(1, 1, 1, Some("One"), Some(40), Some(1), Some(2_400_000))
            .unwrap();
        assert!(!rewatch.newly_watched);
        assert!(!rewatch.can_undo);
        assert_eq!(item_row(&db, 1), item_before);
        assert_eq!(watched_pairs(&db, 1), vec![(1, 1)]);
        assert_eq!(db.get_watched_episodes(1).unwrap()[0].watched_at, ep1_watched_at);
        let finished = bookmark(&db, 1, 1, 1).unwrap();
        assert!(finished.finished_at.is_some());
        assert_eq!(finished.position_ms, 0);
        assert_eq!(finished.watch_seconds, 6);
        db.undo_playback_completion(1, 1, 1, 200_000).unwrap();
        assert_eq!(bookmark(&db, 1, 1, 1).unwrap().position_ms, 0);

        drop(db);
        remove_db_files(&path);
    }

    #[test]
    fn complete_playable_movie_file_and_movie_without_file() {
        let (db, path) = test_movie_db("b3_play_movie");
        db.save_playback_progress(1, 0, 0, 300_000, Some(7_200_000), 20)
            .unwrap();
        let outcome = db
            .complete_playable(1, 0, 0, None, None, None, Some(7_200_000))
            .unwrap();
        assert!(outcome.newly_watched);
        assert!(outcome.can_undo);
        assert_eq!(item_row(&db, 1).0, "completed");
        assert_eq!(file_rows(&db, 1)[0].1, 1);
        let done = bookmark(&db, 1, 0, 0).unwrap();
        assert!(done.finished_at.is_some());
        assert_eq!(done.position_ms, 0);
        assert_eq!(done.watch_seconds, 20);

        // Undo restores the file flag and turns the bookmark paused again.
        db.undo_playback_completion(1, 0, 0, 300_000).unwrap();
        assert_eq!(item_row(&db, 1).0, "none");
        assert_eq!(file_rows(&db, 1)[0].1, 0);
        let restored = bookmark(&db, 1, 0, 0).unwrap();
        assert_eq!(restored.position_ms, 300_000);
        assert!(restored.finished_at.is_none());
        assert_eq!(restored.watch_seconds, 20);

        // Second completion (rewatch): already watched -> no undo, no status
        // change; the earlier Undo record is dropped.
        db.save_playback_progress(1, 0, 0, 10_000, Some(7_200_000), 1)
            .unwrap();
        let first = db
            .complete_playable(1, 0, 0, None, None, Some(1), Some(7_200_000))
            .unwrap();
        assert!(first.newly_watched);
        let item_after_first = item_row(&db, 1);
        db.save_playback_progress(1, 0, 0, 10_000, Some(7_200_000), 1)
            .unwrap();
        let second = db
            .complete_playable(1, 0, 0, None, None, Some(1), Some(7_200_000))
            .unwrap();
        assert!(!second.newly_watched);
        assert!(!second.can_undo);
        assert_eq!(item_row(&db, 1), item_after_first);
        assert_eq!(item_row(&db, 1).0, "completed");
        assert_eq!(file_rows(&db, 1)[0].1, 1);
        // No undo record for the rewatch, so Undo does nothing.
        db.undo_playback_completion(1, 0, 0, 10_000).unwrap();
        assert_eq!(item_row(&db, 1), item_after_first);
        assert_eq!(bookmark(&db, 1, 0, 0).unwrap().position_ms, 0);
        drop(db);
        remove_db_files(&path);

        // Movie with no indexed file: completion marks the title Completed
        // directly (snapshot undo), and Undo restores status + bookmark.
        let path = temp_db_path("b3_play_movie_nofile");
        let db = Database::init(path.clone()).unwrap();
        {
            let conn = db.conn.lock().unwrap();
            conn.execute(
                "INSERT INTO media_items (media_type, title, added_at)
                 VALUES ('movie', 'Loose Movie', '2026-01-01T00:00:00Z')",
                [],
            )
            .unwrap();
        }
        db.save_playback_progress(1, 0, 0, 240_000, Some(7_200_000), 15)
            .unwrap();
        let outcome = db
            .complete_playable(1, 0, 0, None, None, None, Some(7_200_000))
            .unwrap();
        assert!(outcome.newly_watched);
        assert!(outcome.can_undo);
        assert_eq!(item_row(&db, 1).0, "completed");
        let done = bookmark(&db, 1, 0, 0).unwrap();
        assert!(done.finished_at.is_some());
        assert_eq!(done.position_ms, 0);
        assert_eq!(done.watch_seconds, 15);

        db.undo_playback_completion(1, 0, 0, 240_000).unwrap();
        assert_eq!(item_row(&db, 1).0, "none");
        let restored = bookmark(&db, 1, 0, 0).unwrap();
        assert_eq!(restored.position_ms, 240_000);
        assert!(restored.finished_at.is_none());
        assert_eq!(restored.watch_seconds, 15);

        // Rewatch of the completed movie with no file: no Undo, status stays.
        let first = db
            .complete_playable(1, 0, 0, None, None, None, Some(7_200_000))
            .unwrap();
        assert!(first.newly_watched);
        let item_after_first = item_row(&db, 1);
        db.save_playback_progress(1, 0, 0, 5_000, Some(7_200_000), 1)
            .unwrap();
        let second = db
            .complete_playable(1, 0, 0, None, None, None, Some(7_200_000))
            .unwrap();
        assert!(!second.newly_watched);
        assert!(!second.can_undo);
        assert_eq!(item_row(&db, 1), item_after_first);
        assert_eq!(item_row(&db, 1).0, "completed");
        db.undo_playback_completion(1, 0, 0, 5_000).unwrap();
        assert_eq!(item_row(&db, 1).0, "completed");
        assert_eq!(bookmark(&db, 1, 0, 0).unwrap().position_ms, 0);

        drop(db);
        remove_db_files(&path);
    }

    // --- B5: home shelf, Next Episode picking, paused info, title bookmarks ---

    fn w(season: i32, episode: i32, at: &str) -> (i32, i32, String) {
        (season, episode, at.to_string())
    }

    fn card_triples(cards: &[ShelfCard]) -> Vec<(i64, i32, i32)> {
        cards
            .iter()
            .map(|c| (c.media_item_id, c.season_number, c.episode_number))
            .collect()
    }

    fn set_progress_updated(db: &Database, media_id: i64, season: i32, episode: i32, at: &str) {
        db.conn
            .lock()
            .unwrap()
            .execute(
                "UPDATE playback_progress SET updated_at = ?1
                 WHERE media_item_id = ?2 AND season_number = ?3 AND episode_number = ?4",
                params![at, media_id, season, episode],
            )
            .unwrap();
    }

    fn tick_row(db: &Database, media_id: i64, season: i32, episode: i32, at: &str) {
        db.conn
            .lock()
            .unwrap()
            .execute(
                "INSERT INTO watched_episodes
                     (media_item_id, season_number, episode_number, watched_at)
                 VALUES (?1, ?2, ?3, ?4)",
                params![media_id, season, episode, at],
            )
            .unwrap();
    }

    #[test]
    fn is_resumable_position_rules() {
        assert!(!is_resumable_position(0, Some(7_200_000)));
        assert!(!is_resumable_position(14_999, Some(7_200_000)));
        assert!(is_resumable_position(15_000, Some(7_200_000)));
        // Exactly 60 s before the end still resumes; one ms later does not.
        assert!(is_resumable_position(7_140_000, Some(7_200_000)));
        assert!(!is_resumable_position(7_140_001, Some(7_200_000)));
        // Unknown / non-positive duration: anything >= 15 s is resumable.
        assert!(!is_resumable_position(14_999, None));
        assert!(is_resumable_position(15_000, None));
        assert!(is_resumable_position(60_000, Some(0)));
        assert!(is_resumable_position(60_000, Some(-5)));
    }

    #[test]
    fn pick_next_episode_rules() {
        // Empty episode list -> nothing to suggest.
        assert!(pick_next_episode(&[], &[]).is_none());

        let five: Vec<EpisodeSeed> = (1..=5).map(|n| seed(1, n, "Ep", 40)).collect();

        // Nothing ticked -> first episode.
        let got = pick_next_episode(&five, &[]).unwrap();
        assert_eq!((got.season_number, got.episode_number), (1, 1));

        // Anchor is the latest ticked episode in series order S1E1..S1E3 -> S1E4.
        let got = pick_next_episode(
            &five,
            &[
                w(1, 2, "2026-01-02T00:00:00Z"),
                w(1, 3, "2026-01-03T00:00:00Z"),
                w(1, 1, "2026-01-01T00:00:00Z"),
            ],
        )
        .unwrap();
        assert_eq!((got.season_number, got.episode_number), (1, 4));

        // S1E1-E3 + S1E5 ticked (E5 latest) -> nothing after the anchor, so
        // gap fill picks the first unticked episode before it (S1E4).
        let got = pick_next_episode(
            &five,
            &[
                w(1, 1, "2026-01-01T00:00:00Z"),
                w(1, 2, "2026-01-02T00:00:00Z"),
                w(1, 3, "2026-01-03T00:00:00Z"),
                w(1, 5, "2026-01-05T00:00:00Z"),
            ],
        )
        .unwrap();
        assert_eq!((got.season_number, got.episode_number), (1, 4));

        // Latest watched_at wins over series order: E1 is the latest tick, so
        // the next unticked episode after E1 is E3 (an E4 anchor would give E5).
        let got = pick_next_episode(
            &five,
            &[
                w(1, 2, "2026-01-02T00:00:00Z"),
                w(1, 4, "2026-01-03T00:00:00Z"),
                w(1, 1, "2026-01-09T00:00:00Z"),
            ],
        )
        .unwrap();
        assert_eq!((got.season_number, got.episode_number), (1, 3));

        // Tie on watched_at -> the later episode is the anchor.
        let got = pick_next_episode(
            &five,
            &[
                w(1, 1, "2026-01-05T00:00:00Z"),
                w(1, 2, "2026-01-05T00:00:00Z"),
            ],
        )
        .unwrap();
        assert_eq!((got.season_number, got.episode_number), (1, 3));

        // Finale ticked, everything before it ticked -> None (Completed).
        let all: Vec<(i32, i32, String)> = (1..=5)
            .map(|n| w(1, n, "2026-01-01T00:00:00Z"))
            .collect();
        assert!(pick_next_episode(&five, &all).is_none());

        // Multi-season: S3E5 anchor picks S3E6, not S1E1.
        let mixed = vec![
            seed(1, 1, "Pilot", 40),
            seed(2, 1, "S2", 40),
            seed(3, 5, "Five", 40),
            seed(3, 6, "Six", 40),
        ];
        let got = pick_next_episode(
            &mixed,
            &[
                w(1, 1, "2026-01-01T00:00:00Z"),
                w(2, 1, "2026-01-02T00:00:00Z"),
                w(3, 5, "2026-01-03T00:00:00Z"),
            ],
        )
        .unwrap();
        assert_eq!((got.season_number, got.episode_number), (3, 6));

        // Finale S3E6 is the anchor, S1E1 and S2E1 are unticked -> gap fill S1E1.
        let got = pick_next_episode(
            &mixed,
            &[
                w(2, 1, "2026-01-01T00:00:00Z"),
                w(3, 5, "2026-01-02T00:00:00Z"),
                w(3, 6, "2026-01-03T00:00:00Z"),
            ],
        )
        .unwrap();
        assert_eq!((got.season_number, got.episode_number), (1, 1));

        // Unsorted episode list still resolves in series order.
        let shuffled = vec![seed(2, 1, "S2", 40), seed(1, 2, "Two", 40), seed(1, 1, "One", 40)];
        let got = pick_next_episode(&shuffled, &[]).unwrap();
        assert_eq!((got.season_number, got.episode_number), (1, 1));
    }

    #[test]
    fn home_shelf_paused_sections_classification_and_ordering() {
        let path = temp_db_path("b5_shelf_paused");
        let db = Database::init(path.clone()).unwrap();
        {
            let conn = db.conn.lock().unwrap();
            conn.execute_batch(
                "INSERT INTO media_items (id, media_type, title, tmdb_id, track_status, added_at) VALUES
                    (1, 'movie', 'Movie A', NULL, 'planned', '2026-01-01T00:00:00Z'),
                    (2, 'tv', 'Show B', 111, 'in_progress', '2026-01-01T00:00:00Z'),
                    (3, 'tv', 'Show C', 222, 'completed', '2026-01-01T00:00:00Z'),
                    (4, 'movie', 'Movie D', NULL, 'completed', '2026-01-01T00:00:00Z'),
                    (5, 'tv', 'Show E', 333, 'on_hold', '2026-01-01T00:00:00Z'),
                    (6, 'movie', 'Movie F', NULL, 'none', '2026-01-01T00:00:00Z'),
                    (7, 'movie', 'Movie G', NULL, 'none', '2026-01-01T00:00:00Z'),
                    (8, 'movie', 'Movie H', NULL, 'dropped', '2026-01-01T00:00:00Z');
                 INSERT INTO media_files (media_item_id, file_path, file_name, season, episode, episode_title, added_at) VALUES
                    (1, 'C:/movies/a.mkv', 'a.mkv', NULL, NULL, NULL, '2026-01-01T00:00:00Z'),
                    (2, 'C:/shows/b/s01e02.mkv', 's01e02.mkv', 1, 2, 'B Two', '2026-01-01T00:00:00Z'),
                    (2, 'C:/shows/b/s01e03.mkv', 's01e03.mkv', 1, 3, 'B Three', '2026-01-01T00:00:00Z'),
                    (3, 'C:/shows/c/s02e04.mkv', 's02e04.mkv', 2, 4, 'C Four', '2026-01-01T00:00:00Z'),
                    (4, 'C:/movies/d.mkv', 'd.mkv', NULL, NULL, NULL, '2026-01-01T00:00:00Z'),
                    (5, 'C:/shows/e/s01e01.mkv', 's01e01.mkv', 1, 1, 'E One', '2026-01-01T00:00:00Z');",
            )
            .unwrap();
        }
        let dur = Some(2_700_000);
        db.save_playback_progress(1, 0, 0, 600_000, Some(7_200_000), 10).unwrap();
        db.save_playback_progress(2, 1, 2, 300_000, dur, 10).unwrap();
        db.save_playback_progress(2, 1, 3, 600_000, dur, 10).unwrap();
        db.save_playback_progress(3, 2, 4, 900_000, dur, 10).unwrap();
        db.save_playback_progress(4, 0, 0, 1_000_000, Some(7_200_000), 10).unwrap();
        db.save_playback_progress(5, 1, 1, 60_000, dur, 10).unwrap();
        db.save_playback_progress(8, 0, 0, 100_000, Some(3_600_000), 10).unwrap();
        // Not cards: below 15 s, inside the last 60 s, and a finished row.
        db.save_playback_progress(6, 0, 0, 10_000, Some(7_200_000), 1).unwrap();
        db.save_playback_progress(7, 0, 0, 7_170_000, Some(7_200_000), 1).unwrap();
        db.save_playback_progress(6, 1, 1, 300_000, dur, 5).unwrap();
        {
            let conn = db.conn.lock().unwrap();
            conn.execute(
                "UPDATE playback_progress SET finished_at = '2026-01-05T00:00:00Z'
                 WHERE media_item_id = 6 AND season_number = 1 AND episode_number = 1",
                [],
            )
            .unwrap();
        }
        set_progress_updated(&db, 1, 0, 0, "2026-03-01T10:00:00Z");
        set_progress_updated(&db, 2, 1, 2, "2026-03-01T12:00:00Z");
        set_progress_updated(&db, 2, 1, 3, "2026-03-01T11:00:00Z");
        set_progress_updated(&db, 3, 2, 4, "2026-03-02T09:00:00Z");
        set_progress_updated(&db, 4, 0, 0, "2026-03-03T09:00:00Z");
        set_progress_updated(&db, 5, 1, 1, "2026-03-04T09:00:00Z");
        set_progress_updated(&db, 8, 0, 0, "2026-03-01T09:00:00Z");

        let (watching, rewatching) = db.list_home_shelf_paused().unwrap();
        // Non-Completed titles (planned, active, on hold, dropped), newest first.
        assert_eq!(
            card_triples(&watching),
            vec![
                (5, 1, 1),
                (2, 1, 2),
                (2, 1, 3),
                (1, 0, 0),
                (8, 0, 0),
            ]
        );
        // Completed titles (show and movie), newest first.
        assert_eq!(card_triples(&rewatching), vec![(4, 0, 0), (3, 2, 4)]);

        // Cards carry the still/title metadata and the local file they resume.
        let show_b_e2 = watching.iter().find(|c| c.media_item_id == 2 && c.episode_number == 2).unwrap();
        assert_eq!(show_b_e2.title, "Show B");
        assert_eq!(show_b_e2.media_type, "tv");
        assert_eq!(show_b_e2.season_number, 1);
        assert_eq!(show_b_e2.episode_title.as_deref(), Some("B Two"));
        assert_eq!(show_b_e2.file_path.as_deref(), Some("C:/shows/b/s01e02.mkv"));
        assert!(show_b_e2.file_id.is_some());
        let movie_a = watching.iter().find(|c| c.media_item_id == 1).unwrap();
        assert_eq!(movie_a.file_path.as_deref(), Some("C:/movies/a.mkv"));
        assert!(movie_a.episode_title.is_none());
        let movie_h = watching.iter().find(|c| c.media_item_id == 8).unwrap();
        assert!(movie_h.file_id.is_none());
        assert!(movie_h.file_path.is_none());

        // A status flip moves the card between sections; the bookmark is kept
        // and never dropped, and flipping back moves it back.
        db.conn
            .lock()
            .unwrap()
            .execute("UPDATE media_items SET track_status = 'completed' WHERE id = 5", [])
            .unwrap();
        let (watching, rewatching) = db.list_home_shelf_paused().unwrap();
        assert_eq!(
            card_triples(&watching),
            vec![(2, 1, 2), (2, 1, 3), (1, 0, 0), (8, 0, 0)]
        );
        assert_eq!(
            card_triples(&rewatching),
            vec![(5, 1, 1), (4, 0, 0), (3, 2, 4)]
        );
        assert_eq!(bookmark(&db, 5, 1, 1).unwrap().position_ms, 60_000);
        db.conn
            .lock()
            .unwrap()
            .execute("UPDATE media_items SET track_status = 'in_progress' WHERE id = 5", [])
            .unwrap();
        let (watching, rewatching) = db.list_home_shelf_paused().unwrap();
        assert_eq!(card_triples(&watching)[0], (5, 1, 1));
        assert_eq!(card_triples(&rewatching), vec![(4, 0, 0), (3, 2, 4)]);

        // Dismissing one bookmark removes only that card; the other bookmark
        // on the same title stays.
        db.dismiss_bookmark(2, 1, 3).unwrap();
        let (watching, _) = db.list_home_shelf_paused().unwrap();
        assert_eq!(
            card_triples(&watching),
            vec![(5, 1, 1), (2, 1, 2), (1, 0, 0), (8, 0, 0)]
        );
        assert!(bookmark(&db, 2, 1, 3).is_none());

        drop(db);
        remove_db_files(&path);
    }

    #[test]
    fn home_shelf_paused_caps_each_section_at_twelve() {
        let path = temp_db_path("b5_shelf_cap");
        let db = Database::init(path.clone()).unwrap();
        // 1..=14: non-Completed (Continue Watching); 15..=28: Completed
        // (Continue Rewatching). Each section has more rows than its cap.
        for i in 1..=28 {
            let status = if i <= 14 { "in_progress" } else { "completed" };
            db.conn
                .lock()
                .unwrap()
                .execute(
                    "INSERT INTO media_items (id, media_type, title, track_status, added_at)
                     VALUES (?1, 'movie', ?2, ?3, '2026-01-01T00:00:00Z')",
                    params![i, format!("Movie {i}"), status],
                )
                .unwrap();
            db.save_playback_progress(i, 0, 0, 600_000, Some(7_200_000), 5)
                .unwrap();
            let day = if i <= 14 { i } else { i - 14 };
            set_progress_updated(&db, i, 0, 0, &format!("2026-04-{:02}T00:00:00Z", day));
        }
        let (watching, rewatching) = db.list_home_shelf_paused().unwrap();
        assert_eq!(
            watching.iter().map(|c| c.media_item_id).collect::<Vec<_>>(),
            (3..=14).rev().collect::<Vec<_>>()
        );
        assert_eq!(
            rewatching.iter().map(|c| c.media_item_id).collect::<Vec<_>>(),
            (17..=28).rev().collect::<Vec<_>>()
        );

        drop(db);
        remove_db_files(&path);
    }

    #[test]
    fn dismiss_bookmark_clears_only_the_bookmark() {
        let (db, path) = test_show_db("b5_dismiss");
        assert!(db
            .mark_episode_watched(1, 1, 1, Some("Pilot"), Some(42))
            .unwrap());
        let status_before = item_row(&db, 1);
        // A paused rewatch on the ticked episode and a paused next episode.
        db.save_playback_progress(1, 1, 1, 300_000, Some(2_520_000), 5)
            .unwrap();
        db.save_playback_progress(1, 1, 2, 200_000, Some(2_520_000), 5)
            .unwrap();

        db.dismiss_bookmark(1, 1, 1).unwrap();
        assert!(bookmark(&db, 1, 1, 1).is_none());
        assert_eq!(watched_pairs(&db, 1), vec![(1, 1)]);
        assert_eq!(item_row(&db, 1), status_before);
        assert_eq!(bookmark(&db, 1, 1, 2).unwrap().position_ms, 200_000);

        // Title bookmarks list only the remaining resumable bookmark.
        let marks = db.list_title_bookmarks(1).unwrap();
        assert_eq!(marks.len(), 1);
        assert_eq!((marks[0].season_number, marks[0].episode_number), (1, 2));

        // Non-resumable rows (< 15 s) are not listed as title bookmarks.
        db.save_playback_progress(1, 2, 1, 5_000, Some(2_520_000), 1)
            .unwrap();
        let marks = db.list_title_bookmarks(1).unwrap();
        assert_eq!(marks.len(), 1);
        assert_eq!((marks[0].season_number, marks[0].episode_number), (1, 2));

        drop(db);
        remove_db_files(&path);
    }

    #[test]
    fn list_next_episode_shows_selects_active_unpaused_shows() {
        let path = temp_db_path("b5_shelf_shows");
        let db = Database::init(path.clone()).unwrap();
        {
            let conn = db.conn.lock().unwrap();
            conn.execute_batch(
                "INSERT INTO media_items (id, media_type, title, tmdb_id, track_status, last_watched_at, added_at) VALUES
                    (1, 'tv', 'Active Unpaused', 111, 'in_progress', '2026-02-01T00:00:00Z', '2026-01-01T00:00:00Z'),
                    (2, 'tv', 'Active Paused', 222, 'in_progress', '2026-02-05T00:00:00Z', '2026-01-01T00:00:00Z'),
                    (3, 'tv', 'Completed Show', 333, 'completed', '2026-02-06T00:00:00Z', '2026-01-01T00:00:00Z'),
                    (4, 'tv', 'On Hold Show', 444, 'on_hold', '2026-02-07T00:00:00Z', '2026-01-01T00:00:00Z'),
                    (5, 'tv', 'Active No TMDB', NULL, 'in_progress', '2026-02-08T00:00:00Z', '2026-01-01T00:00:00Z'),
                    (6, 'movie', 'Active Movie', 555, 'in_progress', '2026-02-09T00:00:00Z', '2026-01-01T00:00:00Z'),
                    (7, 'tv', 'Active Newer', 777, 'in_progress', '2026-02-03T00:00:00Z', '2026-01-01T00:00:00Z'),
                    (8, 'tv', 'Active Finished Only', 888, 'in_progress', '2026-01-15T00:00:00Z', '2026-01-01T00:00:00Z');",
            )
            .unwrap();
        }
        // Item 2 has a resumable bookmark -> excluded while paused.
        db.save_playback_progress(2, 1, 1, 300_000, Some(2_700_000), 5)
            .unwrap();
        // Item 1 has only a non-resumable bookmark -> still included.
        db.save_playback_progress(1, 1, 1, 5_000, Some(2_700_000), 1)
            .unwrap();
        // Item 8 has only a finished row -> still included.
        db.save_playback_progress(8, 1, 1, 300_000, Some(2_700_000), 5)
            .unwrap();
        db.conn
            .lock()
            .unwrap()
            .execute(
                "UPDATE playback_progress SET finished_at = '2026-01-10T00:00:00Z'
                 WHERE media_item_id = 8",
                [],
            )
            .unwrap();

        let shows = db.list_next_episode_shows().unwrap();
        // Newest activity first: item 7 (2026-02-03) before item 1 (2026-02-01).
        assert_eq!(
            shows.iter().map(|s| s.media_item_id).collect::<Vec<_>>(),
            vec![7, 1, 8]
        );
        let first = shows.iter().find(|s| s.media_item_id == 1).unwrap();
        assert_eq!(first.tmdb_id, 111);
        assert_eq!(first.title, "Active Unpaused");

        // Dismissing the paused bookmark makes item 2 eligible (newest first).
        db.dismiss_bookmark(2, 1, 1).unwrap();
        let shows = db.list_next_episode_shows().unwrap();
        assert_eq!(
            shows.iter().map(|s| s.media_item_id).collect::<Vec<_>>(),
            vec![2, 7, 1, 8]
        );

        drop(db);
        remove_db_files(&path);
    }

    #[test]
    fn next_episode_for_show_attaches_local_file_and_respects_ticks() {
        let (db, path) = test_show_db("b5_next_ep");
        let show = ShelfShow {
            media_item_id: 1,
            tmdb_id: 42,
            title: "Test Show".to_string(),
            year: Some(2020),
            poster_local_path: None,
            backdrop_local_path: None,
            activity_at: String::new(),
        };
        let seeds = vec![
            seed(1, 1, "One", 40),
            seed(1, 2, "Two", 42),
            seed(1, 3, "Three", 44),
            seed(2, 1, "Four", 45),
        ];

        // Nothing ticked -> first episode, local file attached.
        let card = db.next_episode_for_show(&show, &seeds).unwrap().unwrap();
        assert_eq!((card.season_number, card.episode_number), (1, 1));
        assert_eq!(card.episode_title.as_deref(), Some("One"));
        assert_eq!(card.runtime, Some(40));
        assert_eq!(card.file_path.as_deref(), Some("C:/shows/s01e01.mkv"));
        assert!(card.file_id.is_some());
        assert_eq!(card.media_type, "tv");
        assert_eq!(card.title, "Test Show");

        // Ticks S1E1, S1E2 and S2E1 (out of order) -> gap fill picks S1E3
        // which is not on disk.
        tick_row(&db, 1, 1, 1, "2026-01-01T00:00:00Z");
        tick_row(&db, 1, 1, 2, "2026-01-02T00:00:00Z");
        tick_row(&db, 1, 2, 1, "2026-01-03T00:00:00Z");
        let card = db.next_episode_for_show(&show, &seeds).unwrap().unwrap();
        assert_eq!((card.season_number, card.episode_number), (1, 3));
        assert!(card.file_id.is_none());
        assert!(card.file_path.is_none());

        // Everything ticked -> no Next Episode card.
        tick_row(&db, 1, 1, 3, "2026-01-04T00:00:00Z");
        assert!(db.next_episode_for_show(&show, &seeds).unwrap().is_none());

        // Empty episode list (TMDB unavailable) -> no card either.
        let empty_show = ShelfShow {
            media_item_id: 1,
            ..show
        };
        assert!(db.next_episode_for_show(&empty_show, &[]).unwrap().is_none());

        drop(db);
        remove_db_files(&path);
    }

    #[test]
    fn show_page_next_episode_gates_by_status_pause_and_ticks() {
        let (db, path) = test_show_db("b6_show_ep");
        let seeds = vec![
            seed(1, 1, "Pilot", 40),
            seed(1, 2, "Two", 41),
            seed(1, 3, "Three", 42),
            seed(2, 1, "Four", 43),
        ];
        // Untracked show without a TMDB id -> no card.
        assert!(db.next_episode_show(1).unwrap().is_none());

        // Active with a TMDB id, nothing ticked -> first episode, local file
        // attached.
        db.conn
            .lock()
            .unwrap()
            .execute_batch(
                "UPDATE media_items SET tmdb_id = 42, track_status = 'in_progress' WHERE id = 1;",
            )
            .unwrap();
        let show = db.next_episode_show(1).unwrap().unwrap();
        let card = db.next_episode_for_show(&show, &seeds).unwrap().unwrap();
        assert_eq!((card.season_number, card.episode_number), (1, 1));
        assert_eq!(card.file_id, Some(1));
        assert_eq!(card.file_path.as_deref(), Some("C:/shows/s01e01.mkv"));

        // A paused bookmark suppresses the card; X (dismiss) brings it back.
        db.save_playback_progress(1, 1, 2, 300_000, Some(2_400_000), 5)
            .unwrap();
        assert!(db.next_episode_show(1).unwrap().is_none());
        db.dismiss_bookmark(1, 1, 2).unwrap();
        assert!(db.next_episode_show(1).unwrap().is_some());

        // S1E1, S1E3 and S2E1 ticked out of order -> anchor is S2E1 (latest
        // watched_at), nothing follows it, so gap fill picks S1E2 (on disk).
        tick_row(&db, 1, 1, 1, "2026-01-01T00:00:00Z");
        tick_row(&db, 1, 1, 3, "2026-01-02T00:00:00Z");
        tick_row(&db, 1, 2, 1, "2026-01-03T00:00:00Z");
        let show = db.next_episode_show(1).unwrap().unwrap();
        let card = db.next_episode_for_show(&show, &seeds).unwrap().unwrap();
        assert_eq!((card.season_number, card.episode_number), (1, 2));
        assert_eq!(card.file_path.as_deref(), Some("C:/shows/s01e02.mkv"));

        // A paused rewatch on the already-ticked S1E1 suppresses the card while
        // paused; dismissing it does not move the anchor (S1E2 is still next).
        db.save_playback_progress(1, 1, 1, 200_000, Some(2_400_000), 4)
            .unwrap();
        assert!(db.next_episode_show(1).unwrap().is_none());
        db.dismiss_bookmark(1, 1, 1).unwrap();
        let show = db.next_episode_show(1).unwrap().unwrap();
        let card = db.next_episode_for_show(&show, &seeds).unwrap().unwrap();
        assert_eq!((card.season_number, card.episode_number), (1, 2));

        // On Hold, Dropped and Completed shows get no card while unpaused.
        for status in ["on_hold", "dropped", "completed"] {
            db.conn
                .lock()
                .unwrap()
                .execute(
                    "UPDATE media_items SET track_status = ?1 WHERE id = 1",
                    params![status],
                )
                .unwrap();
            assert!(db.next_episode_show(1).unwrap().is_none());
        }
        db.conn
            .lock()
            .unwrap()
            .execute(
                "UPDATE media_items SET track_status = 'in_progress' WHERE id = 1",
                [],
            )
            .unwrap();
        assert!(db.next_episode_show(1).unwrap().is_some());

        // Every episode ticked -> active show with no episode left to suggest.
        tick_row(&db, 1, 1, 2, "2026-01-04T00:00:00Z");
        let show = db.next_episode_show(1).unwrap().unwrap();
        assert!(db.next_episode_for_show(&show, &seeds).unwrap().is_none());

        drop(db);
        remove_db_files(&path);
    }

    #[test]
    fn attach_paused_newest_resumable_bookmark_wins_with_local_file() {
        let (db, path) = test_show_db("b5_attach");
        db.conn
            .lock()
            .unwrap()
            .execute_batch(
                "INSERT INTO media_items (id, media_type, title, added_at)
                 VALUES (2, 'movie', 'Test Movie', '2026-01-01T00:00:00Z');
                 INSERT INTO media_files (media_item_id, file_path, file_name, added_at)
                 VALUES (2, 'C:/movies/m.mkv', 'm.mkv', '2026-01-01T00:00:00Z');",
            )
            .unwrap();
        db.save_playback_progress(1, 1, 1, 100_000, Some(2_520_000), 5)
            .unwrap();
        db.save_playback_progress(1, 1, 2, 200_000, Some(2_520_000), 5)
            .unwrap();
        db.save_playback_progress(2, 0, 0, 300_000, Some(7_200_000), 5)
            .unwrap();
        set_progress_updated(&db, 1, 1, 1, "2026-05-01T00:00:00Z");
        set_progress_updated(&db, 1, 1, 2, "2026-05-02T00:00:00Z");
        set_progress_updated(&db, 2, 0, 0, "2026-05-01T00:00:00Z");

        let items = db.list_media(&MediaQuery::default()).unwrap();
        let show = items.iter().find(|i| i.id == 1).unwrap();
        let paused = show.paused.as_ref().expect("show paused");
        assert_eq!((paused.season_number, paused.episode_number), (1, 2));
        assert_eq!(paused.position_ms, 200_000);
        assert_eq!(paused.duration_ms, Some(2_520_000));
        assert_eq!(paused.file_path.as_deref(), Some("C:/shows/s01e02.mkv"));
        let movie = items.iter().find(|i| i.id == 2).unwrap();
        let paused = movie.paused.as_ref().expect("movie paused");
        assert_eq!((paused.season_number, paused.episode_number), (0, 0));
        assert_eq!(paused.position_ms, 300_000);
        assert_eq!(paused.file_path.as_deref(), Some("C:/movies/m.mkv"));

        // Title detail attaches the same paused info.
        let detail = db.get_media_detail(1).unwrap();
        let paused = detail.item.paused.as_ref().expect("detail paused");
        assert_eq!((paused.season_number, paused.episode_number), (1, 2));

        // A newer non-resumable bookmark does not replace the paused one.
        db.save_playback_progress(1, 1, 2, 10_000, Some(2_520_000), 1)
            .unwrap();
        set_progress_updated(&db, 1, 1, 2, "2026-05-03T00:00:00Z");
        let detail = db.get_media_detail(1).unwrap();
        let paused = detail.item.paused.as_ref().expect("still paused");
        assert_eq!((paused.season_number, paused.episode_number), (1, 1));
        assert_eq!(paused.position_ms, 100_000);

        // A paused episode with no local file has no file path to resume.
        db.save_playback_progress(1, 3, 1, 400_000, Some(2_520_000), 5)
            .unwrap();
        set_progress_updated(&db, 1, 3, 1, "2026-05-04T00:00:00Z");
        let detail = db.get_media_detail(1).unwrap();
        let paused = detail.item.paused.as_ref().expect("paused");
        assert_eq!((paused.season_number, paused.episode_number), (3, 1));
        assert!(paused.file_path.is_none());

        drop(db);
        remove_db_files(&path);
    }

    fn empty_entries_query() -> EntriesQuery {
        EntriesQuery {
            media_type: None,
            entry_type: None,
            status: None,
            tier: None,
            sort_by: None,
            search: None,
        }
    }

    fn empty_diary_query() -> DiaryQuery {
        DiaryQuery {
            media_type: None,
            entry_type: None,
            tier: None,
            year: None,
            month: None,
            rewatches_only: None,
            search: None,
        }
    }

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
