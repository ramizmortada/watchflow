use crate::subtitles::{spawn_auto_subtitles_for_torrent};
use super::torrents::{add_torrent_and_cache_match};
use crate::models::*;
use crate::AppState;
use crate::direct_download;
use crate::stream;
use crate::torrent_engine;
use tauri::State;

pub(super) fn extract_magnet_btih(magnet: &str) -> Option<String> {
    let lower = magnet.to_lowercase();
    let idx = lower.find("xt=urn:btih:")?;
    let rest = &lower[idx + "xt=urn:btih:".len()..];
    let hash: String = rest.chars().take_while(|c| *c != '&').collect();
    if hash.is_empty() { None } else { Some(hash) }
}

#[tauri::command]
pub(crate) async fn start_direct_stream(
    state: State<'_, AppState>,
    direct_url: String,
    headers: Option<std::collections::HashMap<String, String>>,
    save_path: Option<String>,
    title: Option<String>,
    year: Option<i32>,
    media_type: Option<String>,
    tmdb_id: Option<i64>,
) -> Result<StreamSession, String> {
    let trimmed = direct_url.trim().to_string();
    if trimmed.is_empty() {
        return Err("Direct stream URL is empty".to_string());
    }
    let is_hls = crate::direct_download::looks_like_hls_url(&trimmed);
    if is_hls {
        // Unencrypted finite VOD HLS streams are saved segment-by-segment by
        // the direct downloader and played from the local playlist; anything
        // we cannot download natively (AES-128, live/unsupported, unreachable)
        // falls back to plain remote playback with no tracked download.
        let probe_headers = headers.clone().unwrap_or_default();
        let trackable = state
            .direct_downloads
            .probe_hls(&trimmed, &probe_headers)
            .await
            .is_ok();
        if trackable {
            let (dl_hash, _out_path) = state
                .direct_downloads
                .start(
                    trimmed,
                    headers,
                    save_path,
                    title.unwrap_or_else(|| "Direct Stream".to_string()),
                    year,
                    media_type,
                    tmdb_id,
                )
                .await?;
            state.direct_downloads.request_stream(&dl_hash);
            return Ok(StreamSession {
                stream_url: format!(
                    "http://127.0.0.1:{}/hls/{}/index.m3u8",
                    state.stream_port, dl_hash
                ),
                hash: dl_hash,
            });
        }
        let needs_proxy = headers.as_ref().map(|h| !h.is_empty()).unwrap_or(false);
        let stream_url = if needs_proxy {
            let token = stream::register_direct_proxy(trimmed, headers);
            format!("http://127.0.0.1:{}/proxy/{}.m3u8", state.stream_port, token)
        } else {
            trimmed
        };
        return Ok(StreamSession {
            hash: String::new(),
            stream_url,
        });
    }

    let (dl_hash, _out_path) = state
        .direct_downloads
        .start(
            trimmed,
            headers,
            save_path,
            title.unwrap_or_else(|| "Direct Stream".to_string()),
            year,
            media_type,
            tmdb_id,
        )
        .await?;
    state.direct_downloads.request_stream(&dl_hash);

    Ok(StreamSession {
        stream_url: format!("http://127.0.0.1:{}/stream/{}", state.stream_port, dl_hash),
        hash: dl_hash,
    })
}

#[tauri::command]
pub(crate) async fn download_direct_media(
    state: State<'_, AppState>,
    direct_url: String,
    headers: Option<std::collections::HashMap<String, String>>,
    save_path: Option<String>,
    title: String,
    year: Option<i32>,
    media_type: Option<String>,
    tmdb_id: Option<i64>,
) -> Result<String, String> {
    let (_hash, out_path) = state
        .direct_downloads
        .start(direct_url, headers, save_path, title, year, media_type, tmdb_id)
        .await?;
    Ok(out_path)
}

/// Cancel an in-flight stream wait. For direct links this pauses the
/// underlying download (keeping the `.part` file so it can be resumed).
#[tauri::command]
pub(crate) async fn cancel_stream(state: State<'_, AppState>, hash: String) -> Result<(), String> {
    let key = hash.trim().to_ascii_lowercase();
    if direct_download::DirectDownloadManager::is_direct_hash(&key) {
        state.direct_downloads.pause(&[key]).await?;
    }
    Ok(())
}

