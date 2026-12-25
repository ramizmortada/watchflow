use crate::tmdb::{resolve_show_episodes};
use crate::AppState;
use crate::models;
use crate::tmdb;
use tauri::State;

#[tauri::command]
pub(crate) async fn save_entry(
    state: State<'_, AppState>,
    input: models::SaveEntryInput,
) -> Result<models::SaveEntryResult, String> {
    // Resolve the show's episode list only when this entry may complete a TV
    // title: an explicit Completed status, or a tier with no status on a title
    // that is not already Completed (the implicit Completed rule in save_entry).
    let requested = input
        .status
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty() && *s != "none");
    let tier = input
        .tier
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty());
    let mut episodes = Vec::new();
    if requested == Some("completed") || (requested.is_none() && tier.is_some()) {
        let is_completed_entry = requested == Some("completed");
        if let Ok(detail) = state.db.get_media_detail(input.media_item_id) {
            if detail.item.media_type == "tv"
                && (is_completed_entry || detail.item.track_status != "completed")
            {
                episodes = resolve_show_episodes(&state, input.media_item_id).await;
            }
        }
    }
    state.db.save_entry(&input, &episodes)
}

#[tauri::command]
pub(crate) fn delete_entry(state: State<AppState>, entry_id: i64) -> Result<(), String> {
    state.db.delete_entry(entry_id)
}

#[tauri::command]
pub(crate) fn bulk_delete_entries(
    state: State<AppState>,
    entry_ids: Vec<i64>,
) -> Result<usize, String> {
    state.db.bulk_delete_entries(&entry_ids)
}

#[tauri::command]
pub(crate) fn list_entries_for_media(
    state: State<AppState>,
    media_item_id: i64,
) -> Result<Vec<models::Entry>, String> {
    state.db.list_entries_for_media(media_item_id)
}

#[tauri::command]
pub(crate) fn get_unified_diary(
    state: State<AppState>,
    query: models::DiaryQuery,
) -> Result<models::DiaryResponse, String> {
    state.db.get_unified_diary(&query)
}

#[tauri::command]
pub(crate) fn list_all_entries(
    state: State<AppState>,
    query: models::EntriesQuery,
) -> Result<Vec<models::DiaryEntryItem>, String> {
    state.db.list_all_entries(&query)
}

#[tauri::command]
pub(crate) fn list_diary_activity(
    state: State<AppState>,
) -> Result<Vec<models::DiaryActivityRow>, String> {
    state.db.list_diary_activity()
}

#[allow(clippy::too_many_arguments)]
#[tauri::command]
pub(crate) async fn import_tracker_item(
    state: State<'_, AppState>,
    tmdb_id: Option<i64>,
    external_id: Option<String>,
    media_id: Option<i64>,
    media_type: String,
    title: String,
    year: Option<i32>,
    status: Option<String>,
    want_to_watch: Option<bool>,
    planned_priority: Option<String>,
    tier: Option<String>,
    added_at: Option<String>,
    completed_at: Option<String>,
    skip_existing: bool,
    letterboxd_url: Option<String>,
) -> Result<(i64, bool), String> {
    let media_id = match media_id {
        Some(id) => id,
        None => state.db.ensure_imported_media_item(
            tmdb_id,
            external_id.as_deref(),
            &media_type,
            &title,
            year,
            None,
        )?,
    };

    // Store the Letterboxd link on every imported title (TMDB-matched,
    // local-matched, or custom). Existing user edits are kept.
    if let Some(url) = letterboxd_url.as_deref() {
        let _ = state.db.set_letterboxd_url_if_missing(media_id, url);
    }

    if let Some(tid) = tmdb_id {
        let needs_enrich = state
            .db
            .get_media_detail(media_id)
            .map(|d| {
                d.item.poster_local_path.is_none()
                    || (media_type == "tv" && d.item.total_episodes_meta.is_none())
            })
            .unwrap_or(false)
            && !state.db.is_manual_metadata(media_id);
        if needs_enrich {
            let settings = state.db.get_settings()?;
            let _ = tmdb::apply_tmdb_match(
                &state.db,
                &state.cache_dir,
                settings.effective_tmdb_api_key(),
                media_id,
                tid,
                &media_type,
            )
            .await;
        }
    }

    let updated = state.db.apply_imported_tracker_fields(
        media_id,
        status.as_deref(),
        want_to_watch,
        planned_priority.as_deref(),
        tier.as_deref(),
        added_at.as_deref(),
        completed_at.as_deref(),
        skip_existing,
    )?;
    Ok((media_id, updated))
}

#[tauri::command]
pub(crate) fn import_watched_episodes(
    state: State<AppState>,
    media_item_id: i64,
    episodes: Vec<models::ImportEpisodeInput>,
) -> Result<usize, String> {
    state.db.import_watched_episodes(media_item_id, &episodes)
}

#[tauri::command]
pub(crate) fn save_text_file(path: String, content: String) -> Result<(), String> {
    std::fs::write(&path, content.as_bytes()).map_err(|e| e.to_string())
}
