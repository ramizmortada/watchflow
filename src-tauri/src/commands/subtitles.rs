use crate::db::Database;
use crate::models::*;
use crate::AppState;
use crate::builtin_torrent;
use crate::db;
use crate::models;
use crate::parser;
use crate::player;
use crate::stream;
use crate::subtitles;
use crate::tmdb;
use tauri::State;
use std::path::{PathBuf};
use std::sync::{Arc};

fn subtitle_cache_path(
    cache_dir: &std::path::Path,
    tmdb_id: Option<i64>,
    media_id: Option<i64>,
    media_type: &str,
    season: Option<i32>,
    episode: Option<i32>,
    lang: &str,
    file_name: &str,
) -> PathBuf {
    let key = format!(
        "{}|{}|{}|{:?}|{:?}|{}|{}",
        tmdb_id.unwrap_or(0),
        if tmdb_id.is_some() { 0 } else { media_id.unwrap_or(0) },
        media_type,
        season,
        episode,
        lang.trim().to_lowercase(),
        file_name.trim().to_lowercase(),
    );
    let mut hash: u64 = 0xcbf29ce484222325;
    for b in key.as_bytes() {
        hash ^= *b as u64;
        hash = hash.wrapping_mul(0x100000001b3);
    }
    cache_dir
        .join("subtitles")
        .join(format!("sub_{:016x}.json", hash))
}

fn resolve_subtitle_context(
    state: &AppState,
    media_id: Option<i64>,
    tmdb_id: Option<i64>,
    media_type: Option<String>,
    file_path: &str,
    language: Option<String>,
    default_language: &str,
) -> Result<(Option<i64>, String, String, String, String), String> {
    let (resolved_tmdb_id, resolved_mt, fallback_title) = if let Some(mid) = media_id {
        let detail = state.db.get_media_detail(mid)?;
        (
            detail.item.tmdb_id.or(tmdb_id),
            detail.item.media_type,
            detail.item.title,
        )
    } else {
        (
            tmdb_id,
            media_type.unwrap_or_else(|| "movie".to_string()),
            String::new(),
        )
    };
    let lang = language
        .filter(|l| !l.trim().is_empty())
        .unwrap_or_else(|| default_language.to_string());
    let file_name = std::path::Path::new(file_path)
        .file_name()
        .and_then(|s| s.to_str())
        .unwrap_or(&fallback_title)
        .to_string();
    Ok((resolved_tmdb_id, resolved_mt, fallback_title, lang, file_name))
}

#[tauri::command]
pub(crate) fn get_cached_subtitles(
    state: State<'_, AppState>,
    media_id: Option<i64>,
    tmdb_id: Option<i64>,
    media_type: Option<String>,
    file_path: String,
    season: Option<i32>,
    episode: Option<i32>,
    language: Option<String>,
) -> Result<Option<Vec<SubtitleOption>>, String> {
    let settings = state.db.get_settings()?;
    let (resolved_tmdb_id, resolved_mt, _fallback_title, lang, file_name) =
        resolve_subtitle_context(
            &state,
            media_id,
            tmdb_id,
            media_type,
            &file_path,
            language,
            &settings.subtitle_language,
        )?;
    let cache_path = subtitle_cache_path(
        &state.cache_dir,
        resolved_tmdb_id,
        media_id,
        &resolved_mt,
        season,
        episode,
        &lang,
        &file_name,
    );
    if !cache_path.exists() {
        return Ok(None);
    }
    let raw = match std::fs::read_to_string(&cache_path) {
        Ok(s) => s,
        Err(_) => return Ok(None),
    };
    Ok(serde_json::from_str::<Vec<SubtitleOption>>(&raw).ok())
}

