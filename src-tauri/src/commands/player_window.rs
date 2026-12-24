use crate::AppState;
use crate::player;
use tauri::State;
use tauri::Manager;
use std::path::{PathBuf};
use std::process::Command;

pub(crate) const PLAYER_WINDOW_LABEL: &str = "player";

/// Serializes player-window creation/focus so two rapid Play clicks cannot
/// race to build two windows with the same label (or attach twice).
static PLAYER_WINDOW_LOCK: std::sync::Mutex<()> = std::sync::Mutex::new(());

/// Normal player-window metrics (also used when leaving the mini player).
const NORMAL_MIN_WIDTH: f64 = 720.0;

const NORMAL_MIN_HEIGHT: f64 = 420.0;

/// Mini player (D4): a small always-on-top mode of the same player window
/// (same mpv session, so playback never hiccups): 400×225 video plus a 36 px
/// hover bar, which is the same height as the React `bottom-9` bar.
const MINI_WIDTH: f64 = 400.0;

const MINI_VIDEO_HEIGHT: f64 = 225.0;

const MINI_BAR_HEIGHT: f64 = 36.0;

/// Window geometry saved when entering the mini player, restored on exit.
pub(crate) struct MiniRestore {
    position: Option<tauri::PhysicalPosition<i32>>,
    size: Option<tauri::PhysicalSize<u32>>,
    maximized: bool,
    fullscreen: bool,
}

pub(crate) static MINI_RESTORE: std::sync::Mutex<Option<MiniRestore>> = std::sync::Mutex::new(None);

pub(crate) fn clear_mini_restore() {
    if let Ok(mut guard) = MINI_RESTORE.lock() {
        *guard = None;
    }
}

/// Round 5: two owned transparent top-level windows that draw the player's
/// header and footer above the native video host in fullscreen (Layout B puts
/// the mpv host above the player webview, so DOM chrome cannot overlap it).
const CHROME_HEADER_LABEL: &str = "player-chrome-header";

const CHROME_FOOTER_LABEL: &str = "player-chrome-footer";

const CHROME_SEEK_PREVIEW_LABEL: &str = "player-seek-preview";

/// Position / size of a chrome overlay window in physical pixels, relative to
/// the player window's top-left.
#[derive(Debug, Clone, serde::Deserialize)]
pub struct ChromeRect {
    x: f64,
    y: f64,
    width: f64,
    height: f64,
}

/// Registers the live chrome overlay HWNDs with the player pointer watcher so
/// hovering the bars counts as over the player window (never as the video).
fn sync_chrome_hwnds(app: &tauri::AppHandle) {
    let mut hwnds = Vec::new();
    #[cfg(windows)]
    for label in [CHROME_HEADER_LABEL, CHROME_FOOTER_LABEL, CHROME_SEEK_PREVIEW_LABEL] {
        if let Some(window) = app.get_webview_window(label) {
            if let Ok(hwnd) = window.hwnd() {
                if !hwnd.0.is_null() {
                    hwnds.push(hwnd.0 as isize);
                }
            }
        }
    }
    #[cfg(not(windows))]
    let _ = app;
    player::set_chrome_hwnds(hwnds);
}

/// Gets (or lazily builds) one of the transparent chrome overlay windows,
/// owned by the player window.
async fn chrome_window(
    app: &tauri::AppHandle,
    label: &str,
    player: &tauri::WebviewWindow,
) -> Result<tauri::WebviewWindow, String> {
    if let Some(existing) = app.get_webview_window(label) {
        return Ok(existing);
    }
    tauri::WebviewWindowBuilder::new(app, label, tauri::WebviewUrl::App("index.html".into()))
        .title("Watchflow Player")
        .decorations(false)
        .transparent(true)
        .shadow(false)
        .skip_taskbar(true)
        .resizable(false)
        .focusable(false)
        .always_on_top(true)
        .visible(false)
        .parent(player)
        .map_err(|e| format!("Failed to attach the player chrome window: {}", e))?
        .build()
        .map_err(|e| format!("Failed to create the player chrome window: {}", e))
}

/// Destroys the chrome overlay windows (player closed or switched to mini).
pub(crate) fn destroy_player_chrome(app: &tauri::AppHandle) {
    for label in [CHROME_HEADER_LABEL, CHROME_FOOTER_LABEL, CHROME_SEEK_PREVIEW_LABEL] {
        if let Some(window) = app.get_webview_window(label) {
            let _ = window.destroy();
        }
    }
    player::set_chrome_hwnds(Vec::new());
}

