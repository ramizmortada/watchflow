use crate::tmdb::cached_tmdb_json;
use crate::AppState;
use crate::metadata;
use crate::models;
use crate::tmdb;
use tauri::State;

#[tauri::command]
pub(crate) async fn fetch_url_metadata(
    url: String,
) -> Result<models::UrlMetadata, String> {
    metadata::page::fetch_url_metadata(&url).await
}

#[tauri::command]
pub(crate) async fn search_metadata_candidates(
    state: State<'_, AppState>,
    query: String,
    media_type: String,
    year: Option<i32>,
) -> Result<Vec<metadata::provider::MetaCandidate>, String> {
    let settings = state.db.get_settings()?;
    metadata::service::search_candidates(&settings, &query, &media_type, year).await
}

#[tauri::command]
pub(crate) async fn get_metadata_title_detail(
    state: State<'_, AppState>,
    imdb_id: Option<String>,
    tmdb_id: Option<i64>,
    media_type: String,
) -> Result<metadata::provider::MetaTitleDetail, String> {
    let settings = state.db.get_settings()?;
    let identity = models::MediaIdentity {
        imdb_id: imdb_id.clone(),
        tmdb_id,
        external_id: imdb_id.clone(),
    };
    let cache_id = identity
        .imdb_id
        .as_deref()
        .map(|s| format!("imdb:{}", s))
        .or_else(|| identity.tmdb_id.map(|id| format!("tmdb:{}", id)))
        .unwrap_or_else(|| "unknown".to_string());
    let key = format!("meta:detail:{}:{}", media_type, cache_id);
    cached_tmdb_json(&state.db, &key, 86_400, || {
        metadata::service::fetch_detail(&settings, &identity, &media_type)
    })
    .await
}

#[tauri::command]
pub(crate) async fn apply_metadata_match(
    state: State<'_, AppState>,
    media_id: i64,
    imdb_id: Option<String>,
    tmdb_id: Option<i64>,
    media_type: String,
) -> Result<i64, String> {
    let settings = state.db.get_settings()?;
    if let (Some(tid), true) = (tmdb_id, metadata::service::is_tmdb_byok_active(&settings)) {
        return tmdb::apply_tmdb_match(
            &state.db,
            &state.cache_dir,
            settings.effective_tmdb_api_key(),
            media_id,
            tid,
            &media_type,
        )
        .await;
    }
    let identity = models::MediaIdentity {
        imdb_id: imdb_id.clone(),
        tmdb_id,
        external_id: imdb_id,
    };
    let detail = metadata::service::fetch_detail(&settings, &identity, &media_type).await?;
    metadata::service::apply_detail_to_media_item_force(
        &state.db,
        &state.cache_dir,
        media_id,
        &detail,
    )
    .await
}
