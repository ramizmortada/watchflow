use crate::db::Database;
use crate::folder_icon;
use crate::models::{TmdbPosterOption, TmdbSearchCandidate};
use rusqlite::{params, OptionalExtension};
use serde::Deserialize;
use std::path::{Path, PathBuf};

const TMDB_BASE: &str = "https://api.themoviedb.org/3";
const DEFAULT_TMDB_PROXY_BASE: &str = "https://watchflow-tmdb-proxy.ramizmortada.workers.dev/3";

fn tmdb_proxy_base() -> Option<String> {
    if let Ok(url) = std::env::var("WATCHFLOW_TMDB_PROXY_URL") {
        let trimmed = url.trim().trim_end_matches('/');
        if !trimmed.is_empty() {
            return Some(if trimmed.ends_with("/3") {
                trimmed.to_string()
            } else {
                format!("{}/3", trimmed)
            });
        }
    }
    if let Some(url) = option_env!("WATCHFLOW_TMDB_PROXY_URL") {
        let trimmed = url.trim().trim_end_matches('/');
        if !trimmed.is_empty() {
            return Some(if trimmed.ends_with("/3") {
                trimmed.to_string()
            } else {
                format!("{}/3", trimmed)
            });
        }
    }
    Some(DEFAULT_TMDB_PROXY_BASE.to_string())
}

pub fn has_tmdb_key_or_proxy(api_key: &str) -> bool {
    !api_key.trim().is_empty() || tmdb_proxy_base().is_some()
}

fn tmdb_get(client: &reqwest::Client, api_key: &str, path: &str) -> reqwest::RequestBuilder {
    let trimmed_key = api_key.trim();
    let rel = path.trim_start_matches('/');
    if trimmed_key.is_empty() {
        if let Some(base) = tmdb_proxy_base() {
            return client.get(format!("{}/{}", base.trim_end_matches('/'), rel));
        }
        client.get(format!("{}/{}", TMDB_BASE, rel))
    } else {
        client
            .get(format!("{}/{}", TMDB_BASE, rel))
            .query(&[("api_key", trimmed_key)])
    }
}

const TMDB_IMG_POSTER: &str = "https://image.tmdb.org/t/p/w780";
const TMDB_IMG_BACKDROP: &str = "https://image.tmdb.org/t/p/w1280";

#[derive(Deserialize)]
struct DetailResponse {
    id: i64,
    title: Option<String>,
    name: Option<String>,
    original_title: Option<String>,
    original_name: Option<String>,
    release_date: Option<String>,
    first_air_date: Option<String>,
    overview: Option<String>,
    vote_average: Option<f64>,
    runtime: Option<i32>,
    episode_run_time: Option<Vec<i32>>,
    number_of_seasons: Option<i32>,
    number_of_episodes: Option<i32>,
    poster_path: Option<String>,
    backdrop_path: Option<String>,
    genres: Option<Vec<GenreItem>>,
    keywords: Option<KeywordsBlock>,
    created_by: Option<Vec<CreatorItem>>,
    credits: Option<Credits>,
    #[serde(default)]
    original_language: Option<String>,
    #[serde(default)]
    origin_country: Option<Vec<String>>,
    #[serde(default)]
    production_countries: Option<Vec<ProductionCountry>>,
    #[serde(default)]
    external_ids: Option<ExternalIdsBlock>,
}

#[derive(Deserialize)]
struct ExternalIdsBlock {
    #[serde(default)]
    imdb_id: Option<String>,
}

#[derive(Deserialize)]
struct ProductionCountry {
    iso_3166_1: String,
}

fn detail_origin_countries(
    origin: &Option<Vec<String>>,
    production: &Option<Vec<ProductionCountry>>,
) -> Vec<String> {
    let mut out: Vec<String> = Vec::new();
    if let Some(list) = origin {
        for c in list {
            let t = c.trim();
            if !t.is_empty() && !out.iter().any(|x| x == t) {
                out.push(t.to_string());
            }
        }
    }
    if out.is_empty() {
        if let Some(list) = production {
            for c in list {
                let t = c.iso_3166_1.trim();
                if !t.is_empty() && !out.iter().any(|x| x == t) {
                    out.push(t.to_string());
                }
            }
        }
    }
    out
}

