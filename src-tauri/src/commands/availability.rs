use crate::models::*;
use crate::AppState;
use crate::metadata;
use crate::parser;
use crate::stremio;
use crate::tmdb;
use crate::torznab;
use tauri::State;

#[derive(serde::Deserialize)]
pub(crate) struct AvailabilityCheckInput {
    pub(crate) tmdb_id: i64,
    #[serde(default)]
    pub(crate) imdb_id: Option<String>,
    pub(crate) media_type: String,
    pub(crate) title: String,
    pub(crate) year: Option<i32>,
}

fn is_cam_or_ts_release(title: &str, torrent_type: &str, quality: &str) -> bool {
    let combined = format!("{} {} {}", title, torrent_type, quality).to_lowercase();
    combined
        .split(|c: char| !c.is_ascii_alphanumeric())
        .any(|tok| {
            matches!(
                tok,
                "cam"
                    | "camrip"
                    | "hdcam"
                    | "ts"
                    | "hdts"
                    | "telesync"
                    | "tc"
                    | "telecine"
                    | "scr"
                    | "screener"
                    | "dvdscr"
                    | "wp"
                    | "workprint"
                    | "r5"
            )
        })
}

fn normalize_arabic_char(c: char) -> Option<char> {
    match c {
        // Arabic diacritics / tashkeel & tatweel
        '\u{064B}'..='\u{065F}' | '\u{0670}' | '\u{0640}' => None,
        // Alef variants -> bare Alef
        'أ' | 'إ' | 'آ' | 'ٱ' => Some('ا'),
        // Taa Marbuta -> Haa
        'ة' => Some('ه'),
        // Alef Maksura -> Yaa
        'ى' => Some('ي'),
        _ => Some(c),
    }
}

fn normalize_match_str(s: &str) -> String {
    let normalized: String = s
        .to_lowercase()
        .replace(['\'', '’'], "")
        .chars()
        .filter_map(normalize_arabic_char)
        .collect();
    normalized
        .split(|c: char| !c.is_alphanumeric())
        .filter(|t| !t.is_empty())
        .collect::<Vec<_>>()
        .join(" ")
}

fn extract_release_years(s: &str) -> Vec<i32> {
    s.split(|c: char| !c.is_alphanumeric())
        .filter_map(|tok| {
            if tok.len() == 4 {
                tok.parse::<i32>().ok().filter(|y| (1900..=2099).contains(y))
            } else {
                None
            }
        })
        .collect()
}

fn qbt_release_matches_any(
    file_name: &str,
    target_norms: &[String],
    media_type: &str,
    year: Option<i32>,
    season: Option<i32>,
    episode: Option<i32>,
) -> bool {
    if target_norms.iter().all(|t| t.is_empty()) || is_cam_or_ts_release(file_name, "", "") {
        return false;
    }
    let o_norm = normalize_match_str(file_name);
    let padded_o = format!(" {} ", o_norm);
    if !target_norms
        .iter()
        .filter(|t| !t.is_empty())
        .any(|t| padded_o.contains(&format!(" {} ", t)))
    {
        return false;
    }

    let parsed = parser::parse_media_path(
        std::path::Path::new(&format!("{}.mkv", file_name)),
        std::path::Path::new(""),
        if media_type == "tv" { "tv" } else { "movie" },
    );

    let parsed_title_norm = normalize_match_str(&parsed.title);
    if !parsed_title_norm.is_empty()
        && !target_norms
            .iter()
            .filter(|t| !t.is_empty())
            .any(|t| parsed_title_norm == *t)
    {
        return false;
    }

    if media_type == "movie" {
        if parsed.season.is_some() || parsed.episode.is_some() {
            return false;
        }
        if let Some(target_year) = year {
            let years = extract_release_years(file_name);
            if !years.is_empty() && !years.iter().any(|y| (y - target_year).abs() <= 1) {
                return false;
            }
        }
    } else {
        if let Some(target_year) = year {
            let years = extract_release_years(file_name);
            if !years.is_empty() && years.iter().all(|y| *y < target_year - 1) {
                return false;
            }
        }
        if let Some(s) = season {
            if parsed.season != Some(s) {
                return false;
            }
        }
        if let Some(e) = episode {
            if parsed.episode != Some(e) {
                return false;
            }
        }
    }

    true
}

