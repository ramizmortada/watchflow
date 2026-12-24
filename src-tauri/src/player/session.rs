use serde_json::{json, Value};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex, OnceLock};

use super::host_window::{on_main_thread, HostWindow};
use super::ipc::{build_idle_args, MpvProcess, OBSERVED_PROPERTIES};
use super::pointer::{
    set_overlay_regions, spawn_pointer_watcher, CURSOR_AUTOHIDE_ALLOWED, CURSOR_HIDDEN,
};
use super::probe::{build_spawn_args, resolve_mpv};
use super::snapshot::{resolve_load_target, title_for_source, PlayerSnapshot};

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
        // outline-and-shadow (mpv's default) only uses sub-back-color for a
        // thin shadow; a background box makes background opacity apply.
        json!(["set_property", "sub-border-style", "background-box"]),
        json!(["set_property", "sub-pos", style.subtitle_position]),
        json!(["set_property", "sub-bold", style.subtitle_bold]),
        json!(["set_property", "sub-italic", style.subtitle_italic]),
        json!(["set_property", "sub-ass-override", style.subtitle_ass_override]),
    ]
}

/// Sorts font family names case-insensitively and drops duplicates / blanks.
pub(super) fn normalize_font_list(fonts: Vec<String>) -> Vec<String> {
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
    super::seek_thumbs::shutdown_thumb_worker();
}