#[derive(Deserialize)]
struct KeywordsBlock {
    keywords: Option<Vec<KeywordItem>>,
    results: Option<Vec<KeywordItem>>,
}

#[derive(Deserialize)]
struct KeywordItem {
    name: String,
}

#[derive(Deserialize)]
struct GenreItem {
    name: String,
}

#[derive(Deserialize)]
struct CreatorItem {
    name: String,
}

#[derive(Deserialize)]
struct Credits {
    cast: Option<Vec<CastItem>>,
    crew: Option<Vec<CrewItem>>,
}

#[derive(Deserialize)]
struct CastItem {
    name: String,
}

#[derive(Deserialize)]
struct CrewItem {
    name: String,
    job: String,
}

fn parse_year(date_str: Option<&str>) -> Option<i32> {
    date_str
        .and_then(|d| d.split('-').next())
        .and_then(|y| y.parse::<i32>().ok())
}

fn http_client() -> Result<&'static reqwest::Client, String> {
    Ok(crate::shared_http_client())
}

fn tmdb_genre_name(id: i64) -> Option<&'static str> {
    match id {
        28 => Some("Action"),
        12 => Some("Adventure"),
        16 => Some("Animation"),
        35 => Some("Comedy"),
        80 => Some("Crime"),
        99 => Some("Documentary"),
        18 => Some("Drama"),
        10751 => Some("Family"),
        14 => Some("Fantasy"),
        36 => Some("History"),
        27 => Some("Horror"),
        10402 => Some("Music"),
        9648 => Some("Mystery"),
        10749 => Some("Romance"),
        878 => Some("Science Fiction"),
        53 => Some("Thriller"),
        10752 => Some("War"),
        37 => Some("Western"),
        10759 => Some("Action & Adventure"),
        10762 => Some("Kids"),
        10765 => Some("Sci-Fi & Fantasy"),
        10768 => Some("War & Politics"),
        _ => None,
    }
}

pub(crate) async fn cached_tmdb_json<T, F, Fut>(
    db: &Database,
    cache_key: &str,
    ttl_secs: i64,
    fetch: F,
) -> Result<T, String>
where
    T: serde::Serialize + serde::de::DeserializeOwned,
    F: FnOnce() -> Fut,
    Fut: std::future::Future<Output = Result<T, String>>,
{
    if let Some(raw) = db.get_cached_response(cache_key) {
        if let Ok(parsed) = serde_json::from_str::<T>(&raw) {
            return Ok(parsed);
        }
    }
    let val = fetch().await?;
    if let Ok(raw) = serde_json::to_string(&val) {
        db.set_cached_response(cache_key, &raw, ttl_secs);
    }
    Ok(val)
}

mod backfill;
mod details;
mod discover;
mod people;
mod posters;
mod search;
mod tv;

#[allow(unused_imports)]
pub use backfill::{
    backfill_language_country, backfill_missing_keywords, fetch_title_facets,
};
#[allow(unused_imports)]
pub use details::{
    fetch_title_detail, find_movie_id_by_imdb, get_imdb_id, get_title_metadata,
};
#[allow(unused_imports)]
pub use discover::discover_search;
#[allow(unused_imports)]
pub use people::{
    fetch_director_avatars, fetch_person_filmography, search_tmdb_people,
};
#[allow(unused_imports)]
pub use posters::{get_tmdb_posters, set_custom_poster};
#[allow(unused_imports)]
pub use search::{
    apply_tmdb_match, enrich_media_item, fetch_torrent_tmdb_match, search_candidates,
};
#[allow(unused_imports)]
pub use tv::{
    fetch_tv_season_episodes, fetch_tv_seasons, resolve_show_episodes, resolve_tmdb_episodes,
};