fn extract_resolution_score(quality: &str, title: &str) -> u16 {
    let combined = format!("{} {}", quality, title).to_ascii_lowercase();
    if combined.contains("2160p") || combined.contains("4k") || combined.contains("uhd") {
        2160
    } else if combined.contains("1080p") {
        1080
    } else if combined.contains("720p") {
        720
    } else if combined.contains("480p") {
        480
    } else if combined.contains("360p") {
        360
    } else {
        0
    }
}

pub(super) fn quality_matches_notification_filter(filter: &str, quality: &str, title: &str) -> bool {
    match filter.trim() {
        "" | "any" => true,
        "2160p" => extract_resolution_score(quality, title) == 2160,
        "1080p+" => extract_resolution_score(quality, title) >= 1080,
        "1080p" => extract_resolution_score(quality, title) == 1080,
        "720p+" => extract_resolution_score(quality, title) >= 720,
        "720p" => extract_resolution_score(quality, title) == 720,
        _ => true,
    }
}

pub(super) async fn check_availability_internal(
    state: State<'_, AppState>,
    items: Vec<AvailabilityCheckInput>,
    _include_qbt_plugins: bool,
    quality_filter: Option<&str>,
    force: bool,
    include_stremio: bool,
) -> Result<std::collections::HashMap<String, bool>, String> {
    let qf_owned = quality_filter.unwrap_or("any").to_string();
    let mut out = std::collections::HashMap::new();
    let mut to_check = Vec::new();
    for item in items {
        let key = format!("{}-{}", item.media_type, item.tmdb_id);
        let cache_key = format!("avail:{}:{}:{}", item.media_type, item.tmdb_id, qf_owned);
        if !force {
            if let Some(cached) = state.db.get_cached_response(&cache_key) {
                out.insert(key, cached == "1");
                continue;
            }
        }
        to_check.push(item);
    }

    if to_check.is_empty() {
        return Ok(out);
    }

    let settings = state.db.get_settings()?;
    let has_torznab = !settings.torznab_url.trim().is_empty();
    let has_stremio = include_stremio && settings.stremio_addons.iter().any(|a| a.enabled);
    if !has_torznab && !has_stremio {
        return Ok(out);
    }
    let semaphore = std::sync::Arc::new(tokio::sync::Semaphore::new(8));
    let mut join_set = tokio::task::JoinSet::new();

    // Use the same multi-source search as the detail page's download options
    // (Torznab + Stremio add-ons), bounded to 8 concurrent checks so add-ons
    // and indexers aren't flooded on large grids.
    for item in to_check {
        let settings_for_item = settings.clone();
        let qf = qf_owned.clone();
        let sem = semaphore.clone();
        join_set.spawn(async move {
            let _permit = sem.acquire_owned().await.ok();
            let key = format!("{}-{}", item.media_type, item.tmdb_id);
            let cache_key = format!("avail:{}:{}:{}", item.media_type, item.tmdb_id, qf);
            let (probe_season, probe_episode) = if item.media_type == "tv" {
                (Some(1), Some(1))
            } else {
                (None, None)
            };
            let available = match check_title_available_fast(
                &settings_for_item,
                item.tmdb_id,
                item.imdb_id.as_deref(),
                &item.media_type,
                &item.title,
                item.year,
                probe_season,
                probe_episode,
                &qf,
                include_stremio,
            )
            .await
            {
                Ok(v) => Some(v),
                Err(_) => None,
            };
            (key, cache_key, item.tmdb_id, item.media_type, available)
        });
    }

    while let Some(res) = join_set.join_next().await {
        if let Ok((k, cache_key, tmdb_id, media_type, maybe_available)) = res {
            if let Some(v) = maybe_available {
                // Negatives expire much sooner than positives so a title whose
                // sources gained a release isn't stuck as unavailable for hours.
                let ttl = if v { 6 * 3600 } else { 30 * 60 };
                state
                    .db
                    .set_cached_response(&cache_key, if v { "1" } else { "0" }, ttl);
                // A manual recheck also refreshes Notifying entries so those
                // cards flip to Available alongside the regular badge.
                if force {
                    let _ = state.db.set_want_to_download_availability(
                        tmdb_id,
                        &media_type,
                        v,
                        false,
                    );
                }
                out.insert(k, v);
            } else {
                out.insert(k, false);
            }
        }
    }
    Ok(out)
}