#[derive(Debug, Clone, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SeekPreviewPlacement {
    pub anchor_x_css: f64,
    pub anchor_y_css: f64,
    pub width_css: f64,
    pub height_css: f64,
}

/// Shows or hides the owned seek-bar thumbnail preview popup above the
/// hovered position, clamped horizontally to the player window.
#[tauri::command]
pub(crate) async fn player_seek_preview_set(
    app: tauri::AppHandle,
    caller: tauri::WebviewWindow,
    placement: Option<SeekPreviewPlacement>,
) -> Result<(), String> {
    let Some(player) = app.get_webview_window(PLAYER_WINDOW_LABEL) else {
        return Ok(());
    };
    let Some(placement) = placement else {
        if let Some(preview) = app.get_webview_window(CHROME_SEEK_PREVIEW_LABEL) {
            let _ = preview.hide();
        }
        return Ok(());
    };

    let preview = chrome_window(&app, CHROME_SEEK_PREVIEW_LABEL, &player).await?;
    sync_chrome_hwnds(&app);

    let scale = caller.scale_factor().unwrap_or(1.0);
    let caller_origin = caller.inner_position().map_err(|e| e.to_string())?;
    let player_origin = player.inner_position().map_err(|e| e.to_string())?;
    let player_size = player.inner_size().map_err(|e| e.to_string())?;

    let width = (placement.width_css * scale).max(1.0).round() as u32;
    let height = (placement.height_css * scale).max(1.0).round() as u32;
    let margin = (12.0 * scale).round() as i32;

    let raw_x = caller_origin.x + ((placement.anchor_x_css * scale).round() as i32) - (width as i32 / 2);
    let min_x = player_origin.x + margin;
    let max_x = (player_origin.x + player_size.width as i32 - margin - width as i32).max(min_x);
    let x = raw_x.clamp(min_x, max_x);
    let y = caller_origin.y + ((placement.anchor_y_css * scale).round() as i32) - height as i32;

    preview
        .set_size(tauri::Size::Physical(tauri::PhysicalSize::new(width, height)))
        .map_err(|e| e.to_string())?;
    preview
        .set_position(tauri::Position::Physical(tauri::PhysicalPosition::new(x, y)))
        .map_err(|e| e.to_string())?;
    if !preview.is_visible().unwrap_or(false) {
        preview.show().map_err(|e| e.to_string())?;
    }
    Ok(())
}

/// Creates the hidden chrome overlay windows ahead of time so their webviews
/// are loaded before fullscreen needs them (avoids a flash when entering it).
#[tauri::command]
pub(crate) async fn player_chrome_prepare(app: tauri::AppHandle) -> Result<(), String> {
    let player = app
        .get_webview_window(PLAYER_WINDOW_LABEL)
        .ok_or_else(|| "The player window is not open.".to_string())?;
    chrome_window(&app, CHROME_HEADER_LABEL, &player).await?;
    chrome_window(&app, CHROME_FOOTER_LABEL, &player).await?;
    chrome_window(&app, CHROME_SEEK_PREVIEW_LABEL, &player).await?;
    sync_chrome_hwnds(&app);
    Ok(())
}

/// Shows / repositions the fullscreen chrome bars. `None` hides that bar.
#[tauri::command]
pub(crate) async fn player_chrome_set(
    app: tauri::AppHandle,
    header: Option<ChromeRect>,
    footer: Option<ChromeRect>,
) -> Result<(), String> {
    let player = app
        .get_webview_window(PLAYER_WINDOW_LABEL)
        .ok_or_else(|| "The player window is not open.".to_string())?;
    // Create any missing chrome window first and register its HWND *before*
    // showing it, so the pointer watcher never sees a visible bar that it does
    // not yet recognise as part of the player (that would emit pointer-left
    // and start a hide/show flicker).
    if header.is_some() {
        chrome_window(&app, CHROME_HEADER_LABEL, &player).await?;
    }
    if footer.is_some() {
        chrome_window(&app, CHROME_FOOTER_LABEL, &player).await?;
    }
    sync_chrome_hwnds(&app);
    for (label, rect) in [(CHROME_HEADER_LABEL, header), (CHROME_FOOTER_LABEL, footer)] {
        let Some(window) = app.get_webview_window(label) else {
            continue;
        };
        match rect {
            Some(rect) => {
                let width = rect.width.max(1.0).round() as u32;
                let height = rect.height.max(1.0).round() as u32;
                window
                    .set_size(tauri::Size::Physical(tauri::PhysicalSize::new(width, height)))
                    .map_err(|e| e.to_string())?;
                window
                    .set_position(tauri::Position::Physical(tauri::PhysicalPosition::new(
                        rect.x.round() as i32,
                        rect.y.round() as i32,
                    )))
                    .map_err(|e| e.to_string())?;
                if !window.is_visible().unwrap_or(false) {
                    window.show().map_err(|e| e.to_string())?;
                }
            }
            None => {
                let _ = window.hide();
            }
        }
    }
    Ok(())
}