#[tauri::command]
pub(crate) async fn start_torrent_stream(
    state: State<'_, AppState>,
    magnet: String,
    save_path: Option<String>,
    torrent_url: Option<String>,
    hash: Option<String>,
    title: Option<String>,
    year: Option<i32>,
    resolution: Option<String>,
    tmdb_id: Option<i64>,
    media_type: Option<String>,
) -> Result<StreamSession, String> {
    let settings = state.db.get_settings()?;
    let mt = media_type.as_deref().unwrap_or("movie");

    let resolved_hash = hash
        .filter(|h| !h.trim().is_empty())
        .or_else(|| extract_magnet_btih(&magnet))
        .ok_or_else(|| "Could not determine torrent info-hash for streaming.".to_string())?
        .to_lowercase();

    let effective_save_path = match save_path.filter(|s| !s.trim().is_empty()) {
        Some(sp) => Some(sp),
        None => {
            let folders = state.db.list_folders().unwrap_or_default();
            folders
                .into_iter()
                .find(|f| f.media_hint == mt)
                .map(|f| f.path)
        }
    };

    add_torrent_and_cache_match(
        &state,
        &settings,
        &magnet,
        effective_save_path.as_deref(),
        false,
        true,
        None,
        torrent_url.as_deref(),
        Some(&resolved_hash),
        title.as_deref(),
        year,
        resolution,
        tmdb_id,
        Some(mt),
        None,
    )
    .await?;

    // Ensure sequential + first/last piece priority & active state if torrent already existed
    let _ = torrent_engine::ensure_sequential_download(
        &state.qbt_client,
        Some(&state.builtin_torrent),
        &settings,
        &resolved_hash,
    )
    .await;
    let _ = torrent_engine::resume_torrents(
        &state.qbt_client,
        Some(&state.builtin_torrent),
        &settings,
        &[resolved_hash.clone()],
    )
    .await;

    Ok(StreamSession {
        stream_url: format!("http://127.0.0.1:{}/stream/{}", state.stream_port, resolved_hash),
        hash: resolved_hash,
    })
}

#[tauri::command]
pub(crate) async fn stream_existing_torrent(
    state: State<'_, AppState>,
    hash: String,
    tmdb_id: Option<i64>,
    media_type: Option<String>,
) -> Result<StreamSession, String> {
    let settings = state.db.get_settings()?;
    let hash_lc = hash.trim().to_lowercase();
    if hash_lc.starts_with("direct-") {
        let Some(item) = state.direct_downloads.get_item(&hash_lc) else {
            return Err("This download no longer exists.".to_string());
        };
        let st = item.state.to_ascii_lowercase();
        // Prioritize the head chunks before (re)starting workers so playback
        // starts quickly instead of buffering behind far-ahead chunks.
        state.direct_downloads.request_stream(&hash_lc);
        if st == "pauseddl" || st == "error" {
            // Streaming a paused/failed direct download resumes it so the
            // local stream proxy has data to serve.
            state.direct_downloads.resume(&[hash_lc.clone()]).await?;
            state.direct_downloads.request_stream(&hash_lc);
        }
        let is_hls = state.direct_downloads.is_hls(&hash_lc);
        // In-progress HLS downloads stream from the local segment playlist;
        // finished ones (and plain HTTP downloads) use the contiguous file
        // proxy, which reads the finalized file.
        let stream_url = if is_hls && st != "pausedup" {
            format!(
                "http://127.0.0.1:{}/hls/{}/index.m3u8",
                state.stream_port, hash_lc
            )
        } else {
            format!("http://127.0.0.1:{}/stream/{}", state.stream_port, hash_lc)
        };
        return Ok(StreamSession {
            stream_url,
            hash: hash_lc,
        });
    }
    if hash_lc.is_empty() {
        return Err("Missing torrent hash.".to_string());
    }
    let _ = torrent_engine::ensure_sequential_download(
        &state.qbt_client,
        Some(&state.builtin_torrent),
        &settings,
        &hash_lc,
    )
    .await;
    torrent_engine::resume_torrents(
        &state.qbt_client,
        Some(&state.builtin_torrent),
        &settings,
        &[hash_lc.clone()],
    )
    .await?;
    spawn_auto_subtitles_for_torrent(
        state.db.clone(),
        state.qbt_client.clone(),
        state.builtin_torrent.clone(),
        hash_lc.clone(),
        tmdb_id,
        media_type,
    );
    Ok(StreamSession {
        stream_url: format!("http://127.0.0.1:{}/stream/{}", state.stream_port, hash_lc),
        hash: hash_lc,
    })
}

