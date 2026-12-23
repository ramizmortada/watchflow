use super::player_window::{PLAYER_WINDOW_LABEL};
use crate::AppState;
use crate::models;
use crate::player;
use tauri::State;
use tauri::Manager;
use std::path::{PathBuf};
use std::process::Command;

#[tauri::command]
pub(crate) fn player_probe() -> player::PlayerProbe {
    let bundled_dir = std::env::current_exe()
        .ok()
        .and_then(|p| p.parent().map(|d| d.to_path_buf()));
    let dev = player::dev_mpv_path();
    let installed: Vec<PathBuf> = detect_video_players()
        .into_iter()
        .map(|p| PathBuf::from(p.path))
        .collect();
    player::probe(bundled_dir.as_deref(), Some(&dev), &installed)
}

#[tauri::command]
pub(crate) fn player_ensure() -> Result<player::PlayerSnapshot, String> {
    let bundled_dir = std::env::current_exe()
        .ok()
        .and_then(|p| p.parent().map(|d| d.to_path_buf()));
    let dev = player::dev_mpv_path();
    let installed: Vec<PathBuf> = detect_video_players()
        .into_iter()
        .map(|p| PathBuf::from(p.path))
        .collect();
    player::ensure_idle_session(bundled_dir.as_deref(), Some(&dev), &installed)
}

#[tauri::command]
pub(crate) fn player_get_state() -> player::PlayerSnapshot {
    player::current_snapshot()
}

#[tauri::command]
pub(crate) fn player_command(command: serde_json::Value) -> Result<(), String> {
    player::send_session_command(command)
}

#[tauri::command]
pub(crate) fn player_shutdown() {
    player::shutdown_session();
}

fn player_mpv_paths() -> (Option<PathBuf>, PathBuf, Vec<PathBuf>) {
    let bundled_dir = std::env::current_exe()
        .ok()
        .and_then(|p| p.parent().map(|d| d.to_path_buf()));
    let dev = player::dev_mpv_path();
    let installed: Vec<PathBuf> = detect_video_players()
        .into_iter()
        .map(|p| PathBuf::from(p.path))
        .collect();
    (bundled_dir, dev, installed)
}

/// Remembered built-in player preferences (D4): volume, speed, fullscreen.
pub(super) fn saved_player_prefs(app: &tauri::AppHandle) -> models::PlayerPrefs {
    app.try_state::<AppState>()
        .and_then(|state| state.db.get_player_prefs().ok())
        .unwrap_or_default()
}

/// Pushes the remembered playback speed (D4) to the attached player. Sent
/// before a load so the property event lands before `file-loaded` (and the
/// speed toast's baseline sees the restored value).
fn apply_player_speed(prefs: &models::PlayerPrefs) {
    if player::is_attached() {
        let _ = player::send_session_command(serde_json::json!([
            "set_property",
            "speed",
            prefs.speed
        ]));
    }
}

/// Creates the video host window inside `window` and starts mpv attached to it
/// (returns the live snapshot when a session is already attached). `rect` is
/// the stage rectangle `[x, y, width, height]` in physical pixels relative to
/// the player's client area; `None` fills the client area until the React
/// stage reports its own rectangle.
pub(super) fn attach_player_window(
    app: &tauri::AppHandle,
    window: &tauri::WebviewWindow,
    rect: Option<[i32; 4]>,
) -> Result<player::PlayerSnapshot, String> {
    #[cfg(windows)]
    let (parent_hwnd, x, y, width, height) = {
        let hwnd = window.hwnd().map_err(|e| e.to_string())?.0 as isize;
        match rect {
            Some([x, y, width, height]) => (hwnd, x, y, width.max(1), height.max(1)),
            None => {
                let size = window.inner_size().map_err(|e| e.to_string())?;
                (
                    hwnd,
                    0,
                    0,
                    (size.width as i32).max(1),
                    (size.height as i32).max(1),
                )
            }
        }
    };
    #[cfg(not(windows))]
    let (parent_hwnd, x, y, width, height) = (0isize, 0i32, 0i32, 0i32, 0i32);
    let (bundled, dev, installed) = player_mpv_paths();
    let prefs = saved_player_prefs(app);
    let snapshot = player::attach_session(
        app,
        parent_hwnd,
        x,
        y,
        width,
        height,
        bundled.as_deref(),
        Some(&dev),
        &installed,
        prefs.volume,
    )?;
    apply_player_subtitle_style(app);
    apply_player_speed(&prefs);
    Ok(snapshot)
}

