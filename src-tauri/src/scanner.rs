use crate::db::Database;
use crate::AppState;
use notify::{RecursiveMode, Watcher};
use crate::models::{ScanProgress, ScanResult};
use crate::parser::{detect_subtitles, is_sample_or_trailer, is_video_file, parse_media_path};
use crate::tmdb;
use chrono::Utc;
use rusqlite::{params, OptionalExtension};
use std::collections::HashSet;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;
use tauri::Emitter;
use walkdir::WalkDir;

fn emit_progress(app: &tauri::AppHandle, stage: &str, message: String, current: usize, total: usize) {
    let _ = app.emit(
        "scan-progress",
        ScanProgress {
            stage: stage.to_string(),
            message,
            current,
            total,
        },
    );
}

#[cfg(windows)]
pub fn get_video_duration_secs(path: &Path) -> Option<i64> {
    use std::os::windows::ffi::OsStrExt;
    use windows::core::{GUID, PCWSTR};
    use windows::Win32::System::Com::{
        CoInitializeEx, CoUninitialize, COINIT_APARTMENTTHREADED,
    };
    use windows::Win32::UI::Shell::PropertiesSystem::PROPERTYKEY;
    use windows::Win32::UI::Shell::{IShellItem2, SHCreateItemFromParsingName};

    const PKEY_MEDIA_DURATION: PROPERTYKEY = PROPERTYKEY {
        fmtid: GUID::from_u128(0x64440490_4c8b_11d1_8b70_080036b11a03),
        pid: 3,
    };

    if !path.is_file() {
        return None;
    }

    let wide: Vec<u16> = path
        .as_os_str()
        .encode_wide()
        .chain(std::iter::once(0))
        .collect();

    unsafe {
        let hr = CoInitializeEx(None, COINIT_APARTMENTTHREADED);
        let should_uninit = hr.is_ok();
        let result = (|| -> Option<i64> {
            let item: IShellItem2 =
                SHCreateItemFromParsingName(PCWSTR(wide.as_ptr()), None).ok()?;
            let duration_100ns = item.GetUInt64(&PKEY_MEDIA_DURATION).ok()?;
            let secs = (duration_100ns / 10_000_000) as i64;
            if secs > 0 {
                Some(secs)
            } else {
                None
            }
        })();
        if should_uninit {
            CoUninitialize();
        }
        result
    }
}

#[cfg(not(windows))]
pub fn get_video_duration_secs(_path: &Path) -> Option<i64> {
    None
}

fn is_ignored_dir(name: &str) -> bool {
    matches!(
        name.to_lowercase().as_str(),
        "$recycle.bin" | "system volume information" | ".git" | "node_modules" | "__macosx"
    )
}

async fn enrich_media_item_with_fallback(
    db: &Database,
    cache_dir: &Path,
    settings: &crate::models::AppSettings,
    item_id: i64,
    title: &str,
    year: Option<i32>,
    media_type: &str,
) -> bool {
    if db.is_manual_metadata(item_id) {
        return false;
    }
    if crate::metadata::service::is_tmdb_byok_active(settings) {
        return tmdb::enrich_media_item(
            db,
            cache_dir,
            settings.effective_tmdb_api_key(),
            item_id,
            title,
            year,
            media_type,
        )
        .await
        .is_ok();
    }
    let Ok(candidates) = crate::metadata::cinemeta::search(
        crate::metadata::cinemeta::CINEMETA_BASE,
        media_type,
        title,
        year,
    )
    .await
    else {
        return false;
    };
    let Some(best) = candidates.into_iter().next() else {
        return false;
    };
    let Some(imdb_id) = best.imdb_id else {
        return false;
    };
    let Ok(detail) = crate::metadata::cinemeta::fetch_meta(
        crate::metadata::cinemeta::CINEMETA_BASE,
        media_type,
        &imdb_id,
    )
    .await
    else {
        return false;
    };
    crate::metadata::service::apply_detail_to_media_item(db, cache_dir, item_id, &detail)
        .await
        .is_ok()
}

