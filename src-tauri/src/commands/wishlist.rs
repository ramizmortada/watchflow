use crate::availability::{quality_matches_notification_filter};
use crate::availability::{AvailabilityCheckInput, check_availability_internal, compute_highest_tv_release, search_torrents_for_title};
use crate::models::*;
use crate::AppState;
use crate::tmdb;
use tauri::State;

/// Availability/refresh key for a wishlist row. TMDB-backed rows use their
/// TMDB id; local custom-title rows use a negative sentinel derived from their
/// `media:{id}` library row so the title-based search path handles them.
fn wishlist_tmdb_sentinel(item: &WantToDownloadItem) -> Option<i64> {
    if let Some(tid) = item.tmdb_id {
        return Some(tid);
    }
    crate::db::wishlist::local_media_id_from_external_key(item.external_key.as_deref())
        .map(|id| -id)
}

/// Library row id for a local custom-title wishlist row (no TMDB id).
fn wishlist_local_media_id(item: &WantToDownloadItem) -> Option<i64> {
    if item.tmdb_id.is_some() {
        return None;
    }
    crate::db::wishlist::local_media_id_from_external_key(item.external_key.as_deref())
}

#[tauri::command]
pub(crate) fn list_want_to_download(state: State<AppState>) -> Result<Vec<WantToDownloadItem>, String> {
    state.db.list_want_to_download()
}

#[tauri::command]
pub(crate) async fn add_want_to_download(
    state: State<'_, AppState>,
    tmdb_id: i64,
    media_type: String,
    title: String,
    year: Option<i32>,
    overview: Option<String>,
    preferred_quality: Option<String>,
) -> Result<(), String> {
    let settings = state.db.get_settings()?;
    let endpoint = if media_type == "tv" { "tv" } else { "movie" };
    let mut item = WantToDownloadItem {
        id: 0,
        tmdb_id: Some(tmdb_id),
        imdb_id: None,
        external_key: Some(format!("tmdb:{}", tmdb_id)),
        media_type: endpoint.to_string(),
        title: title.clone(),
        year,
        director: None,
        genres: vec![],
        runtime: None,
        poster_local_path: None,
        overview,
        preferred_quality,
        added_at: String::new(),
        is_available: false,
        available_at: None,
        notified_read: false,
        notified_cleared: false,
        last_seen_season: None,
        last_seen_episode: None,
        latest_release_label: None,
        original_language: None,
        origin_country: vec![],
    };

    if let Ok(m) = tmdb::fetch_torrent_tmdb_match(
        settings.effective_tmdb_api_key(),
        &state.cache_dir,
        &format!("wish_{}_{}", endpoint, tmdb_id),
        &title,
        endpoint,
        year,
        None,
        Some(tmdb_id),
    )
    .await
    {
        item.title = m.title;
        item.year = m.year.or(year);
        item.director = m.director;
        item.genres = m.genres;
        item.runtime = m.runtime;
        item.poster_local_path = m.poster_local_path;
    }

    if let Some((lang, countries)) =
        tmdb::fetch_title_facets(settings.effective_tmdb_api_key(), tmdb_id, endpoint).await
    {
        item.original_language = lang;
        item.origin_country = countries;
    }

    state.db.upsert_want_to_download(&item)?;

    // For TV shows, baseline the latest currently available episode/season pack so we only
    // trigger an unread notification when a *newer* episode or season pack arrives.
    if endpoint == "tv" {
        if let Ok(opts) = search_torrents_for_title(
            state.clone(),
            tmdb_id,
            None,
            "tv".to_string(),
            item.title.clone(),
            item.year,
            None,
            None,
            None,
        )
        .await
        {
            let filtered_opts: Vec<UnifiedTorrentOption> = opts
                .into_iter()
                .filter(|opt| {
                    quality_matches_notification_filter(
                        &settings.notification_quality,
                        &opt.quality,
                        &opt.title,
                    )
                })
                .collect();
            if let Some((s, e, label)) = compute_highest_tv_release(&filtered_opts) {
                let _ = state.db.set_want_to_download_tv_progress(
                    tmdb_id,
                    "tv",
                    s,
                    e,
                    &label,
                    true,
                );
            }
        }
    }

    Ok(())
}

#[tauri::command]
pub(crate) fn remove_want_to_download(
    state: State<AppState>,
    tmdb_id: i64,
    media_type: String,
) -> Result<(), String> {
    state.db.remove_want_to_download(tmdb_id, &media_type)
}

