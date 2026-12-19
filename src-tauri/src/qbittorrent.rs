use crate::db::Database;
use crate::models::{AppSettings, TorrentItem, TorrentMatch};
use crate::parser;
use crate::tmdb;
use reqwest::StatusCode;
use serde::Deserialize;
use std::path::Path;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;
use tauri::Emitter;

#[derive(Debug, Deserialize)]
struct QbtRawTorrent {
    hash: String,
    name: String,
    #[serde(default)]
    size: i64,
    #[serde(default)]
    progress: f64,
    #[serde(default)]
    dlspeed: i64,
    #[serde(default)]
    upspeed: i64,
    #[serde(default)]
    eta: i64,
    #[serde(default)]
    state: String,
    #[serde(default)]
    num_seeds: i64,
    #[serde(default)]
    num_leechs: i64,
    #[serde(default)]
    save_path: String,
    #[serde(default)]
    content_path: String,
    #[serde(default)]
    added_on: i64,
    #[serde(default)]
    category: String,
}

#[derive(Debug, Deserialize)]
struct QbtTorrentFile {
    name: String,
    #[serde(default)]
    size: i64,
}

const VIDEO_EXTS: &[&str] = &[
    ".mkv", ".mp4", ".avi", ".mov", ".m4v", ".wmv", ".ts", ".webm", ".flv", ".mpg", ".mpeg",
];

fn season_pack_re() -> &'static regex::Regex {
    static RE: std::sync::OnceLock<regex::Regex> = std::sync::OnceLock::new();
    RE.get_or_init(|| {
        regex::Regex::new(
            r"(?i)(?:^|[.\s_\-\(\[])(?:s\d{1,2}(?:[.\s_\-]?e\d{1,3}|[.\s_\-]?-[.\s_\-]?s\d{1,2})?|season[.\s_\-]?\d{1,2}|complete[.\s_\-]series)(?:[.\s_\-\)\]]|$)",
        )
        .unwrap()
    })
}

fn parse_torrent_media(name: &str, category: &str, save_path: &str) -> parser::ParsedMedia {
    let lc_name = name.to_lowercase();
    let has_video_ext = VIDEO_EXTS.iter().any(|ext| lc_name.ends_with(ext));
    // Avoid Path::file_stem stripping release tags after the last dot on folder-style torrent names
    let safe_name = if has_video_ext {
        name.to_string()
    } else {
        format!("{}.mkv", name)
    };

    let cat_lc = category.trim().to_lowercase();
    let path_lc = save_path.to_lowercase();
    let hint = if matches!(cat_lc.as_str(), "tv" | "tv shows" | "tv-shows" | "series" | "shows")
        || path_lc.contains("\\tv")
        || path_lc.contains("/tv")
        || season_pack_re().is_match(name)
    {
        "tv"
    } else {
        "auto"
    };

    let mut parsed = parser::parse_media_path(Path::new(&safe_name), Path::new(""), hint);
    if hint == "tv" && parsed.media_type != "tv" {
        parsed.media_type = "tv".to_string();
    }
    // If season-pack marker is still inside parsed.title (e.g. "Dark Matter 2024 S01"), trim at the marker
    if parsed.media_type == "tv" {
        if let Some(m) = season_pack_re().find(&parsed.title) {
            if m.start() > 0 {
                let clean = parsed.title[..m.start()].trim().to_string();
                if !clean.is_empty() {
                    parsed.title = clean;
                }
            }
        }
    }
    parsed
}

const NON_MEDIA_EXTS: &[&str] = &[
    ".exe", ".msi", ".dmg", ".pkg", ".apk", ".deb", ".rpm", ".appimage", ".bat", ".cmd",
    ".iso", ".dll", ".pak", ".nsp", ".xci", ".cia", ".vpk",
];

fn classify_non_media_type(name: &str, category: &str) -> &'static str {
    let cat = category.trim().to_lowercase();
    if matches!(cat.as_str(), "games" | "game") {
        return "game";
    }
    if matches!(cat.as_str(), "software" | "apps" | "app" | "programs") {
        return "program";
    }
    let lc = name.to_lowercase();
    let game_tokens = [
        "fitgirl", "dodi", "elamigos", "kaoskrew", "insaneramzes", "igggames",
        "steamrip", "ovagames", "anadius", "tinyiso", "hoodlum", "fairlight",
        "goldberg", "-codex", "-tenoke", "-rune", "-plaza", "-skidrow",
        "-razor1911", "-flt", "-cpy", "-empress", "gog.com", "[gog]",
        "repack", ".nsp", ".xci", ".cia", ".vpk",
    ];
    if game_tokens.iter().any(|t| lc.contains(t)) {
        return "game";
    }
    "program"
}

