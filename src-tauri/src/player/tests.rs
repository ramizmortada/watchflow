use super::gesture::{
    GestureEffect, GestureMachine, PointerButton, PointerEvent, WheelAccumulator,
    DRAG_THRESHOLD_PX,
};
use super::ipc::OBSERVED_PROPERTIES;
use super::pointer::hit_test_overlay;
use super::probe::MPV_FILE_NAME;
use super::session::normalize_font_list;
use super::*;
use serde_json::{json, Value};
use std::fs;
use std::path::PathBuf;
use std::time::{Duration, Instant};


    fn temp_dir(name: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!(
            "watchflow-player-test-{}-{}",
            name,
            std::process::id()
        ));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).unwrap();
        dir
    }

    #[test]
    fn resolve_prefers_bundled_over_dev_and_installed() {
        let bundled = temp_dir("bundled");
        let dev_dir = temp_dir("dev");
        let installed_dir = temp_dir("installed");
        let bundled_exe = bundled.join(MPV_FILE_NAME);
        let dev_exe = dev_dir.join(sidecar_file_name());
        let installed_exe = installed_dir.join("mpv.exe");
        fs::write(&bundled_exe, b"bundled").unwrap();
        fs::write(&dev_exe, b"dev").unwrap();
        fs::write(&installed_exe, b"installed").unwrap();

        let found = resolve_mpv(
            Some(&bundled),
            Some(&dev_exe),
            &[installed_exe.clone()],
        );
        assert_eq!(found, Some((bundled_exe, MpvSource::Bundled)));
    }

    #[test]
    fn resolve_falls_back_to_dev_then_installed() {
        let empty = temp_dir("empty");
        let dev_dir = temp_dir("dev2");
        let installed_dir = temp_dir("installed2");
        let dev_exe = dev_dir.join(sidecar_file_name());
        let installed_exe = installed_dir.join("mpv.exe");
        fs::write(&dev_exe, b"dev").unwrap();
        fs::write(&installed_exe, b"installed").unwrap();

        let found = resolve_mpv(Some(&empty), Some(&dev_exe), &[installed_exe.clone()]);
        assert_eq!(found, Some((dev_exe, MpvSource::Dev)));

        let found = resolve_mpv(Some(&empty), Some(&dev_dir.join("missing.exe")), &[installed_exe.clone()]);
        assert_eq!(found, Some((installed_exe, MpvSource::Installed)));

        // VLC and other players must never be picked up as mpv.
        let vlc = installed_dir.join("vlc.exe");
        fs::write(&vlc, b"vlc").unwrap();
        assert_eq!(resolve_mpv(Some(&empty), None, &[vlc]), None);
    }

    #[test]
    fn resolve_returns_none_when_nothing_exists() {
        let empty = temp_dir("nothing");
        assert_eq!(
            resolve_mpv(Some(&empty), Some(&empty.join("missing.exe")), &[]),
            None
        );
    }

    #[test]
    fn spawn_args_contain_required_flags() {
        let args = build_spawn_args(4242, "watchflow-player-1", 80);
        assert!(args.contains(&"--no-config".to_string()));
        assert!(args.contains(&"--idle=yes".to_string()));
        assert!(args.contains(&"--input-ipc-server=\\\\.\\pipe\\watchflow-player-1".to_string()));
        assert!(args.contains(&"--volume=80".to_string()));
        if cfg!(windows) {
            assert!(args.contains(&"--wid=4242".to_string()));
        }
        // No mpv-owned keyboard bindings or on-screen controls; React draws them.
        assert!(args.contains(&"--input-default-bindings=no".to_string()));
        assert!(args.contains(&"--no-osc".to_string()));
        // OSD toasts are external overlays drawn in an opaque box, not built-in OSD.
        assert!(args.contains(&"--osd-level=0".to_string()));
        assert!(args.contains(&"--osd-border-style=opaque-box".to_string()));
        // Volume is clamped.
        assert!(build_spawn_args(1, "p", 250).contains(&"--volume=100".to_string()));
    }

    #[test]
    fn sidecar_name_matches_tauri_expectation() {
        assert_eq!(sidecar_file_name(), "mpv-x86_64-pc-windows-msvc.exe");
    }

    #[test]
    fn overlay_hit_test_returns_topmost_region() {
        // Round 4: bottom-right overlay card buttons are hit-tested against
        // physical-pixel rectangles (half-open bounds), topmost region first.
        let regions = vec![
            OverlayRegion { id: "card:toast".to_string(), x: 100, y: 100, width: 200, height: 40 },
            OverlayRegion { id: "toast:action:0".to_string(), x: 250, y: 108, width: 40, height: 24 },
            OverlayRegion { id: "countdown:cancel".to_string(), x: 250, y: 108, width: 40, height: 24 },
        ];
        assert_eq!(hit_test_overlay(&regions, 120, 120).as_deref(), Some("card:toast"));
        // The later region wins where button regions overlap.
        assert_eq!(
            hit_test_overlay(&regions, 250, 108).as_deref(),
            Some("countdown:cancel")
        );
        assert_eq!(hit_test_overlay(&regions, 289, 131).as_deref(), Some("countdown:cancel"));
        // Right / bottom edges are exclusive; points outside miss.
        assert_eq!(hit_test_overlay(&regions, 290, 120).as_deref(), Some("card:toast"));
        assert_eq!(hit_test_overlay(&regions, 300, 120), None);
        assert_eq!(hit_test_overlay(&regions, 99, 120), None);
        assert_eq!(hit_test_overlay(&regions, 120, 140), None);
    }

    #[test]
    fn bundled_mpv_reports_a_version() {
        let dev = dev_mpv_path();
        if !dev.is_file() {
            eprintln!("skipping: bundled mpv not fetched (run `npm run player:fetch-mpv`)");
            return;
        }
        let found = resolve_mpv(None, Some(&dev), &[]).expect("dev binary resolves");
        assert_eq!(found.1, MpvSource::Dev);
        let version = mpv_version(&found.0).expect("mpv --version works");
        assert!(version.starts_with("mpv v"), "unexpected version line: {}", version);
    }

    #[test]
    fn idle_session_round_trips_commands_and_observations() {
        let dev = dev_mpv_path();
        if !dev.is_file() {
            eprintln!("skipping: bundled mpv not fetched (run `npm run player:fetch-mpv`)");
            return;
        }
        let mut process = MpvProcess::spawn(&dev, build_idle_args).expect("spawn idle mpv");
        for (index, property) in OBSERVED_PROPERTIES.iter().enumerate() {
            process.observe(index as u32 + 1, property).expect("observe");
        }
        assert!(process.is_alive());

        process
            .send(json!(["set_property", "volume", 40]))
            .expect("set volume");
        let snapshot = process
            .wait_for(Duration::from_secs(5), |s| (s.volume - 40.0).abs() < 0.01)
            .expect("volume observation arrives");
        assert_eq!(snapshot.volume, 40.0);

        process
            .send(json!(["set_property", "pause", true]))
            .expect("pause");
        let snapshot = process
            .wait_for(Duration::from_secs(5), |s| s.paused)
            .expect("pause observation arrives");
        assert!(snapshot.paused);

        process
            .send(json!(["set_property", "speed", 1.5]))
            .expect("set speed");
        let snapshot = process
            .wait_for(Duration::from_secs(5), |s| (s.speed - 1.5).abs() < 0.01)
            .expect("speed observation arrives");
        assert!((snapshot.speed - 1.5).abs() < 0.01);

        process.shutdown();
    }

    #[test]
    fn apply_property_updates_known_fields_only() {
        let mut snapshot = PlayerSnapshot::default();
        apply_property(&mut snapshot, "pause", &json!(false));
        apply_property(&mut snapshot, "time-pos", &json!(12.5));
        apply_property(&mut snapshot, "duration", &json!(120.0));
        apply_property(&mut snapshot, "eof-reached", &json!(true));
        apply_property(&mut snapshot, "unknown-property", &json!(1));
        assert!(!snapshot.paused);
        assert_eq!(snapshot.position_ms, 12_500.0);
        assert_eq!(snapshot.duration_ms, Some(120_000.0));
        assert!(snapshot.eof_reached);
        assert_eq!(snapshot.volume, 100.0);
    }

    #[test]
    fn apply_property_tracks_cache_time() {
        let mut snapshot = PlayerSnapshot::default();
        apply_property(&mut snapshot, "demuxer-cache-time", &json!(3.5));
        assert_eq!(snapshot.cache_time_ms, Some(3_500.0));
        apply_property(&mut snapshot, "demuxer-cache-time", &Value::Null);
        assert_eq!(snapshot.cache_time_ms, None);
    }

    #[test]
    fn apply_property_tracks_selected_subtitle() {
        let mut snapshot = PlayerSnapshot::default();
        assert_eq!(snapshot.sid, None);
        apply_property(&mut snapshot, "sid", &json!(2));
        assert_eq!(snapshot.sid, Some(2));
        // mpv reports `false` when subtitles are turned off.
        apply_property(&mut snapshot, "sid", &json!(false));
        assert_eq!(snapshot.sid, None);
        apply_property(&mut snapshot, "sid", &json!(1));
        assert_eq!(snapshot.sid, Some(1));
        apply_property(&mut snapshot, "sid", &Value::Null);
        assert_eq!(snapshot.sid, None);
        snapshot.reset_for_load();
        assert_eq!(snapshot.sid, None);
    }

    #[test]
    fn apply_property_tracks_selected_audio() {
        let mut snapshot = PlayerSnapshot::default();
        assert_eq!(snapshot.aid, None);
        apply_property(&mut snapshot, "aid", &json!(2));
        assert_eq!(snapshot.aid, Some(2));
        // Files without an audio track report `false` (or nil).
        apply_property(&mut snapshot, "aid", &json!(false));
        assert_eq!(snapshot.aid, None);
        apply_property(&mut snapshot, "aid", &json!(1));
        assert_eq!(snapshot.aid, Some(1));
        apply_property(&mut snapshot, "aid", &Value::Null);
        assert_eq!(snapshot.aid, None);
        apply_property(&mut snapshot, "aid", &json!(3));
        snapshot.reset_for_load();
        assert_eq!(snapshot.aid, None);
        let crashed = crashed_snapshot(snapshot);
        assert_eq!(crashed.aid, None);
    }

    #[test]
    fn apply_property_sub_delay_in_milliseconds() {
        let mut snapshot = PlayerSnapshot::default();
        assert_eq!(snapshot.sub_delay_ms, 0.0);
        // mpv reports seconds; the snapshot keeps milliseconds.
        apply_property(&mut snapshot, "sub-delay", &json!(1.25));
        assert_eq!(snapshot.sub_delay_ms, 1250.0);
        apply_property(&mut snapshot, "sub-delay", &json!(-0.5));
        assert_eq!(snapshot.sub_delay_ms, -500.0);
        apply_property(&mut snapshot, "sub-delay", &json!(0.0));
        assert_eq!(snapshot.sub_delay_ms, 0.0);
        // Non-numeric values are ignored.
        apply_property(&mut snapshot, "sub-delay", &json!("bogus"));
        assert_eq!(snapshot.sub_delay_ms, 0.0);
        // A new file starts with no delay (mpv resets the property too).
        apply_property(&mut snapshot, "sub-delay", &json!(2.0));
        apply_event(&mut snapshot, "start-file", &json!({ "event": "start-file" }));
        assert_eq!(snapshot.sub_delay_ms, 0.0);
        apply_property(&mut snapshot, "sub-delay", &json!(3.0));
        snapshot.reset_for_load();
        assert_eq!(snapshot.sub_delay_ms, 0.0);
    }

    #[test]
    fn apply_event_tracks_loading_errors_and_eof() {
        let mut snapshot = PlayerSnapshot::default();
        apply_event(&mut snapshot, "start-file", &json!({ "event": "start-file" }));
        assert!(!snapshot.loaded);
        apply_event(&mut snapshot, "file-loaded", &json!({ "event": "file-loaded" }));
        assert!(snapshot.loaded);

        apply_property(&mut snapshot, "duration", &json!(100.0));
        apply_property(&mut snapshot, "time-pos", &json!(99.0));
        apply_event(
            &mut snapshot,
            "end-file",
            &json!({ "event": "end-file", "reason": "eof" }),
        );
        assert!(!snapshot.loaded);
        assert!(snapshot.eof_reached);
        assert_eq!(snapshot.path, None);
        assert_eq!(snapshot.position_ms, 100_000.0);
        assert_eq!(snapshot.error, None);

        // A new file starts clean.
        apply_event(&mut snapshot, "start-file", &json!({ "event": "start-file" }));
        assert!(!snapshot.eof_reached);
        assert_eq!(snapshot.duration_ms, None);
        assert_eq!(snapshot.position_ms, 0.0);

        apply_event(
            &mut snapshot,
            "end-file",
            &json!({
                "event": "end-file",
                "reason": "error",
                "error": "Failed to recognize file format."
            }),
        );
        assert!(!snapshot.loaded);
        assert_eq!(
            snapshot.error.as_deref(),
            Some("This file could not be played: Failed to recognize file format.")
        );

        // The next successful load clears the error.
        apply_event(&mut snapshot, "start-file", &json!({ "event": "start-file" }));
        assert_eq!(snapshot.error, None);
        apply_event(&mut snapshot, "file-loaded", &json!({ "event": "file-loaded" }));
        assert!(snapshot.loaded);
        assert_eq!(snapshot.error, None);
    }

    #[test]
    fn reset_for_load_clears_previous_file_state_but_keeps_prefs() {
        let mut snapshot = PlayerSnapshot {
            position_ms: 5_000.0,
            duration_ms: Some(9_000.0),
            cache_time_ms: Some(1_000.0),
            path: Some("old.mkv".to_string()),
            eof_reached: true,
            loaded: true,
            error: Some("boom".to_string()),
            title: Some("Old.mkv".to_string()),
            playback: Some(crate::models::PlaybackMeta {
                media_item_id: Some(7),
                season: Some(0),
                episode: Some(0),
                ..Default::default()
            }),
            paused: false,
            volume: 42.0,
            ..Default::default()
        };
        snapshot.reset_for_load();
        assert_eq!(snapshot.position_ms, 0.0);
        assert_eq!(snapshot.duration_ms, None);
        assert_eq!(snapshot.cache_time_ms, None);
        assert_eq!(snapshot.path, None);
        assert!(!snapshot.loaded);
        assert!(!snapshot.eof_reached);
        assert_eq!(snapshot.error, None);
        assert_eq!(snapshot.title, None);
        assert_eq!(snapshot.playback, None);
        assert!(!snapshot.paused);
        assert_eq!(snapshot.volume, 42.0);
    }

    #[test]
    fn resolve_load_target_accepts_stream_urls_and_existing_files() {
        assert_eq!(
            resolve_load_target("  http://127.0.0.1:43123/stream/abc123  ").unwrap(),
            "http://127.0.0.1:43123/stream/abc123"
        );
        assert_eq!(
            resolve_load_target("https://example.com/video.m3u8?token=1").unwrap(),
            "https://example.com/video.m3u8?token=1"
        );
        let exe = std::env::current_exe().unwrap();
        let exe_str = exe.to_string_lossy().to_string();
        assert_eq!(resolve_load_target(&exe_str).unwrap(), exe_str);

        // Empty input, missing local files and non-http schemes are rejected.
        assert!(resolve_load_target("   ").is_err());
        assert!(resolve_load_target("Z:\\definitely\\missing\\video.mkv")
            .unwrap_err()
            .starts_with("File not found:"));
        assert!(resolve_load_target("ftp://example.com/video.mp4").is_err());

        assert!(is_stream_url("HTTP://127.0.0.1:8080/stream/x"));
        assert!(!is_stream_url("C:\\videos\\movie.mkv"));
        assert!(!is_stream_url("http:/broken"));
    }

    #[test]
    fn title_for_source_prefers_given_title_then_derives_one() {
        assert_eq!(
            title_for_source("http://127.0.0.1:1/stream/abc", Some("  Dune (2021)  ")),
            Some("Dune (2021)".to_string())
        );
        assert_eq!(
            title_for_source("http://127.0.0.1:1/stream/abc?x=1", Some("   ")),
            Some("abc".to_string())
        );
        assert_eq!(
            title_for_source("https://example.com/live/playlist.m3u8?token=abc", None),
            Some("playlist.m3u8".to_string())
        );
        assert_eq!(
            title_for_source("C:\\Videos\\Shows\\S01E02.mkv", None),
            Some("S01E02.mkv".to_string())
        );
    }

    #[test]
    fn playable_file_key_is_stable_across_path_spellings_and_stream_kinds() {
        use crate::models::PlaybackMeta;
        // Local files: lowercased path, either slash, no trailing slash.
        assert_eq!(
            playable_file_key(Some(" C:\\Videos\\Shows\\S01E02.MKV "), None),
            Some("c:\\videos\\shows\\s01e02.mkv".to_string())
        );
        assert_eq!(
            playable_file_key(Some("C:/Videos/Shows/S01E02.mkv"), None),
            Some("c:\\videos\\shows\\s01e02.mkv".to_string())
        );
        // No source at all.
        assert_eq!(playable_file_key(None, None), None);
        assert_eq!(playable_file_key(Some("   "), None), None);

        // Torrent stream with the local video file: keyed by that file, so a
        // changed stream port / URL never loses the preference.
        let with_file = PlaybackMeta {
            file_path: Some("D:\\Torrents\\Dune.2021.1080p.mkv".to_string()),
            ..Default::default()
        };
        assert_eq!(
            playable_file_key(Some("http://127.0.0.1:51234/stream/abc123"), Some(&with_file)),
            Some("d:\\torrents\\dune.2021.1080p.mkv".to_string())
        );
        // Same key for a local playback of that file.
        assert_eq!(
            playable_file_key(Some("d:\\torrents\\Dune.2021.1080p.mkv"), None),
            Some("d:\\torrents\\dune.2021.1080p.mkv".to_string())
        );

        // Stream without a local file: the URL's last segment (the torrent
        // hash), query/fragment stripped, lowercased.
        assert_eq!(
            playable_file_key(Some("http://127.0.0.1:51234/stream/ABC123?x=1"), None),
            Some("abc123".to_string())
        );
        let no_file = PlaybackMeta::default();
        assert_eq!(
            playable_file_key(Some("https://example.com/stream/FF00/"), Some(&no_file)),
            Some("ff00".to_string())
        );
        assert_eq!(playable_file_key(Some("https://example.com/"), None), None);
    }

    #[test]
    fn subtitle_style_commands_apply_every_style_property() {
        use crate::models::AppSettings;
        let mut settings: AppSettings = serde_json::from_value(json!({
            "tmdb_api_key": "",
            "player_path": ""
        }))
        .expect("default settings");
        // Defaults mirror mpv's own defaults.
        let commands = subtitle_style_commands(&settings);
        assert_eq!(commands.len(), 11);
        assert_eq!(commands[0], json!(["set_property", "sub-font", "sans-serif"]));
        assert_eq!(commands[1], json!(["set_property", "sub-font-size", 38]));
        assert_eq!(commands[2], json!(["set_property", "sub-color", "#FFFFFFFF"]));
        assert_eq!(commands[3], json!(["set_property", "sub-border-size", 1.65]));
        assert_eq!(commands[4], json!(["set_property", "sub-border-color", "#FF000000"]));
        // 69 % of 255 rounds to 176 (0xB0), a black box.
        assert_eq!(commands[5], json!(["set_property", "sub-back-color", "#B0000000"]));
        assert_eq!(commands[6], json!(["set_property", "sub-border-style", "background-box"]));
        assert_eq!(commands[7], json!(["set_property", "sub-pos", 100]));
        assert_eq!(commands[8], json!(["set_property", "sub-bold", false]));
        assert_eq!(commands[9], json!(["set_property", "sub-italic", false]));
        assert_eq!(commands[10], json!(["set_property", "sub-ass-override", "force"]));

        settings.subtitle_font = "Cairo".into();
        settings.subtitle_font_size = 64;
        settings.subtitle_color = "#F0a".into();
        settings.subtitle_outline_size = 3.0;
        settings.subtitle_outline_color = "#123456".into();
        settings.subtitle_background_color = "#102030".into();
        settings.subtitle_background_opacity = 50;
        settings.subtitle_position = 85;
        settings.subtitle_bold = true;
        settings.subtitle_italic = true;
        settings.subtitle_ass_override = "scale".into();
        let commands = subtitle_style_commands(&settings);
        assert_eq!(commands[0], json!(["set_property", "sub-font", "Cairo"]));
        assert_eq!(commands[1], json!(["set_property", "sub-font-size", 64]));
        assert_eq!(commands[2], json!(["set_property", "sub-color", "#FFFF00AA"]));
        assert_eq!(commands[3], json!(["set_property", "sub-border-size", 3.0]));
        assert_eq!(commands[4], json!(["set_property", "sub-border-color", "#FF123456"]));
        // 50 % of 255 = 128 (0x80).
        assert_eq!(commands[5], json!(["set_property", "sub-back-color", "#80102030"]));
        assert_eq!(commands[6], json!(["set_property", "sub-border-style", "background-box"]));
        assert_eq!(commands[7], json!(["set_property", "sub-pos", 85]));
        assert_eq!(commands[8], json!(["set_property", "sub-bold", true]));
        assert_eq!(commands[9], json!(["set_property", "sub-italic", true]));
        assert_eq!(commands[10], json!(["set_property", "sub-ass-override", "scale"]));
    }

    #[test]
    fn subtitle_style_commands_clamp_bad_values() {
        use crate::models::AppSettings;
        let settings: AppSettings = serde_json::from_value(json!({
            "tmdb_api_key": "",
            "player_path": "",
            "subtitle_font_size": 9999,
            "subtitle_color": "not-a-color",
            "subtitle_outline_size": 500.0,
            "subtitle_outline_color": "",
            "subtitle_background_color": "#GGGGGG",
            "subtitle_background_opacity": 250,
            "subtitle_position": 999,
            "subtitle_font": "Bad\nFont",
            "subtitle_ass_override": "bogus"
        }))
        .expect("settings");
        let commands = subtitle_style_commands(&settings);
        assert_eq!(commands[0], json!(["set_property", "sub-font", "BadFont"]));
        assert_eq!(commands[1], json!(["set_property", "sub-font-size", 120]));
        assert_eq!(commands[2], json!(["set_property", "sub-color", "#FFFFFFFF"]));
        assert_eq!(commands[3], json!(["set_property", "sub-border-size", 12.0]));
        assert_eq!(commands[4], json!(["set_property", "sub-border-color", "#FF000000"]));
        assert_eq!(commands[5], json!(["set_property", "sub-back-color", "#FF000000"]));
        assert_eq!(commands[6], json!(["set_property", "sub-border-style", "background-box"]));
        assert_eq!(commands[7], json!(["set_property", "sub-pos", 100]));
        assert_eq!(commands[10], json!(["set_property", "sub-ass-override", "force"]));
    }

    #[test]
    fn font_list_is_sorted_and_deduplicated() {
        let fonts = normalize_font_list(vec![
            "Segoe UI".into(),
            "arial".into(),
            "Arial".into(),
            "  Cairo  ".into(),
            "".into(),
        ]);
        assert_eq!(fonts, vec!["arial", "Cairo", "Segoe UI"]);
    }

    #[cfg(windows)]
    #[test]
    fn directwrite_lists_installed_fonts() {
        let fonts = list_system_fonts().expect("font list");
        assert!(!fonts.is_empty(), "Windows should have at least one font");
        // Sorted case-insensitively, no duplicates.
        let mut lowered: Vec<String> = fonts.iter().map(|f| f.to_lowercase()).collect();
        lowered.sort();
        let before = lowered.len();
        lowered.dedup();
        assert_eq!(lowered.len(), before);
    }

    #[test]
    fn crashed_snapshot_reports_an_error_and_clears_the_file_state() {
        let snapshot = PlayerSnapshot {
            loaded: true,
            paused: false,
            position_ms: 5_000.0,
            duration_ms: Some(6_000.0),
            buffering: true,
            cache_time_ms: Some(1_000.0),
            eof_reached: true,
            path: Some("C:\\videos\\movie.mkv".to_string()),
            title: Some("Movie".to_string()),
            playback: Some(crate::models::PlaybackMeta {
                media_item_id: Some(7),
                season: Some(0),
                episode: Some(0),
                ..Default::default()
            }),
            ..Default::default()
        };
        let crashed = crashed_snapshot(snapshot);
        assert!(!crashed.loaded);
        assert!(crashed.paused);
        assert!(!crashed.buffering);
        assert!(!crashed.eof_reached);
        assert_eq!(crashed.cache_time_ms, None);
        assert_eq!(crashed.path, None);
        assert_eq!(crashed.error.as_deref(), Some(CRASH_ERROR));
        // Context kept for the error panel's fallback actions and header.
        assert_eq!(crashed.title.as_deref(), Some("Movie"));
        assert_eq!(
            crashed.playback.as_ref().and_then(|p| p.media_item_id),
            Some(7)
        );
        assert_eq!(crashed.position_ms, 5_000.0);
        assert_eq!(crashed.duration_ms, Some(6_000.0));
    }

    // ----- E1: gesture state machine & wheel accumulator ----------------------

    fn ms(base: Instant, millis: u64) -> Instant {
        base + Duration::from_millis(millis)
    }

    fn down(button: PointerButton, pos: (i32, i32), at: Instant, over_host: bool) -> PointerEvent {
        PointerEvent::Down {
            button,
            pos,
            at,
            over_host,
        }
    }

    fn up(button: PointerButton, pos: (i32, i32), at: Instant, over_host: bool) -> PointerEvent {
        PointerEvent::Up {
            button,
            pos,
            at,
            over_host,
        }
    }

    #[test]
    fn single_left_click_fires_immediately_on_release() {
        let base = Instant::now();
        let mut machine = GestureMachine::new(Duration::from_millis(500), DRAG_THRESHOLD_PX);
        assert!(machine
            .on_event(down(PointerButton::Left, (10, 10), ms(base, 0), true))
            .is_empty());
        // Released without moving: emitted right away, no double-click delay.
        assert_eq!(
            machine.on_event(up(PointerButton::Left, (11, 12), ms(base, 50), true)),
            vec![GestureEffect::Emit("left")]
        );
    }

    #[test]
    fn double_click_emits_double_on_the_second_release() {
        let base = Instant::now();
        let mut machine = GestureMachine::new(Duration::from_millis(500), DRAG_THRESHOLD_PX);
        machine.on_event(down(PointerButton::Left, (10, 10), ms(base, 0), true));
        // The first click is emitted immediately.
        assert_eq!(
            machine.on_event(up(PointerButton::Left, (10, 10), ms(base, 40), true)),
            vec![GestureEffect::Emit("left")]
        );
        // Second press inside the double-click window, near the first click.
        let effects = machine.on_event(down(PointerButton::Left, (12, 11), ms(base, 180), true));
        assert!(effects.is_empty());
        assert_eq!(
            machine.on_event(up(PointerButton::Left, (12, 11), ms(base, 220), true)),
            vec![GestureEffect::Emit("double")]
        );
        // The double-click consumed the anchor: a third quick click is a single.
        machine.on_event(down(PointerButton::Left, (12, 11), ms(base, 300), true));
        assert_eq!(
            machine.on_event(up(PointerButton::Left, (12, 11), ms(base, 320), true)),
            vec![GestureEffect::Emit("left")]
        );
    }

    #[test]
    fn two_slow_clicks_emit_single_left_each() {
        let base = Instant::now();
        let mut machine = GestureMachine::new(Duration::from_millis(500), DRAG_THRESHOLD_PX);
        machine.on_event(down(PointerButton::Left, (10, 10), ms(base, 0), true));
        assert_eq!(
            machine.on_event(up(PointerButton::Left, (10, 10), ms(base, 40), true)),
            vec![GestureEffect::Emit("left")]
        );
        // Second press after the double-click window: another single left.
        assert!(machine
            .on_event(down(PointerButton::Left, (10, 10), ms(base, 800), true))
            .is_empty());
        assert_eq!(
            machine.on_event(up(PointerButton::Left, (10, 10), ms(base, 840), true)),
            vec![GestureEffect::Emit("left")]
        );
    }

    #[test]
    fn double_click_requires_pressing_and_releasing_near_the_first_click() {
        let base = Instant::now();
        let mut machine = GestureMachine::new(Duration::from_millis(500), DRAG_THRESHOLD_PX);
        machine.on_event(down(PointerButton::Left, (10, 10), ms(base, 0), true));
        machine.on_event(up(PointerButton::Left, (10, 10), ms(base, 40), true));
        // Press far away within the double-click time: a separate click.
        machine.on_event(down(PointerButton::Left, (200, 200), ms(base, 200), true));
        assert_eq!(
            machine.on_event(up(PointerButton::Left, (200, 200), ms(base, 220), true)),
            vec![GestureEffect::Emit("left")]
        );
        // Press near but released outside the slop: a separate click too.
        machine.on_event(down(PointerButton::Left, (200, 200), ms(base, 260), true));
        assert_eq!(
            machine.on_event(up(PointerButton::Left, (210, 200), ms(base, 280), true)),
            vec![GestureEffect::Emit("left")]
        );
    }

    #[test]
    fn left_drag_past_threshold_starts_window_drag_and_no_click() {
        let base = Instant::now();
        let mut machine = GestureMachine::new(Duration::from_millis(500), DRAG_THRESHOLD_PX);
        machine.on_event(down(PointerButton::Left, (100, 100), ms(base, 0), true));
        // Small jitter stays a click candidate.
        assert!(machine
            .on_event(PointerEvent::Move { pos: (103, 102) })
            .is_empty());
        assert_eq!(
            machine.on_event(PointerEvent::Move { pos: (106, 100) }),
            vec![GestureEffect::StartDrag]
        );
        // Releasing after the drag does not produce a click (nor a single).
        assert!(machine
            .on_event(up(PointerButton::Left, (140, 100), ms(base, 900), true))
            .is_empty());
    }

    #[test]
    fn left_press_outside_the_host_is_ignored() {
        let base = Instant::now();
        let mut machine = GestureMachine::new(Duration::from_millis(500), DRAG_THRESHOLD_PX);
        machine.on_event(down(PointerButton::Left, (10, 10), ms(base, 0), false));
        // Moving and releasing over the host later does not start a click/drag.
        assert!(machine
            .on_event(PointerEvent::Move { pos: (50, 50) })
            .is_empty());
        assert!(machine
            .on_event(up(PointerButton::Left, (10, 10), ms(base, 40), true))
            .is_empty());
    }

    #[test]
    fn other_buttons_fire_on_release_without_drag() {
        let base = Instant::now();
        let mut machine = GestureMachine::new(Duration::from_millis(500), DRAG_THRESHOLD_PX);
        // Right click fires on release.
        assert!(machine
            .on_event(down(PointerButton::Right, (10, 10), ms(base, 0), true))
            .is_empty());
        assert_eq!(
            machine.on_event(up(PointerButton::Right, (40, 10), ms(base, 30), true)),
            vec![GestureEffect::Emit("right")]
        );
        // Middle / Back / Forward use their gesture ids.
        machine.on_event(down(PointerButton::Middle, (10, 10), ms(base, 100), true));
        assert_eq!(
            machine.on_event(up(PointerButton::Middle, (10, 10), ms(base, 120), true)),
            vec![GestureEffect::Emit("middle")]
        );
        machine.on_event(down(PointerButton::Back, (10, 10), ms(base, 200), true));
        assert_eq!(
            machine.on_event(up(PointerButton::Back, (10, 10), ms(base, 220), true)),
            vec![GestureEffect::Emit("back")]
        );
        machine.on_event(down(PointerButton::Forward, (10, 10), ms(base, 300), true));
        assert_eq!(
            machine.on_event(up(PointerButton::Forward, (10, 10), ms(base, 320), true)),
            vec![GestureEffect::Emit("forward")]
        );
        // Press started outside the host: no gesture on release.
        machine.on_event(down(PointerButton::Right, (10, 10), ms(base, 400), false));
        assert!(machine
            .on_event(up(PointerButton::Right, (10, 10), ms(base, 420), true))
            .is_empty());
        // Release outside the host: no gesture either.
        machine.on_event(down(PointerButton::Right, (10, 10), ms(base, 500), true));
        assert!(machine
            .on_event(up(PointerButton::Right, (900, 900), ms(base, 520), false))
            .is_empty());
    }

    #[test]
    fn wheel_accumulates_notches_in_both_directions() {
        let mut wheel = WheelAccumulator::default();
        // Partial deltas carry over until a full 120-unit notch is reached.
        assert!(wheel.push(60).is_empty());
        assert_eq!(wheel.push(60), vec!["wheel-up"]);
        assert!(wheel.push(30).is_empty());
        assert_eq!(wheel.push(90), vec!["wheel-up"]);
        // A large delta can complete several notches at once.
        assert_eq!(wheel.push(250), vec!["wheel-up", "wheel-up"]);
        // Negative deltas are wheel-down; reversing drops the partial other way.
        assert!(wheel.push(100).is_empty());
        assert!(wheel.push(-60).is_empty());
        assert_eq!(wheel.push(-60), vec!["wheel-down"]);
        assert!(wheel.push(-119).is_empty());
        // Reset forgets a partial count (used when the wheel is outside the video).
        wheel.reset();
        assert!(wheel.push(-119).is_empty());
        // Reversing direction also drops the partial -119 and starts over.
        assert_eq!(wheel.push(120), vec!["wheel-up"]);
    }

