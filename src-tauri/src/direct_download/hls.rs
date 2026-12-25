use std::collections::HashMap;
use std::path::Path;
use std::sync::Arc;
use std::time::Duration;

use tokio::io::AsyncWriteExt;
use tokio::sync::watch;

use super::entry::{DirectEntry, HlsPlan};
use super::http::{is_rejected_status, refresh_expired_url, send_request};
use super::manager::DirectDownloadManager;
use super::rate_limit::RateLimiter;
use super::util::{canonical_url, init_seg_path, seg_path, segments_dir_for};
use super::worker::is_cancelled;
use super::{CANCELLED_ERR, HEADER_TIMEOUT, MAX_RETRIES, STALL_TIMEOUT};

fn resolve_url(base: &str, raw: &str) -> Option<String> {
    let raw = raw.trim();
    if raw.is_empty() {
        return None;
    }
    match reqwest::Url::parse(raw) {
        Ok(u) => Some(u.to_string()),
        Err(_) => reqwest::Url::parse(base)
            .ok()
            .and_then(|b| b.join(raw).ok())
            .map(|u| u.to_string()),
    }
}

fn attr_value(line: &str, key: &str) -> Option<String> {
    let needle = format!("{}=", key);
    let mut search_from = 0usize;
    while let Some(rel) = line[search_from..].find(&needle) {
        let idx = search_from + rel;
        let boundary_ok = idx == 0
            || matches!(line.as_bytes()[idx - 1], b',' | b':' | b' ');
        if boundary_ok {
            let rest = &line[idx + needle.len()..];
            if let Some(stripped) = rest.strip_prefix('"') {
                let end = stripped.find('"')?;
                return Some(stripped[..end].to_string());
            }
            let end = rest.find(',').unwrap_or(rest.len());
            return Some(rest[..end].trim().to_string());
        }
        search_from = idx + needle.len();
    }
    None
}

pub(super) fn parse_master_playlist(text: &str) -> Option<(u64, String)> {
    let mut best: Option<(u64, String)> = None;
    let mut pending_bw: Option<u64> = None;
    for line in text.lines() {
        let t = line.trim();
        if t.is_empty() {
            continue;
        }
        if let Some(rest) = t.strip_prefix("#EXT-X-STREAM-INF:") {
            pending_bw = attr_value(rest, "BANDWIDTH")
                .and_then(|v| v.parse::<u64>().ok())
                .or_else(|| attr_value(rest, "AVERAGE-BANDWIDTH").and_then(|v| v.parse::<u64>().ok()));
            continue;
        }
        if t.starts_with('#') {
            continue;
        }
        if let Some(bw) = pending_bw.take() {
            let better = match &best {
                Some((b, _)) => bw > *b,
                None => true,
            };
            if better {
                best = Some((bw, t.to_string()));
            }
        }
    }
    best
}

pub(super) struct MediaPlaylist {
    pub(super) segments: Vec<String>,
    pub(super) durations: Vec<f64>,
    pub(super) target_duration: f64,
    pub(super) init_url: Option<String>,
    pub(super) ext: String,
    pub(super) encrypted: bool,
}

