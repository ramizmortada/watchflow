//! Built-in video player: mpv process management and IPC.
//!
//! Step A2: locating the bundled mpv binary and probing its version. Later
//! steps add the IPC channel (A3), the player window (A4) and video embedding (A5).

use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::fs::{File, OpenOptions};
use std::io::Write;
use std::path::{Path, PathBuf};
use std::process::{Child, Command, Stdio};
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Arc, Mutex, OnceLock};
use std::thread;
use std::time::{Duration, Instant};

#[cfg(windows)]
const MPV_FILE_NAME: &str = "mpv.exe";
#[cfg(not(windows))]
const MPV_FILE_NAME: &str = "mpv";

#[cfg(windows)]
const SIDECAR_TRIPLE: &str = "x86_64-pc-windows-msvc";

#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct PlayerProbe {
    pub path: Option<String>,
    pub version: Option<String>,
    /// "bundled", "dev", "installed" or "none"
    pub source: String,
    pub error: Option<String>,
}

/// Where an mpv binary was found.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum MpvSource {
    /// Next to the Watchflow executable (how Tauri bundles sidecars).
    Bundled,
    /// `src-tauri/binaries/mpv-<target-triple>.exe` during development.
    Dev,
    /// An mpv installation already on the machine.
    Installed,
}

impl MpvSource {
    pub fn as_str(self) -> &'static str {
        match self {
            MpvSource::Bundled => "bundled",
            MpvSource::Dev => "dev",
            MpvSource::Installed => "installed",
        }
    }
}

/// Returns the sidecar file name Tauri produces for the bundled mpv.
pub fn sidecar_file_name() -> String {
    format!("mpv-{}.exe", SIDECAR_TRIPLE)
}

fn is_mpv_file(path: &Path) -> bool {
    path.file_name()
        .and_then(|n| n.to_str())
        .map(|name| name.eq_ignore_ascii_case(MPV_FILE_NAME))
        .unwrap_or(false)
}

/// Picks the first existing mpv among the bundled, dev and installed candidates.
///
/// `bundled_dir` is the directory containing the running executable,
/// `dev_binary` is the sidecar path under `src-tauri/binaries`, and
/// `installed` is the list of player paths already detected on the machine.
pub fn resolve_mpv(
    bundled_dir: Option<&Path>,
    dev_binary: Option<&Path>,
    installed: &[PathBuf],
) -> Option<(PathBuf, MpvSource)> {
    if let Some(dir) = bundled_dir {
        let candidate = dir.join(MPV_FILE_NAME);
        if candidate.is_file() {
            return Some((candidate, MpvSource::Bundled));
        }
    }
    if let Some(candidate) = dev_binary {
        if candidate.is_file() {
            return Some((candidate.to_path_buf(), MpvSource::Dev));
        }
    }
    for candidate in installed {
        if is_mpv_file(candidate) && candidate.is_file() {
            return Some((candidate.clone(), MpvSource::Installed));
        }
    }
    None
}

pub fn dev_mpv_path() -> PathBuf {
    Path::new(env!("CARGO_MANIFEST_DIR"))
        .join("binaries")
        .join(sidecar_file_name())
}

/// Returns the first line of `mpv --version`, e.g. "mpv v0.42.0-...".
pub fn mpv_version(path: &Path) -> Result<String, String> {
    let output = Command::new(path)
        .arg("--version")
        .output()
        .map_err(|e| format!("Failed to run '{}': {}", path.display(), e))?;
    if !output.status.success() {
        return Err(format!(
            "'{} --version' exited with {}: {}",
            path.display(),
            output.status,
            String::from_utf8_lossy(&output.stderr).trim()
        ));
    }
    let stdout = String::from_utf8_lossy(&output.stdout);
    stdout
        .lines()
        .next()
        .map(|line| line.trim().to_string())
        .filter(|line| !line.is_empty())
        .ok_or_else(|| "mpv --version produced no output".to_string())
}

/// Builds the initial mpv arguments for the embedded player (tuned in A5).
///
/// `wid` is the host child window handle to render into and `pipe_name` is
/// the IPC pipe name (without the `\\.\pipe\` prefix).
#[allow(dead_code)] // wired up when the player window embeds video (A5)
pub fn build_spawn_args(wid: u64, pipe_name: &str, volume: u8) -> Vec<String> {
    let pipe_path = format!(r"\\.\pipe\{}", pipe_name);
    let wid_arg = if cfg!(windows) {
        format!("--wid={}", wid)
    } else {
        "--no-video".to_string()
    };
    vec![
        "--no-config".to_string(),
        "--no-terminal".to_string(),
        "--idle=yes".to_string(),
        "--force-window=no".to_string(),
        "--keep-open=no".to_string(),
        wid_arg,
        "--hwdec=auto-safe".to_string(),
        "--vo=gpu".to_string(),
        "--gpu-api=d3d11".to_string(),
        format!("--input-ipc-server={}", pipe_path),
        "--no-osc".to_string(),
        "--osd-level=0".to_string(),
        // External osd-overlay toasts draw a compact box behind the text (D3).
        "--osd-border-style=opaque-box".to_string(),
        "--input-default-bindings=no".to_string(),
        "--input-vo-keyboard=no".to_string(),
        "--resume-playback=no".to_string(),
        "--save-position-on-quit=no".to_string(),
        "--sub-auto=no".to_string(),
        format!("--volume={}", volume.min(100)),
    ]
}

pub fn probe(
    bundled_dir: Option<&Path>,
    dev_binary: Option<&Path>,
    installed: &[PathBuf],
) -> PlayerProbe {
    let Some((path, source)) = resolve_mpv(bundled_dir, dev_binary, installed) else {
        return PlayerProbe {
            path: None,
            version: None,
            source: "none".to_string(),
            error: Some(
                "mpv was not found. Run `npm run player:fetch-mpv` to install the bundled player."
                    .to_string(),
            ),
        };
    };
    match mpv_version(&path) {
        Ok(version) => PlayerProbe {
            path: Some(path.to_string_lossy().to_string()),
            version: Some(version),
            source: source.as_str().to_string(),
            error: None,
        },
        Err(error) => PlayerProbe {
            path: Some(path.to_string_lossy().to_string()),
            version: None,
            source: source.as_str().to_string(),
            error: Some(error),
        },
    }
}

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

/// Reads bytes from the mpv pipe only when some are waiting.
///
/// Windows serialises I/O on a synchronous pipe handle: a thread parked in
/// `ReadFile` holds the file-object lock, which would also block `WriteFile`
/// from another thread. So the IPC thread peeks first and never blocks on
/// read unless data is already available.
fn read_available(file: &mut File, buf: &mut [u8]) -> std::io::Result<Option<usize>> {
    use std::io::Read;
    #[cfg(windows)]
    {
        use std::os::windows::io::AsRawHandle;
        use windows::Win32::Foundation::HANDLE;
        use windows::Win32::System::Pipes::PeekNamedPipe;
        let mut available: u32 = 0;
        let peeked = unsafe {
            PeekNamedPipe(
                HANDLE(file.as_raw_handle()),
                None,
                0,
                None,
                Some(&mut available),
                None,
            )
        };
        if peeked.is_err() {
            return Err(std::io::Error::last_os_error());
        }
        if available == 0 {
            return Ok(None);
        }
        let to_read = (available as usize).min(buf.len());
        let n = file.read(&mut buf[..to_read])?;
        Ok(Some(n))
    }
    #[cfg(not(windows))]
    {
        let n = file.read(buf)?;
        Ok(Some(n))
    }
}

/// One mpv child process plus its IPC connection and mirrored state.
///
/// A single background thread owns the pipe: it drains queued commands, then
/// reads whatever mpv has sent (without blocking on Windows, see
/// `read_available`).
pub struct MpvProcess {
    child: Child,
    commands: std::sync::mpsc::Sender<String>,
    snapshot: Arc<Mutex<PlayerSnapshot>>,
    next_request_id: AtomicU64,
    exited: Arc<std::sync::atomic::AtomicBool>,
}