fn is_likely_non_media_name(name: &str, category: &str) -> bool {
    let cat = category.trim().to_lowercase();
    if matches!(
        cat.as_str(),
        "games" | "game" | "software" | "apps" | "app" | "programs" | "music" | "books" | "ebooks"
    ) {
        return true;
    }

    let lc = name.to_lowercase();
    if NON_MEDIA_EXTS.iter().any(|ext| lc.ends_with(ext)) {
        return true;
    }

    let non_media_tokens = [
        "fitgirl",
        "dodi",
        "elamigos",
        "kaoskrew",
        "insaneramzes",
        "igggames",
        "steamrip",
        "ovagames",
        "anadius",
        "tinyiso",
        "hoodlum",
        "fairlight",
        "goldberg",
        "-codex",
        "-tenoke",
        "-rune",
        "-plaza",
        "-skidrow",
        "-razor1911",
        "-flt",
        "-cpy",
        "-empress",
        "gog.com",
        "[gog]",
        "keygen",
        "crack only",
        "pre-activated",
        "preactivated",
        "multilingual",
        "repack",
        "x64",
        "x86_64",
        "win64",
        "win32",
        "macos",
        "setup.exe",
        "portable",
        "photoshop",
        "premiere pro",
        "illustrator",
        "adobe ",
        "autodesk",
        "jetbrains",
        "microsoft office",
        "fl studio",
        "ableton",
        "vmware",
        "virtualbox",
        "winrar",
    ];
    let has_video_hint = lc.contains("1080p")
        || lc.contains("720p")
        || lc.contains("2160p")
        || lc.contains("4k")
        || lc.contains("bluray")
        || lc.contains("web-dl")
        || lc.contains("webrip")
        || lc.contains("hdtv")
        || lc.contains("x264")
        || lc.contains("x265")
        || lc.contains("hevc");

    if !has_video_hint && non_media_tokens.iter().any(|t| lc.contains(t)) {
        return true;
    }
    false
}

async fn check_torrent_files_is_media(
    client: &reqwest::Client,
    settings: &AppSettings,
    hash: &str,
) -> Option<bool> {
    let url = base_url(settings);
    let endpoint = format!("{}/api/v2/torrents/files?hash={}", url, hash);
    let resp = client.get(&endpoint).send().await.ok()?;
    if !resp.status().is_success() {
        return None;
    }
    let files: Vec<QbtTorrentFile> = resp.json().await.ok()?;
    if files.is_empty() {
        return None;
    }

    let mut video_bytes: i64 = 0;
    let mut has_non_media_file = false;
    let mut total_bytes: i64 = 0;

    for f in &files {
        total_bytes += f.size;
        let lc = f.name.to_lowercase();
        if VIDEO_EXTS.iter().any(|ext| lc.ends_with(ext)) {
            video_bytes += f.size;
        }
        if NON_MEDIA_EXTS.iter().any(|ext| lc.ends_with(ext)) {
            has_non_media_file = true;
        }
    }

    if total_bytes > 0 && video_bytes < total_bytes / 2 {
        // If most of the torrent is non-video (e.g. game assets, archives, installers, ISOs), treat as non-media
        return Some(false);
    }
    if has_non_media_file && video_bytes == 0 {
        return Some(false);
    }
    Some(video_bytes > 0)
}

pub fn build_client() -> Result<reqwest::Client, String> {
    reqwest::Client::builder()
        .cookie_store(true)
        .connect_timeout(std::time::Duration::from_secs(5))
        .timeout(std::time::Duration::from_secs(20))
        .build()
        .map_err(|e| format!("Failed to build HTTP client: {}", e))
}

fn base_url(settings: &AppSettings) -> String {
    let raw = settings.qbt_url.trim().trim_end_matches('/');
    if raw.is_empty() {
        "http://127.0.0.1:8080".to_string()
    } else {
        raw.to_string()
    }
}

fn is_local_url(url: &str) -> bool {
    let lower = url.to_lowercase();
    lower.contains("://127.0.0.1")
        || lower.contains("://localhost")
        || lower.contains("://[::1]")
}

