use super::player::{detect_video_players, spawn_player_with_optional_sub};
use super::streams::{extract_magnet_btih};
use super::subtitles::{resolve_playable_subtitles};
use crate::models::*;
use crate::AppState;
use crate::torrent_engine;
use tauri::State;
use std::path::{PathBuf};
use std::process::Command;
use std::sync::atomic::Ordering;

#[tauri::command]
pub(crate) async fn launch_stream_player(
    state: State<'_, AppState>,
    stream_url: String,
    file_path: Option<String>,
) -> Result<(), String> {
    let settings = state.db.get_settings()?;
    let configured = settings.player_path.trim().to_string();
    let sub_path = resolve_playable_subtitles(
        &state.db,
        &settings,
        Some(&stream_url),
        file_path.as_deref(),
        None,
    )
    .await
    .into_iter()
    .next();

    if !configured.is_empty() && PathBuf::from(&configured).exists() {
        return spawn_player_with_optional_sub(&configured, &stream_url, sub_path.as_deref());
    }

    // If System Default is selected, try detected media players first because HTTP URLs otherwise open in a browser
    for candidate in detect_video_players() {
        if PathBuf::from(&candidate.path).exists() {
            return spawn_player_with_optional_sub(
                &candidate.path,
                &stream_url,
                sub_path.as_deref(),
            );
        }
    }

    if let Some(fp) = file_path {
        #[cfg(target_os = "windows")]
        Command::new("cmd")
            .args(["/C", "start", "", &fp])
            .spawn()
            .map_err(|e| format!("Failed to open file: {}", e))?;
        return Ok(());
    }

    Err("No external video player found. Configure VLC, mpv, or PotPlayer in Settings to stream.".to_string())
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub(crate) fn extract_external_torrents<I: IntoIterator<Item = String>>(args: I) -> Vec<String> {
    args.into_iter()
        .filter_map(|raw| {
            let trimmed = raw.trim().trim_matches('"').to_string();
            let lower = trimmed.to_lowercase();
            if lower.starts_with("magnet:?") {
                Some(trimmed)
            } else if lower.ends_with(".torrent") && std::path::Path::new(&trimmed).exists() {
                Some(trimmed)
            } else {
                None
            }
        })
        .collect()
}

#[tauri::command]
pub(crate) fn take_pending_external_torrents(state: State<'_, AppState>) -> Vec<String> {
    state
        .pending_external
        .lock()
        .map(|mut q| std::mem::take(&mut *q))
        .unwrap_or_default()
}

#[tauri::command]
pub(crate) fn get_default_download_dir(state: State<'_, AppState>) -> String {
    if let Ok(settings) = state.db.get_settings() {
        if !settings.default_download_dir.trim().is_empty() {
            return settings.default_download_dir;
        }
    }
    state
        .builtin_torrent
        .default_output_folder()
        .to_string_lossy()
        .to_string()
}

#[tauri::command]
pub(crate) async fn add_external_torrent(
    state: State<'_, AppState>,
    source: String,
    save_path: Option<String>,
    stream_now: bool,
    paused: Option<bool>,
    only_files: Option<Vec<usize>>,
) -> Result<Option<StreamSession>, String> {
    let settings = state.db.get_settings()?;
    let trimmed = source.trim().to_string();
    let lower = trimmed.to_lowercase();
    let is_paused = paused.unwrap_or(false);
    let sp = save_path
        .as_deref()
        .map(|s| s.trim())
        .filter(|s| !s.is_empty());

    let resolved_hash = if lower.starts_with("magnet:?") {
        torrent_engine::add_magnet(
            &state.qbt_client,
            Some(&state.builtin_torrent),
            &settings,
            &trimmed,
            sp,
            is_paused,
            None,
            stream_now,
        )
        .await?;
        extract_magnet_btih(&trimmed)
    } else if lower.ends_with(".torrent") {
        let path = std::path::Path::new(&trimmed);
        let bytes = std::fs::read(path)
            .map_err(|e| format!("Failed to read .torrent file: {}", e))?;
        let fname = path
            .file_name()
            .and_then(|n| n.to_str())
            .unwrap_or("download.torrent")
            .to_string();
        torrent_engine::add_torrent_bytes_with_files(
            &state.qbt_client,
            Some(&state.builtin_torrent),
            &settings,
            bytes,
            &fname,
            sp,
            is_paused,
            stream_now,
            only_files,
        )
        .await?;
        None
    } else {
        return Err("Unsupported torrent source. Expected a magnet link or .torrent file.".to_string());
    };

    if stream_now {
        if let Some(hash) = resolved_hash {
            return Ok(Some(StreamSession {
                stream_url: format!("http://127.0.0.1:{}/stream/{}", state.stream_port, hash),
                hash,
            }));
        }
    }
    Ok(None)
}

#[tauri::command]
pub(crate) fn open_default_apps_settings() -> Result<(), String> {
    #[cfg(target_os = "windows")]
    {
        Command::new("cmd")
            .args(["/C", "start", "", "ms-settings:defaultapps"])
            .spawn()
            .map_err(|e| format!("Failed to open Windows Default Apps: {}", e))?;
        return Ok(());
    }
    #[cfg(not(target_os = "windows"))]
    {
        Err("Default apps settings shortcut is only available on Windows.".to_string())
    }
}

#[tauri::command]
pub(crate) fn prepare_for_update(state: tauri::State<'_, AppState>, quitting: bool) {
    state.is_quitting.store(quitting, Ordering::SeqCst);
}