/// Records that a title was observed to have download options on its detail
/// page, so the availability badge and Notifying checks agree with what the
/// user just saw.
#[tauri::command]
pub(crate) fn mark_title_available(
    state: State<'_, AppState>,
    media_type: String,
    tmdb_id: i64,
) -> Result<(), String> {
    let cache_key = format!("avail:{}:{}:any", media_type, tmdb_id);
    state.db.set_cached_response(&cache_key, "1", 6 * 3600);
    Ok(())
}

#[tauri::command]
pub(crate) async fn check_discover_availability(
    state: State<'_, AppState>,
    items: Vec<AvailabilityCheckInput>,
) -> Result<std::collections::HashMap<String, bool>, String> {
    check_availability_internal(state, items, true, None, false, true).await
}

/// Manual "Check availability" recheck: bypasses cached negative answers,
/// searches the same sources as the detail page (including Stremio add-ons),
/// caches the fresh result, and syncs Notifying rows.
#[tauri::command]
pub(crate) async fn recheck_discover_availability(
    state: State<'_, AppState>,
    items: Vec<AvailabilityCheckInput>,
) -> Result<std::collections::HashMap<String, bool>, String> {
    check_availability_internal(state, items, true, None, true, true).await
}

pub(super) fn compute_highest_tv_release(options: &[UnifiedTorrentOption]) -> Option<(i32, i32, String)> {
    if options.is_empty() {
        return None;
    }
    let mut best: Option<(i32, i32, String)> = None;
    for opt in options {
        let candidate = match (opt.season, opt.episode) {
            (Some(s), Some(e)) => (s, e, format!("S{:02}E{:02}", s, e)),
            (Some(s), None) => (s, 999, format!("S{:02} Complete", s)),
            (None, _) => (0, 0, "Available".to_string()),
        };
        let replace = match &best {
            None => true,
            Some((bs, be, _)) => (candidate.0, candidate.1) > (*bs, *be),
        };
        if replace {
            best = Some(candidate);
        }
    }
    best
}