fn is_qbittorrent_process_running() -> Option<bool> {
    #[cfg(target_os = "windows")]
    {
        use std::os::windows::process::CommandExt;
        const CREATE_NO_WINDOW: u32 = 0x0800_0000;
        let out = std::process::Command::new("tasklist")
            .args(["/FI", "IMAGENAME eq qbittorrent.exe", "/NH"])
            .creation_flags(CREATE_NO_WINDOW)
            .output()
            .ok()?;
        let stdout = String::from_utf8_lossy(&out.stdout).to_lowercase();
        Some(stdout.contains("qbittorrent.exe"))
    }
    #[cfg(not(target_os = "windows"))]
    {
        let status = std::process::Command::new("pgrep")
            .args(["-xi", "qbittorrent"])
            .stdout(std::process::Stdio::null())
            .stderr(std::process::Stdio::null())
            .status()
            .ok()?;
        Some(status.success())
    }
}

fn friendly_connect_err(url: &str, err: reqwest::Error) -> String {
    if err.is_timeout() {
        format!(
            "qBittorrent at {} timed out responding. Try again in a moment.",
            url
        )
    } else if err.is_connect() {
        if is_local_url(url) && is_qbittorrent_process_running() == Some(false) {
            format!(
                "qBittorrent is closed. Make sure qBittorrent is running, or configure qBittorrent in Settings ({}).",
                url
            )
        } else {
            format!(
                "Could not connect to qBittorrent at {}. Make sure qBittorrent is running and WebUI is enabled in Tools -> Options -> Web UI.",
                url
            )
        }
    } else {
        format!("qBittorrent request failed: {}", err)
    }
}

pub async fn login(client: &reqwest::Client, settings: &AppSettings) -> Result<(), String> {
    let url = base_url(settings);
    let resp = client
        .post(format!("{}/api/v2/auth/login", url))
        .form(&[
            ("username", settings.qbt_username.as_str()),
            ("password", settings.qbt_password.as_str()),
        ])
        .send()
        .await
        .map_err(|e| friendly_connect_err(&url, e))?;

    if !resp.status().is_success() {
        return Err(format!("qBittorrent login failed with status {}", resp.status()));
    }
    let body = resp.text().await.unwrap_or_default();
    if body.trim() == "Ok." || body.trim().is_empty() {
        Ok(())
    } else {
        Err(format!("qBittorrent authentication rejected: {}", body.trim()))
    }
}

pub async fn test_connection(client: &reqwest::Client, settings: &AppSettings) -> Result<String, String> {
    let url = base_url(settings);
    let resp = client
        .get(format!("{}/api/v2/app/version", url))
        .send()
        .await
        .map_err(|e| friendly_connect_err(&url, e))?;

    if resp.status() == StatusCode::FORBIDDEN {
        login(client, settings).await?;
        let retry = client
            .get(format!("{}/api/v2/app/version", url))
            .send()
            .await
            .map_err(|e| friendly_connect_err(&url, e))?;
        if !retry.status().is_success() {
            return Err(format!("qBittorrent returned status {}", retry.status()));
        }
        let ver = retry.text().await.unwrap_or_else(|_| "unknown".to_string());
        return Ok(ver.trim().to_string());
    }

    if !resp.status().is_success() {
        return Err(format!("qBittorrent returned status {}", resp.status()));
    }

    let ver = resp.text().await.unwrap_or_else(|_| "unknown".to_string());
    Ok(ver.trim().to_string())
}

async fn get_raw_torrents(
    client: &reqwest::Client,
    settings: &AppSettings,
) -> Result<Vec<QbtRawTorrent>, String> {
    let url = base_url(settings);
    let endpoint = format!("{}/api/v2/torrents/info?sort=added_on&reverse=true", url);
    let mut resp = client
        .get(&endpoint)
        .send()
        .await
        .map_err(|e| friendly_connect_err(&url, e))?;

    if resp.status() == StatusCode::FORBIDDEN {
        login(client, settings).await?;
        resp = client
            .get(&endpoint)
            .send()
            .await
            .map_err(|e| friendly_connect_err(&url, e))?;
    }

    if !resp.status().is_success() {
        return Err(format!("qBittorrent returned status {}", resp.status()));
    }

    resp.json::<Vec<QbtRawTorrent>>()
        .await
        .map_err(|e| format!("Failed to parse qBittorrent response: {}", e))
}

