use crate::tmdb::{resolve_tmdb_episodes};
use crate::AppState;
use crate::models;
use tauri::State;

// --- Playback progress: resume points (plan B1 / §1.8) ---

/// Resume point and start position for one playable (`duration_ms` is the
/// duration known for the playable now, when there is one).
#[tauri::command]
pub(crate) fn get_playback_state(
    state: State<AppState>,
    media_item_id: i64,
    season_number: i32,
    episode_number: i32,
    duration_ms: Option<i64>,
) -> Result<models::PlaybackState, String> {
    state
        .db
        .get_playback_state(media_item_id, season_number, episode_number, duration_ms)
}

/// Saves a player heartbeat; `watch_seconds` is the played time since the
/// previous save (0 for pause/seek/close saves).
#[tauri::command]
pub(crate) fn save_playback_progress(
    state: State<AppState>,
    media_item_id: i64,
    season_number: i32,
    episode_number: i32,
    position_ms: i64,
    duration_ms: Option<i64>,
    watch_seconds: i64,
) -> Result<(), String> {
    state.db.save_playback_progress(
        media_item_id,
        season_number,
        episode_number,
        position_ms,
        duration_ms,
        watch_seconds,
    )
}

/// Clears the resume point (X on a shelf card, Start over in the player).
#[tauri::command]
pub(crate) fn clear_playback_state(
    state: State<AppState>,
    media_item_id: i64,
    season_number: i32,
    episode_number: i32,
) -> Result<(), String> {
    state
        .db
        .clear_playback_state(media_item_id, season_number, episode_number)
}

/// X on a home-shelf card (plan 1.6): clears only the bookmark. Ticks and
/// title status are untouched.
#[tauri::command]
pub(crate) fn dismiss_bookmark(
    state: State<AppState>,
    media_item_id: i64,
    season_number: i32,
    episode_number: i32,
) -> Result<(), String> {
    state
        .db
        .dismiss_bookmark(media_item_id, season_number, episode_number)
}

/// Resumable paused bookmarks of one title, newest first (episode progress
/// bars and play-button labels on the title page, plan 1.9).
#[tauri::command]
pub(crate) fn list_title_bookmarks(
    state: State<AppState>,
    media_item_id: i64,
) -> Result<Vec<models::PlaybackProgress>, String> {
    state.db.list_title_bookmarks(media_item_id)
}

/// Home shelf (plan 1.6): paused cards split by title status plus a Next
/// Episode card per Active show without a paused card (plan 1.4). At most 12
/// cards per section; a show whose TMDB episode list cannot be loaded gets no
/// Next Episode card.
#[tauri::command]
pub(crate) async fn list_home_shelf(state: State<'_, AppState>) -> Result<models::HomeShelf, String> {
    let db = state.db.clone();
    let (continue_watching, continue_rewatching) =
        tokio::task::spawn_blocking(move || db.list_home_shelf_paused())
            .await
            .map_err(|e| e.to_string())??;
    let mut next_episode = Vec::new();
    let shows = state.db.list_next_episode_shows().unwrap_or_default();
    for show in shows {
        if next_episode.len() >= 12 {
            break;
        }
        let seeds = resolve_tmdb_episodes(&state, show.tmdb_id).await;
        if seeds.is_empty() {
            continue;
        }
        if let Ok(Some(card)) = state.db.next_episode_for_show(&show, &seeds) {
            next_episode.push(card);
        }
    }
    Ok(models::HomeShelf {
        continue_watching,
        next_episode,
        continue_rewatching,
    })
}

/// Next Episode of one show for its title page (plan 1.4 / B6): only for an
/// Active TV show with a TMDB id and no paused bookmark; anchor = latest
/// ticked episode, next unticked after it, gap fallback; None when everything
/// is ticked or the TMDB episode list is unavailable. Reads only — never
/// changes ticks, status or the planned "Up Next" priority.
#[tauri::command]
pub(crate) async fn get_show_next_episode(
    state: State<'_, AppState>,
    media_item_id: i64,
) -> Result<Option<models::NextEpisodeCard>, String> {
    let Some(show) = state.db.next_episode_show(media_item_id)? else {
        return Ok(None);
    };
    let seeds = resolve_tmdb_episodes(&state, show.tmdb_id).await;
    if seeds.is_empty() {
        return Ok(None);
    }
    state.db.next_episode_for_show(&show, &seeds)
}

/// Player completion (plan R5): ticks the TV episode or movie file only when
/// not already watched, recomputes only when newly ticked, and stamps the
/// playable's bookmark row finished.
#[allow(clippy::too_many_arguments)]
#[tauri::command]
pub(crate) fn complete_playable(
    state: State<AppState>,
    media_item_id: i64,
    season_number: i32,
    episode_number: i32,
    episode_title: Option<String>,
    runtime: Option<i32>,
    file_id: Option<i64>,
    duration_ms: Option<i64>,
) -> Result<models::PlaybackCompletionOutcome, String> {
    state.db.complete_playable(
        media_item_id,
        season_number,
        episode_number,
        episode_title.as_deref(),
        runtime,
        file_id,
        duration_ms,
    )
}

/// Undoes one playback completion; turns the finished progress row back into
/// a paused bookmark at `position_ms`.
#[tauri::command]
pub(crate) fn undo_playback_completion(
    state: State<AppState>,
    media_item_id: i64,
    season_number: i32,
    episode_number: i32,
    position_ms: i64,
) -> Result<(), String> {
    state
        .db
        .undo_playback_completion(media_item_id, season_number, episode_number, position_ms)
}

#[tauri::command]
pub(crate) fn get_watched_episodes(
    state: State<AppState>,
    media_item_id: i64,
) -> Result<Vec<models::WatchedEpisode>, String> {
    state.db.get_watched_episodes(media_item_id)
}

/// Ticks an episode watched; returns `true` only when it was newly ticked
/// (ticking twice changes nothing).
#[tauri::command]
pub(crate) fn mark_episode_watched(
    state: State<AppState>,
    media_item_id: i64,
    season_number: i32,
    episode_number: i32,
    episode_title: Option<String>,
    runtime: Option<i32>,
) -> Result<bool, String> {
    state.db.mark_episode_watched(
        media_item_id,
        season_number,
        episode_number,
        episode_title.as_deref(),
        runtime,
    )
}

/// Removes an episode's watched tick (no-op when it was not ticked).
#[tauri::command]
pub(crate) fn unmark_episode_watched(
    state: State<AppState>,
    media_item_id: i64,
    season_number: i32,
    episode_number: i32,
) -> Result<(), String> {
    state
        .db
        .unmark_episode_watched(media_item_id, season_number, episode_number)
}

#[tauri::command]
pub(crate) fn mark_season_watched(
    state: State<AppState>,
    media_item_id: i64,
    season_number: i32,
    episodes: Vec<models::EpisodeRefInput>,
    watched: bool,
) -> Result<(), String> {
    state
        .db
        .mark_season_watched(media_item_id, season_number, &episodes, watched)
}
