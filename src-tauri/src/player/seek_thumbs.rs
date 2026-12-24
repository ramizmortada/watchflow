use serde_json::{json, Value};
use std::fs::{File, OpenOptions};
use std::io::{Read, Write};
use std::path::{Path, PathBuf};
use std::process::{Child, Command, Stdio};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Mutex, OnceLock};
use std::thread;
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

use super::external::detect_video_players;
use super::probe::{dev_mpv_path, resolve_mpv};
use super::snapshot::is_stream_url;

static LATEST_REQUEST_SEQ: AtomicU64 = AtomicU64::new(0);
static WORKER_SLOT: OnceLock<Mutex<Option<ThumbWorker>>> = OnceLock::new();

const THUMB_WIDTH: u32 = 240;
const MAX_CACHE_BYTES: u64 = 64 * 1024 * 1024;

fn worker_slot() -> &'static Mutex<Option<ThumbWorker>> {
    WORKER_SLOT.get_or_init(|| Mutex::new(None))
}

#[cfg(target_os = "windows")]
fn hide_console(cmd: &mut Command) {
    use std::os::windows::process::CommandExt;
    cmd.creation_flags(0x08000000); // CREATE_NO_WINDOW
}

#[cfg(not(target_os = "windows"))]
fn hide_console(_cmd: &mut Command) {}

#[cfg(windows)]
fn create_hidden_wid() -> Option<isize> {
    use windows::core::w;
    use windows::Win32::UI::WindowsAndMessaging::{
        CreateWindowExW, WS_EX_NOACTIVATE, WS_EX_TOOLWINDOW, WS_POPUP,
    };
    let hwnd = unsafe {
        CreateWindowExW(
            WS_EX_TOOLWINDOW | WS_EX_NOACTIVATE,
            w!("STATIC"),
            None,
            WS_POPUP,
            -32000,
            -32000,
            1,
            1,
            None,
            None,
            None,
            None,
        )
    }
    .ok()?;
    if hwnd.0.is_null() {
        None
    } else {
        Some(hwnd.0 as isize)
    }
}

#[cfg(not(windows))]
fn create_hidden_wid() -> Option<isize> {
    None
}

#[cfg(windows)]
fn destroy_hidden_wid(wid: Option<isize>) {
    use std::ffi::c_void;
    use windows::Win32::Foundation::HWND;
    use windows::Win32::UI::WindowsAndMessaging::DestroyWindow;
    if let Some(raw) = wid {
        unsafe {
            let _ = DestroyWindow(HWND(raw as *mut c_void));
        }
    }
}

#[cfg(not(windows))]
fn destroy_hidden_wid(_wid: Option<isize>) {}

