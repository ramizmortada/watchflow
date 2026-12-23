use crate::metadata::provider::{
    normalize_stremio_type, normalize_watchflow_type, MetaCandidate, MetaCatalogPage,
    MetaEpisodeInfo, MetaSeasonInfo, MetaTitleDetail,
};
use serde::Deserialize;
use std::collections::BTreeMap;

pub const CINEMETA_BASE: &str = "https://v3-cinemeta.strem.io";

fn encode_uri_component(s: &str) -> String {
    let mut out = String::with_capacity(s.len());
    for b in s.as_bytes() {
        match b {
            b'A'..=b'Z' | b'a'..=b'z' | b'0'..=b'9' | b'-' | b'_' | b'.' | b'~' => {
                out.push(*b as char);
            }
            _ => {
                out.push_str(&format!("%{:02X}", b));
            }
        }
    }
    out
}

#[derive(Debug, Deserialize)]
struct CinemetaCatalogResponse {
    #[serde(default)]
    metas: Vec<CinemetaMetaItem>,
}

#[derive(Debug, Deserialize)]
struct CinemetaMetaResponse {
    meta: Option<CinemetaMetaItem>,
}

#[derive(Debug, Deserialize)]
struct CinemetaMetaItem {
    #[serde(default)]
    id: String,
    #[serde(default)]
    moviedb_id: Option<i64>,
    #[serde(default, rename = "type")]
    media_type: String,
    #[serde(default)]
    name: String,
    #[serde(default)]
    poster: Option<String>,
    #[serde(default)]
    background: Option<String>,
    #[serde(default)]
    description: Option<String>,
    #[serde(default, rename = "releaseInfo")]
    release_info: Option<String>,
    #[serde(default)]
    year: Option<serde_json::Value>,
    #[serde(default, rename = "imdbRating")]
    imdb_rating: Option<serde_json::Value>,
    #[serde(default)]
    runtime: Option<serde_json::Value>,
    #[serde(default)]
    genres: Option<Vec<String>>,
    #[serde(default)]
    cast: Option<Vec<String>>,
    #[serde(default)]
    director: Option<Vec<String>>,
    #[serde(default)]
    videos: Option<Vec<CinemetaVideo>>,
}

#[derive(Debug, Deserialize)]
struct CinemetaVideo {
    #[serde(default)]
    season: Option<i32>,
    #[serde(default)]
    episode: Option<i32>,
    #[serde(default)]
    number: Option<i32>,
    #[serde(default)]
    name: Option<String>,
    #[serde(default)]
    title: Option<String>,
    #[serde(default)]
    overview: Option<String>,
    #[serde(default)]
    released: Option<String>,
    #[serde(default)]
    thumbnail: Option<String>,
}

fn parse_year(year_val: &Option<serde_json::Value>, release_info: &Option<String>) -> Option<i32> {
    if let Some(v) = year_val {
        if let Some(n) = v.as_i64() {
            return Some(n as i32);
        }
        if let Some(s) = v.as_str() {
            if let Some(y) = extract_4digit_year(s) {
                return Some(y);
            }
        }
    }
    if let Some(ri) = release_info {
        return extract_4digit_year(ri);
    }
    None
}

fn extract_4digit_year(s: &str) -> Option<i32> {
    let digits: String = s.chars().take_while(|c| c.is_ascii_digit()).collect();
    if digits.len() == 4 {
        digits.parse::<i32>().ok()
    } else {
        None
    }
}

fn parse_f64_val(v: &Option<serde_json::Value>) -> Option<f64> {
    let v = v.as_ref()?;
    if let Some(f) = v.as_f64() {
        return Some(f);
    }
    v.as_str().and_then(|s| s.trim().parse::<f64>().ok())
}

fn parse_runtime_mins(v: &Option<serde_json::Value>) -> Option<i32> {
    let v = v.as_ref()?;
    if let Some(n) = v.as_i64() {
        return Some(n as i32);
    }
    let s = v.as_str()?.trim();
    let digits: String = s.chars().take_while(|c| c.is_ascii_digit()).collect();
    digits.parse::<i32>().ok()
}

fn parse_imdb_id(raw_id: &str) -> Option<String> {
    let clean = raw_id.trim().split(':').next().unwrap_or("").trim();
    if clean.starts_with("tt") && clean.len() > 2 {
        Some(clean.to_string())
    } else {
        None
    }
}

fn meta_item_to_candidate(item: CinemetaMetaItem, fallback_type: &str, source: &str) -> MetaCandidate {
    let wf_type = if item.media_type.trim().is_empty() {
        normalize_watchflow_type(fallback_type).to_string()
    } else {
        normalize_watchflow_type(&item.media_type).to_string()
    };
    let director = item
        .director
        .as_ref()
        .and_then(|d| d.first())
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty());
    MetaCandidate {
        imdb_id: parse_imdb_id(&item.id),
        tmdb_id: item.moviedb_id.filter(|&id| id > 0),
        media_type: wf_type,
        title: item.name,
        year: parse_year(&item.year, &item.release_info),
        director,
        runtime: parse_runtime_mins(&item.runtime),
        overview: item.description,
        poster_url: item.poster,
        genres: item.genres.unwrap_or_default(),
        rating: parse_f64_val(&item.imdb_rating),
        source: source.to_string(),
    }
}