struct PendingMatchJob {
    hash: String,
    name: String,
    category: String,
    parsed_title: String,
    parsed_media_type: String,
    parsed_year: Option<i32>,
    parsed_resolution: Option<String>,
    reclassify_only: bool,
    backfill_tmdb: Option<(i64, String)>,
}

pub async fn list_torrents_enriched(
    app: &tauri::AppHandle,
    client: &reqwest::Client,
    db: &Arc<Database>,
    cache_dir: &Path,
    settings: &AppSettings,
    matching_flag: &Arc<AtomicBool>,
) -> Result<Vec<TorrentItem>, String> {
    let raw_list = get_raw_torrents(client, settings).await?;
    let mut results = Vec::with_capacity(raw_list.len());
    let mut pending_jobs: Vec<PendingMatchJob> = Vec::new();
    let mut library_changed = false;

    for raw in raw_list {
        let parsed = parse_torrent_media(&raw.name, &raw.category, &raw.save_path);
        let cached = db.get_torrent_match(&raw.hash).ok().flatten();

        // Keep incomplete downloads out of the Library until they reach 100%
        if raw.progress < 1.0 {
            if let Ok(Some(lib_match)) = db.find_media_item_by_torrent_path(
                &raw.hash,
                &raw.content_path,
                parsed.resolution.clone(),
            ) {
                if let Some(mid) = lib_match.media_item_id {
                    let _ = db.remove_media_items(&[mid], false);
                    library_changed = true;
                }
            }
        } else if !raw.content_path.trim().is_empty() {
            // If completed and not yet in library, ensure it isn't blocked by an old ignored_paths entry
            let _ = db.unignore_path_prefix(&raw.content_path);
        }

        // 1) If cached, use it (and if not yet linked to a library item, check library path)
        let matched: TorrentMatch = if let Some(mut m) = cached {
            if raw.progress < 1.0 && m.media_item_id.is_some() {
                m.media_item_id = None;
                let _ = db.upsert_torrent_match(&m);
            }
            if raw.progress >= 1.0 && m.media_item_id.is_none() && m.is_media {
                if let Ok(Some(lib_match)) = db.find_media_item_by_torrent_path(
                    &raw.hash,
                    &raw.content_path,
                    parsed.resolution.clone(),
                ) {
                    // Only auto-sync from library if torrent wasn't manually fixed to a different tmdb_id
                    if m.tmdb_id.is_none() || m.tmdb_id == lib_match.tmdb_id {
                        let _ = db.upsert_torrent_match(&lib_match);
                        m = lib_match;
                    } else {
                        m.media_item_id = lib_match.media_item_id;
                        let _ = db.upsert_torrent_match(&m);
                    }
                }
            }
            if m.is_media && m.runtime.is_none() && pending_jobs.len() < 25 {
                if let Some(tid) = m.tmdb_id {
                    static BACKFILL_ATTEMPTED: std::sync::OnceLock<
                        std::sync::Mutex<std::collections::HashSet<String>>,
                    > = std::sync::OnceLock::new();
                    let set = BACKFILL_ATTEMPTED.get_or_init(|| {
                        std::sync::Mutex::new(std::collections::HashSet::new())
                    });
                    let should_try = set
                        .lock()
                        .map(|mut g| g.insert(raw.hash.to_lowercase()))
                        .unwrap_or(false);
                    if should_try {
                        pending_jobs.push(PendingMatchJob {
                            hash: raw.hash.clone(),
                            name: raw.name.clone(),
                            category: raw.category.clone(),
                            parsed_title: m.title.clone(),
                            parsed_media_type: m.media_type.clone(),
                            parsed_year: m.year,
                            parsed_resolution: m.resolution.clone(),
                            reclassify_only: false,
                            backfill_tmdb: Some((tid, m.media_type.clone())),
                        });
                    }
                }
            }
            if !m.files_checked
                && m.media_item_id.is_none()
                && m.tmdb_id.is_none()
                && pending_jobs.len() < 25
            {
                if is_likely_non_media_name(&raw.name, &raw.category) {
                    m.is_media = false;
                }
                pending_jobs.push(PendingMatchJob {
                    hash: raw.hash.clone(),
                    name: raw.name.clone(),
                    category: raw.category.clone(),
                    parsed_title: parsed.title.clone(),
                    parsed_media_type: parsed.media_type.clone(),
                    parsed_year: parsed.year,
                    parsed_resolution: parsed.resolution.clone(),
                    reclassify_only: true,
                    backfill_tmdb: None,
                });
            }
            m
        } else if raw.progress >= 1.0 {
            if let Ok(Some(lib_match)) = db.find_media_item_by_torrent_path(
                &raw.hash,
                &raw.content_path,
                parsed.resolution.clone(),
            ) {
                // 2) Already in Watchflow Library -> use exact Library metadata & poster!
                let _ = db.upsert_torrent_match(&lib_match);
                lib_match
            } else {
                // 3) Not cached yet -> return parsed fallback immediately and queue background job
                let non_media = is_likely_non_media_name(&raw.name, &raw.category);
                if pending_jobs.len() < 25 {
                    pending_jobs.push(PendingMatchJob {
                        hash: raw.hash.clone(),
                        name: raw.name.clone(),
                        category: raw.category.clone(),
                        parsed_title: parsed.title.clone(),
                        parsed_media_type: parsed.media_type.clone(),
                        parsed_year: parsed.year,
                        parsed_resolution: parsed.resolution.clone(),
                        reclassify_only: false,
                        backfill_tmdb: None,
                    });
                }
                TorrentMatch {
                    hash: raw.hash.clone(),
                    tmdb_id: None,
                    media_type: if non_media {
                        classify_non_media_type(&raw.name, &raw.category).to_string()
                    } else {
                        parsed.media_type.clone()
                    },
                    title: parsed.title.clone(),
                    year: parsed.year,
                    director: None,
                    genres: vec![],
                    poster_local_path: None,
                    rating: None,
                    runtime: None,
                    resolution: parsed.resolution.clone(),
                    is_media: !non_media,
                    media_item_id: None,
                    files_checked: false,
                }
            }
        } else {
            // 3) Incomplete & not cached yet -> return parsed fallback immediately and queue background job
            let non_media = is_likely_non_media_name(&raw.name, &raw.category);
            if pending_jobs.len() < 25 {
                pending_jobs.push(PendingMatchJob {
                    hash: raw.hash.clone(),
                    name: raw.name.clone(),
                    category: raw.category.clone(),
                    parsed_title: parsed.title.clone(),
                    parsed_media_type: parsed.media_type.clone(),
                    parsed_year: parsed.year,
                    parsed_resolution: parsed.resolution.clone(),
                    reclassify_only: false,
                    backfill_tmdb: None,
                });
            }
            TorrentMatch {
                hash: raw.hash.clone(),
                tmdb_id: None,
                media_type: if non_media {
                    classify_non_media_type(&raw.name, &raw.category).to_string()
                } else {
                    parsed.media_type.clone()
                },
                title: parsed.title.clone(),
                year: parsed.year,
                director: None,
                genres: vec![],
                poster_local_path: None,
                rating: None,
                runtime: None,
                resolution: parsed.resolution.clone(),
                is_media: !non_media,
                media_item_id: None,
                files_checked: false,
            }
        };

        results.push(TorrentItem {
            hash: raw.hash,
            name: raw.name,
            size: raw.size,
            progress: raw.progress,
            dlspeed: raw.dlspeed,
            upspeed: raw.upspeed,
            eta: raw.eta,
            state: raw.state,
            num_seeds: raw.num_seeds,
            num_leechs: raw.num_leechs,
            save_path: raw.save_path,
            content_path: raw.content_path,
            added_on: raw.added_on,
            category: raw.category,
            title: matched.title,
            year: matched.year,
            director: matched.director,
            genres: matched.genres,
            media_type: matched.media_type,
            tmdb_id: matched.tmdb_id,
            poster_local_path: matched.poster_local_path,
            rating: matched.rating,
            runtime: matched.runtime,
            resolution: matched.resolution,
            is_media: matched.is_media,
            media_item_id: matched.media_item_id,
        });
    }

    if library_changed {
        let _ = app.emit("qbt-library-synced", ());
    }

    if !pending_jobs.is_empty()
        && matching_flag
            .compare_exchange(false, true, Ordering::SeqCst, Ordering::SeqCst)
            .is_ok()
    {
        let app_handle = app.clone();
        let client_clone = client.clone();
        let db_clone = Arc::clone(db);
        let cache_clone = cache_dir.to_path_buf();
        let settings_clone = settings.clone();
        let flag_clone = Arc::clone(matching_flag);

        tokio::spawn(async move {
            let mut join_set = tokio::task::JoinSet::new();
            for job in pending_jobs {
                let c = client_clone.clone();
                let d = Arc::clone(&db_clone);
                let cd = cache_clone.clone();
                let s = settings_clone.clone();
                join_set.spawn(async move {
                    if let Some((tid, mtype)) = job.backfill_tmdb {
                        if s.tmdb_api_key.trim().is_empty() {
                            return;
                        }
                        if let Ok(m) = tmdb::fetch_torrent_tmdb_match(
                            &s.tmdb_api_key,
                            &cd,
                            &job.hash,
                            &job.parsed_title,
                            &mtype,
                            job.parsed_year,
                            job.parsed_resolution,
                            Some(tid),
                        )
                        .await
                        {
                            let _ = d.upsert_torrent_match(&m);
                        }
                        return;
                    }

                    let is_media = match check_torrent_files_is_media(&c, &s, &job.hash).await {
                        Some(v) => v,
                        None => !is_likely_non_media_name(&job.name, &job.category),
                    };

                    if job.reclassify_only {
                        let non_media_type = if !is_media {
                            Some(classify_non_media_type(&job.name, &job.category))
                        } else {
                            None
                        };
                        let _ = d.update_torrent_classification(&job.hash, is_media, non_media_type);
                        return;
                    }

                    if !is_media {
                        let m = TorrentMatch {
                            hash: job.hash,
                            tmdb_id: None,
                            media_type: classify_non_media_type(&job.name, &job.category).to_string(),
                            title: job.parsed_title,
                            year: job.parsed_year,
                            director: None,
                            genres: vec![],
                            poster_local_path: None,
                            rating: None,
                            runtime: None,
                            resolution: job.parsed_resolution,
                            is_media: false,
                            media_item_id: None,
                            files_checked: true,
                        };
                        let _ = d.upsert_torrent_match(&m);
                        return;
                    }

                    if s.tmdb_api_key.trim().is_empty() {
                        return;
                    }

                    match tmdb::fetch_torrent_tmdb_match(
                        &s.tmdb_api_key,
                        &cd,
                        &job.hash,
                        &job.parsed_title,
                        &job.parsed_media_type,
                        job.parsed_year,
                        job.parsed_resolution.clone(),
                        None,
                    )
                    .await
                    {
                        Ok(m) => {
                            let _ = d.upsert_torrent_match(&m);
                        }
                        Err(_) => {
                            let fallback = TorrentMatch {
                                hash: job.hash,
                                tmdb_id: None,
                                media_type: job.parsed_media_type,
                                title: job.parsed_title,
                                year: job.parsed_year,
                                director: None,
                                genres: vec![],
                                poster_local_path: None,
                                rating: None,
                                runtime: None,
                                resolution: job.parsed_resolution,
                                is_media: true,
                                media_item_id: None,
                                files_checked: true,
                            };
                            let _ = d.upsert_torrent_match(&fallback);
                        }
                    }
                });
            }

            while join_set.join_next().await.is_some() {}
            flag_clone.store(false, Ordering::SeqCst);
            let _ = app_handle.emit("qbt-matches-updated", ());
        });
    }

    Ok(results)
}