pub async fn scan_all_folders(
    app: &tauri::AppHandle,
    db: &Arc<Database>,
    cache_dir: &Path,
    media_filter: Option<&str>,
    cancel_requested: &Arc<AtomicBool>,
    incomplete_qbt_paths: Vec<String>,
) -> Result<ScanResult, String> {
    let all_folders = db.list_folders()?;
    let watched_roots_lc: std::collections::HashSet<String> = all_folders
        .iter()
        .map(|f| f.path.trim().trim_end_matches(['\\', '/']).to_lowercase())
        .collect();
    // Never allow a watched folder root to block scanning the entire library
    let incomplete_qbt_paths: Vec<String> = incomplete_qbt_paths
        .into_iter()
        .filter(|p| {
            let norm = p.trim().trim_end_matches(['\\', '/']).to_lowercase();
            !norm.is_empty() && !watched_roots_lc.contains(&norm)
        })
        .collect();
    let folders: Vec<_> = all_folders
        .into_iter()
        .filter(|f| match media_filter {
            Some(mf) if mf == "movie" || mf == "tv" => f.media_hint == mf || f.media_hint == "auto",
            _ => true,
        })
        .collect();
    let settings = db.get_settings()?;

    emit_progress(app, "scanning", "Scanning watched folders...".to_string(), 0, 0);

    let app_clone = app.clone();
    let db_clone = Arc::clone(db);
    let cancel_clone = Arc::clone(cancel_requested);

    let (files_found, new_files, removed_files, items_to_enrich, cancelled) =
        tokio::task::spawn_blocking(move || -> Result<_, String> {
            let mut files_found = 0usize;
            let mut entries_checked = 0usize;
            let mut new_files = 0usize;
            let mut scanned_folder_ids = Vec::<i64>::new();
            let mut seen_paths = HashSet::<String>::new();
            let mut items_to_enrich = Vec::<(i64, String, Option<i32>, String)>::new();

            for folder in &folders {
                let root = Path::new(&folder.path);
                if !root.exists() {
                    continue;
                }
                scanned_folder_ids.push(folder.id);

                let walker = WalkDir::new(root).into_iter().filter_entry(|e| {
                    if e.file_type().is_dir() {
                        if let Some(name) = e.file_name().to_str() {
                            return !is_ignored_dir(name);
                        }
                    }
                    true
                });

                for entry in walker.flatten() {
                    if cancel_clone.load(Ordering::SeqCst) {
                        return Ok((files_found, new_files, 0, items_to_enrich, true));
                    }

                    entries_checked += 1;
                    if entries_checked % 150 == 0 {
                        emit_progress(
                            &app_clone,
                            "scanning",
                            format!(
                                "Scanning... ({} items checked, {} videos found)",
                                entries_checked, files_found
                            ),
                            files_found,
                            0,
                        );
                    }

                    let path = entry.path();
                    if !path.is_file() || !is_video_file(path) {
                        continue;
                    }
                    let size = entry.metadata().map(|m| m.len()).unwrap_or(0);
                    if is_sample_or_trailer(path, size) {
                        continue;
                    }

                    let path_str = path.to_string_lossy().to_string();
                    let path_lc = path_str.to_lowercase();
                    if incomplete_qbt_paths.iter().any(|inc| {
                        path_lc == *inc
                            || path_lc.starts_with(&format!("{}\\", inc))
                            || path_lc.starts_with(&format!("{}/", inc))
                    }) {
                        continue;
                    }
                    if db_clone.is_path_ignored(&path_str) {
                        continue;
                    }
                    seen_paths.insert(path_str.clone());
                    files_found += 1;

                    let parsed = parse_media_path(path, root, &folder.media_hint);
                    let file_name = path
                        .file_name()
                        .and_then(|n| n.to_str())
                        .unwrap_or("video")
                        .to_string();

                    if files_found == 1 || files_found % 10 == 0 {
                        emit_progress(
                            &app_clone,
                            "scanning",
                            format!("Found {} video files...", files_found),
                            files_found,
                            0,
                        );
                    }

                    let (inserted, item_id, needs_tmdb) = upsert_scanned_file(
                        &db_clone,
                        folder.id,
                        &path_str,
                        &file_name,
                        size as i64,
                        &parsed.title,
                        parsed.year,
                        &parsed.media_type,
                        parsed.season,
                        parsed.episode,
                        parsed.resolution.as_deref(),
                        path,
                    )?;

                    if inserted {
                        new_files += 1;
                    }
                    if inserted && needs_tmdb {
                        items_to_enrich.push((item_id, parsed.title, parsed.year, parsed.media_type));
                    }
                }
            }

            let removed_files = prune_missing_files(
                &db_clone,
                &scanned_folder_ids,
                &seen_paths,
                &incomplete_qbt_paths,
            )?;
            Ok((files_found, new_files, removed_files, items_to_enrich, false))
        })
        .await
        .map_err(|e| format!("Scan task failed: {}", e))??;

    if cancelled {
        emit_progress(app, "done", "Scan cancelled.".to_string(), 0, 0);
        return Ok(ScanResult {
            files_found,
            new_files,
            removed_files: 0,
            tmdb_matched: 0,
        });
    }

    // Notify UI to refresh immediately with newly discovered files before TMDB enrichment
    emit_progress(
        app,
        "matching",
        format!("Found {} video files. Preparing TMDB match...", files_found),
        0,
        items_to_enrich.len(),
    );

    // Deduplicate items_to_enrich by item_id (already-matched items are skipped)
    let mut unique_items = Vec::new();
    let mut seen_ids = HashSet::new();
    for entry in items_to_enrich {
        if seen_ids.insert(entry.0) {
            unique_items.push(entry);
        }
    }

    let total_to_match = unique_items.len();
    let mut tmdb_matched = 0usize;

    if total_to_match > 0 {
        for (idx, (item_id, title, year, media_type)) in unique_items.into_iter().enumerate() {
            if cancel_requested.load(Ordering::SeqCst) {
                emit_progress(
                    app,
                    "done",
                    format!(
                        "Cancelled ({} matched so far)",
                        tmdb_matched
                    ),
                    idx,
                    total_to_match,
                );
                return Ok(ScanResult {
                    files_found,
                    new_files,
                    removed_files,
                    tmdb_matched,
                });
            }
            emit_progress(
                app,
                "matching",
                format!("Matching metadata ({}/{}): {}", idx + 1, total_to_match, title),
                idx + 1,
                total_to_match,
            );

            if enrich_media_item_with_fallback(
                db,
                cache_dir,
                &settings,
                item_id,
                &title,
                year,
                &media_type,
            )
            .await
            {
                tmdb_matched += 1;
            }
            // Gentle pacing to avoid TMDB rate limits on large libraries
            tokio::time::sleep(std::time::Duration::from_millis(80)).await;
        }
    }

    let result = ScanResult {
        files_found,
        new_files,
        removed_files,
        tmdb_matched,
    };

    emit_progress(
        app,
        "done",
        format!(
            "Done: {} files ({} new, {} matched on TMDB)",
            files_found, new_files, tmdb_matched
        ),
        total_to_match,
        total_to_match,
    );

    Ok(result)
}