pub(super) fn parse_media_playlist(text: &str, base_url: &str) -> MediaPlaylist {
    let mut segments = Vec::new();
    let mut durations = Vec::new();
    let mut target_duration = 0.0f64;
    let mut pending_duration: Option<f64> = None;
    let mut init_url = None;
    let mut encrypted = false;
    let mut seg_ext_hint = String::new();
    for line in text.lines() {
        let t = line.trim();
        if t.is_empty() {
            continue;
        }
        if let Some(rest) = t.strip_prefix("#EXT-X-TARGETDURATION:") {
            if let Ok(v) = rest.trim().parse::<f64>() {
                if v > 0.0 {
                    target_duration = v;
                }
            }
            continue;
        }
        if let Some(rest) = t.strip_prefix("#EXTINF:") {
            let num = rest.split(',').next().unwrap_or("").trim();
            pending_duration = num.parse::<f64>().ok().filter(|d| d.is_finite() && *d > 0.0);
            continue;
        }
        if t.starts_with("#EXT-X-KEY:") {
            if let Some(method) = attr_value(t, "METHOD") {
                if !method.eq_ignore_ascii_case("NONE") {
                    encrypted = true;
                }
            }
            continue;
        }
        if t.starts_with("#EXT-X-MAP:") {
            if let Some(uri) = attr_value(t, "URI") {
                init_url = resolve_url(base_url, &uri);
            }
            continue;
        }
        if t.starts_with('#') {
            continue;
        }
        if let Some(u) = resolve_url(base_url, t) {
            if seg_ext_hint.is_empty() {
                if let Some(path) = reqwest::Url::parse(&u).ok().map(|x| x.path().to_string()) {
                    let lower = path.to_ascii_lowercase();
                    if lower.ends_with(".m4s") || lower.ends_with(".mp4") {
                        seg_ext_hint = "mp4".to_string();
                    } else if lower.ends_with(".ts") {
                        seg_ext_hint = "ts".to_string();
                    }
                }
            }
            segments.push(u);
            durations.push(pending_duration.take().unwrap_or(0.0));
        }
    }
    let ext = if init_url.is_some() || seg_ext_hint == "mp4" {
        "mp4".to_string()
    } else {
        "ts".to_string()
    };
    MediaPlaylist {
        segments,
        durations,
        target_duration,
        init_url,
        ext,
        encrypted,
    }
}

async fn fetch_text(
    client: &reqwest::Client,
    url: &str,
    headers: &HashMap<String, String>,
    cancel: &watch::Receiver<bool>,
) -> Result<(String, String), String> {
    let mut last_err = String::from("Request failed");
    for attempt in 0..3u32 {
        if is_cancelled(cancel) {
            return Err(CANCELLED_ERR.to_string());
        }
        if attempt > 0 {
            let mut c = cancel.clone();
            tokio::select! {
                _ = c.changed() => return Err(CANCELLED_ERR.to_string()),
                _ = tokio::time::sleep(Duration::from_millis(500 * attempt as u64)) => {}
            }
        }
        match send_request(client, url, headers, None, Some(cancel)).await {
            Err(e) if e == CANCELLED_ERR => return Err(e),
            Ok(resp) => {
                let status = resp.status();
                if !status.is_success() {
                    last_err = format!("HTTP {} for playlist", status);
                    if status.is_client_error() {
                        break;
                    }
                    continue;
                }
                let final_url = resp.url().to_string();
                let mut c = cancel.clone();
                let body = tokio::select! {
                    _ = c.changed() => return Err(CANCELLED_ERR.to_string()),
                    r = tokio::time::timeout(HEADER_TIMEOUT, resp.text()) => match r {
                        Ok(Ok(text)) => Ok(text),
                        Ok(Err(e)) => Err(format!("Failed to read playlist: {}", e)),
                        Err(_) => Err("Timed out reading playlist".to_string()),
                    },
                };
                match body {
                    Ok(text) => return Ok((text, final_url)),
                    Err(e) => last_err = e,
                }
            }
            Err(e) => last_err = e,
        }
    }
    Err(last_err)
}

async fn resolve_playlist_text(
    client: &reqwest::Client,
    url: &str,
    headers: &HashMap<String, String>,
    cancel: &watch::Receiver<bool>,
) -> Result<MediaPlaylist, String> {
    let (mut text, mut base) = fetch_text(client, url, headers, cancel).await?;
    for _ in 0..3 {
        if is_cancelled(cancel) {
            return Err(CANCELLED_ERR.to_string());
        }
        if text.contains("#EXT-X-STREAM-INF") {
            let Some((_bw, variant)) = parse_master_playlist(&text) else {
                return Err("HLS master playlist has no playable variant".to_string());
            };
            let Some(variant_url) = resolve_url(&base, &variant) else {
                return Err("Could not resolve HLS variant URL".to_string());
            };
            let (next_text, next_base) = fetch_text(client, &variant_url, headers, cancel).await?;
            text = next_text;
            base = next_base;
        } else {
            break;
        }
    }
    let playlist = parse_media_playlist(&text, &base);
    if playlist.encrypted {
        return Err("This HLS stream is encrypted (AES-128) and cannot be downloaded natively.".to_string());
    }
    if playlist.segments.is_empty() {
        return Err("HLS playlist contains no segments".to_string());
    }
    Ok(playlist)
}

