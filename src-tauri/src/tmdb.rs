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
struct SearchResponse {
    results: Vec<SearchResultItem>,
}

#[derive(Deserialize)]
struct SearchResultItem {
    id: i64,
    title: Option<String>,
    name: Option<String>,
    release_date: Option<String>,
    first_air_date: Option<String>,
    overview: Option<String>,
    poster_path: Option<String>,
}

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

pub async fn search_candidates(
    api_key: &str,
    query: &str,
    media_type: &str,
    year: Option<i32>,
) -> Result<Vec<TmdbSearchCandidate>, String> {
    let endpoint = if media_type == "tv" { "tv" } else { "movie" };
    let client = http_client()?;

    // Support direct TMDB ID or TMDB URL lookup (e.g. "664180" or "https://www.themoviedb.org/movie/664180-days").
    // Bare numeric queries can also be real titles like "1917" or "2012", so we always run
    // text search for bare numbers and only append the direct ID match as an extra candidate.
    let trimmed = query.trim();
    let is_tmdb_url = trimmed.contains("themoviedb.org/");
    let direct_id: Option<i64> = if is_tmdb_url {
        trimmed
            .split('/')
            .find_map(|seg| seg.split('-').next()?.parse::<i64>().ok())
    } else if let Ok(id) = trimmed.parse::<i64>() {
        Some(id)
    } else {
        None
    };

    if is_tmdb_url {
        if let Some(tid) = direct_id {
            let resp = tmdb_get(&client, api_key, &format!("{}/{}", endpoint, tid))
                .send()
                .await
                .map_err(|e| format!("TMDB request failed: {}", e))?;
            if resp.status().is_success() {
                let d: DetailResponse = resp.json().await.map_err(|e| e.to_string())?;
                let title = d.title.or(d.name).unwrap_or_else(|| "Unknown".to_string());
                let yr = parse_year(d.release_date.as_deref().or(d.first_air_date.as_deref()));
                let poster_url = d
                    .poster_path
                    .map(|p| format!("https://image.tmdb.org/t/p/w185{}", p));
                return Ok(vec![TmdbSearchCandidate {
                    tmdb_id: d.id,
                    media_type: endpoint.to_string(),
                    title,
                    year: yr,
                    overview: d.overview,
                    poster_url,
                }]);
            }
        }
    }

    let mut req = tmdb_get(&client, api_key, &format!("search/{}", endpoint))
        .query(&[("query", trimmed)]);

    if let Some(y) = year {
        let y_str = y.to_string();
        let param_name = if endpoint == "tv" {
            "first_air_date_year"
        } else {
            "year"
        };
        req = req.query(&[(param_name, y_str.as_str())]);
    }

    let resp = req
        .send()
        .await
        .map_err(|e| format!("TMDB request failed: {}", e))?;

    if !resp.status().is_success() {
        return Err(format!("TMDB returned status {}", resp.status()));
    }

    let parsed: SearchResponse = resp.json().await.map_err(|e| e.to_string())?;
    let query_lc = trimmed.to_lowercase();
    let mut candidates: Vec<TmdbSearchCandidate> = parsed
        .results
        .into_iter()
        .map(|r| {
            let title = r.title.or(r.name).unwrap_or_else(|| "Unknown".to_string());
            let yr = parse_year(r.release_date.as_deref().or(r.first_air_date.as_deref()));
            let poster_url = r
                .poster_path
                .map(|p| format!("https://image.tmdb.org/t/p/w185{}", p));
            TmdbSearchCandidate {
                tmdb_id: r.id,
                media_type: endpoint.to_string(),
                title,
                year: yr,
                overview: r.overview,
                poster_url,
            }
        })
        .collect();

    // Prioritize exact title matches first so generic titles like "Days" aren't buried
    candidates.sort_by_key(|c| if c.title.to_lowercase() == query_lc { 0 } else { 1 });

    // For bare numeric queries without a year filter, also include the direct TMDB ID lookup
    // at the end so users can still paste IDs like "664180" directly.
    if let Some(tid) = direct_id {
        if year.is_none() && !candidates.iter().any(|c| c.tmdb_id == tid) {
            if let Ok(id_resp) = tmdb_get(&client, api_key, &format!("{}/{}", endpoint, tid))
                .send()
                .await
            {
                if id_resp.status().is_success() {
                    if let Ok(d) = id_resp.json::<DetailResponse>().await {
                        let title = d.title.or(d.name).unwrap_or_else(|| "Unknown".to_string());
                        let yr = parse_year(d.release_date.as_deref().or(d.first_air_date.as_deref()));
                        let poster_url = d
                            .poster_path
                            .map(|p| format!("https://image.tmdb.org/t/p/w185{}", p));
                        candidates.push(TmdbSearchCandidate {
                            tmdb_id: d.id,
                            media_type: endpoint.to_string(),
                            title,
                            year: yr,
                            overview: d.overview,
                            poster_url,
                        });
                    }
                }
            }
        }
    }

    Ok(candidates)
}

pub async fn enrich_media_item(
    db: &Database,
    cache_dir: &Path,
    api_key: &str,
    item_id: i64,
    title: &str,
    year: Option<i32>,
    media_type: &str,
) -> Result<(), String> {
    let mut candidates = search_candidates(api_key, title, media_type, year).await?;
    // Fallback without year if year-constrained search returned empty
    if candidates.is_empty() && year.is_some() {
        candidates = search_candidates(api_key, title, media_type, None).await?;
    }
    let Some(best) = candidates.into_iter().next() else {
        return Err("No TMDB match found".to_string());
    };

    apply_tmdb_match(db, cache_dir, api_key, item_id, best.tmdb_id, &best.media_type).await
}