async fn post_torrent_action(
    client: &reqwest::Client,
    settings: &AppSettings,
    path: &str,
    params: &[(&str, &str)],
) -> Result<(), String> {
    let url = base_url(settings);
    let endpoint = format!("{}/api/v2/torrents/{}", url, path);
    let mut resp = client
        .post(&endpoint)
        .form(params)
        .send()
        .await
        .map_err(|e| friendly_connect_err(&url, e))?;

    if resp.status() == StatusCode::FORBIDDEN {
        login(client, settings).await?;
        resp = client
            .post(&endpoint)
            .form(params)
            .send()
            .await
            .map_err(|e| friendly_connect_err(&url, e))?;
    }

    if !resp.status().is_success() {
        return Err(format!("qBittorrent action '{}' failed ({})", path, resp.status()));
    }
    Ok(())
}

pub async fn pause_torrents(
    client: &reqwest::Client,
    settings: &AppSettings,
    hashes: &[String],
) -> Result<(), String> {
    if hashes.is_empty() {
        return Ok(());
    }
    let joined = hashes.join("|");
    let res = post_torrent_action(client, settings, "pause", &[("hashes", joined.as_str())]).await;
    if let Err(ref e) = res {
        if e.contains("404") {
            return post_torrent_action(client, settings, "stop", &[("hashes", joined.as_str())])
                .await;
        }
    }
    res
}

