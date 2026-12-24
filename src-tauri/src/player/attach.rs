use crate::models;
use crate::AppState;
use std::path::PathBuf;
use tauri::Manager;

fn player_mpv_paths() -> (Option<PathBuf>, PathBuf, Vec<PathBuf>) {
    let bundled_dir = std::env::current_exe()
        .ok()
        .and_then(|p| p.parent().map(|d| d.to_path_buf()));
    let dev = super::dev_mpv_path();
    let installed: Vec<PathBuf> = super::external::detect_video_players()
        .into_iter()
        .map(|p| PathBuf::from(p.path))
        .collect();
    (bundled_dir, dev, installed)
}

/// Remembered built-in player preferences (D4): volume, speed, fullscreen.
pub fn saved_player_prefs(app: &tauri::AppHandle) -> models::PlayerPrefs {
    app.try_state::<AppState>()
        .and_then(|state| state.db.get_player_prefs().ok())
        .unwrap_or_default()
}

/// Pushes the remembered playback speed (D4) to the attached player. Sent
/// before a load so the property event lands before `file-loaded` (and the
/// speed toast's baseline sees the restored value).
pub fn apply_player_speed(prefs: &models::PlayerPrefs) {
    if super::is_attached() {
        let _ = super::send_session_command(serde_json::json!([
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
pub fn attach_player_window(
    app: &tauri::AppHandle,
    window: &tauri::WebviewWindow,
    rect: Option<[i32; 4]>,
) -> Result<super::PlayerSnapshot, String> {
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
    let snapshot = super::attach_session(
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
pub fn apply_player_subtitle_style(app: &tauri::AppHandle) {
    if let Some(state) = app.try_state::<AppState>() {
        if let Ok(settings) = state.db.get_settings() {
            super::apply_subtitle_style(&settings);
        }
    }
}
