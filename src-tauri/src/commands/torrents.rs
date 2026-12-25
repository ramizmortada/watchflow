use crate::subtitles::{spawn_auto_subtitles_for_torrent};
use crate::models::*;
use crate::AppState;
use crate::direct_download;
use crate::tmdb;
use crate::torrent_engine;
use crate::torznab;
use crate::shared_http_client;
use tauri::State;

#[tauri::command]
pub(crate) async fn qbt_list_torrents(
    app: tauri::AppHandle,
    state: State<'_, AppState>,
) -> Result<Vec<TorrentItem>, String> {
    let settings = state.db.get_settings()?;
    // A failure listing builtin torrents must not hide the direct downloads
    // that are tracked separately from the torrent engine.
    let mut items = match torrent_engine::list_torrents_enriched(
        &app,
        &state.qbt_client,
        Some(state.builtin_torrent.clone()),
        &state.db,
        &state.cache_dir,
        &settings,
        &state.qbt_matching,
    )
    .await
    {
        Ok(items) => items,
        Err(e) => {
            eprintln!("[torrents] list_torrents_enriched failed: {}", e);
            Vec::new()
        }
    };
    let (dl_limit, _) = settings.active_speed_limits();
    state.direct_downloads.set_speed_limit_kbps(dl_limit);
    items.extend(state.direct_downloads.list());
    items.sort_by(|a, b| {
        let a_title = if a.title.is_empty() { &a.name } else { &a.title };
        let b_title = if b.title.is_empty() { &b.name } else { &b.title };
        torrent_engine::cmp_added_desc(a.added_on, a_title, &a.hash, b.added_on, b_title, &b.hash)
    });
    Ok(items)
}

#[tauri::command]
pub(crate) async fn qbt_pause_torrents(
    state: State<'_, AppState>,
    hashes: Vec<String>,
) -> Result<(), String> {
    let (direct, rest): (Vec<String>, Vec<String>) = hashes
        .into_iter()
        .partition(|h| direct_download::DirectDownloadManager::is_direct_hash(h));
    if !direct.is_empty() {
        state.direct_downloads.pause(&direct).await?;
    }
    if rest.is_empty() {
        return Ok(());
    }
    let settings = state.db.get_settings()?;
    torrent_engine::pause_torrents(
        &state.qbt_client,
        Some(&state.builtin_torrent),
        &settings,
        &rest,
    )
    .await
}

#[tauri::command]
pub(crate) async fn qbt_resume_torrents(
    state: State<'_, AppState>,
    hashes: Vec<String>,
    content_paths: Option<Vec<String>>,
) -> Result<(), String> {
    if let Some(paths) = content_paths {
        for p in paths {
            let _ = state.db.unignore_path_prefix(&p);
        }
    }
    let (direct, rest): (Vec<String>, Vec<String>) = hashes
        .into_iter()
        .partition(|h| direct_download::DirectDownloadManager::is_direct_hash(h));
    if !direct.is_empty() {
        state.direct_downloads.resume(&direct).await?;
    }
    if rest.is_empty() {
        return Ok(());
    }
    let settings = state.db.get_settings()?;
    torrent_engine::resume_torrents(
        &state.qbt_client,
        Some(&state.builtin_torrent),
        &settings,
        &rest,
    )
    .await
}

#[tauri::command]
pub(crate) async fn qbt_delete_torrents(
    state: State<'_, AppState>,
    hashes: Vec<String>,
    delete_files: bool,
) -> Result<(), String> {
    let (direct, remaining): (Vec<String>, Vec<String>) = hashes
        .into_iter()
        .partition(|h| direct_download::DirectDownloadManager::is_direct_hash(h));
    if !direct.is_empty() {
        state.direct_downloads.delete(&direct, delete_files).await?;
    }
    if remaining.is_empty() {
        return Ok(());
    }
    let settings = state.db.get_settings()?;
    torrent_engine::delete_torrents(
        &state.qbt_client,
        Some(&state.builtin_torrent),
        &settings,
        &remaining,
        delete_files,
    )
    .await
}