/// Adds a local custom title (library row without a TMDB id) to Notifying.
/// The wishlist row is stored under the `media:{id}` external key so it can be
/// listed, refreshed and removed by key instead of by TMDB id.
#[tauri::command]
pub(crate) async fn add_local_title_want_to_download(
    state: State<'_, AppState>,
    media_id: i64,
) -> Result<(), String> {
    if media_id <= 0 {
        return Err("Invalid media id".to_string());
    }
    let settings = state.db.get_settings()?;
    let item = state.db.get_media_detail(media_id)?.item;
    let media_type = if item.media_type == "tv" { "tv" } else { "movie" }.to_string();
    let external_key = crate::db::wishlist::local_media_external_key(media_id);
    let row = WantToDownloadItem {
        id: 0,
        tmdb_id: None,
        imdb_id: item.imdb_id.clone(),
        external_key: Some(external_key.clone()),
        media_type: media_type.clone(),
        title: item.title.clone(),
        year: item.year,
        director: item.director.clone(),
        genres: item.genres.clone(),
        runtime: item.runtime,
        poster_local_path: item.poster_local_path.clone(),
        overview: item.overview.clone(),
        preferred_quality: None,
        added_at: String::new(),
        is_available: false,
        available_at: None,
        notified_read: false,
        notified_cleared: false,
        last_seen_season: None,
        last_seen_episode: None,
        latest_release_label: None,
        original_language: item.original_language.clone(),
        origin_country: item.origin_country.clone(),
    };
    state.db.upsert_want_to_download(&row)?;

    // Same TV baseline as TMDB-backed rows: remember the newest release that
    // exists right now so only future episodes/packs raise a notification.
    if media_type == "tv" {
        if let Ok(opts) = search_torrents_for_title(
            state.clone(),
            -media_id,
            row.imdb_id.clone(),
            "tv".to_string(),
            row.title.clone(),
            row.year,
            None,
            None,
            None,
        )
        .await
        {
            let filtered_opts: Vec<UnifiedTorrentOption> = opts
                .into_iter()
                .filter(|opt| {
                    quality_matches_notification_filter(
                        &settings.notification_quality,
                        &opt.quality,
                        &opt.title,
                    )
                })
                .collect();
            if let Some((s, e, label)) = compute_highest_tv_release(&filtered_opts) {
                let _ = state.db.set_want_to_download_tv_progress_by_key(
                    &external_key,
                    "tv",
                    s,
                    e,
                    &label,
                    true,
                );
            }
        }
    }

    Ok(())
}

#[tauri::command]
pub(crate) fn remove_local_title_want_to_download(
    state: State<AppState>,
    media_id: i64,
    media_type: String,
) -> Result<(), String> {
    if media_id <= 0 {
        return Ok(());
    }
    state.db.remove_want_to_download_by_key(
        &crate::db::wishlist::local_media_external_key(media_id),
        &media_type,
    )
}

