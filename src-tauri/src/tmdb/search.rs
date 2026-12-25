use super::posters::download_image;
use super::shared::{
    cached_tmdb_json, detail_origin_countries, http_client, parse_year, tmdb_get,
    tmdb_status_error, DetailResponse, TMDB_IMG_BACKDROP, TMDB_IMG_POSTER,
};
use crate::db::Database;
use crate::folder_icon;
use crate::models::TmdbSearchCandidate;
use rusqlite::params;
use serde::Deserialize;
use std::path::Path;

#[derive(Deserialize)]
struct SearchResponse {
    results: Vec<SearchResultItem>,
}

#[derive(Deserialize)]
struct SearchResultItem {
    id: i64,
    title: Option<String>,
    name: Option<String>,
    original_title: Option<String>,
    original_name: Option<String>,
    release_date: Option<String>,
    first_air_date: Option<String>,
    overview: Option<String>,
    poster_path: Option<String>,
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
                    original_title: d.original_title.or(d.original_name),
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
        return Err(tmdb_status_error(&resp));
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
                original_title: r.original_title.or(r.original_name),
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
                            original_title: d.original_title.or(d.original_name),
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

/// Searches TMDB through the app-level response cache (6 hours, matching the
/// proxy's search cache). Re-running an import or retrying after a partial
/// failure reuses earlier results instead of spending rate-limit quota.
pub async fn search_candidates_cached(
    db: &Database,
    api_key: &str,
    query: &str,
    media_type: &str,
    year: Option<i32>,
) -> Result<Vec<TmdbSearchCandidate>, String> {
    let endpoint = if media_type == "tv" { "tv" } else { "movie" };
    let normalized = query.trim().to_lowercase();
    let year_key = year
        .map(|y| y.to_string())
        .unwrap_or_else(|| "any".to_string());
    let cache_key = format!("tmdb:search:{}:{}:{}", endpoint, year_key, normalized);
    cached_tmdb_json(db, &cache_key, 6 * 60 * 60, || {
        search_candidates(api_key, query, media_type, year)
    })
    .await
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
    if db.is_manual_metadata(item_id) {
        return Ok(());
    }
    let mut candidates = search_candidates_cached(db, api_key, title, media_type, year).await?;
    // Fallback without year if year-constrained search returned empty
    if candidates.is_empty() && year.is_some() {
        candidates = search_candidates_cached(db, api_key, title, media_type, None).await?;
    }
    let Some(best) = candidates.into_iter().next() else {
        return Err("No TMDB match found".to_string());
    };

    apply_tmdb_match(db, cache_dir, api_key, item_id, best.tmdb_id, &best.media_type)
        .await
        .map(|_| ())
}

/// Apply a TMDB match to `item_id` and return the id of the row that ends up
/// owning the title (the match is folded into an existing owner row when the
/// library already has it).
pub async fn apply_tmdb_match(
    db: &Database,
    cache_dir: &Path,
    api_key: &str,
    item_id: i64,
    tmdb_id: i64,
    media_type: &str,
) -> Result<i64, String> {
    let endpoint = if media_type == "tv" { "tv" } else { "movie" };
    let client = http_client()?;
    let resp = tmdb_get(&client, api_key, &format!("{}/{}", endpoint, tmdb_id))
        .query(&[("append_to_response", "credits,keywords,external_ids")])
        .send()
        .await
        .map_err(|e| format!("TMDB detail failed: {}", e))?;

    if !resp.status().is_success() {
        return Err(tmdb_status_error(&resp));
    }

    let detail: DetailResponse = resp.json().await.map_err(|e| e.to_string())?;
    let credit_inputs = super::shared::detail_credit_inputs(&detail);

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
        conn.execute_batch("SAVEPOINT wf_apply_tmdb_match")
            .map_err(|e| e.to_string())?;

        let applied = (|| -> Result<i64, String> {
            // Fold the title into any row that already owns one of the chosen
            // provider ids (another row with the same TMDB id, or one holding
            // the IMDb/external id we are about to write).
            let final_id = crate::db::media::resolve_match_target_conn(
                &conn,
                item_id,
                endpoint,
                Some(detail.id),
                imdb_id.as_deref(),
                Some(&external_id),
                &now,
            )?;
            conn.execute(
                "UPDATE media_items SET
                    tmdb_id = ?1,
                    imdb_id = ?2,
                    external_id = ?3,
                    media_type = ?4,
                    title = ?5,
                    original_title = ?6,
                    year = ?7,
                    overview = ?8,
                    director = ?9,
                    genres_json = ?10,
                    keywords_json = ?11,
                    cast_json = ?12,
                    rating = ?13,
                    runtime = ?14,
                    total_seasons = COALESCE(?15, total_seasons),
                    total_episodes = COALESCE(?16, total_episodes),
                    poster_local_path = COALESCE(?17, poster_local_path),
                    backdrop_local_path = COALESCE(?18, backdrop_local_path),
                    mood = CASE WHEN mood_locked = 0 AND mood = 'uncategorized' THEN ?19 ELSE mood END,
                    original_language = COALESCE(?20, original_language),
                    origin_country_json = CASE WHEN ?21 != '[]' THEN ?21 ELSE origin_country_json END,
                    metadata_source = 'auto',
                    updated_at = ?22
                 WHERE id = ?23",
                params![
                    detail.id,
                    imdb_id,
                    external_id,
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
                    total_seasons,
                    total_episodes,
                    poster_local,
                    backdrop_local,
                    auto_mood,
                    original_language,
                    origin_country_json,
                    now,
                    final_id
                ],
            )
            .map_err(|e| e.to_string())?;
            crate::db::people::replace_media_credits_conn(&conn, final_id, &credit_inputs)?;
            crate::db::media::sync_entry_snapshots_conn(&conn, final_id)?;
            Ok(final_id)
        })();

        match applied {
            Ok(final_id) => {
                conn.execute_batch("RELEASE SAVEPOINT wf_apply_tmdb_match")
                    .map_err(|e| e.to_string())?;
                final_id
            }
            Err(err) => {
                let _ = conn.execute_batch(
                    "ROLLBACK TO SAVEPOINT wf_apply_tmdb_match; RELEASE SAVEPOINT wf_apply_tmdb_match",
                );
                return Err(err);
            }
        }
    };

    if let Some(ref p_path) = poster_local {
        if let Ok(settings) = db.get_settings() {
            if settings.auto_apply_folder_posters {
                let _ = folder_icon::apply_item_folder_poster(db, final_item_id, p_path);
            }
        }
    }

    Ok(final_item_id)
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
    // The built-in proxy works without a user-supplied key, matching how
    // search and metadata fetches already resolve TMDB access.
    if !super::has_tmdb_key_or_proxy(api_key) {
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
        return Err(tmdb_status_error(&resp));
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