#[tauri::command]
pub(crate) async fn qbt_recheck_torrents(
    state: State<'_, AppState>,
    hashes: Vec<String>,
) -> Result<(), String> {
    let settings = state.db.get_settings()?;
    torrent_engine::recheck_torrents(
        &state.qbt_client,
        Some(&state.builtin_torrent),
        &settings,
        &hashes,
    )
    .await
}

#[tauri::command]
pub(crate) async fn qbt_set_location(
    state: State<'_, AppState>,
    hash: String,
    location: String,
    move_files: bool,
) -> Result<(), String> {
    let settings = state.db.get_settings()?;
    torrent_engine::set_torrent_location(
        &state.qbt_client,
        Some(&state.builtin_torrent),
        &settings,
        &hash,
        &location,
        move_files,
    )
    .await
}

pub(super) async fn add_torrent_and_cache_match(
    state: &AppState,
    settings: &AppSettings,
    magnet: &str,
    save_path: Option<&str>,
    paused: bool,
    sequential: bool,
    category: Option<&str>,
    torrent_url: Option<&str>,
    hash: Option<&str>,
    title: Option<&str>,
    year: Option<i32>,
    resolution: Option<String>,
    tmdb_id: Option<i64>,
    media_type: Option<&str>,
    only_files: Option<Vec<usize>>,
) -> Result<(), String> {
    // Normalize the hash to the lowercase form the torrent engine reports, and
    // fall back to the magnet's btih when the caller omitted it.
    let explicit_hash: Option<String> = hash
        .map(|h| h.trim().to_lowercase())
        .filter(|h| !h.is_empty())
        .or_else(|| {
            let m = magnet.trim();
            if m.to_lowercase().starts_with("magnet:?") {
                torznab::extract_magnet_btih(m)
            } else {
                None
            }
        });
    let media_type_str = media_type.unwrap_or("movie").to_string();
    let title_str = title.unwrap_or_default().trim().to_string();

    // Downloads started from a TMDB-linked title page already know their exact
    // identity. Seed the match before the torrent appears in the engine so
    // enrichment never falls back to guessing from the torrent name.
    if let (Some(h), Some(tid)) = (explicit_hash.as_deref(), tmdb_id) {
        let seed = TorrentMatch {
            hash: h.to_string(),
            tmdb_id: Some(tid),
            imdb_id: None,
            media_type: media_type_str.clone(),
            title: title_str.clone(),
            year,
            director: None,
            genres: vec![],
            poster_local_path: None,
            rating: None,
            runtime: None,
            resolution: resolution.clone(),
            is_media: true,
            media_item_id: None,
            files_checked: true,
        };
        let _ = state.db.upsert_torrent_match(&seed);
    }

    let mut added_via_torrent = false;
    if let Some(t_url) = torrent_url {
        if !t_url.trim().is_empty() {
            let downloaded_bytes = match shared_http_client().get(t_url.trim()).send().await {
                Ok(resp) if resp.status().is_success() => resp.bytes().await.ok().map(|b| b.to_vec()),
                _ => None,
            };
            if let Some(bytes) = downloaded_bytes {
                let fname = format!("{}.torrent", explicit_hash.as_deref().unwrap_or("movie"));
                if torrent_engine::add_torrent_bytes_with_files(
                    &state.qbt_client,
                    Some(&state.builtin_torrent),
                    settings,
                    bytes,
                    &fname,
                    save_path,
                    paused,
                    sequential,
                    only_files.clone(),
                )
                .await
                .is_ok()
                {
                    added_via_torrent = true;
                }
            }
        }
    }

    if !added_via_torrent {
        if torrent_engine::use_builtin(settings) {
            state
                .builtin_torrent
                .add_magnet(magnet, save_path, paused, sequential, only_files)
                .await?;
        } else {
            torrent_engine::add_magnet(
                &state.qbt_client,
                Some(&state.builtin_torrent),
                settings,
                magnet,
                save_path,
                paused,
                category,
                sequential,
            )
            .await?;
        }
    }

    if let Some(h_owned) = explicit_hash {
        if !title_str.is_empty() || tmdb_id.is_some() {
            // Cache the match before returning so the next torrent-list refresh
            // already sees this download as matched to the title it came from.
            if let Ok(mut m) = tmdb::fetch_torrent_tmdb_match(
                settings.effective_tmdb_api_key(),
                &state.cache_dir,
                &h_owned,
                &title_str,
                &media_type_str,
                year,
                resolution,
                tmdb_id,
            )
            .await
            {
                if m.title.trim().is_empty() {
                    m.title = title_str.clone();
                }
                if m.year.is_none() {
                    m.year = year;
                }
                if m.media_item_id.is_none() {
                    if let Ok(Some(existing)) = state.db.get_torrent_match(&h_owned) {
                        m.media_item_id = existing.media_item_id;
                    }
                }
                let _ = state.db.upsert_torrent_match(&m);
            }
        }
        if !paused {
            spawn_auto_subtitles_for_torrent(
                state.db.clone(),
                state.qbt_client.clone(),
                state.builtin_torrent.clone(),
                h_owned,
                tmdb_id,
                Some(media_type_str),
            );
        }
    }
    Ok(())
}

