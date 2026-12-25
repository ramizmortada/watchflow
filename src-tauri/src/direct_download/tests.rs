use std::path::PathBuf;
use std::sync::atomic::Ordering;
use std::sync::Arc;
use std::time::Instant;

use tokio::sync::watch;

use super::entry::HlsPlan;
use super::hls::{
    error_has_rejected_status, parse_media_playlist, parse_master_playlist, reconcile_hls_plan,
    MediaPlaylist,
};
use super::http::{is_rejected_status, parse_content_range, resume_mismatch};
use super::rate_limit::RateLimiter;
use super::stream::StreamShared;
use super::util::{canonical_url, original_file_name, plan_chunks, split_file_name};
use super::*;

    #[test]
    fn plans_parallel_chunks_for_large_files() {
        let total = 700 * 1024 * 1024u64;
        let (cs, layout) = plan_chunks(total, true, 8);
        assert!(cs >= MIN_CHUNK && cs <= MAX_CHUNK);
        assert!(layout.len() >= 8);
        assert_eq!(layout.first().unwrap().0, 0);
        assert_eq!(layout.iter().map(|(_, l)| l).sum::<u64>(), total);
        let mut expected = 0;
        for (start, len) in &layout {
            assert_eq!(*start, expected);
            expected += len;
        }
    }

    #[test]
    fn small_or_non_ranged_files_use_single_chunk() {
        assert_eq!(plan_chunks(1024, true, 8), (0, vec![(0, 1024)]));
        assert_eq!(plan_chunks(50 * 1024 * 1024, false, 8), (0, vec![(0, 50 * 1024 * 1024)]));
    }

    #[test]
    fn parses_content_range() {
        assert_eq!(
            parse_content_range(Some("bytes 0-1048575/734003200")),
            Some((0, 1048575, 734003200))
        );
        assert_eq!(parse_content_range(Some("bytes */100")), None);
        assert_eq!(parse_content_range(None), None);
    }

    #[test]
    fn canonical_url_strips_fragments_tracking_and_sorts_query() {
        let a = canonical_url("HTTPS://CDN.Example.com:443/file.mp4?b=2&a=1&utm_source=x#frag");
        assert_eq!(a, "https://cdn.example.com/file.mp4?a=1&b=2");
        let b = canonical_url("https://cdn.example.com/file.mp4?a=1&b=2&fbclid=zzz");
        assert_eq!(a, b);
    }

    #[test]
    fn availability_tracks_chunk_progress() {
        let shared = StreamShared::new(PathBuf::from("a.part"), PathBuf::from("a.mp4"));
        shared.set_total_size(10_000);
        shared.set_layout(&[(0, 4_000), (4_000, 4_000), (8_000, 2_000)], &[false, false, false]);
        assert_eq!(shared.available_end(0), 0);
        shared.add_written(0, 1500);
        assert_eq!(shared.available_end(0), 1500);
        assert_eq!(shared.available_end(1500), 1500);
        // A finished later chunk is readable on its own even while chunk 0 is short.
        shared.add_written(2, 500);
        assert_eq!(shared.available_end(8_100), 8_500);
        // Partial progress survives a layout restore (pause/resume): resume
        // continues mid-chunk instead of losing what was already written.
        let snap = shared.written_snapshot();
        assert_eq!(snap, vec![1_500, 0, 500]);
        let restored = StreamShared::new(PathBuf::from("b.part"), PathBuf::from("b.mp4"));
        restored.set_total_size(10_000);
        restored.set_layout_with_written(
            &[(0, 4_000), (4_000, 4_000), (8_000, 2_000)],
            &[false, false, false],
            &snap,
        );
        assert_eq!(restored.written_of(0), 1_500);
        assert_eq!(restored.available_end(0), 1_500);
        assert_eq!(restored.downloaded_bytes(), 2_000);
        // Out-of-range written counts are clamped; completed chunks are full.
        restored.set_layout_with_written(
            &[(0, 4_000), (4_000, 2_000)],
            &[true, false],
            &[0, 99_999],
        );
        assert_eq!(restored.written_of(0), 4_000);
        assert_eq!(restored.written_of(1), 2_000);
        shared.mark_chunk_done(0, 4_000);
        assert_eq!(shared.available_end(3_999), 4_000);
        assert_eq!(shared.available_end(4_000), 4_000);
        // Availability extends across completed chunks into the next partial one.
        shared.add_written(1, 700);
        assert_eq!(shared.available_end(0), 4_700);
        assert_eq!(shared.available_end(4_100), 4_700);
        shared.mark_chunk_done(1, 4_000);
        assert_eq!(shared.available_end(0), 8_500);
    }

    #[test]
    fn stream_head_is_lowest_incomplete_chunks() {
        let shared = Arc::new(StreamShared::new(
            PathBuf::from("c.part"),
            PathBuf::from("c.mp4"),
        ));
        shared.set_total_size(6_000);
        shared.set_layout(
            &[(0, 1_000), (1_000, 1_000), (2_000, 1_000), (3_000, 1_000), (4_000, 1_000), (5_000, 1_000)],
            &[true, false, false, false, false, false],
        );
        // Chunk 0 is done, so the head window is chunks 1..=3 (k = 3).
        assert!(!shared.is_stream_head(0, 3));
        assert!(shared.is_stream_head(1, 3));
        assert!(shared.is_stream_head(3, 3));
        assert!(!shared.is_stream_head(4, 3));
        // No demand => no streaming priority.
        assert!(!shared.streaming_now());
        shared.note_stream_demand();
        assert!(shared.streaming_now());
        // Client guard ends demand on drop (after the short grace window).
        let guard = shared.client_guard();
        assert_eq!(shared.stream_clients.load(Ordering::Acquire), 1);
        drop(guard);
        assert_eq!(shared.stream_clients.load(Ordering::Acquire), 0);
    }

    #[test]
    fn parses_hls_master_variant_and_media_playlist() {
        let master = "#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=800000\nlow.m3u8\n#EXT-X-STREAM-INF:BANDWIDTH=2400000,RESOLUTION=1280x720\nhigh/index.m3u8\n";
        let (bw, uri) = parse_master_playlist(master).expect("variant");
        assert_eq!(bw, 2_400_000);
        assert_eq!(uri, "high/index.m3u8");

        let media = "#EXTM3U\n#EXT-X-MAP:URI=\"init.mp4\"\n#EXTINF:6.0,\nseg-1.m4s\n#EXTINF:6.0,\nhttps://cdn.example.com/seg-2.m4s\n#EXT-X-ENDLIST\n";
        let pl = parse_media_playlist(media, "https://cdn.example.com/path/index.m3u8");
        assert!(!pl.encrypted);
        assert_eq!(pl.ext, "mp4");
        assert_eq!(pl.init_url.as_deref(), Some("https://cdn.example.com/path/init.mp4"));
        assert_eq!(pl.segments.len(), 2);
        assert_eq!(pl.segments[0], "https://cdn.example.com/path/seg-1.m4s");
        assert_eq!(pl.segments[1], "https://cdn.example.com/seg-2.m4s");

        let enc = "#EXTM3U\n#EXT-X-KEY:METHOD=AES-128,URI=\"k\"\n#EXTINF:6,\na.ts\n";
        assert!(parse_media_playlist(enc, "https://x/y.m3u8").encrypted);
    }

    #[tokio::test]
    async fn rate_limiter_terminates_for_chunks_larger_than_budget() {
        // Regression: the old fixed-size token bucket (cap = 0.5 * limit) could
        // never satisfy a chunk larger than its cap and spun forever, stalling
        // downloads at 0 KB/s and hanging pause.
        let lim = RateLimiter::new();
        lim.set_kbps(2048); // 2 MB/s
        let (_tx, rx) = watch::channel(false);
        let t = Instant::now();
        // 2x the per-second budget: must still terminate.
        let ok = tokio::time::timeout(Duration::from_secs(10), lim.consume(4 * 1024 * 1024, &rx))
            .await
            .expect("limiter must terminate for oversized chunks");
        assert!(ok);
        assert!(
            t.elapsed() >= Duration::from_millis(900),
            "oversized chunk should be paced, took {:?}",
            t.elapsed()
        );
    }

    #[tokio::test]
    async fn rate_limiter_wait_is_cancellable() {
        let lim = Arc::new(RateLimiter::new());
        lim.set_kbps(8); // 8 KB/s → 1 MB would take ~128s
        let (tx, rx) = watch::channel(false);
        let t = Instant::now();
        tokio::spawn(async move {
            tokio::time::sleep(Duration::from_millis(50)).await;
            let _ = tx.send(true);
        });
        let ok = tokio::time::timeout(
            Duration::from_secs(2),
            lim.consume(1024 * 1024, &rx),
        )
        .await
        .expect("cancel must interrupt the limiter wait");
        assert!(!ok);
        assert!(t.elapsed() < Duration::from_secs(2));
    }

    #[tokio::test]
    async fn rate_limiter_disabled_never_blocks() {
        // No limit configured: consume must return immediately with any input.
        let lim = RateLimiter::new();
        let (_tx, rx) = watch::channel(false);
        let ok = tokio::time::timeout(Duration::from_millis(500), lim.consume(8 * 1024 * 1024, &rx))
            .await
            .expect("unlimited consume must not wait");
        assert!(ok);
    }

    #[test]
    fn resume_mismatch_detects_remote_changes() {
        // Same file → resume is safe.
        assert!(!resume_mismatch(
            1000,
            true,
            Some("\"abc\""),
            Some("Mon, 01 Jan 2026 00:00:00 GMT"),
            1000,
            true,
            Some("\"abc\""),
            Some("Mon, 01 Jan 2026 00:00:00 GMT"),
        ));
        // Total size changed → restart.
        assert!(resume_mismatch(
            1000,
            true,
            Some("\"abc\""),
            None,
            2000,
            true,
            Some("\"abc\""),
            None,
        ));
        // ETag changed (same size) → restart.
        assert!(resume_mismatch(
            1000,
            true,
            Some("\"abc\""),
            None,
            1000,
            true,
            Some("\"def\""),
            None,
        ));
        // Only Last-Modified available and it changed → restart.
        assert!(resume_mismatch(
            1000,
            true,
            None,
            Some("Mon, 01 Jan 2026 00:00:00 GMT"),
            1000,
            true,
            None,
            Some("Tue, 02 Jan 2026 00:00:00 GMT"),
        ));
        // Server stopped honoring ranges → the chunked layout is unusable.
        assert!(resume_mismatch(1000, true, None, None, 1000, false, None, None));
        // No validators on either side and same size → keep saved progress.
        assert!(!resume_mismatch(1000, true, None, None, 1000, true, None, None));
        // Missing remote info (0 / None) must not trigger a false restart.
        assert!(!resume_mismatch(
            1000,
            true,
            Some("\"abc\""),
            None,
            0,
            true,
            None,
            None,
        ));
    }

    fn hls_playlist(segments: &[&str], init_url: Option<&str>) -> MediaPlaylist {
        MediaPlaylist {
            segments: segments.iter().map(|s| s.to_string()).collect(),
            durations: vec![4.0; segments.len()],
            target_duration: 4.0,
            init_url: init_url.map(|s| s.to_string()),
            ext: if init_url.is_some() { "mp4" } else { "ts" }.to_string(),
            encrypted: false,
        }
    }

    #[test]
    fn reconcile_hls_plan_keeps_completed_when_layout_matches() {
        let old = HlsPlan {
            segments: vec![
                "https://c.dl365s.com/hls/1/tok1/seg-0.ts".to_string(),
                "https://c.dl365s.com/hls/1/tok1/seg-1.ts".to_string(),
                "https://c.dl365s.com/hls/1/tok1/seg-2.ts".to_string(),
            ],
            durations: vec![4.0, 4.0, 4.0],
            target_duration: 4.0,
            init_url: None,
            ext: "ts".to_string(),
            completed: vec![true, false, true],
            bytes: 4096,
        };
        // Same layout, only the token in the path changed → keep progress.
        let fresh = hls_playlist(
            &[
                "https://c.dl365s.com/hls/2/tok2/seg-0.ts",
                "https://c.dl365s.com/hls/2/tok2/seg-1.ts",
                "https://c.dl365s.com/hls/2/tok2/seg-2.ts",
            ],
            None,
        );
        let (merged, reset) = reconcile_hls_plan(&old, &fresh);
        assert!(!reset);
        assert_eq!(merged.completed, vec![true, false, true]);
        assert_eq!(merged.bytes, 4096);
        assert_eq!(merged.segments, fresh.segments);

        // Token moved to the query string → still the same layout.
        let query = hls_playlist(
            &[
                "https://c.dl365s.com/hls/seg-0.ts?t=2",
                "https://c.dl365s.com/hls/seg-1.ts?t=2",
                "https://c.dl365s.com/hls/seg-2.ts?t=2",
            ],
            None,
        );
        assert!(!reconcile_hls_plan(&old, &query).1);

        // Different segment count → restart from 0.
        let fewer = hls_playlist(
            &[
                "https://c.dl365s.com/hls/2/tok2/seg-0.ts",
                "https://c.dl365s.com/hls/2/tok2/seg-1.ts",
            ],
            None,
        );
        let (merged, reset) = reconcile_hls_plan(&old, &fewer);
        assert!(reset);
        assert_eq!(merged.completed, vec![false, false]);
        assert_eq!(merged.bytes, 0);

        // Same count but different files → do not mix old and new content.
        let other = hls_playlist(
            &[
                "https://c.dl365s.com/hls/2/tok2/part-a.ts",
                "https://c.dl365s.com/hls/2/tok2/part-b.ts",
                "https://c.dl365s.com/hls/2/tok2/part-c.ts",
            ],
            None,
        );
        let (merged, reset) = reconcile_hls_plan(&old, &other);
        assert!(reset);
        assert_eq!(merged.completed, vec![false, false, false]);
    }

    #[test]
    fn reconcile_hls_plan_fills_missing_durations() {
        let old = HlsPlan {
            segments: vec![
                "https://c.dl365s.com/hls/seg-0.ts".to_string(),
                "https://c.dl365s.com/hls/seg-1.ts".to_string(),
            ],
            durations: Vec::new(),
            target_duration: 0.0,
            init_url: None,
            ext: "ts".to_string(),
            completed: vec![true, false],
            bytes: 2048,
        };
        let mut fresh = hls_playlist(
            &[
                "https://c.dl365s.com/hls/seg-0.ts?t=9",
                "https://c.dl365s.com/hls/seg-1.ts?t=9",
            ],
            None,
        );
        fresh.durations = vec![9.5, 4.25];
        fresh.target_duration = 10.0;
        let (merged, reset) = reconcile_hls_plan(&old, &fresh);
        assert!(!reset);
        assert_eq!(merged.completed, vec![true, false]);
        assert_eq!(merged.durations, vec![9.5, 4.25]);
        assert_eq!(merged.target_duration, 10.0);
    }

    #[test]
    fn detects_hls_urls_including_percent_encoded() {
        assert!(looks_like_hls_url("https://cdn.example.com/a/b.m3u8?token=x"));
        assert!(looks_like_hls_url("https://cdn.example.com/stream.M3U8"));
        assert!(looks_like_hls_url(
            "http://proxy.local/bound?d=https%3A%2F%2Ftv.example%2Fhls%2F81599083%2Em3u8%3Fin%3Dx"
        ));
        assert!(!looks_like_hls_url(
            "http://proxy.local/bound?d=https%3A%2F%2Ftv.example%2Fvideo.mp4"
        ));
    }

    #[test]
    fn reconcile_hls_plan_detects_rejected_errors() {
        assert!(error_has_rejected_status("HTTP 403 Forbidden"));
        assert!(error_has_rejected_status("HTTP 410 Gone"));
        assert!(error_has_rejected_status(
            "Failed to download HLS init segment: HTTP 403 Forbidden"
        ));
        assert!(is_rejected_status("HTTP 403 Forbidden for playlist"));
        assert!(!error_has_rejected_status("HTTP 429 Too Many Requests"));
        assert!(!error_has_rejected_status("HTTP 503 Service Unavailable"));
        assert!(!error_has_rejected_status("Network error: timed out"));
    }

    #[test]
    fn original_file_name_keeps_source_name() {
        // Akwam's real link shape: `/download/<ts>/<token>/<release>.mp4`.
        assert_eq!(
            original_file_name(
                "https://s303d1.dl365s.com/download/1798074857/6b2b206944815/The.Last.of.the.Mohicans.DC.1992.720p.WEB-DL.AKWAM.mp4"
            )
            .as_deref(),
            Some("The.Last.of.the.Mohicans.DC.1992.720p.WEB-DL.AKWAM.mp4")
        );
        // Percent-encoded names (spaces, Arabic) are decoded.
        assert_eq!(
            original_file_name("https://cdn.example/a/%D9%81%D9%8A%D9%84%D9%85%20(2005).mp4")
                .as_deref(),
            Some("فيلم (2005).mp4")
        );
        // HLS playlists become `.mp4` output names.
        assert_eq!(
            original_file_name("https://cdn.example/hls/720p/master.m3u8").as_deref(),
            Some("master.mp4")
        );
        // Extension-less names get `.mp4`; trailing slash / empty path → None.
        assert_eq!(
            original_file_name("https://cdn.example/files/movie_720p").as_deref(),
            Some("movie_720p.mp4")
        );
        assert_eq!(original_file_name("https://cdn.example/download/"), None);
        assert_eq!(original_file_name("not a url"), None);
        // Illegal path characters are sanitized.
        assert_eq!(
            original_file_name("https://cdn.example/a/Film%3A%20Part%201.mp4").as_deref(),
            Some("Film_ Part 1.mp4")
        );
    }

    #[test]
    fn split_file_name_handles_missing_extensions() {
        assert_eq!(split_file_name("a.b.mp4"), ("a.b", "mp4"));
        assert_eq!(split_file_name("movie"), ("movie", ""));
        assert_eq!(split_file_name(".hidden"), (".hidden", ""));
        assert_eq!(split_file_name("trailing."), ("trailing.", ""));
    }