/// Pushes the saved subtitle style (C5) to the attached built-in player.
/// No-op when no session is attached; safe to call on every attach and load.
fn apply_player_subtitle_style(app: &tauri::AppHandle) {
    if let Some(state) = app.try_state::<AppState>() {
        if let Ok(settings) = state.db.get_settings() {
            player::apply_subtitle_style(&settings);
        }
    }
}

/// Creates the video host window inside the player window and starts mpv
/// attached to it (no-op if already attached). `rect` is the stage rectangle
/// `[x, y, width, height]` in physical pixels relative to the player's client
/// area; when omitted the host fills the client area. Returns the initial snapshot.
#[tauri::command]
pub(crate) async fn player_attach(
    app: tauri::AppHandle,
    rect: Option<[i32; 4]>,
) -> Result<player::PlayerSnapshot, String> {
    let window = app
        .get_webview_window(PLAYER_WINDOW_LABEL)
        .ok_or_else(|| "The player window is not open.".to_string())?;
    attach_player_window(&app, &window, rect)
}

/// Video rectangle in physical pixels relative to the player window's client area.
#[tauri::command]
pub(crate) async fn player_set_video_rect(
    app: tauri::AppHandle,
    x: i32,
    y: i32,
    width: i32,
    height: i32,
) -> Result<(), String> {
    player::set_video_rect(&app, x, y, width, height)
}

/// Clickable / blocking rectangles of the bottom-right overlay cards drawn
/// over the video, in physical pixels relative to the video host's top-left.
#[tauri::command]
pub(crate) fn player_set_overlay_regions(regions: Vec<player::OverlayRegion>) {
    player::set_overlay_regions(regions);
}

/// Loads a local video file or an http(s) stream URL into the attached mpv,
/// replacing the current one. `title` is shown in the player header (derived
/// from the path / URL when omitted). `meta` is the library context used by
/// the player window for resume points and completion tracking (`None` for
/// untracked files / streams). When the player window is open but its mpv
/// process is gone (crash / killed), a fresh session is attached to the same
/// window first so the incoming load recovers playback.
#[tauri::command]
pub(crate) async fn player_load(
    app: tauri::AppHandle,
    path: String,
    title: Option<String>,
    meta: Option<models::PlaybackMeta>,
) -> Result<(), String> {
    if !player::is_attached() {
        if let Some(window) = app.get_webview_window(PLAYER_WINDOW_LABEL) {
            attach_player_window(&app, &window, None)?;
        }
    }
    // Re-apply the subtitle style and remembered speed before each load so a
    // session created outside `attach_player_window` (e.g. idle session) also
    // gets them.
    apply_player_subtitle_style(&app);
    apply_player_speed(&saved_player_prefs(&app));
    player::load_file(&path, title.as_deref(), meta)
}

/// Brings the main Watchflow window to the front (used by the player's
/// "Log entry" button so the composer opens where the user can see it).
#[tauri::command]
pub(crate) async fn focus_main_window(app: tauri::AppHandle) -> Result<(), String> {
    if let Some(window) = app.get_webview_window("main") {
        let _ = window.unminimize();
        let _ = window.show();
        let _ = window.set_focus();
    }
    Ok(())
}

/// Whether the player window is open and its video host + mpv are attached.
#[tauri::command]
pub(crate) fn player_is_attached() -> bool {
    player::is_attached()
}

/// Opens a file or stream URL in the user's chosen external player (or the
/// Windows default), without touching the library. Used by the built-in
/// player's error fallback. HTTP URLs try detected media players first, since
/// the Windows default handler for a URL would be a browser.
#[tauri::command]
pub(crate) fn player_open_external(state: State<AppState>, file_path: String) -> Result<(), String> {
    let settings = state.db.get_settings()?;
    let target = file_path.trim();
    if target.is_empty() {
        return Err("There is nothing to open.".to_string());
    }
    let configured = settings.player_path.trim();
    if !configured.is_empty() && PathBuf::from(configured).exists() {
        return spawn_player_with_optional_sub(configured, target, None);
    }
    if player::is_stream_url(target) {
        for candidate in detect_video_players() {
            if PathBuf::from(&candidate.path).exists() {
                return spawn_player_with_optional_sub(&candidate.path, target, None);
            }
        }
    }
    #[cfg(target_os = "windows")]
    {
        Command::new("cmd")
            .args(["/C", "start", "", target])
            .spawn()
            .map_err(|e| format!("Failed to open in the default app: {}", e))?;
        Ok(())
    }
    #[cfg(not(target_os = "windows"))]
    {
        Err("No external player is configured.".to_string())
    }
}

#[derive(serde::Serialize)]
pub(crate) struct DetectedPlayer {
    pub(crate) name: String,
    pub(crate) path: String,
}