pub async fn apply_tmdb_match(
    db: &Database,
    cache_dir: &Path,
    api_key: &str,
    item_id: i64,
    tmdb_id: i64,
    media_type: &str,
) -> Result<(), String> {
    let endpoint = if media_type == "tv" { "tv" } else { "movie" };
    let client = http_client()?;
    let resp = tmdb_get(&client, api_key, &format!("{}/{}", endpoint, tmdb_id))
        .query(&[("append_to_response", "credits,keywords,external_ids")])
        .send()
        .await
        .map_err(|e| format!("TMDB detail failed: {}", e))?;

    if !resp.status().is_success() {
        return Err(format!("TMDB returned status {}", resp.status()));
    }

    let detail: DetailResponse = resp.json().await.map_err(|e| e.to_string())?;

    let title = detail
        .title
        .or(detail.name)
        .unwrap_or_else(|| "Unknown".to_string());
    let original_title = detail.original_title.or(detail.original_name);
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

    let keywords: Vec<String> = detail
        .keywords
        .map(|kb| {
            kb.keywords
                .or(kb.results)
                .unwrap_or_default()
                .into_iter()
                .map(|k| k.name.trim().to_string())
                .filter(|k| !k.is_empty())
                .take(20)
                .collect()
        })
        .unwrap_or_default();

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

    let original_language: Option<String> = detail
        .original_language
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(|s| s.to_string());
    let origin_country = detail_origin_countries(&detail.origin_country, &detail.production_countries);

    let images_dir = cache_dir.join("images");
    std::fs::create_dir_all(&images_dir).map_err(|e| e.to_string())?;

    let poster_local = match detail.poster_path {
        Some(p) => {
            let dest = images_dir.join(format!("{}_{}_poster.jpg", endpoint, detail.id));
            download_image(&client, &format!("{}{}", TMDB_IMG_POSTER, p), &dest)
                .await
                .ok()
                .map(|p| p.to_string_lossy().to_string())
        }
        None => None,
    };

    let backdrop_local = match detail.backdrop_path {
        Some(b) => {
            let dest = images_dir.join(format!("{}_{}_backdrop.jpg", endpoint, detail.id));
            download_image(&client, &format!("{}{}", TMDB_IMG_BACKDROP, b), &dest)
                .await
                .ok()
                .map(|p| p.to_string_lossy().to_string())
        }
        None => None,
    };

    let genres_json = serde_json::to_string(&genres).unwrap_or_else(|_| "[]".to_string());
    let keywords_json = serde_json::to_string(&keywords).unwrap_or_else(|_| "[]".to_string());
    let cast_json = serde_json::to_string(&cast_members).unwrap_or_else(|_| "[]".to_string());
    let origin_country_json = if origin_country.is_empty() {
        "[]".to_string()
    } else {
        serde_json::to_string(&origin_country).unwrap_or_else(|_| "[]".to_string())
    };
    let auto_mood = crate::db::classify_mood(&genres, &keywords);

    let external_id = detail.id.to_string();
    let imdb_id = detail
        .external_ids
        .as_ref()
        .and_then(|e| e.imdb_id.as_deref())
        .map(str::trim)
        .filter(|s| s.starts_with("tt"))
        .map(str::to_string);
    let total_seasons = if endpoint == "tv" {
        detail.number_of_seasons
    } else {
        None
    };
    let total_episodes = if endpoint == "tv" {
        detail.number_of_episodes
    } else {
        None
    };
    let now = chrono::Utc::now().to_rfc3339();

    let final_item_id = {
        let conn = db.conn.lock().map_err(|e| e.to_string())?;

        // If another media_item already owns this (tmdb_id, media_type), merge files and tracker data into it
        let existing_owner: Option<i64> = conn
            .query_row(
                "SELECT id FROM media_items WHERE tmdb_id = ?1 AND media_type = ?2 AND id != ?3",
                params![detail.id, endpoint, item_id],
                |r| r.get(0),
            )
            .optional()
            .map_err(|e| e.to_string())?;

        if let Some(target_id) = existing_owner {
            conn.execute(
                "UPDATE media_files SET media_item_id = ?1 WHERE media_item_id = ?2",
                params![target_id, item_id],
            )
            .map_err(|e| e.to_string())?;
            conn.execute(
                "INSERT OR IGNORE INTO watched_episodes
                    (media_item_id, season_number, episode_number, episode_title, runtime, watched_at)
                 SELECT ?1, season_number, episode_number, episode_title, runtime, watched_at
                 FROM watched_episodes WHERE media_item_id = ?2",
                params![target_id, item_id],
            )
            .map_err(|e| e.to_string())?;
            conn.execute(
                "INSERT OR IGNORE INTO custom_list_items
                    (list_id, media_item_id, notes, tier, sort_order, added_at)
                 SELECT list_id, ?1, notes, tier, sort_order, added_at
                 FROM custom_list_items WHERE media_item_id = ?2",
                params![target_id, item_id],
            )
            .map_err(|e| e.to_string())?;
            // If target had no tracking state yet, preserve any tracking state from the source item
            let target_untracked: bool = conn
                .query_row(
                    "SELECT track_status = 'none' AND want_to_watch = 0 AND is_favorite = 0 AND tier IS NULL
                     FROM media_items WHERE id = ?1",
                    params![target_id],
                    |r| r.get(0),
                )
                .unwrap_or(false);
            if target_untracked {
                let _ = conn.execute(
                    "UPDATE media_items SET
                        watch_status = (SELECT watch_status FROM media_items WHERE id = ?2),
                        track_status = (SELECT track_status FROM media_items WHERE id = ?2),
                        want_to_watch = (SELECT want_to_watch FROM media_items WHERE id = ?2),
                        planned_priority = (SELECT planned_priority FROM media_items WHERE id = ?2),
                        is_favorite = (SELECT is_favorite FROM media_items WHERE id = ?2),
                        tier = (SELECT tier FROM media_items WHERE id = ?2),
                        completed_at = (SELECT completed_at FROM media_items WHERE id = ?2),
                        last_watched_at = (SELECT last_watched_at FROM media_items WHERE id = ?2),
                        updated_at = ?3,
                        sync_dirty = 1
                     WHERE id = ?1",
                    params![target_id, item_id, now],
                );
            }
            conn.execute(
                "UPDATE media_items SET
                    external_id = COALESCE(external_id, ?1),
                    total_seasons = COALESCE(?2, total_seasons),
                    total_episodes = COALESCE(?3, total_episodes),
                    original_language = COALESCE(?6, original_language),
                    origin_country_json = CASE WHEN ?7 != '[]' THEN ?7 ELSE origin_country_json END,
                    updated_at = ?4
                 WHERE id = ?5",
                params![
                    external_id,
                    total_seasons,
                    total_episodes,
                    now,
                    target_id,
                    original_language,
                    origin_country_json
                ],
            )
            .map_err(|e| e.to_string())?;
            conn.execute("DELETE FROM media_items WHERE id = ?1", params![item_id])
                .map_err(|e| e.to_string())?;
            target_id
        } else {
            conn.execute(
                "UPDATE media_items SET
                    tmdb_id = ?1,
                    external_id = ?17,
                    media_type = ?2,
                    title = ?3,
                    original_title = ?4,
                    year = ?5,
                    overview = ?6,
                    director = ?7,
                    genres_json = ?8,
                    keywords_json = ?9,
                    cast_json = ?10,
                    rating = ?11,
                    runtime = ?12,
                    total_seasons = COALESCE(?18, total_seasons),
                    total_episodes = COALESCE(?19, total_episodes),
                    poster_local_path = COALESCE(?13, poster_local_path),
                    backdrop_local_path = COALESCE(?14, backdrop_local_path),
                    mood = CASE WHEN mood_locked = 0 AND mood = 'uncategorized' THEN ?15 ELSE mood END,
                    original_language = COALESCE(?21, original_language),
                    origin_country_json = CASE WHEN ?22 != '[]' THEN ?22 ELSE origin_country_json END,
                    updated_at = ?20
                 WHERE id = ?16",
                params![
                    detail.id,
                    endpoint,
                    title,
                    original_title,
                    year,
                    detail.overview,
                    director,
                    genres_json,
                    keywords_json,
                    cast_json,
                    detail.vote_average,
                    runtime,
                    poster_local,
                    backdrop_local,
                    auto_mood,
                    item_id,
                    external_id,
                    total_seasons,
                    total_episodes,
                    now,
                    original_language,
                    origin_country_json
                ],
            )
            .map_err(|e| e.to_string())?;
            item_id
        }
    };

    if let Some(ref iid) = imdb_id {
        let _ = db.attach_external_ids(final_item_id, Some(iid), Some(detail.id), Some(&external_id));
    }

    if let Some(ref p_path) = poster_local {
        if let Ok(settings) = db.get_settings() {
            if settings.auto_apply_folder_posters {
                let _ = folder_icon::apply_item_folder_poster(db, final_item_id, p_path);
            }
        }
    }

    Ok(())
}

#[derive(Deserialize)]
struct ImagesResponse {
    posters: Vec<ImageItem>,
}

#[derive(Deserialize)]
struct ImageItem {
    file_path: String,
    iso_639_1: Option<String>,
}

pub async fn backfill_missing_keywords(db: &Database, api_key: &str) -> Result<usize, String> {
    if api_key.trim().is_empty() {
        return Ok(0);
    }
    let _ = api_key;
    let targets: Vec<(i64, i64, String)> = {
        let conn = db.conn.lock().map_err(|e| e.to_string())?;
        let mut stmt = conn
            .prepare(
                "SELECT id, tmdb_id, media_type
                 FROM media_items
                 WHERE tmdb_id IS NOT NULL AND keywords_json = '[]'",
            )
            .map_err(|e| e.to_string())?;
        let rows: Vec<(i64, i64, String)> = stmt
            .query_map([], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)))
            .map_err(|e| e.to_string())?
            .filter_map(|r| r.ok())
            .collect();
        rows
    };

    if targets.is_empty() {
        return Ok(0);
    }

    let client = http_client()?;
    let mut updated = 0usize;

    for chunk in targets.chunks(8) {
        let mut handles = Vec::with_capacity(chunk.len());
        for (item_id, tmdb_id, media_type) in chunk {
            let client = client.clone();
            let api_key = api_key.to_string();
            let endpoint = if media_type == "tv" { "tv" } else { "movie" };
            let path = format!("{}/{}/keywords", endpoint, tmdb_id);
            let item_id = *item_id;
            handles.push(tokio::spawn(async move {
                let resp = tmdb_get(&client, &api_key, &path)
                    .send()
                    .await
                    .ok()?;
                if !resp.status().is_success() {
                    return None;
                }
                let kb = resp.json::<KeywordsBlock>().await.ok()?;
                let kws: Vec<String> = kb
                    .keywords
                    .or(kb.results)
                    .unwrap_or_default()
                    .into_iter()
                    .map(|k| k.name.trim().to_string())
                    .filter(|k| !k.is_empty())
                    .take(20)
                    .collect();
                Some((item_id, kws))
            }));
        }

        for h in handles {
            if let Ok(Some((item_id, kws))) = h.await {
                if !kws.is_empty() {
                    if let Ok(json) = serde_json::to_string(&kws) {
                        if let Ok(conn) = db.conn.lock() {
                            if conn
                                .execute(
                                    "UPDATE media_items SET keywords_json = ?1 WHERE id = ?2",
                                    params![json, item_id],
                                )
                                .is_ok()
                            {
                                updated += 1;
                            }
                        }
                    }
                }
            }
        }
    }

    Ok(updated)
}