fn meta_item_to_detail(item: CinemetaMetaItem, fallback_type: &str, source: &str) -> MetaTitleDetail {
    let wf_type = if item.media_type.trim().is_empty() {
        normalize_watchflow_type(fallback_type).to_string()
    } else {
        normalize_watchflow_type(&item.media_type).to_string()
    };
    let imdb_id = parse_imdb_id(&item.id);
    let year = parse_year(&item.year, &item.release_info);
    let director = item
        .director
        .as_ref()
        .and_then(|d| d.first())
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty());

    let mut seasons_map: BTreeMap<i32, Vec<MetaEpisodeInfo>> = BTreeMap::new();
    if let Some(videos) = item.videos {
        for v in videos {
            let Some(season_num) = v.season else {
                continue;
            };
            let Some(ep_num) = v.episode.or(v.number) else {
                continue;
            };
            if season_num < 0 || ep_num <= 0 {
                continue;
            }
            let ep_name = v
                .name
                .or(v.title)
                .unwrap_or_else(|| format!("Episode {}", ep_num));
            let air_date = v.released.map(|r| r.chars().take(10).collect());
            seasons_map.entry(season_num).or_default().push(MetaEpisodeInfo {
                season_number: season_num,
                episode_number: ep_num,
                name: ep_name,
                overview: v.overview,
                air_date,
                still_url: v.thumbnail,
                runtime: None,
            });
        }
    }

    let mut total_episodes = 0usize;
    let seasons: Vec<MetaSeasonInfo> = seasons_map
        .into_iter()
        .map(|(season_number, mut episodes)| {
            episodes.sort_by_key(|e| e.episode_number);
            let episode_count = episodes.len();
            if season_number > 0 {
                total_episodes += episode_count;
            }
            MetaSeasonInfo {
                season_number,
                name: if season_number == 0 {
                    "Specials".to_string()
                } else {
                    format!("Season {}", season_number)
                },
                episode_count,
                episodes,
            }
        })
        .collect();

    let total_seasons = seasons
        .iter()
        .filter(|s| s.season_number > 0)
        .count() as i32;

    MetaTitleDetail {
        imdb_id,
        tmdb_id: item.moviedb_id.filter(|&id| id > 0),
        media_type: wf_type.clone(),
        title: item.name,
        original_title: None,
        year,
        overview: item.description,
        director,
        genres: item.genres.unwrap_or_default(),
        cast_members: item.cast.unwrap_or_default(),
        rating: parse_f64_val(&item.imdb_rating),
        runtime: parse_runtime_mins(&item.runtime),
        poster_url: item.poster,
        backdrop_url: item.background,
        total_seasons: if wf_type == "tv" && total_seasons > 0 {
            Some(total_seasons)
        } else {
            None
        },
        total_episodes: if wf_type == "tv" && total_episodes > 0 {
            Some(total_episodes as i32)
        } else {
            None
        },
        seasons,
        source: source.to_string(),
    }
}

pub async fn fetch_catalog(
    base_url: &str,
    media_type: &str,
    catalog_id: &str,
    skip: Option<u32>,
    genre: Option<&str>,
) -> Result<MetaCatalogPage, String> {
    let stremio_type = normalize_stremio_type(media_type);
    let mut extras = Vec::new();
    if let Some(g) = genre.map(str::trim).filter(|s| !s.is_empty() && *s != "All") {
        extras.push(format!("genre={}", encode_uri_component(g)));
    }
    if let Some(s) = skip.filter(|&n| n > 0) {
        extras.push(format!("skip={}", s));
    }
    let url = if extras.is_empty() {
        format!(
            "{}/catalog/{}/{}.json",
            base_url.trim_end_matches('/'),
            stremio_type,
            catalog_id
        )
    } else {
        format!(
            "{}/catalog/{}/{}/{}.json",
            base_url.trim_end_matches('/'),
            stremio_type,
            catalog_id,
            extras.join("&")
        )
    };

    let client = crate::shared_http_client();
    let resp = client
        .get(&url)
        .timeout(std::time::Duration::from_secs(10))
        .send()
        .await
        .map_err(|e| format!("Cinemeta catalog request failed: {}", e))?;

    if !resp.status().is_success() {
        return Err(format!("Cinemeta catalog HTTP {}", resp.status()));
    }

    let parsed: CinemetaCatalogResponse = resp
        .json()
        .await
        .map_err(|e| format!("Invalid Cinemeta catalog JSON: {}", e))?;

    let count = parsed.metas.len();
    let items = parsed
        .metas
        .into_iter()
        .map(|m| meta_item_to_candidate(m, stremio_type, "cinemeta"))
        .collect();

    Ok(MetaCatalogPage {
        items,
        has_more: count >= 20,
    })
}

