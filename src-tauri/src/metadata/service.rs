use crate::db::Database;
use crate::metadata::cinemeta::{self, CINEMETA_BASE};
use crate::metadata::imdb;
use crate::metadata::provider::{
    download_and_cache_image, MetaCandidate, MetaCatalogPage, MetaTitleDetail,
};
use crate::models::{
    AppSettings, DiscoverItem, DiscoverResponse, MediaIdentity, TmdbPersonProfile, TorrentMatch,
};
use crate::tmdb;
use std::path::Path;

/// Returns true when either a custom TMDB key or the built-in TMDB proxy is available.
pub fn is_tmdb_byok_active(settings: &AppSettings) -> bool {
    tmdb::has_tmdb_key_or_proxy(settings.effective_tmdb_api_key())
}

pub async fn search_candidates(
    settings: &AppSettings,
    query: &str,
    media_type: &str,
    year: Option<i32>,
) -> Result<Vec<MetaCandidate>, String> {
    let mut results = cinemeta::search(CINEMETA_BASE, media_type, query, year)
        .await
        .unwrap_or_default();

    if results.is_empty() && is_tmdb_byok_active(settings) {
        if let Ok(tmdb_cands) =
            tmdb::search_candidates(settings.effective_tmdb_api_key(), query, media_type, year)
                .await
        {
            results = tmdb_cands
                .into_iter()
                .map(|c| MetaCandidate {
                    imdb_id: None,
                    tmdb_id: Some(c.tmdb_id),
                    media_type: c.media_type,
                    title: c.title,
                    year: c.year,
                    director: None,
                    runtime: None,
                    overview: c.overview,
                    poster_url: c.poster_url,
                    genres: vec![],
                    rating: None,
                    source: "tmdb".to_string(),
                })
                .collect();
        }
    }

    Ok(results)
}

pub async fn fetch_detail(
    settings: &AppSettings,
    identity: &MediaIdentity,
    media_type: &str,
) -> Result<MetaTitleDetail, String> {
    let mut imdb_id = identity
        .imdb_id
        .as_deref()
        .map(str::trim)
        .filter(|s| s.starts_with("tt"))
        .map(str::to_string);

    // If we only have tmdb_id and user has TMDB BYOK active, bridge to imdb_id first
    if imdb_id.is_none() {
        if let (Some(tid), true) = (identity.tmdb_id, is_tmdb_byok_active(settings)) {
            if let Some(found_imdb) =
                tmdb::get_imdb_id(settings.effective_tmdb_api_key(), tid, media_type).await
            {
                imdb_id = Some(found_imdb);
            }
        }
    }

    if let Some(ref iid) = imdb_id {
        if let Ok(mut detail) = cinemeta::fetch_meta(CINEMETA_BASE, media_type, iid).await {
            detail.tmdb_id = identity.tmdb_id;
            return Ok(detail);
        }
    }

    if let (Some(tid), true) = (identity.tmdb_id, is_tmdb_byok_active(settings)) {
        let td = tmdb::fetch_title_detail(settings.effective_tmdb_api_key(), tid, media_type).await?;
        return Ok(MetaTitleDetail {
            imdb_id,
            tmdb_id: Some(tid),
            media_type: media_type.to_string(),
            title: td.title,
            original_title: None,
            year: td.year,
            overview: td.overview,
            director: td.director,
            genres: td.genres,
            cast_members: td.cast_members,
            rating: td.rating,
            runtime: td.runtime,
            poster_url: td.poster_url,
            backdrop_url: td.backdrop_url,
            total_seasons: None,
            total_episodes: None,
            seasons: vec![],
            source: "tmdb".to_string(),
        });
    }

    Err("No metadata found for this title (Cinemeta unavailable and no TMDB BYOK key configured)".to_string())
}

