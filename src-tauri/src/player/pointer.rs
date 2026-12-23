use serde::Deserialize;
use serde_json::json;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex, OnceLock};
use std::thread;
use std::time::{Duration, Instant};

use super::gesture::{
    GestureEffect, GestureMachine, PointerButton, PointerEvent, WheelAccumulator,
    DRAG_THRESHOLD_PX,
};
use super::platform::{
    cursor_position, player_is_foreground, point_in_host, point_over_chrome, point_over_window,
    window_rect,
};
#[cfg(windows)]
use super::platform::{point_over_host, start_window_drag};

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
pub(super) fn hit_test_overlay(regions: &[OverlayRegion], x: i32, y: i32) -> Option<String> {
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
pub(super) fn spawn_pointer_watcher(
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
pub(super) static CURSOR_HIDDEN: AtomicBool = AtomicBool::new(false);

/// Set by the player UI: fullscreen playback where the cursor may auto-hide.
pub(super) static CURSOR_AUTOHIDE_ALLOWED: AtomicBool = AtomicBool::new(false);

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