#[tauri::command]
pub(crate) async fn search_subtitles(
    state: State<'_, AppState>,
    media_id: Option<i64>,
    tmdb_id: Option<i64>,
    media_type: Option<String>,
    file_path: String,
    season: Option<i32>,
    episode: Option<i32>,
    language: Option<String>,
    force_refresh: Option<bool>,
) -> Result<Vec<SubtitleOption>, String> {
    let settings = state.db.get_settings()?;
    let (resolved_tmdb_id, resolved_mt, _fallback_title, lang, file_name) =
        resolve_subtitle_context(
            &state,
            media_id,
            tmdb_id,
            media_type,
            &file_path,
            language,
            &settings.subtitle_language,
        )?;

    let cache_path = subtitle_cache_path(
        &state.cache_dir,
        resolved_tmdb_id,
        media_id,
        &resolved_mt,
        season,
        episode,
        &lang,
        &file_name,
    );

    if !force_refresh.unwrap_or(false) && cache_path.exists() {
        if let Ok(raw) = std::fs::read_to_string(&cache_path) {
            if let Ok(cached) = serde_json::from_str::<Vec<SubtitleOption>>(&raw) {
                return Ok(cached);
            }
        }
    }

    if settings.subdl_api_key.trim().is_empty() {
        return Err("Add a SubDL API key in Settings to search subtitles.".to_string());
    }

    let imdb_id = if let Some(tid) = resolved_tmdb_id {
        tmdb::get_imdb_id(settings.effective_tmdb_api_key(), tid, &resolved_mt).await
    } else {
        None
    };

    if resolved_tmdb_id.is_none() && imdb_id.is_none() {
        return Err("Title has no TMDB match yet. Use Fix Match first.".to_string());
    }

    let mut list = subtitles::search_subdl(
        &settings.subdl_api_key,
        resolved_tmdb_id,
        imdb_id.as_deref(),
        &resolved_mt,
        season,
        episode,
        &lang,
        &file_name,
    )
    .await?;

    list.sort_by(|a, b| {
        b.match_score
            .cmp(&a.match_score)
            .then_with(|| b.rating.cmp(&a.rating))
    });

    if let Some(parent) = cache_path.parent() {
        let _ = std::fs::create_dir_all(parent);
    }
    if let Ok(json) = serde_json::to_string(&list) {
        let _ = std::fs::write(&cache_path, json);
    }

    Ok(list)
}

#[tauri::command]
pub(crate) fn list_downloaded_subtitles(
    file_path: String,
) -> std::collections::HashMap<String, String> {
    subtitles::list_downloaded_subtitles(&file_path)
}

#[tauri::command]
pub(crate) async fn download_subtitle(
    state: State<'_, AppState>,
    media_id: Option<i64>,
    file_path: String,
    download_url: String,
    language: String,
    season: Option<i32>,
    episode: Option<i32>,
    title: Option<String>,
) -> Result<String, String> {
    let trimmed = file_path.trim();
    // A stream without a local video file (HLS / untracked stream) has no
    // folder to save next to: keep the subtitle in the app cache so the
    // player can `sub-add` it for this session.
    let has_local_file = !trimmed.is_empty() && !player::is_stream_url(trimmed);
    let saved_path = if has_local_file {
        subtitles::download_subdl_subtitle(&download_url, trimmed, &language, season, episode)
            .await?
    } else {
        let dir = state.cache_dir.join("subtitles").join("streams");
        // Prefer the library title; streams without a library item fall back
        // to the player's title so subtitles of different shows do not share
        // one cache filename.
        let stream_title = media_id
            .and_then(|mid| state.db.get_media_detail(mid).ok())
            .map(|detail| detail.item.title)
            .or_else(|| {
                title
                    .map(|t| t.trim().to_string())
                    .filter(|t| !t.is_empty())
            })
            .unwrap_or_default();
        let stem = subtitles::stream_subtitle_stem(&stream_title, season, episode);
        subtitles::download_subdl_subtitle_for_stream(
            &download_url, &dir, &stem, &language, season, episode,
        )
        .await?
    };
    if let (Some(mid), true) = (media_id, has_local_file) {
        let _ = state.db.mark_file_has_subtitles(mid, trimmed);
    }
    Ok(saved_path)
}

