use crate::db::Database;
use crate::models::*;
use crate::AppState;
use crate::folder_icon;
use crate::metadata;
use crate::models;
use crate::scanner;
use crate::tmdb;
use tauri::State;
use tauri::Emitter;

#[tauri::command]
pub(crate) async fn search_tmdb(
    state: State<'_, AppState>,
    query: String,
    media_type: String,
    year: Option<i32>,
) -> Result<Vec<TmdbSearchCandidate>, String> {
    let settings = state.db.get_settings()?;
    tmdb::search_candidates(settings.effective_tmdb_api_key(), &query, &media_type, year).await
}

#[tauri::command]
pub(crate) async fn fix_tmdb_match(
    state: State<'_, AppState>,
    media_id: i64,
    tmdb_id: i64,
    media_type: String,
) -> Result<(), String> {
    let settings = state.db.get_settings()?;
    tmdb::apply_tmdb_match(
        &state.db,
        &state.cache_dir,
        settings.effective_tmdb_api_key(),
        media_id,
        tmdb_id,
        &media_type,
    )
    .await
}

#[tauri::command]
pub(crate) async fn import_folder_as_title(
    state: State<'_, AppState>,
    folder_path: String,
    media_type: String,
    title_or_tmdb: String,
    year: Option<i32>,
) -> Result<i64, String> {
    scanner::import_folder_as_title(
        &state.db,
        &state.cache_dir,
        &folder_path,
        &media_type,
        &title_or_tmdb,
        year,
    )
    .await
}

#[tauri::command]
pub(crate) async fn get_tmdb_posters(
    state: State<'_, AppState>,
    tmdb_id: i64,
    media_type: String,
) -> Result<Vec<TmdbPosterOption>, String> {
    let settings = state.db.get_settings()?;
    tmdb::get_tmdb_posters(settings.effective_tmdb_api_key(), tmdb_id, &media_type).await
}

#[tauri::command]
pub(crate) async fn set_custom_poster(
    state: State<'_, AppState>,
    item_id: i64,
    tmdb_id: i64,
    media_type: String,
    tmdb_file_path: String,
) -> Result<String, String> {
    tmdb::set_custom_poster(
        &state.db,
        &state.cache_dir,
        item_id,
        tmdb_id,
        &media_type,
        &tmdb_file_path,
    )
    .await
}