/// Destroys the chrome overlay windows (leaving fullscreen, closing, mini).
#[tauri::command]
pub(crate) async fn player_chrome_destroy(app: tauri::AppHandle) -> Result<(), String> {
    destroy_player_chrome(&app);
    Ok(())
}

/// Lets the player UI enable / disable hiding the mouse cursor after a short
/// idle period during fullscreen playback.
#[tauri::command]
pub(crate) fn player_set_cursor_autohide(enabled: bool) {
    player::set_cursor_autohide(enabled);
}

/// True when a remembered mini-player position still overlaps a connected
/// monitor by enough to grab it again (D7), e.g. after a monitor was unplugged.
fn mini_position_visible(window: &tauri::WebviewWindow, x: i32, y: i32) -> bool {
    let Ok(monitors) = window.available_monitors() else {
        return false;
    };
    let scale = window.scale_factor().unwrap_or(1.0);
    let width = (MINI_WIDTH * scale).round() as i32;
    let height = ((MINI_VIDEO_HEIGHT + MINI_BAR_HEIGHT) * scale).round() as i32;
    monitors.iter().any(|monitor| {
        let origin = monitor.position();
        let size = monitor.size();
        let left = origin.x;
        let top = origin.y;
        let right = origin.x + size.width as i32;
        let bottom = origin.y + size.height as i32;
        let overlap_w = (x + width).min(right) - x.max(left);
        let overlap_h = (y + height).min(bottom) - y.max(top);
        overlap_w >= 80 && overlap_h >= 40
    })
}

/// Toggles the mini player on the existing player window (D4). Entering
/// remembers the outer position / inner size / maximized / fullscreen state,
/// drops fullscreen + maximize, shrinks to 400×225 (+ 36 px bar), moves to the
/// last mini position (D7) when it is still on a monitor, lowers the minimum
/// size and pins the window on top. Leaving saves the mini position and
/// restores everything.
#[tauri::command]
pub(crate) fn player_set_mini(
    app: tauri::AppHandle,
    state: State<'_, AppState>,
    mini: bool,
) -> Result<(), String> {
    let window = app
        .get_webview_window(PLAYER_WINDOW_LABEL)
        .ok_or_else(|| "The player window is not open.".to_string())?;
    let mut guard = MINI_RESTORE.lock().map_err(|e| e.to_string())?;
    if mini {
        // Round 5: no fullscreen chrome bars in the mini player.
        destroy_player_chrome(&app);
        let entering = guard.is_none();
        if entering {
            *guard = Some(MiniRestore {
                position: window.outer_position().ok(),
                size: window.inner_size().ok(),
                maximized: window.is_maximized().unwrap_or(false),
                fullscreen: window.is_fullscreen().unwrap_or(false),
            });
        }
        let (was_fullscreen, was_maximized) = guard
            .as_ref()
            .map(|state| (state.fullscreen, state.maximized))
            .unwrap_or((false, false));
        if was_fullscreen {
            let _ = window.set_fullscreen(false);
        }
        if was_maximized {
            let _ = window.unmaximize();
        }
        let _ = window.set_min_size(Some(tauri::Size::Logical(tauri::LogicalSize::new(
            320.0,
            180.0 + MINI_BAR_HEIGHT,
        ))));
        let _ = window.set_size(tauri::Size::Logical(tauri::LogicalSize::new(
            MINI_WIDTH,
            MINI_VIDEO_HEIGHT + MINI_BAR_HEIGHT,
        )));
        // D7: open the mini player where it was last left (if that spot is
        // still on a connected monitor); otherwise it keeps the spot it came from.
        if entering {
            if let Ok(Some((x, y))) = state.db.get_mini_position() {
                if mini_position_visible(&window, x, y) {
                    let _ = window.set_position(tauri::Position::Physical(
                        tauri::PhysicalPosition::new(x, y),
                    ));
                }
            }
        }
        let _ = window.set_always_on_top(true);
        let _ = window.set_focus();
    } else if let Some(saved) = guard.take() {
        // D7: save where the mini player was before restoring the normal window.
        if let Ok(position) = window.outer_position() {
            let _ = state.db.set_mini_position(position.x, position.y);
        }
        let _ = window.set_always_on_top(false);
        let _ = window.set_min_size(Some(tauri::Size::Logical(tauri::LogicalSize::new(
            NORMAL_MIN_WIDTH,
            NORMAL_MIN_HEIGHT,
        ))));
        if let Some(size) = saved.size {
            let _ = window.set_size(tauri::Size::Physical(size));
        }
        if let Some(position) = saved.position {
            let _ = window.set_position(tauri::Position::Physical(position));
        }
        if saved.fullscreen {
            let _ = window.set_fullscreen(true);
        } else if saved.maximized {
            let _ = window.maximize();
        }
    }
    Ok(())
}