pub async fn rematch_unmatched(
    app: &tauri::AppHandle,
    db: &Database,
    cache_dir: &Path,
    cancel_requested: &AtomicBool,
) -> Result<ScanResult, String> {
    let settings = db.get_settings()?;

    let targets: Vec<(i64, String, String, String)> = {
        let conn = db.conn.lock().map_err(|e| e.to_string())?;
        let mut stmt = conn
            .prepare(
                "SELECT m.id, mf.file_path, COALESCE(wf.path, ''), COALESCE(wf.media_hint, m.media_type)
                 FROM media_items m
                 JOIN media_files mf ON mf.media_item_id = m.id
                 LEFT JOIN watched_folders wf ON wf.id = mf.folder_id
                 WHERE m.tmdb_id IS NULL
                   AND COALESCE(m.auto_match_disabled, 0) = 0
                   AND COALESCE(m.metadata_source, 'auto') != 'manual'
                 GROUP BY m.id",
            )
            .map_err(|e| e.to_string())?;
        let rows = stmt
            .query_map([], |r| {
                Ok((
                    r.get::<_, i64>(0)?,
                    r.get::<_, String>(1)?,
                    r.get::<_, String>(2)?,
                    r.get::<_, String>(3)?,
                ))
            })
            .map_err(|e| e.to_string())?;
        let mut out = Vec::new();
        for r in rows {
            out.push(r.map_err(|e| e.to_string())?);
        }
        out
    };

    let total = targets.len();
    let mut tmdb_matched = 0usize;

    for (idx, (item_id, file_path, root_path, hint)) in targets.into_iter().enumerate() {
        if cancel_requested.load(Ordering::SeqCst) {
            emit_progress(
                app,
                "done",
                format!("Cancelled ({} matched)", tmdb_matched),
                idx,
                total,
            );
            return Ok(ScanResult {
                files_found: total,
                new_files: 0,
                removed_files: 0,
                tmdb_matched,
            });
        }

        let parsed = parse_media_path(Path::new(&file_path), Path::new(&root_path), &hint);

        emit_progress(
            app,
            "matching",
            format!("Re-matching ({}/{}): {}", idx + 1, total, parsed.title),
            idx + 1,
            total,
        );

        // Update parsed title/year/type before TMDB lookup
        if let Ok(conn) = db.conn.lock() {
            let _ = conn.execute(
                "UPDATE media_items SET title = ?1, year = ?2, media_type = ?3 WHERE id = ?4",
                params![parsed.title, parsed.year, parsed.media_type, item_id],
            );
        }

        if enrich_media_item_with_fallback(
            db,
            cache_dir,
            &settings,
            item_id,
            &parsed.title,
            parsed.year,
            &parsed.media_type,
        )
        .await
        {
            tmdb_matched += 1;
        }

        tokio::time::sleep(std::time::Duration::from_millis(80)).await;
    }

    emit_progress(
        app,
        "done",
        format!("Re-matched {} of {} unmatched items", tmdb_matched, total),
        total,
        total,
    );

    Ok(ScanResult {
        files_found: total,
        new_files: 0,
        removed_files: 0,
        tmdb_matched,
    })
}

