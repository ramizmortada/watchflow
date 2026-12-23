use super::*;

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
