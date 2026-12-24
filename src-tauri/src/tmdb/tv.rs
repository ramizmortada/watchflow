use super::shared::{cached_tmdb_json, http_client, tmdb_get};
use crate::AppState;
use serde::Deserialize;

#[derive(Deserialize)]
struct TvShowSeasonsResponse {
    seasons: Option<Vec<TvShowSeasonRaw>>,
}

#[derive(Deserialize)]
struct TvShowSeasonRaw {
    season_number: i32,
    name: Option<String>,
    episode_count: Option<i32>,
    air_date: Option<String>,
    poster_path: Option<String>,
}

#[derive(Deserialize)]
struct TvSeasonDetailResponse {
    episodes: Option<Vec<TvEpisodeRaw>>,
}

#[derive(Deserialize)]
struct TvEpisodeRaw {
    season_number: i32,
    episode_number: i32,
    name: Option<String>,
    overview: Option<String>,
    air_date: Option<String>,
    runtime: Option<i32>,
    still_path: Option<String>,
}

pub async fn fetch_tv_seasons(
    api_key: &str,
    tmdb_id: i64,
) -> Result<Vec<crate::models::TmdbTvSeason>, String> {
    let client = http_client()?;
    let resp = tmdb_get(&client, api_key, &format!("tv/{}", tmdb_id))
        .send()
        .await
        .map_err(|e| e.to_string())?;
    if !resp.status().is_success() {
        return Ok(vec![]);
    }
    let parsed: TvShowSeasonsResponse = resp.json().await.map_err(|e| e.to_string())?;
    let mut out: Vec<crate::models::TmdbTvSeason> = parsed
        .seasons
        .unwrap_or_default()
        .into_iter()
        .filter(|s| s.season_number > 0)
        .map(|s| crate::models::TmdbTvSeason {
            season_number: s.season_number,
            name: s
                .name
                .unwrap_or_else(|| format!("Season {}", s.season_number)),
            episode_count: s.episode_count.unwrap_or(0),
            air_date: s.air_date,
            poster_url: s
                .poster_path
                .map(|p| format!("https://image.tmdb.org/t/p/w342{}", p)),
        })
        .collect();
    out.sort_by_key(|s| s.season_number);
    Ok(out)
}

pub async fn fetch_tv_season_episodes(
    api_key: &str,
    tmdb_id: i64,
    season_number: i32,
) -> Result<Vec<crate::models::TmdbTvEpisode>, String> {
    let client = http_client()?;
    let resp = tmdb_get(&client, api_key, &format!("tv/{}/season/{}", tmdb_id, season_number))
        .send()
        .await
        .map_err(|e| e.to_string())?;
    if !resp.status().is_success() {
        return Ok(vec![]);
    }
    let parsed: TvSeasonDetailResponse = resp.json().await.map_err(|e| e.to_string())?;
    let mut out: Vec<crate::models::TmdbTvEpisode> = parsed
        .episodes
        .unwrap_or_default()
        .into_iter()
        .map(|e| crate::models::TmdbTvEpisode {
            season_number: e.season_number,
            episode_number: e.episode_number,
            name: e
                .name
                .unwrap_or_else(|| format!("Episode {}", e.episode_number)),
            overview: e.overview.filter(|o| !o.trim().is_empty()),
            air_date: e.air_date.filter(|d| !d.trim().is_empty()),
            runtime: e.runtime,
            still_url: e
                .still_path
                .map(|p| format!("https://image.tmdb.org/t/p/w500{}", p)),
        })
        .collect();
    out.sort_by_key(|e| e.episode_number);
    Ok(out)
}

/// Loads a TV show's episode list from TMDB (seasons via `fetch_tv_seasons`,
/// which excludes specials/season 0, episodes ascending inside each season).
/// Uses the same cache keys as the Episodes tab (`tmdb:tv_seasons:<id>`,
/// `tmdb:tv_ep:<id>:<season>`, 86_400 s). Returns an empty list when the list
/// cannot be loaded: never a partial list, so callers can treat empty as
/// "episode list unavailable".
pub async fn resolve_tmdb_episodes(
    state: &AppState,
    tmdb_id: i64,
) -> Vec<crate::models::EpisodeSeed> {
    let Ok(settings) = state.db.get_settings() else {
        return Vec::new();
    };
    let api_key = settings.effective_tmdb_api_key().to_string();
    let seasons_key = format!("tmdb:tv_seasons:{}", tmdb_id);
    let seasons = match cached_tmdb_json(&state.db, &seasons_key, 86_400, || {
        fetch_tv_seasons(&api_key, tmdb_id)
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
            fetch_tv_season_episodes(&api_key, tmdb_id, season.season_number)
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
            seeds.push(crate::models::EpisodeSeed {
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
/// (plan 1.2.1 note).
pub async fn resolve_show_episodes(
    state: &AppState,
    media_id: i64,
) -> Vec<crate::models::EpisodeSeed> {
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