#[cfg(windows)]
fn detect_registry_video_player() -> Option<DetectedPlayer> {
    use windows::core::PCWSTR;
    use windows::Win32::System::Registry::{
        RegCloseKey, RegOpenKeyExW, RegQueryValueExW, HKEY, HKEY_CLASSES_ROOT, HKEY_CURRENT_USER,
        KEY_READ, REG_SZ, REG_VALUE_TYPE,
    };

    fn read_reg_sz(root: HKEY, subkey: &str, value_name: Option<&str>) -> Option<String> {
        let sub_w: Vec<u16> = subkey.encode_utf16().chain(std::iter::once(0)).collect();
        let val_w: Vec<u16> = value_name
            .unwrap_or("")
            .encode_utf16()
            .chain(std::iter::once(0))
            .collect();
        unsafe {
            let mut hkey = HKEY::default();
            if RegOpenKeyExW(root, PCWSTR(sub_w.as_ptr()), 0, KEY_READ, &mut hkey).is_err() {
                return None;
            }
            let mut dtype = REG_VALUE_TYPE::default();
            let mut buf_bytes = vec![0u8; 1024];
            let mut cb_data = buf_bytes.len() as u32;
            let val_ptr = if value_name.is_some() {
                PCWSTR(val_w.as_ptr())
            } else {
                PCWSTR::null()
            };
            let ok = RegQueryValueExW(
                hkey,
                val_ptr,
                None,
                Some(&mut dtype),
                Some(buf_bytes.as_mut_ptr()),
                Some(&mut cb_data),
            )
            .is_ok();
            let _ = RegCloseKey(hkey);
            if !ok || dtype != REG_SZ || cb_data < 2 {
                return None;
            }
            let u16_slice = std::slice::from_raw_parts(
                buf_bytes.as_ptr() as *const u16,
                (cb_data as usize) / 2,
            );
            let s = String::from_utf16_lossy(u16_slice)
                .trim_end_matches('\0')
                .trim()
                .to_string();
            if s.is_empty() { None } else { Some(s) }
        }
    }

    for ext in [".mp4", ".mkv"] {
        let choice_key = format!(
            "Software\\Microsoft\\Windows\\CurrentVersion\\Explorer\\FileExts\\{}\\UserChoice",
            ext
        );
        let Some(prog_id) = read_reg_sz(HKEY_CURRENT_USER, &choice_key, Some("ProgId")) else {
            continue;
        };
        let cmd_key = format!("{}\\shell\\open\\command", prog_id);
        let Some(cmd) = read_reg_sz(HKEY_CLASSES_ROOT, &cmd_key, None) else {
            continue;
        };
        let exe = if let Some(rest) = cmd.strip_prefix('"') {
            rest.split('"').next().unwrap_or("").trim().to_string()
        } else {
            cmd.split_whitespace().next().unwrap_or("").trim().to_string()
        };
        if !exe.is_empty()
            && exe.to_lowercase().ends_with(".exe")
            && !exe.to_lowercase().contains("rundll32")
            && PathBuf::from(&exe).exists()
        {
            let name = PathBuf::from(&exe)
                .file_stem()
                .and_then(|s| s.to_str())
                .unwrap_or("Default Player")
                .to_string();
            return Some(DetectedPlayer { name, path: exe });
        }
    }
    None
}