/// Searches every configured download source (EZTV + Torznab + APIbay for TV;
/// YTS + Torznab + APIbay for movies). Shared by the detail page's download
/// options and the card availability check, so a title that has download
/// options on its page is never reported as "Not available" on its card.
async fn check_title_available_fast(
    settings: &AppSettings,
    tmdb_id: i64,
    imdb_id_hint: Option<&str>,
    media_type: &str,
    title: &str,
    year: Option<i32>,
    season: Option<i32>,
    episode: Option<i32>,
    quality_filter: &str,
    include_stremio: bool,
) -> Result<bool, String> {
    let mut imdb_id = imdb_id_hint
        .map(str::trim)
        .filter(|s| s.starts_with("tt"))
        .map(str::to_string);

    if imdb_id.is_none() && tmdb_id > 0 && metadata::service::is_tmdb_byok_active(settings) {
        let (tid_imdb, _) =
            tmdb::get_title_metadata(settings.effective_tmdb_api_key(), tmdb_id, media_type).await;
        imdb_id = tid_imdb;
    }

    if imdb_id.is_none() && !title.trim().is_empty() {
        if let Ok(cands) = metadata::imdb::search(title, media_type).await {
            let target_norm = normalize_match_str(title);
            let best = cands.iter().find(|c| {
                let title_ok = normalize_match_str(&c.title) == target_norm;
                let year_ok = year.map(|y| c.year == Some(y)).unwrap_or(true);
                title_ok && year_ok
            });
            if let Some(b) = best {
                imdb_id = b.imdb_id.clone();
            }
        }
    }

    let qf_owned = quality_filter.to_string();
    let stremio_future = {
        let addons = settings.stremio_addons.clone();
        let mt = media_type.to_string();
        let imdb_c = imdb_id.clone();
        let qf = qf_owned.clone();
        async move {
            if !include_stremio || addons.is_empty() {
                return false;
            }
            stremio::has_any_matching_stream(
                &addons,
                &mt,
                imdb_c.as_deref(),
                tmdb_id,
                season,
                episode,
                |opt| {
                    !is_cam_or_ts_release(&opt.title, &opt.torrent_type, &opt.quality)
                        && quality_matches_notification_filter(&qf, &opt.quality, &opt.title)
                },
            )
            .await
        }
    };

    let torznab_future = {
        let settings_c = settings.clone();
        let mt = media_type.to_string();
        let title_c = title.trim().to_string();
        let qf = qf_owned;
        async move {
            if settings_c.torznab_url.trim().is_empty() || title_c.is_empty() {
                return false;
            }
            let target_norms = vec![normalize_match_str(&title_c)];
            let query = if mt == "tv" {
                match (season, episode) {
                    (Some(s), Some(e)) => format!("{} S{:02}E{:02}", title_c, s, e),
                    (Some(s), None) => format!("{} S{:02}", title_c, s),
                    _ => title_c,
                }
            } else {
                match year {
                    Some(y) => format!("{} {}", title_c, y),
                    None => title_c,
                }
            };
            if let Ok(tz_res) = torznab::search(&settings_c, &query, &mt).await {
                return tz_res.into_iter().any(|opt| {
                    qbt_release_matches_any(&opt.title, &target_norms, &mt, year, season, episode)
                        && !is_cam_or_ts_release(&opt.title, &opt.torrent_type, &opt.quality)
                        && quality_matches_notification_filter(&qf, &opt.quality, &opt.title)
                });
            }
            false
        }
    };

    tokio::pin!(stremio_future);
    tokio::pin!(torznab_future);

    let mut stremio_done = false;
    let mut torznab_done = false;
    loop {
        tokio::select! {
            res = &mut stremio_future, if !stremio_done => {
                if res {
                    return Ok(true);
                }
                stremio_done = true;
            }
            res = &mut torznab_future, if !torznab_done => {
                if res {
                    return Ok(true);
                }
                torznab_done = true;
            }
        }
        if stremio_done && torznab_done {
            return Ok(false);
        }
    }
}