#[tauri::command]
pub(crate) async fn refresh_wishlist_availability(
    app: tauri::AppHandle,
    state: State<'_, AppState>,
    baseline_only: Option<bool>,
) -> Result<Vec<WantToDownloadItem>, String> {
    use tauri_plugin_notification::NotificationExt;

    let baseline = baseline_only.unwrap_or(false);
    let settings = state.db.get_settings()?;
    let mut items = state.db.list_want_to_download()?;

    // Backfill missing metadata (poster, director, genres) for any wishlist items
    for item in &mut items {
        let missing_poster = item
            .poster_local_path
            .as_deref()
            .map(|p| p.trim().is_empty() || !std::path::Path::new(p).exists())
            .unwrap_or(true);
        let missing_meta = item.director.is_none() || item.genres.is_empty();
        if missing_poster || missing_meta {
            let Some(tid) = item.tmdb_id else {
                continue;
            };
            let endpoint = if item.media_type == "tv" { "tv" } else { "movie" };
            if let Ok(m) = tmdb::fetch_torrent_tmdb_match(
                settings.effective_tmdb_api_key(),
                &state.cache_dir,
                &format!("wish_{}_{}", endpoint, tid),
                &item.title,
                endpoint,
                item.year,
                None,
                Some(tid),
            )
            .await
            {
                item.title = m.title;
                item.year = m.year.or(item.year);
                if m.director.is_some() {
                    item.director = m.director;
                }
                if !m.genres.is_empty() {
                    item.genres = m.genres;
                }
                if m.runtime.is_some() {
                    item.runtime = m.runtime;
                }
                if m.poster_local_path.is_some() {
                    item.poster_local_path = m.poster_local_path;
                }
                let _ = state.db.upsert_want_to_download(item);
            }
        }
    }

    let movie_inputs: Vec<AvailabilityCheckInput> = items
        .iter()
        .filter(|i| i.media_type != "tv")
        .filter_map(|i| {
            wishlist_tmdb_sentinel(i).map(|tid| AvailabilityCheckInput {
                tmdb_id: tid,
                imdb_id: i.imdb_id.clone(),
                media_type: i.media_type.clone(),
                title: i.title.clone(),
                year: i.year,
            })
        })
        .collect();

    if !movie_inputs.is_empty() {
        let map = check_availability_internal(
            state.clone(),
            movie_inputs,
            false,
            Some(&settings.notification_quality),
            false,
            true,
        )
        .await?;
        for i in items.iter().filter(|i| i.media_type != "tv") {
            let Some(tid) = wishlist_tmdb_sentinel(i) else {
                continue;
            };
            let key = format!("{}-{}", i.media_type, tid);
            if let Some(&avail) = map.get(&key) {
                let result = if let Some(media_id) = wishlist_local_media_id(i) {
                    state.db.set_want_to_download_availability_by_key(
                        &crate::db::wishlist::local_media_external_key(media_id),
                        &i.media_type,
                        avail,
                        baseline,
                    )
                } else {
                    state.db.set_want_to_download_availability(
                        tid,
                        &i.media_type,
                        avail,
                        baseline,
                    )
                };
                let _ = result;
            }
        }
    }

    for i in items.iter().filter(|i| i.media_type == "tv") {
        let Some(tid) = wishlist_tmdb_sentinel(i) else {
            continue;
        };
        let local_media_id = wishlist_local_media_id(i);
        if let Ok(opts) = search_torrents_for_title(
            state.clone(),
            tid,
            i.imdb_id.clone(),
            "tv".to_string(),
            i.title.clone(),
            i.year,
            None,
            None,
            None,
        )
        .await
        {
            let filtered_opts: Vec<UnifiedTorrentOption> = opts
                .into_iter()
                .filter(|opt| {
                    quality_matches_notification_filter(
                        &settings.notification_quality,
                        &opt.quality,
                        &opt.title,
                    )
                })
                .collect();
            if let Some((s, e, label)) = compute_highest_tv_release(&filtered_opts) {
                let result = if let Some(media_id) = local_media_id {
                    state.db.set_want_to_download_tv_progress_by_key(
                        &crate::db::wishlist::local_media_external_key(media_id),
                        &i.media_type,
                        s,
                        e,
                        &label,
                        baseline,
                    )
                } else {
                    state.db.set_want_to_download_tv_progress(
                        tid,
                        &i.media_type,
                        s,
                        e,
                        &label,
                        baseline,
                    )
                };
                let _ = result;
            } else {
                let result = if let Some(media_id) = local_media_id {
                    state.db.set_want_to_download_availability_by_key(
                        &crate::db::wishlist::local_media_external_key(media_id),
                        &i.media_type,
                        false,
                        baseline,
                    )
                } else {
                    state.db.set_want_to_download_availability(
                        tid,
                        &i.media_type,
                        false,
                        baseline,
                    )
                };
                let _ = result;
            }
        }
    }

    let updated = state.db.list_want_to_download()?;

    // Fire Windows desktop notification for items that newly became available or got a new TV episode/pack
    let mut newly_ready: Vec<String> = Vec::new();
    for u in &updated {
        if !u.is_available || u.notified_read {
            continue;
        }
        let prev = items.iter().find(|p| {
            p.tmdb_id == u.tmdb_id
                && p.external_key == u.external_key
                && p.media_type == u.media_type
        });
        let changed = match prev {
            Some(p) => {
                !p.is_available
                    || (u.media_type == "tv" && u.latest_release_label != p.latest_release_label)
            }
            None => true,
        };
        if changed {
            if u.media_type == "tv" {
                if let Some(lbl) = &u.latest_release_label {
                    newly_ready.push(format!("{} ({})", u.title, lbl));
                    continue;
                }
            }
            newly_ready.push(u.title.clone());
        }
    }

    if !baseline && !newly_ready.is_empty() {
        let body = if newly_ready.len() == 1 {
            format!("{} is now available to download.", newly_ready[0])
        } else {
            format!(
                "{} new releases available: {}",
                newly_ready.len(),
                newly_ready.join(", ")
            )
        };
        let _ = app
            .notification()
            .builder()
            .title("Watchflow")
            .body(&body)
            .show();
    }

    Ok(updated)
}

#[tauri::command]
pub(crate) fn mark_wishlist_notification_read(
    state: State<AppState>,
    tmdb_id: Option<i64>,
    external_key: Option<String>,
    media_type: Option<String>,
) -> Result<(), String> {
    state.db.mark_wishlist_notification_read(
        tmdb_id,
        external_key.as_deref(),
        media_type.as_deref(),
    )
}

#[tauri::command]
pub(crate) fn clear_wishlist_notification(
    state: State<AppState>,
    tmdb_id: Option<i64>,
    external_key: Option<String>,
    media_type: Option<String>,
) -> Result<(), String> {
    state.db.clear_want_to_download_notification(
        tmdb_id,
        external_key.as_deref(),
        media_type.as_deref(),
    )
}