async fn resolve_media_playlist(
    client: &reqwest::Client,
    entry: &DirectEntry,
    cancel: &watch::Receiver<bool>,
) -> Result<MediaPlaylist, String> {
    let entry_url = entry.url();
    resolve_playlist_text(client, &entry_url, &entry.headers, cancel).await
}

/// Fetches and validates a source playlist without creating a download entry.
/// Used by Stream to decide whether the native downloader can save this HLS
/// stream (unencrypted, has segments) or whether it must fall back to remote
/// playback.
pub(super) async fn probe_hls_playlist(
    client: &reqwest::Client,
    url: &str,
    headers: &HashMap<String, String>,
) -> Result<(), String> {
    let (_tx, rx) = watch::channel(false);
    resolve_playlist_text(client, url, headers, &rx)
        .await
        .map(|_| ())
}

/// Builds a static VOD media playlist pointing at the local `/hls/<hash>/…`
/// endpoints. Durations and target duration are preserved so the player shows
/// the full timeline and can seek across already-downloaded segments.
pub(super) fn build_local_playlist(hash: &str, plan: &HlsPlan) -> String {
    let max_seg = plan.durations.iter().cloned().fold(0.0f64, f64::max);
    let target = plan
        .target_duration
        .max(max_seg)
        .ceil()
        .max(1.0) as u64;
    let has_init = plan.init_url.is_some();
    let mut out = String::new();
    out.push_str("#EXTM3U\n");
    out.push_str(&format!("#EXT-X-VERSION:{}\n", if has_init { 7 } else { 3 }));
    out.push_str("#EXT-X-PLAYLIST-TYPE:VOD\n");
    out.push_str(&format!("#EXT-X-TARGETDURATION:{}\n", target));
    out.push_str("#EXT-X-MEDIA-SEQUENCE:0\n");
    if has_init {
        out.push_str("#EXT-X-MAP:URI=\"init\"\n");
    }
    for i in 0..plan.segments.len() {
        let dur = plan
            .durations
            .get(i)
            .copied()
            .filter(|d| d.is_finite() && *d > 0.0)
            .unwrap_or(target as f64);
        out.push_str(&format!("#EXTINF:{:.3},\nseg-{}\n", dur, i));
    }
    out.push_str("#EXT-X-ENDLIST\n");
    let _ = hash;
    out
}

pub(super) async fn fetch_bytes_to_file(
    client: &reqwest::Client,
    url: &str,
    headers: &HashMap<String, String>,
    dest: &Path,
    limiter: &RateLimiter,
    cancel: &watch::Receiver<bool>,
) -> Result<u64, String> {
    let mut last_err = String::from("Segment download failed");
    for attempt in 0..=MAX_RETRIES {
        if is_cancelled(cancel) {
            return Err(CANCELLED_ERR.to_string());
        }
        if attempt > 0 {
            let mut c = cancel.clone();
            tokio::select! {
                _ = c.changed() => return Err(CANCELLED_ERR.to_string()),
                _ = tokio::time::sleep(Duration::from_millis(400 * (1u64 << (attempt - 1).min(4)) + 100)) => {}
            }
        }
        let mut resp = match send_request(client, url, headers, None, Some(cancel)).await {
            Ok(r) => r,
            Err(e) if e == CANCELLED_ERR => return Err(e),
            Err(e) => {
                last_err = e;
                continue;
            }
        };
        let status = resp.status();
        if status.as_u16() == 429 || status.as_u16() == 503 {
            last_err = format!("Server busy (HTTP {})", status.as_u16());
            continue;
        }
        if !status.is_success() {
            last_err = format!("HTTP {}", status);
            if status.is_client_error() {
                break;
            }
            continue;
        }
        let mut file = match tokio::fs::File::create(dest).await {
            Ok(f) => f,
            Err(e) => return Err(format!("Cannot create segment file: {}", e)),
        };
        let mut written = 0u64;
        let mut ok = false;
        loop {
            if is_cancelled(cancel) {
                let _ = tokio::fs::remove_file(dest).await;
                return Err(CANCELLED_ERR.to_string());
            }
            let mut c = cancel.clone();
            let next = tokio::select! {
                _ = c.changed() => {
                    let _ = tokio::fs::remove_file(dest).await;
                    return Err(CANCELLED_ERR.to_string());
                }
                r = tokio::time::timeout(STALL_TIMEOUT, resp.chunk()) => r,
            };
            match next {
                Err(_) => {
                    last_err = "Segment connection stalled".to_string();
                    break;
                }
                Ok(Err(e)) => {
                    last_err = format!("Network error: {}", e);
                    break;
                }
                Ok(Ok(None)) => {
                    ok = written > 0;
                    if !ok {
                        last_err = "Empty segment response".to_string();
                    }
                    break;
                }
                Ok(Ok(Some(bytes))) => {
                    if bytes.is_empty() {
                        continue;
                    }
                    if let Err(e) = file.write_all(&bytes).await {
                        return Err(format!("Write failed: {}", e));
                    }
                    if !limiter.consume(bytes.len() as u64, cancel).await {
                        let _ = tokio::fs::remove_file(dest).await;
                        return Err(CANCELLED_ERR.to_string());
                    }
                    written += bytes.len() as u64;
                }
            }
        }
        if ok {
            if let Err(e) = file.flush().await {
                return Err(format!("Flush failed: {}", e));
            }
            return Ok(written);
        }
        let _ = tokio::fs::remove_file(dest).await;
    }
    Err(last_err)
}

