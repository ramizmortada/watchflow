use crate::availability::{
    check_availability_internal, search_torrents_for_title as search_torrents_for_title_domain,
    AvailabilityCheckInput,
};
use crate::models::*;
use crate::AppState;
use tauri::State;

#[tauri::command]
pub(crate) fn mark_title_available(
    state: State<'_, AppState>,
    media_type: String,
    tmdb_id: i64,
) -> Result<(), String> {
    let cache_key = format!("avail:{}:{}:any", media_type, tmdb_id);
    state.db.set_cached_response(&cache_key, "1", 6 * 3600);
    Ok(())
}

#[tauri::command]
pub(crate) async fn check_discover_availability(
    state: State<'_, AppState>,
    items: Vec<AvailabilityCheckInput>,
) -> Result<std::collections::HashMap<String, bool>, String> {
    check_availability_internal(state, items, true, None, false, true).await
}

/// Manual "Check availability" recheck: bypasses cached negative answers,
/// searches the same sources as the detail page (including Stremio add-ons),
/// caches the fresh result, and syncs Notifying rows.
#[tauri::command]
pub(crate) async fn recheck_discover_availability(
    state: State<'_, AppState>,
    items: Vec<AvailabilityCheckInput>,
) -> Result<std::collections::HashMap<String, bool>, String> {
    check_availability_internal(state, items, true, None, true, true).await
}

#[tauri::command]
pub(crate) async fn search_torrents_for_title(
    state: State<'_, AppState>,
    tmdb_id: i64,
    imdb_id: Option<String>,
    media_type: String,
    title: String,
    year: Option<i32>,
    season: Option<i32>,
    episode: Option<i32>,
    custom_query: Option<String>,
) -> Result<Vec<UnifiedTorrentOption>, String> {
    search_torrents_for_title_domain(
        state,
        tmdb_id,
        imdb_id,
        media_type,
        title,
        year,
        season,
        episode,
        custom_query,
    )
    .await
}