pub async fn search(
    base_url: &str,
    media_type: &str,
    query: &str,
    year: Option<i32>,
) -> Result<Vec<MetaCandidate>, String> {
    let q = query.trim();
    if q.is_empty() {
        return Ok(vec![]);
    }
    let stremio_type = normalize_stremio_type(media_type);
    let url = format!(
        "{}/catalog/{}/top/search={}.json",
        base_url.trim_end_matches('/'),
        stremio_type,
        encode_uri_component(q)
    );

    let client = crate::shared_http_client();
    let resp = client
        .get(&url)
        .timeout(std::time::Duration::from_secs(10))
        .send()
        .await
        .map_err(|e| format!("Cinemeta search failed: {}", e))?;

    if !resp.status().is_success() {
        return Err(format!("Cinemeta search HTTP {}", resp.status()));
    }

    let parsed: CinemetaCatalogResponse = resp
        .json()
        .await
        .map_err(|e| format!("Invalid Cinemeta search JSON: {}", e))?;

    let mut items: Vec<MetaCandidate> = parsed
        .metas
        .into_iter()
        .map(|m| meta_item_to_candidate(m, stremio_type, "cinemeta"))
        .collect();

    if let Some(target_year) = year {
        items.sort_by_key(|c| match c.year {
            Some(y) if y == target_year => 0,
            Some(y) if (y - target_year).abs() <= 1 => 1,
            _ => 2,
        });
    }

    Ok(items)
}

pub async fn fetch_meta(
    base_url: &str,
    media_type: &str,
    imdb_id: &str,
) -> Result<MetaTitleDetail, String> {
    let stremio_type = normalize_stremio_type(media_type);
    let clean_id = imdb_id.trim();
    if clean_id.is_empty() {
        return Err("Empty IMDb ID".to_string());
    }
    let url = format!(
        "{}/meta/{}/{}.json",
        base_url.trim_end_matches('/'),
        stremio_type,
        encode_uri_component(clean_id)
    );

    let client = crate::shared_http_client();
    let resp = client
        .get(&url)
        .timeout(std::time::Duration::from_secs(10))
        .send()
        .await
        .map_err(|e| format!("Cinemeta meta request failed: {}", e))?;

    if !resp.status().is_success() {
        return Err(format!("Cinemeta meta HTTP {}", resp.status()));
    }

    let parsed: CinemetaMetaResponse = resp
        .json()
        .await
        .map_err(|e| format!("Invalid Cinemeta meta JSON: {}", e))?;

    let meta = parsed
        .meta
        .ok_or_else(|| "Cinemeta returned empty meta object".to_string())?;

    Ok(meta_item_to_detail(meta, stremio_type, "cinemeta"))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_cinemeta_series_meta_and_groups_episodes() {
        let raw = r#"{
            "meta": {
                "id": "tt0944947",
                "type": "series",
                "name": "Game of Thrones",
                "releaseInfo": "2011-2019",
                "imdbRating": "9.2",
                "runtime": "57 min",
                "genres": ["Action", "Adventure", "Drama"],
                "cast": ["Emilia Clarke", "Peter Dinklage"],
                "videos": [
                    {"season": 1, "episode": 2, "name": "The Kingsroad", "released": "2011-04-24T00:00:00.000Z"},
                    {"season": 1, "episode": 1, "name": "Winter Is Coming", "released": "2011-04-17T00:00:00.000Z"},
                    {"season": 2, "episode": 1, "name": "The North Remembers"}
                ]
            }
        }"#;
        let parsed: CinemetaMetaResponse = serde_json::from_str(raw).unwrap();
        let detail = meta_item_to_detail(parsed.meta.unwrap(), "series", "cinemeta");
        assert_eq!(detail.imdb_id.as_deref(), Some("tt0944947"));
        assert_eq!(detail.media_type, "tv");
        assert_eq!(detail.year, Some(2011));
        assert_eq!(detail.runtime, Some(57));
        assert_eq!(detail.total_seasons, Some(2));
        assert_eq!(detail.total_episodes, Some(3));
        assert_eq!(detail.seasons[0].episodes[0].episode_number, 1);
        assert_eq!(detail.seasons[0].episodes[0].name, "Winter Is Coming");
        assert_eq!(detail.seasons[0].episodes[1].episode_number, 2);
    }

    #[tokio::test]
    async fn live_cinemeta_search_parses_cleanly() {
        let movies = search(CINEMETA_BASE, "movie", "inception", None).await.unwrap();
        assert!(!movies.is_empty(), "expected movie search results");
        let shows = search(CINEMETA_BASE, "tv", "breaking bad", None).await.unwrap();
        assert!(!shows.is_empty(), "expected tv search results");
    }
}