pub(super) async fn search_torrents_for_title_inner(
    settings: &AppSettings,
    tmdb_id: i64,
    imdb_id_hint: Option<&str>,
    media_type: &str,
    title: &str,
    year: Option<i32>,
    season: Option<i32>,
    episode: Option<i32>,
    custom_query: Option<&str>,
    include_stremio: bool,
) -> Result<Vec<UnifiedTorrentOption>, String> {
    let override_q = custom_query
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty());

    let hint_imdb = imdb_id_hint
        .map(str::trim)
        .filter(|s| s.starts_with("tt"))
        .map(str::to_string);

    let (mut imdb_id, original_title) =
        if override_q.is_none() && tmdb_id > 0 && metadata::service::is_tmdb_byok_active(settings) {
            tmdb::get_title_metadata(settings.effective_tmdb_api_key(), tmdb_id, media_type).await
        } else {
            (None, None)
        };

    if imdb_id.is_none() {
        imdb_id = hint_imdb;
    }

    if override_q.is_none() && imdb_id.is_none() && !title.trim().is_empty() {
        if let Ok(cands) = metadata::imdb::search(title, media_type).await {
            let target_norm = normalize_match_str(title);
            let best = cands.iter().find(|c| {
                let title_ok = normalize_match_str(&c.title) == target_norm;
                let year_ok = year.map(|y| c.year == Some(y)).unwrap_or(true);
                title_ok && year_ok
            });
            if let Some(b) = best {
                imdb_id = b.imdb_id.clone();
            }
        }
    }

    let mut search_titles: Vec<String> = Vec::new();
    let trimmed_title = title.trim().to_string();
    if !trimmed_title.is_empty() {
        search_titles.push(trimmed_title.clone());
    }
    if let Some(ref orig) = original_title {
        let orig_norm = normalize_match_str(orig);
        if !orig_norm.is_empty()
            && !search_titles
                .iter()
                .any(|t| normalize_match_str(t) == orig_norm)
        {
            search_titles.push(orig.clone());
        }
    }
    let target_norms: Vec<String> = search_titles
        .iter()
        .map(|t| normalize_match_str(t))
        .filter(|n| !n.is_empty())
        .collect();

    if media_type == "tv" {
        let mut results = Vec::new();
        let queries: Vec<String> = if let Some(ref cq) = override_q {
            vec![cq.clone()]
        } else {
            search_titles
                .iter()
                .map(|t| match (season, episode) {
                    (Some(s), Some(e)) => format!("{} S{:02}E{:02}", t, s, e),
                    (Some(s), None) => format!("{} S{:02}", t, s),
                    _ => t.clone(),
                })
                .collect()
        };
        if !settings.torznab_url.trim().is_empty() {
            for q in &queries {
                if let Ok(mut tz_res) = torznab::search(&settings, q, "tv").await {
                    if override_q.is_none() {
                        tz_res.retain(|o| {
                            qbt_release_matches_any(&o.title, &target_norms, "tv", year, season, episode)
                        });
                    }
                    results.append(&mut tz_res);
                }
            }
        }
        if include_stremio && override_q.is_none() && !settings.stremio_addons.is_empty() {
            let mut st_res = stremio::search_streams(
                &settings.stremio_addons,
                "tv",
                imdb_id.as_deref(),
                tmdb_id,
                season,
                episode,
            )
            .await;
            results.append(&mut st_res);
        }
        results.retain(|o| !is_cam_or_ts_release(&o.title, &o.torrent_type, &o.quality));
        results.sort_by(|a, b| b.seeds.cmp(&a.seeds));
        return Ok(results);
    }

    // Movie -> Torznab + Stremio Addons
    let mut out = Vec::new();
    let queries: Vec<String> = if let Some(ref cq) = override_q {
        vec![cq.clone()]
    } else {
        search_titles
            .iter()
            .map(|t| match year {
                Some(y) => format!("{} {}", t, y),
                None => t.clone(),
            })
            .collect()
    };
    if !settings.torznab_url.trim().is_empty() {
        for q in &queries {
            if let Ok(mut tz_res) = torznab::search(&settings, q, "movie").await {
                if override_q.is_none() {
                    tz_res.retain(|o| {
                        qbt_release_matches_any(&o.title, &target_norms, "movie", year, None, None)
                    });
                }
                out.append(&mut tz_res);
            }
        }
    }
    if include_stremio && override_q.is_none() && !settings.stremio_addons.is_empty() {
        let mut st_res = stremio::search_streams(
            &settings.stremio_addons,
            "movie",
            imdb_id.as_deref(),
            tmdb_id,
            None,
            None,
        )
        .await;
        out.append(&mut st_res);
    }

    out.retain(|o| !is_cam_or_ts_release(&o.title, &o.torrent_type, &o.quality));
    out.sort_by(|a, b| b.seeds.cmp(&a.seeds));
    Ok(out)
}

#[tauri::command]
pub(crate) async fn search_torrents_for_title(
    state: State<'_, AppState>,
    tmdb_id: i64,
    imdb_id: Option<String>,
    media_type: String,
    title: String,
    year: Option<i32>,
    season: Option<i32>,
    episode: Option<i32>,
    custom_query: Option<String>,
) -> Result<Vec<UnifiedTorrentOption>, String> {
    let settings = state.db.get_settings()?;
    let has_custom_query = custom_query
        .as_deref()
        .map(|q| !q.trim().is_empty())
        .unwrap_or(false);
    let results = search_torrents_for_title_inner(
        &settings,
        tmdb_id,
        imdb_id.as_deref(),
        &media_type,
        &title,
        year,
        season,
        episode,
        custom_query.as_deref(),
        true,
    )
    .await?;
    // A normal title search that returns options is direct evidence the title
    // is downloadable; keep the availability cache in sync with the page.
    if !has_custom_query && !results.is_empty() {
        let cache_key = format!("avail:{}:{}:any", media_type, tmdb_id);
        let _ = state.db.set_cached_response(&cache_key, "1", 6 * 3600);
    }
    Ok(results)
}