#[tauri::command]
pub(crate) async fn qbt_add_magnet(
    state: State<'_, AppState>,
    magnet: String,
    save_path: Option<String>,
    paused: Option<bool>,
    category: Option<String>,
    torrent_url: Option<String>,
    hash: Option<String>,
    title: Option<String>,
    year: Option<i32>,
    resolution: Option<String>,
    tmdb_id: Option<i64>,
    media_type: Option<String>,
    only_files: Option<Vec<usize>>,
) -> Result<(), String> {
    let settings = state.db.get_settings()?;
    add_torrent_and_cache_match(
        &state,
        &settings,
        &magnet,
        save_path.as_deref(),
        paused.unwrap_or(false),
        false,
        category.as_deref(),
        torrent_url.as_deref(),
        hash.as_deref(),
        title.as_deref(),
        year,
        resolution,
        tmdb_id,
        media_type.as_deref(),
        only_files,
    )
    .await
}

#[tauri::command]
pub(crate) async fn qbt_fix_match(
    state: State<'_, AppState>,
    hash: String,
    tmdb_id: i64,
    media_type: String,
) -> Result<(), String> {
    let hash = hash.trim().to_lowercase();
    let settings = state.db.get_settings()?;
    let existing = state.db.get_torrent_match(&hash)?;
    let resolution = existing.as_ref().and_then(|e| e.resolution.clone());
    let media_item_id = existing.and_then(|e| e.media_item_id);
    let mut matched = tmdb::fetch_torrent_tmdb_match(
        settings.effective_tmdb_api_key(),
        &state.cache_dir,
        &hash,
        "",
        &media_type,
        None,
        resolution,
        Some(tmdb_id),
    )
    .await?;
    matched.media_item_id = media_item_id;
    state.db.upsert_torrent_match(&matched)?;
    if let Some(mid) = media_item_id {
        let _ = tmdb::apply_tmdb_match(
            &state.db,
            &state.cache_dir,
            settings.effective_tmdb_api_key(),
            mid,
            tmdb_id,
            &media_type,
        )
        .await;
    }
    Ok(())
}

#[tauri::command]
pub(crate) fn qbt_set_torrent_type(
    state: State<AppState>,
    hash: String,
    title: String,
    media_type: String,
) -> Result<(), String> {
    state.db.set_torrent_type(&hash, &title, &media_type)
}

#[tauri::command]
pub(crate) fn qbt_clear_match(state: State<'_, AppState>, hash: String) -> Result<usize, String> {
    state.db.delete_torrent_match(&hash)
}

#[tauri::command]
pub(crate) async fn provider_search_torrents(
    state: State<'_, AppState>,
    provider: String,
    query: String,
    media_type: String,
) -> Result<Vec<UnifiedTorrentOption>, String> {
    let q = query.trim();
    if q.is_empty() {
        return Ok(vec![]);
    }
    let settings = state.db.get_settings()?;
    match provider.trim().to_lowercase().as_str() {
        "torznab" => torznab::search(&settings, q, &media_type).await,
        other => Err(format!("Unsupported provider: {}", other)),
    }
}