pub(super) fn spawn_auto_subtitles_for_torrent(
    db: Arc<Database>,
    qbt_client: reqwest::Client,
    builtin: Arc<builtin_torrent::BuiltinTorrentEngine>,
    hash: String,
    tmdb_id_hint: Option<i64>,
    media_type_hint: Option<String>,
) {
    let hash_lc = hash.trim().to_lowercase();
    if hash_lc.is_empty() {
        return;
    }
    tauri::async_runtime::spawn(async move {
        let Ok(settings) = db.get_settings() else {
            return;
        };
        if !settings.auto_download_subtitles || settings.subdl_api_key.trim().is_empty() {
            return;
        }

        // Wait up to 30s for the engine to resolve the main video file path
        let mut resolved_file = None;
        for _ in 0..20 {
            if let Ok(r) =
                stream::resolve_main_video_file(&qbt_client, Some(&builtin), &db, &hash_lc).await
            {
                if r.file_path.parent().map(|p| p.exists()).unwrap_or(false) {
                    resolved_file = Some(r);
                    break;
                }
            }
            tokio::time::sleep(std::time::Duration::from_millis(1500)).await;
        }

        let Some(resolved) = resolved_file else {
            return;
        };
        let file_path_str = resolved.file_path.to_string_lossy().to_string();

        let cached_match = db.get_torrent_match(&hash_lc).ok().flatten();
        let tmdb_id = tmdb_id_hint.or_else(|| cached_match.as_ref().and_then(|m| m.tmdb_id));
        let media_type = media_type_hint
            .or_else(|| cached_match.as_ref().map(|m| m.media_type.clone()))
            .unwrap_or_else(|| "movie".to_string());

        let parsed = parser::parse_media_path(
            &resolved.file_path,
            std::path::Path::new(""),
            if media_type == "tv" { "tv" } else { "movie" },
        );
        let imdb_id = if let Some(tid) = tmdb_id {
            tmdb::get_imdb_id(settings.effective_tmdb_api_key(), tid, &media_type).await
        } else {
            None
        };

        let _ = subtitles::auto_download_for_file(
            &settings.subdl_api_key,
            &settings.subtitle_language,
            &settings.subtitle_download_mode,
            tmdb_id,
            imdb_id.as_deref(),
            &media_type,
            &file_path_str,
            parsed.season,
            parsed.episode,
        )
        .await;
    });
}

/// Resolves the subtitle files for one playable. Shared by the external-player
/// launch (`launch_stream_player`) and the built-in player's
/// `player_subtitles_for` command so both pick the same file:
/// 1. the preferred-language subtitle already next to the video;
/// 2. otherwise, when auto-download is on, the best SubDL match saved next to the video;
/// 3. then every other subtitle file already cached next to the video.
/// The preferred / freshly downloaded file comes first.
pub(super) async fn resolve_playable_subtitles(
    db: &db::Database,
    settings: &models::AppSettings,
    stream_url: Option<&str>,
    file_path: Option<&str>,
    meta: Option<&models::PlaybackMeta>,
) -> Vec<String> {
    let Some(fp) = file_path.map(str::trim).filter(|s| !s.is_empty()) else {
        return Vec::new();
    };
    let mut preferred = subtitles::find_preferred_subtitle_on_disk(fp, &settings.subtitle_language);

    if preferred.is_none()
        && settings.auto_download_subtitles
        && !settings.subdl_api_key.trim().is_empty()
    {
        // Prefer the library context (built-in player), then the torrent's cached
        // match (external stream flow), then whatever the filename parses to.
        let mut tmdb_id: Option<i64> = None;
        let mut media_type: Option<String> = None;
        if let Some(m) = meta {
            if let Some(media_id) = m.media_item_id {
                if let Ok(detail) = db.get_media_detail(media_id) {
                    tmdb_id = detail.item.tmdb_id;
                    media_type = Some(detail.item.media_type);
                }
            }
            // Streams without a library item carry their TMDB context directly.
            if tmdb_id.is_none() {
                tmdb_id = m.tmdb_id;
            }
            if media_type.is_none() {
                media_type = m.media_type.clone();
            }
        }
        if tmdb_id.is_none() || media_type.is_none() {
            let hash_from_url = stream_url
                .and_then(|url| url.rsplit('/').next())
                .map(|s| s.trim().to_lowercase())
                .filter(|s| !s.is_empty());
            let cached_match =
                hash_from_url.and_then(|h| db.get_torrent_match(&h).ok().flatten());
            if let Some(m) = cached_match {
                tmdb_id = tmdb_id.or(m.tmdb_id);
                media_type = media_type.or(Some(m.media_type));
            }
        }
        let media_type = media_type.unwrap_or_else(|| "movie".to_string());
        let parsed = parser::parse_media_path(
            std::path::Path::new(fp),
            std::path::Path::new(""),
            if media_type == "tv" { "tv" } else { "movie" },
        );
        let season = meta
            .and_then(|m| m.season)
            .filter(|s| *s > 0)
            .or(parsed.season);
        let episode = meta
            .and_then(|m| m.episode)
            .filter(|e| *e > 0)
            .or(parsed.episode);
        let imdb_id = if let Some(tid) = tmdb_id {
            tmdb::get_imdb_id(settings.effective_tmdb_api_key(), tid, &media_type).await
        } else {
            None
        };
        let downloaded = subtitles::auto_download_for_file(
            &settings.subdl_api_key,
            &settings.subtitle_language,
            &settings.subtitle_download_mode,
            tmdb_id,
            imdb_id.as_deref(),
            &media_type,
            fp,
            season,
            episode,
        )
        .await;
        preferred = downloaded.into_iter().next();
    }

    let cached = subtitles::subtitle_files_for_video(fp, &settings.subtitle_language);
    subtitles::rank_subtitle_files(preferred.as_deref(), &cached)
}