impl MpvProcess {
    /// Spawns mpv with arguments derived from the generated pipe name, connects
    /// to the IPC pipe and starts the background IPC thread.
    pub fn spawn<F>(mpv_path: &Path, build_args: F) -> Result<Self, String>
    where
        F: FnOnce(&str) -> Vec<String>,
    {
        static PIPE_COUNTER: AtomicU64 = AtomicU64::new(1);
        let pipe_name = format!(
            "watchflow-player-{}-{}",
            std::process::id(),
            PIPE_COUNTER.fetch_add(1, Ordering::SeqCst)
        );
        let args = build_args(&pipe_name);

        let mut child = Command::new(mpv_path)
            .args(&args)
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .spawn()
            .map_err(|e| format!("Failed to start mpv '{}': {}", mpv_path.display(), e))?;

        let pipe_path = format!(r"\\.\pipe\{}", pipe_name);
        let deadline = Instant::now() + Duration::from_secs(5);
        let file = loop {
            match OpenOptions::new().read(true).write(true).open(&pipe_path) {
                Ok(file) => break file,
                Err(last_error) => {
                    if let Ok(Some(status)) = child.try_wait() {
                        return Err(format!(
                            "mpv exited before its control pipe was ready ({})",
                            status
                        ));
                    }
                    if Instant::now() >= deadline {
                        let _ = child.kill();
                        let _ = child.wait();
                        return Err(format!(
                            "Timed out connecting to mpv control pipe {}: {}",
                            pipe_path, last_error
                        ));
                    }
                    thread::sleep(Duration::from_millis(30));
                }
            }
        };
        let snapshot = Arc::new(Mutex::new(PlayerSnapshot::default()));
        let exited = Arc::new(std::sync::atomic::AtomicBool::new(false));
        let (commands, rx) = std::sync::mpsc::channel::<String>();

        {
            let snapshot = Arc::clone(&snapshot);
            let exited = Arc::clone(&exited);
            thread::spawn(move || {
                let mut file = file;
                let mut pending = String::new();
                let mut buf = [0u8; 8192];
                loop {
                    let mut disconnected = false;
                    loop {
                        match rx.try_recv() {
                            Ok(line) => {
                                let written = file
                                    .write_all(line.as_bytes())
                                    .and_then(|_| file.write_all(b"\n"));
                                if written.is_err() {
                                    exited.store(true, Ordering::SeqCst);
                                    return;
                                }
                            }
                            Err(std::sync::mpsc::TryRecvError::Empty) => break,
                            Err(std::sync::mpsc::TryRecvError::Disconnected) => {
                                disconnected = true;
                                break;
                            }
                        }
                    }
                    if disconnected {
                        break;
                    }
                    match read_available(&mut file, &mut buf) {
                        Ok(Some(n)) if n > 0 => {
                            pending.push_str(&String::from_utf8_lossy(&buf[..n]));
                            while let Some(pos) = pending.find('\n') {
                                let raw: String = pending.drain(..=pos).collect();
                                let line = raw.trim();
                                if line.is_empty() {
                                    continue;
                                }
                                let Ok(message) = serde_json::from_str::<Value>(line) else {
                                    continue;
                                };
                                let Some(event) = message.get("event").and_then(|e| e.as_str())
                                else {
                                    continue;
                                };
                                if let Ok(mut guard) = snapshot.lock() {
                                    if event == "property-change" {
                                        if let Some(name) =
                                            message.get("name").and_then(|n| n.as_str())
                                        {
                                            let data = message.get("data").unwrap_or(&Value::Null);
                                            apply_property(&mut guard, name, data);
                                        }
                                    } else {
                                        apply_event(&mut guard, event, &message);
                                    }
                                }
                            }
                        }
                        Ok(_) => thread::sleep(Duration::from_millis(5)),
                        Err(_) => break,
                    }
                }
                exited.store(true, Ordering::SeqCst);
            });
        }

        Ok(Self {
            child,
            commands,
            snapshot,
            next_request_id: AtomicU64::new(1),
            exited,
        })
    }

    /// Queues one mpv command array, e.g. `["set_property", "volume", 40]`.
    pub fn send(&self, command: Value) -> Result<u64, String> {
        let request_id = self.next_request_id.fetch_add(1, Ordering::SeqCst);
        let payload = json!({ "command": command, "request_id": request_id });
        self.commands
            .send(payload.to_string())
            .map_err(|_| "The player is not running.".to_string())?;
        Ok(request_id)
    }

    pub fn observe(&self, id: u32, property: &str) -> Result<(), String> {
        self.send(json!(["observe_property", id, property])).map(|_| ())
    }

    pub fn snapshot(&self) -> PlayerSnapshot {
        self.snapshot
            .lock()
            .map(|g| g.clone())
            .unwrap_or_default()
    }

    /// Clears the previous file's state before a new `loadfile` is sent and
    /// records the display title and library context of the incoming source.
    pub fn reset_for_load(
        &self,
        title: Option<String>,
        playback: Option<crate::models::PlaybackMeta>,
    ) {
        if let Ok(mut guard) = self.snapshot.lock() {
            guard.reset_for_load();
            guard.title = title;
            guard.playback = playback;
        }
    }

    pub fn is_alive(&mut self) -> bool {
        !self.exited.load(Ordering::SeqCst) && matches!(self.child.try_wait(), Ok(None))
    }

    /// Waits until `predicate` accepts the snapshot or the timeout elapses.
    #[allow(dead_code)] // used by tests today and by the player UI bridge later
    pub fn wait_for(
        &self,
        timeout: Duration,
        predicate: impl Fn(&PlayerSnapshot) -> bool,
    ) -> Option<PlayerSnapshot> {
        let deadline = Instant::now() + timeout;
        loop {
            let snapshot = self.snapshot();
            if predicate(&snapshot) {
                return Some(snapshot);
            }
            if Instant::now() >= deadline {
                return None;
            }
            thread::sleep(Duration::from_millis(25));
        }
    }

    pub fn shutdown(mut self) {
        let _ = self.send(json!(["quit"]));
        let deadline = Instant::now() + Duration::from_millis(800);
        while Instant::now() < deadline {
            if let Ok(Some(_)) = self.child.try_wait() {
                return;
            }
            thread::sleep(Duration::from_millis(25));
        }
        let _ = self.child.kill();
        let _ = self.child.wait();
    }
}

impl Drop for MpvProcess {
    fn drop(&mut self) {
        if let Ok(None) = self.child.try_wait() {
            let _ = self.child.kill();
            let _ = self.child.wait();
        }
    }
}

const OBSERVED_PROPERTIES: [&str; 15] = [
    "pause",
    "volume",
    "mute",
    "speed",
    "time-pos",
    "duration",
    "eof-reached",
    "paused-for-cache",
    "demuxer-cache-time",
    "path",
    "track-list",
    "chapter-list",
    "sid",
    "aid",
    "sub-delay",
];

/// Arguments for an idle, windowless mpv used to verify IPC outside the player window.
pub fn build_idle_args(pipe_name: &str) -> Vec<String> {
    vec![
        "--no-config".to_string(),
        "--no-terminal".to_string(),
        "--idle=yes".to_string(),
        "--vo=null".to_string(),
        "--ao=null".to_string(),
        "--no-osc".to_string(),
        "--input-default-bindings=no".to_string(),
        format!(r"--input-ipc-server=\\.\pipe\{}", pipe_name),
    ]
}

// ---------------------------------------------------------------------------
// A5: native host child window that mpv renders into
// ---------------------------------------------------------------------------

/// C3: OLE drop target registered on the video host window. mpv creates its
/// own child HWND (in its own process) inside the host, so the webview's drop
/// target never sees drops over the video; `DoDragDrop` resolves the window
/// under the cursor to its nearest registered ancestor, which is the host.
/// The target forwards the dropped paths to the player UI.
#[cfg(windows)]
mod drop_target {
    use std::cell::Cell;
    use windows::core::implement;
    use windows::Win32::Foundation::POINTL;
    use windows::Win32::System::Com::{
        IDataObject, DVASPECT_CONTENT, FORMATETC, STGMEDIUM, TYMED_HGLOBAL,
    };
    use windows::Win32::System::Ole::{
        IDropTarget, IDropTarget_Impl, ReleaseStgMedium, CF_HDROP, DROPEFFECT, DROPEFFECT_COPY,
        DROPEFFECT_NONE,
    };
    use windows::Win32::System::SystemServices::MODIFIERKEYS_FLAGS;
    use windows::Win32::UI::Shell::{DragQueryFileW, HDROP};

    #[implement(IDropTarget)]
    pub struct WatchflowDropTarget {
        app: tauri::AppHandle,
        /// Effect reported for the current drag (COPY when it carries files).
        effect: Cell<DROPEFFECT>,
        /// True between DragEnter and DragLeave/Drop while the drag carries files.
        accepted: Cell<bool>,
    }

    impl WatchflowDropTarget {
        pub fn new(app: tauri::AppHandle) -> Self {
            Self {
                app,
                effect: Cell::new(DROPEFFECT_NONE),
                accepted: Cell::new(false),
            }
        }
    }

    /// Pulls the CF_HDROP medium out of a drag-and-drop data object.
    unsafe fn hdrop_medium(data_obj: &IDataObject) -> Option<STGMEDIUM> {
        unsafe {
            let format = FORMATETC {
                cfFormat: CF_HDROP.0,
                ptd: std::ptr::null_mut(),
                dwAspect: DVASPECT_CONTENT.0,
                lindex: -1,
                tymed: TYMED_HGLOBAL.0 as u32,
            };
            data_obj.GetData(&format).ok()
        }
    }

    unsafe fn carries_files(data_obj: &IDataObject) -> bool {
        unsafe {
            match hdrop_medium(data_obj) {
                Some(mut medium) => {
                    ReleaseStgMedium(&mut medium);
                    true
                }
                None => false,
            }
        }
    }

    /// Every file-system path carried by the data object (empty when it has none).
    unsafe fn drop_paths(data_obj: &IDataObject) -> Vec<String> {
        unsafe {
            let Some(mut medium) = hdrop_medium(data_obj) else {
                return Vec::new();
            };
            let mut paths = Vec::new();
            let hdrop = HDROP(medium.u.hGlobal.0);
            let count = DragQueryFileW(hdrop, u32::MAX, None);
            for index in 0..count {
                let len = DragQueryFileW(hdrop, index, None) as usize;
                if len == 0 {
                    continue;
                }
                let mut buffer = vec![0u16; len + 1];
                let copied = DragQueryFileW(hdrop, index, Some(&mut buffer)) as usize;
                if copied > 0 {
                    paths.push(String::from_utf16_lossy(&buffer[..copied]));
                }
            }
            ReleaseStgMedium(&mut medium);
            paths
        }
    }

    fn emit_drag(app: &tauri::AppHandle, active: bool) {
        use tauri::Emitter;
        let _ = app.emit_to(
            "player",
            "player://files-drag",
            serde_json::json!({ "active": active }),
        );
    }

    #[allow(non_snake_case)]
    impl IDropTarget_Impl for WatchflowDropTarget_Impl {
        fn DragEnter(
            &self,
            pdataobj: Option<&IDataObject>,
            _grfkeystate: MODIFIERKEYS_FLAGS,
            _pt: &POINTL,
            pdweffect: *mut DROPEFFECT,
        ) -> windows::core::Result<()> {
            let accepted = pdataobj
                .map(|obj| unsafe { carries_files(obj) })
                .unwrap_or(false);
            let effect = if accepted {
                DROPEFFECT_COPY
            } else {
                DROPEFFECT_NONE
            };
            self.accepted.set(accepted);
            self.effect.set(effect);
            unsafe { *pdweffect = effect };
            if accepted {
                emit_drag(&self.app, true);
            }
            Ok(())
        }

