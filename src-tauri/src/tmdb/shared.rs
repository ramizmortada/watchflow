use crate::db::Database;
use serde::Deserialize;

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

pub(super) fn tmdb_get(client: &reqwest::Client, api_key: &str, path: &str) -> reqwest::RequestBuilder {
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

pub(super) const TMDB_IMG_POSTER: &str = "https://image.tmdb.org/t/p/w780";
pub(super) const TMDB_IMG_BACKDROP: &str = "https://image.tmdb.org/t/p/w1280";

#[derive(Deserialize)]
pub(super) struct DetailResponse {
    pub(super) id: i64,
    pub(super) title: Option<String>,
    pub(super) name: Option<String>,
    pub(super) original_title: Option<String>,
    pub(super) original_name: Option<String>,
    pub(super) release_date: Option<String>,
    pub(super) first_air_date: Option<String>,
    pub(super) overview: Option<String>,
    pub(super) vote_average: Option<f64>,
    pub(super) runtime: Option<i32>,
    pub(super) episode_run_time: Option<Vec<i32>>,
    pub(super) number_of_seasons: Option<i32>,
    pub(super) number_of_episodes: Option<i32>,
    pub(super) poster_path: Option<String>,
    pub(super) backdrop_path: Option<String>,
    pub(super) genres: Option<Vec<GenreItem>>,
    pub(super) keywords: Option<KeywordsBlock>,
    pub(super) created_by: Option<Vec<CreatorItem>>,
    pub(super) credits: Option<Credits>,
    #[serde(default)]
    pub(super) original_language: Option<String>,
    #[serde(default)]
    pub(super) origin_country: Option<Vec<String>>,
    #[serde(default)]
    pub(super) production_countries: Option<Vec<ProductionCountry>>,
    #[serde(default)]
    pub(super) external_ids: Option<ExternalIdsBlock>,
}

#[derive(Deserialize)]
pub(super) struct ExternalIdsBlock {
    #[serde(default)]
    pub(super) imdb_id: Option<String>,
}

#[derive(Deserialize)]
pub(super) struct ProductionCountry {
    pub(super) iso_3166_1: String,
}

pub(super) fn detail_origin_countries(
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
pub(super) struct KeywordsBlock {
    pub(super) keywords: Option<Vec<KeywordItem>>,
    pub(super) results: Option<Vec<KeywordItem>>,
}

#[derive(Deserialize)]
pub(super) struct KeywordItem {
    pub(super) name: String,
}

#[derive(Deserialize)]
pub(super) struct GenreItem {
    pub(super) name: String,
}

#[derive(Deserialize)]
pub(super) struct CreatorItem {
    pub(super) name: String,
    #[serde(default)]
    pub(super) id: Option<i64>,
}

#[derive(Deserialize)]
pub(super) struct Credits {
    pub(super) cast: Option<Vec<CastItem>>,
    pub(super) crew: Option<Vec<CrewItem>>,
}

#[derive(Deserialize)]
pub(super) struct CastItem {
    pub(super) name: String,
    #[serde(default)]
    pub(super) id: Option<i64>,
    #[serde(default)]
    pub(super) character: Option<String>,
    #[serde(default)]
    pub(super) order: Option<i32>,
}

#[derive(Deserialize)]
pub(super) struct CrewItem {
    pub(super) name: String,
    pub(super) job: String,
    #[serde(default)]
    pub(super) id: Option<i64>,
    #[serde(default)]
    pub(super) department: Option<String>,
}

fn clean_name(raw: &str) -> String {
    raw.split_whitespace().collect::<Vec<_>>().join(" ")
}

fn clean_opt(raw: Option<&str>) -> Option<String> {
    raw.map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_string)
}

/// Build credit inputs for the people/credits model from a TMDB detail response.
/// Mirrors the legacy `director` / `cast_json` rules: up to 2 directors (or
/// creators when no director is listed) plus every cast member.
pub(crate) fn detail_credit_inputs(
    detail: &DetailResponse,
) -> Vec<crate::models::CreditInput> {
    use crate::models::CreditInput;
    let mut out: Vec<CreditInput> = Vec::new();
    let mut has_director = false;

    if let Some(credits) = &detail.credits {
        if let Some(crew) = &credits.crew {
            for c in crew.iter().filter(|c| c.job == "Director").take(2) {
                let name = clean_name(&c.name);
                if name.is_empty() {
                    continue;
                }
                has_director = true;
                out.push(CreditInput {
                    person_id: None,
                    unlink_tmdb: false,
                    tmdb_person_id: c.id.filter(|&id| id > 0),
                    name: Some(name),
                    credit_type: "crew".to_string(),
                    department: clean_opt(c.department.as_deref())
                        .unwrap_or_else(|| "Directing".to_string()),
                    job: "Director".to_string(),
                    character: None,
                    position: Some(out.len() as i32),
                });
            }
        }
        if let Some(cast) = &credits.cast {
            for (idx, c) in cast.iter().enumerate() {
                let name = clean_name(&c.name);
                if name.is_empty() {
                    continue;
                }
                out.push(CreditInput {
                    person_id: None,
                    unlink_tmdb: false,
                    tmdb_person_id: c.id.filter(|&id| id > 0),
                    name: Some(name),
                    credit_type: "cast".to_string(),
                    department: "Acting".to_string(),
                    job: "Actor".to_string(),
                    character: clean_opt(c.character.as_deref()),
                    position: Some(c.order.unwrap_or(idx as i32)),
                });
            }
        }
    }

    if !has_director {
        if let Some(creators) = &detail.created_by {
            for c in creators.iter().take(2) {
                let name = clean_name(&c.name);
                if name.is_empty() {
                    continue;
                }
                out.push(CreditInput {
                    person_id: None,
                    unlink_tmdb: false,
                    tmdb_person_id: c.id.filter(|&id| id > 0),
                    name: Some(name),
                    credit_type: "crew".to_string(),
                    department: "Production".to_string(),
                    job: "Creator".to_string(),
                    character: None,
                    position: Some(out.len() as i32),
                });
            }
        }
    }

    out
}

pub(super) fn parse_year(date_str: Option<&str>) -> Option<i32> {
    date_str
        .and_then(|d| d.split('-').next())
        .and_then(|y| y.parse::<i32>().ok())
}

pub(super) fn http_client() -> Result<&'static reqwest::Client, String> {
    Ok(crate::shared_http_client())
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