#[tauri::command]
pub(crate) async fn apply_folder_posters(
    app: tauri::AppHandle,
    state: State<'_, AppState>,
    media_ids: Vec<i64>,
) -> Result<usize, String> {
    let db = state.db.clone();
    tokio::task::spawn_blocking(move || {
        let total = media_ids.len();
        let mut applied = 0usize;

        for (idx, id) in media_ids.into_iter().enumerate() {
            let info: Option<(String, Option<String>)> = {
                let conn = db.conn.lock().map_err(|e| e.to_string())?;
                conn.query_row(
                    "SELECT title, poster_local_path FROM media_items WHERE id = ?1",
                    rusqlite::params![id],
                    |r| Ok((r.get(0)?, r.get(1)?)),
                )
                .ok()
            };

            let title = info
                .as_ref()
                .map(|(t, _)| t.as_str())
                .unwrap_or("Unknown");
            let _ = app.emit(
                "scan-progress",
                ScanProgress {
                    stage: "applying_posters".to_string(),
                    message: format!("Applying folder poster: {}", title),
                    current: idx + 1,
                    total,
                },
            );

            if let Some((_, Some(p))) = info {
                if folder_icon::apply_item_folder_poster(&db, id, &p).is_ok() {
                    applied += 1;
                }
            }
        }

        let _ = app.emit(
            "scan-progress",
            ScanProgress {
                stage: "done".to_string(),
                message: format!("Updated folder posters for {} of {} item(s)", applied, total),
                current: applied,
                total,
            },
        );
        Ok(applied)
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
pub(crate) async fn reset_folder_posters(
    state: State<'_, AppState>,
    media_ids: Vec<i64>,
) -> Result<usize, String> {
    let db = state.db.clone();
    tokio::task::spawn_blocking(move || {
        let mut reset = 0usize;
        for id in media_ids {
            if folder_icon::reset_item_folder_poster(&db, id).is_ok() {
                reset += 1;
            }
        }
        Ok(reset)
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
pub(crate) async fn get_director_avatars(
    state: State<'_, AppState>,
    names: Vec<String>,
) -> Result<std::collections::HashMap<String, Option<String>>, String> {
    let settings = state.db.get_settings()?;
    if !metadata::service::is_tmdb_byok_active(&settings) {
        return Ok(std::collections::HashMap::new());
    }
    Ok(tmdb::fetch_director_avatars(settings.effective_tmdb_api_key(), &state.cache_dir, names).await)
}

#[tauri::command]
pub(crate) async fn get_tmdb_person_filmography(
    state: State<'_, AppState>,
    name: String,
) -> Result<TmdbPersonProfile, String> {
    let settings = state.db.get_settings()?;
    if metadata::service::is_tmdb_byok_active(&settings) {
        return tmdb::fetch_person_filmography(&state.db, settings.effective_tmdb_api_key(), &name).await;
    }
    metadata::service::fetch_person_filmography_fallback(&state.db, &name).await
}

pub(super) async fn cached_tmdb_json<T, F, Fut>(
    db: &Database,
    cache_key: &str,
    ttl_secs: i64,
    fetch: F,
) -> Result<T, String>
where
    T: serde::Serialize + serde::de::DeserializeOwned,
    F: FnOnce() -> Fut,
    Fut: std::future::Future<Output = Result<T, String>>,
{
    if let Some(raw) = db.get_cached_response(cache_key) {
        if let Ok(parsed) = serde_json::from_str::<T>(&raw) {
            return Ok(parsed);
        }
    }
    let val = fetch().await?;
    if let Ok(raw) = serde_json::to_string(&val) {
        db.set_cached_response(cache_key, &raw, ttl_secs);
    }
    Ok(val)
}

#[tauri::command]
pub(crate) async fn get_tmdb_tv_seasons(
    state: State<'_, AppState>,
    tmdb_id: i64,
) -> Result<Vec<TmdbTvSeason>, String> {
    let settings = state.db.get_settings()?;
    let key = format!("tmdb:tv_seasons:{}", tmdb_id);
    cached_tmdb_json(&state.db, &key, 86_400, || {
        tmdb::fetch_tv_seasons(settings.effective_tmdb_api_key(), tmdb_id)
    })
    .await
}

#[tauri::command]
pub(crate) async fn get_tmdb_tv_season_episodes(
    state: State<'_, AppState>,
    tmdb_id: i64,
    season_number: i32,
) -> Result<Vec<TmdbTvEpisode>, String> {
    let settings = state.db.get_settings()?;
    let key = format!("tmdb:tv_ep:{}:{}", tmdb_id, season_number);
    cached_tmdb_json(&state.db, &key, 86_400, || {
        tmdb::fetch_tv_season_episodes(settings.effective_tmdb_api_key(), tmdb_id, season_number)
    })
    .await
}

/// Loads a TV show's episode list from TMDB (seasons via `fetch_tv_seasons`,
/// which excludes specials/season 0, episodes ascending inside each season).
/// Uses the same cache keys as the Episodes tab (`tmdb:tv_seasons:<id>`,
/// `tmdb:tv_ep:<id>:<season>`, 86_400 s). Returns an empty list when the list
/// cannot be loaded: never a partial list, so callers can treat empty as
/// "episode list unavailable".
pub(super) async fn resolve_tmdb_episodes(state: &AppState, tmdb_id: i64) -> Vec<models::EpisodeSeed> {
    let Ok(settings) = state.db.get_settings() else {
        return Vec::new();
    };
    let api_key = settings.effective_tmdb_api_key().to_string();
    let seasons_key = format!("tmdb:tv_seasons:{}", tmdb_id);
    let seasons = match cached_tmdb_json(&state.db, &seasons_key, 86_400, || {
        tmdb::fetch_tv_seasons(&api_key, tmdb_id)
    })
    .await
    {
        Ok(s) => s,
        Err(_) => return Vec::new(),
    };
    if seasons.is_empty() {
        return Vec::new();
    }
    let mut seeds = Vec::new();
    for season in seasons {
        let ep_key = format!("tmdb:tv_ep:{}:{}", tmdb_id, season.season_number);
        let episodes = match cached_tmdb_json(&state.db, &ep_key, 86_400, || {
            tmdb::fetch_tv_season_episodes(&api_key, tmdb_id, season.season_number)
        })
        .await
        {
            Ok(e) => e,
            // Never use a partial list: if any season fails, treat the whole
            // list as unavailable.
            Err(_) => return Vec::new(),
        };
        for ep in episodes {
            if ep.season_number <= 0 {
                continue;
            }
            seeds.push(models::EpisodeSeed {
                season_number: ep.season_number,
                episode_number: ep.episode_number,
                episode_title: Some(ep.name),
                runtime: ep.runtime,
            });
        }
    }
    seeds
}

/// Loads a TV show's episode list as backfill seeds for a user-initiated
/// Completed. Returns an empty list for movies or when the list cannot be
/// loaded, in which case only the status and local files are set
/// (plan §1.2.1 note).
pub(super) async fn resolve_show_episodes(state: &AppState, media_id: i64) -> Vec<models::EpisodeSeed> {
    let Ok(detail) = state.db.get_media_detail(media_id) else {
        return Vec::new();
    };
    if detail.item.media_type != "tv" {
        return Vec::new();
    }
    let Some(tmdb_id) = detail.item.tmdb_id else {
        return Vec::new();
    };
    resolve_tmdb_episodes(state, tmdb_id).await
}

#[tauri::command]
pub(crate) async fn get_tmdb_title_detail(
    state: State<'_, AppState>,
    tmdb_id: i64,
    media_type: String,
) -> Result<TmdbTitleDetail, String> {
    let settings = state.db.get_settings()?;
    let key = format!("tmdb:detail:{}:{}", media_type, tmdb_id);
    cached_tmdb_json(&state.db, &key, 86_400, || {
        tmdb::fetch_title_detail(settings.effective_tmdb_api_key(), tmdb_id, &media_type)
    })
    .await
}

#[tauri::command]
pub(crate) async fn resolve_tmdb_movie_by_imdb(
    state: State<'_, AppState>,
    imdb_id: String,
    title: String,
    year: Option<i32>,
) -> Result<Option<i64>, String> {
    let settings = state.db.get_settings()?;
    if let Some(id) = tmdb::find_movie_id_by_imdb(settings.effective_tmdb_api_key(), &imdb_id).await {
        return Ok(Some(id));
    }
    if !title.trim().is_empty() {
        if let Ok(candidates) =
            tmdb::search_candidates(settings.effective_tmdb_api_key(), &title, "movie", year).await
        {
            return Ok(candidates.into_iter().next().map(|c| c.tmdb_id));
        }
    }
    Ok(None)
}