/// Apply a provider-agnostic `MetaTitleDetail` to an existing `media_items` row,
/// caching poster/backdrop locally and attaching `imdb_id` / `tmdb_id`.
pub async fn apply_detail_to_media_item(
    db: &Database,
    cache_dir: &Path,
    media_id: i64,
    detail: &MetaTitleDetail,
) -> Result<(), String> {
    let client = crate::shared_http_client();
    let posters_dir = cache_dir.join("posters");
    let backdrops_dir = cache_dir.join("backdrops");

    let key_tag = detail
        .imdb_id
        .as_deref()
        .map(|s| s.to_string())
        .or_else(|| detail.tmdb_id.map(|id| format!("tmdb_{}", id)))
        .unwrap_or_else(|| format!("media_{}", media_id));

    let poster_local_path = if let Some(ref url) = detail.poster_url {
        let dest = posters_dir.join(format!("{}_{}.jpg", detail.media_type, key_tag));
        download_and_cache_image(client, url, &dest).await
    } else {
        None
    };

    let backdrop_local_path = if let Some(ref url) = detail.backdrop_url {
        let dest = backdrops_dir.join(format!("{}_{}_bg.jpg", detail.media_type, key_tag));
        download_and_cache_image(client, url, &dest).await
    } else {
        None
    };

    let ext_id = detail
        .imdb_id
        .as_deref()
        .or_else(|| None);
    let _ = db.attach_external_ids(
        media_id,
        detail.imdb_id.as_deref(),
        detail.tmdb_id,
        ext_id,
    );

    let mood = crate::db::classify_mood(&detail.genres, &[]);
    let genres_json = serde_json::to_string(&detail.genres).unwrap_or_else(|_| "[]".to_string());
    let cast_json = serde_json::to_string(&detail.cast_members).unwrap_or_else(|_| "[]".to_string());

    let conn = db.conn_lock()?;
    conn.execute(
        "UPDATE media_items
         SET title = COALESCE(NULLIF(?1, ''), title),
             original_title = COALESCE(?2, original_title),
             year = COALESCE(?3, year),
             overview = COALESCE(?4, overview),
             director = COALESCE(?5, director),
             genres_json = CASE WHEN ?6 != '[]' THEN ?6 ELSE genres_json END,
             cast_json = CASE WHEN ?7 != '[]' THEN ?7 ELSE cast_json END,
             rating = COALESCE(?8, rating),
             runtime = COALESCE(?9, runtime),
             poster_local_path = COALESCE(?10, poster_local_path),
             backdrop_local_path = COALESCE(?11, backdrop_local_path),
             total_seasons = COALESCE(?12, total_seasons),
             total_episodes = COALESCE(?13, total_episodes),
             mood = CASE WHEN mood_locked = 0 AND mood = 'uncategorized' THEN ?14 ELSE mood END
         WHERE id = ?15",
        rusqlite::params![
            detail.title,
            detail.original_title,
            detail.year,
            detail.overview,
            detail.director,
            genres_json,
            cast_json,
            detail.rating,
            detail.runtime,
            poster_local_path,
            backdrop_local_path,
            detail.total_seasons,
            detail.total_episodes,
            mood,
            media_id
        ],
    )
    .map_err(|e| e.to_string())?;
    Ok(())
}

/// Match a torrent or local title using Cinemeta first (zero-key), with optional TMDB BYOK fallback.
pub async fn match_torrent_via_cinemeta(
    cache_dir: &Path,
    hash: &str,
    title: &str,
    media_type: &str,
    year: Option<i32>,
    resolution: Option<String>,
) -> Result<TorrentMatch, String> {
    let endpoint = if media_type == "tv" { "tv" } else { "movie" };
    let candidates = cinemeta::search(CINEMETA_BASE, endpoint, title, year).await?;
    let best = candidates
        .into_iter()
        .next()
        .ok_or_else(|| format!("No Cinemeta match for '{}'", title))?;

    let imdb_id = best.imdb_id.clone();
    let detail = if let Some(ref iid) = imdb_id {
        cinemeta::fetch_meta(CINEMETA_BASE, endpoint, iid).await.ok()
    } else {
        None
    };

    let poster_url = detail
        .as_ref()
        .and_then(|d| d.poster_url.as_deref())
        .or(best.poster_url.as_deref());

    let poster_local_path = if let Some(url) = poster_url {
        let tag = imdb_id.as_deref().unwrap_or(hash);
        let dest = cache_dir
            .join("posters")
            .join(format!("torrent_{}_{}.jpg", endpoint, tag));
        download_and_cache_image(crate::shared_http_client(), url, &dest).await
    } else {
        None
    };

    Ok(TorrentMatch {
        hash: hash.to_string(),
        tmdb_id: None,
        imdb_id,
        media_type: endpoint.to_string(),
        title: detail.as_ref().map(|d| d.title.clone()).unwrap_or(best.title),
        year: detail.as_ref().and_then(|d| d.year).or(best.year),
        director: detail.as_ref().and_then(|d| d.director.clone()),
        genres: detail
            .as_ref()
            .map(|d| d.genres.clone())
            .unwrap_or(best.genres),
        poster_local_path,
        rating: detail.as_ref().and_then(|d| d.rating).or(best.rating),
        runtime: detail.as_ref().and_then(|d| d.runtime),
        resolution,
        is_media: true,
        media_item_id: None,
        files_checked: true,
    })
}

