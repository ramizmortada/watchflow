//! Built-in video player: mpv process management and IPC.
//!
//! Step A2: locating the bundled mpv binary and probing its version. Later
//! steps add the IPC channel (A3), the player window (A4) and video embedding (A5).

use serde::Serialize;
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

const OBSERVED_PROPERTIES: [&str; 12] = [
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

            Ok(Self {
                hwnd,
                owner_thread: GetCurrentThreadId(),
            })
        }
    }

    pub fn raw(&self) -> isize {
        self.hwnd.0 as isize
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
            .map_err(|e| format!("Failed to position the video host window: {}", e))
        }
    }

    /// Destroys the host window. `DestroyWindow` only works on the owning
    /// thread, so other threads send `WM_CLOSE` instead; `SendMessage` is
    /// marshalled to the owner thread and `DefWindowProc` destroys the window.
    fn destroy(&mut self) {
        use windows::Win32::Foundation::{LPARAM, WPARAM};
        use windows::Win32::System::Threading::GetCurrentThreadId;
        use windows::Win32::UI::WindowsAndMessaging::{DestroyWindow, SendMessageW, WM_CLOSE};
        unsafe {
            if GetCurrentThreadId() == self.owner_thread {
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
        self.process.shutdown();
        if let Some(mut host) = self.host.take() {
            host.destroy();
        }
    }
}

/// Returns the cursor position when it is over the given top-level window.
#[cfg(windows)]
fn cursor_over_window(window_hwnd: isize) -> Option<(i32, i32)> {
    use windows::Win32::Foundation::{HWND, POINT};
    use windows::Win32::UI::WindowsAndMessaging::{
        GetAncestor, GetCursorPos, WindowFromPoint, GA_ROOT,
    };
    unsafe {
        let mut point = POINT::default();
        GetCursorPos(&mut point).ok()?;
        let under = WindowFromPoint(point);
        if under.0.is_null() {
            return None;
        }
        // The cursor is usually over mpv's child window or the webview, so
        // compare the top-level ancestor with the player window.
        let root = GetAncestor(under, GA_ROOT);
        if root == HWND(window_hwnd as *mut core::ffi::c_void) {
            Some((point.x, point.y))
        } else {
            None
        }
    }
}

#[cfg(not(windows))]
fn cursor_over_window(_window_hwnd: isize) -> Option<(i32, i32)> {
    None
}

/// A6: layout B puts the native video host above the webview, so once the
/// chrome hides the webview receives no mouse events over the video. This
/// thread watches the cursor and emits `player://pointer-active` whenever it
/// moves over the player window, so the UI can bring the controls back.
fn spawn_pointer_watcher(app: &tauri::AppHandle, window_hwnd: isize, stop: Arc<AtomicBool>) {
    use tauri::Emitter;
    let app = app.clone();
    let spawned = std::thread::Builder::new()
        .name("player-pointer".to_string())
        .spawn(move || {
            let mut last: Option<(i32, i32)> = None;
            while !stop.load(Ordering::SeqCst) {
                match cursor_over_window(window_hwnd) {
                    Some(pos) => {
                        if last != Some(pos) {
                            last = Some(pos);
                            let _ = app.emit_to("player", "player://pointer-active", ());
                        }
                    }
                    None => last = None,
                }
                thread::sleep(Duration::from_millis(50));
            }
        });
    let _ = spawned;
}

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

    // Creating the host window inside the player window needs the UI thread.
    let host = on_main_thread(app, move || HostWindow::create(parent_hwnd, x, y, width, height))??;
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

    let pointer_stop = Arc::new(AtomicBool::new(false));
    spawn_pointer_watcher(app, parent_hwnd, Arc::clone(&pointer_stop));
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
        // Volume is clamped.
        assert!(build_spawn_args(1, "p", 250).contains(&"--volume=100".to_string()));
    }

    #[test]
    fn sidecar_name_matches_tauri_expectation() {
        assert_eq!(sidecar_file_name(), "mpv-x86_64-pc-windows-msvc.exe");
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
}