        fn DragOver(
            &self,
            _grfkeystate: MODIFIERKEYS_FLAGS,
            _pt: &POINTL,
            pdweffect: *mut DROPEFFECT,
        ) -> windows::core::Result<()> {
            unsafe { *pdweffect = self.effect.get() };
            Ok(())
        }

        fn DragLeave(&self) -> windows::core::Result<()> {
            if self.accepted.replace(false) {
                emit_drag(&self.app, false);
            }
            Ok(())
        }

        fn Drop(
            &self,
            pdataobj: Option<&IDataObject>,
            _grfkeystate: MODIFIERKEYS_FLAGS,
            _pt: &POINTL,
            pdweffect: *mut DROPEFFECT,
        ) -> windows::core::Result<()> {
            if self.accepted.replace(false) {
                emit_drag(&self.app, false);
            }
            let paths = pdataobj
                .map(|obj| unsafe { drop_paths(obj) })
                .unwrap_or_default();
            if paths.is_empty() {
                self.effect.set(DROPEFFECT_NONE);
                unsafe { *pdweffect = DROPEFFECT_NONE };
                return Ok(());
            }
            self.effect.set(DROPEFFECT_COPY);
            unsafe { *pdweffect = DROPEFFECT_COPY };
            use tauri::Emitter;
            let _ = self.app.emit_to("player", "player://files-dropped", paths);
            Ok(())
        }
    }
}

/// A native child window created inside the player window. mpv attaches to it
/// via `--wid=<hwnd>` so the video is a real HWND region the React shell can
/// lay out around (or, with a transparent webview, overlay on top of).
pub struct HostWindow {
    #[cfg(windows)]
    hwnd: windows::Win32::Foundation::HWND,
    #[cfg(windows)]
    owner_thread: u32,
    #[cfg(not(windows))]
    _private: (),
}

// The handle is only a value; every call that touches it is marshalled to the
// thread that created the window (see `attach_session` / `set_video_rect`).
unsafe impl Send for HostWindow {}

#[cfg(windows)]
impl HostWindow {
    /// Creates the child window. Must be called on the UI thread.
    pub fn create(
        parent_hwnd: isize,
        x: i32,
        y: i32,
        width: i32,
        height: i32,
    ) -> Result<Self, String> {
        use windows::core::{w, PCWSTR};
        use windows::Win32::Foundation::{COLORREF, HWND, LPARAM, LRESULT, WPARAM};
        use windows::Win32::Graphics::Gdi::CreateSolidBrush;
        use windows::Win32::System::LibraryLoader::GetModuleHandleW;
        use windows::Win32::System::Threading::GetCurrentThreadId;
        use windows::Win32::UI::WindowsAndMessaging::{
            CreateWindowExW, DefWindowProcW, RegisterClassExW, SetWindowPos, CS_HREDRAW,
            CS_VREDRAW, HWND_TOP, SWP_NOACTIVATE, SWP_NOMOVE, SWP_NOSIZE, WINDOW_EX_STYLE,
            WNDCLASSEXW, WS_CHILD, WS_CLIPCHILDREN, WS_CLIPSIBLINGS, WS_VISIBLE,
        };
        const CLASS_NAME: windows::core::PCWSTR = w!("WatchflowVideoHost");
        static REGISTER: std::sync::Once = std::sync::Once::new();

        unsafe extern "system" fn host_wndproc(
            hwnd: HWND,
            msg: u32,
            wparam: WPARAM,
            lparam: LPARAM,
        ) -> LRESULT {
            use windows::Win32::UI::WindowsAndMessaging::{SetCursor, HCURSOR, HTCLIENT, WM_SETCURSOR};
            // mpv disables its embedded child window, so the cursor over the
            // video is ours to draw: hide it while the pointer is idle in
            // fullscreen playback (see CURSOR_HIDDEN), otherwise fall through
            // to the default arrow handling.
            if msg == WM_SETCURSOR && (lparam.0 & 0xFFFF) as u32 == HTCLIENT {
                if CURSOR_HIDDEN.load(Ordering::Relaxed) {
                    unsafe {
                        SetCursor(HCURSOR(std::ptr::null_mut()));
                    }
                    return LRESULT(1);
                }
            }
            unsafe { DefWindowProcW(hwnd, msg, wparam, lparam) }
        }

        unsafe {
            REGISTER.call_once(|| {
                let hinstance = GetModuleHandleW(None).unwrap_or_default();
                let class = WNDCLASSEXW {
                    cbSize: std::mem::size_of::<WNDCLASSEXW>() as u32,
                    style: CS_HREDRAW | CS_VREDRAW,
                    lpfnWndProc: Some(host_wndproc),
                    cbClsExtra: 0,
                    cbWndExtra: 0,
                    hInstance: windows::Win32::Foundation::HINSTANCE(hinstance.0),
                    hIcon: Default::default(),
                    hCursor: Default::default(),
                    // Black so letterboxed bars match the player background.
                    hbrBackground: CreateSolidBrush(COLORREF(0)),
                    lpszMenuName: PCWSTR::null(),
                    lpszClassName: CLASS_NAME,
                    hIconSm: Default::default(),
                };
                RegisterClassExW(&class);
            });

            let parent = HWND(parent_hwnd as *mut core::ffi::c_void);
            let hwnd = CreateWindowExW(
                WINDOW_EX_STYLE(0),
                CLASS_NAME,
                w!("WatchflowVideoHost"),
                WS_CHILD | WS_VISIBLE | WS_CLIPCHILDREN | WS_CLIPSIBLINGS,
                x,
                y,
                width.max(1),
                height.max(1),
                parent,
                None,
                None,
                None,
            )
            .map_err(|e| format!("Failed to create the video host window: {}", e))?;

            // Layout B (see docs/builtin-player-plan.md, A5): the video host is
            // a native sibling layered ABOVE the WebView2 inside the stage
            // rectangle; the React chrome lives in the header/control bar
            // outside that rectangle. A transparent WebView2 over a child
            // sibling does not compose on Windows, so this is the reliable
            // arrangement.
            let _ = SetWindowPos(
                hwnd,
                HWND_TOP,
                0,
                0,
                0,
                0,
                SWP_NOMOVE | SWP_NOSIZE | SWP_NOACTIVATE,
            );

            // The OLE drop target is registered on the host itself
            // (`register_drop_target`): OLE resolves the window under the
            // cursor to its nearest registered ancestor, so drops over mpv's
            // child window arrive there. (No extra overlay window: a
            // WS_EX_LAYERED child window cannot even be created on Windows 11
            // — CreateWindowExW fails with ERROR_INVALID_HANDLE.)
            Ok(Self {
                hwnd,
                owner_thread: GetCurrentThreadId(),
            })
        }
    }

    pub fn raw(&self) -> isize {
        self.hwnd.0 as isize
    }

    /// Registers the OLE drop target on the host window (mpv's child window
    /// inherits it through OLE's ancestor lookup). Must be called on the UI
    /// thread (the thread that created the window, with OLE initialized).
    pub fn register_drop_target(&self, app: tauri::AppHandle) -> Result<(), String> {
        use windows::Win32::System::Ole::{IDropTarget, RegisterDragDrop};
        let target: IDropTarget = drop_target::WatchflowDropTarget::new(app).into();
        unsafe { RegisterDragDrop(self.hwnd, &target) }
            .map_err(|e| format!("Failed to register the drop target: {}", e))
    }

    /// Moves/resizes the host window. Coordinates are physical pixels relative
    /// to the player window's client area.
    pub fn set_rect(&self, x: i32, y: i32, width: i32, height: i32) -> Result<(), String> {
        use windows::Win32::UI::WindowsAndMessaging::{SetWindowPos, HWND_TOP, SWP_NOACTIVATE};
        unsafe {
            // Re-assert HWND_TOP on every move: WebView2 can raise its own
            // windows when focused or resized.
            SetWindowPos(
                self.hwnd,
                HWND_TOP,
                x,
                y,
                width.max(1),
                height.max(1),
                SWP_NOACTIVATE,
            )
            .map_err(|e| format!("Failed to position the video host window: {}", e))?;
            Ok(())
        }
    }

    /// Destroys the host window. `DestroyWindow` only works on the owning
    /// thread, so other threads send `WM_CLOSE` instead; `SendMessage` is
    /// marshalled to the owner thread and `DefWindowProc` destroys the window.
    fn destroy(&mut self) {
        use windows::Win32::Foundation::{LPARAM, WPARAM};
        use windows::Win32::System::Ole::RevokeDragDrop;
        use windows::Win32::System::Threading::GetCurrentThreadId;
        use windows::Win32::UI::WindowsAndMessaging::{DestroyWindow, SendMessageW, WM_CLOSE};
        unsafe {
            if GetCurrentThreadId() == self.owner_thread {
                let _ = RevokeDragDrop(self.hwnd);
                let _ = DestroyWindow(self.hwnd);
            } else {
                SendMessageW(self.hwnd, WM_CLOSE, WPARAM(0), LPARAM(0));
            }
        }
    }
}

#[cfg(not(windows))]
impl HostWindow {
    pub fn create(
        _parent_hwnd: isize,
        _x: i32,
        _y: i32,
        _width: i32,
        _height: i32,
    ) -> Result<Self, String> {
        Err("The built-in player is currently Windows-only.".to_string())
    }
    pub fn raw(&self) -> isize {
        0
    }
    pub fn register_drop_target(&self, _app: tauri::AppHandle) -> Result<(), String> {
        Ok(())
    }
    pub fn set_rect(&self, _x: i32, _y: i32, _width: i32, _height: i32) -> Result<(), String> {
        Err("The built-in player is currently Windows-only.".to_string())
    }
    fn destroy(&mut self) {}
}

impl Drop for HostWindow {
    fn drop(&mut self) {
        self.destroy();
    }
}