pub async fn fetch_title_facets(
    api_key: &str,
    tmdb_id: i64,
    media_type: &str,
) -> Option<(Option<String>, Vec<String>)> {
    let endpoint = if media_type == "tv" { "tv" } else { "movie" };
    let client = http_client().ok()?;
    let resp = tmdb_get(&client, api_key, &format!("{}/{}", endpoint, tmdb_id))
        .send()
        .await
        .ok()?;
    if !resp.status().is_success() {
        return None;
    }
    let detail: DetailResponse = resp.json().await.ok()?;
    let language = detail
        .original_language
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty());
    let countries = detail_origin_countries(&detail.origin_country, &detail.production_countries);
    Some((language, countries))
}

pub async fn backfill_language_country(db: &Database, api_key: &str) -> Result<usize, String> {
    if api_key.trim().is_empty() {
        return Ok(0);
    }
    // (row id, tmdb id, media type, is_want_to_download)
    let targets: Vec<(i64, i64, String, bool)> = {
        let conn = db.conn.lock().map_err(|e| e.to_string())?;
        let mut rows: Vec<(i64, i64, String, bool)> = Vec::new();
        {
            let mut stmt = conn
                .prepare(
                    "SELECT id, tmdb_id, media_type
                     FROM media_items
                     WHERE tmdb_id IS NOT NULL AND original_language IS NULL",
                )
                .map_err(|e| e.to_string())?;
            let mapped = stmt
                .query_map([], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)))
                .map_err(|e| e.to_string())?;
            for r in mapped.flatten() {
                rows.push((r.0, r.1, r.2, false));
            }
        }
        {
            let mut stmt = conn
                .prepare(
                    "SELECT id, tmdb_id, media_type
                     FROM want_to_download
                     WHERE original_language IS NULL",
                )
                .map_err(|e| e.to_string())?;
            let mapped = stmt
                .query_map([], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)))
                .map_err(|e| e.to_string())?;
            for r in mapped.flatten() {
                rows.push((r.0, r.1, r.2, true));
            }
        }
        rows
    };

    if targets.is_empty() {
        return Ok(0);
    }

    let mut updated = 0usize;

    for chunk in targets.chunks(8) {
        let mut handles = Vec::with_capacity(chunk.len());
        for (row_id, tmdb_id, media_type, is_wtd) in chunk {
            let api_key = api_key.to_string();
            let media_type = media_type.clone();
            let row_id = *row_id;
            let tmdb_id = *tmdb_id;
            let is_wtd = *is_wtd;
            handles.push(tokio::spawn(async move {
                let (lang, countries) = fetch_title_facets(&api_key, tmdb_id, &media_type).await?;
                Some((row_id, is_wtd, lang, countries))
            }));
        }

        for h in handles {
            if let Ok(Some((row_id, is_wtd, lang, countries))) = h.await {
                if lang.is_none() && countries.is_empty() {
                    continue;
                }
                let countries_json = if countries.is_empty() {
                    "[]".to_string()
                } else {
                    serde_json::to_string(&countries).unwrap_or_else(|_| "[]".to_string())
                };
                if let Ok(conn) = db.conn.lock() {
                    let table = if is_wtd { "want_to_download" } else { "media_items" };
                    let sql = format!(
                        "UPDATE {} SET
                            original_language = COALESCE(?1, original_language),
                            origin_country_json = CASE WHEN ?2 != '[]' THEN ?2 ELSE origin_country_json END
                         WHERE id = ?3",
                        table
                    );
                    if conn.execute(&sql, params![lang, countries_json, row_id]).is_ok() {
                        updated += 1;
                    }
                }
            }
        }
    }

    Ok(updated)
}

async fn download_image(
    client: &reqwest::Client,
    url: &str,
    dest: &PathBuf,
) -> Result<PathBuf, String> {
    if dest.exists() {
        return Ok(dest.clone());
    }
    let bytes = client
        .get(url)
        .send()
        .await
        .map_err(|e| e.to_string())?
        .bytes()
        .await
        .map_err(|e| e.to_string())?;
    std::fs::write(dest, &bytes).map_err(|e| e.to_string())?;
    Ok(dest.clone())
}

pub async fn get_tmdb_posters(
    api_key: &str,
    tmdb_id: i64,
    media_type: &str,
) -> Result<Vec<TmdbPosterOption>, String> {
    let endpoint = if media_type == "tv" { "tv" } else { "movie" };
    let client = http_client()?;
    let resp = tmdb_get(&client, api_key, &format!("{}/{}/images", endpoint, tmdb_id))
        .send()
        .await
        .map_err(|e| format!("TMDB images request failed: {}", e))?;

    if !resp.status().is_success() {
        return Err(format!("TMDB returned status {}", resp.status()));
    }

    let parsed: ImagesResponse = resp.json().await.map_err(|e| e.to_string())?;
    Ok(parsed
        .posters
        .into_iter()
        .take(24)
        .map(|p| TmdbPosterOption {
            preview_url: format!("https://image.tmdb.org/t/p/w342{}", p.file_path),
            file_path: p.file_path,
            language: p.iso_639_1,
        })
        .collect())
}

pub async fn set_custom_poster(
    db: &Database,
    cache_dir: &Path,
    item_id: i64,
    tmdb_id: i64,
    media_type: &str,
    tmdb_file_path: &str,
) -> Result<String, String> {
    let endpoint = if media_type == "tv" { "tv" } else { "movie" };
    let images_dir = cache_dir.join("images");
    std::fs::create_dir_all(&images_dir).map_err(|e| e.to_string())?;

    let clean_slug: String = tmdb_file_path
        .trim_start_matches('/')
        .chars()
        .filter(|c| c.is_ascii_alphanumeric())
        .collect();
    let dest = images_dir.join(format!("{}_{}_poster_{}.jpg", endpoint, tmdb_id, clean_slug));

    let client = http_client()?;
    let url = format!("{}{}", TMDB_IMG_POSTER, tmdb_file_path);
    download_image(&client, &url, &dest).await?;

    let dest_str = dest.to_string_lossy().to_string();
    {
        let conn = db.conn.lock().map_err(|e| e.to_string())?;
        conn.execute(
            "UPDATE media_items SET poster_local_path = ?1 WHERE id = ?2",
            params![dest_str, item_id],
        )
        .map_err(|e| e.to_string())?;
    }

    if let Ok(settings) = db.get_settings() {
        if settings.auto_apply_folder_posters {
            let _ = folder_icon::apply_item_folder_poster(db, item_id, &dest_str);
        }
    }

    Ok(dest_str)
}

pub async fn fetch_torrent_tmdb_match(
    api_key: &str,
    cache_dir: &Path,
    hash: &str,
    query_title: &str,
    media_type: &str,
    year: Option<i32>,
    resolution: Option<String>,
    explicit_tmdb_id: Option<i64>,
) -> Result<crate::models::TorrentMatch, String> {
    if api_key.trim().is_empty() {
        return Err("TMDB API key is not configured".to_string());
    }
    let endpoint = if media_type == "tv" { "tv" } else { "movie" };
    let client = http_client()?;

    let tmdb_id = match explicit_tmdb_id {
        Some(id) => id,
        None => {
            let candidates = search_candidates(api_key, query_title, endpoint, year).await?;
            let first = candidates
                .into_iter()
                .next()
                .ok_or_else(|| format!("No TMDB match found for '{}'", query_title))?;
            first.tmdb_id
        }
    };

    let resp = tmdb_get(&client, api_key, &format!("{}/{}", endpoint, tmdb_id))
        .query(&[("append_to_response", "credits")])
        .send()
        .await
        .map_err(|e| format!("TMDB request failed: {}", e))?;

    if !resp.status().is_success() {
        return Err(format!("TMDB returned status {}", resp.status()));
    }

    let detail: DetailResponse = resp.json().await.map_err(|e| e.to_string())?;
    let title = detail
        .title
        .or(detail.name)
        .unwrap_or_else(|| query_title.to_string());
    let parsed_year = parse_year(
        detail
            .release_date
            .as_deref()
            .or(detail.first_air_date.as_deref()),
    )
    .or(year);

    let genres: Vec<String> = detail
        .genres
        .unwrap_or_default()
        .into_iter()
        .map(|g| g.name)
        .collect();

    let mut director: Option<String> = None;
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
    }
    if director.is_none() {
        if let Some(creators) = detail.created_by {
            let names: Vec<String> = creators.into_iter().map(|c| c.name).take(2).collect();
            if !names.is_empty() {
                director = Some(names.join(", "));
            }
        }
    }

    let images_dir = cache_dir.join("images");
    std::fs::create_dir_all(&images_dir).map_err(|e| e.to_string())?;

    let poster_local_path = match detail.poster_path {
        Some(p) => {
            let dest = images_dir.join(format!("{}_{}_poster.jpg", endpoint, detail.id));
            if dest.exists() {
                Some(dest.to_string_lossy().to_string())
            } else {
                download_image(&client, &format!("{}{}", TMDB_IMG_POSTER, p), &dest)
                    .await
                    .ok()
                    .map(|p| p.to_string_lossy().to_string())
            }
        }
        None => None,
    };

    let runtime = detail
        .runtime
        .or_else(|| detail.episode_run_time.and_then(|v| v.into_iter().next()));

    Ok(crate::models::TorrentMatch {
        hash: hash.to_string(),
        tmdb_id: Some(detail.id),
        imdb_id: None,
        media_type: endpoint.to_string(),
        title,
        year: parsed_year,
        director,
        genres,
        poster_local_path,
        rating: detail.vote_average,
        runtime,
        resolution,
        is_media: true,
        media_item_id: None,
        files_checked: true,
    })
}