pub async fn rematch_items(
    app: &tauri::AppHandle,
    db: &Database,
    cache_dir: &Path,
    media_ids: &[i64],
    cancel_requested: &AtomicBool,
) -> Result<ScanResult, String> {
    let settings = db.get_settings()?;

    let targets: Vec<(i64, String, String, String)> = {
        let conn = db.conn.lock().map_err(|e| e.to_string())?;
        let mut out = Vec::new();
        for &mid in media_ids {
            let row: Option<(i64, String, String, String)> = conn
                .query_row(
                    "SELECT m.id, mf.file_path, COALESCE(wf.path, ''), COALESCE(wf.media_hint, m.media_type)
                     FROM media_items m
                     JOIN media_files mf ON mf.media_item_id = m.id
                     LEFT JOIN watched_folders wf ON wf.id = mf.folder_id
                     WHERE m.id = ?1
                       AND COALESCE(m.metadata_source, 'auto') != 'manual'
                     LIMIT 1",
                    params![mid],
                    |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?)),
                )
                .optional()
                .map_err(|e| e.to_string())?;
            if let Some(t) = row {
                out.push(t);
            }
        }
        out
    };

    let total = targets.len();
    let mut tmdb_matched = 0usize;

    for (idx, (item_id, file_path, root_path, hint)) in targets.into_iter().enumerate() {
        if cancel_requested.load(Ordering::SeqCst) {
            emit_progress(
                app,
                "done",
                format!("Cancelled ({} matched)", tmdb_matched),
                idx,
                total,
            );
            return Ok(ScanResult {
                files_found: total,
                new_files: 0,
                removed_files: 0,
                tmdb_matched,
            });
        }

        let parsed = parse_media_path(Path::new(&file_path), Path::new(&root_path), &hint);

        emit_progress(
            app,
            "matching",
            format!("Re-matching ({}/{}): {}", idx + 1, total, parsed.title),
            idx + 1,
            total,
        );

        if let Ok(conn) = db.conn.lock() {
            let _ = conn.execute(
                "UPDATE media_items SET tmdb_id = NULL, title = ?1, year = ?2, media_type = ?3 WHERE id = ?4",
                params![parsed.title, parsed.year, parsed.media_type, item_id],
            );
        }

        if enrich_media_item_with_fallback(
            db,
            cache_dir,
            &settings,
            item_id,
            &parsed.title,
            parsed.year,
            &parsed.media_type,
        )
        .await
        {
            tmdb_matched += 1;
        }

        tokio::time::sleep(std::time::Duration::from_millis(80)).await;
    }

    emit_progress(
        app,
        "done",
        format!("Re-matched {} of {} selected items", tmdb_matched, total),
        total,
        total,
    );

    Ok(ScanResult {
        files_found: total,
        new_files: 0,
        removed_files: 0,
        tmdb_matched,
    })
}

