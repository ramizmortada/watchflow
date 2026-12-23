use notify::{RecursiveMode, Watcher};
use crate::models::*;
use crate::AppState;
use crate::models;
use crate::parser;
use crate::scanner;
use crate::torrent_engine;
use tauri::State;
use tauri::Emitter;
use std::path::{PathBuf};
use std::sync::atomic::Ordering;

#[tauri::command]
pub(crate) fn list_folders(state: State<AppState>) -> Result<Vec<WatchedFolder>, String> {
    state.db.list_folders()
}

#[tauri::command]
pub(crate) fn add_folder(
    app: tauri::AppHandle,
    state: State<AppState>,
    path: String,
    media_hint: String,
) -> Result<WatchedFolder, String> {
    let folder = state.db.add_folder(&path, &media_hint)?;
    let _ = refresh_watchers(&app, &state);
    Ok(folder)
}

#[tauri::command]
pub(crate) fn remove_folder(
    app: tauri::AppHandle,
    state: State<AppState>,
    folder_id: i64,
) -> Result<(), String> {
    state.db.remove_folder(folder_id)?;
    let _ = refresh_watchers(&app, &state);
    Ok(())
}

#[tauri::command]
pub(crate) async fn scan_library(
    app: tauri::AppHandle,
    state: State<'_, AppState>,
    media_type: Option<String>,
) -> Result<ScanResult, String> {
    let _guard = state.try_acquire_scan()?;
    let incomplete_paths = if let Ok(settings) = state.db.get_settings() {
        torrent_engine::get_incomplete_torrent_paths(
            &state.qbt_client,
            Some(&state.builtin_torrent),
            &settings,
        )
        .await
    } else {
        Vec::new()
    };

    let res = scanner::scan_all_folders(
        &app,
        &state.db,
        &state.cache_dir,
        media_type.as_deref(),
        &state.cancel_requested,
        incomplete_paths,
    )
    .await;
    if res.is_ok() {
        let _ = state.db.clear_unmatched_torrent_matches();
    }
    res
}

#[tauri::command]
pub(crate) fn cancel_scan(state: State<AppState>) -> Result<(), String> {
    state.cancel_requested.store(true, Ordering::SeqCst);
    Ok(())
}

#[tauri::command]
pub(crate) async fn rematch_unmatched(
    app: tauri::AppHandle,
    state: State<'_, AppState>,
) -> Result<ScanResult, String> {
    let _guard = state.try_acquire_scan()?;

    let res = scanner::rematch_unmatched(&app, &state.db, &state.cache_dir, &state.cancel_requested).await;
    if res.is_ok() {
        let _ = state.db.clear_unmatched_torrent_matches();
    }
    res
}

#[tauri::command]
pub(crate) fn qbt_rematch_unmatched(state: State<'_, AppState>) -> Result<usize, String> {
    state.db.clear_unmatched_torrent_matches()
}

#[tauri::command]
pub(crate) fn reset_library(state: State<AppState>) -> Result<(), String> {
    state.db.reset_library()
}

#[tauri::command]
pub(crate) fn remove_media_items(
    state: State<AppState>,
    media_ids: Vec<i64>,
    ignore_files: bool,
) -> Result<(), String> {
    state.db.remove_media_items(&media_ids, ignore_files)
}

#[tauri::command]
pub(crate) fn delete_media_from_disk(
    state: State<AppState>,
    media_ids: Vec<i64>,
) -> Result<models::DeleteMediaFilesResult, String> {
    let paths = state.db.list_media_file_paths(&media_ids)?;
    let mut deleted_files = 0usize;
    let mut failed = Vec::new();
    let mut gone_paths = Vec::new();
    for p in paths {
        let path = std::path::Path::new(&p);
        if !path.exists() {
            gone_paths.push(p);
            continue;
        }
        match std::fs::remove_file(path) {
            Ok(()) => {
                deleted_files += 1;
                gone_paths.push(p);
            }
            Err(e) => failed.push(format!("{}: {}", p, e)),
        }
    }
    // Files-only delete: the title and its tracking stay in the library; only
    // titles left with no files and no tracking are pruned.
    state
        .db
        .finish_delete_media_files(&media_ids, &gone_paths)?;
    Ok(models::DeleteMediaFilesResult {
        deleted_files,
        failed,
    })
}

#[tauri::command]
pub(crate) fn list_ignored_paths(state: State<AppState>) -> Result<Vec<models::IgnoredPathItem>, String> {
    state.db.list_ignored_paths()
}

#[tauri::command]
pub(crate) fn unignore_path(state: State<AppState>, file_path: String) -> Result<(), String> {
    state.db.unignore_path(&file_path)
}

#[tauri::command]
pub(crate) fn unignore_all_paths(state: State<AppState>) -> Result<usize, String> {
    state.db.unignore_all_paths()
}

#[tauri::command]
pub(crate) async fn rematch_items(
    app: tauri::AppHandle,
    state: State<'_, AppState>,
    media_ids: Vec<i64>,
) -> Result<ScanResult, String> {
    let _guard = state.try_acquire_scan()?;

    scanner::rematch_items(
        &app,
        &state.db,
        &state.cache_dir,
        &media_ids,
        &state.cancel_requested,
    )
    .await
}

pub(crate) fn refresh_watchers(app: &tauri::AppHandle, state: &AppState) -> Result<(), String> {
    let folders = state.db.list_folders()?;
    let handle = app.clone();

    let mut watcher = notify::recommended_watcher(move |res: notify::Result<notify::Event>| {
        if let Ok(event) = res {
            use notify::{event::ModifyKind, EventKind};
            if matches!(
                event.kind,
                EventKind::Create(_)
                    | EventKind::Remove(_)
                    | EventKind::Modify(ModifyKind::Name(_))
            ) {
                // Ignore non-video files (e.g. poster.ico, poster.jpg, desktop.ini, .srt, .!qB)
                // and ignore bare directory creation (e.g. qBittorrent creating a new download folder);
                // include directory removals/renames and video file creations/renames.
                let is_create = matches!(event.kind, EventKind::Create(_));
                let relevant = event.paths.iter().any(|p| {
                    let ext_lc = p
                        .extension()
                        .and_then(|e| e.to_str())
                        .map(|s| s.to_lowercase())
                        .unwrap_or_default();
                    if ext_lc == "!qb" || ext_lc == "part" || ext_lc == "parts" {
                        return false;
                    }
                    if is_create {
                        parser::is_video_file(p)
                    } else {
                        parser::is_video_file(p) || p.is_dir() || p.extension().is_none()
                    }
                });
                if relevant {
                    let _ = handle.emit("library-fs-changed", ());
                }
            }
        }
    })
    .map_err(|e| e.to_string())?;

    for f in folders {
        let p = PathBuf::from(&f.path);
        if p.exists() {
            let _ = watcher.watch(&p, RecursiveMode::Recursive);
        }
    }

    let mut guard = state.watcher.lock().map_err(|e| e.to_string())?;
    *guard = Some(watcher);
    Ok(())
}