pub async fn resume_torrents(
    client: &reqwest::Client,
    settings: &AppSettings,
    hashes: &[String],
) -> Result<(), String> {
    if hashes.is_empty() {
        return Ok(());
    }
    let joined = hashes.join("|");
    let res =
        post_torrent_action(client, settings, "resume", &[("hashes", joined.as_str())]).await;
    if let Err(ref e) = res {
        if e.contains("404") {
            return post_torrent_action(client, settings, "start", &[("hashes", joined.as_str())])
                .await;
        }
    }
    res
}

pub async fn delete_torrents(
    client: &reqwest::Client,
    settings: &AppSettings,
    hashes: &[String],
    delete_files: bool,
) -> Result<(), String> {
    if hashes.is_empty() {
        return Ok(());
    }
    let joined = hashes.join("|");
    let del = if delete_files { "true" } else { "false" };
    post_torrent_action(
        client,
        settings,
        "delete",
        &[("hashes", joined.as_str()), ("deleteFiles", del)],
    )
    .await
}

pub async fn add_magnet_ext(
    client: &reqwest::Client,
    settings: &AppSettings,
    magnet: &str,
    save_path: Option<&str>,
    paused: bool,
    category: Option<&str>,
    sequential: bool,
) -> Result<(), String> {
    let url = base_url(settings);
    let endpoint = format!("{}/api/v2/torrents/add", url);
    let paused_str = if paused { "true" } else { "false" };

    let send_once = || {
        let mut form = reqwest::multipart::Form::new()
            .text("urls", magnet.to_string())
            .text("paused", paused_str.to_string())
            .text("stopped", paused_str.to_string());
        if sequential {
            form = form
                .text("sequentialDownload", "true".to_string())
                .text("firstLastPiecePrio", "true".to_string());
        }
        if let Some(sp) = save_path {
            if !sp.trim().is_empty() {
                form = form.text("savepath", sp.trim().to_string());
            }
        }
        if let Some(cat) = category {
            if !cat.trim().is_empty() {
                form = form.text("category", cat.trim().to_string());
            }
        }
        client.post(&endpoint).multipart(form).send()
    };

    let mut resp = send_once()
        .await
        .map_err(|e| friendly_connect_err(&url, e))?;

    if resp.status() == StatusCode::FORBIDDEN {
        login(client, settings).await?;
        resp = send_once()
            .await
            .map_err(|e| friendly_connect_err(&url, e))?;
    }

    if !resp.status().is_success() {
        return Err(format!("Failed to add torrent ({})", resp.status()));
    }
    Ok(())
}

