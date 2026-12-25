use super::posters::download_image;
use super::shared::{
    cached_tmdb_json, detail_origin_countries, http_client, parse_year, tmdb_get,
    tmdb_status_error, DetailResponse, TMDB_IMG_BACKDROP, TMDB_IMG_POSTER,
};
use crate::db::Database;
use crate::folder_icon;
use crate::models::TmdbSearchCandidate;
use rusqlite::{params, OptionalExtension};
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
            // Diary entries, torrent links, resume points and screenshots are
            // keyed by the item id directly (no cascade), so they must follow
            // the merge too or deleting the source row would drop them.
            conn.execute(
                "UPDATE entries SET media_item_id = ?1 WHERE media_item_id = ?2",
                params![target_id, item_id],
            )
            .map_err(|e| e.to_string())?;
            conn.execute(
                "UPDATE torrent_matches SET media_item_id = ?1 WHERE media_item_id = ?2",
                params![target_id, item_id],
            )
            .map_err(|e| e.to_string())?;
            conn.execute(
                "INSERT OR IGNORE INTO playback_progress
                    (media_item_id, season_number, episode_number, position_ms, duration_ms, watch_seconds, finished_at, updated_at)
                 SELECT ?1, season_number, episode_number, position_ms, duration_ms, watch_seconds, finished_at, updated_at
                 FROM playback_progress WHERE media_item_id = ?2",
                params![target_id, item_id],
            )
            .map_err(|e| e.to_string())?;
            conn.execute(
                "UPDATE screenshots SET media_item_id = ?1 WHERE media_item_id = ?2",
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
            crate::db::people::delete_media_credits_conn(&conn, item_id)?;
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
                    metadata_source = 'auto',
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

    if final_item_id == item_id {
        db.replace_media_credits(final_item_id, &credit_inputs)?;
    }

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
