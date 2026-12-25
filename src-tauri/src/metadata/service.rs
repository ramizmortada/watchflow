use crate::db::Database;
use crate::metadata::cinemeta::{self, CINEMETA_BASE};
use crate::metadata::imdb;
use crate::metadata::provider::{
    download_and_cache_image, MetaCandidate, MetaCatalogPage, MetaTitleDetail,
};
use crate::models::{
    AppSettings, DiscoverItem, DiscoverResponse, MediaIdentity, PersonLocalTitle,
    TmdbPersonProfile, TorrentMatch,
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
/// Manual (user-edited) titles are skipped.
pub async fn apply_detail_to_media_item(
    db: &Database,
    cache_dir: &Path,
    media_id: i64,
    detail: &MetaTitleDetail,
) -> Result<(), String> {
    apply_detail_to_media_item_inner(db, cache_dir, media_id, detail, false)
        .await
        .map(|_| ())
}

/// Same as `apply_detail_to_media_item` but allowed to overwrite manual metadata
/// and existing provider ids (used by an explicit user-chosen Fix Match).
/// Returns the id of the row that ended up owning the title; the chosen match
/// may already exist in the library, in which case `media_id` is merged into
/// that row and its id is returned.
pub async fn apply_detail_to_media_item_force(
    db: &Database,
    cache_dir: &Path,
    media_id: i64,
    detail: &MetaTitleDetail,
) -> Result<i64, String> {
    apply_detail_to_media_item_inner(db, cache_dir, media_id, detail, true).await
}

async fn apply_detail_to_media_item_inner(
    db: &Database,
    cache_dir: &Path,
    media_id: i64,
    detail: &MetaTitleDetail,
    force: bool,
) -> Result<i64, String> {
    if !force && db.is_manual_metadata(media_id) {
        return Ok(media_id);
    }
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

    let genres = crate::db::normalize_genres(detail.genres.clone());
    let mood = crate::db::classify_mood(&genres, &[]);
    let genres_json = serde_json::to_string(&genres).unwrap_or_else(|_| "[]".to_string());
    let cast_json = serde_json::to_string(&detail.cast_members).unwrap_or_else(|_| "[]".to_string());
    let now = chrono::Utc::now().to_rfc3339();

    if !force {
        let ext_id = detail.imdb_id.as_deref();
        let _ = db.attach_external_ids(
            media_id,
            detail.imdb_id.as_deref(),
            detail.tmdb_id,
            ext_id,
        );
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
                 mood = CASE WHEN mood_locked = 0 AND mood = 'uncategorized' THEN ?14 ELSE mood END,
                 metadata_source = 'auto'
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

        let (stored_director, stored_cast_json): (Option<String>, String) = conn
            .query_row(
                "SELECT director, COALESCE(cast_json, '[]') FROM media_items WHERE id = ?1",
                rusqlite::params![media_id],
                |r| Ok((r.get(0)?, r.get(1)?)),
            )
            .unwrap_or((None, "[]".to_string()));
        let stored_cast: Vec<String> = serde_json::from_str(&stored_cast_json).unwrap_or_default();
        crate::db::people::apply_credits_from_names_conn(
            &conn,
            media_id,
            stored_director.as_deref(),
            &stored_cast,
        )?;
        crate::db::media::sync_entry_snapshots_conn(&conn, media_id)?;
        return Ok(media_id);
    }

    // Explicit Fix Match: the chosen detail replaces the previous match,
    // including stale provider ids (NULL when the new detail lacks them) so
    // Discover, credits and entry views all resolve the title to the new one.
    let endpoint = if detail.media_type == "tv" { "tv" } else { "movie" };
    let trimmed_imdb = detail
        .imdb_id
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty());
    let ext_owned: Option<String> = trimmed_imdb
        .map(str::to_string)
        .or_else(|| detail.tmdb_id.map(|id| id.to_string()));

    let conn = db.conn_lock()?;
    conn.execute_batch("SAVEPOINT wf_force_match")
        .map_err(|e| e.to_string())?;
    let applied = (|| -> Result<i64, String> {
        let final_id = crate::db::media::resolve_match_target_conn(
            &conn,
            media_id,
            endpoint,
            detail.tmdb_id,
            trimmed_imdb,
            ext_owned.as_deref(),
            &now,
        )?;
        conn.execute(
            "UPDATE media_items
             SET tmdb_id = ?1,
                 imdb_id = ?2,
                 external_id = ?3,
                 media_type = ?4,
                 title = COALESCE(NULLIF(?5, ''), title),
                 original_title = ?6,
                 year = ?7,
                 overview = ?8,
                 director = ?9,
                 genres_json = CASE WHEN ?10 != '[]' THEN ?10 ELSE genres_json END,
                 cast_json = CASE WHEN ?11 != '[]' THEN ?11 ELSE cast_json END,
                 rating = ?12,
                 runtime = ?13,
                 poster_local_path = COALESCE(?14, poster_local_path),
                 backdrop_local_path = COALESCE(?15, backdrop_local_path),
                 total_seasons = COALESCE(?16, total_seasons),
                 total_episodes = COALESCE(?17, total_episodes),
                 mood = CASE WHEN mood_locked = 0 AND mood = 'uncategorized' THEN ?18 ELSE mood END,
                 metadata_source = 'auto',
                 updated_at = ?19
             WHERE id = ?20",
            rusqlite::params![
                detail.tmdb_id,
                trimmed_imdb,
                ext_owned,
                endpoint,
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
                now,
                final_id
            ],
        )
        .map_err(|e| e.to_string())?;

        let (stored_director, stored_cast_json): (Option<String>, String) = conn
            .query_row(
                "SELECT director, COALESCE(cast_json, '[]') FROM media_items WHERE id = ?1",
                rusqlite::params![final_id],
                |r| Ok((r.get(0)?, r.get(1)?)),
            )
            .unwrap_or((None, "[]".to_string()));
        let stored_cast: Vec<String> = serde_json::from_str(&stored_cast_json).unwrap_or_default();
        crate::db::people::apply_credits_from_names_conn(
            &conn,
            final_id,
            stored_director.as_deref(),
            &stored_cast,
        )?;
        crate::db::media::sync_entry_snapshots_conn(&conn, final_id)?;
        Ok(final_id)
    })();

    match applied {
        Ok(final_id) => {
            conn.execute_batch("RELEASE SAVEPOINT wf_force_match")
                .map_err(|e| e.to_string())?;
            Ok(final_id)
        }
        Err(err) => {
            let _ = conn.execute_batch(
                "ROLLBACK TO SAVEPOINT wf_force_match; RELEASE SAVEPOINT wf_force_match",
            );
            Err(err)
        }
    }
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
                poster_local_path: None,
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

/// Filmography pieces after merging TMDB credits and local library titles.
#[derive(Debug, Clone, Default)]
pub struct PersonFilmography {
    pub filmography: Vec<DiscoverItem>,
    pub directed_keys: Vec<String>,
    pub acted_keys: Vec<String>,
}

/// Merge TMDB filmography with the person's local library titles.
///
/// TMDB order is kept. A local title that matches a TMDB item by
/// `(media_type, tmdb_id)` fills the item's library state and is not
/// duplicated; the remaining local titles are appended. Directed/acted role
/// keys are unioned in order without duplicates.
pub fn merge_person_filmography(
    tmdb: Option<PersonFilmography>,
    local: &[PersonLocalTitle],
) -> PersonFilmography {
    let mut out = PersonFilmography::default();
    let mut used_local = vec![false; local.len()];
    let mut seen_film: std::collections::HashSet<String> = std::collections::HashSet::new();
    let mut seen_directed: std::collections::HashSet<String> = std::collections::HashSet::new();
    let mut seen_acted: std::collections::HashSet<String> = std::collections::HashSet::new();

    if let Some(tmdb) = tmdb {
        for mut item in tmdb.filmography {
            if item.tmdb_id > 0 {
                if let Some(idx) = local.iter().enumerate().position(|(i, l)| {
                    !used_local[i]
                        && l.item.tmdb_id == item.tmdb_id
                        && l.item.media_type == item.media_type
                }) {
                    used_local[idx] = true;
                    let local_item = &local[idx].item;
                    item.in_library_id = local_item.in_library_id.or(item.in_library_id);
                    item.on_disk = local_item.on_disk || item.on_disk;
                    item.track_status = local_item.track_status.clone().or(item.track_status);
                    item.want_to_watch = local_item.want_to_watch || item.want_to_watch;
                    item.planned_priority =
                        local_item.planned_priority.clone().or(item.planned_priority);
                    item.tier = local_item.tier.clone().or(item.tier);
                    item.in_wishlist = local_item.in_wishlist || item.in_wishlist;
                    item.poster_local_path = local_item
                        .poster_local_path
                        .clone()
                        .or(item.poster_local_path);
                    if item.imdb_id.is_none() {
                        item.imdb_id = local_item.imdb_id.clone();
                    }
                    if item.director.is_none() {
                        item.director = local_item.director.clone();
                    }
                    if item.runtime.is_none() {
                        item.runtime = local_item.runtime;
                    }
                }
            }
            let key = if item.tmdb_id > 0 {
                format!("{}-{}", item.media_type, item.tmdb_id)
            } else {
                fallback_discover_key(&item)
            };
            if !seen_film.insert(key) {
                continue;
            }
            out.filmography.push(item);
        }
        for key in tmdb.directed_keys {
            if seen_directed.insert(key.clone()) {
                out.directed_keys.push(key);
            }
        }
        for key in tmdb.acted_keys {
            if seen_acted.insert(key.clone()) {
                out.acted_keys.push(key);
            }
        }
    }

    for (idx, entry) in local.iter().enumerate() {
        if entry.directed && seen_directed.insert(entry.key.clone()) {
            out.directed_keys.push(entry.key.clone());
        }
        if entry.acted && seen_acted.insert(entry.key.clone()) {
            out.acted_keys.push(entry.key.clone());
        }
        if used_local[idx] {
            continue;
        }
        if seen_film.insert(entry.key.clone()) {
            out.filmography.push(entry.item.clone());
        }
    }

    out
}

fn fallback_discover_key(item: &DiscoverItem) -> String {
    let suffix = if let Some(imdb) = item
        .imdb_id
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
    {
        imdb.to_string()
    } else {
        item.title.trim().to_lowercase()
    };
    format!("{}-{}", item.media_type, suffix)
}

/// Unified person filmography / profile: resolves a local `people` row by id
/// or exact normalised name, fetches TMDB credits when the row is linked (or
/// for a TMDB-only name with no local row), merges local library titles and
/// returns the merged profile. A missing key or TMDB failure never errors;
/// the local part is returned instead.
pub async fn get_person_filmography(
    db: &Database,
    api_key: &str,
    tmdb_active: bool,
    person_id: Option<i64>,
    name: Option<&str>,
) -> Result<TmdbPersonProfile, String> {
    let trimmed_name = name.map(str::trim).filter(|s| !s.is_empty());

    let local_person = if let Some(pid) = person_id {
        Some(db.get_person(pid)?)
    } else if let Some(n) = trimmed_name {
        db.find_person_by_name(n)?
    } else {
        return Err("Person id or name is required".to_string());
    };

    let display_name = match (&local_person, trimmed_name) {
        (Some(p), _) => p.name.clone(),
        (None, Some(n)) => n.to_string(),
        (None, None) => return Err("Person name is empty".to_string()),
    };

    // TMDB part: only linked local rows or TMDB-only names.
    let mut tmdb_profile: Option<TmdbPersonProfile> = None;
    if tmdb_active {
        if let Some(tid) = local_person.as_ref().and_then(|p| p.tmdb_person_id) {
            tmdb_profile = tmdb::fetch_person_profile_by_tmdb_id(db, api_key, tid)
                .await
                .ok();
        } else if local_person.is_none() {
            if let Some(n) = trimmed_name {
                tmdb_profile = tmdb::fetch_person_filmography(db, api_key, n).await.ok();
            }
        }
    }

    let local_items = match local_person.as_ref() {
        Some(p) => db.person_library_items(p.id)?,
        None => Vec::new(),
    };

    let tmdb_part = tmdb_profile.as_ref().map(|p| PersonFilmography {
        filmography: p.filmography.clone(),
        directed_keys: p.directed_keys.clone(),
        acted_keys: p.acted_keys.clone(),
    });
    let merged = merge_person_filmography(tmdb_part, &local_items);

    let local_bio = local_person
        .as_ref()
        .and_then(|p| p.biography.as_deref())
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_string);
    let tmdb_bio = tmdb_profile
        .as_ref()
        .and_then(|p| p.biography.as_deref())
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_string);
    let biography = local_bio.or(tmdb_bio).or_else(|| {
        if !tmdb_active {
            Some(
                "Showing matching titles from your local library. Add your own free TMDB API key in Settings to view full filmographies, biographies, and portraits."
                    .to_string(),
            )
        } else {
            None
        }
    });

    let department = tmdb_profile
        .as_ref()
        .and_then(|p| p.department.clone())
        .or_else(|| {
            if !merged.directed_keys.is_empty() {
                Some("Director".to_string())
            } else if !merged.acted_keys.is_empty() {
                Some("Actor".to_string())
            } else {
                None
            }
        });

    let tmdb_id = tmdb_profile.as_ref().map(|p| p.id).unwrap_or(0);
    let tmdb_person_id = local_person
        .as_ref()
        .and_then(|p| p.tmdb_person_id)
        .or_else(|| tmdb_profile.as_ref().and_then(|p| p.tmdb_person_id))
        .or_else(|| if tmdb_id > 0 { Some(tmdb_id) } else { None });

    Ok(TmdbPersonProfile {
        id: tmdb_id,
        person_id: local_person.as_ref().map(|p| p.id),
        tmdb_person_id,
        photo_local_path: local_person
            .as_ref()
            .and_then(|p| p.photo_local_path.clone()),
        name: local_person
            .as_ref()
            .map(|p| p.name.clone())
            .or_else(|| tmdb_profile.as_ref().map(|p| p.name.clone()))
            .unwrap_or(display_name),
        department,
        biography,
        birthday: tmdb_profile.as_ref().and_then(|p| p.birthday.clone()),
        place_of_birth: tmdb_profile
            .as_ref()
            .and_then(|p| p.place_of_birth.clone()),
        profile_url: tmdb_profile.as_ref().and_then(|p| p.profile_url.clone()),
        filmography: merged.filmography,
        directed_keys: merged.directed_keys,
        acted_keys: merged.acted_keys,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    fn tmdb_item(tmdb_id: i64, media_type: &str, title: &str) -> DiscoverItem {
        DiscoverItem {
            tmdb_id,
            media_type: media_type.to_string(),
            title: title.to_string(),
            year: Some(2020),
            director: None,
            genres: vec![],
            runtime: None,
            overview: None,
            poster_url: Some(format!("https://image.tmdb.org/t/p/w342/{}.jpg", tmdb_id)),
            imdb_id: None,
            in_library_id: None,
            on_disk: false,
            track_status: None,
            want_to_watch: false,
            planned_priority: None,
            tier: None,
            in_wishlist: false,
            poster_local_path: None,
        }
    }

    fn local_entry(
        media_id: i64,
        tmdb_id: i64,
        media_type: &str,
        title: &str,
        runtime: Option<i32>,
        directed: bool,
        acted: bool,
    ) -> PersonLocalTitle {
        let mut item = tmdb_item(tmdb_id, media_type, title);
        item.imdb_id = Some(format!("tt{}", media_id));
        item.runtime = runtime;
        item.overview = None;
        item.poster_url = None;
        item.in_library_id = Some(media_id);
        item.on_disk = true;
        item.poster_local_path = Some(format!("posters/media_{}.jpg", media_id));
        let key = if tmdb_id > 0 {
            format!("{}-{}", media_type, tmdb_id)
        } else {
            format!("{}-{}", media_type, media_id)
        };
        PersonLocalTitle {
            key,
            item,
            directed,
            acted,
        }
    }

    #[test]
    fn merge_fills_local_state_and_keeps_tmdb_order() {
        let tmdb = PersonFilmography {
            filmography: vec![
                tmdb_item(100, "movie", "TMDB A"),
                tmdb_item(200, "movie", "TMDB B"),
            ],
            directed_keys: vec!["movie-100".to_string(), "movie-200".to_string()],
            acted_keys: vec!["movie-100".to_string()],
        };
        let local = vec![
            local_entry(7, 200, "movie", "Local B", Some(95), true, false),
            local_entry(9, 0, "movie", "Custom Short", Some(12), false, true),
        ];

        let merged = merge_person_filmography(Some(tmdb), &local);
        let titles: Vec<&str> = merged
            .filmography
            .iter()
            .map(|i| i.title.as_str())
            .collect();
        assert_eq!(titles, vec!["TMDB A", "TMDB B", "Custom Short"]);
        // Matched TMDB item filled with local library state, not duplicated.
        let b = &merged.filmography[1];
        assert_eq!(b.in_library_id, Some(7));
        assert!(b.on_disk);
        assert_eq!(b.poster_local_path.as_deref(), Some("posters/media_7.jpg"));
        assert_eq!(b.imdb_id.as_deref(), Some("tt7"));
        assert_eq!(b.runtime, Some(95));
        assert_eq!(b.director.as_deref(), None);
        // Local-only title is kept despite short runtime.
        let short = &merged.filmography[2];
        assert_eq!(short.runtime, Some(12));
        assert_eq!(short.in_library_id, Some(9));
        assert_eq!(short.poster_local_path.as_deref(), Some("posters/media_9.jpg"));
        // Keys: TMDB order kept, local-only key appended, duplicates dropped.
        assert_eq!(
            merged.directed_keys,
            vec!["movie-100".to_string(), "movie-200".to_string()]
        );
        assert_eq!(
            merged.acted_keys,
            vec!["movie-100".to_string(), "movie-9".to_string()]
        );
    }

    #[test]
    fn merge_without_tmdb_returns_local_titles() {
        let local = vec![
            local_entry(1, 0, "movie", "Short One", Some(8), true, true),
            local_entry(2, 0, "tv", "Custom Show", None, false, false),
        ];
        let merged = merge_person_filmography(None, &local);
        assert_eq!(merged.filmography.len(), 2);
        assert_eq!(merged.directed_keys, vec!["movie-1".to_string()]);
        assert_eq!(merged.acted_keys, vec!["movie-1".to_string()]);
        assert!(merged.filmography.iter().all(|i| i.on_disk));
    }

    #[test]
    fn merge_appends_local_titles_missing_from_filtered_tmdb() {
        // TMDB returned nothing for a short film (filtered out), but the local
        // library has it matched to a TMDB id; it is appended and its role
        // keys are present.
        let tmdb = PersonFilmography {
            filmography: vec![tmdb_item(10, "movie", "Feature")],
            directed_keys: vec!["movie-10".to_string()],
            acted_keys: vec![],
        };
        let local = vec![
            local_entry(5, 50, "movie", "Short With TMDB Id", Some(15), true, true),
            local_entry(6, 10, "movie", "Feature Local", Some(100), true, false),
        ];
        let merged = merge_person_filmography(Some(tmdb), &local);
        let titles: Vec<&str> = merged
            .filmography
            .iter()
            .map(|i| i.title.as_str())
            .collect();
        assert_eq!(titles, vec!["Feature", "Short With TMDB Id"]);
        assert_eq!(
            merged.directed_keys,
            vec!["movie-10".to_string(), "movie-50".to_string()]
        );
        assert_eq!(
            merged.acted_keys,
            vec!["movie-50".to_string()]
        );
    }

    #[test]
    fn merge_dedupes_local_entries_by_key() {
        let local = vec![
            local_entry(1, 0, "movie", "Same", None, true, true),
            local_entry(1, 0, "movie", "Same", None, true, true),
        ];
        let merged = merge_person_filmography(None, &local);
        assert_eq!(merged.filmography.len(), 1);
        assert_eq!(merged.directed_keys.len(), 1);
        assert_eq!(merged.acted_keys.len(), 1);
    }
}
