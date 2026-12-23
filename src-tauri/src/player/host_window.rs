use std::time::Duration;

#[cfg(windows)]
use std::sync::atomic::Ordering;
#[cfg(windows)]
use super::pointer::CURSOR_HIDDEN;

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
            use windows::Win32::UI::WindowsAndMessaging::{SetCursor, HCURSOR, HTCLIENT, WM_SETCURSOR};
            // mpv disables its embedded child window, so the cursor over the
            // video is ours to draw: hide it while the pointer is idle in
            // fullscreen playback (see CURSOR_HIDDEN), otherwise fall through
            // to the default arrow handling.
            if msg == WM_SETCURSOR && (lparam.0 & 0xFFFF) as u32 == HTCLIENT {
                if CURSOR_HIDDEN.load(Ordering::Relaxed) {
                    unsafe {
                        SetCursor(HCURSOR(std::ptr::null_mut()));
                    }
                    return LRESULT(1);
                }
            }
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

            // The OLE drop target is registered on the host itself
            // (`register_drop_target`): OLE resolves the window under the
            // cursor to its nearest registered ancestor, so drops over mpv's
            // child window arrive there. (No extra overlay window: a
            // WS_EX_LAYERED child window cannot even be created on Windows 11
            // — CreateWindowExW fails with ERROR_INVALID_HANDLE.)
            Ok(Self {
                hwnd,
                owner_thread: GetCurrentThreadId(),
            })
        }
    }

    pub fn raw(&self) -> isize {
        self.hwnd.0 as isize
    }

    /// Registers the OLE drop target on the host window (mpv's child window
    /// inherits it through OLE's ancestor lookup). Must be called on the UI
    /// thread (the thread that created the window, with OLE initialized).
    pub fn register_drop_target(&self, app: tauri::AppHandle) -> Result<(), String> {
        use windows::Win32::System::Ole::{IDropTarget, RegisterDragDrop};
        let target: IDropTarget = super::drop_target::WatchflowDropTarget::new(app).into();
        unsafe { RegisterDragDrop(self.hwnd, &target) }
            .map_err(|e| format!("Failed to register the drop target: {}", e))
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
            .map_err(|e| format!("Failed to position the video host window: {}", e))?;
            Ok(())
        }
    }

    /// Destroys the host window. `DestroyWindow` only works on the owning
    /// thread, so other threads send `WM_CLOSE` instead; `SendMessage` is
    /// marshalled to the owner thread and `DefWindowProc` destroys the window.
    pub(super) fn destroy(&mut self) {
        use windows::Win32::Foundation::{LPARAM, WPARAM};
        use windows::Win32::System::Ole::RevokeDragDrop;
        use windows::Win32::System::Threading::GetCurrentThreadId;
        use windows::Win32::UI::WindowsAndMessaging::{DestroyWindow, SendMessageW, WM_CLOSE};
        unsafe {
            if GetCurrentThreadId() == self.owner_thread {
                let _ = RevokeDragDrop(self.hwnd);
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
    pub fn register_drop_target(&self, _app: tauri::AppHandle) -> Result<(), String> {
        Ok(())
    }
    pub fn set_rect(&self, _x: i32, _y: i32, _width: i32, _height: i32) -> Result<(), String> {
        Err("The built-in player is currently Windows-only.".to_string())
    }
    pub(super) fn destroy(&mut self) {}
}

impl Drop for HostWindow {
    fn drop(&mut self) {
        self.destroy();
    }
}

/// Runs `f` on the UI thread and waits for its result.
pub(super) fn on_main_thread<T: Send + 'static>(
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