fn merge_candidate_with_detail(mut cand: MetaCandidate, detail: MetaTitleDetail) -> MetaCandidate {
    if !detail.title.trim().is_empty() {
        cand.title = detail.title;
    }
    cand.tmdb_id = detail.tmdb_id.or(cand.tmdb_id);
    cand.year = detail.year.or(cand.year);
    cand.director = detail.director.or(cand.director);
    cand.runtime = detail.runtime.or(cand.runtime);
    cand.overview = detail.overview.or(cand.overview);
    // Keep IMDb's reliable Amazon poster when already present; otherwise use detail poster
    if cand.source == "imdb" && cand.poster_url.is_some() {
        // preserve m.media-amazon.com URL
    } else {
        cand.poster_url = detail.poster_url.or(cand.poster_url);
    }
    if !detail.genres.is_empty() {
        cand.genres = detail.genres;
    }
    cand.rating = detail.rating.or(cand.rating);
    cand
}

/// Zero-key catalog browser & search (IMDb suggestion + Cinemeta).
pub async fn discover_via_cinemeta(
    db: &Database,
    media_type: &str,
    catalog_id: &str,
    page: u32,
    genre: Option<&str>,
    query: Option<&str>,
) -> Result<DiscoverResponse, String> {
    let q_opt = query.map(str::trim).filter(|s| !s.is_empty());
    let skip = page.saturating_sub(1).saturating_mul(20);

    let (raw_items, has_more) = if let Some(q) = q_opt {
        let imdb_items = imdb::search(q, media_type).await.unwrap_or_default();
        if !imdb_items.is_empty() {
            (imdb_items, false)
        } else if media_type == "all" {
            let (m_res, tv_res) = tokio::join!(
                cinemeta::search(CINEMETA_BASE, "movie", q, None),
                cinemeta::search(CINEMETA_BASE, "tv", q, None),
            );
            let mut combined = m_res.unwrap_or_default();
            combined.extend(tv_res.unwrap_or_default());
            (combined, false)
        } else {
            let endpoint = if media_type == "tv" { "tv" } else { "movie" };
            (cinemeta::search(CINEMETA_BASE, endpoint, q, None).await?, false)
        }
    } else if media_type == "all" {
        let (m_res, tv_res) = tokio::join!(
            cinemeta::fetch_catalog(CINEMETA_BASE, "movie", catalog_id, Some(skip), genre),
            cinemeta::fetch_catalog(CINEMETA_BASE, "tv", catalog_id, Some(skip), genre),
        );
        let m_page = m_res.unwrap_or(MetaCatalogPage {
            items: vec![],
            has_more: false,
        });
        let tv_page = tv_res.unwrap_or(MetaCatalogPage {
            items: vec![],
            has_more: false,
        });
        let more = m_page.has_more || tv_page.has_more;
        let mut combined = Vec::with_capacity(m_page.items.len() + tv_page.items.len());
        let mut m_iter = m_page.items.into_iter();
        let mut tv_iter = tv_page.items.into_iter();
        loop {
            match (m_iter.next(), tv_iter.next()) {
                (Some(m), Some(t)) => {
                    combined.push(m);
                    combined.push(t);
                }
                (Some(m), None) => combined.push(m),
                (None, Some(t)) => combined.push(t),
                (None, None) => break,
            }
        }
        (combined, more)
    } else {
        let endpoint = if media_type == "tv" { "tv" } else { "movie" };
        let p = cinemeta::fetch_catalog(CINEMETA_BASE, endpoint, catalog_id, Some(skip), genre).await?;
        (p.items, p.has_more)
    };

    let raw_items: Vec<MetaCandidate> = raw_items
        .into_iter()
        .filter(|c| !c.title.trim().is_empty())
        .take(20)
        .collect();

    // Enrich search results in parallel via cached Cinemeta /meta for director/genres/runtime
    let raw_items = if q_opt.is_some() {
        let mut join_set = tokio::task::JoinSet::new();
        for (idx, cand) in raw_items.into_iter().enumerate() {
            let cached = cand.imdb_id.as_deref().and_then(|iid| {
                let key = format!("cinemeta:meta:{}:{}", cand.media_type, iid);
                db.get_cached_response(&key)
                    .and_then(|raw| serde_json::from_str::<MetaTitleDetail>(&raw).ok())
            });
            join_set.spawn(async move {
                if let Some(detail) = cached {
                    return (idx, merge_candidate_with_detail(cand, detail));
                }
                if let Some(ref iid) = cand.imdb_id {
                    if let Ok(detail) = cinemeta::fetch_meta(CINEMETA_BASE, &cand.media_type, iid).await {
                        return (idx, merge_candidate_with_detail(cand, detail));
                    }
                }
                (idx, cand)
            });
        }
        let mut enriched: Vec<(usize, MetaCandidate)> = Vec::new();
        while let Some(res) = join_set.join_next().await {
            if let Ok(pair) = res {
                enriched.push(pair);
            }
        }
        enriched.sort_by_key(|(idx, _)| *idx);
        let list: Vec<MetaCandidate> = enriched.into_iter().map(|(_, c)| c).collect();
        for c in &list {
            if let Some(ref iid) = c.imdb_id {
                let key = format!("cinemeta:meta:{}:{}", c.media_type, iid);
                if db.get_cached_response(&key).is_none() {
                    let stub_detail = MetaTitleDetail {
                        imdb_id: c.imdb_id.clone(),
                        tmdb_id: c.tmdb_id,
                        media_type: c.media_type.clone(),
                        title: c.title.clone(),
                        original_title: None,
                        year: c.year,
                        overview: c.overview.clone(),
                        director: c.director.clone(),
                        genres: c.genres.clone(),
                        cast_members: vec![],
                        rating: c.rating,
                        runtime: c.runtime,
                        poster_url: c.poster_url.clone(),
                        backdrop_url: None,
                        total_seasons: None,
                        total_episodes: None,
                        seasons: vec![],
                        source: c.source.clone(),
                    };
                    if let Ok(raw) = serde_json::to_string(&stub_detail) {
                        db.set_cached_response(&key, &raw, 86_400);
                    }
                }
            }
        }
        list
    } else {
        raw_items
    };

    let items: Vec<DiscoverItem> = raw_items
        .into_iter()
        .map(|c| {
            let item_type = if c.media_type == "tv" { "tv" } else { "movie" };
            let lib_id = db.find_media_item_by_external_ids(
                c.imdb_id.as_deref(),
                c.tmdb_id,
                c.imdb_id.as_deref(),
                Some(&c.title),
                c.year,
                item_type,
            );
            let in_wishlist = c
                .imdb_id
                .as_deref()
                .map(|iid| db.is_in_want_to_download_by_key(&format!("imdb:{}", iid), item_type))
                .unwrap_or(false);
            DiscoverItem {
                tmdb_id: c.tmdb_id.unwrap_or(0),
                media_type: item_type.to_string(),
                title: c.title,
                year: c.year,
                director: c.director,
                genres: c.genres,
                runtime: c.runtime,
                overview: c.overview,
                poster_url: c.poster_url,
                imdb_id: c.imdb_id,
                in_library_id: lib_id,
                on_disk: false,
                track_status: None,
                want_to_watch: false,
                planned_priority: None,
                tier: None,
                in_wishlist,
            }
        })
        .collect();

    let count = items.len() as u32;
    Ok(DiscoverResponse {
        items,
        page,
        total_pages: if has_more { page + 1 } else { page },
        total_results: count,
    })
}