fn read_available(file: &mut File, buf: &mut [u8]) -> std::io::Result<Option<usize>> {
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

struct ThumbWorker {
    child: Child,
    pipe: File,
    wid: Option<isize>,
    read_buf: String,
    next_id: u64,
    loaded_path: Option<String>,
}

impl ThumbWorker {
    fn spawn() -> Result<Self, String> {
        let bundled_dir = std::env::current_exe()
            .ok()
            .and_then(|p| p.parent().map(|d| d.to_path_buf()));
        let dev = dev_mpv_path();
        let installed: Vec<PathBuf> = detect_video_players()
            .into_iter()
            .map(|p| PathBuf::from(p.path))
            .collect();
        let (mpv_path, _) = resolve_mpv(bundled_dir.as_deref(), Some(&dev), &installed)
            .ok_or_else(|| "mpv binary not found".to_string())?;

        static COUNTER: AtomicU64 = AtomicU64::new(1);
        let pipe_name = format!(
            "watchflow-thumb-{}-{}",
            std::process::id(),
            COUNTER.fetch_add(1, Ordering::SeqCst)
        );
        let pipe_path = format!(r"\\.\pipe\{}", pipe_name);

        let wid = create_hidden_wid();
        let mut args = vec![
            "--no-config".to_string(),
            "--no-terminal".to_string(),
            "--really-quiet".to_string(),
            "--idle=yes".to_string(),
            "--pause=yes".to_string(),
            "--keep-open=always".to_string(),
            "--no-audio".to_string(),
            "--no-sub".to_string(),
            "--no-osc".to_string(),
            "--no-input-default-bindings".to_string(),
            "--hwdec=no".to_string(),
            "--vd-lavc-fast".to_string(),
            "--hr-seek=no".to_string(),
            "--vo=gpu".to_string(),
            format!("--vf=scale={}:-2", THUMB_WIDTH),
            "--screenshot-format=jpg".to_string(),
            "--screenshot-jpeg-quality=80".to_string(),
            format!("--input-ipc-server={}", pipe_path),
        ];
        if let Some(w) = wid {
            args.push(format!("--wid={}", w));
        } else {
            args.push("--force-window=no".to_string());
        }

        let mut cmd = Command::new(&mpv_path);
        cmd.args(&args)
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::null());
        hide_console(&mut cmd);

        let mut child = cmd
            .spawn()
            .map_err(|e| format!("Failed to start thumb mpv: {}", e))?;

        let deadline = Instant::now() + Duration::from_secs(4);
        let pipe = loop {
            match OpenOptions::new().read(true).write(true).open(&pipe_path) {
                Ok(f) => break f,
                Err(err) => {
                    if let Ok(Some(status)) = child.try_wait() {
                        destroy_hidden_wid(wid);
                        return Err(format!("thumb mpv exited early ({})", status));
                    }
                    if Instant::now() >= deadline {
                        let _ = child.kill();
                        let _ = child.wait();
                        destroy_hidden_wid(wid);
                        return Err(format!("Timed out connecting to thumb mpv: {}", err));
                    }
                    thread::sleep(Duration::from_millis(15));
                }
            }
        };

        Ok(Self {
            child,
            pipe,
            wid,
            read_buf: String::new(),
            next_id: 1,
            loaded_path: None,
        })
    }

    fn is_alive(&mut self) -> bool {
        matches!(self.child.try_wait(), Ok(None))
    }

    fn send_and_wait(
        &mut self,
        command: Value,
        wait_event: Option<&str>,
        timeout: Duration,
    ) -> Result<(), String> {
        let req_id = self.next_id;
        self.next_id += 1;

        let line = json!({
            "command": command,
            "request_id": req_id
        })
        .to_string()
            + "\n";
        self.pipe
            .write_all(line.as_bytes())
            .map_err(|e| e.to_string())?;
        self.pipe.flush().map_err(|e| e.to_string())?;

        let mut got_reply = false;
        let mut got_event = wait_event.is_none();
        let deadline = Instant::now() + timeout;
        let mut chunk = [0u8; 4096];

        while !(got_reply && got_event) {
            if Instant::now() >= deadline {
                return Err("Timed out waiting for thumb mpv".to_string());
            }

            match read_available(&mut self.pipe, &mut chunk) {
                Ok(Some(0)) => return Err("thumb mpv pipe closed".to_string()),
                Ok(Some(n)) => {
                    self.read_buf.push_str(&String::from_utf8_lossy(&chunk[..n]));
                    while let Some(pos) = self.read_buf.find('\n') {
                        let raw_line = self.read_buf[..pos].trim().to_string();
                        self.read_buf.drain(..=pos);
                        if raw_line.is_empty() {
                            continue;
                        }
                        if let Ok(msg) = serde_json::from_str::<Value>(&raw_line) {
                            if msg.get("request_id").and_then(|v| v.as_u64()) == Some(req_id) {
                                let err = msg
                                    .get("error")
                                    .and_then(|v| v.as_str())
                                    .unwrap_or("unknown");
                                if err != "success" {
                                    return Err(format!("thumb mpv error: {}", err));
                                }
                                got_reply = true;
                            }
                            if let Some(target_evt) = wait_event {
                                if msg.get("event").and_then(|v| v.as_str()) == Some(target_evt) {
                                    got_event = true;
                                }
                            }
                        }
                    }
                }
                Ok(None) => thread::sleep(Duration::from_millis(2)),
                Err(e) => return Err(e.to_string()),
            }
        }

        Ok(())
    }

    fn ensure_loaded(&mut self, path: &str) -> Result<(), String> {
        if self.loaded_path.as_deref() == Some(path) {
            return Ok(());
        }
        self.send_and_wait(
            json!(["loadfile", path, "replace"]),
            Some("file-loaded"),
            Duration::from_secs(4),
        )?;
        self.loaded_path = Some(path.to_string());
        Ok(())
    }

    fn capture_at(&mut self, seek_ms: u64, dest: &Path) -> Result<(), String> {
        let sec = seek_ms as f64 / 1000.0;
        self.send_and_wait(
            json!(["seek", sec, "absolute+keyframes"]),
            Some("playback-restart"),
            Duration::from_millis(1500),
        )?;
        self.send_and_wait(
            json!(["screenshot-to-file", dest.to_string_lossy(), "video"]),
            None,
            Duration::from_millis(1500),
        )?;
        Ok(())
    }
}

impl Drop for ThumbWorker {
    fn drop(&mut self) {
        let _ = self.pipe.write_all(b"{\"command\":[\"quit\"]}\n");
        let _ = self.pipe.flush();
        let _ = self.child.kill();
        let _ = self.child.wait();
        destroy_hidden_wid(self.wid);
    }
}

pub fn shutdown_thumb_worker() {
    if let Ok(mut slot) = worker_slot().lock() {
        *slot = None;
    }
}

pub fn bucket_step_ms(duration_ms: u64) -> u64 {
    if duration_ms <= 300_000 {
        1_000
    } else if duration_ms <= 1_800_000 {
        2_000
    } else if duration_ms <= 7_200_000 {
        4_000
    } else {
        6_000
    }
}