/// Runs `f` on the UI thread and waits for its result.
fn on_main_thread<T: Send + 'static>(
    app: &tauri::AppHandle,
    f: impl FnOnce() -> T + Send + 'static,
) -> Result<T, String> {
    let (tx, rx) = std::sync::mpsc::channel();
    app.run_on_main_thread(move || {
        let _ = tx.send(f());
    })
    .map_err(|e| format!("Failed to reach the UI thread: {}", e))?;
    rx.recv_timeout(Duration::from_secs(5))
        .map_err(|_| "Timed out waiting for the UI thread.".to_string())
}

// ---------------------------------------------------------------------------
// Session: the single mpv process owned by the player window
// ---------------------------------------------------------------------------

struct PlayerSession {
    process: MpvProcess,
    /// `Some` when mpv was started with `--wid` pointing at this host window.
    host: Option<HostWindow>,
    attached: bool,
    /// Stops the pointer-activity watcher thread (attached sessions only).
    pointer_stop: Option<Arc<AtomicBool>>,
}

impl PlayerSession {
    fn snapshot(&self) -> PlayerSnapshot {
        self.process.snapshot()
    }

    fn is_alive(&mut self) -> bool {
        self.process.is_alive()
    }

    /// Quits mpv, then lets the host window be destroyed (on the UI thread if
    /// this is called from the UI thread, otherwise the parent window's
    /// teardown cleans it up).
    fn shutdown(mut self) {
        if let Some(stop) = self.pointer_stop.take() {
            stop.store(true, Ordering::SeqCst);
        }
        CURSOR_AUTOHIDE_ALLOWED.store(false, Ordering::SeqCst);
        CURSOR_HIDDEN.store(false, Ordering::SeqCst);
        set_overlay_regions(Vec::new());
        self.process.shutdown();
        if let Some(mut host) = self.host.take() {
            host.destroy();
        }
    }
}

/// True when the player window is the foreground window (the fullscreen chrome
/// overlay windows are not focusable, so the player keeps foreground there).
#[cfg(windows)]
fn player_is_foreground(window_hwnd: isize) -> bool {
    use windows::Win32::Foundation::HWND;
    use windows::Win32::UI::WindowsAndMessaging::GetForegroundWindow;
    if window_hwnd == 0 {
        return false;
    }
    let foreground = unsafe { GetForegroundWindow() };
    !foreground.0.is_null() && foreground == HWND(window_hwnd as *mut core::ffi::c_void)
}

#[cfg(not(windows))]
fn player_is_foreground(_window_hwnd: isize) -> bool {
    false
}

/// Returns the cursor position in screen coordinates.
#[cfg(windows)]
fn cursor_position() -> Option<(i32, i32)> {
    use windows::Win32::Foundation::POINT;
    use windows::Win32::UI::WindowsAndMessaging::GetCursorPos;
    unsafe {
        let mut point = POINT::default();
        GetCursorPos(&mut point).ok()?;
        Some((point.x, point.y))
    }
}

#[cfg(not(windows))]
fn cursor_position() -> Option<(i32, i32)> {
    None
}

/// True when `under` (the HWND under the cursor) belongs to the player window
/// or to one of its Round 5 transparent fullscreen chrome overlay windows.
/// The cursor is usually over mpv's child window, a WebView2 child, or a
/// chrome WebView2 child, so check the top-level root explicitly first (the
/// chrome windows are tracked by HWND), then fall back to the root owner.
#[cfg(windows)]
fn hwnd_belongs_to_player(window_hwnd: isize, under_hwnd: isize) -> bool {
    use windows::Win32::Foundation::HWND;
    use windows::Win32::UI::WindowsAndMessaging::{GetAncestor, GA_ROOT, GA_ROOTOWNER};
    unsafe {
        let under = HWND(under_hwnd as *mut core::ffi::c_void);
        let player = HWND(window_hwnd as *mut core::ffi::c_void);
        if under == player {
            return true;
        }
        let root = GetAncestor(under, GA_ROOT);
        if root == player {
            return true;
        }
        if !root.0.is_null() {
            if let Ok(hwnds) = chrome_hwnds_slot().lock() {
                if hwnds.contains(&(root.0 as isize)) {
                    return true;
                }
            }
        }
        GetAncestor(under, GA_ROOTOWNER) == player
    }
}

/// True when `point` (screen coordinates) is over the given top-level window
/// or one of its owned windows (Round 5: the transparent fullscreen chrome
/// overlay windows are owned by the player).
#[cfg(windows)]
fn point_over_window(window_hwnd: isize, point: (i32, i32)) -> bool {
    use windows::Win32::Foundation::POINT;
    use windows::Win32::UI::WindowsAndMessaging::WindowFromPoint;
    unsafe {
        let under = WindowFromPoint(POINT {
            x: point.0,
            y: point.1,
        });
        if under.0.is_null() {
            return false;
        }
        hwnd_belongs_to_player(window_hwnd, under.0 as isize)
    }
}

#[cfg(not(windows))]
fn point_over_window(_window_hwnd: isize, _point: (i32, i32)) -> bool {
    false
}

/// Round 5: top-level HWNDs of the transparent fullscreen chrome overlay
/// windows (`player-chrome-header` / `player-chrome-footer`). The pointer
/// watcher treats them as part of the player window (hover zones) but never
/// as the video host: no gestures, drag or wheel volume over the bars.
fn chrome_hwnds_slot() -> &'static Mutex<Vec<isize>> {
    static HWNDS: OnceLock<Mutex<Vec<isize>>> = OnceLock::new();
    HWNDS.get_or_init(|| Mutex::new(Vec::new()))
}

/// Replaces the registered chrome overlay window handles (called by `lib.rs`
/// whenever the chrome windows are created or destroyed).
pub fn set_chrome_hwnds(hwnds: Vec<isize>) {
    if let Ok(mut slot) = chrome_hwnds_slot().lock() {
        *slot = hwnds;
    }
}

/// Top-level HWND under `point` (screen coordinates), or 0.
#[cfg(windows)]
fn root_window_at(point: (i32, i32)) -> isize {
    use windows::Win32::Foundation::POINT;
    use windows::Win32::UI::WindowsAndMessaging::{GetAncestor, WindowFromPoint, GA_ROOT};
    unsafe {
        let under = WindowFromPoint(POINT {
            x: point.0,
            y: point.1,
        });
        if under.0.is_null() {
            return 0;
        }
        GetAncestor(under, GA_ROOT).0 as isize
    }
}

#[cfg(not(windows))]
fn root_window_at(_point: (i32, i32)) -> isize {
    0
}

/// True when `point` is over one of the fullscreen chrome overlay windows.
fn point_over_chrome(point: (i32, i32)) -> bool {
    let root = root_window_at(point);
    if root == 0 {
        return false;
    }
    chrome_hwnds_slot()
        .lock()
        .map(|hwnds| hwnds.contains(&root))
        .unwrap_or(false)
}

/// Screen rect `(left, top, width, height)` of a top-level window, in physical
/// pixels.
#[cfg(windows)]
fn window_rect(hwnd: isize) -> Option<(i32, i32, i32, i32)> {
    use windows::Win32::Foundation::{HWND, RECT};
    use windows::Win32::UI::WindowsAndMessaging::GetWindowRect;
    if hwnd == 0 {
        return None;
    }
    unsafe {
        let mut rect = RECT::default();
        if GetWindowRect(HWND(hwnd as *mut core::ffi::c_void), &mut rect).is_err() {
            return None;
        }
        let width = rect.right - rect.left;
        let height = rect.bottom - rect.top;
        if width <= 0 || height <= 0 {
            return None;
        }
        Some((rect.left, rect.top, width, height))
    }
}

#[cfg(not(windows))]
fn window_rect(_hwnd: isize) -> Option<(i32, i32, i32, i32)> {
    None
}

/// Cursor position in host-local physical pixels when `point` (screen
/// coordinates) is over the video host rectangle, else `None`.
#[cfg(windows)]
fn point_in_host(host_hwnd: isize, point: (i32, i32)) -> Option<(i32, i32)> {
    use windows::Win32::Foundation::{HWND, RECT};
    use windows::Win32::UI::WindowsAndMessaging::GetWindowRect;
    if host_hwnd == 0 {
        return None;
    }
    unsafe {
        let mut rect = RECT::default();
        if GetWindowRect(HWND(host_hwnd as *mut core::ffi::c_void), &mut rect).is_err() {
            return None;
        }
        if rect.right - rect.left <= 1 || rect.bottom - rect.top <= 1 {
            return None;
        }
        if point.0 >= rect.left
            && point.0 < rect.right
            && point.1 >= rect.top
            && point.1 < rect.bottom
        {
            Some((point.0 - rect.left, point.1 - rect.top))
        } else {
            None
        }
    }
}

#[cfg(not(windows))]
fn point_in_host(_host_hwnd: isize, _point: (i32, i32)) -> Option<(i32, i32)> {
    None
}

/// True when `point` (screen coordinates) is over the video host rectangle.
/// The parked host is 1×1 px off-screen, so it never matches.
#[cfg(windows)]
fn point_over_host(host_hwnd: isize, point: (i32, i32)) -> bool {
    use windows::Win32::Foundation::{HWND, RECT};
    use windows::Win32::UI::WindowsAndMessaging::GetWindowRect;
    if host_hwnd == 0 {
        return false;
    }
    unsafe {
        let mut rect = RECT::default();
        if GetWindowRect(HWND(host_hwnd as *mut core::ffi::c_void), &mut rect).is_err() {
            return false;
        }
        if rect.right - rect.left <= 1 || rect.bottom - rect.top <= 1 {
            return false;
        }
        point.0 >= rect.left
            && point.0 < rect.right
            && point.1 >= rect.top
            && point.1 < rect.bottom
    }
}