pub async fn import_folder_as_title(
    db: &Arc<Database>,
    cache_dir: &Path,
    folder_path: &str,
    media_type: &str,
    title_or_tmdb: &str,
    year: Option<i32>,
) -> Result<i64, String> {
    let root = Path::new(folder_path);
    if !root.exists() || !root.is_dir() {
        return Err("Selected folder does not exist.".to_string());
    }

    let settings = db.get_settings()?;

    // Link to an existing watched source folder if it's inside one, otherwise keep folder_id = None
    // so this specific folder is NOT added as a watched source.
    let existing_folders = db.list_folders()?;
    let folder_id: Option<i64> = existing_folders
        .iter()
        .find(|f| root.starts_with(Path::new(&f.path)))
        .map(|f| f.id);

    // Collect all video files in this folder (only skip explicit sample/trailer names)
    let mut video_files = Vec::new();
    for entry in WalkDir::new(root).into_iter().flatten() {
        let p = entry.path();
        if !p.is_file() || !is_video_file(p) {
            continue;
        }
        let stem_lc = p
            .file_stem()
            .and_then(|s| s.to_str())
            .unwrap_or("")
            .to_lowercase();
        if stem_lc == "sample"
            || stem_lc.ends_with("-sample")
            || stem_lc.ends_with(".sample")
            || stem_lc.contains("trailer")
        {
            continue;
        }
        let size = entry.metadata().map(|m| m.len()).unwrap_or(0);
        video_files.push((p.to_path_buf(), size as i64));
    }

    if video_files.is_empty() {
        return Err("No video files found in that folder.".to_string());
    }

    let trimmed_input = title_or_tmdb.trim();
    let direct_tmdb_id: Option<i64> = if let Ok(id) = trimmed_input.parse::<i64>() {
        Some(id)
    } else if trimmed_input.contains("themoviedb.org/") {
        trimmed_input
            .split('/')
            .find_map(|seg| seg.split('-').next()?.parse::<i64>().ok())
    } else {
        None
    };

    let display_title = if direct_tmdb_id.is_some() || trimmed_input.is_empty() {
        root.file_name()
            .and_then(|n| n.to_str())
            .unwrap_or("Untitled")
            .to_string()
    } else {
        trimmed_input.to_string()
    };

    let now = Utc::now().to_rfc3339();
    let (item_id, already_matched): (i64, bool) = {
        let conn = db.conn.lock().map_err(|e| e.to_string())?;

        // Reuse existing media_item if one matches by TMDB ID or by (title, media_type)
        let existing_by_tmdb: Option<i64> = match direct_tmdb_id {
            Some(tid) => conn
                .query_row(
                    "SELECT id FROM media_items WHERE tmdb_id = ?1 AND media_type = ?2 LIMIT 1",
                    params![tid, media_type],
                    |r| r.get(0),
                )
                .optional()
                .map_err(|e| e.to_string())?,
            None => None,
        };

        let existing_by_title: Option<(i64, bool)> = if existing_by_tmdb.is_none() {
            conn.query_row(
                "SELECT id, tmdb_id IS NOT NULL FROM media_items WHERE LOWER(title) = LOWER(?1) AND media_type = ?2 LIMIT 1",
                params![display_title, media_type],
                |r| Ok((r.get(0)?, r.get(1)?)),
            )
            .optional()
            .map_err(|e| e.to_string())?
        } else {
            None
        };

        let (mid, matched) = if let Some(eid) = existing_by_tmdb {
            (eid, true)
        } else if let Some((eid, has_tmdb)) = existing_by_title {
            (eid, has_tmdb)
        } else {
            conn.execute(
                "INSERT INTO media_items (media_type, title, year, added_at) VALUES (?1, ?2, ?3, ?4)",
                params![media_type, display_title, year, now],
            )
            .map_err(|e| e.to_string())?;
            (conn.last_insert_rowid(), false)
        };

        for (p, size) in &video_files {
            let path_str = p.to_string_lossy().to_string();
            let file_name = p
                .file_name()
                .and_then(|n| n.to_str())
                .unwrap_or("video")
                .to_string();
            let parsed = parse_media_path(p, root, media_type);
            let has_subs = detect_subtitles(p);

            // Ensure explicitly imported files are not blocked by ignored_paths
            let _ = conn.execute(
                "DELETE FROM ignored_paths WHERE file_path = ?1",
                params![path_str],
            );

            // Insert new files or move existing ones to this item
            conn.execute(
                "INSERT INTO media_files (media_item_id, folder_id, file_path, file_name, file_size, season, episode, resolution, has_subtitles, added_at)
                 VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10)
                 ON CONFLICT(file_path) DO UPDATE SET
                    media_item_id = excluded.media_item_id,
                    season = COALESCE(excluded.season, media_files.season),
                    episode = COALESCE(excluded.episode, media_files.episode),
                    resolution = COALESCE(excluded.resolution, media_files.resolution),
                    has_subtitles = excluded.has_subtitles",
                params![
                    mid,
                    folder_id,
                    path_str,
                    file_name,
                    size,
                    if media_type == "tv" { parsed.season } else { None },
                    if media_type == "tv" { parsed.episode } else { None },
                    parsed.resolution,
                    if has_subs { 1 } else { 0 },
                    now
                ],
            )
            .map_err(|e| e.to_string())?;
        }

        // Only prune completely untracked orphaned items left behind after moving files
        crate::db::prune_untracked_orphans(&conn)?;

        (mid, matched)
    };

    if !already_matched && !db.is_manual_metadata(item_id) {
        if let Some(tid) = direct_tmdb_id {
            if crate::metadata::service::is_tmdb_byok_active(&settings) {
                let _ = tmdb::apply_tmdb_match(
                    db,
                    cache_dir,
                    settings.effective_tmdb_api_key(),
                    item_id,
                    tid,
                    media_type,
                )
                .await;
            } else {
                let _ = enrich_media_item_with_fallback(
                    db,
                    cache_dir,
                    &settings,
                    item_id,
                    &display_title,
                    year,
                    media_type,
                )
                .await;
            }
        } else {
            let _ = enrich_media_item_with_fallback(
                db,
                cache_dir,
                &settings,
                item_id,
                &display_title,
                year,
                media_type,
            )
            .await;
        }
    }

    Ok(item_id)
}

