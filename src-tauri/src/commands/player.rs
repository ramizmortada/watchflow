use super::player_window::{PLAYER_WINDOW_LABEL};
use crate::AppState;
use crate::models;
use crate::player;
use crate::player::DetectedPlayer;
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
    let installed: Vec<PathBuf> = player::detect_video_players()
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
    let installed: Vec<PathBuf> = player::detect_video_players()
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
    player::attach_player_window(&app, &window, rect)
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
            player::attach_player_window(&app, &window, None)?;
        }
    }
    // Re-apply the subtitle style and remembered speed before each load so a
    // session created outside `attach_player_window` (e.g. idle session) also
    // gets them.
    player::apply_player_subtitle_style(&app);
    player::apply_player_speed(&player::saved_player_prefs(&app));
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
        return player::spawn_player_with_optional_sub(configured, target, None);
    }
    if player::is_stream_url(target) {
        for candidate in player::detect_video_players() {
            if PathBuf::from(&candidate.path).exists() {
                return player::spawn_player_with_optional_sub(&candidate.path, target, None);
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

#[tauri::command]
pub(crate) fn detect_video_players() -> Vec<DetectedPlayer> {
    player::detect_video_players()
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

/// Captures (or returns from cache) a scaled JPEG thumbnail for `path` near
/// `position_ms` using the persistent headless mpv worker.
#[tauri::command]
pub(crate) async fn player_seek_thumbnail(
    app: tauri::AppHandle,
    state: State<'_, AppState>,
    path: String,
    position_ms: u64,
    duration_ms: u64,
) -> Result<Option<String>, String> {
    let Some(dest) = player::get_seek_thumbnail(&state.cache_dir, path, position_ms, duration_ms).await? else {
        return Ok(None);
    };
    let _ = app.asset_protocol_scope().allow_file(&dest);
    Ok(Some(dest.to_string_lossy().to_string()))
}