/// Hands a press over the native video area to Windows' own window-move loop
/// (`WM_NCLBUTTONDOWN` + `HTCAPTION`), the standard way to drag a window from
/// its client area. The webview never sees these presses because the host is
/// layered above it, so the pointer watcher starts the drag instead.
#[cfg(windows)]
fn start_window_drag(window_hwnd: isize) {
    use windows::Win32::Foundation::{HWND, LPARAM, WPARAM};
    use windows::Win32::UI::Input::KeyboardAndMouse::ReleaseCapture;
    use windows::Win32::UI::WindowsAndMessaging::{SendMessageW, HTCAPTION, WM_NCLBUTTONDOWN};
    unsafe {
        let _ = ReleaseCapture();
        SendMessageW(
            HWND(window_hwnd as *mut core::ffi::c_void),
            WM_NCLBUTTONDOWN,
            WPARAM(HTCAPTION as usize),
            LPARAM(0),
        );
    }
}

// ---------------------------------------------------------------------------
// E1: mouse & wheel gestures over the native video host
// ---------------------------------------------------------------------------

/// A mouse button the watcher polls over the video host. The gesture id is the
/// payload sent to the UI and matches `src/lib/player/mouse.ts`.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum PointerButton {
    Left,
    Right,
    Middle,
    Back,
    Forward,
}

impl PointerButton {
    const ALL: [PointerButton; 5] = [
        PointerButton::Left,
        PointerButton::Right,
        PointerButton::Middle,
        PointerButton::Back,
        PointerButton::Forward,
    ];

    fn index(self) -> usize {
        match self {
            PointerButton::Left => 0,
            PointerButton::Right => 1,
            PointerButton::Middle => 2,
            PointerButton::Back => 3,
            PointerButton::Forward => 4,
        }
    }

    fn gesture(self) -> &'static str {
        match self {
            PointerButton::Left => "left",
            PointerButton::Right => "right",
            PointerButton::Middle => "middle",
            PointerButton::Back => "back",
            PointerButton::Forward => "forward",
        }
    }
}

/// Something the watcher should do after feeding an event to `GestureMachine`.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum GestureEffect {
    /// Emit `player://mouse-action` with this gesture id.
    Emit(&'static str),
    /// Hand the left press to Windows' window-move loop (no click).
    StartDrag,
}

#[derive(Debug, Clone, Copy)]
enum PointerEvent {
    Down {
        button: PointerButton,
        pos: (i32, i32),
        at: Instant,
        over_host: bool,
    },
    Up {
        button: PointerButton,
        pos: (i32, i32),
        at: Instant,
        over_host: bool,
    },
    Move {
        pos: (i32, i32),
    },
}

/// Movement (px) after which a left press over the video becomes a window drag.
const DRAG_THRESHOLD_PX: i32 = 4;
/// Movement (px) allowed between the two clicks of a double-click.
const DOUBLE_CLICK_SLOP_PX: i32 = 4;
/// Win32 `WHEEL_DELTA`: wheel units per notch.
const WHEEL_DELTA: i32 = 120;

fn distance(a: (i32, i32), b: (i32, i32)) -> i32 {
    (a.0 - b.0).abs().max((a.1 - b.1).abs())
}

#[derive(Debug, Clone, Copy)]
struct LeftPress {
    start: (i32, i32),
    /// When the left button went down (double-click timing is press-to-press).
    down_at: Instant,
    /// True when the left button went down over the video host.
    over_host: bool,
    /// The press turned into a window drag; its release is not a click.
    dragging: bool,
}

/// Pure click / double-click / drag state machine for the pointer watcher
/// (E1). Win32 only supplies the events; this keeps the rules testable.
///
/// - A left press over the host only becomes a click when it is released
///   without moving further than `drag_threshold`; crossing the threshold asks
///   for a window drag and suppresses the click. There is no single-click
///   delay: a valid left release emits `left` immediately.
/// - A second press that starts within the system double-click time and is
///   released within `DOUBLE_CLICK_SLOP_PX` of the previous click emits
///   `double` instead of a second `left` (the first `left` was already sent).
/// - The other buttons fire on release, provided the press started over the
///   host; they do not drag the window.
#[derive(Debug)]
struct GestureMachine {
    double_click_time: Duration,
    drag_threshold: i32,
    left: Option<LeftPress>,
    /// Release time and position of the previous left click, the anchor for a
    /// possible double-click.
    last_click: Option<(Instant, (i32, i32))>,
    /// Non-left buttons whose press started over the host.
    armed: [bool; 5],
}

impl GestureMachine {
    fn new(double_click_time: Duration, drag_threshold: i32) -> Self {
        Self {
            double_click_time,
            drag_threshold,
            left: None,
            last_click: None,
            armed: [false; 5],
        }
    }

    fn on_event(&mut self, event: PointerEvent) -> Vec<GestureEffect> {
        let mut effects = Vec::new();

        match event {
            PointerEvent::Move { pos } => {
                if let Some(left) = self.left.as_mut() {
                    if !left.dragging
                        && left.over_host
                        && distance(left.start, pos) > self.drag_threshold
                    {
                        left.dragging = true;
                        effects.push(GestureEffect::StartDrag);
                    }
                }
            }
            PointerEvent::Down {
                button: PointerButton::Left,
                pos,
                at,
                over_host,
            } => {
                if over_host {
                    self.left = Some(LeftPress {
                        start: pos,
                        down_at: at,
                        over_host,
                        dragging: false,
                    });
                }
            }
            PointerEvent::Up {
                button: PointerButton::Left,
                pos,
                at,
                over_host,
            } => {
                let Some(left) = self.left.take() else {
                    return effects;
                };
                if left.dragging || !left.over_host || !over_host {
                    return effects;
                }
                let is_double = self
                    .last_click
                    .map(|(last_at, last_pos)| {
                        left.down_at.saturating_duration_since(last_at) <= self.double_click_time
                            && distance(last_pos, pos) <= DOUBLE_CLICK_SLOP_PX
                    })
                    .unwrap_or(false);
                if is_double {
                    self.last_click = None;
                    effects.push(GestureEffect::Emit("double"));
                } else {
                    self.last_click = Some((at, pos));
                    effects.push(GestureEffect::Emit("left"));
                }
            }
            PointerEvent::Down {
                button,
                over_host,
                ..
            } => {
                if over_host {
                    self.armed[button.index()] = true;
                }
            }
            PointerEvent::Up {
                button,
                over_host,
                ..
            } => {
                let index = button.index();
                if self.armed[index] {
                    self.armed[index] = false;
                    if over_host {
                        effects.push(GestureEffect::Emit(button.gesture()));
                    }
                }
            }
        }
        effects
    }
}

/// Accumulates raw wheel deltas into notches (E1): one `wheel-up` /
/// `wheel-down` gesture per `WHEEL_DELTA` (120) units. Partial scrolls in one
/// direction carry over; reversing direction starts a fresh count.
#[derive(Debug, Default)]
struct WheelAccumulator {
    up: i32,
    down: i32,
}

impl WheelAccumulator {
    fn reset(&mut self) {
        self.up = 0;
        self.down = 0;
    }

    /// Feeds one raw delta (positive = wheel up / away from the user) and
    /// returns the gesture ids that completed a notch.
    fn push(&mut self, delta: i32) -> Vec<&'static str> {
        let mut out = Vec::new();
        if delta > 0 {
            self.up += delta;
            self.down = 0;
            while self.up >= WHEEL_DELTA {
                self.up -= WHEEL_DELTA;
                out.push("wheel-up");
            }
        } else if delta < 0 {
            self.down += -delta;
            self.up = 0;
            while self.down >= WHEEL_DELTA {
                self.down -= WHEEL_DELTA;
                out.push("wheel-down");
            }
        }
        out
    }
}

/// Sends one `player://mouse-action` event to the player window (E1).
fn emit_mouse_action(app: &tauri::AppHandle, gesture: &str) {
    use tauri::Emitter;
    let _ = app.emit_to("player", "player://mouse-action", json!({ "gesture": gesture }));
}

/// Sends one `player://overlay-action` event to the player window (Round 4).
/// The payload is the overlay region id the user clicked (e.g. `toast:action:0`,
/// `countdown:play`, `countdown:cancel`).
fn emit_overlay_action(app: &tauri::AppHandle, id: &str) {
    use tauri::Emitter;
    let _ = app.emit_to("player", "player://overlay-action", json!({ "id": id }));
}

// ----- Round 4: interactive hit regions over the video ---------------------

/// A clickable / blocking rectangle over the native video host. The React
/// player draws bottom-right overlay cards (completion toast, next-episode
/// countdown) with mpv's `osd-overlay` and reports their rectangles here in
/// physical pixels relative to the video host's top-left. The pointer watcher
/// suppresses play/pause and window drags inside these rectangles and emits
/// `player://overlay-action` on a left click.
#[derive(Debug, Clone, Deserialize)]
pub struct OverlayRegion {
    pub id: String,
    pub x: i32,
    pub y: i32,
    pub width: i32,
    pub height: i32,
}

fn overlay_regions_slot() -> &'static Mutex<Vec<OverlayRegion>> {
    static REGIONS: OnceLock<Mutex<Vec<OverlayRegion>>> = OnceLock::new();
    REGIONS.get_or_init(|| Mutex::new(Vec::new()))
}

/// Replaces the overlay hit regions (called by the player window whenever the
/// bottom-right cards change). An empty list clears them.
pub fn set_overlay_regions(regions: Vec<OverlayRegion>) {
    if let Ok(mut slot) = overlay_regions_slot().lock() {
        *slot = regions;
    }
}

/// Topmost overlay region containing the host-local point `(x, y)`.
fn hit_test_overlay(regions: &[OverlayRegion], x: i32, y: i32) -> Option<String> {
    regions
        .iter()
        .rev()
        .find(|r| x >= r.x && x < r.x + r.width && y >= r.y && y < r.y + r.height)
        .map(|r| r.id.clone())
}

// ----- Win32 pieces of the pointer watcher ---------------------------------

