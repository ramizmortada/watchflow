use std::sync::{Mutex, OnceLock};

/// True when the player window is the foreground window (the fullscreen chrome
/// overlay windows are not focusable, so the player keeps foreground there).
#[cfg(windows)]
pub(super) fn player_is_foreground(window_hwnd: isize) -> bool {
    use windows::Win32::Foundation::HWND;
    use windows::Win32::UI::WindowsAndMessaging::GetForegroundWindow;
    if window_hwnd == 0 {
        return false;
    }
    let foreground = unsafe { GetForegroundWindow() };
    !foreground.0.is_null() && foreground == HWND(window_hwnd as *mut core::ffi::c_void)
}

#[cfg(not(windows))]
pub(super) fn player_is_foreground(_window_hwnd: isize) -> bool {
    false
}

/// Returns the cursor position in screen coordinates.
#[cfg(windows)]
pub(super) fn cursor_position() -> Option<(i32, i32)> {
    use windows::Win32::Foundation::POINT;
    use windows::Win32::UI::WindowsAndMessaging::GetCursorPos;
    unsafe {
        let mut point = POINT::default();
        GetCursorPos(&mut point).ok()?;
        Some((point.x, point.y))
    }
}

#[cfg(not(windows))]
pub(super) fn cursor_position() -> Option<(i32, i32)> {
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
pub(super) fn point_over_window(window_hwnd: isize, point: (i32, i32)) -> bool {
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
pub(super) fn point_over_window(_window_hwnd: isize, _point: (i32, i32)) -> bool {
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
pub(super) fn point_over_chrome(point: (i32, i32)) -> bool {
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
pub(super) fn window_rect(hwnd: isize) -> Option<(i32, i32, i32, i32)> {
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
pub(super) fn window_rect(_hwnd: isize) -> Option<(i32, i32, i32, i32)> {
    None
}

/// Cursor position in host-local physical pixels when `point` (screen
/// coordinates) is over the video host rectangle, else `None`.
#[cfg(windows)]
pub(super) fn point_in_host(host_hwnd: isize, point: (i32, i32)) -> Option<(i32, i32)> {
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
pub(super) fn point_in_host(_host_hwnd: isize, _point: (i32, i32)) -> Option<(i32, i32)> {
    None
}

/// True when `point` (screen coordinates) is over the video host rectangle.
/// The parked host is 1×1 px off-screen, so it never matches.
#[cfg(windows)]
pub(super) fn point_over_host(host_hwnd: isize, point: (i32, i32)) -> bool {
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
pub(super) fn start_window_drag(window_hwnd: isize) {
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
