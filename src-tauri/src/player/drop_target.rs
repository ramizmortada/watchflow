// ---------------------------------------------------------------------------
// A5: native host child window that mpv renders into
// ---------------------------------------------------------------------------

/// C3: OLE drop target registered on the video host window. mpv creates its
/// own child HWND (in its own process) inside the host, so the webview's drop
/// target never sees drops over the video; `DoDragDrop` resolves the window
/// under the cursor to its nearest registered ancestor, which is the host.
/// The target forwards the dropped paths to the player UI.
    use std::cell::Cell;
    use windows::core::implement;
    use windows::Win32::Foundation::POINTL;
    use windows::Win32::System::Com::{
        IDataObject, DVASPECT_CONTENT, FORMATETC, STGMEDIUM, TYMED_HGLOBAL,
    };
    use windows::Win32::System::Ole::{
        IDropTarget, IDropTarget_Impl, ReleaseStgMedium, CF_HDROP, DROPEFFECT, DROPEFFECT_COPY,
        DROPEFFECT_NONE,
    };
    use windows::Win32::System::SystemServices::MODIFIERKEYS_FLAGS;
    use windows::Win32::UI::Shell::{DragQueryFileW, HDROP};

    #[implement(IDropTarget)]
    pub struct WatchflowDropTarget {
        app: tauri::AppHandle,
        /// Effect reported for the current drag (COPY when it carries files).
        effect: Cell<DROPEFFECT>,
        /// True between DragEnter and DragLeave/Drop while the drag carries files.
        accepted: Cell<bool>,
    }

    impl WatchflowDropTarget {
        pub fn new(app: tauri::AppHandle) -> Self {
            Self {
                app,
                effect: Cell::new(DROPEFFECT_NONE),
                accepted: Cell::new(false),
            }
        }
    }

    /// Pulls the CF_HDROP medium out of a drag-and-drop data object.
    unsafe fn hdrop_medium(data_obj: &IDataObject) -> Option<STGMEDIUM> {
        unsafe {
            let format = FORMATETC {
                cfFormat: CF_HDROP.0,
                ptd: std::ptr::null_mut(),
                dwAspect: DVASPECT_CONTENT.0,
                lindex: -1,
                tymed: TYMED_HGLOBAL.0 as u32,
            };
            data_obj.GetData(&format).ok()
        }
    }

    unsafe fn carries_files(data_obj: &IDataObject) -> bool {
        unsafe {
            match hdrop_medium(data_obj) {
                Some(mut medium) => {
                    ReleaseStgMedium(&mut medium);
                    true
                }
                None => false,
            }
        }
    }

    /// Every file-system path carried by the data object (empty when it has none).
    unsafe fn drop_paths(data_obj: &IDataObject) -> Vec<String> {
        unsafe {
            let Some(mut medium) = hdrop_medium(data_obj) else {
                return Vec::new();
            };
            let mut paths = Vec::new();
            let hdrop = HDROP(medium.u.hGlobal.0);
            let count = DragQueryFileW(hdrop, u32::MAX, None);
            for index in 0..count {
                let len = DragQueryFileW(hdrop, index, None) as usize;
                if len == 0 {
                    continue;
                }
                let mut buffer = vec![0u16; len + 1];
                let copied = DragQueryFileW(hdrop, index, Some(&mut buffer)) as usize;
                if copied > 0 {
                    paths.push(String::from_utf16_lossy(&buffer[..copied]));
                }
            }
            ReleaseStgMedium(&mut medium);
            paths
        }
    }

    fn emit_drag(app: &tauri::AppHandle, active: bool) {
        use tauri::Emitter;
        let _ = app.emit_to(
            "player",
            "player://files-drag",
            serde_json::json!({ "active": active }),
        );
    }

    #[allow(non_snake_case)]
    impl IDropTarget_Impl for WatchflowDropTarget_Impl {
        fn DragEnter(
            &self,
            pdataobj: Option<&IDataObject>,
            _grfkeystate: MODIFIERKEYS_FLAGS,
            _pt: &POINTL,
            pdweffect: *mut DROPEFFECT,
        ) -> windows::core::Result<()> {
            let accepted = pdataobj
                .map(|obj| unsafe { carries_files(obj) })
                .unwrap_or(false);
            let effect = if accepted {
                DROPEFFECT_COPY
            } else {
                DROPEFFECT_NONE
            };
            self.accepted.set(accepted);
            self.effect.set(effect);
            unsafe { *pdweffect = effect };
            if accepted {
                emit_drag(&self.app, true);
            }
            Ok(())
        }

        fn DragOver(
            &self,
            _grfkeystate: MODIFIERKEYS_FLAGS,
            _pt: &POINTL,
            pdweffect: *mut DROPEFFECT,
        ) -> windows::core::Result<()> {
            unsafe { *pdweffect = self.effect.get() };
            Ok(())
        }

        fn DragLeave(&self) -> windows::core::Result<()> {
            if self.accepted.replace(false) {
                emit_drag(&self.app, false);
            }
            Ok(())
        }

        fn Drop(
            &self,
            pdataobj: Option<&IDataObject>,
            _grfkeystate: MODIFIERKEYS_FLAGS,
            _pt: &POINTL,
            pdweffect: *mut DROPEFFECT,
        ) -> windows::core::Result<()> {
            if self.accepted.replace(false) {
                emit_drag(&self.app, false);
            }
            let paths = pdataobj
                .map(|obj| unsafe { drop_paths(obj) })
                .unwrap_or_default();
            if paths.is_empty() {
                self.effect.set(DROPEFFECT_NONE);
                unsafe { *pdweffect = DROPEFFECT_NONE };
                return Ok(());
            }
            self.effect.set(DROPEFFECT_COPY);
            unsafe { *pdweffect = DROPEFFECT_COPY };
            use tauri::Emitter;
            let _ = self.app.emit_to("player", "player://files-dropped", paths);
            Ok(())
        }
    }
