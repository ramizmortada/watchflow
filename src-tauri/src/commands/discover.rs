use crate::tmdb::{resolve_show_episodes};
use crate::models::*;
use crate::AppState;
use crate::db;
use crate::metadata;
use crate::models;
use crate::tmdb;
use tauri::State;

#[allow(clippy::too_many_arguments)]
#[tauri::command]
pub(crate) async fn track_discover_title(
    state: State<'_, AppState>,
    tmdb_id: Option<i64>,
    imdb_id: Option<String>,
    media_type: String,
    title: String,
    year: Option<i32>,
    overview: Option<String>,
    status: Option<String>,
    want_to_watch: Option<bool>,
    planned_priority: Option<String>,
    tier: Option<String>,
    toggle_fav: Option<bool>,
) -> Result<i64, String> {
    let clean_tmdb = tmdb_id.filter(|&id| id > 0);
    let clean_imdb = imdb_id
        .as_deref()
        .map(str::trim)
        .filter(|s| s.starts_with("tt"))
        .map(str::to_string);

    let media_id = if let Some(existing_id) = state.db.find_media_item_by_external_ids(
        clean_imdb.as_deref(),
        clean_tmdb,
        clean_imdb.as_deref(),
        Some(&title),
        year,
        &media_type,
    ) {
        let _ = state.db.attach_external_ids(
            existing_id,
            clean_imdb.as_deref(),
            clean_tmdb,
            clean_imdb.as_deref(),
        );
        existing_id
    } else if let Some(tid) = clean_tmdb {
        let id = state.db.ensure_discover_media_item(
            tid,
            &media_type,
            &title,
            year,
            overview.as_deref(),
        )?;
        let _ = state
            .db
            .attach_external_ids(id, clean_imdb.as_deref(), Some(tid), None);
        id
    } else {
        let id = state.db.ensure_imported_media_item(
            None,
            clean_imdb.as_deref(),
            &media_type,
            &title,
            year,
            overview.as_deref(),
        )?;
        let _ = state
            .db
            .attach_external_ids(id, clean_imdb.as_deref(), None, clean_imdb.as_deref());
        id
    };

    // Fetch full metadata + cache poster/backdrop locally for offline use
    let needs_enrich = state
        .db
        .get_media_detail(media_id)
        .map(|d| d.item.poster_local_path.is_none() || (media_type == "tv" && d.item.total_episodes_meta.is_none()))
        .unwrap_or(false)
        && !state.db.is_manual_metadata(media_id);
    if needs_enrich {
        let settings = state.db.get_settings()?;
        if let (Some(tid), true) = (clean_tmdb, metadata::service::is_tmdb_byok_active(&settings)) {
            let _ = tmdb::apply_tmdb_match(
                &state.db,
                &state.cache_dir,
                settings.effective_tmdb_api_key(),
                media_id,
                tid,
                &media_type,
            )
            .await;
        } else {
            let identity = models::MediaIdentity {
                imdb_id: clean_imdb.clone(),
                tmdb_id: clean_tmdb,
                external_id: clean_imdb.clone(),
            };
            if let Ok(detail) =
                metadata::service::fetch_detail(&settings, &identity, &media_type).await
            {
                let _ = metadata::service::apply_detail_to_media_item(
                    &state.db,
                    &state.cache_dir,
                    media_id,
                    &detail,
                )
                .await;
            }
        }
    }

    if let Some(ref t) = tier {
        db::validate_tier(Some(t))?;
    }

    if let Some(st) = status.as_deref() {
        db::validate_track_status(st)?;
        let episodes = if st == "completed" {
            resolve_show_episodes(&state, media_id).await
        } else {
            Vec::new()
        };
        state.db.set_media_status(
            media_id,
            st,
            want_to_watch,
            planned_priority.as_deref(),
            &episodes,
        )?;
        // An explicit status always wins over the tier's implicit Completed.
        if let Some(ref t) = tier {
            state.db.set_media_tier_only(media_id, Some(t))?;
        }
    } else if want_to_watch == Some(true) {
        let prio_arg = planned_priority.as_deref().map(Some);
        state.db.toggle_want_to_watch(media_id, prio_arg)?;
        if let Some(ref t) = tier {
            state.db.set_media_tier_only(media_id, Some(t))?;
        }
    } else if let Some(ref prio) = planned_priority {
        state.db.set_planned_priority(media_id, Some(prio))?;
        if let Some(ref t) = tier {
            state.db.set_media_tier_only(media_id, Some(t))?;
        }
    } else if let Some(ref t) = tier {
        // A tier with no status implies Completed, like set_media_tier.
        let episodes = resolve_show_episodes(&state, media_id).await;
        state.db.set_media_tier(media_id, Some(t), &episodes)?;
    }

    if toggle_fav == Some(true) {
        state.db.toggle_favorite(media_id)?;
    }

    Ok(media_id)
}

#[tauri::command]
pub(crate) async fn discover_media(
    state: State<'_, AppState>,
    query: String,
    media_type: String,
    page: Option<u32>,
    year: Option<String>,
    genres: Option<Vec<String>>,
    sort_by: Option<String>,
    language: Option<String>,
    country: Option<String>,
    limit: Option<u32>,
) -> Result<DiscoverResponse, String> {
    let settings = state.db.get_settings()?;
    if metadata::service::is_tmdb_byok_active(&settings) {
        return tmdb::discover_search(
            &state.db,
            settings.effective_tmdb_api_key(),
            &query,
            &media_type,
            page,
            year.as_deref(),
            genres.as_deref(),
            sort_by.as_deref(),
            language.as_deref(),
            country.as_deref(),
            limit,
        )
        .await;
    }
    let first_genre = genres
        .as_ref()
        .and_then(|g| g.first())
        .map(|s| crate::db::genres::cinemeta_genre_name(s));
    let catalog_id = match sort_by.as_deref() {
        Some("primary_release_date.desc") => "year",
        Some("vote_average.desc") | Some("vote_count.desc") => "imdbRating",
        _ => "top",
    };
    metadata::service::discover_via_cinemeta(
        &state.db,
        &media_type,
        catalog_id,
        page.unwrap_or(1),
        first_genre,
        Some(&query),
    )
    .await
}

#[tauri::command]
pub(crate) async fn search_tmdb_people(
    state: State<'_, AppState>,
    query: String,
    page: Option<u32>,
    limit: Option<u32>,
) -> Result<TmdbPeopleResponse, String> {
    let settings = state.db.get_settings()?;
    if !metadata::service::is_tmdb_byok_active(&settings) {
        return Ok(TmdbPeopleResponse {
            items: vec![],
            page: page.unwrap_or(1),
            total_pages: 1,
            total_results: 0,
        });
    }
    tmdb::search_tmdb_people(settings.effective_tmdb_api_key(), &query, page, limit).await
}