/// Subtitle files for the playable loaded in the built-in player: the
/// preferred-language file first (SubDL auto-downloaded when auto-download is
/// on and nothing matches on disk), then every other subtitle file cached next
/// to the video. `path` is the loaded source (local file path or localhost
/// stream URL) and `meta` the library context from the snapshot; for streams
/// `meta.file_path` is the torrent's video file. Returns absolute paths, best
/// match first.
#[tauri::command]
pub(crate) async fn player_subtitles_for(
    state: State<'_, AppState>,
    path: Option<String>,
    meta: Option<models::PlaybackMeta>,
) -> Result<Vec<String>, String> {
    let settings = state.db.get_settings()?;
    let path = path
        .map(|p| p.trim().to_string())
        .filter(|p| !p.is_empty());
    let is_stream = path.as_deref().map(player::is_stream_url).unwrap_or(false);
    let file_path = if is_stream {
        meta.as_ref().and_then(|m| m.file_path.clone())
    } else {
        path.clone()
    };
    Ok(resolve_playable_subtitles(
        &state.db,
        &settings,
        if is_stream { path.as_deref() } else { None },
        file_path.as_deref(),
        meta.as_ref(),
    )
    .await)
}

/// Saved subtitle delay (milliseconds, ±60 s) for the playable loaded in the
/// built-in player (C4). 0 when nothing is stored. Keyed like the player's
/// subtitle lookup: local video path, or stream hash for streams without one.
#[tauri::command]
pub(crate) fn player_subtitle_delay_get(
    state: State<'_, AppState>,
    path: Option<String>,
    meta: Option<models::PlaybackMeta>,
) -> Result<i64, String> {
    match player::playable_file_key(path.as_deref(), meta.as_ref()) {
        Some(key) => state.db.get_subtitle_delay_ms(&key),
        None => Ok(0),
    }
}

/// Saves the subtitle delay (milliseconds) of the playable loaded in the
/// built-in player (C4); clamped to ±60 s, 0 resets it.
#[tauri::command]
pub(crate) fn player_subtitle_delay_set(
    state: State<'_, AppState>,
    path: Option<String>,
    meta: Option<models::PlaybackMeta>,
    delay_ms: i64,
) -> Result<(), String> {
    match player::playable_file_key(path.as_deref(), meta.as_ref()) {
        Some(key) => state.db.set_subtitle_delay_ms(&key, delay_ms),
        None => Ok(()),
    }
}