/// Opens the built-in player window, or brings the existing one to the front.
/// If the window is still open but its mpv session is gone (mpv crashed or was
/// killed), a fresh session is attached to it so the next `player_load` works.
///
/// Must stay `async`: synchronous commands run on the UI thread, and building a
/// webview window waits on that same thread, so a sync command deadlocks (the
/// window appears but stays blank at `about:blank`).
#[tauri::command]
pub(crate) async fn player_open_window(app: tauri::AppHandle, title: Option<String>) -> Result<(), String> {
    // No `.await` inside this function, so holding the guard is fine.
    let _guard = PLAYER_WINDOW_LOCK.lock().map_err(|e| e.to_string())?;
    if let Some(window) = app.get_webview_window(PLAYER_WINDOW_LABEL) {
        let _ = window.unminimize();
        let _ = window.show();
        let _ = window.set_focus();
        if !player::is_attached() {
            player::attach_player_window(&app, &window, None)?;
        }
        return Ok(());
    }

    let window_title = title
        .map(|t| t.trim().to_string())
        .filter(|t| !t.is_empty())
        .unwrap_or_else(|| "Watchflow Player".to_string());

    let window = tauri::WebviewWindowBuilder::new(
        &app,
        PLAYER_WINDOW_LABEL,
        tauri::WebviewUrl::App("index.html".into()),
    )
    .title(&window_title)
    .inner_size(1120.0, 700.0)
    .min_inner_size(720.0, 420.0)
    .center()
    .decorations(false)
    // Layout B (see docs/builtin-player-plan.md, A5): opaque dark window with
    // the native video host layered above the webview inside the stage rect.
    .background_color(tauri::window::Color(11, 11, 12, 255))
    .build()
    .map_err(|e| format!("Failed to open the player window: {}", e))?;
    // D4: reopen in fullscreen when that is how the player was last used.
    if player::saved_player_prefs(&app).fullscreen {
        let _ = window.set_fullscreen(true);
    }
    let _ = window.show();
    let _ = window.set_focus();
    Ok(())
}

/// Closes the built-in player window and stops its mpv process.
///
/// Uses `destroy()` rather than `close()`: `close()` emits `tauri://close-requested`
/// and is prevented whenever the player UI has a close listener registered, so
/// the window would stay open waiting for a JS round-trip (and a missing
/// `core:window:allow-destroy` permission would leave it stuck for good).
#[tauri::command]
pub(crate) async fn player_close_window(
    app: tauri::AppHandle,
    state: State<'_, AppState>,
) -> Result<(), String> {
    if let Some(window) = app.get_webview_window(PLAYER_WINDOW_LABEL) {
        // D7: closing straight from the mini player still remembers its spot.
        let in_mini = MINI_RESTORE
            .lock()
            .map(|guard| guard.is_some())
            .unwrap_or(false);
        if in_mini {
            if let Ok(position) = window.outer_position() {
                let _ = state.db.set_mini_position(position.x, position.y);
            }
        }
        clear_mini_restore();
        destroy_player_chrome(&app);
        player::shutdown_session();
        window
            .destroy()
            .map_err(|e| format!("Failed to close the player window: {}", e))?;
    } else {
        clear_mini_restore();
        destroy_player_chrome(&app);
        player::shutdown_session();
    }
    Ok(())
}

#[tauri::command]
pub(crate) fn play_in_player(state: State<AppState>, file_path: String) -> Result<(), String> {
    let settings = state.db.get_settings()?;
    let player = settings.player_path.trim();

    if !player.is_empty() && PathBuf::from(player).exists() {
        Command::new(player)
            .arg(&file_path)
            .spawn()
            .map_err(|e| format!("Failed to launch player '{}': {}", player, e))?;
    } else {
        // Fallback to Windows default file association
        #[cfg(target_os = "windows")]
        Command::new("cmd")
            .args(["/C", "start", "", &file_path])
            .spawn()
            .map_err(|e| format!("Failed to open file: {}", e))?;
    }

    state.db.mark_file_played(&file_path)?;
    Ok(())
}