/// Zero-key person filmography fallback: returns only accurate matches from the user's local library.
pub async fn fetch_person_filmography_fallback(
    db: &Database,
    person_name: &str,
) -> Result<TmdbPersonProfile, String> {
    let trimmed = person_name.trim();
    if trimmed.is_empty() {
        return Err("Person name is empty".to_string());
    }
    let needle = trimmed.to_lowercase();
    let mut filmography: Vec<DiscoverItem> = Vec::new();
    let mut directed_keys: Vec<String> = Vec::new();
    let mut acted_keys: Vec<String> = Vec::new();

    if let Ok(conn) = db.conn_lock() {
        if let Ok(mut stmt) = conn.prepare(
            "SELECT id, tmdb_id, imdb_id, media_type, title, year, director, genres_json,
                    runtime, overview, track_status, want_to_watch, planned_priority, tier,
                    cast_json,
                    (SELECT COUNT(*) FROM media_files mf WHERE mf.media_item_id = media_items.id) > 0
             FROM media_items
             WHERE LOWER(COALESCE(director, '')) LIKE '%' || LOWER(?1) || '%'
                OR LOWER(COALESCE(cast_json, '')) LIKE '%' || LOWER(?1) || '%'
             ORDER BY year DESC, title ASC",
        ) {
            if let Ok(rows) = stmt.query_map(rusqlite::params![trimmed], |row| {
                let genres_str: String = row.get(7)?;
                let cast_str: String = row.get(14)?;
                let genres: Vec<String> = serde_json::from_str(&genres_str).unwrap_or_default();
                let cast: Vec<String> = serde_json::from_str(&cast_str).unwrap_or_default();
                let id: i64 = row.get(0)?;
                let tmdb_id: Option<i64> = row.get(1)?;
                let imdb_id: Option<String> = row.get(2)?;
                let media_type: String = row.get(3)?;
                let title: String = row.get(4)?;
                let year: Option<i32> = row.get(5)?;
                let director: Option<String> = row.get(6)?;
                let runtime: Option<i32> = row.get(8)?;
                let overview: Option<String> = row.get(9)?;
                let track_status: Option<String> = row.get(10)?;
                let wtw: i64 = row.get(11)?;
                let planned_priority: Option<String> = row.get(12)?;
                let tier: Option<String> = row.get(13)?;
                let on_disk: bool = row.get::<_, i64>(15)? > 0;
                Ok((
                    id,
                    tmdb_id,
                    imdb_id,
                    media_type,
                    title,
                    year,
                    director,
                    genres,
                    runtime,
                    overview,
                    track_status,
                    wtw != 0,
                    planned_priority,
                    tier,
                    cast,
                    on_disk,
                ))
            }) {
                for r in rows.flatten() {
                    let (
                        id,
                        tmdb_id,
                        imdb_id,
                        media_type,
                        title,
                        year,
                        director,
                        genres,
                        runtime,
                        overview,
                        track_status,
                        want_to_watch,
                        planned_priority,
                        tier,
                        cast,
                        on_disk,
                    ) = r;
                    let key_id = tmdb_id
                        .filter(|&tid| tid > 0)
                        .map(|tid| tid.to_string())
                        .or_else(|| imdb_id.clone())
                        .unwrap_or_else(|| id.to_string());
                    let role_key = format!("{}-{}", media_type, key_id);
                    let is_dir = director
                        .as_deref()
                        .map(|d| d.to_lowercase().contains(&needle))
                        .unwrap_or(false);
                    let is_act = cast.iter().any(|c| c.to_lowercase().contains(&needle));
                    if is_dir {
                        directed_keys.push(role_key.clone());
                    }
                    if is_act {
                        acted_keys.push(role_key);
                    }
                    filmography.push(DiscoverItem {
                        tmdb_id: tmdb_id.unwrap_or(0),
                        media_type,
                        title,
                        year,
                        director,
                        genres,
                        runtime,
                        overview,
                        poster_url: None,
                        imdb_id,
                        in_library_id: Some(id),
                        on_disk,
                        track_status,
                        want_to_watch,
                        planned_priority,
                        tier,
                        in_wishlist: false,
                    });
                }
            }
        }
    }

    let department = if !directed_keys.is_empty() {
        Some("Director".to_string())
    } else if !acted_keys.is_empty() {
        Some("Actor".to_string())
    } else {
        None
    };

    Ok(TmdbPersonProfile {
        id: 0,
        name: trimmed.to_string(),
        department,
        biography: Some(
            "Showing matching titles from your local library. Add your own free TMDB API key in Settings to view full filmographies, biographies, and portraits.".to_string(),
        ),
        birthday: None,
        place_of_birth: None,
        profile_url: None,
        filmography,
        directed_keys,
        acted_keys,
    })
}
