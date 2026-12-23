use serde::Serialize;
use serde_json::Value;
use std::path::Path;

// ---------------------------------------------------------------------------
// A3: mpv JSON IPC over a named pipe
// ---------------------------------------------------------------------------

/// State mirrored from mpv's observed properties. Serialized to the player UI.
#[derive(Debug, Clone, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct PlayerSnapshot {
    pub paused: bool,
    pub volume: f64,
    pub muted: bool,
    pub speed: f64,
    pub position_ms: f64,
    pub duration_ms: Option<f64>,
    pub buffering: bool,
    /// Seconds buffered ahead of the play position (0 when unknown).
    pub cache_time_ms: Option<f64>,
    pub path: Option<String>,
    pub eof_reached: bool,
    /// True between mpv's `file-loaded` and `end-file` events.
    pub loaded: bool,
    /// Set when mpv reports a file it could not play; cleared on the next load.
    pub error: Option<String>,
    /// Display name for the loaded source (given by the caller, or derived from
    /// the path / stream URL). Not an mpv property; survives until the next load.
    pub title: Option<String>,
    /// Library context of the loaded source (from `player_load` meta). `None`
    /// for untracked files / streams; survives EOF and crashes like `title`.
    pub playback: Option<crate::models::PlaybackMeta>,
    pub track_list: Vec<Value>,
    pub chapter_list: Vec<Value>,
    /// Selected subtitle track id from mpv's `sid` property (`None` = subtitles
    /// off, or no file loaded).
    pub sid: Option<i64>,
    /// Selected audio track id from mpv's `aid` property (`None` = no file
    /// loaded or mpv reports no audio track).
    pub aid: Option<i64>,
    /// Subtitle delay from mpv's `sub-delay` (milliseconds; positive = subtitles
    /// shown later). Reset to 0 on every load; the saved per-playable delay is
    /// applied again by the player UI (C4).
    pub sub_delay_ms: f64,
}

impl Default for PlayerSnapshot {
    fn default() -> Self {
        Self {
            paused: true,
            volume: 100.0,
            muted: false,
            speed: 1.0,
            position_ms: 0.0,
            duration_ms: None,
            buffering: false,
            cache_time_ms: None,
            path: None,
            eof_reached: false,
            loaded: false,
            error: None,
            title: None,
            playback: None,
            track_list: Vec::new(),
            chapter_list: Vec::new(),
            sid: None,
            aid: None,
            sub_delay_ms: 0.0,
        }
    }
}

impl PlayerSnapshot {
    /// Resets the per-file fields right before a new `loadfile` is sent, so the
    /// UI never shows the previous file's duration/position/error.
    pub fn reset_for_load(&mut self) {
        self.position_ms = 0.0;
        self.duration_ms = None;
        self.buffering = false;
        self.cache_time_ms = None;
        self.path = None;
        self.eof_reached = false;
        self.loaded = false;
        self.error = None;
        self.title = None;
        self.playback = None;
        self.track_list.clear();
        self.chapter_list.clear();
        self.sid = None;
        self.aid = None;
        self.sub_delay_ms = 0.0;
    }
}

/// Whether `source` is an http(s) URL (a stream-server URL mpv can open directly).
pub fn is_stream_url(source: &str) -> bool {
    let lower = source.trim().to_ascii_lowercase();
    lower.starts_with("http://") || lower.starts_with("https://")
}

/// Validates a playback source and returns the argument to hand to mpv:
/// http(s) URLs are used as-is, anything else must be an existing local file.
pub fn resolve_load_target(source: &str) -> Result<String, String> {
    let source = source.trim();
    if source.is_empty() {
        return Err("No video source was given.".to_string());
    }
    if is_stream_url(source) {
        return Ok(source.to_string());
    }
    if !Path::new(source).is_file() {
        return Err(format!("File not found: {}", source));
    }
    Ok(source.to_string())
}

/// Stable key for per-playable subtitle preferences (`subtitle_prefs.file_key`,
/// C4): the lowercased video file path. A torrent stream uses the local video
/// file carried in `meta.file_path`; a stream without a local file falls back
/// to the stream URL's last path segment (the torrent hash), the same way
/// subtitle lookup identifies streams. `None` when there is no usable source.
pub fn playable_file_key(
    path: Option<&str>,
    meta: Option<&crate::models::PlaybackMeta>,
) -> Option<String> {
    let path = path.map(str::trim).filter(|p| !p.is_empty())?;
    if is_stream_url(path) {
        if let Some(file_path) = meta
            .and_then(|m| m.file_path.as_deref())
            .map(str::trim)
            .filter(|p| !p.is_empty())
        {
            return Some(normalize_file_key(file_path));
        }
        let without_query = path.split(['?', '#']).next().unwrap_or(path);
        let rest = without_query
            .split_once("://")
            .map(|(_, tail)| tail)
            .unwrap_or(without_query);
        // A URL with no path at all (just a host) has no stable segment.
        let (_, url_path) = rest.split_once('/')?;
        let segment = url_path
            .trim_end_matches('/')
            .rsplit('/')
            .next()
            .map(str::trim)
            .filter(|s| !s.is_empty())?;
        return Some(segment.to_lowercase());
    }
    Some(normalize_file_key(path))
}