pub async fn add_torrent_bytes_ext(
    client: &reqwest::Client,
    settings: &AppSettings,
    torrent_bytes: Vec<u8>,
    filename: &str,
    save_path: Option<&str>,
    paused: bool,
    sequential: bool,
) -> Result<(), String> {
    let url = base_url(settings);
    let endpoint = format!("{}/api/v2/torrents/add", url);
    let paused_str = if paused { "true" } else { "false" };

    let send_once = || {
        let part = reqwest::multipart::Part::bytes(torrent_bytes.clone())
            .file_name(filename.to_string())
            .mime_str("application/x-bittorrent")
            .unwrap_or_else(|_| reqwest::multipart::Part::bytes(torrent_bytes.clone()));
        let mut form = reqwest::multipart::Form::new()
            .part("torrents", part)
            .text("paused", paused_str.to_string())
            .text("stopped", paused_str.to_string());
        if sequential {
            form = form
                .text("sequentialDownload", "true".to_string())
                .text("firstLastPiecePrio", "true".to_string());
        }
        if let Some(sp) = save_path {
            if !sp.trim().is_empty() {
                form = form.text("savepath", sp.trim().to_string());
            }
        }
        client.post(&endpoint).multipart(form).send()
    };

    let mut resp = send_once()
        .await
        .map_err(|e| friendly_connect_err(&url, e))?;

    if resp.status() == StatusCode::FORBIDDEN {
        login(client, settings).await?;
        resp = send_once()
            .await
            .map_err(|e| friendly_connect_err(&url, e))?;
    }

    if !resp.status().is_success() {
        return Err(format!("Failed to add .torrent file ({})", resp.status()));
    }
    Ok(())
}

#[derive(Debug, Clone, Deserialize)]
pub struct QbtStreamFile {
    #[serde(default)]
    pub name: String,
    #[serde(default)]
    pub size: u64,
    #[serde(default)]
    pub progress: f64,
}

