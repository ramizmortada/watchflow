use super::shared::{
    http_client, parse_year, tmdb_get, DetailResponse, TMDB_IMG_BACKDROP, TMDB_IMG_POSTER,
};
use serde::Deserialize;

#[derive(Deserialize)]
struct ExternalIdsResponse {
    imdb_id: Option<String>,
}

#[derive(Deserialize)]
struct TitleMetadataResponse {
    original_title: Option<String>,
    original_name: Option<String>,
    external_ids: Option<ExternalIdsResponse>,
}

/// Fetches `(imdb_id, original_title)` for a TMDB movie or TV show in a single request.
pub async fn get_title_metadata(
    api_key: &str,
    tmdb_id: i64,
    media_type: &str,
) -> (Option<String>, Option<String>) {
    let endpoint = if media_type == "tv" { "tv" } else { "movie" };
    let Ok(client) = http_client() else {
        return (None, None);
    };
    let Ok(resp) = tmdb_get(
        &client,
        api_key,
        &format!("{}/{}", endpoint, tmdb_id),
    )
    .query(&[("append_to_response", "external_ids")])
    .send()
    .await
    else {
        return (None, None);
    };
    if !resp.status().is_success() {
        return (None, None);
    }
    let Ok(parsed) = resp.json::<TitleMetadataResponse>().await else {
        return (None, None);
    };
    let imdb_id = parsed
        .external_ids
        .and_then(|e| e.imdb_id)
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty());
    let original_title = parsed
        .original_title
        .or(parsed.original_name)
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty());
    (imdb_id, original_title)
}

pub async fn get_imdb_id(api_key: &str, tmdb_id: i64, media_type: &str) -> Option<String> {
    let endpoint = if media_type == "tv" { "tv" } else { "movie" };
    let client = http_client().ok()?;
    let resp = tmdb_get(&client, api_key, &format!("{}/{}/external_ids", endpoint, tmdb_id))
        .send()
        .await
        .ok()?;
    if !resp.status().is_success() {
        return None;
    }
    let parsed: ExternalIdsResponse = resp.json().await.ok()?;
    parsed.imdb_id.filter(|s| !s.trim().is_empty())
}

#[derive(Deserialize)]
struct FindByImdbResp {
    #[serde(default)]
    movie_results: Vec<FindMovieResult>,
}

#[derive(Deserialize)]
struct FindMovieResult {
    id: i64,
}

pub async fn find_movie_id_by_imdb(api_key: &str, imdb_id: &str) -> Option<i64> {
    if imdb_id.trim().is_empty() {
        return None;
    }
    let client = http_client().ok()?;
    let resp = tmdb_get(&client, api_key, &format!("find/{}", imdb_id.trim()))
        .query(&[("external_source", "imdb_id")])
        .send()
        .await
        .ok()?;
    if !resp.status().is_success() {
        return None;
    }
    let parsed: FindByImdbResp = resp.json().await.ok()?;
    parsed.movie_results.into_iter().next().map(|m| m.id)
}

pub async fn fetch_title_detail(
    api_key: &str,
    tmdb_id: i64,
    media_type: &str,
) -> Result<crate::models::TmdbTitleDetail, String> {
    let endpoint = if media_type == "tv" { "tv" } else { "movie" };
    let client = http_client()?;
    let detail: DetailResponse = tmdb_get(&client, api_key, &format!("{}/{}", endpoint, tmdb_id))
        .query(&[("append_to_response", "credits")])
        .send()
        .await
        .map_err(|e| format!("TMDB detail request failed: {}", e))?
        .error_for_status()
        .map_err(|e| format!("TMDB detail error: {}", e))?
        .json()
        .await
        .map_err(|e| format!("Failed to parse TMDB detail: {}", e))?;

    let title = detail
        .title
        .or(detail.name)
        .unwrap_or_else(|| "Unknown".to_string());
    let year = parse_year(
        detail
            .release_date
            .as_deref()
            .or(detail.first_air_date.as_deref()),
    );
    let genres: Vec<String> = crate::db::normalize_genres(
        detail
            .genres
            .unwrap_or_default()
            .into_iter()
            .map(|g| g.name)
            .collect(),
    );

    let mut director: Option<String> = None;
    let mut cast_members: Vec<String> = Vec::new();
    if let Some(credits) = detail.credits {
        if let Some(crew) = credits.crew {
            let dirs: Vec<String> = crew
                .into_iter()
                .filter(|c| c.job == "Director")
                .map(|c| c.name)
                .take(2)
                .collect();
            if !dirs.is_empty() {
                director = Some(dirs.join(", "));
            }
        }
        if let Some(cast) = credits.cast {
            cast_members = cast.into_iter().take(8).map(|c| c.name).collect();
        }
    }
    if director.is_none() {
        if let Some(creators) = detail.created_by {
            let names: Vec<String> = creators.into_iter().map(|c| c.name).take(2).collect();
            if !names.is_empty() {
                director = Some(names.join(", "));
            }
        }
    }

    let runtime = detail
        .runtime
        .or_else(|| detail.episode_run_time.and_then(|v| v.into_iter().next()));

    Ok(crate::models::TmdbTitleDetail {
        title,
        year,
        overview: detail.overview.filter(|o| !o.trim().is_empty()),
        rating: detail.vote_average,
        runtime,
        director,
        genres,
        cast_members,
        poster_url: detail.poster_path.map(|p| format!("{}{}", TMDB_IMG_POSTER, p)),
        backdrop_url: detail
            .backdrop_path
            .map(|p| format!("{}{}", TMDB_IMG_BACKDROP, p)),
    })
}