/// True while `button` is held down.
#[cfg(windows)]
fn button_down(button: PointerButton) -> bool {
    use windows::Win32::UI::Input::KeyboardAndMouse::{
        GetAsyncKeyState, VK_LBUTTON, VK_MBUTTON, VK_RBUTTON, VK_XBUTTON1, VK_XBUTTON2,
    };
    let vk = match button {
        PointerButton::Left => VK_LBUTTON,
        PointerButton::Right => VK_RBUTTON,
        PointerButton::Middle => VK_MBUTTON,
        PointerButton::Back => VK_XBUTTON1,
        PointerButton::Forward => VK_XBUTTON2,
    };
    unsafe { GetAsyncKeyState(vk.0 as i32) < 0 }
}

/// The system double-click time (`GetDoubleClickTime`), clamped to a sane range.
#[cfg(windows)]
fn system_double_click_time() -> Duration {
    use windows::Win32::UI::Input::KeyboardAndMouse::GetDoubleClickTime;
    let ms = unsafe { GetDoubleClickTime() }.clamp(100, 2_000);
    Duration::from_millis(ms as u64)
}

/// State the low-level mouse hook callback reads on the watcher thread.
#[cfg(windows)]
struct WheelHook {
    window_hwnd: isize,
    host_hwnd: isize,
    accumulator: WheelAccumulator,
    /// Gestures completed by the hook, drained and emitted by the loop below.
    pending: Vec<&'static str>,
}

#[cfg(windows)]
impl WheelHook {
    /// Counts a wheel delta only while the wheel is over the video host and
    /// the player window is in the foreground; resets partial counts elsewhere.
    fn on_wheel(&mut self, delta: i32, point: (i32, i32)) {
        use windows::Win32::Foundation::HWND;
        use windows::Win32::UI::WindowsAndMessaging::GetForegroundWindow;
        let foreground =
            unsafe { GetForegroundWindow() } == HWND(self.window_hwnd as *mut core::ffi::c_void);
        // Round 5: wheel over the fullscreen chrome bars never changes volume.
        if !foreground || !point_over_host(self.host_hwnd, point) || point_over_chrome(point) {
            self.accumulator.reset();
            return;
        }
        self.pending.extend(self.accumulator.push(delta));
    }
}

#[cfg(windows)]
thread_local! {
    /// Installed on the pointer watcher thread only; the hook callback runs
    /// on the thread that installed it.
    static WHEEL_HOOK: std::cell::RefCell<Option<WheelHook>> = std::cell::RefCell::new(None);
}

/// Low-level mouse hook callback (`WH_MOUSE_LL`, E1): only reads the wheel
/// delta and queues it; the watcher loop emits the resulting gestures, so the
/// callback stays short (Windows drops slow low-level hooks).
#[cfg(windows)]
unsafe extern "system" fn low_level_mouse_proc(
    code: i32,
    wparam: windows::Win32::Foundation::WPARAM,
    lparam: windows::Win32::Foundation::LPARAM,
) -> windows::Win32::Foundation::LRESULT {
    use windows::Win32::UI::WindowsAndMessaging::{
        CallNextHookEx, MSLLHOOKSTRUCT, WM_MOUSEWHEEL,
    };
    if code >= 0 && wparam.0 == WM_MOUSEWHEEL as usize {
        let info = unsafe { &*(lparam.0 as *const MSLLHOOKSTRUCT) };
        // mouseData high word is the signed wheel delta.
        let delta = ((info.mouseData >> 16) & 0xFFFF) as i16 as i32;
        let point = (info.pt.x, info.pt.y);
        let _ = WHEEL_HOOK.try_with(|cell| {
            if let Ok(mut guard) = cell.try_borrow_mut() {
                if let Some(hook) = guard.as_mut() {
                    hook.on_wheel(delta, point);
                }
            }
        });
    }
    unsafe { CallNextHookEx(None, code, wparam, lparam) }
}

/// Drains the watcher thread's message queue without blocking, so the system
/// can deliver `WH_MOUSE_LL` callbacks (the thread does not block in
/// `GetMessage`, which lets the loop also poll buttons and notice `stop`).
#[cfg(windows)]
unsafe fn pump_mouse_messages() {
    use windows::Win32::UI::WindowsAndMessaging::{
        DispatchMessageW, PeekMessageW, TranslateMessage, MSG, PM_REMOVE,
    };
    let mut msg = MSG::default();
    while unsafe { PeekMessageW(&mut msg, None, 0, 0, PM_REMOVE) }.as_bool() {
        let _ = unsafe { TranslateMessage(&msg) };
        unsafe { DispatchMessageW(&msg) };
    }
}

/// A6/E1: layout B puts the native video host above the webview, so once the
/// chrome hides the webview receives no mouse events over the video. This
/// thread watches the cursor and emits `player://pointer-active` whenever it
/// moves over the player window, so the UI can bring the controls back. It
/// also turns clicks, double-clicks and wheel notches over the video host into
/// `player://mouse-action` events (E1) and starts a window drag when a left
/// press moves past the drag threshold.
fn spawn_pointer_watcher(
    app: &tauri::AppHandle,
    window_hwnd: isize,
    host_hwnd: isize,
    stop: Arc<AtomicBool>,
) {
    use tauri::Emitter;
    let app = app.clone();
    let spawned = std::thread::Builder::new()
        .name("player-pointer".to_string())
        .spawn(move || {
            #[cfg(windows)]
            {
                use windows::Win32::UI::WindowsAndMessaging::{
                    SetWindowsHookExW, UnhookWindowsHookEx, WH_MOUSE_LL,
                };

                // The hook needs the thread's message queue; installing it
                // creates that queue.
                WHEEL_HOOK.with(|cell| {
                    *cell.borrow_mut() = Some(WheelHook {
                        window_hwnd,
                        host_hwnd,
                        accumulator: WheelAccumulator::default(),
                        pending: Vec::new(),
                    });
                });
                let hook = unsafe {
                    SetWindowsHookExW(WH_MOUSE_LL, Some(low_level_mouse_proc), None, 0)
                }
                .ok();

                let mut machine =
                    GestureMachine::new(system_double_click_time(), DRAG_THRESHOLD_PX);
                let mut button_was_down = [false; 5];
                let mut last: Option<(i32, i32)> = None;
                let mut was_over = false;
                // Overlay region id where the current left press started (if any).
                let mut overlay_press: Option<String> = None;
                // Fullscreen cursor auto-hide: whether we currently hide the
                // cursor and when the pointer was last active.
                let mut cursor_hidden_now = false;
                let mut last_pointer_activity = Instant::now();

                while !stop.load(Ordering::SeqCst) {
                    // Let the system deliver queued low-level hook callbacks.
                    // SAFETY: called on the thread that installed the hook.
                    unsafe { pump_mouse_messages() };

                    let cursor = cursor_position();
                    let over_window = cursor
                        .map(|pos| point_over_window(window_hwnd, pos))
                        .unwrap_or(false);
                    // Round 5: the fullscreen chrome overlay windows are owned
                    // by the player, so hovering them still counts as over the
                    // player window for the top/bottom hover zones.
                    let over_chrome = cursor.map(point_over_chrome).unwrap_or(false);
                    let mut moved = false;
                    if over_window {
                        if last != cursor {
                            last = cursor;
                            moved = true;
                            // Pointer position in physical pixels relative to
                            // the player window: the UI uses it to pick the
                            // top (header) or bottom (footer) hover zone.
                            let payload = match (cursor, window_rect(window_hwnd)) {
                                (Some(pos), Some((left, top, width, height))) => json!({
                                    "x": pos.0 - left,
                                    "y": pos.1 - top,
                                    "width": width,
                                    "height": height,
                                }),
                                _ => json!({}),
                            };
                            let _ = app.emit_to("player", "player://pointer-active", payload);
                        }
                    } else {
                        last = None;
                    }
                    if was_over && !over_window {
                        let _ = app.emit_to("player", "player://pointer-left", ());
                    }
                    was_over = over_window;
                    // Gestures only count over the video host, and only when
                    // the pointer is really over this window (not occluded) and
                    // not over a fullscreen chrome bar.
                    let over_host = over_window
                        && !over_chrome
                        && cursor
                            .map(|pos| point_over_host(host_hwnd, pos))
                            .unwrap_or(false);
                    // Overlay cards sit on top of the video: presses inside a
                    // card region never start a drag or a video gesture.
                    let overlay_hit = if over_host {
                        cursor
                            .and_then(|pos| point_in_host(host_hwnd, pos))
                            .and_then(|(hx, hy)| {
                                overlay_regions_slot()
                                    .lock()
                                    .ok()
                                    .and_then(|regions| hit_test_overlay(&regions, hx, hy))
                            })
                    } else {
                        None
                    };
                    let gesture_over_host = over_host && overlay_hit.is_none();

                    let wheel = WHEEL_HOOK.with(|cell| {
                        cell.borrow_mut()
                            .as_mut()
                            .map(|state| std::mem::take(&mut state.pending))
                            .unwrap_or_default()
                    });
                    // Scrolling with the cursor over an overlay card does nothing.
                    if overlay_hit.is_none() {
                        for gesture in wheel {
                            emit_mouse_action(&app, gesture);
                        }
                    }

                    let pos = cursor.unwrap_or((i32::MIN / 2, i32::MIN / 2));
                    let now = Instant::now();
                    let mut effects = machine.on_event(PointerEvent::Move { pos });
                    for button in PointerButton::ALL {
                        let down = button_down(button);
                        let index = button.index();
                        if down != button_was_down[index] {
                            if button == PointerButton::Left {
                                // Left clicks on an overlay button fire on release
                                // inside the same region; the gesture machine only
                                // sees presses over free video.
                                if down {
                                    overlay_press = overlay_hit.clone();
                                } else if let Some(id) = overlay_press.take() {
                                    if overlay_hit.as_deref() == Some(id.as_str()) {
                                        emit_overlay_action(&app, &id);
                                    }
                                }
                            }
                            let event = if down {
                                PointerEvent::Down {
                                    button,
                                    pos,
                                    at: now,
                                    over_host: gesture_over_host,
                                }
                            } else {
                                PointerEvent::Up {
                                    button,
                                    pos,
                                    at: now,
                                    over_host: gesture_over_host,
                                }
                            };
                            effects.extend(machine.on_event(event));
                        }
                        button_was_down[index] = down;
                    }
                    for effect in effects {
                        match effect {
                            GestureEffect::Emit(gesture) => emit_mouse_action(&app, gesture),
                            // Blocks in Windows' move loop until the button is
                            // released; the release is then seen on the next poll.
                            GestureEffect::StartDrag => start_window_drag(window_hwnd),
                        }
                    }

                    // Fullscreen cursor auto-hide: hide the pointer over the
                    // video after a short idle period, and bring it back on
                    // any activity above or as soon as hiding stops being
                    // appropriate (left the host, chrome bar hovered, button
                    // down, paused / panel open / left fullscreen).
                    let any_button_down = button_was_down.iter().any(|&down| down);
                    let may_hide_cursor = CURSOR_AUTOHIDE_ALLOWED.load(Ordering::Relaxed)
                        && over_host
                        && !over_chrome
                        && !any_button_down
                        && cursor.is_some()
                        && player_is_foreground(window_hwnd);
                    if moved || !may_hide_cursor {
                        last_pointer_activity = Instant::now();
                    }
                    let should_hide_cursor = may_hide_cursor
                        && last_pointer_activity.elapsed() >= CURSOR_HIDE_IDLE;
                    if should_hide_cursor != cursor_hidden_now {
                        cursor_hidden_now = should_hide_cursor;
                        CURSOR_HIDDEN.store(cursor_hidden_now, Ordering::SeqCst);
                        post_host_cursor_update(host_hwnd);
                    }
                    thread::sleep(Duration::from_millis(25));
                }

                if let Some(hook) = hook {
                    unsafe {
                        let _ = UnhookWindowsHookEx(hook);
                    }
                }
                WHEEL_HOOK.with(|cell| {
                    *cell.borrow_mut() = None;
                });
            }
            #[cfg(not(windows))]
            {
                let _ = (window_hwnd, host_hwnd);
                while !stop.load(Ordering::SeqCst) {
                    thread::sleep(Duration::from_millis(50));
                }
            }
        });
    let _ = spawned;
}