/// Resolves the media playlist; if the server rejects the URL (expired
/// token), refreshes the entry URL from the source page once and retries.
pub(super) async fn resolve_playlist_with_refresh(
    entry: &Arc<DirectEntry>,
    mgr: &Arc<DirectDownloadManager>,
    cancel: &watch::Receiver<bool>,
) -> Result<MediaPlaylist, String> {
    match resolve_media_playlist(&mgr.client, entry, cancel).await {
        Ok(p) => Ok(p),
        Err(e) if e == CANCELLED_ERR => Err(e),
        Err(e) if is_rejected_status(&e) && refresh_expired_url(&mgr.client, entry).await.is_some() => {
            eprintln!(
                "[direct-dl] {} playlist link rejected ({}); refreshed it from the source page",
                entry.hash, e
            );
            entry.save_part_state(&mgr.db);
            entry.persist(&mgr.db);
            resolve_media_playlist(&mgr.client, entry, cancel).await
        }
        Err(e) => Err(e),
    }
}

/// Merges a freshly resolved playlist into a saved HLS plan. Same segment
/// count keeps the completed flags (only the URLs changed); a different
/// count means the playlist itself changed, so the plan restarts (second
/// return value `true` — caller deletes the stale segment files).
pub(super) fn hls_media_name(raw: &str) -> String {
    if let Ok(u) = reqwest::Url::parse(raw) {
        if let Some(seg) = u.path_segments().and_then(|mut s| s.next_back()) {
            return seg.to_ascii_lowercase();
        }
    }
    raw.split(['?', '#'])
        .next()
        .unwrap_or("")
        .rsplit('/')
        .next()
        .unwrap_or("")
        .to_ascii_lowercase()
}

pub(super) fn reconcile_hls_plan(old: &HlsPlan, fresh: &MediaPlaylist) -> (HlsPlan, bool) {
    let same_count = old.segments.len() == fresh.segments.len();
    // A rotated token (path prefix or query) keeps the segment file names;
    // a regenerated playlist usually renames them, so treat that as a
    // different layout rather than mixing old and new media.
    let same_layout = same_count
        && fresh.segments.first().is_some_and(|first| {
            hls_media_name(&old.segments[0]) == hls_media_name(first)
                && old
                    .segments
                    .last()
                    .zip(fresh.segments.last())
                    .map(|(a, b)| hls_media_name(a) == hls_media_name(b))
                    .unwrap_or(true)
        });
    let reset = !same_layout;
    let mut completed = if reset {
        Vec::new()
    } else {
        old.completed.clone()
    };
    completed.resize(fresh.segments.len(), false);
    (
        HlsPlan {
            segments: fresh.segments.clone(),
            durations: fresh.durations.clone(),
            target_duration: fresh.target_duration,
            init_url: fresh.init_url.clone(),
            ext: fresh.ext.clone(),
            completed,
            bytes: if reset { 0 } else { old.bytes },
        },
        reset,
    )
}