pub fn quantize_ms(position_ms: u64, duration_ms: u64) -> u64 {
    let step = bucket_step_ms(duration_ms);
    let clamped = if duration_ms > 0 {
        position_ms.min(duration_ms.saturating_sub(250))
    } else {
        position_ms
    };
    (clamped / step) * step
}

fn fnv1a_64(bytes: &[u8]) -> u64 {
    let mut hash: u64 = 0xcbf29ce484222325;
    for &b in bytes {
        hash ^= b as u64;
        hash = hash.wrapping_mul(0x100000001b3);
    }
    hash
}

fn file_cache_key(path: &Path) -> Option<String> {
    let meta = std::fs::metadata(path).ok()?;
    if !meta.is_file() {
        return None;
    }
    let len = meta.len();
    let mtime = meta
        .modified()
        .ok()
        .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
        .map(|d| d.as_secs())
        .unwrap_or(0);
    let norm = path.to_string_lossy().to_lowercase();
    let input = format!("v4|{}|{}|{}", norm, len, mtime);
    Some(format!("{:016x}", fnv1a_64(input.as_bytes())))
}

fn prune_cache_if_needed(root: &Path) {
    let Ok(dirs) = std::fs::read_dir(root) else {
        return;
    };
    let mut entries: Vec<(PathBuf, u64, SystemTime)> = Vec::new();
    let mut total_bytes: u64 = 0;

    for dir_entry in dirs.flatten() {
        let dir_path = dir_entry.path();
        if !dir_path.is_dir() {
            continue;
        }
        let Ok(files) = std::fs::read_dir(&dir_path) else {
            continue;
        };
        let mut dir_bytes = 0u64;
        let mut latest_mtime = UNIX_EPOCH;
        for f in files.flatten() {
            if let Ok(meta) = f.metadata() {
                if meta.is_file() {
                    dir_bytes += meta.len();
                    if let Ok(mt) = meta.modified() {
                        if mt > latest_mtime {
                            latest_mtime = mt;
                        }
                    }
                }
            }
        }
        total_bytes += dir_bytes;
        entries.push((dir_path, dir_bytes, latest_mtime));
    }

    if total_bytes <= MAX_CACHE_BYTES {
        return;
    }

    entries.sort_by_key(|(_, _, mt)| *mt);
    for (dir_path, bytes, _) in entries {
        if total_bytes <= MAX_CACHE_BYTES * 3 / 4 {
            break;
        }
        if std::fs::remove_dir_all(&dir_path).is_ok() {
            total_bytes = total_bytes.saturating_sub(bytes);
        }
    }
}

/// Returns a cached (or newly captured via persistent headless mpv) JPEG
/// thumbnail path for `path` at `position_ms`.
pub async fn get_seek_thumbnail(
    cache_dir: &Path,
    path: String,
    position_ms: u64,
    duration_ms: u64,
) -> Result<Option<PathBuf>, String> {
    if is_stream_url(&path) || path.trim().is_empty() || duration_ms == 0 {
        return Ok(None);
    }

    let file_path = PathBuf::from(&path);
    let Some(key) = file_cache_key(&file_path) else {
        return Ok(None);
    };

    let bucket_ms = quantize_ms(position_ms, duration_ms);
    let root = cache_dir.join("seek-thumbs");
    let thumb_dir = root.join(&key);
    let dest = thumb_dir.join(format!("{}.jpg", bucket_ms));

    if std::fs::metadata(&dest).map(|m| m.len() > 0).unwrap_or(false) {
        return Ok(Some(dest));
    }

    let my_seq = LATEST_REQUEST_SEQ.fetch_add(1, Ordering::SeqCst) + 1;

    tokio::task::spawn_blocking(move || {
        if LATEST_REQUEST_SEQ.load(Ordering::SeqCst) != my_seq {
            return Ok(None);
        }

        let mut slot = worker_slot().lock().map_err(|e| e.to_string())?;
        if LATEST_REQUEST_SEQ.load(Ordering::SeqCst) != my_seq {
            return Ok(None);
        }

        if std::fs::metadata(&dest).map(|m| m.len() > 0).unwrap_or(false) {
            return Ok(Some(dest));
        }

        let first_for_file = !thumb_dir.exists();
        std::fs::create_dir_all(&thumb_dir).map_err(|e| e.to_string())?;
        if first_for_file {
            prune_cache_if_needed(&root);
        }

        let need_spawn = match slot.as_mut() {
            Some(w) => !w.is_alive(),
            None => true,
        };
        if need_spawn {
            *slot = Some(ThumbWorker::spawn()?);
        }

        let worker = slot.as_mut().expect("worker spawned");
        let res = worker
            .ensure_loaded(&path)
            .and_then(|_| worker.capture_at(bucket_ms, &dest));

        if res.is_err() {
            // Reset broken worker so the next hover can recover cleanly.
            *slot = None;
            return Ok(None);
        }

        if std::fs::metadata(&dest).map(|m| m.len() > 0).unwrap_or(false) {
            Ok(Some(dest))
        } else {
            Ok(None)
        }
    })
    .await
    .map_err(|e| e.to_string())?
}
