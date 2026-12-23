use crate::db::Database;
use crate::models::{AppSettings, TorrentItem, TorrentMatch};
use crate::parser;
use crate::tmdb;
use crate::torrent_engine::{self, RawTorrent, TorrentFileEntry};
use std::path::Path;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;
use tauri::Emitter;

pub const VIDEO_EXTS: &[&str] = &[
    ".mkv", ".mp4", ".avi", ".mov", ".m4v", ".wmv", ".ts", ".webm", ".flv", ".mpg", ".mpeg",
];

pub const NON_MEDIA_EXTS: &[&str] = &[
    ".exe", ".msi", ".dmg", ".pkg", ".apk", ".deb", ".rpm", ".appimage", ".bat", ".cmd", ".iso",
    ".dll", ".pak", ".nsp", ".xci", ".cia", ".vpk",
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

pub fn parse_torrent_media(name: &str, category: &str, save_path: &str) -> parser::ParsedMedia {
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
    let hint = if matches!(
        cat_lc.as_str(),
        "tv" | "tv shows" | "tv-shows" | "series" | "shows"
    ) || path_lc.contains("\\tv")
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

pub fn classify_non_media_type(name: &str, category: &str) -> &'static str {
    let cat = category.trim().to_lowercase();
    if matches!(cat.as_str(), "games" | "game") {
        return "game";
    }
    if matches!(cat.as_str(), "software" | "apps" | "app" | "programs") {
        return "program";
    }
    let lc = name.to_lowercase();
    let game_tokens = [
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
        "repack",
        ".nsp",
        ".xci",
        ".cia",
        ".vpk",
    ];
    if game_tokens.iter().any(|t| lc.contains(t)) {
        return "game";
    }
    "program"
}

pub fn is_likely_non_media_name(name: &str, category: &str) -> bool {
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

pub fn files_are_media(files: &[TorrentFileEntry]) -> Option<bool> {
    if files.is_empty() {
        return None;
    }

    let mut video_bytes: u64 = 0;
    let mut has_non_media_file = false;
    let mut total_bytes: u64 = 0;

    for f in files {
        total_bytes = total_bytes.saturating_add(f.size);
        let lc = f.name.to_lowercase();
        if VIDEO_EXTS.iter().any(|ext| lc.ends_with(ext)) {
            video_bytes = video_bytes.saturating_add(f.size);
        }
        if NON_MEDIA_EXTS.iter().any(|ext| lc.ends_with(ext)) {
            has_non_media_file = true;
        }
    }

    if total_bytes > 0 && video_bytes < total_bytes / 2 {
        return Some(false);
    }
    if has_non_media_file && video_bytes == 0 {
        return Some(false);
    }
    Some(video_bytes > 0)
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

pub async fn enrich_torrents(
    app: &tauri::AppHandle,
    qbt_client: &reqwest::Client,
    builtin: Option<Arc<crate::builtin_torrent::BuiltinTorrentEngine>>,
    db: &Arc<Database>,
    cache_dir: &Path,
    settings: &AppSettings,
    raw_list: Vec<RawTorrent>,
    matching_flag: &Arc<AtomicBool>,
) -> Result<Vec<TorrentItem>, String> {
    let mut results = Vec::with_capacity(raw_list.len());
    let mut pending_jobs: Vec<PendingMatchJob> = Vec::new();

    for raw in raw_list {
        let parsed = parse_torrent_media(&raw.name, &raw.category, &raw.save_path);
        let cached = db.get_torrent_match(&raw.hash).ok().flatten();

        // Safeguard: never delete Library rows from torrent enrichment—that wipes user
        // watch_status, mood, and episode progress if a torrent path is ever misconfigured.
        // Incomplete files are excluded during Library scans instead (scanner.rs).
        if raw.progress >= 1.0 && !raw.content_path.trim().is_empty() {
            let _ = db.unignore_path_prefix(&raw.content_path);
        }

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
                let _ = db.upsert_torrent_match(&lib_match);
                lib_match
            } else {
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
                    imdb_id: None,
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
                imdb_id: None,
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
            url: None,
        });
    }

    if !pending_jobs.is_empty()
        && matching_flag
            .compare_exchange(false, true, Ordering::SeqCst, Ordering::SeqCst)
            .is_ok()
    {
        let app_handle = app.clone();
        let client_clone = qbt_client.clone();
        let builtin_clone = builtin.clone();
        let db_clone = Arc::clone(db);
        let cache_clone = cache_dir.to_path_buf();
        let settings_clone = settings.clone();
        let flag_clone = Arc::clone(matching_flag);

        tokio::spawn(async move {
            let mut join_set = tokio::task::JoinSet::new();
            for job in pending_jobs {
                let c = client_clone.clone();
                let b = builtin_clone.clone();
                let d = Arc::clone(&db_clone);
                let cd = cache_clone.clone();
                let s = settings_clone.clone();
                join_set.spawn(async move {
                    if let Some((tid, mtype)) = job.backfill_tmdb {
                        if let Ok(m) = tmdb::fetch_torrent_tmdb_match(
                            s.effective_tmdb_api_key(),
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

                    let files_opt =
                        torrent_engine::get_torrent_files(&c, b.as_deref(), &s, &job.hash)
                            .await
                            .ok();
                    let is_media = match files_opt.as_deref().and_then(files_are_media) {
                        Some(v) => v,
                        None => !is_likely_non_media_name(&job.name, &job.category),
                    };

                    if job.reclassify_only {
                        let non_media_type = if !is_media {
                            Some(classify_non_media_type(&job.name, &job.category))
                        } else {
                            None
                        };
                        let _ =
                            d.update_torrent_classification(&job.hash, is_media, non_media_type);
                        return;
                    }

                    if !is_media {
                        let m = TorrentMatch {
                            hash: job.hash,
                            tmdb_id: None,
                            imdb_id: None,
                            media_type: classify_non_media_type(&job.name, &job.category)
                                .to_string(),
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

                    let match_res = if crate::metadata::service::is_tmdb_byok_active(&s) {
                        tmdb::fetch_torrent_tmdb_match(
                            s.effective_tmdb_api_key(),
                            &cd,
                            &job.hash,
                            &job.parsed_title,
                            &job.parsed_media_type,
                            job.parsed_year,
                            job.parsed_resolution.clone(),
                            None,
                        )
                        .await
                    } else {
                        crate::metadata::service::match_torrent_via_cinemeta(
                            &cd,
                            &job.hash,
                            &job.parsed_title,
                            &job.parsed_media_type,
                            job.parsed_year,
                            job.parsed_resolution.clone(),
                        )
                        .await
                    };

                    match match_res {
                        Ok(m) => {
                            let _ = d.upsert_torrent_match(&m);
                        }
                        Err(_) => {
                            let fallback = TorrentMatch {
                                hash: job.hash,
                                tmdb_id: None,
                                imdb_id: None,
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