/// Fills in missing segment durations / target duration on a saved plan from
/// the source playlist. Used on resume when the saved `.part.json` predates
/// duration tracking (or was written without them) so the local playlist
/// keeps the real timeline. Only applied when the segment layout matches; it
/// never resets completed flags or deletes segment files.
pub(super) async fn refresh_hls_durations(
    entry: &Arc<DirectEntry>,
    mgr: &Arc<DirectDownloadManager>,
    cancel: &watch::Receiver<bool>,
) -> bool {
    let Some(old) = entry.hls_plan_snapshot() else {
        return false;
    };
    if old.segments.is_empty() {
        return false;
    }
    let needs = old.durations.len() != old.segments.len()
        || old.target_duration <= 0.0
        || old.durations.iter().any(|d| !d.is_finite() || *d <= 0.0);
    if !needs {
        return false;
    }
    let playlist = match resolve_playlist_with_refresh(entry, mgr, cancel).await {
        Ok(p) => p,
        Err(_) => return false,
    };
    if playlist.target_duration <= 0.0
        || playlist.durations.len() != playlist.segments.len()
        || playlist.durations.iter().any(|d| !d.is_finite() || *d <= 0.0)
    {
        return false;
    }
    let (new_plan, reset) = reconcile_hls_plan(&old, &playlist);
    if reset {
        return false;
    }
    let changed =
        new_plan.durations != old.durations || new_plan.target_duration != old.target_duration;
    if !changed {
        return false;
    }
    if let Ok(mut g) = entry.hls.lock() {
        if let Some(p) = g.as_mut() {
            p.durations = new_plan.durations;
            p.target_duration = new_plan.target_duration;
        }
    }
    entry.save_part_state(&mgr.db);
    entry.hls_wake.notify_waiters();
    true
}

/// Re-fetches the playlist (refreshing the entry URL first if it was
/// rejected) and reconciles it with the saved plan. Returns `true` when the
/// plan actually changed and the missing segments should be retried.
pub(super) async fn refresh_hls_plan(
    entry: &Arc<DirectEntry>,
    mgr: &Arc<DirectDownloadManager>,
    cancel: &watch::Receiver<bool>,
) -> bool {
    let playlist = match resolve_playlist_with_refresh(entry, mgr, cancel).await {
        Ok(p) => p,
        Err(_) => return false,
    };
    let old = match entry.hls_plan_snapshot() {
        Some(p) => p,
        None => return false,
    };
    let (new_plan, reset) = reconcile_hls_plan(&old, &playlist);
    let init_changed = match (&old.init_url, &new_plan.init_url) {
        (Some(a), Some(b)) => canonical_url(a) != canonical_url(b),
        (None, None) => false,
        _ => true,
    };
    if !reset
        && !init_changed
        && new_plan.segments == old.segments
        && new_plan.durations == old.durations
        && new_plan.target_duration == old.target_duration
    {
        return false;
    }
    let segs_dir = segments_dir_for(&entry.out_path);
    let _ = std::fs::create_dir_all(&segs_dir);
    if reset {
        for i in 0..old.segments.len() {
            let _ = std::fs::remove_file(seg_path(&entry.out_path, i));
        }
        let _ = std::fs::remove_file(init_seg_path(&entry.out_path));
    } else if init_changed {
        let _ = std::fs::remove_file(init_seg_path(&entry.out_path));
    }
    if let Ok(mut g) = entry.hls.lock() {
        *g = Some(new_plan);
    }
    entry.save_part_state(&mgr.db);
    entry.persist(&mgr.db);
    true
}

pub(super) fn error_has_rejected_status(err: &str) -> bool {
    let tail = err.rsplit(": ").next().unwrap_or(err);
    is_rejected_status(tail)
}