fn normalize_file_key(path: &str) -> String {
    path.trim()
        .replace('/', "\\")
        .trim_end_matches('\\')
        .to_lowercase()
}

/// Header title for a source: the caller's title when it has one, otherwise the
/// file name or the last URL path segment (query/fragment stripped).
pub fn title_for_source(source: &str, title: Option<&str>) -> Option<String> {
    if let Some(given) = title.map(str::trim).filter(|t| !t.is_empty()) {
        return Some(given.to_string());
    }
    let source = source.trim();
    if is_stream_url(source) {
        let path = source
            .split(['?', '#'])
            .next()
            .unwrap_or(source)
            .trim_end_matches('/');
        path.rsplit('/')
            .next()
            .map(|s| s.trim().to_string())
            .filter(|s| !s.is_empty())
    } else {
        Path::new(source)
            .file_name()
            .and_then(|n| n.to_str())
            .map(|s| s.to_string())
    }
}

/// Applies one mpv event (anything that is not `property-change`) to the snapshot.
pub fn apply_event(snapshot: &mut PlayerSnapshot, event: &str, message: &Value) {
    match event {
        "start-file" => {
            snapshot.loaded = false;
            snapshot.error = None;
            snapshot.position_ms = 0.0;
            snapshot.duration_ms = None;
            snapshot.eof_reached = false;
            snapshot.buffering = false;
            snapshot.cache_time_ms = None;
            // mpv resets `sub-delay` for every new file.
            snapshot.sub_delay_ms = 0.0;
        }
        "file-loaded" => {
            snapshot.loaded = true;
            snapshot.error = None;
        }
        "end-file" => {
            snapshot.loaded = false;
            snapshot.buffering = false;
            let reason = message.get("reason").and_then(|r| r.as_str()).unwrap_or("");
            if reason == "error" {
                let detail = message
                    .get("error")
                    .and_then(|e| e.as_str())
                    .map(|s| s.trim())
                    .filter(|s| !s.is_empty());
                snapshot.error = Some(match detail {
                    Some(detail) => format!("This file could not be played: {}", detail),
                    None => "This file could not be played.".to_string(),
                });
                snapshot.path = None;
                snapshot.duration_ms = None;
                snapshot.position_ms = 0.0;
            } else if reason == "eof" {
                snapshot.eof_reached = true;
                snapshot.path = None;
                snapshot.position_ms = snapshot.duration_ms.unwrap_or(snapshot.position_ms);
            } else {
                snapshot.path = None;
            }
        }
        _ => {}
    }
}

/// Applies one `property-change` event to the snapshot. Unknown names are ignored.
pub fn apply_property(snapshot: &mut PlayerSnapshot, name: &str, data: &Value) {
    match name {
        "pause" => {
            if let Some(v) = data.as_bool() {
                snapshot.paused = v;
            }
        }
        "volume" => {
            if let Some(v) = data.as_f64() {
                snapshot.volume = v;
            }
        }
        "mute" => {
            if let Some(v) = data.as_bool() {
                snapshot.muted = v;
            }
        }
        "speed" => {
            if let Some(v) = data.as_f64() {
                snapshot.speed = v;
            }
        }
        "time-pos" => {
            if let Some(v) = data.as_f64() {
                snapshot.position_ms = v * 1000.0;
            }
        }
        "duration" => {
            // mpv reports `nil` when it goes idle after a file ends; keep the
            // last known duration so the end-of-file UI can still show it.
            if let Some(v) = data.as_f64() {
                snapshot.duration_ms = Some(v * 1000.0);
            }
        }
        "eof-reached" => {
            if let Some(v) = data.as_bool() {
                snapshot.eof_reached = v;
            }
        }
        "paused-for-cache" => {
            if let Some(v) = data.as_bool() {
                snapshot.buffering = v;
            }
        }
        "demuxer-cache-time" => {
            snapshot.cache_time_ms = data.as_f64().map(|v| (v * 1000.0).max(0.0));
        }
        "path" => {
            snapshot.path = data.as_str().map(|s| s.to_string());
        }
        "track-list" => {
            if let Some(v) = data.as_array() {
                snapshot.track_list = v.clone();
            }
        }
        "chapter-list" => {
            if let Some(v) = data.as_array() {
                snapshot.chapter_list = v.clone();
            }
        }
        "sid" => {
            // mpv reports `false` (or nil) when no subtitle track is selected.
            snapshot.sid = data.as_i64();
        }
        "aid" => {
            // Same encoding as `sid`: an integer id, or `false` / nil when the
            // file has no audio track.
            snapshot.aid = data.as_i64();
        }
        "sub-delay" => {
            // Seconds in mpv (can be negative); milliseconds in the snapshot.
            if let Some(v) = data.as_f64() {
                snapshot.sub_delay_ms = v * 1000.0;
            }
        }
        _ => {}
    }
}
