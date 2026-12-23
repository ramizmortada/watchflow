use serde_json::{json, Value};
use std::fs::{File, OpenOptions};
use std::io::Write;
use std::path::Path;
use std::process::{Child, Command, Stdio};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex};
use std::thread;
use std::time::{Duration, Instant};

use super::snapshot::{apply_event, apply_property, PlayerSnapshot};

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

pub(super) const OBSERVED_PROPERTIES: [&str; 15] = [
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
