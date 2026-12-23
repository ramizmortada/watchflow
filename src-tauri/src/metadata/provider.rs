use serde::{Deserialize, Serialize};
use std::path::Path;

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct MetaCandidate {
    pub imdb_id: Option<String>,
    pub tmdb_id: Option<i64>,
    pub media_type: String, // "movie" | "tv"
    pub title: String,
    pub year: Option<i32>,
    pub director: Option<String>,
    pub runtime: Option<i32>,
    pub overview: Option<String>,
    pub poster_url: Option<String>,
    pub genres: Vec<String>,
    pub rating: Option<f64>,
    pub source: String, // "cinemeta" | "stremio_addon" | "tmdb"
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct MetaEpisodeInfo {
    pub season_number: i32,
    pub episode_number: i32,
    pub name: String,
    pub overview: Option<String>,
    pub air_date: Option<String>,
    pub still_url: Option<String>,
    pub runtime: Option<i32>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct MetaSeasonInfo {
    pub season_number: i32,
    pub name: String,
    pub episode_count: usize,
    pub episodes: Vec<MetaEpisodeInfo>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct MetaTitleDetail {
    pub imdb_id: Option<String>,
    pub tmdb_id: Option<i64>,
    pub media_type: String, // "movie" | "tv"
    pub title: String,
    pub original_title: Option<String>,
    pub year: Option<i32>,
    pub overview: Option<String>,
    pub director: Option<String>,
    pub genres: Vec<String>,
    pub cast_members: Vec<String>,
    pub rating: Option<f64>,
    pub runtime: Option<i32>,
    pub poster_url: Option<String>,
    pub backdrop_url: Option<String>,
    pub total_seasons: Option<i32>,
    pub total_episodes: Option<i32>,
    pub seasons: Vec<MetaSeasonInfo>,
    pub source: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct MetaCatalogPage {
    pub items: Vec<MetaCandidate>,
    pub has_more: bool,
}

pub fn normalize_stremio_type(media_type: &str) -> &'static str {
    match media_type.trim().to_lowercase().as_str() {
        "tv" | "series" | "show" | "tvshow" => "series",
        _ => "movie",
    }
}

pub fn normalize_watchflow_type(stremio_type: &str) -> &'static str {
    match stremio_type.trim().to_lowercase().as_str() {
        "series" | "tv" | "show" => "tv",
        _ => "movie",
    }
}

/// Download a remote image URL to `dest_path` if not already cached on disk.
pub async fn download_and_cache_image(
    client: &reqwest::Client,
    url: &str,
    dest_path: &Path,
) -> Option<String> {
    if dest_path.exists() {
        return Some(dest_path.to_string_lossy().to_string());
    }
    let trimmed = url.trim();
    if trimmed.is_empty() {
        return None;
    }
    if let Some(parent) = dest_path.parent() {
        let _ = std::fs::create_dir_all(parent);
    }
    let resp = client
        .get(trimmed)
        .timeout(std::time::Duration::from_secs(12))
        .send()
        .await
        .ok()?;
    if !resp.status().is_success() {
        return None;
    }
    let bytes = resp.bytes().await.ok()?;
    if bytes.is_empty() {
        return None;
    }
    if std::fs::write(dest_path, &bytes).is_ok() {
        Some(dest_path.to_string_lossy().to_string())
    } else {
        None
    }
}
