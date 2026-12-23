use super::helpers::*;
use super::*;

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