#[allow(clippy::too_many_arguments)]
fn upsert_scanned_file(
    db: &Database,
    folder_id: i64,
    file_path: &str,
    file_name: &str,
    file_size: i64,
    title: &str,
    year: Option<i32>,
    media_type: &str,
    season: Option<i32>,
    episode: Option<i32>,
    resolution: Option<&str>,
    raw_path: &Path,
) -> Result<(bool, i64, bool), String> {
    let conn = db.conn.lock().map_err(|e| e.to_string())?;
    let existing: Option<(i64, i64, i64)> = conn
        .query_row(
            "SELECT id, media_item_id, file_size FROM media_files WHERE file_path = ?1",
            params![file_path],
            |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
        )
        .optional()
        .map_err(|e| e.to_string())?;

    if let Some((fid, mid, prev_size)) = existing {
        // Fast path: skip subtitle disk scan if file size hasn't changed
        if prev_size != file_size {
            let has_subs = detect_subtitles(raw_path);
            conn.execute(
                "UPDATE media_files SET file_size = ?1, resolution = COALESCE(?2, resolution), has_subtitles = ?3 WHERE id = ?4",
                params![file_size, resolution, if has_subs { 1 } else { 0 }, fid],
            )
            .map_err(|e| e.to_string())?;
        }

        let has_tmdb: bool = conn
            .query_row(
                "SELECT tmdb_id IS NOT NULL FROM media_items WHERE id = ?1",
                params![mid],
                |r| r.get(0),
            )
            .unwrap_or(false);

        return Ok((false, mid, !has_tmdb));
    }

    // Check if this exact file (same file_name and file_size) was moved from a path that no longer exists
    let mut move_stmt = conn
        .prepare("SELECT id, media_item_id, file_path FROM media_files WHERE file_name = ?1 AND file_size = ?2")
        .map_err(|e| e.to_string())?;
    let move_candidates: Vec<(i64, i64, String)> = move_stmt
        .query_map(params![file_name, file_size], |r| {
            Ok((r.get(0)?, r.get(1)?, r.get(2)?))
        })
        .map_err(|e| e.to_string())?
        .filter_map(|r| r.ok())
        .collect();
    drop(move_stmt);

    if let Some((fid, mid, _)) = move_candidates
        .into_iter()
        .find(|(_, _, old_path)| !Path::new(old_path).exists())
    {
        let has_subs = detect_subtitles(raw_path);
        conn.execute(
            "UPDATE media_files SET file_path = ?1, folder_id = ?2, has_subtitles = ?3 WHERE id = ?4",
            params![file_path, folder_id, if has_subs { 1 } else { 0 }, fid],
        )
        .map_err(|e| e.to_string())?;

        let has_tmdb: bool = conn
            .query_row(
                "SELECT tmdb_id IS NOT NULL FROM media_items WHERE id = ?1",
                params![mid],
                |r| r.get(0),
            )
            .unwrap_or(false);

        return Ok((false, mid, !has_tmdb));
    }

    let has_subtitles = detect_subtitles(raw_path);
    let duration_secs = get_video_duration_secs(raw_path);
    let now = Utc::now().to_rfc3339();

    let existing_item: Option<(i64, bool)> = conn
        .query_row(
            "SELECT id, tmdb_id IS NOT NULL FROM media_items WHERE LOWER(title) = LOWER(?1) AND media_type = ?2 LIMIT 1",
            params![title, media_type],
            |r| Ok((r.get(0)?, r.get(1)?)),
        )
        .optional()
        .map_err(|e| e.to_string())?;

    let (media_item_id, needs_tmdb) = match existing_item {
        Some((id, has_tmdb)) => (id, !has_tmdb),
        None => {
            conn.execute(
                "INSERT INTO media_items (media_type, title, year, added_at) VALUES (?1, ?2, ?3, ?4)",
                params![media_type, title, year, now],
            )
            .map_err(|e| e.to_string())?;
            (conn.last_insert_rowid(), true)
        }
    };

    conn.execute(
        "INSERT INTO media_files (media_item_id, folder_id, file_path, file_name, file_size, season, episode, resolution, duration_secs, has_subtitles, added_at)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11)",
        params![
            media_item_id,
            folder_id,
            file_path,
            file_name,
            file_size,
            season,
            episode,
            resolution,
            duration_secs,
            if has_subtitles { 1 } else { 0 },
            now
        ],
    )
    .map_err(|e| e.to_string())?;

    Ok((true, media_item_id, needs_tmdb))
}

