use super::shared::{
    http_client, parse_year, tmdb_get, DetailResponse, TMDB_IMG_BACKDROP, TMDB_IMG_POSTER,
};
use crate::models::TitleTrailer;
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
        original_title: detail.original_title.or(detail.original_name),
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

#[derive(Deserialize)]
struct TrailerResponse {
    #[serde(default)]
    videos: Option<VideosResponse>,
}

#[derive(Deserialize)]
struct VideosResponse {
    #[serde(default)]
    results: Vec<VideoItem>,
}

#[derive(Deserialize)]
struct VideoItem {
    #[serde(default)]
    key: String,
    #[serde(default)]
    name: String,
    #[serde(default)]
    site: String,
    #[serde(rename = "type", default)]
    video_type: String,
    #[serde(default)]
    official: bool,
    #[serde(default)]
    iso_639_1: Option<String>,
    #[serde(default)]
    published_at: Option<String>,
}

/// Only trailers and teasers qualify for the Trailer button; a featurette or
/// clip would be misleading under that label. Lower rank wins.
fn video_type_rank(video_type: &str) -> Option<u8> {
    match video_type.trim().to_ascii_lowercase().as_str() {
        "trailer" => Some(0),
        "teaser" => Some(1),
        _ => None,
    }
}

fn trailer_sort_key(video: &VideoItem) -> (u8, u8, u8, std::cmp::Reverse<String>) {
    let is_english = video
        .iso_639_1
        .as_deref()
        .map(|l| l.eq_ignore_ascii_case("en"))
        .unwrap_or(false);
    (
        video_type_rank(&video.video_type).unwrap_or(u8::MAX),
        if video.official { 0 } else { 1 },
        if is_english { 0 } else { 1 },
        std::cmp::Reverse(video.published_at.clone().unwrap_or_default()),
    )
}

/// Picks the best embeddable YouTube trailer: official Trailer first, then
/// Trailer, official Teaser, Teaser; English before other languages and the
/// newest upload within the same tier.
fn pick_best_youtube_trailer(videos: &[VideoItem]) -> Option<TitleTrailer> {
    videos
        .iter()
        .filter(|v| !v.key.trim().is_empty() && v.site.eq_ignore_ascii_case("youtube"))
        .filter(|v| video_type_rank(&v.video_type).is_some())
        .min_by_key(|v| trailer_sort_key(v))
        .map(|v| TitleTrailer {
            youtube_id: v.key.trim().to_string(),
            name: v.name.trim().to_string(),
        })
}

/// Fetches the best YouTube trailer/teaser for a TMDB movie or TV show.
/// Uses `append_to_response=videos` on the detail route because the built-in
/// TMDB proxy allowlist covers `/{type}/{id}` and `append_to_response` but not
/// the standalone `/videos` endpoint.
pub async fn fetch_title_trailer(
    api_key: &str,
    tmdb_id: i64,
    media_type: &str,
) -> Result<Option<TitleTrailer>, String> {
    let endpoint = if media_type == "tv" { "tv" } else { "movie" };
    let client = http_client()?;
    let resp = tmdb_get(&client, api_key, &format!("{}/{}", endpoint, tmdb_id))
        .query(&[("append_to_response", "videos")])
        .send()
        .await
        .map_err(|e| format!("TMDB videos request failed: {}", e))?
        .error_for_status()
        .map_err(|e| format!("TMDB videos error: {}", e))?;
    let parsed: TrailerResponse = resp
        .json()
        .await
        .map_err(|e| format!("Failed to parse TMDB videos: {}", e))?;
    Ok(parsed
        .videos
        .map(|v| pick_best_youtube_trailer(&v.results))
        .unwrap_or(None))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn video(
        key: &str,
        video_type: &str,
        site: &str,
        official: bool,
        lang: Option<&str>,
        published: Option<&str>,
    ) -> VideoItem {
        VideoItem {
            key: key.to_string(),
            name: format!("{} {}", key, video_type),
            site: site.to_string(),
            video_type: video_type.to_string(),
            official,
            iso_639_1: lang.map(str::to_string),
            published_at: published.map(str::to_string),
        }
    }

    #[test]
    fn prefers_official_trailer_over_teaser_and_unofficial() {
        let videos = vec![
            video("unofficial", "Trailer", "YouTube", false, Some("en"), Some("2024-01-01T00:00:00.000Z")),
            video("teaser", "Teaser", "YouTube", true, Some("en"), Some("2024-02-01T00:00:00.000Z")),
            video("official", "Trailer", "YouTube", true, Some("en"), Some("2023-12-01T00:00:00.000Z")),
        ];
        let picked = pick_best_youtube_trailer(&videos).unwrap();
        assert_eq!(picked.youtube_id, "official");
        assert_eq!(picked.name, "official Trailer");
    }

    #[test]
    fn prefers_english_and_newest_within_same_tier() {
        let videos = vec![
            video("fr", "Trailer", "YouTube", true, Some("fr"), Some("2024-03-01T00:00:00.000Z")),
            video("en-old", "Trailer", "YouTube", true, Some("en"), Some("2024-01-01T00:00:00.000Z")),
            video("en-new", "Trailer", "YouTube", true, Some("en"), Some("2024-02-01T00:00:00.000Z")),
        ];
        assert_eq!(
            pick_best_youtube_trailer(&videos).unwrap().youtube_id,
            "en-new"
        );
    }

    #[test]
    fn falls_back_to_teaser_when_no_trailer() {
        let videos = vec![
            video("clip", "Clip", "YouTube", true, Some("en"), Some("2024-05-01T00:00:00.000Z")),
            video("teaser", "Teaser", "YouTube", true, Some("en"), Some("2024-01-01T00:00:00.000Z")),
        ];
        assert_eq!(
            pick_best_youtube_trailer(&videos).unwrap().youtube_id,
            "teaser"
        );
    }

    #[test]
    fn ignores_non_youtube_and_unusable_videos() {
        let videos = vec![
            video("vimeo", "Trailer", "Vimeo", true, Some("en"), None),
            video("", "Trailer", "YouTube", true, Some("en"), None),
            video("featurette", "Featurette", "YouTube", true, Some("en"), None),
            video("clip", "Clip", "YouTube", true, Some("en"), None),
        ];
        assert_eq!(pick_best_youtube_trailer(&videos), None);
    }

    #[test]
    fn picks_site_case_insensitively() {
        let videos = vec![video("k", "Trailer", "youtube", false, None, None)];
        assert_eq!(pick_best_youtube_trailer(&videos).unwrap().youtube_id, "k");
    }

    #[test]
    fn deserializes_append_to_response_videos_payload() {
        let json = r#"{
            "id": 550,
            "title": "Fight Club",
            "videos": {
                "results": [
                    {"id":"a","key":"abc","name":"Official Trailer","site":"YouTube","type":"Trailer","official":true,"iso_639_1":"en","published_at":"2024-01-02T00:00:00.000Z"},
                    {"id":"b","key":"def","name":"Teaser","site":"YouTube","type":"Teaser","official":false}
                ]
            }
        }"#;
        let parsed: TrailerResponse = serde_json::from_str(json).unwrap();
        let picked = pick_best_youtube_trailer(&parsed.videos.unwrap().results).unwrap();
        assert_eq!(picked.youtube_id, "abc");
    }

    #[test]
    fn missing_videos_block_yields_none() {
        let parsed: TrailerResponse = serde_json::from_str(r#"{"id": 1, "title": "X"}"#).unwrap();
        assert!(parsed.videos.is_none());
    }
}