#[tauri::command]
pub(crate) async fn get_stream_buffer_status(
    state: State<'_, AppState>,
    hash: String,
) -> Result<StreamBufferStatus, String> {
    let settings = state.db.get_settings()?;
    let hash_lc = hash.trim().to_lowercase();
    if hash_lc.starts_with("direct-") {
        return Ok(state.direct_downloads.buffer_status(&hash_lc));
    }
    let (qbt_state, dl_speed) = torrent_engine::get_torrent_basic_state(
        &state.qbt_client,
        Some(&state.builtin_torrent),
        &settings,
        &hash_lc,
    )
    .await
    .unwrap_or_else(|_| ("connecting".to_string(), 0));

    let lc_state = qbt_state.to_ascii_lowercase();
    if lc_state == "unknown" {
        return Ok(StreamBufferStatus {
            ready: false,
            state: "missing".to_string(),
            progress_pct: 0.0,
            download_pct: 0.0,
            downloaded_bytes: 0,
            target_buffer_bytes: 20 * 1024 * 1024,
            download_speed: 0,
            file_path: None,
            error_message: Some("This download was removed from Downloads".to_string()),
        });
    }

    let resolved = match stream::resolve_main_video_file(
        &state.qbt_client,
        Some(&state.builtin_torrent),
        &state.db,
        &hash_lc,
    )
    .await
    {
        Ok(resolved) => resolved,
        Err(err) => {
            let (next_state, message) = if lc_state == "pauseddl" || lc_state == "stoppeddl" {
                (qbt_state.clone(), "Download is paused".to_string())
            } else if lc_state == "error" {
                (qbt_state.clone(), "Download failed".to_string())
            } else {
                (
                    "error".to_string(),
                    format!("Could not resolve the video file: {}", err),
                )
            };
            return Ok(StreamBufferStatus {
                ready: false,
                state: next_state,
                progress_pct: 0.0,
                download_pct: 0.0,
                downloaded_bytes: 0,
                target_buffer_bytes: 20 * 1024 * 1024,
                download_speed: dl_speed,
                file_path: None,
                error_message: Some(message),
            });
        }
    };

    let target_buffer_bytes = (resolved.file_size / 33)
        .clamp(8 * 1024 * 1024, 20 * 1024 * 1024)
        .min(resolved.file_size);
    let downloaded_bytes =
        ((resolved.file_progress.clamp(0.0, 1.0)) * resolved.file_size as f64) as u64;

    let mut head_ready = resolved.file_progress >= 0.99;
    if !head_ready {
        if torrent_engine::use_builtin(&settings) {
            head_ready = downloaded_bytes >= 2 * 1024 * 1024 || downloaded_bytes >= target_buffer_bytes;
        } else if let Ok(pieces) = torrent_engine::get_torrent_piece_states(
            &state.qbt_client,
            Some(&state.builtin_torrent),
            &settings,
            &hash_lc,
        )
        .await
        {
            if !pieces.is_empty() {
                let first_piece = (resolved.file_offset / resolved.piece_size) as usize;
                let last_piece =
                    ((resolved.file_offset + resolved.file_size.saturating_sub(1)) / resolved.piece_size)
                        as usize;
                let head_end = (first_piece + 2).min(last_piece);
                head_ready = (first_piece..=head_end)
                    .all(|idx| pieces.get(idx).copied().unwrap_or(0) == 2);
            } else {
                head_ready = true;
            }
        } else {
            head_ready = true;
        }
    }

    // A paused / failed / still-checking download must not be treated as ready
    // to play even if enough bytes are already on disk.
    let blocked = matches!(
        lc_state.as_str(),
        "pauseddl" | "stoppeddl" | "error" | "unknown" | "checkingdl"
    );
    let ready = !blocked
        && resolved.file_path.exists()
        && ((downloaded_bytes >= target_buffer_bytes && head_ready)
            || resolved.file_progress >= 0.99);
    let progress_pct = if target_buffer_bytes == 0 {
        100.0
    } else {
        ((downloaded_bytes as f64 / target_buffer_bytes as f64) * 100.0).min(100.0)
    };
    let error_message = if lc_state == "pauseddl" || lc_state == "stoppeddl" {
        Some("Download is paused".to_string())
    } else if lc_state == "error" {
        Some("Download failed".to_string())
    } else {
        None
    };

    Ok(StreamBufferStatus {
        ready,
        state: qbt_state,
        progress_pct,
        download_pct: (resolved.file_progress.clamp(0.0, 1.0) * 100.0).min(100.0),
        downloaded_bytes,
        target_buffer_bytes,
        download_speed: dl_speed,
        file_path: Some(resolved.file_path.to_string_lossy().to_string()),
        error_message,
    })
}