fn prune_missing_files(
    db: &Database,
    scanned_folder_ids: &[i64],
    seen_paths: &HashSet<String>,
    incomplete_qbt_paths: &[String],
) -> Result<usize, String> {
    if scanned_folder_ids.is_empty() {
        return Ok(0);
    }
    let conn = db.conn.lock().map_err(|e| e.to_string())?;
    let mut stmt = conn
        .prepare("SELECT id, folder_id, file_path FROM media_files")
        .map_err(|e| e.to_string())?;
    let rows = stmt
        .query_map([], |r| {
            Ok((
                r.get::<_, i64>(0)?,
                r.get::<_, Option<i64>>(1)?,
                r.get::<_, String>(2)?,
            ))
        })
        .map_err(|e| e.to_string())?;

    let mut to_delete = Vec::new();
    for r in rows {
        let (id, folder_id, path) = r.map_err(|e| e.to_string())?;
        if let Some(fid) = folder_id {
            if scanned_folder_ids.contains(&fid) && !seen_paths.contains(&path) {
                let path_lc = path.to_lowercase();
                let is_incomplete = incomplete_qbt_paths.iter().any(|inc| {
                    path_lc == *inc
                        || path_lc.starts_with(&format!("{}\\", inc))
                        || path_lc.starts_with(&format!("{}/", inc))
                });
                if is_incomplete || !PathBuf::from(&path).exists() {
                    to_delete.push(id);
                }
            }
        }
    }
    drop(stmt);

    let count = to_delete.len();
    for id in to_delete {
        conn.execute("DELETE FROM media_files WHERE id = ?1", params![id])
            .map_err(|e| e.to_string())?;
    }
    if count > 0 {
        crate::db::prune_untracked_orphans(&conn)?;
    }
    Ok(count)
}