// ----- Fullscreen cursor auto-hide -----------------------------------------
//
// mpv disables its embedded child window (`EnableWindow(w32->window, 0)` in
// `--wid` mode), so hit-testing over the video lands on our host window and
// its window procedure draws the cursor (see `host_wndproc`). The player UI
// enables auto-hide while fullscreen playback is unobstructed; the pointer
// watcher below hides the cursor after a short idle period and restores it as
// soon as the pointer moves, a button is pressed, the pointer enters one of
// the fullscreen chrome bars, or the UI leaves that state.

/// True while the host window should draw no cursor.
static CURSOR_HIDDEN: AtomicBool = AtomicBool::new(false);

/// Set by the player UI: fullscreen playback where the cursor may auto-hide.
static CURSOR_AUTOHIDE_ALLOWED: AtomicBool = AtomicBool::new(false);

/// Idle time before the cursor disappears during fullscreen playback.
const CURSOR_HIDE_IDLE: Duration = Duration::from_millis(1500);

/// Called by the player UI whenever the cursor may auto-hide (e.g. entering /
/// leaving fullscreen, pausing or opening a panel). The watcher thread applies
/// the change and restores the cursor immediately when it turns off.
pub fn set_cursor_autohide(allowed: bool) {
    CURSOR_AUTOHIDE_ALLOWED.store(allowed, Ordering::SeqCst);
}

/// Asks the host window to recompute its cursor. `WM_SETCURSOR` runs in the UI
/// thread's window procedure, where `SetCursor` is valid for the host window.
#[cfg(windows)]
fn post_host_cursor_update(host_hwnd: isize) {
    use windows::Win32::Foundation::{HWND, LPARAM, WPARAM};
    use windows::Win32::UI::WindowsAndMessaging::{
        PostMessageW, HTCLIENT, WM_MOUSEMOVE, WM_SETCURSOR,
    };
    if host_hwnd == 0 {
        return;
    }
    // LOWORD = hit-test code (HTCLIENT), HIWORD = the mouse message.
    let lparam = LPARAM(
        ((((WM_MOUSEMOVE as usize) & 0xFFFF) << 16) | ((HTCLIENT as usize) & 0xFFFF)) as isize,
    );
    unsafe {
        let _ = PostMessageW(
            HWND(host_hwnd as *mut core::ffi::c_void),
            WM_SETCURSOR,
            WPARAM(host_hwnd as usize),
            lparam,
        );
    }
}

#[cfg(not(windows))]
fn post_host_cursor_update(_host_hwnd: isize) {}

static PLAYER_SESSION: OnceLock<Mutex<Option<PlayerSession>>> = OnceLock::new();

/// Serializes `attach_session` so React StrictMode's double-mount (or two
/// rapid calls) cannot race and leak a host window / second mpv process.
static ATTACH_LOCK: Mutex<()> = Mutex::new(());

fn session_slot() -> &'static Mutex<Option<PlayerSession>> {
    PLAYER_SESSION.get_or_init(|| Mutex::new(None))
}

fn no_mpv_error() -> String {
    "mpv was not found. Run `npm run player:fetch-mpv` to install the bundled player."
        .to_string()
}

/// Starts an idle mpv session if none is alive, and observes the default properties.
pub fn ensure_idle_session(
    bundled_dir: Option<&Path>,
    dev_binary: Option<&Path>,
    installed: &[PathBuf],
) -> Result<PlayerSnapshot, String> {
    let mut slot = session_slot().lock().map_err(|e| e.to_string())?;
    if let Some(session) = slot.as_mut() {
        if session.is_alive() {
            return Ok(session.snapshot());
        }
    }
    *slot = None;

    let (mpv_path, _source) = resolve_mpv(bundled_dir, dev_binary, installed)
        .ok_or_else(no_mpv_error)?;
    let process = MpvProcess::spawn(&mpv_path, build_idle_args)?;
    for (index, property) in OBSERVED_PROPERTIES.iter().enumerate() {
        process.observe(index as u32 + 1, property)?;
    }
    let snapshot = process.snapshot();
    *slot = Some(PlayerSession {
        process,
        host: None,
        attached: false,
        pointer_stop: None,
    });
    Ok(snapshot)
}

/// Starts the embedded player session: creates the native host child window
/// inside the player window (on the UI thread) and spawns mpv with
/// `--wid=<host hwnd>`. Reuses a live attached session.
pub fn attach_session(
    app: &tauri::AppHandle,
    parent_hwnd: isize,
    x: i32,
    y: i32,
    width: i32,
    height: i32,
    bundled_dir: Option<&Path>,
    dev_binary: Option<&Path>,
    installed: &[PathBuf],
    volume: u8,
) -> Result<PlayerSnapshot, String> {
    let _attach_guard = ATTACH_LOCK.lock().map_err(|e| e.to_string())?;

    // Fast path: an attached, live session already exists (a second mount or
    // a re-open of the player window must reuse it, not start another mpv).
    {
        let mut slot = session_slot().lock().map_err(|e| e.to_string())?;
        if let Some(session) = slot.as_mut() {
            if session.is_alive() && session.attached {
                return Ok(session.snapshot());
            }
        }
    }

    // Drop any stale (idle or dead) session on the UI thread so its host
    // window, if any, is destroyed by its owner thread.
    let old = session_slot().lock().map_err(|e| e.to_string())?.take();
    if let Some(old) = old {
        on_main_thread(app, move || old.shutdown())?;
    }

    let (mpv_path, _source) =
        resolve_mpv(bundled_dir, dev_binary, installed).ok_or_else(no_mpv_error)?;

    // Creating the host window inside the player window needs the UI thread;
    // the drop target is registered there too (OLE is initialized on it).
    let drop_app = app.clone();
    let host = on_main_thread(app, move || {
        let host = HostWindow::create(parent_hwnd, x, y, width, height)?;
        // Drag-and-drop is optional: a registration failure must not stop playback.
        let _ = host.register_drop_target(drop_app);
        Ok::<HostWindow, String>(host)
    })??;
    let wid = host.raw() as u64;

    let started = (|| -> Result<(MpvProcess, PlayerSnapshot), String> {
        let process = MpvProcess::spawn(&mpv_path, |pipe_name| {
            build_spawn_args(wid, pipe_name, volume)
        })?;
        for (index, property) in OBSERVED_PROPERTIES.iter().enumerate() {
            process.observe(index as u32 + 1, property)?;
        }
        let snapshot = process.snapshot();
        Ok((process, snapshot))
    })();

    let (process, snapshot) = match started {
        Ok(started) => started,
        Err(err) => {
            // Tear the host down on its owner thread so nothing leaks.
            let _ = on_main_thread(app, move || {
                let mut host = host;
                host.destroy();
            });
            return Err(err);
        }
    };

    // A fresh host starts with no overlay cards; the player window reports
    // them again once its toast / countdown state is drawn.
    set_overlay_regions(Vec::new());
    let pointer_stop = Arc::new(AtomicBool::new(false));
    spawn_pointer_watcher(app, parent_hwnd, host.raw(), Arc::clone(&pointer_stop));
    *session_slot().lock().map_err(|e| e.to_string())? = Some(PlayerSession {
        process,
        host: Some(host),
        attached: true,
        pointer_stop: Some(pointer_stop),
    });
    Ok(snapshot)
}

