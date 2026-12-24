use crate::tmdb::{resolve_show_episodes};
use crate::models::*;
use crate::AppState;
use crate::db;
use crate::gemini;
use crate::models;
use crate::scanner;
use crate::tmdb;
use tauri::State;

#[tauri::command]
pub(crate) async fn list_media(state: State<'_, AppState>, query: MediaQuery) -> Result<Vec<MediaItem>, String> {
    let db = state.db.clone();
    tokio::task::spawn_blocking(move || db.list_media(&query))
        .await
        .map_err(|e| e.to_string())?
}

#[tauri::command]
pub(crate) async fn get_media_detail(
    state: State<'_, AppState>,
    media_id: i64,
) -> Result<MediaDetail, String> {
    let db = state.db.clone();
    tokio::task::spawn_blocking(move || {
        let mut detail = db.get_media_detail(media_id)?;
        let missing: Vec<(i64, String)> = detail
            .files
            .iter()
            .filter(|f| f.duration_secs.is_none())
            .map(|f| (f.id, f.file_path.clone()))
            .collect();

        if !missing.is_empty() {
            let mut updates = Vec::new();
            for (fid, fpath) in missing {
                if let Some(secs) = scanner::get_video_duration_secs(std::path::Path::new(&fpath)) {
                    updates.push((fid, secs));
                }
            }
            if !updates.is_empty() {
                if let Ok(conn) = db.conn.lock() {
                    for (fid, secs) in &updates {
                        let _ = conn.execute(
                            "UPDATE media_files SET duration_secs = ?1 WHERE id = ?2",
                            rusqlite::params![secs, fid],
                        );
                    }
                }
                for f in &mut detail.files {
                    if let Some((_, secs)) = updates.iter().find(|(id, _)| *id == f.id) {
                        f.duration_secs = Some(*secs);
                    }
                }
            }
        }
        Ok(detail)
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
pub(crate) async fn get_filter_options(
    state: State<'_, AppState>,
    media_type: Option<String>,
) -> Result<FilterOptions, String> {
    let db = state.db.clone();
    tokio::task::spawn_blocking(move || db.get_filter_options(media_type.as_deref()))
        .await
        .map_err(|e| e.to_string())?
}

#[tauri::command]
pub(crate) fn set_watch_status(
    state: State<AppState>,
    media_id: i64,
    status: String,
) -> Result<(), String> {
    state.db.set_watch_status(media_id, &status)
}

/// Every explicit status change. When the target is Completed on a TV show,
/// the show's TMDB episode list is resolved first so the DB helper can tick
/// the remaining episodes (plan §1.2.1).
#[tauri::command]
pub(crate) async fn set_media_status(
    state: State<'_, AppState>,
    media_id: i64,
    status: String,
    want_to_watch: Option<bool>,
    planned_priority: Option<String>,
) -> Result<models::TrackStatusOutcome, String> {
    db::validate_track_status(&status)?;
    let episodes = if status == "completed" {
        resolve_show_episodes(&state, media_id).await
    } else {
        Vec::new()
    };
    state.db.set_media_status(
        media_id,
        &status,
        want_to_watch,
        planned_priority.as_deref(),
        &episodes,
    )
}

/// "Mark Completed" on the title page: user-initiated Completed with TV
/// backfill and Undo support (plan §1.2.1).
#[tauri::command]
pub(crate) async fn complete_title_manually(
    state: State<'_, AppState>,
    media_id: i64,
    want_to_watch: Option<bool>,
    planned_priority: Option<String>,
) -> Result<models::TrackStatusOutcome, String> {
    let episodes = resolve_show_episodes(&state, media_id).await;
    state.db.complete_title_manually(
        media_id,
        want_to_watch,
        planned_priority.as_deref(),
        &episodes,
    )
}

#[tauri::command]
pub(crate) fn undo_manual_completion(state: State<AppState>, media_id: i64) -> Result<(), String> {
    state.db.undo_manual_completion(media_id)
}

#[tauri::command]
pub(crate) fn toggle_want_to_watch(
    state: State<AppState>,
    media_id: i64,
    planned_priority: Option<Option<String>>,
) -> Result<bool, String> {
    let prio = planned_priority.as_ref().map(|inner| inner.as_deref());
    state.db.toggle_want_to_watch(media_id, prio)
}

#[tauri::command]
pub(crate) fn set_planned_priority(
    state: State<AppState>,
    media_id: i64,
    priority: Option<String>,
) -> Result<(), String> {
    state
        .db
        .set_planned_priority(media_id, priority.as_deref())
}

#[tauri::command]
pub(crate) fn toggle_favorite(state: State<AppState>, media_id: i64) -> Result<bool, String> {
    state.db.toggle_favorite(media_id)
}

#[tauri::command]
pub(crate) async fn set_media_tier(
    state: State<'_, AppState>,
    media_id: i64,
    tier: Option<String>,
) -> Result<models::TrackStatusOutcome, String> {
    db::validate_tier(tier.as_deref())?;
    let has_tier = tier
        .as_deref()
        .map(str::trim)
        .map(|s| !s.is_empty())
        .unwrap_or(false);
    // Applying a tier implies Completed unless the title already is Completed
    // (clearing a tier never changes status), so only fetch the show's episode
    // list in that case.
    let needs_episodes = has_tier
        && state
            .db
            .get_track_status(media_id)
            .map(|s| s != "completed")
            .unwrap_or(false);
    let episodes = if needs_episodes {
        resolve_show_episodes(&state, media_id).await
    } else {
        Vec::new()
    };
    state.db.set_media_tier(media_id, tier.as_deref(), &episodes)
}

#[tauri::command]
pub(crate) fn clear_media_tracking(state: State<AppState>, media_id: i64) -> Result<(), String> {
    state.db.clear_media_tracking(media_id)
}

#[tauri::command]
pub(crate) fn unlink_media_file(state: State<AppState>, file_id: i64) -> Result<i64, String> {
    state.db.unlink_media_file(file_id)
}

#[tauri::command]
pub(crate) fn ignore_media_file(state: State<AppState>, file_id: i64) -> Result<(), String> {
    state.db.ignore_media_file(file_id)
}

#[tauri::command]
pub(crate) fn check_rewatch_status(
    state: State<AppState>,
    media_item_id: i64,
) -> Result<models::RewatchInfo, String> {
    state.db.check_rewatch_status(media_item_id)
}

#[tauri::command]
pub(crate) fn set_mood(state: State<AppState>, media_id: i64, mood: String) -> Result<(), String> {
    state.db.set_mood(media_id, &mood)
}

#[tauri::command]
pub(crate) async fn auto_categorize_moods(
    state: State<'_, AppState>,
) -> Result<models::AutoCategorizeResult, String> {
    if let Ok(settings) = state.db.get_settings() {
        let _ = tmdb::backfill_missing_keywords(&state.db, settings.effective_tmdb_api_key()).await;
    }
    state.db.auto_categorize_moods()
}

#[tauri::command]
pub(crate) async fn suggest_moods_with_ai(
    app: tauri::AppHandle,
    state: State<'_, AppState>,
    scope: String,
    media_ids: Option<Vec<i64>>,
) -> Result<Vec<models::AiMoodSuggestion>, String> {
    tokio::select! {
        res = gemini::suggest_moods_with_ai(&app, &state.db, &scope, media_ids) => res,
        _ = state.ai_cancel.notified() => Err("Cancelled".to_string()),
    }
}

#[tauri::command]
pub(crate) fn apply_mood_updates(
    state: State<AppState>,
    updates: Vec<models::MoodUpdateItem>,
) -> Result<usize, String> {
    state.db.apply_mood_updates(&updates)
}

#[tauri::command]
pub(crate) fn set_file_watched(
    state: State<AppState>,
    file_id: i64,
    watched: bool,
) -> Result<(), String> {
    state.db.set_file_watched(file_id, watched)
}