#[derive(Deserialize)]
struct MultiSearchResponse {
    #[serde(default)]
    total_pages: Option<u32>,
    #[serde(default)]
    total_results: Option<u32>,
    results: Vec<MultiSearchItem>,
}

#[derive(Deserialize)]
struct MultiSearchItem {
    id: i64,
    media_type: Option<String>,
    title: Option<String>,
    name: Option<String>,
    release_date: Option<String>,
    first_air_date: Option<String>,
    overview: Option<String>,
    poster_path: Option<String>,
    genre_ids: Option<Vec<i64>>,
}

#[derive(Deserialize)]
struct ExternalIdsResponse {
    imdb_id: Option<String>,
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

fn tmdb_genre_id(name: &str, media_type: &str) -> Option<i64> {
    match name.trim().to_lowercase().as_str() {
        "action" => Some(if media_type == "tv" { 10759 } else { 28 }),
        "adventure" => Some(if media_type == "tv" { 10759 } else { 12 }),
        "action & adventure" => Some(10759),
        "animation" => Some(16),
        "comedy" => Some(35),
        "crime" => Some(80),
        "documentary" => Some(99),
        "drama" => Some(18),
        "family" => Some(10751),
        "fantasy" => Some(if media_type == "tv" { 10765 } else { 14 }),
        "history" => Some(36),
        "horror" => Some(27),
        "kids" => Some(10762),
        "music" => Some(10402),
        "mystery" => Some(9648),
        "romance" => Some(10749),
        "science fiction" | "sci-fi" => Some(if media_type == "tv" { 10765 } else { 878 }),
        "sci-fi & fantasy" => Some(10765),
        "thriller" => Some(53),
        "war" | "politics" => Some(if media_type == "tv" { 10768 } else { 10752 }),
        "war & politics" => Some(10768),
        "western" => Some(37),
        _ => None,
    }
}

fn apply_discover_filters(
    mut req: reqwest::RequestBuilder,
    mt: &str,
    year: Option<&str>,
    genres: Option<&[String]>,
    sort_by: Option<&str>,
    language: Option<&str>,
    country: Option<&str>,
) -> reqwest::RequestBuilder {
    let raw_sort = sort_by.filter(|s| !s.trim().is_empty()).unwrap_or("popularity.desc");
    let sort = if mt == "tv" && raw_sort == "primary_release_date.desc" {
        "first_air_date.desc"
    } else {
        raw_sort
    };
    req = req.query(&[("sort_by", sort)]);
    if sort == "vote_average.desc" {
        req = req.query(&[("vote_count.gte", "150")]);
    }

    if let Some(g_list) = genres {
        let ids: Vec<String> = g_list
            .iter()
            .filter_map(|g| tmdb_genre_id(g, mt).map(|id| id.to_string()))
            .collect();
        if !ids.is_empty() {
            req = req.query(&[("with_genres", ids.join(","))]);
        }
    }

    if let Some(y) = year.map(str::trim).filter(|s| !s.is_empty() && *s != "all") {
        let date_field = if mt == "tv" {
            "first_air_date"
        } else {
            "primary_release_date"
        };
        let year_field = if mt == "tv" {
            "first_air_date_year"
        } else {
            "primary_release_year"
        };
        if y.ends_with('s') && y.len() == 5 {
            if let Ok(dec) = y[..4].parse::<i32>() {
                req = req.query(&[
                    (format!("{}.gte", date_field), format!("{}-01-01", dec)),
                    (format!("{}.lte", date_field), format!("{}-12-31", dec + 9)),
                ]);
            }
        } else if y.len() == 4 && y.chars().all(|c| c.is_ascii_digit()) {
            req = req.query(&[(year_field, y)]);
        }
    }
    if let Some(lang) = language.map(str::trim).filter(|s| !s.is_empty() && *s != "all") {
        req = req.query(&[("with_original_language", lang)]);
    }
    if let Some(ctry) = country.map(str::trim).filter(|s| !s.is_empty() && *s != "all") {
        req = req.query(&[("with_origin_country", ctry)]);
    }
    req
}

pub async fn discover_search(
    db: &Database,
    api_key: &str,
    query: &str,
    media_type: &str,
    page: Option<u32>,
    year: Option<&str>,
    genres: Option<&[String]>,
    sort_by: Option<&str>,
    language: Option<&str>,
    country: Option<&str>,
    limit: Option<u32>,
) -> Result<crate::models::DiscoverResponse, String> {
    let client = http_client()?;
    let trimmed = query.trim();
    let page_num = page.unwrap_or(1).max(1);
    // Callers that only show a handful of rows (command search) can request a
    // smaller page so a single TMDB page is fetched instead of 2–3.
    let page_size: u32 = limit.unwrap_or(36).clamp(1, 48);
    let has_filters = year
        .map(|y| !y.trim().is_empty() && y != "all")
        .unwrap_or(false)
        || genres.map(|g| !g.is_empty()).unwrap_or(false)
        || sort_by
            .map(|s| !s.trim().is_empty() && s != "popularity.desc")
            .unwrap_or(false)
        || language
            .map(|l| !l.trim().is_empty() && l != "all")
            .unwrap_or(false)
        || country
            .map(|c| !c.trim().is_empty() && c != "all")
            .unwrap_or(false);

    let mut raw_results: Vec<(MultiSearchItem, Option<&'static str>)> = Vec::new();
    let resp_page = page_num;
    let mut total_pages = 1u32;
    let mut total_results = 0u32;

    if !trimmed.is_empty() {
        let path = match media_type {
            "movie" => "search/movie",
            "tv" => "search/tv",
            _ => "search/multi",
        };
        let start_idx = (page_num - 1) * page_size;
        let start_tmdb_page = (start_idx / 20) + 1;
        let end_tmdb_page = ((start_idx + page_size - 1) / 20) + 1;
        let offset = (start_idx % 20) as usize;

        let mut join_set = tokio::task::JoinSet::new();
        for tp in start_tmdb_page..=end_tmdb_page {
            let c = client.clone();
            let k = api_key.to_string();
            let p = path.to_string();
            let q = trimmed.to_string();
            let y_opt = year
                .map(str::trim)
                .filter(|s| s.len() == 4 && s.chars().all(|ch| ch.is_ascii_digit()))
                .map(|s| s.to_string());
            let mt = media_type.to_string();
            join_set.spawn(async move {
                let mut req = tmdb_get(&c, &k, &p)
                    .query(&[("query", q.as_str()), ("page", &tp.to_string())]);
                if let Some(y) = y_opt {
                    if mt == "movie" {
                        req = req.query(&[("primary_release_year", y.as_str())]);
                    } else if mt == "tv" {
                        req = req.query(&[("first_air_date_year", y.as_str())]);
                    }
                }
                let resp = req.send().await.ok()?;
                if !resp.status().is_success() {
                    return None;
                }
                let parsed: MultiSearchResponse = resp.json().await.ok()?;
                Some((tp, parsed))
            });
        }
        let mut pages_data: Vec<(u32, MultiSearchResponse)> = Vec::new();
        while let Some(res) = join_set.join_next().await {
            if let Ok(Some(pair)) = res {
                pages_data.push(pair);
            }
        }
        pages_data.sort_by_key(|(tp, _)| *tp);
        if let Some((_, first)) = pages_data.first() {
            total_results = first.total_results.unwrap_or(first.results.len() as u32);
            let max_tmdb_items = first.total_pages.unwrap_or(1).min(500) * 20;
            let capped = total_results.min(max_tmdb_items);
            total_pages = ((capped + page_size - 1) / page_size).max(1);
        }
        let flat: Vec<MultiSearchItem> = pages_data
            .into_iter()
            .flat_map(|(_, p)| p.results.into_iter())
            .collect();
        for item in flat.into_iter().skip(offset).take(page_size as usize) {
            raw_results.push((item, None));
        }
    } else if has_filters || media_type == "movie" || media_type == "tv" {
        if media_type == "movie" || media_type == "tv" {
            let path = if media_type == "tv" {
                "discover/tv"
            } else {
                "discover/movie"
            };
            let start_idx = (page_num - 1) * page_size;
            let start_tmdb_page = (start_idx / 20) + 1;
            let end_tmdb_page = ((start_idx + page_size - 1) / 20) + 1;
            let offset = (start_idx % 20) as usize;
            let forced_mt = if media_type == "tv" { "tv" } else { "movie" };

            let mut join_set = tokio::task::JoinSet::new();
            for tp in start_tmdb_page..=end_tmdb_page {
                let c = client.clone();
                let k = api_key.to_string();
                let p = path.to_string();
                let mt = media_type.to_string();
                let yr = year.map(|s| s.to_string());
                let gn = genres.map(|g| g.to_vec());
                let sb = sort_by.map(|s| s.to_string());
                let lg = language.map(|s| s.to_string());
                let ct = country.map(|s| s.to_string());
                join_set.spawn(async move {
                    let mut req = tmdb_get(&c, &k, &p)
                        .query(&[("page", &tp.to_string())]);
                    req = apply_discover_filters(
                        req,
                        &mt,
                        yr.as_deref(),
                        gn.as_deref(),
                        sb.as_deref(),
                        lg.as_deref(),
                        ct.as_deref(),
                    );
                    let resp = req.send().await.ok()?;
                    if !resp.status().is_success() {
                        return None;
                    }
                    let parsed: MultiSearchResponse = resp.json().await.ok()?;
                    Some((tp, parsed))
                });
            }
            let mut pages_data: Vec<(u32, MultiSearchResponse)> = Vec::new();
            while let Some(res) = join_set.join_next().await {
                if let Ok(Some(pair)) = res {
                    pages_data.push(pair);
                }
            }
            pages_data.sort_by_key(|(tp, _)| *tp);
            if let Some((_, first)) = pages_data.first() {
                total_results = first.total_results.unwrap_or(first.results.len() as u32);
                let max_tmdb_items = first.total_pages.unwrap_or(1).min(500) * 20;
                let capped = total_results.min(max_tmdb_items);
                total_pages = ((capped + page_size - 1) / page_size).max(1);
            }
            let flat: Vec<MultiSearchItem> = pages_data
                .into_iter()
                .flat_map(|(_, p)| p.results.into_iter())
                .collect();
            for item in flat.into_iter().skip(offset).take(page_size as usize) {
                raw_results.push((item, Some(forced_mt)));
            }
        } else {
            // "all" with filters: 24 movies + 24 tv shows per page
            let half = page_size / 2;
            let start_idx = (page_num - 1) * half;
            let start_tp = (start_idx / 20) + 1;
            let end_tp = ((start_idx + half - 1) / 20) + 1;
            let offset = (start_idx % 20) as usize;

            let mut movies_pages: Vec<(u32, MultiSearchResponse)> = Vec::new();
            let mut tv_pages: Vec<(u32, MultiSearchResponse)> = Vec::new();
            let mut join_set = tokio::task::JoinSet::new();
            for tp in start_tp..=end_tp {
                for mt in ["movie", "tv"] {
                    let c = client.clone();
                    let k = api_key.to_string();
                    let p = if mt == "tv" { "discover/tv" } else { "discover/movie" }.to_string();
                    let mt_s = mt.to_string();
                    let yr = year.map(|s| s.to_string());
                    let gn = genres.map(|g| g.to_vec());
                    let sb = sort_by.map(|s| s.to_string());
                    let lg = language.map(|s| s.to_string());
                    let ct = country.map(|s| s.to_string());
                    join_set.spawn(async move {
                        let mut req = tmdb_get(&c, &k, &p).query(&[("page", &tp.to_string())]);
                        req = apply_discover_filters(
                            req,
                            &mt_s,
                            yr.as_deref(),
                            gn.as_deref(),
                            sb.as_deref(),
                            lg.as_deref(),
                            ct.as_deref(),
                        );
                        let resp = req.send().await.ok()?;
                        if !resp.status().is_success() {
                            return None;
                        }
                        let parsed: MultiSearchResponse = resp.json().await.ok()?;
                        Some((mt_s, tp, parsed))
                    });
                }
            }
            while let Some(res) = join_set.join_next().await {
                if let Ok(Some((mt_s, tp, parsed))) = res {
                    if mt_s == "tv" {
                        tv_pages.push((tp, parsed));
                    } else {
                        movies_pages.push((tp, parsed));
                    }
                }
            }
            movies_pages.sort_by_key(|(tp, _)| *tp);
            tv_pages.sort_by_key(|(tp, _)| *tp);
            let m_total = movies_pages.first().and_then(|(_, p)| p.total_results).unwrap_or(0);
            let t_total = tv_pages.first().and_then(|(_, p)| p.total_results).unwrap_or(0);
            total_results = m_total + t_total;
            let max_tp = movies_pages
                .first()
                .and_then(|(_, p)| p.total_pages)
                .unwrap_or(1)
                .max(tv_pages.first().and_then(|(_, p)| p.total_pages).unwrap_or(1))
                .min(500);
            total_pages = (((max_tp * 20) + half - 1) / half).max(1);

            let m_items: Vec<MultiSearchItem> = movies_pages
                .into_iter()
                .flat_map(|(_, p)| p.results.into_iter())
                .skip(offset)
                .take(half as usize)
                .collect();
            let t_items: Vec<MultiSearchItem> = tv_pages
                .into_iter()
                .flat_map(|(_, p)| p.results.into_iter())
                .skip(offset)
                .take(half as usize)
                .collect();
            let max_len = m_items.len().max(t_items.len());
            let mut m_iter = m_items.into_iter();
            let mut t_iter = t_items.into_iter();
            for _ in 0..max_len {
                if let Some(m) = m_iter.next() {
                    raw_results.push((m, Some("movie")));
                }
                if let Some(t) = t_iter.next() {
                    raw_results.push((t, Some("tv")));
                }
            }
        }
    } else {
        let start_idx = (page_num - 1) * page_size;
        let start_tmdb_page = (start_idx / 20) + 1;
        let end_tmdb_page = ((start_idx + page_size - 1) / 20) + 1;
        let offset = (start_idx % 20) as usize;

        let mut join_set = tokio::task::JoinSet::new();
        for tp in start_tmdb_page..=end_tmdb_page {
            let c = client.clone();
            let k = api_key.to_string();
            join_set.spawn(async move {
                let resp = tmdb_get(&c, &k, "trending/all/week")
                    .query(&[("page", &tp.to_string())])
                    .send()
                    .await
                    .ok()?;
                if !resp.status().is_success() {
                    return None;
                }
                let parsed: MultiSearchResponse = resp.json().await.ok()?;
                Some((tp, parsed))
            });
        }
        let mut pages_data: Vec<(u32, MultiSearchResponse)> = Vec::new();
        while let Some(res) = join_set.join_next().await {
            if let Ok(Some(pair)) = res {
                pages_data.push(pair);
            }
        }
        pages_data.sort_by_key(|(tp, _)| *tp);
        if let Some((_, first)) = pages_data.first() {
            total_results = first.total_results.unwrap_or(first.results.len() as u32);
            let max_tmdb_items = first.total_pages.unwrap_or(1).min(500) * 20;
            let capped = total_results.min(max_tmdb_items);
            total_pages = ((capped + page_size - 1) / page_size).max(1);
        }
        let flat: Vec<MultiSearchItem> = pages_data
            .into_iter()
            .flat_map(|(_, p)| p.results.into_iter())
            .collect();
        for item in flat.into_iter().skip(offset).take(page_size as usize) {
            raw_results.push((item, None));
        }
    }

    let mut out = Vec::new();
    for (item, forced_mt) in raw_results.into_iter().take(page_size as usize) {
        let mt = if let Some(fmt) = forced_mt {
            fmt
        } else {
            match item.media_type.as_deref() {
                Some("movie") => "movie",
                Some("tv") => "tv",
                Some(_) => continue,
                None => {
                    if media_type == "tv" {
                        "tv"
                    } else {
                        "movie"
                    }
                }
            }
        };
        let title = match item.title.or(item.name) {
            Some(t) if !t.trim().is_empty() => t,
            _ => continue,
        };
        let year = parse_year(item.release_date.as_deref().or(item.first_air_date.as_deref()));
        let genres = crate::db::normalize_genres(
            item.genre_ids
                .unwrap_or_default()
                .into_iter()
                .filter_map(|id| tmdb_genre_name(id).map(|s| s.to_string()))
                .collect(),
        );
        let poster_url = item
            .poster_path
            .map(|p| format!("https://image.tmdb.org/t/p/w342{}", p));

        let (in_library_id, on_disk, track_status, want_to_watch, planned_priority, tier) =
            db.find_discover_library_state(item.id, mt);
        let in_wishlist = db.is_in_want_to_download(item.id, mt);

        out.push(crate::models::DiscoverItem {
            tmdb_id: item.id,
            media_type: mt.to_string(),
            title,
            year,
            director: None,
            genres,
            runtime: None,
            overview: item.overview,
            poster_url,
            imdb_id: None,
            in_library_id,
            on_disk,
            track_status,
            want_to_watch,
            planned_priority,
            tier,
            in_wishlist,
        });
    }

    // Populate directors/creators concurrently for Discover cards
    if !out.is_empty() {
        let mut join_set: tokio::task::JoinSet<(usize, Option<String>)> = tokio::task::JoinSet::new();
        for (idx, d) in out.iter().enumerate() {
            let client = client.clone();
            let key = api_key.to_string();
            let tmdb_id = d.tmdb_id;
            let mt = d.media_type.clone();
            join_set.spawn(async move {
                let director = if mt == "tv" {
                    let path = format!("tv/{}", tmdb_id);
                    if let Ok(resp) = tmdb_get(&client, &key, &path).send().await {
                        if let Ok(detail) = resp.json::<DetailResponse>().await {
                            let creators: Vec<String> = detail
                                .created_by
                                .unwrap_or_default()
                                .into_iter()
                                .map(|c| c.name)
                                .collect();
                            if creators.is_empty() {
                                None
                            } else {
                                Some(creators.join(", "))
                            }
                        } else {
                            None
                        }
                    } else {
                        None
                    }
                } else {
                    let path = format!("movie/{}/credits", tmdb_id);
                    if let Ok(resp) = tmdb_get(&client, &key, &path).send().await {
                        if let Ok(credits) = resp.json::<Credits>().await {
                            let dirs: Vec<String> = credits
                                .crew
                                .unwrap_or_default()
                                .into_iter()
                                .filter(|c| c.job == "Director")
                                .map(|c| c.name)
                                .collect();
                            if dirs.is_empty() {
                                None
                            } else {
                                Some(dirs.join(", "))
                            }
                        } else {
                            None
                        }
                    } else {
                        None
                    }
                };
                (idx, director)
            });
        }
        while let Some(res) = join_set.join_next().await {
            if let Ok((idx, Some(dir))) = res {
                if let Some(item) = out.get_mut(idx) {
                    item.director = Some(dir);
                }
            }
        }
    }

    Ok(crate::models::DiscoverResponse {
        items: out,
        page: resp_page,
        total_pages,
        total_results,
    })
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

#[derive(Deserialize)]
struct LocalizedTitleResponse {
    title: Option<String>,
    name: Option<String>,
    original_title: Option<String>,
    original_name: Option<String>,
}

/// Fetches the Arabic localized title for a TMDB movie or TV show, falling back
/// to its original title when TMDB has no Arabic translation.
pub async fn get_arabic_title(api_key: &str, tmdb_id: i64, media_type: &str) -> Option<String> {
    let endpoint = if media_type == "tv" { "tv" } else { "movie" };
    let client = http_client().ok()?;
    let resp = tmdb_get(&client, api_key, &format!("{}/{}", endpoint, tmdb_id))
        .query(&[("language", "ar")])
        .send()
        .await
        .ok()?;
    if !resp.status().is_success() {
        return None;
    }
    let parsed: LocalizedTitleResponse = resp.json().await.ok()?;
    [
        parsed.title,
        parsed.name,
        parsed.original_title,
        parsed.original_name,
    ]
    .into_iter()
    .flatten()
    .map(|s| s.trim().to_string())
    .find(|s| !s.is_empty())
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

#[derive(Deserialize)]
struct PersonKnownForRaw {
    title: Option<String>,
    name: Option<String>,
}

#[derive(Deserialize)]
struct PersonSearchResp {
    #[serde(default)]
    total_pages: Option<u32>,
    #[serde(default)]
    total_results: Option<u32>,
    #[serde(default)]
    results: Vec<PersonSearchRaw>,
}

#[derive(Deserialize)]
struct PersonSearchRaw {
    id: i64,
    name: String,
    #[serde(default)]
    profile_path: Option<String>,
    #[serde(default)]
    known_for_department: Option<String>,
    #[serde(default)]
    known_for: Vec<PersonKnownForRaw>,
}

fn format_department_noun(dept: Option<&str>) -> Option<String> {
    let d = dept?.trim();
    if d.is_empty() {
        return None;
    }
    let mapped = match d.to_ascii_lowercase().as_str() {
        "acting" => "Actor",
        "directing" => "Director",
        "writing" => "Writer",
        "production" => "Producer",
        "editing" => "Editor",
        "camera" => "Cinematographer",
        "sound" => "Sound",
        "art" => "Art Director",
        _ => d,
    };
    Some(mapped.to_string())
}

pub async fn search_tmdb_people(
    api_key: &str,
    query: &str,
    page: Option<u32>,
    limit: Option<u32>,
) -> Result<crate::models::TmdbPeopleResponse, String> {
    let trimmed = query.trim();
    let page_num = page.unwrap_or(1).max(1);
    // A small limit (command search shows ≤ 8 people) means one TMDB page
    // instead of the default three.
    let page_size: u32 = limit.unwrap_or(48).clamp(1, 48);
    let client = http_client()?;

    let start_idx = (page_num - 1) * page_size;
    let start_tp = (start_idx / 20) + 1;
    let end_tp = ((start_idx + page_size - 1) / 20) + 1;
    let offset = (start_idx % 20) as usize;

    let mut join_set = tokio::task::JoinSet::new();
    for tp in start_tp..=end_tp {
        let c = client.clone();
        let k = api_key.to_string();
        let q = trimmed.to_string();
        join_set.spawn(async move {
            let req = if q.is_empty() {
                tmdb_get(&c, &k, "person/popular").query(&[("page", &tp.to_string())])
            } else {
                tmdb_get(&c, &k, "search/person")
                    .query(&[("query", q.as_str()), ("page", &tp.to_string())])
            };
            let resp = req.send().await.ok()?;
            if !resp.status().is_success() {
                return None;
            }
            let parsed: PersonSearchResp = resp.json().await.ok()?;
            Some((tp, parsed))
        });
    }

    let mut pages_data: Vec<(u32, PersonSearchResp)> = Vec::new();
    while let Some(res) = join_set.join_next().await {
        if let Ok(Some(pair)) = res {
            pages_data.push(pair);
        }
    }
    pages_data.sort_by_key(|(tp, _)| *tp);

    let mut total_results = 0u32;
    let mut total_pages = 1u32;
    if let Some((_, first)) = pages_data.first() {
        total_results = first.total_results.unwrap_or(first.results.len() as u32);
        let max_tmdb_items = first.total_pages.unwrap_or(1).min(500) * 20;
        let capped = total_results.min(max_tmdb_items);
        total_pages = ((capped + page_size - 1) / page_size).max(1);
    }

    let items = pages_data
        .into_iter()
        .flat_map(|(_, p)| p.results.into_iter())
        .skip(offset)
        .take(page_size as usize)
        .map(|p| crate::models::TmdbPersonSearchItem {
            tmdb_id: p.id,
            name: p.name,
            department: format_department_noun(p.known_for_department.as_deref()),
            profile_url: p
                .profile_path
                .map(|path| format!("https://image.tmdb.org/t/p/w185{}", path)),
            known_for: p
                .known_for
                .into_iter()
                .filter_map(|k| k.title.or(k.name))
                .filter(|t| !t.trim().is_empty())
                .take(3)
                .collect(),
        })
        .collect();

    Ok(crate::models::TmdbPeopleResponse {
        items,
        page: page_num,
        total_pages,
        total_results,
    })
}

#[derive(Deserialize)]
struct PersonDetailResp {
    id: i64,
    name: String,
    known_for_department: Option<String>,
    biography: Option<String>,
    birthday: Option<String>,
    place_of_birth: Option<String>,
    profile_path: Option<String>,
    combined_credits: Option<PersonCombinedCredits>,
}

#[derive(Deserialize)]
struct PersonCombinedCredits {
    #[serde(default)]
    crew: Vec<PersonCrewCredit>,
    #[serde(default)]
    cast: Vec<PersonCastCredit>,
}

#[derive(Deserialize)]
struct PersonCrewCredit {
    id: i64,
    media_type: Option<String>,
    title: Option<String>,
    name: Option<String>,
    release_date: Option<String>,
    first_air_date: Option<String>,
    overview: Option<String>,
    poster_path: Option<String>,
    #[serde(default)]
    genre_ids: Vec<i64>,
    job: Option<String>,
    popularity: Option<f64>,
    #[serde(default)]
    video: Option<bool>,
}

#[derive(Deserialize)]
struct PersonCastCredit {
    id: i64,
    media_type: Option<String>,
    title: Option<String>,
    name: Option<String>,
    release_date: Option<String>,
    first_air_date: Option<String>,
    overview: Option<String>,
    poster_path: Option<String>,
    #[serde(default)]
    genre_ids: Vec<i64>,
    popularity: Option<f64>,
    #[serde(default)]
    video: Option<bool>,
}

#[derive(Deserialize)]
struct FilmographyMovieDetail {
    runtime: Option<i32>,
    #[serde(default)]
    video: Option<bool>,
    keywords: Option<FilmographyKeywords>,
}

#[derive(Deserialize)]
struct FilmographyKeywords {
    #[serde(default)]
    keywords: Vec<FilmographyKeyword>,
}

#[derive(Deserialize)]
struct FilmographyKeyword {
    name: String,
}

fn is_non_feature_keyword(name: &str) -> bool {
    let lower = name.trim().to_ascii_lowercase();
    matches!(
        lower.as_str(),
        "music video" | "short film" | "lyric video" | "short"
    )
}

fn is_upcoming_release(release_date: Option<&str>) -> bool {
    let Some(raw) = release_date.map(str::trim).filter(|s| !s.is_empty()) else {
        return true;
    };
    let today = chrono::Utc::now().format("%Y-%m-%d").to_string();
    raw > today.as_str()
}

fn sanitize_director_slug(name: &str) -> String {
    let mut slug: String = name
        .trim()
        .to_lowercase()
        .chars()
        .map(|c| if c.is_ascii_alphanumeric() { c } else { '_' })
        .collect();
    if slug.is_empty() {
        slug = "director".to_string();
    }
    slug
}

pub async fn fetch_director_avatars(
    api_key: &str,
    cache_dir: &Path,
    names: Vec<String>,
) -> std::collections::HashMap<String, Option<String>> {
    use std::collections::HashMap;
    let mut result: HashMap<String, Option<String>> = HashMap::new();
    let dir = cache_dir.join("directors");
    let _ = std::fs::create_dir_all(&dir);

    let mut to_fetch: Vec<(String, PathBuf, PathBuf)> = Vec::new();
    for raw_name in names {
        let name = raw_name.trim().to_string();
        if name.is_empty() || result.contains_key(&name) {
            continue;
        }
        let slug = sanitize_director_slug(&name);
        let jpg_path = dir.join(format!("{}.jpg", slug));
        let none_path = dir.join(format!("{}.none", slug));
        if jpg_path.exists() {
            result.insert(name, Some(jpg_path.to_string_lossy().to_string()));
        } else if none_path.exists() {
            result.insert(name, None);
        } else {
            to_fetch.push((name, jpg_path, none_path));
        }
    }

    if to_fetch.is_empty() {
        return result;
    }

    let Ok(client) = http_client() else {
        return result;
    };
    let sem = std::sync::Arc::new(tokio::sync::Semaphore::new(6));
    let mut join_set = tokio::task::JoinSet::new();

    for (name, jpg_path, none_path) in to_fetch {
        let c = client.clone();
        let key = api_key.to_string();
        let sem_c = sem.clone();
        join_set.spawn(async move {
            let Ok(_permit) = sem_c.acquire().await else {
                return (name, None);
            };
            let resp = tmdb_get(&c, &key, "search/person")
                .query(&[("query", name.as_str())])
                .send()
                .await;
            let Ok(resp) = resp else {
                return (name, None);
            };
            if !resp.status().is_success() {
                return (name, None);
            }
            let Ok(parsed) = resp.json::<PersonSearchResp>().await else {
                return (name, None);
            };
            let profile_path = parsed
                .results
                .iter()
                .find(|p| p.name.eq_ignore_ascii_case(&name) && p.profile_path.is_some())
                .or_else(|| parsed.results.iter().find(|p| p.profile_path.is_some()))
                .and_then(|p| p.profile_path.as_ref());

            if let Some(pp) = profile_path {
                let url = format!("https://image.tmdb.org/t/p/w342{}", pp);
                if let Ok(img_resp) = c.get(&url).send().await {
                    if img_resp.status().is_success() {
                        if let Ok(bytes) = img_resp.bytes().await {
                            if std::fs::write(&jpg_path, &bytes).is_ok() {
                                return (name, Some(jpg_path.to_string_lossy().to_string()));
                            }
                        }
                    }
                }
            }
            let _ = std::fs::write(&none_path, b"");
            (name, None)
        });
    }

    while let Some(res) = join_set.join_next().await {
        if let Ok((name, path_opt)) = res {
            result.insert(name, path_opt);
        }
    }

    result
}

pub async fn fetch_person_filmography(
    db: &Database,
    api_key: &str,
    person_name: &str,
) -> Result<crate::models::TmdbPersonProfile, String> {
    let client = http_client()?;
    let search_resp = tmdb_get(&client, api_key, "search/person")
        .query(&[("query", person_name.trim())])
        .send()
        .await
        .map_err(|e| format!("TMDB person search failed: {}", e))?;

    if !search_resp.status().is_success() {
        return Err(format!("TMDB returned status {}", search_resp.status()));
    }
    let search_parsed: PersonSearchResp = search_resp.json().await.map_err(|e| e.to_string())?;
    let trimmed_name = person_name.trim();
    let person_id = search_parsed
        .results
        .iter()
        .filter(|p| p.name.eq_ignore_ascii_case(trimmed_name))
        .max_by_key(|p| {
            let is_directing = p
                .known_for_department
                .as_deref()
                .map(|d| d.eq_ignore_ascii_case("Directing"))
                .unwrap_or(false);
            let has_known_for = !p.known_for.is_empty();
            let has_avatar = p.profile_path.is_some();
            (is_directing, has_known_for, has_avatar)
        })
        .or_else(|| search_parsed.results.first())
        .map(|p| p.id)
        .ok_or_else(|| format!("Director \"{}\" not found on TMDB", person_name))?;

    let detail_resp = tmdb_get(&client, api_key, &format!("person/{}", person_id))
        .query(&[("append_to_response", "combined_credits")])
        .send()
        .await
        .map_err(|e| format!("TMDB person detail failed: {}", e))?;

    if !detail_resp.status().is_success() {
        return Err(format!("TMDB returned status {}", detail_resp.status()));
    }

    let detail: PersonDetailResp = detail_resp.json().await.map_err(|e| e.to_string())?;
    let credits = detail.combined_credits.unwrap_or(PersonCombinedCredits {
        crew: vec![],
        cast: vec![],
    });

    let mut directed: Vec<PersonCrewCredit> = credits
        .crew
        .iter()
        .filter(|c| {
            matches!(
                c.job.as_deref(),
                Some("Director" | "Creator" | "Series Director")
            )
        })
        .map(|c| PersonCrewCredit {
            id: c.id,
            media_type: c.media_type.clone(),
            title: c.title.clone(),
            name: c.name.clone(),
            release_date: c.release_date.clone(),
            first_air_date: c.first_air_date.clone(),
            overview: c.overview.clone(),
            poster_path: c.poster_path.clone(),
            genre_ids: c.genre_ids.clone(),
            job: c.job.clone(),
            popularity: c.popularity,
            video: c.video,
        })
        .collect();

    directed.sort_by(|a, b| {
        let ya = parse_year(a.release_date.as_deref().or(a.first_air_date.as_deref())).unwrap_or(0);
        let yb = parse_year(b.release_date.as_deref().or(b.first_air_date.as_deref())).unwrap_or(0);
        yb.cmp(&ya).then_with(|| {
            b.popularity
                .unwrap_or(0.0)
                .partial_cmp(&a.popularity.unwrap_or(0.0))
                .unwrap_or(std::cmp::Ordering::Equal)
        })
    });

    let mut cast_sorted = credits.cast;
    cast_sorted.sort_by(|a, b| {
        b.popularity
            .unwrap_or(0.0)
            .partial_cmp(&a.popularity.unwrap_or(0.0))
            .unwrap_or(std::cmp::Ordering::Equal)
            .then_with(|| {
                let ya = parse_year(a.release_date.as_deref().or(a.first_air_date.as_deref())).unwrap_or(0);
                let yb = parse_year(b.release_date.as_deref().or(b.first_air_date.as_deref())).unwrap_or(0);
                yb.cmp(&ya)
            })
    });

    let mut seen = std::collections::HashSet::new();
    let mut filmography = Vec::new();
    let mut directed_keys: Vec<String> = Vec::new();
    let mut acted_keys: Vec<String> = Vec::new();
    let mut movie_meta: Vec<(usize, i64, bool, bool)> = Vec::new();

    for c in directed {
        let mt = match c.media_type.as_deref() {
            Some("movie") => "movie",
            Some("tv") => "tv",
            _ => continue,
        };
        if mt == "movie" && c.video == Some(true) {
            continue;
        }
        let key = format!("{}-{}", mt, c.id);
        directed_keys.push(key);
        if !seen.insert((mt.to_string(), c.id)) {
            continue;
        }
        let title = match c.title.or(c.name) {
            Some(t) if !t.trim().is_empty() => t,
            _ => continue,
        };
        let is_music_genre = mt == "movie" && c.genre_ids.contains(&10402);
        let is_upcoming = mt == "movie" && is_upcoming_release(c.release_date.as_deref());
        let year = parse_year(c.release_date.as_deref().or(c.first_air_date.as_deref()));
        let genres = crate::db::normalize_genres(
            c.genre_ids
                .into_iter()
                .filter_map(|id| tmdb_genre_name(id).map(|s| s.to_string()))
                .collect(),
        );
        let poster_url = c
            .poster_path
            .map(|p| format!("https://image.tmdb.org/t/p/w342{}", p));
        let (in_library_id, on_disk, track_status, want_to_watch, planned_priority, tier) =
            db.find_discover_library_state(c.id, mt);
        let in_wishlist = db.is_in_want_to_download(c.id, mt);

        let idx = filmography.len();
        if mt == "movie" {
            movie_meta.push((idx, c.id, is_music_genre, is_upcoming));
        }

        filmography.push(crate::models::DiscoverItem {
            tmdb_id: c.id,
            media_type: mt.to_string(),
            title,
            year,
            director: Some(detail.name.clone()),
            genres,
            runtime: None,
            overview: c.overview,
            poster_url,
            imdb_id: None,
            in_library_id,
            on_disk,
            track_status,
            want_to_watch,
            planned_priority,
            tier,
            in_wishlist,
        });
    }

    for c in cast_sorted.into_iter().take(120) {
        let mt = match c.media_type.as_deref() {
            Some("movie") => "movie",
            Some("tv") => "tv",
            _ => continue,
        };
        if mt == "movie" && c.video == Some(true) {
            continue;
        }
        let key = format!("{}-{}", mt, c.id);
        acted_keys.push(key);
        if !seen.insert((mt.to_string(), c.id)) {
            continue;
        }
        let title = match c.title.or(c.name) {
            Some(t) if !t.trim().is_empty() => t,
            _ => continue,
        };
        let is_music_genre = mt == "movie" && c.genre_ids.contains(&10402);
        let is_upcoming = mt == "movie" && is_upcoming_release(c.release_date.as_deref());
        let year = parse_year(c.release_date.as_deref().or(c.first_air_date.as_deref()));
        let genres = crate::db::normalize_genres(
            c.genre_ids
                .into_iter()
                .filter_map(|id| tmdb_genre_name(id).map(|s| s.to_string()))
                .collect(),
        );
        let poster_url = c
            .poster_path
            .map(|p| format!("https://image.tmdb.org/t/p/w342{}", p));
        let (in_library_id, on_disk, track_status, want_to_watch, planned_priority, tier) =
            db.find_discover_library_state(c.id, mt);
        let in_wishlist = db.is_in_want_to_download(c.id, mt);

        let idx = filmography.len();
        if mt == "movie" && movie_meta.len() < 24 {
            movie_meta.push((idx, c.id, is_music_genre, is_upcoming));
        }

        filmography.push(crate::models::DiscoverItem {
            tmdb_id: c.id,
            media_type: mt.to_string(),
            title,
            year,
            director: None,
            genres,
            runtime: None,
            overview: c.overview,
            poster_url,
            imdb_id: None,
            in_library_id,
            on_disk,
            track_status,
            want_to_watch,
            planned_priority,
            tier,
            in_wishlist,
        });
    }

    // Filter out short films (< 40 min) and music videos, and populate movie runtimes.
    if !movie_meta.is_empty() {
        let sem = std::sync::Arc::new(tokio::sync::Semaphore::new(8));
        let mut join_set: tokio::task::JoinSet<(usize, bool, Option<i32>)> =
            tokio::task::JoinSet::new();

        for (idx, tmdb_id, is_music_genre, is_upcoming) in movie_meta {
            let client = client.clone();
            let key = api_key.to_string();
            let sem = sem.clone();
            join_set.spawn(async move {
                let _permit = sem.acquire_owned().await.ok();
                let resp = tmdb_get(&client, &key, &format!("movie/{}", tmdb_id))
                    .query(&[("append_to_response", "keywords")])
                    .send()
                    .await;

                let Ok(resp) = resp else {
                    return (idx, true, None);
                };
                if !resp.status().is_success() {
                    return (idx, true, None);
                }
                let Ok(md) = resp.json::<FilmographyMovieDetail>().await else {
                    return (idx, true, None);
                };

                let runtime = md.runtime.filter(|&r| r > 0);
                let is_video = md.video == Some(true);
                let has_non_feature_keyword = md
                    .keywords
                    .map(|kw| kw.keywords.iter().any(|k| is_non_feature_keyword(&k.name)))
                    .unwrap_or(false);
                let is_short = runtime.is_some_and(|r| r < 40);
                let is_unverified_music_video = is_music_genre && !is_upcoming && runtime.is_none();

                let keep = !is_video
                    && !has_non_feature_keyword
                    && !is_short
                    && !is_unverified_music_video;
                (idx, keep, runtime)
            });
        }

        let mut keep_flags = vec![true; filmography.len()];
        while let Some(res) = join_set.join_next().await {
            if let Ok((idx, keep, runtime)) = res {
                keep_flags[idx] = keep;
                if let Some(r) = runtime {
                    filmography[idx].runtime = Some(r);
                }
            }
        }

        let mut i = 0;
        filmography.retain(|_| {
            let keep = keep_flags[i];
            i += 1;
            keep
        });
    }

    let surviving: std::collections::HashSet<String> = filmography
        .iter()
        .map(|item| format!("{}-{}", item.media_type, item.tmdb_id))
        .collect();
    directed_keys.retain(|k| surviving.contains(k));
    acted_keys.retain(|k| surviving.contains(k));

    Ok(crate::models::TmdbPersonProfile {
        id: detail.id,
        name: detail.name,
        department: format_department_noun(detail.known_for_department.as_deref()),
        biography: detail.biography.filter(|b| !b.trim().is_empty()),
        birthday: detail.birthday.filter(|b| !b.trim().is_empty()),
        place_of_birth: detail.place_of_birth.filter(|p| !p.trim().is_empty()),
        profile_url: detail
            .profile_path
            .map(|p| format!("https://image.tmdb.org/t/p/w342{}", p)),
        filmography,
        directed_keys,
        acted_keys,
    })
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