#[derive(Debug, Clone, Deserialize)]
pub struct QbtTorrentProperties {
    #[serde(default)]
    pub save_path: String,
    #[serde(default)]
    pub piece_size: u64,
}

#[derive(Debug, Clone, Deserialize)]
struct QbtTorrentInfoFlags {
    #[serde(default)]
    seq_dl: bool,
    #[serde(default)]
    f_l_piece_prio: bool,
    #[serde(default)]
    dlspeed: u64,
    #[serde(default)]
    state: String,
}

async fn get_authed_json<T: serde::de::DeserializeOwned>(
    client: &reqwest::Client,
    settings: &AppSettings,
    endpoint: &str,
    query: &[(&str, &str)],
) -> Result<T, String> {
    let url = base_url(settings);
    let full = format!("{}{}", url, endpoint);
    let mut resp = client
        .get(&full)
        .query(query)
        .send()
        .await
        .map_err(|e| friendly_connect_err(&url, e))?;
    if resp.status() == StatusCode::FORBIDDEN {
        login(client, settings).await?;
        resp = client
            .get(&full)
            .query(query)
            .send()
            .await
            .map_err(|e| friendly_connect_err(&url, e))?;
    }
    if !resp.status().is_success() {
        return Err(format!("qBittorrent API {} returned {}", endpoint, resp.status()));
    }
    resp.json::<T>().await.map_err(|e| e.to_string())
}

pub async fn get_incomplete_torrent_paths(
    client: &reqwest::Client,
    settings: &AppSettings,
) -> Vec<String> {
    let Ok(list) = get_raw_torrents(client, settings).await else {
        return Vec::new();
    };
    list.into_iter()
        .filter(|t| t.progress < 1.0)
        .filter_map(|t| {
            let p = if !t.content_path.trim().is_empty() {
                t.content_path
            } else {
                t.save_path
            };
            let trimmed = p.trim().trim_end_matches(['\\', '/']).to_lowercase();
            if trimmed.is_empty() { None } else { Some(trimmed) }
        })
        .collect()
}

pub async fn get_torrent_files(
    client: &reqwest::Client,
    settings: &AppSettings,
    hash: &str,
) -> Result<Vec<QbtStreamFile>, String> {
    get_authed_json(client, settings, "/api/v2/torrents/files", &[("hash", hash)]).await
}

pub async fn get_torrent_properties(
    client: &reqwest::Client,
    settings: &AppSettings,
    hash: &str,
) -> Result<QbtTorrentProperties, String> {
    get_authed_json(
        client,
        settings,
        "/api/v2/torrents/properties",
        &[("hash", hash)],
    )
    .await
}

pub async fn get_torrent_piece_states(
    client: &reqwest::Client,
    settings: &AppSettings,
    hash: &str,
) -> Result<Vec<i32>, String> {
    get_authed_json(
        client,
        settings,
        "/api/v2/torrents/pieceStates",
        &[("hash", hash)],
    )
    .await
}

pub async fn get_torrent_basic_state(
    client: &reqwest::Client,
    settings: &AppSettings,
    hash: &str,
) -> Result<(String, u64), String> {
    let list: Vec<QbtTorrentInfoFlags> = get_authed_json(
        client,
        settings,
        "/api/v2/torrents/info",
        &[("hashes", hash)],
    )
    .await?;
    Ok(list
        .into_iter()
        .next()
        .map(|i| (i.state, i.dlspeed))
        .unwrap_or_else(|| ("unknown".to_string(), 0)))
}

pub async fn ensure_sequential_download(
    client: &reqwest::Client,
    settings: &AppSettings,
    hash: &str,
) -> Result<(), String> {
    let list: Vec<QbtTorrentInfoFlags> = get_authed_json(
        client,
        settings,
        "/api/v2/torrents/info",
        &[("hashes", hash)],
    )
    .await?;
    let Some(info) = list.into_iter().next() else {
        return Ok(());
    };
    let url = base_url(settings);
    if !info.seq_dl {
        let _ = client
            .post(format!("{}/api/v2/torrents/toggleSequentialDownload", url))
            .form(&[("hashes", hash)])
            .send()
            .await;
    }
    if !info.f_l_piece_prio {
        let _ = client
            .post(format!("{}/api/v2/torrents/toggleFirstLastPiecePrio", url))
            .form(&[("hashes", hash)])
            .send()
            .await;
    }
    Ok(())
}