/// Moves/resizes the video host window. `x/y/width/height` are physical pixels
/// relative to the player window's client area, reported by the React stage.
pub fn set_video_rect(
    app: &tauri::AppHandle,
    x: i32,
    y: i32,
    width: i32,
    height: i32,
) -> Result<(), String> {
    on_main_thread(app, move || {
        let Ok(mut slot) = session_slot().lock() else {
            return Ok(());
        };
        let Some(host) = slot.as_mut().and_then(|s| s.host.as_mut()) else {
            return Ok(());
        };
        host.set_rect(x, y, width, height)
    })?
}

/// Tells mpv to play a local file or an http(s) stream URL, replacing whatever
/// is loaded. `title` is the display name shown in the player header (derived
/// from the path / URL when omitted). `playback` is the library context the
/// player window uses for resume points and completion tracking (`None` for
/// untracked files / streams).
pub fn load_file(
    path: &str,
    title: Option<&str>,
    playback: Option<crate::models::PlaybackMeta>,
) -> Result<(), String> {
    let target = resolve_load_target(path)?;
    let title = title_for_source(&target, title);
    // Clear the previous file's position/duration/error before mpv starts the
    // new one, so the UI switches over in one step instead of flashing stale state.
    {
        let slot = session_slot().lock().map_err(|e| e.to_string())?;
        let session = slot
            .as_ref()
            .ok_or_else(|| "The player is not running.".to_string())?;
        session.process.reset_for_load(title, playback);
    }
    send_session_command(json!(["loadfile", target, "replace"]))?;
    // A fresh source always starts playing, even if the previous one was paused.
    let _ = send_session_command(json!(["set_property", "pause", false]));
    Ok(())
}

/// Whether an attached (windowed) session currently owns the video host.
pub fn is_attached() -> bool {
    match session_slot().lock() {
        Ok(mut guard) => match guard.as_mut() {
            Some(session) => session.is_alive() && session.attached,
            None => false,
        },
        Err(_) => false,
    }
}

/// Error reported in the snapshot when mpv exited without being asked to
/// (killed from Task Manager, crash, broken control pipe).
pub const CRASH_ERROR: &str = "Playback stopped unexpectedly.";

/// Turns the last known snapshot into the state shown after the mpv process
/// died on its own: nothing is loaded and the UI shows the error panel while
/// keeping the title/duration context for the fallback actions.
pub fn crashed_snapshot(mut snapshot: PlayerSnapshot) -> PlayerSnapshot {
    snapshot.loaded = false;
    snapshot.paused = true;
    snapshot.buffering = false;
    snapshot.cache_time_ms = None;
    snapshot.eof_reached = false;
    snapshot.path = None;
    snapshot.sid = None;
    snapshot.aid = None;
    snapshot.error = Some(CRASH_ERROR.to_string());
    snapshot
}

/// Snapshot for the player UI. A session whose mpv process died on its own is
/// reported as an error; the dead session itself is torn down on the next
/// load, window close or app exit.
pub fn current_snapshot() -> PlayerSnapshot {
    match session_slot().lock() {
        Ok(mut guard) => match guard.as_mut() {
            Some(session) => {
                if session.is_alive() {
                    session.snapshot()
                } else {
                    crashed_snapshot(session.snapshot())
                }
            }
            None => PlayerSnapshot::default(),
        },
        Err(_) => PlayerSnapshot::default(),
    }
}

/// mpv commands applying the global subtitle style (C5). Colours are sent as
/// `#AARRGGBB` (mpv's colour format). Values are sanitised first, so anything
/// out of range from the UI or an old database is clamped.
pub fn subtitle_style_commands(settings: &crate::models::AppSettings) -> Vec<Value> {
    let mut style = settings.clone();
    style.sanitize_subtitle_style();
    let hex = |color: &str| color.trim_start_matches('#').to_ascii_uppercase();
    let foreground = format!("#FF{}", hex(&style.subtitle_color));
    let outline = format!("#FF{}", hex(&style.subtitle_outline_color));
    let alpha =
        ((style.subtitle_background_opacity as f64 / 100.0 * 255.0).round() as u32).min(255);
    let background = format!("#{:02X}{}", alpha, hex(&style.subtitle_background_color));
    let font = if style.subtitle_font.is_empty() {
        "sans-serif"
    } else {
        style.subtitle_font.as_str()
    };
    vec![
        json!(["set_property", "sub-font", font]),
        json!(["set_property", "sub-font-size", style.subtitle_font_size]),
        json!(["set_property", "sub-color", foreground]),
        json!(["set_property", "sub-border-size", style.subtitle_outline_size]),
        json!(["set_property", "sub-border-color", outline]),
        json!(["set_property", "sub-back-color", background]),
        json!(["set_property", "sub-pos", style.subtitle_position]),
        json!(["set_property", "sub-bold", style.subtitle_bold]),
        json!(["set_property", "sub-italic", style.subtitle_italic]),
        json!(["set_property", "sub-ass-override", style.subtitle_ass_override]),
    ]
}

/// Sorts font family names case-insensitively and drops duplicates / blanks.
fn normalize_font_list(fonts: Vec<String>) -> Vec<String> {
    let mut names: Vec<String> = fonts
        .into_iter()
        .map(|name| name.trim().to_string())
        .filter(|name| !name.is_empty())
        .collect();
    names.sort_by_key(|name| name.to_lowercase());
    names.dedup_by(|a, b| a.eq_ignore_ascii_case(b));
    names
}

/// Installed font families as DirectWrite reports them (the same names mpv's
/// `sub-font` accepts on Windows). Empty list on other platforms / on failure.
#[cfg(windows)]
pub fn list_system_fonts() -> Result<Vec<String>, String> {
    use windows::Win32::Graphics::DirectWrite::{
        DWRITE_FACTORY_TYPE_SHARED, DWriteCreateFactory, IDWriteFactory, IDWriteFontCollection,
    };
    let factory: IDWriteFactory = unsafe { DWriteCreateFactory(DWRITE_FACTORY_TYPE_SHARED) }
        .map_err(|e| format!("Could not start DirectWrite: {e}"))?;
    let mut collection: Option<IDWriteFontCollection> = None;
    unsafe { factory.GetSystemFontCollection(&mut collection, false) }
        .map_err(|e| format!("Could not list installed fonts: {e}"))?;
    let collection = collection.ok_or_else(|| "Could not list installed fonts.".to_string())?;
    let count = unsafe { collection.GetFontFamilyCount() };
    let mut names = Vec::with_capacity(count as usize);
    for index in 0..count {
        let Ok(family) = (unsafe { collection.GetFontFamily(index) }) else {
            continue;
        };
        let Ok(strings) = (unsafe { family.GetFamilyNames() }) else {
            continue;
        };
        let Ok(len) = (unsafe { strings.GetStringLength(0) }) else {
            continue;
        };
        let mut buffer = vec![0u16; len as usize + 1];
        if unsafe { strings.GetString(0, &mut buffer) }.is_err() {
            continue;
        }
        names.push(String::from_utf16_lossy(&buffer[..len as usize]));
    }
    Ok(normalize_font_list(names))
}

#[cfg(not(windows))]
pub fn list_system_fonts() -> Result<Vec<String>, String> {
    Ok(Vec::new())
}

/// Pushes the subtitle style to the running built-in player; no-op when no
/// session is attached (the style is applied again on the next attach / load).
pub fn apply_subtitle_style(settings: &crate::models::AppSettings) {
    if !is_attached() {
        return;
    }
    for command in subtitle_style_commands(settings) {
        let _ = send_session_command(command);
    }
}

pub fn send_session_command(command: Value) -> Result<(), String> {
    // The dead session (if any) is dropped outside the lock: tearing it down
    // waits on mpv and on the UI thread, which must never happen under the lock.
    let dead = {
        let mut slot = session_slot().lock().map_err(|e| e.to_string())?;
        let Some(session) = slot.as_mut() else {
            return Err("The player is not running.".to_string());
        };
        if session.is_alive() {
            session.process.send(command)?;
            None
        } else {
            slot.take()
        }
    };
    if let Some(dead) = dead {
        dead.shutdown();
        return Err("The player is not running.".to_string());
    }
    Ok(())
}

pub fn shutdown_session() {
    // Take the session out and release the lock before quitting mpv / destroying
    // the host window (which may marshal to the UI thread).
    let session = match session_slot().lock() {
        Ok(mut slot) => slot.take(),
        Err(_) => None,
    };
    if let Some(session) = session {
        session.shutdown();
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;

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
        assert_eq!(commands.len(), 10);
        assert_eq!(commands[0], json!(["set_property", "sub-font", "sans-serif"]));
        assert_eq!(commands[1], json!(["set_property", "sub-font-size", 38]));
        assert_eq!(commands[2], json!(["set_property", "sub-color", "#FFFFFFFF"]));
        assert_eq!(commands[3], json!(["set_property", "sub-border-size", 1.65]));
        assert_eq!(commands[4], json!(["set_property", "sub-border-color", "#FF000000"]));
        // 69 % of 255 rounds to 176 (0xB0), a black box.
        assert_eq!(commands[5], json!(["set_property", "sub-back-color", "#B0000000"]));
        assert_eq!(commands[6], json!(["set_property", "sub-pos", 100]));
        assert_eq!(commands[7], json!(["set_property", "sub-bold", false]));
        assert_eq!(commands[8], json!(["set_property", "sub-italic", false]));
        assert_eq!(commands[9], json!(["set_property", "sub-ass-override", "force"]));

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
        assert_eq!(commands[6], json!(["set_property", "sub-pos", 85]));
        assert_eq!(commands[7], json!(["set_property", "sub-bold", true]));
        assert_eq!(commands[8], json!(["set_property", "sub-italic", true]));
        assert_eq!(commands[9], json!(["set_property", "sub-ass-override", "scale"]));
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
        assert_eq!(commands[6], json!(["set_property", "sub-pos", 100]));
        assert_eq!(commands[9], json!(["set_property", "sub-ass-override", "force"]));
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

}