pub(crate) fn refresh_watchers(app: &tauri::AppHandle, state: &AppState) -> Result<(), String> {
    let folders = state.db.list_folders()?;
    let handle = app.clone();

    let mut watcher = notify::recommended_watcher(move |res: notify::Result<notify::Event>| {
        if let Ok(event) = res {
            use notify::{event::ModifyKind, EventKind};
            if matches!(
                event.kind,
                EventKind::Create(_)
                    | EventKind::Remove(_)
                    | EventKind::Modify(ModifyKind::Name(_))
            ) {
                // Ignore non-video files (e.g. poster.ico, poster.jpg, desktop.ini, .srt, .!qB)
                // and ignore bare directory creation (e.g. qBittorrent creating a new download folder);
                // include directory removals/renames and video file creations/renames.
                let is_create = matches!(event.kind, EventKind::Create(_));
                let relevant = event.paths.iter().any(|p| {
                    let ext_lc = p
                        .extension()
                        .and_then(|e| e.to_str())
                        .map(|s| s.to_lowercase())
                        .unwrap_or_default();
                    if ext_lc == "!qb" || ext_lc == "part" || ext_lc == "parts" {
                        return false;
                    }
                    if is_create {
                        is_video_file(p)
                    } else {
                        is_video_file(p) || p.is_dir() || p.extension().is_none()
                    }
                });
                if relevant {
                    let _ = handle.emit("library-fs-changed", ());
                }
            }
        }
    })
    .map_err(|e| e.to_string())?;

    for f in folders {
        let p = PathBuf::from(&f.path);
        if p.exists() {
            let _ = watcher.watch(&p, RecursiveMode::Recursive);
        }
    }

    let mut guard = state.watcher.lock().map_err(|e| e.to_string())?;
    *guard = Some(watcher);
    Ok(())
}