#[tauri::command]
pub(crate) fn detect_video_players() -> Vec<DetectedPlayer> {
    let mut found = Vec::new();
    let mut seen_paths = std::collections::HashSet::new();

    #[cfg(windows)]
    if let Some(reg_player) = detect_registry_video_player() {
        seen_paths.insert(reg_player.path.to_lowercase());
        found.push(reg_player);
    }

    let mut candidates: Vec<(&str, PathBuf)> = Vec::new();
    for drive in ["C:", "D:"] {
        candidates.push(("PotPlayer (64-bit)", PathBuf::from(format!(r"{}\Program Files\DAUM\PotPlayer\PotPlayerMini64.exe", drive))));
        candidates.push(("PotPlayer (64-bit)", PathBuf::from(format!(r"{}\Program Files\PotPlayer\PotPlayerMini64.exe", drive))));
        candidates.push(("PotPlayer (32-bit)", PathBuf::from(format!(r"{}\Program Files (x86)\DAUM\PotPlayer\PotPlayerMini.exe", drive))));
        candidates.push(("PotPlayer (32-bit)", PathBuf::from(format!(r"{}\Program Files (x86)\PotPlayer\PotPlayerMini.exe", drive))));
        candidates.push(("VLC Media Player", PathBuf::from(format!(r"{}\Program Files\VideoLAN\VLC\vlc.exe", drive))));
        candidates.push(("VLC Media Player (32-bit)", PathBuf::from(format!(r"{}\Program Files (x86)\VideoLAN\VLC\vlc.exe", drive))));
        candidates.push(("mpv", PathBuf::from(format!(r"{}\Program Files\mpv\mpv.exe", drive))));
        candidates.push(("MPC-HC", PathBuf::from(format!(r"{}\Program Files\MPC-HC\mpc-hc64.exe", drive))));
        candidates.push(("MPC-HC (K-Lite)", PathBuf::from(format!(r"{}\Program Files\K-Lite Codec Pack\MPC-HC64\mpc-hc64.exe", drive))));
        candidates.push(("MPC-BE", PathBuf::from(format!(r"{}\Program Files\MPC-BE x64\mpc-be64.exe", drive))));
    }

    if let Ok(local_app_data) = std::env::var("LOCALAPPDATA") {
        let base = PathBuf::from(local_app_data);
        candidates.push(("mpv", base.join(r"Programs\mpv\mpv.exe")));
        candidates.push(("PotPlayer", base.join(r"Programs\PotPlayer\PotPlayerMini64.exe")));
    }

    for (name, path) in candidates {
        if path.exists() {
            let p_str = path.to_string_lossy().to_string();
            if seen_paths.insert(p_str.to_lowercase()) {
                found.push(DetectedPlayer {
                    name: name.to_string(),
                    path: p_str,
                });
            }
        }
    }
    found
}

pub(super) fn spawn_player_with_optional_sub(
    player_exe: &str,
    stream_url: &str,
    sub_path: Option<&str>,
) -> Result<(), String> {
    let mut cmd = Command::new(player_exe);
    cmd.arg(stream_url);
    if let Some(sub) = sub_path {
        let exe_lc = player_exe.to_lowercase();
        if exe_lc.contains("potplayer") {
            cmd.arg(format!("/sub={}", sub));
        } else if exe_lc.contains("mpc-") {
            cmd.arg("/sub").arg(sub);
        } else if exe_lc.contains("vlc") || exe_lc.contains("mpv") {
            cmd.arg(format!("--sub-file={}", sub));
        }
    }
    cmd.spawn()
        .map_err(|e| format!("Failed to launch player '{}': {}", player_exe, e))?;
    Ok(())
}

/// Built-in player preferences remembered across sessions (D4): volume,
/// playback speed and fullscreen.
#[tauri::command]
pub(crate) fn player_prefs_get(state: State<AppState>) -> Result<models::PlayerPrefs, String> {
    state.db.get_player_prefs()
}

/// Updates any subset of the remembered player preferences (D4). Omitted
/// fields keep their stored value; the result is clamped and sanitised.
#[tauri::command]
pub(crate) fn player_prefs_set(
    state: State<AppState>,
    volume: Option<u8>,
    speed: Option<f64>,
    fullscreen: Option<bool>,
) -> Result<(), String> {
    let mut prefs = state.db.get_player_prefs()?;
    if let Some(volume) = volume {
        prefs.volume = volume;
    }
    if let Some(speed) = speed {
        prefs.speed = speed;
    }
    if let Some(fullscreen) = fullscreen {
        prefs.fullscreen = fullscreen;
    }
    state.db.set_player_prefs(&prefs)
}

/// Last-used audio / subtitle track of the playable loaded in the built-in
/// player (D4). Keyed like the subtitle delay: local video path, or the
/// torrent's file / stream hash.
#[tauri::command]
pub(crate) fn player_track_prefs_get(
    state: State<AppState>,
    path: Option<String>,
    meta: Option<models::PlaybackMeta>,
) -> Result<models::TrackPrefs, String> {
    match player::playable_file_key(path.as_deref(), meta.as_ref()) {
        Some(key) => state.db.get_track_prefs(&key),
        None => Ok(models::TrackPrefs::default()),
    }
}

/// Remembers one track choice (`kind` = "audio" | "sub") for the playable in
/// the built-in player (D4). `value` is the track signature, "off" for
/// subtitles disabled, or null to forget it.
#[tauri::command]
pub(crate) fn player_track_pref_set(
    state: State<AppState>,
    path: Option<String>,
    meta: Option<models::PlaybackMeta>,
    kind: String,
    value: Option<String>,
) -> Result<(), String> {
    match player::playable_file_key(path.as_deref(), meta.as_ref()) {
        Some(key) => state.db.set_track_pref(&key, &kind, value.as_deref()),
        None => Ok(()),
    }
}
