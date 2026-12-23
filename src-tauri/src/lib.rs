mod builtin_torrent;
mod db;
mod direct_download;
mod folder_icon;
mod gemini;
mod metadata;
mod models;
mod parser;
mod player;
mod profiles;
mod scanner;
mod stream;
mod stremio;
mod subtitles;
mod tmdb;
mod torrent_engine;
mod torrent_enrichment;
mod torznab;

use db::Database;
use models::{
    AiChatMessage, AiChatResponse, AppSettings, DiscoverResponse, FilterOptions, MediaDetail,
    MediaItem, MediaQuery, ScanProgress, ScanResult, StreamBufferStatus, StreamSession,
    SubtitleOption, TmdbPeopleResponse, TmdbPersonProfile, TmdbPosterOption, TmdbSearchCandidate, TmdbTitleDetail,
    TmdbTvEpisode, TmdbTvSeason, TorrentItem, UnifiedTorrentOption, WantToDownloadItem,
    WatchedFolder,
};
use notify::{RecommendedWatcher, RecursiveMode, Watcher};
use std::path::{Path, PathBuf};
use std::process::Command;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, LazyLock, Mutex};
use tauri::{Emitter, Manager, State};

static SHARED_HTTP_CLIENT: LazyLock<reqwest::Client> = LazyLock::new(|| {
    reqwest::Client::builder()
        .connect_timeout(std::time::Duration::from_secs(8))
        .timeout(std::time::Duration::from_secs(25))
        .pool_max_idle_per_host(8)
        .build()
        .expect("failed to build shared reqwest client")
});

pub fn shared_http_client() -> &'static reqwest::Client {
    &SHARED_HTTP_CLIENT
}

/// Builds an ordered, deduplicated list of mirror base URLs from a user-configured
/// string (supporting comma-, semicolon-, or whitespace-separated URLs) followed by
/// built-in fallback mirrors.
pub fn build_mirror_candidates(configured: &str, defaults: &[&str]) -> Vec<String> {
    let mut mirrors: Vec<String> = Vec::new();
    let mut seen: Vec<String> = Vec::new();

    let mut push_unique = |raw: &str| {
        let normalized = raw.trim().trim_end_matches('/');
        if normalized.is_empty() {
            return;
        }
        let key = normalized.to_ascii_lowercase();
        if !seen.contains(&key) {
            seen.push(key);
            mirrors.push(normalized.to_string());
        }
    };

    for part in configured.split(|c: char| c == ',' || c == ';' || c.is_whitespace()) {
        push_unique(part);
    }
    for default_url in defaults {
        push_unique(default_url);
    }

    mirrors
}

pub struct AppState {
    pub db: Arc<Database>,
    pub data_dir: PathBuf,
    pub cache_dir: PathBuf,
    pub started_at: std::time::Instant,
    pub watcher: Mutex<Option<RecommendedWatcher>>,
    pub is_scanning: AtomicBool,
    pub cancel_requested: Arc<AtomicBool>,
    pub ai_cancel: Arc<tokio::sync::Notify>,
    pub qbt_client: reqwest::Client,
    pub builtin_torrent: Arc<builtin_torrent::BuiltinTorrentEngine>,
    pub qbt_matching: Arc<AtomicBool>,
    pub qbt_search_sem: Arc<tokio::sync::Semaphore>,
    pub stream_port: u16,
    pub pending_external: Mutex<Vec<String>>,
    pub is_quitting: AtomicBool,
    pub direct_downloads: Arc<direct_download::DirectDownloadManager>,
}

struct ScanGuard<'a>(&'a AtomicBool);

impl Drop for ScanGuard<'_> {
    fn drop(&mut self) {
        self.0.store(false, Ordering::SeqCst);
    }
}

impl AppState {
    fn try_acquire_scan(&self) -> Result<ScanGuard<'_>, String> {
        if self
            .is_scanning
            .compare_exchange(false, true, Ordering::SeqCst, Ordering::SeqCst)
            .is_err()
        {
            return Err("A library scan is already in progress.".to_string());
        }
        self.cancel_requested.store(false, Ordering::SeqCst);
        Ok(ScanGuard(&self.is_scanning))
    }
}

#[tauri::command]
fn list_profiles(state: State<AppState>) -> Result<profiles::ProfilesManifest, String> {
    profiles::load_profiles(&state.data_dir)
}

fn switch_profile_inner(
    app: &tauri::AppHandle,
    state: &AppState,
    profile_id: &str,
) -> Result<profiles::ProfilesManifest, String> {
    let mut manifest = profiles::load_profiles(&state.data_dir)?;
    if !manifest.profiles.iter().any(|p| p.id == profile_id) {
        return Err(format!("Profile '{}' not found", profile_id));
    }
    if manifest.active_profile_id == profile_id {
        return Ok(manifest);
    }

    if let Ok(mut guard) = state.watcher.lock() {
        *guard = None;
    }

    let target_db = profiles::profile_db_path(&state.data_dir, profile_id);
    state.db.swap_db(target_db)?;

    manifest.active_profile_id = profile_id.to_string();
    profiles::save_profiles(&state.data_dir, &manifest)?;

    if let Ok(settings) = state.db.get_settings() {
        let (dl, ul) = settings.active_speed_limits();
        state.builtin_torrent.set_speed_limits(dl, ul);
    }
    let _ = refresh_watchers(app, state);
    Ok(manifest)
}

#[tauri::command]
fn create_profile(
    app: tauri::AppHandle,
    state: State<AppState>,
    name: String,
    copy_current: bool,
    switch_to: bool,
) -> Result<profiles::ProfilesManifest, String> {
    let trimmed = name.trim();
    if trimmed.is_empty() {
        return Err("Profile name cannot be empty".to_string());
    }

    let mut manifest = profiles::load_profiles(&state.data_dir)?;
    let id = profiles::slugify_profile_id(trimmed, &manifest.profiles);
    let new_dir = profiles::profile_dir(&state.data_dir, &id);
    std::fs::create_dir_all(&new_dir).map_err(|e| e.to_string())?;
    let new_db = profiles::profile_db_path(&state.data_dir, &id);

    if copy_current {
        let _ = state.db.checkpoint();
        let current_db = profiles::profile_db_path(&state.data_dir, &manifest.active_profile_id);
        if current_db.exists() {
            std::fs::copy(&current_db, &new_db).map_err(|e| e.to_string())?;
        }
    } else {
        let _ = Database::init_with_shared_keys(
            new_db,
            Some(profiles::shared_keys_path(&state.data_dir)),
        )?;
    }

    manifest.profiles.push(profiles::ProfileInfo {
        id: id.clone(),
        name: trimmed.to_string(),
        created_at: chrono::Utc::now().to_rfc3339(),
    });
    profiles::save_profiles(&state.data_dir, &manifest)?;

    if switch_to {
        switch_profile_inner(&app, &state, &id)
    } else {
        Ok(manifest)
    }
}

#[tauri::command]
fn rename_profile(
    state: State<AppState>,
    id: String,
    name: String,
) -> Result<profiles::ProfilesManifest, String> {
    let trimmed = name.trim();
    if trimmed.is_empty() {
        return Err("Profile name cannot be empty".to_string());
    }
    let mut manifest = profiles::load_profiles(&state.data_dir)?;
    let found = manifest
        .profiles
        .iter_mut()
        .find(|p| p.id == id)
        .ok_or_else(|| format!("Profile '{}' not found", id))?;
    found.name = trimmed.to_string();
    profiles::save_profiles(&state.data_dir, &manifest)?;
    Ok(manifest)
}

#[tauri::command]
fn switch_profile(
    app: tauri::AppHandle,
    state: State<AppState>,
    id: String,
) -> Result<profiles::ProfilesManifest, String> {
    switch_profile_inner(&app, &state, &id)
}

#[tauri::command]
fn delete_profile(
    app: tauri::AppHandle,
    state: State<AppState>,
    id: String,
) -> Result<profiles::ProfilesManifest, String> {
    let mut manifest = profiles::load_profiles(&state.data_dir)?;
    if manifest.profiles.len() <= 1 {
        return Err("Cannot delete the last remaining profile".to_string());
    }
    if !manifest.profiles.iter().any(|p| p.id == id) {
        return Err(format!("Profile '{}' not found", id));
    }

    if manifest.active_profile_id == id {
        let fallback_id = manifest
            .profiles
            .iter()
            .find(|p| p.id != id)
            .map(|p| p.id.clone())
            .ok_or_else(|| "No fallback profile available".to_string())?;
        manifest = switch_profile_inner(&app, &state, &fallback_id)?;
    }

    manifest.profiles.retain(|p| p.id != id);
    profiles::save_profiles(&state.data_dir, &manifest)?;
    let dir = profiles::profile_dir(&state.data_dir, &id);
    if dir.exists() {
        let _ = std::fs::remove_dir_all(&dir);
    }
    Ok(manifest)
}

#[tauri::command]
fn get_settings(state: State<AppState>) -> Result<AppSettings, String> {
    state.db.get_settings()
}

#[tauri::command]
fn save_settings(
    app: tauri::AppHandle,
    state: State<AppState>,
    settings: AppSettings,
) -> Result<(), String> {
    state.db.save_settings(&settings)?;
    let (dl, ul) = settings.active_speed_limits();
    state.builtin_torrent.set_speed_limits(dl, ul);
    // C5: subtitle style changes apply live to an open player window.
    player::apply_subtitle_style(&settings);
    // Let the player window pick up changes made in the main window's Settings.
    let _ = app.emit("settings-changed", ());
    Ok(())
}

/// Installed font family names for the subtitle font picker (C5).
#[tauri::command]
fn list_system_fonts() -> Result<Vec<String>, String> {
    player::list_system_fonts()
}

#[tauri::command]
fn set_speed_profile(state: State<AppState>, profile: String) -> Result<AppSettings, String> {
    let mut settings = state.db.get_settings()?;
    settings.speed_profile = match profile.trim() {
        "low" => "low".to_string(),
        "medium" => "medium".to_string(),
        _ => "high".to_string(),
    };
    state.db.save_settings(&settings)?;
    let (dl, ul) = settings.active_speed_limits();
    state.builtin_torrent.set_speed_limits(dl, ul);
    Ok(settings)
}

#[tauri::command]
async fn test_torznab_connection(state: State<'_, AppState>) -> Result<String, String> {
    let settings = state.db.get_settings()?;
    torznab::test_connection(&settings).await
}

#[tauri::command]
async fn test_stremio_addon(manifest_url: String) -> Result<models::StremioAddonConfig, String> {
    let norm = stremio::normalize_manifest_url(&manifest_url);
    let manifest = stremio::fetch_manifest(&norm).await?;
    Ok(models::StremioAddonConfig {
        id: if manifest.id.trim().is_empty() {
            norm.clone()
        } else {
            manifest.id
        },
        name: if manifest.name.trim().is_empty() {
            "Stremio Addon".to_string()
        } else {
            manifest.name
        },
        manifest_url: norm,
        enabled: true,
    })
}

#[tauri::command]
fn list_folders(state: State<AppState>) -> Result<Vec<WatchedFolder>, String> {
    state.db.list_folders()
}

#[tauri::command]
fn add_folder(
    app: tauri::AppHandle,
    state: State<AppState>,
    path: String,
    media_hint: String,
) -> Result<WatchedFolder, String> {
    let folder = state.db.add_folder(&path, &media_hint)?;
    let _ = refresh_watchers(&app, &state);
    Ok(folder)
}

#[tauri::command]
fn remove_folder(
    app: tauri::AppHandle,
    state: State<AppState>,
    folder_id: i64,
) -> Result<(), String> {
    state.db.remove_folder(folder_id)?;
    let _ = refresh_watchers(&app, &state);
    Ok(())
}

#[tauri::command]
async fn scan_library(
    app: tauri::AppHandle,
    state: State<'_, AppState>,
    media_type: Option<String>,
) -> Result<ScanResult, String> {
    let _guard = state.try_acquire_scan()?;
    let incomplete_paths = if let Ok(settings) = state.db.get_settings() {
        torrent_engine::get_incomplete_torrent_paths(
            &state.qbt_client,
            Some(&state.builtin_torrent),
            &settings,
        )
        .await
    } else {
        Vec::new()
    };

    let res = scanner::scan_all_folders(
        &app,
        &state.db,
        &state.cache_dir,
        media_type.as_deref(),
        &state.cancel_requested,
        incomplete_paths,
    )
    .await;
    if res.is_ok() {
        let _ = state.db.clear_unmatched_torrent_matches();
    }
    res
}

#[tauri::command]
fn cancel_scan(state: State<AppState>) -> Result<(), String> {
    state.cancel_requested.store(true, Ordering::SeqCst);
    Ok(())
}

#[tauri::command]
async fn rematch_unmatched(
    app: tauri::AppHandle,
    state: State<'_, AppState>,
) -> Result<ScanResult, String> {
    let _guard = state.try_acquire_scan()?;

    let res = scanner::rematch_unmatched(&app, &state.db, &state.cache_dir, &state.cancel_requested).await;
    if res.is_ok() {
        let _ = state.db.clear_unmatched_torrent_matches();
    }
    res
}

#[tauri::command]
fn qbt_rematch_unmatched(state: State<'_, AppState>) -> Result<usize, String> {
    state.db.clear_unmatched_torrent_matches()
}

#[tauri::command]
fn reset_library(state: State<AppState>) -> Result<(), String> {
    state.db.reset_library()
}

#[tauri::command]
fn remove_media_items(
    state: State<AppState>,
    media_ids: Vec<i64>,
    ignore_files: bool,
) -> Result<(), String> {
    state.db.remove_media_items(&media_ids, ignore_files)
}

#[tauri::command]
fn delete_media_from_disk(
    state: State<AppState>,
    media_ids: Vec<i64>,
) -> Result<models::DeleteMediaFilesResult, String> {
    let paths = state.db.list_media_file_paths(&media_ids)?;
    let mut deleted_files = 0usize;
    let mut failed = Vec::new();
    let mut gone_paths = Vec::new();
    for p in paths {
        let path = std::path::Path::new(&p);
        if !path.exists() {
            gone_paths.push(p);
            continue;
        }
        match std::fs::remove_file(path) {
            Ok(()) => {
                deleted_files += 1;
                gone_paths.push(p);
            }
            Err(e) => failed.push(format!("{}: {}", p, e)),
        }
    }
    // Files-only delete: the title and its tracking stay in the library; only
    // titles left with no files and no tracking are pruned.
    state
        .db
        .finish_delete_media_files(&media_ids, &gone_paths)?;
    Ok(models::DeleteMediaFilesResult {
        deleted_files,
        failed,
    })
}

#[tauri::command]
fn list_ignored_paths(state: State<AppState>) -> Result<Vec<models::IgnoredPathItem>, String> {
    state.db.list_ignored_paths()
}

#[tauri::command]
fn unignore_path(state: State<AppState>, file_path: String) -> Result<(), String> {
    state.db.unignore_path(&file_path)
}

#[tauri::command]
fn unignore_all_paths(state: State<AppState>) -> Result<usize, String> {
    state.db.unignore_all_paths()
}

#[tauri::command]
async fn rematch_items(
    app: tauri::AppHandle,
    state: State<'_, AppState>,
    media_ids: Vec<i64>,
) -> Result<ScanResult, String> {
    let _guard = state.try_acquire_scan()?;

    scanner::rematch_items(
        &app,
        &state.db,
        &state.cache_dir,
        &media_ids,
        &state.cancel_requested,
    )
    .await
}

#[tauri::command]
async fn list_media(state: State<'_, AppState>, query: MediaQuery) -> Result<Vec<MediaItem>, String> {
    let db = state.db.clone();
    tokio::task::spawn_blocking(move || db.list_media(&query))
        .await
        .map_err(|e| e.to_string())?
}

#[tauri::command]
async fn get_media_detail(
    state: State<'_, AppState>,
    media_id: i64,
) -> Result<MediaDetail, String> {
    let db = state.db.clone();
    tokio::task::spawn_blocking(move || {
        let mut detail = db.get_media_detail(media_id)?;
        let missing: Vec<(i64, String)> = detail
            .files
            .iter()
            .filter(|f| f.duration_secs.is_none())
            .map(|f| (f.id, f.file_path.clone()))
            .collect();

        if !missing.is_empty() {
            let mut updates = Vec::new();
            for (fid, fpath) in missing {
                if let Some(secs) = scanner::get_video_duration_secs(std::path::Path::new(&fpath)) {
                    updates.push((fid, secs));
                }
            }
            if !updates.is_empty() {
                if let Ok(conn) = db.conn.lock() {
                    for (fid, secs) in &updates {
                        let _ = conn.execute(
                            "UPDATE media_files SET duration_secs = ?1 WHERE id = ?2",
                            rusqlite::params![secs, fid],
                        );
                    }
                }
                for f in &mut detail.files {
                    if let Some((_, secs)) = updates.iter().find(|(id, _)| *id == f.id) {
                        f.duration_secs = Some(*secs);
                    }
                }
            }
        }
        Ok(detail)
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
async fn get_filter_options(
    state: State<'_, AppState>,
    media_type: Option<String>,
) -> Result<FilterOptions, String> {
    let db = state.db.clone();
    tokio::task::spawn_blocking(move || db.get_filter_options(media_type.as_deref()))
        .await
        .map_err(|e| e.to_string())?
}

#[tauri::command]
fn set_watch_status(
    state: State<AppState>,
    media_id: i64,
    status: String,
) -> Result<(), String> {
    state.db.set_watch_status(media_id, &status)
}

/// Every explicit status change. When the target is Completed on a TV show,
/// the show's TMDB episode list is resolved first so the DB helper can tick
/// the remaining episodes (plan §1.2.1).
#[tauri::command]
async fn set_media_status(
    state: State<'_, AppState>,
    media_id: i64,
    status: String,
    want_to_watch: Option<bool>,
    planned_priority: Option<String>,
) -> Result<models::TrackStatusOutcome, String> {
    db::validate_track_status(&status)?;
    let episodes = if status == "completed" {
        resolve_show_episodes(&state, media_id).await
    } else {
        Vec::new()
    };
    state.db.set_media_status(
        media_id,
        &status,
        want_to_watch,
        planned_priority.as_deref(),
        &episodes,
    )
}

/// "Mark Completed" on the title page: user-initiated Completed with TV
/// backfill and Undo support (plan §1.2.1).
#[tauri::command]
async fn complete_title_manually(
    state: State<'_, AppState>,
    media_id: i64,
    want_to_watch: Option<bool>,
    planned_priority: Option<String>,
) -> Result<models::TrackStatusOutcome, String> {
    let episodes = resolve_show_episodes(&state, media_id).await;
    state.db.complete_title_manually(
        media_id,
        want_to_watch,
        planned_priority.as_deref(),
        &episodes,
    )
}

#[tauri::command]
fn undo_manual_completion(state: State<AppState>, media_id: i64) -> Result<(), String> {
    state.db.undo_manual_completion(media_id)
}

#[tauri::command]
fn toggle_want_to_watch(
    state: State<AppState>,
    media_id: i64,
    planned_priority: Option<Option<String>>,
) -> Result<bool, String> {
    let prio = planned_priority.as_ref().map(|inner| inner.as_deref());
    state.db.toggle_want_to_watch(media_id, prio)
}

#[tauri::command]
fn set_planned_priority(
    state: State<AppState>,
    media_id: i64,
    priority: Option<String>,
) -> Result<(), String> {
    state
        .db
        .set_planned_priority(media_id, priority.as_deref())
}

#[tauri::command]
fn toggle_favorite(state: State<AppState>, media_id: i64) -> Result<bool, String> {
    state.db.toggle_favorite(media_id)
}

#[tauri::command]
async fn set_media_tier(
    state: State<'_, AppState>,
    media_id: i64,
    tier: Option<String>,
) -> Result<models::TrackStatusOutcome, String> {
    db::validate_tier(tier.as_deref())?;
    let has_tier = tier
        .as_deref()
        .map(str::trim)
        .map(|s| !s.is_empty())
        .unwrap_or(false);
    // Applying a tier implies Completed unless the title already is Completed
    // (clearing a tier never changes status), so only fetch the show's episode
    // list in that case.
    let needs_episodes = has_tier
        && state
            .db
            .get_track_status(media_id)
            .map(|s| s != "completed")
            .unwrap_or(false);
    let episodes = if needs_episodes {
        resolve_show_episodes(&state, media_id).await
    } else {
        Vec::new()
    };
    state.db.set_media_tier(media_id, tier.as_deref(), &episodes)
}

#[tauri::command]
fn clear_media_tracking(state: State<AppState>, media_id: i64) -> Result<(), String> {
    state.db.clear_media_tracking(media_id)
}

#[tauri::command]
fn unlink_media_file(state: State<AppState>, file_id: i64) -> Result<i64, String> {
    state.db.unlink_media_file(file_id)
}

#[tauri::command]
fn ignore_media_file(state: State<AppState>, file_id: i64) -> Result<(), String> {
    state.db.ignore_media_file(file_id)
}

#[tauri::command]
fn check_rewatch_status(
    state: State<AppState>,
    media_item_id: i64,
) -> Result<models::RewatchInfo, String> {
    state.db.check_rewatch_status(media_item_id)
}

#[tauri::command]
async fn save_entry(
    state: State<'_, AppState>,
    input: models::SaveEntryInput,
) -> Result<models::SaveEntryResult, String> {
    // Resolve the show's episode list only when this entry may complete a TV
    // title: an explicit Completed status, or a tier with no status on a title
    // that is not already Completed (the implicit Completed rule in save_entry).
    let requested = input
        .status
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty() && *s != "none");
    let tier = input
        .tier
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty());
    let mut episodes = Vec::new();
    if requested == Some("completed") || (requested.is_none() && tier.is_some()) {
        let is_completed_entry = requested == Some("completed");
        if let Ok(detail) = state.db.get_media_detail(input.media_item_id) {
            if detail.item.media_type == "tv"
                && (is_completed_entry || detail.item.track_status != "completed")
            {
                episodes = resolve_show_episodes(&state, input.media_item_id).await;
            }
        }
    }
    state.db.save_entry(&input, &episodes)
}

#[tauri::command]
fn delete_entry(state: State<AppState>, entry_id: i64) -> Result<(), String> {
    state.db.delete_entry(entry_id)
}

#[tauri::command]
fn list_entries_for_media(
    state: State<AppState>,
    media_item_id: i64,
) -> Result<Vec<models::Entry>, String> {
    state.db.list_entries_for_media(media_item_id)
}

#[tauri::command]
fn get_unified_diary(
    state: State<AppState>,
    query: models::DiaryQuery,
) -> Result<models::DiaryResponse, String> {
    state.db.get_unified_diary(&query)
}

#[tauri::command]
fn list_all_entries(
    state: State<AppState>,
    query: models::EntriesQuery,
) -> Result<Vec<models::DiaryEntryItem>, String> {
    state.db.list_all_entries(&query)
}

#[allow(clippy::too_many_arguments)]
#[tauri::command]
async fn import_tracker_item(
    state: State<'_, AppState>,
    tmdb_id: Option<i64>,
    external_id: Option<String>,
    media_type: String,
    title: String,
    year: Option<i32>,
    status: Option<String>,
    want_to_watch: Option<bool>,
    planned_priority: Option<String>,
    tier: Option<String>,
    added_at: Option<String>,
    completed_at: Option<String>,
    skip_existing: bool,
) -> Result<(i64, bool), String> {
    let media_id = state.db.ensure_imported_media_item(
        tmdb_id,
        external_id.as_deref(),
        &media_type,
        &title,
        year,
        None,
    )?;

    if let Some(tid) = tmdb_id {
        let needs_enrich = state
            .db
            .get_media_detail(media_id)
            .map(|d| {
                d.item.poster_local_path.is_none()
                    || (media_type == "tv" && d.item.total_episodes_meta.is_none())
            })
            .unwrap_or(false);
        if needs_enrich {
            let settings = state.db.get_settings()?;
            let _ = tmdb::apply_tmdb_match(
                &state.db,
                &state.cache_dir,
                settings.effective_tmdb_api_key(),
                media_id,
                tid,
                &media_type,
            )
            .await;
        }
    }

    let updated = state.db.apply_imported_tracker_fields(
        media_id,
        status.as_deref(),
        want_to_watch,
        planned_priority.as_deref(),
        tier.as_deref(),
        added_at.as_deref(),
        completed_at.as_deref(),
        skip_existing,
    )?;
    Ok((media_id, updated))
}

#[tauri::command]
fn import_watched_episodes(
    state: State<AppState>,
    media_item_id: i64,
    episodes: Vec<models::ImportEpisodeInput>,
) -> Result<usize, String> {
    state.db.import_watched_episodes(media_item_id, &episodes)
}

#[tauri::command]
fn save_text_file(path: String, content: String) -> Result<(), String> {
    std::fs::write(&path, content.as_bytes()).map_err(|e| e.to_string())
}

// --- Playback progress: resume points (plan B1 / §1.8) ---

/// Resume point and start position for one playable (`duration_ms` is the
/// duration known for the playable now, when there is one).
#[tauri::command]
fn get_playback_state(
    state: State<AppState>,
    media_item_id: i64,
    season_number: i32,
    episode_number: i32,
    duration_ms: Option<i64>,
) -> Result<models::PlaybackState, String> {
    state
        .db
        .get_playback_state(media_item_id, season_number, episode_number, duration_ms)
}

/// Saves a player heartbeat; `watch_seconds` is the played time since the
/// previous save (0 for pause/seek/close saves).
#[tauri::command]
fn save_playback_progress(
    state: State<AppState>,
    media_item_id: i64,
    season_number: i32,
    episode_number: i32,
    position_ms: i64,
    duration_ms: Option<i64>,
    watch_seconds: i64,
) -> Result<(), String> {
    state.db.save_playback_progress(
        media_item_id,
        season_number,
        episode_number,
        position_ms,
        duration_ms,
        watch_seconds,
    )
}

/// Clears the resume point (X on a shelf card, Start over in the player).
#[tauri::command]
fn clear_playback_state(
    state: State<AppState>,
    media_item_id: i64,
    season_number: i32,
    episode_number: i32,
) -> Result<(), String> {
    state
        .db
        .clear_playback_state(media_item_id, season_number, episode_number)
}

/// X on a home-shelf card (plan 1.6): clears only the bookmark. Ticks and
/// title status are untouched.
#[tauri::command]
fn dismiss_bookmark(
    state: State<AppState>,
    media_item_id: i64,
    season_number: i32,
    episode_number: i32,
) -> Result<(), String> {
    state
        .db
        .dismiss_bookmark(media_item_id, season_number, episode_number)
}

/// Resumable paused bookmarks of one title, newest first (episode progress
/// bars and play-button labels on the title page, plan 1.9).
#[tauri::command]
fn list_title_bookmarks(
    state: State<AppState>,
    media_item_id: i64,
) -> Result<Vec<models::PlaybackProgress>, String> {
    state.db.list_title_bookmarks(media_item_id)
}

/// Home shelf (plan 1.6): paused cards split by title status plus a Next
/// Episode card per Active show without a paused card (plan 1.4). At most 12
/// cards per section; a show whose TMDB episode list cannot be loaded gets no
/// Next Episode card.
#[tauri::command]
async fn list_home_shelf(state: State<'_, AppState>) -> Result<models::HomeShelf, String> {
    let db = state.db.clone();
    let (continue_watching, continue_rewatching) =
        tokio::task::spawn_blocking(move || db.list_home_shelf_paused())
            .await
            .map_err(|e| e.to_string())??;
    let mut next_episode = Vec::new();
    let shows = state.db.list_next_episode_shows().unwrap_or_default();
    for show in shows {
        if next_episode.len() >= 12 {
            break;
        }
        let seeds = resolve_tmdb_episodes(&state, show.tmdb_id).await;
        if seeds.is_empty() {
            continue;
        }
        if let Ok(Some(card)) = state.db.next_episode_for_show(&show, &seeds) {
            next_episode.push(card);
        }
    }
    Ok(models::HomeShelf {
        continue_watching,
        next_episode,
        continue_rewatching,
    })
}

/// Next Episode of one show for its title page (plan 1.4 / B6): only for an
/// Active TV show with a TMDB id and no paused bookmark; anchor = latest
/// ticked episode, next unticked after it, gap fallback; None when everything
/// is ticked or the TMDB episode list is unavailable. Reads only — never
/// changes ticks, status or the planned "Up Next" priority.
#[tauri::command]
async fn get_show_next_episode(
    state: State<'_, AppState>,
    media_item_id: i64,
) -> Result<Option<models::NextEpisodeCard>, String> {
    let Some(show) = state.db.next_episode_show(media_item_id)? else {
        return Ok(None);
    };
    let seeds = resolve_tmdb_episodes(&state, show.tmdb_id).await;
    if seeds.is_empty() {
        return Ok(None);
    }
    state.db.next_episode_for_show(&show, &seeds)
}

/// Player completion (plan R5): ticks the TV episode or movie file only when
/// not already watched, recomputes only when newly ticked, and stamps the
/// playable's bookmark row finished.
#[allow(clippy::too_many_arguments)]
#[tauri::command]
fn complete_playable(
    state: State<AppState>,
    media_item_id: i64,
    season_number: i32,
    episode_number: i32,
    episode_title: Option<String>,
    runtime: Option<i32>,
    file_id: Option<i64>,
    duration_ms: Option<i64>,
) -> Result<models::PlaybackCompletionOutcome, String> {
    state.db.complete_playable(
        media_item_id,
        season_number,
        episode_number,
        episode_title.as_deref(),
        runtime,
        file_id,
        duration_ms,
    )
}

/// Undoes one playback completion; turns the finished progress row back into
/// a paused bookmark at `position_ms`.
#[tauri::command]
fn undo_playback_completion(
    state: State<AppState>,
    media_item_id: i64,
    season_number: i32,
    episode_number: i32,
    position_ms: i64,
) -> Result<(), String> {
    state
        .db
        .undo_playback_completion(media_item_id, season_number, episode_number, position_ms)
}

#[tauri::command]
fn get_watched_episodes(
    state: State<AppState>,
    media_item_id: i64,
) -> Result<Vec<models::WatchedEpisode>, String> {
    state.db.get_watched_episodes(media_item_id)
}

/// Ticks an episode watched; returns `true` only when it was newly ticked
/// (ticking twice changes nothing).
#[tauri::command]
fn mark_episode_watched(
    state: State<AppState>,
    media_item_id: i64,
    season_number: i32,
    episode_number: i32,
    episode_title: Option<String>,
    runtime: Option<i32>,
) -> Result<bool, String> {
    state.db.mark_episode_watched(
        media_item_id,
        season_number,
        episode_number,
        episode_title.as_deref(),
        runtime,
    )
}

/// Removes an episode's watched tick (no-op when it was not ticked).
#[tauri::command]
fn unmark_episode_watched(
    state: State<AppState>,
    media_item_id: i64,
    season_number: i32,
    episode_number: i32,
) -> Result<(), String> {
    state
        .db
        .unmark_episode_watched(media_item_id, season_number, episode_number)
}

#[tauri::command]
fn mark_season_watched(
    state: State<AppState>,
    media_item_id: i64,
    season_number: i32,
    episodes: Vec<models::EpisodeRefInput>,
    watched: bool,
) -> Result<(), String> {
    state
        .db
        .mark_season_watched(media_item_id, season_number, &episodes, watched)
}

#[allow(clippy::too_many_arguments)]
#[tauri::command]
async fn track_discover_title(
    state: State<'_, AppState>,
    tmdb_id: Option<i64>,
    imdb_id: Option<String>,
    media_type: String,
    title: String,
    year: Option<i32>,
    overview: Option<String>,
    status: Option<String>,
    want_to_watch: Option<bool>,
    planned_priority: Option<String>,
    tier: Option<String>,
    toggle_fav: Option<bool>,
) -> Result<i64, String> {
    let clean_tmdb = tmdb_id.filter(|&id| id > 0);
    let clean_imdb = imdb_id
        .as_deref()
        .map(str::trim)
        .filter(|s| s.starts_with("tt"))
        .map(str::to_string);

    let media_id = if let Some(existing_id) = state.db.find_media_item_by_external_ids(
        clean_imdb.as_deref(),
        clean_tmdb,
        clean_imdb.as_deref(),
        Some(&title),
        year,
        &media_type,
    ) {
        let _ = state.db.attach_external_ids(
            existing_id,
            clean_imdb.as_deref(),
            clean_tmdb,
            clean_imdb.as_deref(),
        );
        existing_id
    } else if let Some(tid) = clean_tmdb {
        let id = state.db.ensure_discover_media_item(
            tid,
            &media_type,
            &title,
            year,
            overview.as_deref(),
        )?;
        let _ = state
            .db
            .attach_external_ids(id, clean_imdb.as_deref(), Some(tid), None);
        id
    } else {
        let id = state.db.ensure_imported_media_item(
            None,
            clean_imdb.as_deref(),
            &media_type,
            &title,
            year,
            overview.as_deref(),
        )?;
        let _ = state
            .db
            .attach_external_ids(id, clean_imdb.as_deref(), None, clean_imdb.as_deref());
        id
    };

    // Fetch full metadata + cache poster/backdrop locally for offline use
    let needs_enrich = state
        .db
        .get_media_detail(media_id)
        .map(|d| d.item.poster_local_path.is_none() || (media_type == "tv" && d.item.total_episodes_meta.is_none()))
        .unwrap_or(false);
    if needs_enrich {
        let settings = state.db.get_settings()?;
        if let (Some(tid), true) = (clean_tmdb, metadata::service::is_tmdb_byok_active(&settings)) {
            let _ = tmdb::apply_tmdb_match(
                &state.db,
                &state.cache_dir,
                settings.effective_tmdb_api_key(),
                media_id,
                tid,
                &media_type,
            )
            .await;
        } else {
            let identity = models::MediaIdentity {
                imdb_id: clean_imdb.clone(),
                tmdb_id: clean_tmdb,
                external_id: clean_imdb.clone(),
            };
            if let Ok(detail) =
                metadata::service::fetch_detail(&settings, &identity, &media_type).await
            {
                let _ = metadata::service::apply_detail_to_media_item(
                    &state.db,
                    &state.cache_dir,
                    media_id,
                    &detail,
                )
                .await;
            }
        }
    }

    if let Some(ref t) = tier {
        db::validate_tier(Some(t))?;
    }

    if let Some(st) = status.as_deref() {
        db::validate_track_status(st)?;
        let episodes = if st == "completed" {
            resolve_show_episodes(&state, media_id).await
        } else {
            Vec::new()
        };
        state.db.set_media_status(
            media_id,
            st,
            want_to_watch,
            planned_priority.as_deref(),
            &episodes,
        )?;
        // An explicit status always wins over the tier's implicit Completed.
        if let Some(ref t) = tier {
            state.db.set_media_tier_only(media_id, Some(t))?;
        }
    } else if want_to_watch == Some(true) {
        let prio_arg = planned_priority.as_deref().map(Some);
        state.db.toggle_want_to_watch(media_id, prio_arg)?;
        if let Some(ref t) = tier {
            state.db.set_media_tier_only(media_id, Some(t))?;
        }
    } else if let Some(ref prio) = planned_priority {
        state.db.set_planned_priority(media_id, Some(prio))?;
        if let Some(ref t) = tier {
            state.db.set_media_tier_only(media_id, Some(t))?;
        }
    } else if let Some(ref t) = tier {
        // A tier with no status implies Completed, like set_media_tier.
        let episodes = resolve_show_episodes(&state, media_id).await;
        state.db.set_media_tier(media_id, Some(t), &episodes)?;
    }

    if toggle_fav == Some(true) {
        state.db.toggle_favorite(media_id)?;
    }

    Ok(media_id)
}

#[tauri::command]
fn set_mood(state: State<AppState>, media_id: i64, mood: String) -> Result<(), String> {
    state.db.set_mood(media_id, &mood)
}

#[tauri::command]
async fn auto_categorize_moods(
    state: State<'_, AppState>,
) -> Result<models::AutoCategorizeResult, String> {
    if let Ok(settings) = state.db.get_settings() {
        let _ = tmdb::backfill_missing_keywords(&state.db, settings.effective_tmdb_api_key()).await;
    }
    state.db.auto_categorize_moods()
}

#[tauri::command]
async fn suggest_moods_with_ai(
    app: tauri::AppHandle,
    state: State<'_, AppState>,
    scope: String,
    media_ids: Option<Vec<i64>>,
) -> Result<Vec<models::AiMoodSuggestion>, String> {
    tokio::select! {
        res = gemini::suggest_moods_with_ai(&app, &state.db, &scope, media_ids) => res,
        _ = state.ai_cancel.notified() => Err("Cancelled".to_string()),
    }
}

#[tauri::command]
fn apply_mood_updates(
    state: State<AppState>,
    updates: Vec<models::MoodUpdateItem>,
) -> Result<usize, String> {
    state.db.apply_mood_updates(&updates)
}

#[tauri::command]
fn set_file_watched(
    state: State<AppState>,
    file_id: i64,
    watched: bool,
) -> Result<(), String> {
    state.db.set_file_watched(file_id, watched)
}

#[tauri::command]
fn player_probe() -> player::PlayerProbe {
    let bundled_dir = std::env::current_exe()
        .ok()
        .and_then(|p| p.parent().map(|d| d.to_path_buf()));
    let dev = player::dev_mpv_path();
    let installed: Vec<PathBuf> = detect_video_players()
        .into_iter()
        .map(|p| PathBuf::from(p.path))
        .collect();
    player::probe(bundled_dir.as_deref(), Some(&dev), &installed)
}

#[tauri::command]
fn player_ensure() -> Result<player::PlayerSnapshot, String> {
    let bundled_dir = std::env::current_exe()
        .ok()
        .and_then(|p| p.parent().map(|d| d.to_path_buf()));
    let dev = player::dev_mpv_path();
    let installed: Vec<PathBuf> = detect_video_players()
        .into_iter()
        .map(|p| PathBuf::from(p.path))
        .collect();
    player::ensure_idle_session(bundled_dir.as_deref(), Some(&dev), &installed)
}

#[tauri::command]
fn player_get_state() -> player::PlayerSnapshot {
    player::current_snapshot()
}

#[tauri::command]
fn player_command(command: serde_json::Value) -> Result<(), String> {
    player::send_session_command(command)
}

#[tauri::command]
fn player_shutdown() {
    player::shutdown_session();
}

fn player_mpv_paths() -> (Option<PathBuf>, PathBuf, Vec<PathBuf>) {
    let bundled_dir = std::env::current_exe()
        .ok()
        .and_then(|p| p.parent().map(|d| d.to_path_buf()));
    let dev = player::dev_mpv_path();
    let installed: Vec<PathBuf> = detect_video_players()
        .into_iter()
        .map(|p| PathBuf::from(p.path))
        .collect();
    (bundled_dir, dev, installed)
}

/// Remembered built-in player preferences (D4): volume, speed, fullscreen.
fn saved_player_prefs(app: &tauri::AppHandle) -> models::PlayerPrefs {
    app.try_state::<AppState>()
        .and_then(|state| state.db.get_player_prefs().ok())
        .unwrap_or_default()
}

/// Pushes the remembered playback speed (D4) to the attached player. Sent
/// before a load so the property event lands before `file-loaded` (and the
/// speed toast's baseline sees the restored value).
fn apply_player_speed(prefs: &models::PlayerPrefs) {
    if player::is_attached() {
        let _ = player::send_session_command(serde_json::json!([
            "set_property",
            "speed",
            prefs.speed
        ]));
    }
}

/// Creates the video host window inside `window` and starts mpv attached to it
/// (returns the live snapshot when a session is already attached). `rect` is
/// the stage rectangle `[x, y, width, height]` in physical pixels relative to
/// the player's client area; `None` fills the client area until the React
/// stage reports its own rectangle.
fn attach_player_window(
    app: &tauri::AppHandle,
    window: &tauri::WebviewWindow,
    rect: Option<[i32; 4]>,
) -> Result<player::PlayerSnapshot, String> {
    #[cfg(windows)]
    let (parent_hwnd, x, y, width, height) = {
        let hwnd = window.hwnd().map_err(|e| e.to_string())?.0 as isize;
        match rect {
            Some([x, y, width, height]) => (hwnd, x, y, width.max(1), height.max(1)),
            None => {
                let size = window.inner_size().map_err(|e| e.to_string())?;
                (
                    hwnd,
                    0,
                    0,
                    (size.width as i32).max(1),
                    (size.height as i32).max(1),
                )
            }
        }
    };
    #[cfg(not(windows))]
    let (parent_hwnd, x, y, width, height) = (0isize, 0i32, 0i32, 0i32, 0i32);
    let (bundled, dev, installed) = player_mpv_paths();
    let prefs = saved_player_prefs(app);
    let snapshot = player::attach_session(
        app,
        parent_hwnd,
        x,
        y,
        width,
        height,
        bundled.as_deref(),
        Some(&dev),
        &installed,
        prefs.volume,
    )?;
    apply_player_subtitle_style(app);
    apply_player_speed(&prefs);
    Ok(snapshot)
}

/// Pushes the saved subtitle style (C5) to the attached built-in player.
/// No-op when no session is attached; safe to call on every attach and load.
fn apply_player_subtitle_style(app: &tauri::AppHandle) {
    if let Some(state) = app.try_state::<AppState>() {
        if let Ok(settings) = state.db.get_settings() {
            player::apply_subtitle_style(&settings);
        }
    }
}

/// Creates the video host window inside the player window and starts mpv
/// attached to it (no-op if already attached). `rect` is the stage rectangle
/// `[x, y, width, height]` in physical pixels relative to the player's client
/// area; when omitted the host fills the client area. Returns the initial snapshot.
#[tauri::command]
async fn player_attach(
    app: tauri::AppHandle,
    rect: Option<[i32; 4]>,
) -> Result<player::PlayerSnapshot, String> {
    let window = app
        .get_webview_window(PLAYER_WINDOW_LABEL)
        .ok_or_else(|| "The player window is not open.".to_string())?;
    attach_player_window(&app, &window, rect)
}

/// Video rectangle in physical pixels relative to the player window's client area.
#[tauri::command]
async fn player_set_video_rect(
    app: tauri::AppHandle,
    x: i32,
    y: i32,
    width: i32,
    height: i32,
) -> Result<(), String> {
    player::set_video_rect(&app, x, y, width, height)
}

/// Clickable / blocking rectangles of the bottom-right overlay cards drawn
/// over the video, in physical pixels relative to the video host's top-left.
#[tauri::command]
fn player_set_overlay_regions(regions: Vec<player::OverlayRegion>) {
    player::set_overlay_regions(regions);
}

/// Loads a local video file or an http(s) stream URL into the attached mpv,
/// replacing the current one. `title` is shown in the player header (derived
/// from the path / URL when omitted). `meta` is the library context used by
/// the player window for resume points and completion tracking (`None` for
/// untracked files / streams). When the player window is open but its mpv
/// process is gone (crash / killed), a fresh session is attached to the same
/// window first so the incoming load recovers playback.
#[tauri::command]
async fn player_load(
    app: tauri::AppHandle,
    path: String,
    title: Option<String>,
    meta: Option<models::PlaybackMeta>,
) -> Result<(), String> {
    if !player::is_attached() {
        if let Some(window) = app.get_webview_window(PLAYER_WINDOW_LABEL) {
            attach_player_window(&app, &window, None)?;
        }
    }
    // Re-apply the subtitle style and remembered speed before each load so a
    // session created outside `attach_player_window` (e.g. idle session) also
    // gets them.
    apply_player_subtitle_style(&app);
    apply_player_speed(&saved_player_prefs(&app));
    player::load_file(&path, title.as_deref(), meta)
}

/// Brings the main Watchflow window to the front (used by the player's
/// "Log entry" button so the composer opens where the user can see it).
#[tauri::command]
async fn focus_main_window(app: tauri::AppHandle) -> Result<(), String> {
    if let Some(window) = app.get_webview_window("main") {
        let _ = window.unminimize();
        let _ = window.show();
        let _ = window.set_focus();
    }
    Ok(())
}

/// Whether the player window is open and its video host + mpv are attached.
#[tauri::command]
fn player_is_attached() -> bool {
    player::is_attached()
}

/// Opens a file or stream URL in the user's chosen external player (or the
/// Windows default), without touching the library. Used by the built-in
/// player's error fallback. HTTP URLs try detected media players first, since
/// the Windows default handler for a URL would be a browser.
#[tauri::command]
fn player_open_external(state: State<AppState>, file_path: String) -> Result<(), String> {
    let settings = state.db.get_settings()?;
    let target = file_path.trim();
    if target.is_empty() {
        return Err("There is nothing to open.".to_string());
    }
    let configured = settings.player_path.trim();
    if !configured.is_empty() && PathBuf::from(configured).exists() {
        return spawn_player_with_optional_sub(configured, target, None);
    }
    if player::is_stream_url(target) {
        for candidate in detect_video_players() {
            if PathBuf::from(&candidate.path).exists() {
                return spawn_player_with_optional_sub(&candidate.path, target, None);
            }
        }
    }
    #[cfg(target_os = "windows")]
    {
        Command::new("cmd")
            .args(["/C", "start", "", target])
            .spawn()
            .map_err(|e| format!("Failed to open in the default app: {}", e))?;
        Ok(())
    }
    #[cfg(not(target_os = "windows"))]
    {
        Err("No external player is configured.".to_string())
    }
}

const PLAYER_WINDOW_LABEL: &str = "player";

/// Serializes player-window creation/focus so two rapid Play clicks cannot
/// race to build two windows with the same label (or attach twice).
static PLAYER_WINDOW_LOCK: std::sync::Mutex<()> = std::sync::Mutex::new(());

/// Normal player-window metrics (also used when leaving the mini player).
const NORMAL_MIN_WIDTH: f64 = 720.0;
const NORMAL_MIN_HEIGHT: f64 = 420.0;

/// Mini player (D4): a small always-on-top mode of the same player window
/// (same mpv session, so playback never hiccups): 400×225 video plus a 36 px
/// hover bar, which is the same height as the React `bottom-9` bar.
const MINI_WIDTH: f64 = 400.0;
const MINI_VIDEO_HEIGHT: f64 = 225.0;
const MINI_BAR_HEIGHT: f64 = 36.0;

/// Window geometry saved when entering the mini player, restored on exit.
struct MiniRestore {
    position: Option<tauri::PhysicalPosition<i32>>,
    size: Option<tauri::PhysicalSize<u32>>,
    maximized: bool,
    fullscreen: bool,
}

static MINI_RESTORE: std::sync::Mutex<Option<MiniRestore>> = std::sync::Mutex::new(None);

fn clear_mini_restore() {
    if let Ok(mut guard) = MINI_RESTORE.lock() {
        *guard = None;
    }
}

/// Round 5: two owned transparent top-level windows that draw the player's
/// header and footer above the native video host in fullscreen (Layout B puts
/// the mpv host above the player webview, so DOM chrome cannot overlap it).
const CHROME_HEADER_LABEL: &str = "player-chrome-header";
const CHROME_FOOTER_LABEL: &str = "player-chrome-footer";

/// Position / size of a chrome overlay window in physical pixels, relative to
/// the player window's top-left.
#[derive(Debug, Clone, serde::Deserialize)]
pub struct ChromeRect {
    x: f64,
    y: f64,
    width: f64,
    height: f64,
}

/// Registers the live chrome overlay HWNDs with the player pointer watcher so
/// hovering the bars counts as over the player window (never as the video).
fn sync_chrome_hwnds(app: &tauri::AppHandle) {
    let mut hwnds = Vec::new();
    #[cfg(windows)]
    for label in [CHROME_HEADER_LABEL, CHROME_FOOTER_LABEL] {
        if let Some(window) = app.get_webview_window(label) {
            if let Ok(hwnd) = window.hwnd() {
                if !hwnd.0.is_null() {
                    hwnds.push(hwnd.0 as isize);
                }
            }
        }
    }
    #[cfg(not(windows))]
    let _ = app;
    player::set_chrome_hwnds(hwnds);
}

/// Gets (or lazily builds) one of the transparent chrome overlay windows,
/// owned by the player window.
async fn chrome_window(
    app: &tauri::AppHandle,
    label: &str,
    player: &tauri::WebviewWindow,
) -> Result<tauri::WebviewWindow, String> {
    if let Some(existing) = app.get_webview_window(label) {
        return Ok(existing);
    }
    tauri::WebviewWindowBuilder::new(app, label, tauri::WebviewUrl::App("index.html".into()))
        .title("Watchflow Player")
        .decorations(false)
        .transparent(true)
        .shadow(false)
        .skip_taskbar(true)
        .resizable(false)
        .focusable(false)
        .always_on_top(true)
        .visible(false)
        .parent(player)
        .map_err(|e| format!("Failed to attach the player chrome window: {}", e))?
        .build()
        .map_err(|e| format!("Failed to create the player chrome window: {}", e))
}

/// Destroys the chrome overlay windows (player closed or switched to mini).
fn destroy_player_chrome(app: &tauri::AppHandle) {
    for label in [CHROME_HEADER_LABEL, CHROME_FOOTER_LABEL] {
        if let Some(window) = app.get_webview_window(label) {
            let _ = window.destroy();
        }
    }
    player::set_chrome_hwnds(Vec::new());
}

/// Creates the hidden chrome overlay windows ahead of time so their webviews
/// are loaded before fullscreen needs them (avoids a flash when entering it).
#[tauri::command]
async fn player_chrome_prepare(app: tauri::AppHandle) -> Result<(), String> {
    let player = app
        .get_webview_window(PLAYER_WINDOW_LABEL)
        .ok_or_else(|| "The player window is not open.".to_string())?;
    chrome_window(&app, CHROME_HEADER_LABEL, &player).await?;
    chrome_window(&app, CHROME_FOOTER_LABEL, &player).await?;
    sync_chrome_hwnds(&app);
    Ok(())
}

/// Shows / repositions the fullscreen chrome bars. `None` hides that bar.
#[tauri::command]
async fn player_chrome_set(
    app: tauri::AppHandle,
    header: Option<ChromeRect>,
    footer: Option<ChromeRect>,
) -> Result<(), String> {
    let player = app
        .get_webview_window(PLAYER_WINDOW_LABEL)
        .ok_or_else(|| "The player window is not open.".to_string())?;
    // Create any missing chrome window first and register its HWND *before*
    // showing it, so the pointer watcher never sees a visible bar that it does
    // not yet recognise as part of the player (that would emit pointer-left
    // and start a hide/show flicker).
    if header.is_some() {
        chrome_window(&app, CHROME_HEADER_LABEL, &player).await?;
    }
    if footer.is_some() {
        chrome_window(&app, CHROME_FOOTER_LABEL, &player).await?;
    }
    sync_chrome_hwnds(&app);
    for (label, rect) in [(CHROME_HEADER_LABEL, header), (CHROME_FOOTER_LABEL, footer)] {
        let Some(window) = app.get_webview_window(label) else {
            continue;
        };
        match rect {
            Some(rect) => {
                let width = rect.width.max(1.0).round() as u32;
                let height = rect.height.max(1.0).round() as u32;
                window
                    .set_size(tauri::Size::Physical(tauri::PhysicalSize::new(width, height)))
                    .map_err(|e| e.to_string())?;
                window
                    .set_position(tauri::Position::Physical(tauri::PhysicalPosition::new(
                        rect.x.round() as i32,
                        rect.y.round() as i32,
                    )))
                    .map_err(|e| e.to_string())?;
                if !window.is_visible().unwrap_or(false) {
                    window.show().map_err(|e| e.to_string())?;
                }
            }
            None => {
                let _ = window.hide();
            }
        }
    }
    Ok(())
}

/// Destroys the chrome overlay windows (leaving fullscreen, closing, mini).
#[tauri::command]
async fn player_chrome_destroy(app: tauri::AppHandle) -> Result<(), String> {
    destroy_player_chrome(&app);
    Ok(())
}

/// Lets the player UI enable / disable hiding the mouse cursor after a short
/// idle period during fullscreen playback.
#[tauri::command]
fn player_set_cursor_autohide(enabled: bool) {
    player::set_cursor_autohide(enabled);
}

/// True when a remembered mini-player position still overlaps a connected
/// monitor by enough to grab it again (D7), e.g. after a monitor was unplugged.
fn mini_position_visible(window: &tauri::WebviewWindow, x: i32, y: i32) -> bool {
    let Ok(monitors) = window.available_monitors() else {
        return false;
    };
    let scale = window.scale_factor().unwrap_or(1.0);
    let width = (MINI_WIDTH * scale).round() as i32;
    let height = ((MINI_VIDEO_HEIGHT + MINI_BAR_HEIGHT) * scale).round() as i32;
    monitors.iter().any(|monitor| {
        let origin = monitor.position();
        let size = monitor.size();
        let left = origin.x;
        let top = origin.y;
        let right = origin.x + size.width as i32;
        let bottom = origin.y + size.height as i32;
        let overlap_w = (x + width).min(right) - x.max(left);
        let overlap_h = (y + height).min(bottom) - y.max(top);
        overlap_w >= 80 && overlap_h >= 40
    })
}

/// Toggles the mini player on the existing player window (D4). Entering
/// remembers the outer position / inner size / maximized / fullscreen state,
/// drops fullscreen + maximize, shrinks to 400×225 (+ 36 px bar), moves to the
/// last mini position (D7) when it is still on a monitor, lowers the minimum
/// size and pins the window on top. Leaving saves the mini position and
/// restores everything.
#[tauri::command]
fn player_set_mini(
    app: tauri::AppHandle,
    state: State<'_, AppState>,
    mini: bool,
) -> Result<(), String> {
    let window = app
        .get_webview_window(PLAYER_WINDOW_LABEL)
        .ok_or_else(|| "The player window is not open.".to_string())?;
    let mut guard = MINI_RESTORE.lock().map_err(|e| e.to_string())?;
    if mini {
        // Round 5: no fullscreen chrome bars in the mini player.
        destroy_player_chrome(&app);
        let entering = guard.is_none();
        if entering {
            *guard = Some(MiniRestore {
                position: window.outer_position().ok(),
                size: window.inner_size().ok(),
                maximized: window.is_maximized().unwrap_or(false),
                fullscreen: window.is_fullscreen().unwrap_or(false),
            });
        }
        let (was_fullscreen, was_maximized) = guard
            .as_ref()
            .map(|state| (state.fullscreen, state.maximized))
            .unwrap_or((false, false));
        if was_fullscreen {
            let _ = window.set_fullscreen(false);
        }
        if was_maximized {
            let _ = window.unmaximize();
        }
        let _ = window.set_min_size(Some(tauri::Size::Logical(tauri::LogicalSize::new(
            320.0,
            180.0 + MINI_BAR_HEIGHT,
        ))));
        let _ = window.set_size(tauri::Size::Logical(tauri::LogicalSize::new(
            MINI_WIDTH,
            MINI_VIDEO_HEIGHT + MINI_BAR_HEIGHT,
        )));
        // D7: open the mini player where it was last left (if that spot is
        // still on a connected monitor); otherwise it keeps the spot it came from.
        if entering {
            if let Ok(Some((x, y))) = state.db.get_mini_position() {
                if mini_position_visible(&window, x, y) {
                    let _ = window.set_position(tauri::Position::Physical(
                        tauri::PhysicalPosition::new(x, y),
                    ));
                }
            }
        }
        let _ = window.set_always_on_top(true);
        let _ = window.set_focus();
    } else if let Some(saved) = guard.take() {
        // D7: save where the mini player was before restoring the normal window.
        if let Ok(position) = window.outer_position() {
            let _ = state.db.set_mini_position(position.x, position.y);
        }
        let _ = window.set_always_on_top(false);
        let _ = window.set_min_size(Some(tauri::Size::Logical(tauri::LogicalSize::new(
            NORMAL_MIN_WIDTH,
            NORMAL_MIN_HEIGHT,
        ))));
        if let Some(size) = saved.size {
            let _ = window.set_size(tauri::Size::Physical(size));
        }
        if let Some(position) = saved.position {
            let _ = window.set_position(tauri::Position::Physical(position));
        }
        if saved.fullscreen {
            let _ = window.set_fullscreen(true);
        } else if saved.maximized {
            let _ = window.maximize();
        }
    }
    Ok(())
}

/// Opens the built-in player window, or brings the existing one to the front.
/// If the window is still open but its mpv session is gone (mpv crashed or was
/// killed), a fresh session is attached to it so the next `player_load` works.
///
/// Must stay `async`: synchronous commands run on the UI thread, and building a
/// webview window waits on that same thread, so a sync command deadlocks (the
/// window appears but stays blank at `about:blank`).
#[tauri::command]
async fn player_open_window(app: tauri::AppHandle, title: Option<String>) -> Result<(), String> {
    // No `.await` inside this function, so holding the guard is fine.
    let _guard = PLAYER_WINDOW_LOCK.lock().map_err(|e| e.to_string())?;
    if let Some(window) = app.get_webview_window(PLAYER_WINDOW_LABEL) {
        let _ = window.unminimize();
        let _ = window.show();
        let _ = window.set_focus();
        if !player::is_attached() {
            attach_player_window(&app, &window, None)?;
        }
        return Ok(());
    }

    let window_title = title
        .map(|t| t.trim().to_string())
        .filter(|t| !t.is_empty())
        .unwrap_or_else(|| "Watchflow Player".to_string());

    let window = tauri::WebviewWindowBuilder::new(
        &app,
        PLAYER_WINDOW_LABEL,
        tauri::WebviewUrl::App("index.html".into()),
    )
    .title(&window_title)
    .inner_size(1120.0, 700.0)
    .min_inner_size(720.0, 420.0)
    .center()
    .decorations(false)
    // Layout B (see docs/builtin-player-plan.md, A5): opaque dark window with
    // the native video host layered above the webview inside the stage rect.
    .background_color(tauri::window::Color(11, 11, 12, 255))
    .build()
    .map_err(|e| format!("Failed to open the player window: {}", e))?;
    // D4: reopen in fullscreen when that is how the player was last used.
    if saved_player_prefs(&app).fullscreen {
        let _ = window.set_fullscreen(true);
    }
    let _ = window.show();
    let _ = window.set_focus();
    Ok(())
}

/// Closes the built-in player window and stops its mpv process.
///
/// Uses `destroy()` rather than `close()`: `close()` emits `tauri://close-requested`
/// and is prevented whenever the player UI has a close listener registered, so
/// the window would stay open waiting for a JS round-trip (and a missing
/// `core:window:allow-destroy` permission would leave it stuck for good).
#[tauri::command]
async fn player_close_window(
    app: tauri::AppHandle,
    state: State<'_, AppState>,
) -> Result<(), String> {
    if let Some(window) = app.get_webview_window(PLAYER_WINDOW_LABEL) {
        // D7: closing straight from the mini player still remembers its spot.
        let in_mini = MINI_RESTORE
            .lock()
            .map(|guard| guard.is_some())
            .unwrap_or(false);
        if in_mini {
            if let Ok(position) = window.outer_position() {
                let _ = state.db.set_mini_position(position.x, position.y);
            }
        }
        clear_mini_restore();
        destroy_player_chrome(&app);
        player::shutdown_session();
        window
            .destroy()
            .map_err(|e| format!("Failed to close the player window: {}", e))?;
    } else {
        clear_mini_restore();
        destroy_player_chrome(&app);
        player::shutdown_session();
    }
    Ok(())
}

#[tauri::command]
fn play_in_player(state: State<AppState>, file_path: String) -> Result<(), String> {
    let settings = state.db.get_settings()?;
    let player = settings.player_path.trim();

    if !player.is_empty() && PathBuf::from(player).exists() {
        Command::new(player)
            .arg(&file_path)
            .spawn()
            .map_err(|e| format!("Failed to launch player '{}': {}", player, e))?;
    } else {
        // Fallback to Windows default file association
        #[cfg(target_os = "windows")]
        Command::new("cmd")
            .args(["/C", "start", "", &file_path])
            .spawn()
            .map_err(|e| format!("Failed to open file: {}", e))?;
    }

    state.db.mark_file_played(&file_path)?;
    Ok(())
}

#[tauri::command]
fn open_in_explorer(file_path: String) -> Result<(), String> {
    #[cfg(target_os = "windows")]
    {
        let normalized = file_path.trim().replace('/', "\\");
        let p = std::path::Path::new(&normalized);
        if p.is_file() {
            Command::new("explorer")
                .args(["/select,", &normalized])
                .spawn()
                .map_err(|e| format!("Failed to open Explorer: {}", e))?;
        } else if p.is_dir() {
            Command::new("explorer")
                .arg(&normalized)
                .spawn()
                .map_err(|e| format!("Failed to open Explorer: {}", e))?;
        } else {
            // Walk up to the closest existing parent so Explorer never drops back to Documents
            let mut cur = p.parent();
            while let Some(dir) = cur {
                if dir.exists() {
                    Command::new("explorer")
                        .arg(dir.to_string_lossy().to_string())
                        .spawn()
                        .map_err(|e| format!("Failed to open Explorer: {}", e))?;
                    return Ok(());
                }
                cur = dir.parent();
            }
            return Err(format!("Path does not exist: {}", normalized));
        }
    }
    Ok(())
}

#[tauri::command]
async fn get_file_thumbnail(
    state: State<'_, AppState>,
    file_id: i64,
    file_path: String,
) -> Result<Option<String>, String> {
    let thumbs_dir = state.cache_dir.join("thumbs");
    let dest = thumbs_dir.join(format!("{}.jpg", file_id));
    if dest.exists() {
        return Ok(Some(dest.to_string_lossy().to_string()));
    }

    tokio::task::spawn_blocking(move || {
        std::fs::create_dir_all(&thumbs_dir).map_err(|e| e.to_string())?;
        let dest_str = dest.to_string_lossy().to_string();

        for seek in ["00:01:30", "00:00:03"] {
            let mut cmd = Command::new("ffmpeg");
            cmd.args([
                "-hide_banner",
                "-loglevel",
                "error",
                "-ss",
                seek,
                "-i",
                &file_path,
                "-an",
                "-sn",
                "-dn",
                "-frames:v",
                "1",
                "-vf",
                "scale=320:-1,format=yuvj420p",
                "-strict",
                "unofficial",
                "-q:v",
                "5",
                "-y",
                &dest_str,
            ]);
            cmd.stdout(std::process::Stdio::null())
                .stderr(std::process::Stdio::null());
            #[cfg(target_os = "windows")]
            {
                use std::os::windows::process::CommandExt;
                cmd.creation_flags(0x08000000); // CREATE_NO_WINDOW
            }
            if let Ok(status) = cmd.status() {
                if status.success() && dest.exists() {
                    if let Ok(meta) = std::fs::metadata(&dest) {
                        if meta.len() > 0 {
                            return Ok(Some(dest_str));
                        }
                    }
                }
            }
        }
        Ok(None)
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
async fn search_tmdb(
    state: State<'_, AppState>,
    query: String,
    media_type: String,
    year: Option<i32>,
) -> Result<Vec<TmdbSearchCandidate>, String> {
    let settings = state.db.get_settings()?;
    tmdb::search_candidates(settings.effective_tmdb_api_key(), &query, &media_type, year).await
}

#[tauri::command]
async fn fix_tmdb_match(
    state: State<'_, AppState>,
    media_id: i64,
    tmdb_id: i64,
    media_type: String,
) -> Result<(), String> {
    let settings = state.db.get_settings()?;
    tmdb::apply_tmdb_match(
        &state.db,
        &state.cache_dir,
        settings.effective_tmdb_api_key(),
        media_id,
        tmdb_id,
        &media_type,
    )
    .await
}

#[tauri::command]
async fn import_folder_as_title(
    state: State<'_, AppState>,
    folder_path: String,
    media_type: String,
    title_or_tmdb: String,
    year: Option<i32>,
) -> Result<i64, String> {
    scanner::import_folder_as_title(
        &state.db,
        &state.cache_dir,
        &folder_path,
        &media_type,
        &title_or_tmdb,
        year,
    )
    .await
}

#[tauri::command]
async fn get_tmdb_posters(
    state: State<'_, AppState>,
    tmdb_id: i64,
    media_type: String,
) -> Result<Vec<TmdbPosterOption>, String> {
    let settings = state.db.get_settings()?;
    tmdb::get_tmdb_posters(settings.effective_tmdb_api_key(), tmdb_id, &media_type).await
}

#[tauri::command]
async fn set_custom_poster(
    state: State<'_, AppState>,
    item_id: i64,
    tmdb_id: i64,
    media_type: String,
    tmdb_file_path: String,
) -> Result<String, String> {
    tmdb::set_custom_poster(
        &state.db,
        &state.cache_dir,
        item_id,
        tmdb_id,
        &media_type,
        &tmdb_file_path,
    )
    .await
}

#[tauri::command]
async fn apply_folder_posters(
    app: tauri::AppHandle,
    state: State<'_, AppState>,
    media_ids: Vec<i64>,
) -> Result<usize, String> {
    let db = state.db.clone();
    tokio::task::spawn_blocking(move || {
        let total = media_ids.len();
        let mut applied = 0usize;

        for (idx, id) in media_ids.into_iter().enumerate() {
            let info: Option<(String, Option<String>)> = {
                let conn = db.conn.lock().map_err(|e| e.to_string())?;
                conn.query_row(
                    "SELECT title, poster_local_path FROM media_items WHERE id = ?1",
                    rusqlite::params![id],
                    |r| Ok((r.get(0)?, r.get(1)?)),
                )
                .ok()
            };

            let title = info
                .as_ref()
                .map(|(t, _)| t.as_str())
                .unwrap_or("Unknown");
            let _ = app.emit(
                "scan-progress",
                ScanProgress {
                    stage: "applying_posters".to_string(),
                    message: format!("Applying folder poster: {}", title),
                    current: idx + 1,
                    total,
                },
            );

            if let Some((_, Some(p))) = info {
                if folder_icon::apply_item_folder_poster(&db, id, &p).is_ok() {
                    applied += 1;
                }
            }
        }

        let _ = app.emit(
            "scan-progress",
            ScanProgress {
                stage: "done".to_string(),
                message: format!("Updated folder posters for {} of {} item(s)", applied, total),
                current: applied,
                total,
            },
        );
        Ok(applied)
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
async fn reset_folder_posters(
    state: State<'_, AppState>,
    media_ids: Vec<i64>,
) -> Result<usize, String> {
    let db = state.db.clone();
    tokio::task::spawn_blocking(move || {
        let mut reset = 0usize;
        for id in media_ids {
            if folder_icon::reset_item_folder_poster(&db, id).is_ok() {
                reset += 1;
            }
        }
        Ok(reset)
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
async fn chat_with_ai(
    state: State<'_, AppState>,
    messages: Vec<AiChatMessage>,
    statuses: Vec<String>,
    allow_outside: bool,
    media_filter: String,
) -> Result<AiChatResponse, String> {
    tokio::select! {
        _ = state.ai_cancel.notified() => Err("Cancelled".to_string()),
        res = gemini::chat_with_library(&state.db, messages, &statuses, allow_outside, &media_filter) => res,
    }
}

#[tauri::command]
fn cancel_ai_chat(state: State<AppState>) -> Result<(), String> {
    state.ai_cancel.notify_waiters();
    Ok(())
}

fn refresh_watchers(app: &tauri::AppHandle, state: &AppState) -> Result<(), String> {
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
                        parser::is_video_file(p)
                    } else {
                        parser::is_video_file(p) || p.is_dir() || p.extension().is_none()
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

#[derive(serde::Serialize)]
struct DetectedPlayer {
    name: String,
    path: String,
}

#[cfg(windows)]
fn detect_registry_video_player() -> Option<DetectedPlayer> {
    use windows::core::PCWSTR;
    use windows::Win32::System::Registry::{
        RegCloseKey, RegOpenKeyExW, RegQueryValueExW, HKEY, HKEY_CLASSES_ROOT, HKEY_CURRENT_USER,
        KEY_READ, REG_SZ, REG_VALUE_TYPE,
    };

    fn read_reg_sz(root: HKEY, subkey: &str, value_name: Option<&str>) -> Option<String> {
        let sub_w: Vec<u16> = subkey.encode_utf16().chain(std::iter::once(0)).collect();
        let val_w: Vec<u16> = value_name
            .unwrap_or("")
            .encode_utf16()
            .chain(std::iter::once(0))
            .collect();
        unsafe {
            let mut hkey = HKEY::default();
            if RegOpenKeyExW(root, PCWSTR(sub_w.as_ptr()), 0, KEY_READ, &mut hkey).is_err() {
                return None;
            }
            let mut dtype = REG_VALUE_TYPE::default();
            let mut buf_bytes = vec![0u8; 1024];
            let mut cb_data = buf_bytes.len() as u32;
            let val_ptr = if value_name.is_some() {
                PCWSTR(val_w.as_ptr())
            } else {
                PCWSTR::null()
            };
            let ok = RegQueryValueExW(
                hkey,
                val_ptr,
                None,
                Some(&mut dtype),
                Some(buf_bytes.as_mut_ptr()),
                Some(&mut cb_data),
            )
            .is_ok();
            let _ = RegCloseKey(hkey);
            if !ok || dtype != REG_SZ || cb_data < 2 {
                return None;
            }
            let u16_slice = std::slice::from_raw_parts(
                buf_bytes.as_ptr() as *const u16,
                (cb_data as usize) / 2,
            );
            let s = String::from_utf16_lossy(u16_slice)
                .trim_end_matches('\0')
                .trim()
                .to_string();
            if s.is_empty() { None } else { Some(s) }
        }
    }

    for ext in [".mp4", ".mkv"] {
        let choice_key = format!(
            "Software\\Microsoft\\Windows\\CurrentVersion\\Explorer\\FileExts\\{}\\UserChoice",
            ext
        );
        let Some(prog_id) = read_reg_sz(HKEY_CURRENT_USER, &choice_key, Some("ProgId")) else {
            continue;
        };
        let cmd_key = format!("{}\\shell\\open\\command", prog_id);
        let Some(cmd) = read_reg_sz(HKEY_CLASSES_ROOT, &cmd_key, None) else {
            continue;
        };
        let exe = if let Some(rest) = cmd.strip_prefix('"') {
            rest.split('"').next().unwrap_or("").trim().to_string()
        } else {
            cmd.split_whitespace().next().unwrap_or("").trim().to_string()
        };
        if !exe.is_empty()
            && exe.to_lowercase().ends_with(".exe")
            && !exe.to_lowercase().contains("rundll32")
            && PathBuf::from(&exe).exists()
        {
            let name = PathBuf::from(&exe)
                .file_stem()
                .and_then(|s| s.to_str())
                .unwrap_or("Default Player")
                .to_string();
            return Some(DetectedPlayer { name, path: exe });
        }
    }
    None
}

#[tauri::command]
fn detect_video_players() -> Vec<DetectedPlayer> {
    let mut found = Vec::new();
    let mut seen_paths = std::collections::HashSet::new();

    #[cfg(windows)]
    if let Some(reg_player) = detect_registry_video_player() {
        seen_paths.insert(reg_player.path.to_lowercase());
        found.push(reg_player);
    }

    let mut candidates: Vec<(&str, PathBuf)> = Vec::new();
    for drive in ["C:", "D:"] {
        candidates.push(("PotPlayer (64-bit)", PathBuf::from(format!(r"{}\Program Files\DAUM\PotPlayer\PotPlayerMini64.exe", drive))));
        candidates.push(("PotPlayer (64-bit)", PathBuf::from(format!(r"{}\Program Files\PotPlayer\PotPlayerMini64.exe", drive))));
        candidates.push(("PotPlayer (32-bit)", PathBuf::from(format!(r"{}\Program Files (x86)\DAUM\PotPlayer\PotPlayerMini.exe", drive))));
        candidates.push(("PotPlayer (32-bit)", PathBuf::from(format!(r"{}\Program Files (x86)\PotPlayer\PotPlayerMini.exe", drive))));
        candidates.push(("VLC Media Player", PathBuf::from(format!(r"{}\Program Files\VideoLAN\VLC\vlc.exe", drive))));
        candidates.push(("VLC Media Player (32-bit)", PathBuf::from(format!(r"{}\Program Files (x86)\VideoLAN\VLC\vlc.exe", drive))));
        candidates.push(("mpv", PathBuf::from(format!(r"{}\Program Files\mpv\mpv.exe", drive))));
        candidates.push(("MPC-HC", PathBuf::from(format!(r"{}\Program Files\MPC-HC\mpc-hc64.exe", drive))));
        candidates.push(("MPC-HC (K-Lite)", PathBuf::from(format!(r"{}\Program Files\K-Lite Codec Pack\MPC-HC64\mpc-hc64.exe", drive))));
        candidates.push(("MPC-BE", PathBuf::from(format!(r"{}\Program Files\MPC-BE x64\mpc-be64.exe", drive))));
    }

    if let Ok(local_app_data) = std::env::var("LOCALAPPDATA") {
        let base = PathBuf::from(local_app_data);
        candidates.push(("mpv", base.join(r"Programs\mpv\mpv.exe")));
        candidates.push(("PotPlayer", base.join(r"Programs\PotPlayer\PotPlayerMini64.exe")));
    }

    for (name, path) in candidates {
        if path.exists() {
            let p_str = path.to_string_lossy().to_string();
            if seen_paths.insert(p_str.to_lowercase()) {
                found.push(DetectedPlayer {
                    name: name.to_string(),
                    path: p_str,
                });
            }
        }
    }
    found
}

#[tauri::command]
async fn qbt_list_torrents(
    app: tauri::AppHandle,
    state: State<'_, AppState>,
) -> Result<Vec<TorrentItem>, String> {
    let settings = state.db.get_settings()?;
    let mut items = torrent_engine::list_torrents_enriched(
        &app,
        &state.qbt_client,
        Some(state.builtin_torrent.clone()),
        &state.db,
        &state.cache_dir,
        &settings,
        &state.qbt_matching,
    )
    .await?;
    let (dl_limit, _) = settings.active_speed_limits();
    state.direct_downloads.set_speed_limit_kbps(dl_limit);
    items.extend(state.direct_downloads.list());
    items.sort_by(|a, b| b.added_on.cmp(&a.added_on));
    Ok(items)
}

#[tauri::command]
async fn qbt_pause_torrents(
    state: State<'_, AppState>,
    hashes: Vec<String>,
) -> Result<(), String> {
    let (direct, rest): (Vec<String>, Vec<String>) = hashes
        .into_iter()
        .partition(|h| direct_download::DirectDownloadManager::is_direct_hash(h));
    if !direct.is_empty() {
        state.direct_downloads.pause(&direct).await?;
    }
    if rest.is_empty() {
        return Ok(());
    }
    let settings = state.db.get_settings()?;
    torrent_engine::pause_torrents(
        &state.qbt_client,
        Some(&state.builtin_torrent),
        &settings,
        &rest,
    )
    .await
}

#[tauri::command]
async fn qbt_resume_torrents(
    state: State<'_, AppState>,
    hashes: Vec<String>,
    content_paths: Option<Vec<String>>,
) -> Result<(), String> {
    if let Some(paths) = content_paths {
        for p in paths {
            let _ = state.db.unignore_path_prefix(&p);
        }
    }
    let (direct, rest): (Vec<String>, Vec<String>) = hashes
        .into_iter()
        .partition(|h| direct_download::DirectDownloadManager::is_direct_hash(h));
    if !direct.is_empty() {
        state.direct_downloads.resume(&direct).await?;
    }
    if rest.is_empty() {
        return Ok(());
    }
    let settings = state.db.get_settings()?;
    torrent_engine::resume_torrents(
        &state.qbt_client,
        Some(&state.builtin_torrent),
        &settings,
        &rest,
    )
    .await
}

#[tauri::command]
async fn qbt_delete_torrents(
    state: State<'_, AppState>,
    hashes: Vec<String>,
    delete_files: bool,
) -> Result<(), String> {
    let (direct, remaining): (Vec<String>, Vec<String>) = hashes
        .into_iter()
        .partition(|h| direct_download::DirectDownloadManager::is_direct_hash(h));
    if !direct.is_empty() {
        state.direct_downloads.delete(&direct, delete_files).await?;
    }
    if remaining.is_empty() {
        return Ok(());
    }
    let settings = state.db.get_settings()?;
    torrent_engine::delete_torrents(
        &state.qbt_client,
        Some(&state.builtin_torrent),
        &settings,
        &remaining,
        delete_files,
    )
    .await
}

#[tauri::command]
async fn qbt_recheck_torrents(
    state: State<'_, AppState>,
    hashes: Vec<String>,
) -> Result<(), String> {
    let settings = state.db.get_settings()?;
    torrent_engine::recheck_torrents(
        &state.qbt_client,
        Some(&state.builtin_torrent),
        &settings,
        &hashes,
    )
    .await
}

#[tauri::command]
async fn qbt_set_location(
    state: State<'_, AppState>,
    hash: String,
    location: String,
    move_files: bool,
) -> Result<(), String> {
    let settings = state.db.get_settings()?;
    torrent_engine::set_torrent_location(
        &state.qbt_client,
        Some(&state.builtin_torrent),
        &settings,
        &hash,
        &location,
        move_files,
    )
    .await
}

async fn add_torrent_and_cache_match(
    state: &AppState,
    settings: &AppSettings,
    magnet: &str,
    save_path: Option<&str>,
    paused: bool,
    sequential: bool,
    category: Option<&str>,
    torrent_url: Option<&str>,
    hash: Option<&str>,
    title: Option<&str>,
    year: Option<i32>,
    resolution: Option<String>,
    tmdb_id: Option<i64>,
    media_type: Option<&str>,
    only_files: Option<Vec<usize>>,
) -> Result<(), String> {
    let mut added_via_torrent = false;
    if let Some(t_url) = torrent_url {
        if !t_url.trim().is_empty() {
            let downloaded_bytes = match shared_http_client().get(t_url.trim()).send().await {
                Ok(resp) if resp.status().is_success() => resp.bytes().await.ok().map(|b| b.to_vec()),
                _ => None,
            };
            if let Some(bytes) = downloaded_bytes {
                let fname = format!("{}.torrent", hash.unwrap_or("movie"));
                if torrent_engine::add_torrent_bytes_with_files(
                    &state.qbt_client,
                    Some(&state.builtin_torrent),
                    settings,
                    bytes,
                    &fname,
                    save_path,
                    paused,
                    sequential,
                    only_files.clone(),
                )
                .await
                .is_ok()
                {
                    added_via_torrent = true;
                }
            }
        }
    }

    if !added_via_torrent {
        if torrent_engine::use_builtin(settings) {
            state
                .builtin_torrent
                .add_magnet(magnet, save_path, paused, sequential, only_files)
                .await?;
        } else {
            torrent_engine::add_magnet(
                &state.qbt_client,
                Some(&state.builtin_torrent),
                settings,
                magnet,
                save_path,
                paused,
                category,
                sequential,
            )
            .await?;
        }
    }

    if let Some(h) = hash.filter(|s| !s.trim().is_empty()) {
        let h_owned = h.to_string();
        let t_str = title.unwrap_or_default().to_string();
        let mt = media_type.unwrap_or("movie").to_string();
        let db_c = state.db.clone();
        let cache_c = state.cache_dir.clone();
        let qbt_c = state.qbt_client.clone();
        let tmdb_key = settings.effective_tmdb_api_key().to_string();

        if !t_str.trim().is_empty() || tmdb_id.is_some() {
            tauri::async_runtime::spawn(async move {
                if let Ok(m) = tmdb::fetch_torrent_tmdb_match(
                    &tmdb_key,
                    &cache_c,
                    &h_owned,
                    &t_str,
                    &mt,
                    year,
                    resolution,
                    tmdb_id,
                )
                .await
                {
                    let _ = db_c.upsert_torrent_match(&m);
                }
            });
        }
        if !paused {
            spawn_auto_subtitles_for_torrent(
                state.db.clone(),
                state.qbt_client.clone(),
                state.builtin_torrent.clone(),
                h.to_string(),
                tmdb_id,
                Some(media_type.unwrap_or("movie").to_string()),
            );
        }
        let _ = qbt_c;
    }
    Ok(())
}

#[tauri::command]
async fn qbt_add_magnet(
    state: State<'_, AppState>,
    magnet: String,
    save_path: Option<String>,
    paused: Option<bool>,
    category: Option<String>,
    torrent_url: Option<String>,
    hash: Option<String>,
    title: Option<String>,
    year: Option<i32>,
    resolution: Option<String>,
    tmdb_id: Option<i64>,
    media_type: Option<String>,
    only_files: Option<Vec<usize>>,
) -> Result<(), String> {
    let settings = state.db.get_settings()?;
    add_torrent_and_cache_match(
        &state,
        &settings,
        &magnet,
        save_path.as_deref(),
        paused.unwrap_or(false),
        false,
        category.as_deref(),
        torrent_url.as_deref(),
        hash.as_deref(),
        title.as_deref(),
        year,
        resolution,
        tmdb_id,
        media_type.as_deref(),
        only_files,
    )
    .await
}

#[tauri::command]
async fn qbt_fix_match(
    state: State<'_, AppState>,
    hash: String,
    tmdb_id: i64,
    media_type: String,
) -> Result<(), String> {
    let settings = state.db.get_settings()?;
    let existing = state.db.get_torrent_match(&hash)?;
    let resolution = existing.as_ref().and_then(|e| e.resolution.clone());
    let media_item_id = existing.and_then(|e| e.media_item_id);
    let mut matched = tmdb::fetch_torrent_tmdb_match(
        settings.effective_tmdb_api_key(),
        &state.cache_dir,
        &hash,
        "",
        &media_type,
        None,
        resolution,
        Some(tmdb_id),
    )
    .await?;
    matched.media_item_id = media_item_id;
    state.db.upsert_torrent_match(&matched)?;
    if let Some(mid) = media_item_id {
        let _ = tmdb::apply_tmdb_match(
            &state.db,
            &state.cache_dir,
            &media_type,
            tmdb_id,
            mid,
            settings.effective_tmdb_api_key(),
        )
        .await;
    }
    Ok(())
}

#[tauri::command]
fn qbt_set_torrent_type(
    state: State<AppState>,
    hash: String,
    title: String,
    media_type: String,
) -> Result<(), String> {
    state.db.set_torrent_type(&hash, &title, &media_type)
}

#[tauri::command]
fn qbt_clear_match(state: State<'_, AppState>, hash: String) -> Result<usize, String> {
    state.db.delete_torrent_match(&hash)
}

#[tauri::command]
async fn provider_search_torrents(
    state: State<'_, AppState>,
    provider: String,
    query: String,
    media_type: String,
) -> Result<Vec<UnifiedTorrentOption>, String> {
    let q = query.trim();
    if q.is_empty() {
        return Ok(vec![]);
    }
    let settings = state.db.get_settings()?;
    match provider.trim().to_lowercase().as_str() {
        "torznab" => torznab::search(&settings, q, &media_type).await,
        other => Err(format!("Unsupported provider: {}", other)),
    }
}

#[tauri::command]
async fn search_metadata_candidates(
    state: State<'_, AppState>,
    query: String,
    media_type: String,
    year: Option<i32>,
) -> Result<Vec<metadata::provider::MetaCandidate>, String> {
    let settings = state.db.get_settings()?;
    metadata::service::search_candidates(&settings, &query, &media_type, year).await
}

#[tauri::command]
async fn get_metadata_title_detail(
    state: State<'_, AppState>,
    imdb_id: Option<String>,
    tmdb_id: Option<i64>,
    media_type: String,
) -> Result<metadata::provider::MetaTitleDetail, String> {
    let settings = state.db.get_settings()?;
    let identity = models::MediaIdentity {
        imdb_id: imdb_id.clone(),
        tmdb_id,
        external_id: imdb_id.clone(),
    };
    let cache_id = identity
        .imdb_id
        .as_deref()
        .map(|s| format!("imdb:{}", s))
        .or_else(|| identity.tmdb_id.map(|id| format!("tmdb:{}", id)))
        .unwrap_or_else(|| "unknown".to_string());
    let key = format!("meta:detail:{}:{}", media_type, cache_id);
    cached_tmdb_json(&state.db, &key, 86_400, || {
        metadata::service::fetch_detail(&settings, &identity, &media_type)
    })
    .await
}

#[tauri::command]
async fn apply_metadata_match(
    state: State<'_, AppState>,
    media_id: i64,
    imdb_id: Option<String>,
    tmdb_id: Option<i64>,
    media_type: String,
) -> Result<(), String> {
    let settings = state.db.get_settings()?;
    if let (Some(tid), true) = (tmdb_id, metadata::service::is_tmdb_byok_active(&settings)) {
        return tmdb::apply_tmdb_match(
            &state.db,
            &state.cache_dir,
            settings.effective_tmdb_api_key(),
            media_id,
            tid,
            &media_type,
        )
        .await;
    }
    let identity = models::MediaIdentity {
        imdb_id: imdb_id.clone(),
        tmdb_id,
        external_id: imdb_id,
    };
    let detail = metadata::service::fetch_detail(&settings, &identity, &media_type).await?;
    metadata::service::apply_detail_to_media_item(&state.db, &state.cache_dir, media_id, &detail)
        .await
}

#[tauri::command]
async fn discover_media(
    state: State<'_, AppState>,
    query: String,
    media_type: String,
    page: Option<u32>,
    year: Option<String>,
    genres: Option<Vec<String>>,
    sort_by: Option<String>,
    language: Option<String>,
    country: Option<String>,
    limit: Option<u32>,
) -> Result<DiscoverResponse, String> {
    let settings = state.db.get_settings()?;
    if metadata::service::is_tmdb_byok_active(&settings) {
        return tmdb::discover_search(
            &state.db,
            settings.effective_tmdb_api_key(),
            &query,
            &media_type,
            page,
            year.as_deref(),
            genres.as_deref(),
            sort_by.as_deref(),
            language.as_deref(),
            country.as_deref(),
            limit,
        )
        .await;
    }
    let first_genre = genres.as_ref().and_then(|g| g.first()).map(|s| s.as_str());
    let catalog_id = match sort_by.as_deref() {
        Some("primary_release_date.desc") => "year",
        Some("vote_average.desc") | Some("vote_count.desc") => "imdbRating",
        _ => "top",
    };
    metadata::service::discover_via_cinemeta(
        &state.db,
        &media_type,
        catalog_id,
        page.unwrap_or(1),
        first_genre,
        Some(&query),
    )
    .await
}

#[tauri::command]
async fn search_tmdb_people(
    state: State<'_, AppState>,
    query: String,
    page: Option<u32>,
    limit: Option<u32>,
) -> Result<TmdbPeopleResponse, String> {
    let settings = state.db.get_settings()?;
    if !metadata::service::is_tmdb_byok_active(&settings) {
        return Ok(TmdbPeopleResponse {
            items: vec![],
            page: page.unwrap_or(1),
            total_pages: 1,
            total_results: 0,
        });
    }
    tmdb::search_tmdb_people(settings.effective_tmdb_api_key(), &query, page, limit).await
}

#[tauri::command]
fn list_want_to_download(state: State<AppState>) -> Result<Vec<WantToDownloadItem>, String> {
    state.db.list_want_to_download()
}

#[tauri::command]
async fn add_want_to_download(
    state: State<'_, AppState>,
    tmdb_id: i64,
    media_type: String,
    title: String,
    year: Option<i32>,
    overview: Option<String>,
    preferred_quality: Option<String>,
) -> Result<(), String> {
    let settings = state.db.get_settings()?;
    let endpoint = if media_type == "tv" { "tv" } else { "movie" };
    let mut item = WantToDownloadItem {
        id: 0,
        tmdb_id: Some(tmdb_id),
        imdb_id: None,
        external_key: Some(format!("tmdb:{}", tmdb_id)),
        media_type: endpoint.to_string(),
        title: title.clone(),
        year,
        director: None,
        genres: vec![],
        runtime: None,
        poster_local_path: None,
        overview,
        preferred_quality,
        added_at: String::new(),
        is_available: false,
        available_at: None,
        notified_read: false,
        notified_cleared: false,
        last_seen_season: None,
        last_seen_episode: None,
        latest_release_label: None,
        original_language: None,
        origin_country: vec![],
    };

    if let Ok(m) = tmdb::fetch_torrent_tmdb_match(
        settings.effective_tmdb_api_key(),
        &state.cache_dir,
        &format!("wish_{}_{}", endpoint, tmdb_id),
        &title,
        endpoint,
        year,
        None,
        Some(tmdb_id),
    )
    .await
    {
        item.title = m.title;
        item.year = m.year.or(year);
        item.director = m.director;
        item.genres = m.genres;
        item.runtime = m.runtime;
        item.poster_local_path = m.poster_local_path;
    }

    if let Some((lang, countries)) =
        tmdb::fetch_title_facets(settings.effective_tmdb_api_key(), tmdb_id, endpoint).await
    {
        item.original_language = lang;
        item.origin_country = countries;
    }

    state.db.upsert_want_to_download(&item)?;

    // For TV shows, baseline the latest currently available episode/season pack so we only
    // trigger an unread notification when a *newer* episode or season pack arrives.
    if endpoint == "tv" {
        if let Ok(opts) = search_torrents_for_title(
            state.clone(),
            tmdb_id,
            None,
            "tv".to_string(),
            item.title.clone(),
            item.year,
            None,
            None,
            None,
        )
        .await
        {
            let filtered_opts: Vec<UnifiedTorrentOption> = opts
                .into_iter()
                .filter(|opt| {
                    quality_matches_notification_filter(
                        &settings.notification_quality,
                        &opt.quality,
                        &opt.title,
                    )
                })
                .collect();
            if let Some((s, e, label)) = compute_highest_tv_release(&filtered_opts) {
                let _ = state.db.set_want_to_download_tv_progress(
                    tmdb_id,
                    "tv",
                    s,
                    e,
                    &label,
                    true,
                );
            }
        }
    }

    Ok(())
}

#[tauri::command]
fn remove_want_to_download(
    state: State<AppState>,
    tmdb_id: i64,
    media_type: String,
) -> Result<(), String> {
    state.db.remove_want_to_download(tmdb_id, &media_type)
}

#[derive(serde::Deserialize)]
struct AvailabilityCheckInput {
    tmdb_id: i64,
    #[serde(default)]
    imdb_id: Option<String>,
    media_type: String,
    title: String,
    year: Option<i32>,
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

fn quality_matches_notification_filter(filter: &str, quality: &str, title: &str) -> bool {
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

async fn check_availability_internal(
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
fn mark_title_available(
    state: State<'_, AppState>,
    media_type: String,
    tmdb_id: i64,
) -> Result<(), String> {
    let cache_key = format!("avail:{}:{}:any", media_type, tmdb_id);
    state.db.set_cached_response(&cache_key, "1", 6 * 3600);
    Ok(())
}

#[tauri::command]
async fn check_discover_availability(
    state: State<'_, AppState>,
    items: Vec<AvailabilityCheckInput>,
) -> Result<std::collections::HashMap<String, bool>, String> {
    check_availability_internal(state, items, true, None, false, true).await
}

/// Manual "Check availability" recheck: bypasses cached negative answers,
/// searches the same sources as the detail page (including Stremio add-ons),
/// caches the fresh result, and syncs Notifying rows.
#[tauri::command]
async fn recheck_discover_availability(
    state: State<'_, AppState>,
    items: Vec<AvailabilityCheckInput>,
) -> Result<std::collections::HashMap<String, bool>, String> {
    check_availability_internal(state, items, true, None, true, true).await
}

fn compute_highest_tv_release(options: &[UnifiedTorrentOption]) -> Option<(i32, i32, String)> {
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

#[cfg(windows)]
fn win_startup_reg_get() -> bool {
    use windows::core::PCWSTR;
    use windows::Win32::System::Registry::{
        RegCloseKey, RegOpenKeyExW, RegQueryValueExW, HKEY, HKEY_CURRENT_USER, KEY_READ,
    };

    let subkey: Vec<u16> = "Software\\Microsoft\\Windows\\CurrentVersion\\Run\0"
        .encode_utf16()
        .collect();
    let value_name: Vec<u16> = "Watchflow\0".encode_utf16().collect();
    unsafe {
        let mut hkey = HKEY::default();
        if RegOpenKeyExW(
            HKEY_CURRENT_USER,
            PCWSTR(subkey.as_ptr()),
            0,
            KEY_READ,
            &mut hkey,
        )
        .is_err()
        {
            return false;
        }
        let res = RegQueryValueExW(
            hkey,
            PCWSTR(value_name.as_ptr()),
            None,
            None,
            None,
            None,
        );
        let _ = RegCloseKey(hkey);
        res.is_ok()
    }
}

#[cfg(windows)]
fn win_startup_reg_set(enabled: bool) -> Result<(), String> {
    use windows::core::PCWSTR;
    use windows::Win32::System::Registry::{
        RegCloseKey, RegDeleteValueW, RegOpenKeyExW, RegSetValueExW, HKEY, HKEY_CURRENT_USER,
        KEY_WRITE, REG_SZ,
    };

    let subkey: Vec<u16> = "Software\\Microsoft\\Windows\\CurrentVersion\\Run\0"
        .encode_utf16()
        .collect();
    let value_name: Vec<u16> = "Watchflow\0".encode_utf16().collect();

    unsafe {
        let mut hkey = HKEY::default();
        RegOpenKeyExW(
            HKEY_CURRENT_USER,
            PCWSTR(subkey.as_ptr()),
            0,
            KEY_WRITE,
            &mut hkey,
        )
        .ok()
        .map_err(|e| format!("Failed to open Windows Run registry key: {}", e))?;

        let result = if enabled {
            let exe_path = std::env::current_exe()
                .map_err(|e| format!("Failed to resolve executable path: {}", e))?;
            let cmd = format!("\"{}\"", exe_path.to_string_lossy());
            let wide: Vec<u16> = cmd.encode_utf16().chain(std::iter::once(0)).collect();
            let bytes =
                std::slice::from_raw_parts(wide.as_ptr() as *const u8, wide.len() * 2);
            RegSetValueExW(
                hkey,
                PCWSTR(value_name.as_ptr()),
                0,
                REG_SZ,
                Some(bytes),
            )
            .ok()
            .map_err(|e| format!("Failed to enable startup entry: {}", e))
        } else {
            let _ = RegDeleteValueW(hkey, PCWSTR(value_name.as_ptr()));
            Ok(())
        };

        let _ = RegCloseKey(hkey);
        result
    }
}

#[tauri::command]
fn get_launch_at_startup() -> bool {
    #[cfg(windows)]
    {
        win_startup_reg_get()
    }
    #[cfg(not(windows))]
    {
        false
    }
}

#[tauri::command]
fn set_launch_at_startup(enabled: bool) -> Result<bool, String> {
    #[cfg(windows)]
    {
        win_startup_reg_set(enabled)?;
        Ok(win_startup_reg_get())
    }
    #[cfg(not(windows))]
    {
        let _ = enabled;
        Ok(false)
    }
}

#[tauri::command]
async fn refresh_wishlist_availability(
    app: tauri::AppHandle,
    state: State<'_, AppState>,
    baseline_only: Option<bool>,
) -> Result<Vec<WantToDownloadItem>, String> {
    use tauri_plugin_notification::NotificationExt;

    let baseline = baseline_only.unwrap_or(false);
    let settings = state.db.get_settings()?;
    let mut items = state.db.list_want_to_download()?;

    // Backfill missing metadata (poster, director, genres) for any wishlist items
    for item in &mut items {
        let missing_poster = item
            .poster_local_path
            .as_deref()
            .map(|p| p.trim().is_empty() || !std::path::Path::new(p).exists())
            .unwrap_or(true);
        let missing_meta = item.director.is_none() || item.genres.is_empty();
        if missing_poster || missing_meta {
            let Some(tid) = item.tmdb_id else {
                continue;
            };
            let endpoint = if item.media_type == "tv" { "tv" } else { "movie" };
            if let Ok(m) = tmdb::fetch_torrent_tmdb_match(
                settings.effective_tmdb_api_key(),
                &state.cache_dir,
                &format!("wish_{}_{}", endpoint, tid),
                &item.title,
                endpoint,
                item.year,
                None,
                Some(tid),
            )
            .await
            {
                item.title = m.title;
                item.year = m.year.or(item.year);
                if m.director.is_some() {
                    item.director = m.director;
                }
                if !m.genres.is_empty() {
                    item.genres = m.genres;
                }
                if m.runtime.is_some() {
                    item.runtime = m.runtime;
                }
                if m.poster_local_path.is_some() {
                    item.poster_local_path = m.poster_local_path;
                }
                let _ = state.db.upsert_want_to_download(item);
            }
        }
    }

    let movie_inputs: Vec<AvailabilityCheckInput> = items
        .iter()
        .filter(|i| i.media_type != "tv")
        .filter_map(|i| {
            i.tmdb_id.map(|tid| AvailabilityCheckInput {
                tmdb_id: tid,
                imdb_id: i.imdb_id.clone(),
                media_type: i.media_type.clone(),
                title: i.title.clone(),
                year: i.year,
            })
        })
        .collect();

    if !movie_inputs.is_empty() {
        let map = check_availability_internal(
            state.clone(),
            movie_inputs,
            false,
            Some(&settings.notification_quality),
            false,
            true,
        )
        .await?;
        for i in items.iter().filter(|i| i.media_type != "tv") {
            let Some(tid) = i.tmdb_id else {
                continue;
            };
            let key = format!("{}-{}", i.media_type, tid);
            if let Some(&avail) = map.get(&key) {
                let _ = state.db.set_want_to_download_availability(
                    tid,
                    &i.media_type,
                    avail,
                    baseline,
                );
            }
        }
    }

    for i in items.iter().filter(|i| i.media_type == "tv") {
        let Some(tid) = i.tmdb_id else {
            continue;
        };
        if let Ok(opts) = search_torrents_for_title(
            state.clone(),
            tid,
            i.imdb_id.clone(),
            "tv".to_string(),
            i.title.clone(),
            i.year,
            None,
            None,
            None,
        )
        .await
        {
            let filtered_opts: Vec<UnifiedTorrentOption> = opts
                .into_iter()
                .filter(|opt| {
                    quality_matches_notification_filter(
                        &settings.notification_quality,
                        &opt.quality,
                        &opt.title,
                    )
                })
                .collect();
            if let Some((s, e, label)) = compute_highest_tv_release(&filtered_opts) {
                let _ = state.db.set_want_to_download_tv_progress(
                    tid,
                    &i.media_type,
                    s,
                    e,
                    &label,
                    baseline,
                );
            } else {
                let _ = state.db.set_want_to_download_availability(
                    tid,
                    &i.media_type,
                    false,
                    baseline,
                );
            }
        }
    }

    let updated = state.db.list_want_to_download()?;

    // Fire Windows desktop notification for items that newly became available or got a new TV episode/pack
    let mut newly_ready: Vec<String> = Vec::new();
    for u in &updated {
        if !u.is_available || u.notified_read {
            continue;
        }
        let prev = items
            .iter()
            .find(|p| p.tmdb_id == u.tmdb_id && p.media_type == u.media_type);
        let changed = match prev {
            Some(p) => {
                !p.is_available
                    || (u.media_type == "tv" && u.latest_release_label != p.latest_release_label)
            }
            None => true,
        };
        if changed {
            if u.media_type == "tv" {
                if let Some(lbl) = &u.latest_release_label {
                    newly_ready.push(format!("{} ({})", u.title, lbl));
                    continue;
                }
            }
            newly_ready.push(u.title.clone());
        }
    }

    if !baseline && !newly_ready.is_empty() {
        let body = if newly_ready.len() == 1 {
            format!("{} is now available to download.", newly_ready[0])
        } else {
            format!(
                "{} new releases available: {}",
                newly_ready.len(),
                newly_ready.join(", ")
            )
        };
        let _ = app
            .notification()
            .builder()
            .title("Watchflow")
            .body(&body)
            .show();
    }

    Ok(updated)
}

#[tauri::command]
fn mark_wishlist_notification_read(
    state: State<AppState>,
    tmdb_id: Option<i64>,
    media_type: Option<String>,
) -> Result<(), String> {
    state
        .db
        .mark_wishlist_notification_read(tmdb_id, media_type.as_deref())
}

#[tauri::command]
fn clear_wishlist_notification(
    state: State<AppState>,
    tmdb_id: Option<i64>,
    media_type: Option<String>,
) -> Result<(), String> {
    state
        .db
        .clear_want_to_download_notification(tmdb_id, media_type.as_deref())
}

#[tauri::command]
async fn get_director_avatars(
    state: State<'_, AppState>,
    names: Vec<String>,
) -> Result<std::collections::HashMap<String, Option<String>>, String> {
    let settings = state.db.get_settings()?;
    if !metadata::service::is_tmdb_byok_active(&settings) {
        return Ok(std::collections::HashMap::new());
    }
    Ok(tmdb::fetch_director_avatars(settings.effective_tmdb_api_key(), &state.cache_dir, names).await)
}

#[tauri::command]
async fn get_tmdb_person_filmography(
    state: State<'_, AppState>,
    name: String,
) -> Result<TmdbPersonProfile, String> {
    let settings = state.db.get_settings()?;
    if metadata::service::is_tmdb_byok_active(&settings) {
        return tmdb::fetch_person_filmography(&state.db, settings.effective_tmdb_api_key(), &name).await;
    }
    metadata::service::fetch_person_filmography_fallback(&state.db, &name).await
}

async fn cached_tmdb_json<T, F, Fut>(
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

#[tauri::command]
async fn get_tmdb_tv_seasons(
    state: State<'_, AppState>,
    tmdb_id: i64,
) -> Result<Vec<TmdbTvSeason>, String> {
    let settings = state.db.get_settings()?;
    let key = format!("tmdb:tv_seasons:{}", tmdb_id);
    cached_tmdb_json(&state.db, &key, 86_400, || {
        tmdb::fetch_tv_seasons(settings.effective_tmdb_api_key(), tmdb_id)
    })
    .await
}

#[tauri::command]
async fn get_tmdb_tv_season_episodes(
    state: State<'_, AppState>,
    tmdb_id: i64,
    season_number: i32,
) -> Result<Vec<TmdbTvEpisode>, String> {
    let settings = state.db.get_settings()?;
    let key = format!("tmdb:tv_ep:{}:{}", tmdb_id, season_number);
    cached_tmdb_json(&state.db, &key, 86_400, || {
        tmdb::fetch_tv_season_episodes(settings.effective_tmdb_api_key(), tmdb_id, season_number)
    })
    .await
}

/// Loads a TV show's episode list from TMDB (seasons via `fetch_tv_seasons`,
/// which excludes specials/season 0, episodes ascending inside each season).
/// Uses the same cache keys as the Episodes tab (`tmdb:tv_seasons:<id>`,
/// `tmdb:tv_ep:<id>:<season>`, 86_400 s). Returns an empty list when the list
/// cannot be loaded: never a partial list, so callers can treat empty as
/// "episode list unavailable".
async fn resolve_tmdb_episodes(state: &AppState, tmdb_id: i64) -> Vec<models::EpisodeSeed> {
    let Ok(settings) = state.db.get_settings() else {
        return Vec::new();
    };
    let api_key = settings.effective_tmdb_api_key().to_string();
    let seasons_key = format!("tmdb:tv_seasons:{}", tmdb_id);
    let seasons = match cached_tmdb_json(&state.db, &seasons_key, 86_400, || {
        tmdb::fetch_tv_seasons(&api_key, tmdb_id)
    })
    .await
    {
        Ok(s) => s,
        Err(_) => return Vec::new(),
    };
    if seasons.is_empty() {
        return Vec::new();
    }
    let mut seeds = Vec::new();
    for season in seasons {
        let ep_key = format!("tmdb:tv_ep:{}:{}", tmdb_id, season.season_number);
        let episodes = match cached_tmdb_json(&state.db, &ep_key, 86_400, || {
            tmdb::fetch_tv_season_episodes(&api_key, tmdb_id, season.season_number)
        })
        .await
        {
            Ok(e) => e,
            // Never use a partial list: if any season fails, treat the whole
            // list as unavailable.
            Err(_) => return Vec::new(),
        };
        for ep in episodes {
            if ep.season_number <= 0 {
                continue;
            }
            seeds.push(models::EpisodeSeed {
                season_number: ep.season_number,
                episode_number: ep.episode_number,
                episode_title: Some(ep.name),
                runtime: ep.runtime,
            });
        }
    }
    seeds
}

/// Loads a TV show's episode list as backfill seeds for a user-initiated
/// Completed. Returns an empty list for movies or when the list cannot be
/// loaded, in which case only the status and local files are set
/// (plan §1.2.1 note).
async fn resolve_show_episodes(state: &AppState, media_id: i64) -> Vec<models::EpisodeSeed> {
    let Ok(detail) = state.db.get_media_detail(media_id) else {
        return Vec::new();
    };
    if detail.item.media_type != "tv" {
        return Vec::new();
    }
    let Some(tmdb_id) = detail.item.tmdb_id else {
        return Vec::new();
    };
    resolve_tmdb_episodes(state, tmdb_id).await
}

fn subtitle_cache_path(
    cache_dir: &std::path::Path,
    tmdb_id: Option<i64>,
    media_id: Option<i64>,
    media_type: &str,
    season: Option<i32>,
    episode: Option<i32>,
    lang: &str,
    file_name: &str,
) -> PathBuf {
    let key = format!(
        "{}|{}|{}|{:?}|{:?}|{}|{}",
        tmdb_id.unwrap_or(0),
        if tmdb_id.is_some() { 0 } else { media_id.unwrap_or(0) },
        media_type,
        season,
        episode,
        lang.trim().to_lowercase(),
        file_name.trim().to_lowercase(),
    );
    let mut hash: u64 = 0xcbf29ce484222325;
    for b in key.as_bytes() {
        hash ^= *b as u64;
        hash = hash.wrapping_mul(0x100000001b3);
    }
    cache_dir
        .join("subtitles")
        .join(format!("sub_{:016x}.json", hash))
}

fn resolve_subtitle_context(
    state: &AppState,
    media_id: Option<i64>,
    tmdb_id: Option<i64>,
    media_type: Option<String>,
    file_path: &str,
    language: Option<String>,
    default_language: &str,
) -> Result<(Option<i64>, String, String, String, String), String> {
    let (resolved_tmdb_id, resolved_mt, fallback_title) = if let Some(mid) = media_id {
        let detail = state.db.get_media_detail(mid)?;
        (
            detail.item.tmdb_id.or(tmdb_id),
            detail.item.media_type,
            detail.item.title,
        )
    } else {
        (
            tmdb_id,
            media_type.unwrap_or_else(|| "movie".to_string()),
            String::new(),
        )
    };
    let lang = language
        .filter(|l| !l.trim().is_empty())
        .unwrap_or_else(|| default_language.to_string());
    let file_name = std::path::Path::new(file_path)
        .file_name()
        .and_then(|s| s.to_str())
        .unwrap_or(&fallback_title)
        .to_string();
    Ok((resolved_tmdb_id, resolved_mt, fallback_title, lang, file_name))
}

#[tauri::command]
fn get_cached_subtitles(
    state: State<'_, AppState>,
    media_id: Option<i64>,
    tmdb_id: Option<i64>,
    media_type: Option<String>,
    file_path: String,
    season: Option<i32>,
    episode: Option<i32>,
    language: Option<String>,
) -> Result<Option<Vec<SubtitleOption>>, String> {
    let settings = state.db.get_settings()?;
    let (resolved_tmdb_id, resolved_mt, _fallback_title, lang, file_name) =
        resolve_subtitle_context(
            &state,
            media_id,
            tmdb_id,
            media_type,
            &file_path,
            language,
            &settings.subtitle_language,
        )?;
    let cache_path = subtitle_cache_path(
        &state.cache_dir,
        resolved_tmdb_id,
        media_id,
        &resolved_mt,
        season,
        episode,
        &lang,
        &file_name,
    );
    if !cache_path.exists() {
        return Ok(None);
    }
    let raw = match std::fs::read_to_string(&cache_path) {
        Ok(s) => s,
        Err(_) => return Ok(None),
    };
    Ok(serde_json::from_str::<Vec<SubtitleOption>>(&raw).ok())
}

#[tauri::command]
async fn search_subtitles(
    state: State<'_, AppState>,
    media_id: Option<i64>,
    tmdb_id: Option<i64>,
    media_type: Option<String>,
    file_path: String,
    season: Option<i32>,
    episode: Option<i32>,
    language: Option<String>,
    force_refresh: Option<bool>,
) -> Result<Vec<SubtitleOption>, String> {
    let settings = state.db.get_settings()?;
    let (resolved_tmdb_id, resolved_mt, _fallback_title, lang, file_name) =
        resolve_subtitle_context(
            &state,
            media_id,
            tmdb_id,
            media_type,
            &file_path,
            language,
            &settings.subtitle_language,
        )?;

    let cache_path = subtitle_cache_path(
        &state.cache_dir,
        resolved_tmdb_id,
        media_id,
        &resolved_mt,
        season,
        episode,
        &lang,
        &file_name,
    );

    if !force_refresh.unwrap_or(false) && cache_path.exists() {
        if let Ok(raw) = std::fs::read_to_string(&cache_path) {
            if let Ok(cached) = serde_json::from_str::<Vec<SubtitleOption>>(&raw) {
                return Ok(cached);
            }
        }
    }

    if settings.subdl_api_key.trim().is_empty() {
        return Err("Add a SubDL API key in Settings to search subtitles.".to_string());
    }

    let imdb_id = if let Some(tid) = resolved_tmdb_id {
        tmdb::get_imdb_id(settings.effective_tmdb_api_key(), tid, &resolved_mt).await
    } else {
        None
    };

    if resolved_tmdb_id.is_none() && imdb_id.is_none() {
        return Err("Title has no TMDB match yet. Use Fix Match first.".to_string());
    }

    let mut list = subtitles::search_subdl(
        &settings.subdl_api_key,
        resolved_tmdb_id,
        imdb_id.as_deref(),
        &resolved_mt,
        season,
        episode,
        &lang,
        &file_name,
    )
    .await?;

    list.sort_by(|a, b| {
        b.match_score
            .cmp(&a.match_score)
            .then_with(|| b.rating.cmp(&a.rating))
    });

    if let Some(parent) = cache_path.parent() {
        let _ = std::fs::create_dir_all(parent);
    }
    if let Ok(json) = serde_json::to_string(&list) {
        let _ = std::fs::write(&cache_path, json);
    }

    Ok(list)
}

#[tauri::command]
fn list_downloaded_subtitles(
    file_path: String,
) -> std::collections::HashMap<String, String> {
    subtitles::list_downloaded_subtitles(&file_path)
}

#[tauri::command]
async fn download_subtitle(
    state: State<'_, AppState>,
    media_id: Option<i64>,
    file_path: String,
    download_url: String,
    language: String,
    season: Option<i32>,
    episode: Option<i32>,
    title: Option<String>,
) -> Result<String, String> {
    let trimmed = file_path.trim();
    // A stream without a local video file (HLS / untracked stream) has no
    // folder to save next to: keep the subtitle in the app cache so the
    // player can `sub-add` it for this session.
    let has_local_file = !trimmed.is_empty() && !player::is_stream_url(trimmed);
    let saved_path = if has_local_file {
        subtitles::download_subdl_subtitle(&download_url, trimmed, &language, season, episode)
            .await?
    } else {
        let dir = state.cache_dir.join("subtitles").join("streams");
        // Prefer the library title; streams without a library item fall back
        // to the player's title so subtitles of different shows do not share
        // one cache filename.
        let stream_title = media_id
            .and_then(|mid| state.db.get_media_detail(mid).ok())
            .map(|detail| detail.item.title)
            .or_else(|| {
                title
                    .map(|t| t.trim().to_string())
                    .filter(|t| !t.is_empty())
            })
            .unwrap_or_default();
        let stem = subtitles::stream_subtitle_stem(&stream_title, season, episode);
        subtitles::download_subdl_subtitle_for_stream(
            &download_url, &dir, &stem, &language, season, episode,
        )
        .await?
    };
    if let (Some(mid), true) = (media_id, has_local_file) {
        let _ = state.db.mark_file_has_subtitles(mid, trimmed);
    }
    Ok(saved_path)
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

async fn search_torrents_for_title_inner(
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
async fn search_torrents_for_title(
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

fn extract_magnet_btih(magnet: &str) -> Option<String> {
    let lower = magnet.to_lowercase();
    let idx = lower.find("xt=urn:btih:")?;
    let rest = &lower[idx + "xt=urn:btih:".len()..];
    let hash: String = rest.chars().take_while(|c| *c != '&').collect();
    if hash.is_empty() { None } else { Some(hash) }
}

#[tauri::command]
async fn get_tmdb_title_detail(
    state: State<'_, AppState>,
    tmdb_id: i64,
    media_type: String,
) -> Result<TmdbTitleDetail, String> {
    let settings = state.db.get_settings()?;
    let key = format!("tmdb:detail:{}:{}", media_type, tmdb_id);
    cached_tmdb_json(&state.db, &key, 86_400, || {
        tmdb::fetch_title_detail(settings.effective_tmdb_api_key(), tmdb_id, &media_type)
    })
    .await
}

#[tauri::command]
async fn resolve_tmdb_movie_by_imdb(
    state: State<'_, AppState>,
    imdb_id: String,
    title: String,
    year: Option<i32>,
) -> Result<Option<i64>, String> {
    let settings = state.db.get_settings()?;
    if let Some(id) = tmdb::find_movie_id_by_imdb(settings.effective_tmdb_api_key(), &imdb_id).await {
        return Ok(Some(id));
    }
    if !title.trim().is_empty() {
        if let Ok(candidates) =
            tmdb::search_candidates(settings.effective_tmdb_api_key(), &title, "movie", year).await
        {
            return Ok(candidates.into_iter().next().map(|c| c.tmdb_id));
        }
    }
    Ok(None)
}

fn spawn_auto_subtitles_for_torrent(
    db: Arc<Database>,
    qbt_client: reqwest::Client,
    builtin: Arc<builtin_torrent::BuiltinTorrentEngine>,
    hash: String,
    tmdb_id_hint: Option<i64>,
    media_type_hint: Option<String>,
) {
    let hash_lc = hash.trim().to_lowercase();
    if hash_lc.is_empty() {
        return;
    }
    tauri::async_runtime::spawn(async move {
        let Ok(settings) = db.get_settings() else {
            return;
        };
        if !settings.auto_download_subtitles || settings.subdl_api_key.trim().is_empty() {
            return;
        }

        // Wait up to 30s for the engine to resolve the main video file path
        let mut resolved_file = None;
        for _ in 0..20 {
            if let Ok(r) =
                stream::resolve_main_video_file(&qbt_client, Some(&builtin), &db, &hash_lc).await
            {
                if r.file_path.parent().map(|p| p.exists()).unwrap_or(false) {
                    resolved_file = Some(r);
                    break;
                }
            }
            tokio::time::sleep(std::time::Duration::from_millis(1500)).await;
        }

        let Some(resolved) = resolved_file else {
            return;
        };
        let file_path_str = resolved.file_path.to_string_lossy().to_string();

        let cached_match = db.get_torrent_match(&hash_lc).ok().flatten();
        let tmdb_id = tmdb_id_hint.or_else(|| cached_match.as_ref().and_then(|m| m.tmdb_id));
        let media_type = media_type_hint
            .or_else(|| cached_match.as_ref().map(|m| m.media_type.clone()))
            .unwrap_or_else(|| "movie".to_string());

        let parsed = parser::parse_media_path(
            &resolved.file_path,
            std::path::Path::new(""),
            if media_type == "tv" { "tv" } else { "movie" },
        );
        let imdb_id = if let Some(tid) = tmdb_id {
            tmdb::get_imdb_id(settings.effective_tmdb_api_key(), tid, &media_type).await
        } else {
            None
        };

        let _ = subtitles::auto_download_for_file(
            &settings.subdl_api_key,
            &settings.subtitle_language,
            &settings.subtitle_download_mode,
            tmdb_id,
            imdb_id.as_deref(),
            &media_type,
            &file_path_str,
            parsed.season,
            parsed.episode,
        )
        .await;
    });
}

#[tauri::command]
async fn start_direct_stream(
    state: State<'_, AppState>,
    direct_url: String,
    headers: Option<std::collections::HashMap<String, String>>,
    save_path: Option<String>,
    title: Option<String>,
    year: Option<i32>,
    media_type: Option<String>,
    tmdb_id: Option<i64>,
) -> Result<StreamSession, String> {
    let trimmed = direct_url.trim().to_string();
    if trimmed.is_empty() {
        return Err("Direct stream URL is empty".to_string());
    }
    let is_hls = trimmed.to_lowercase().contains(".m3u8");
    if is_hls {
        let needs_proxy = headers.as_ref().map(|h| !h.is_empty()).unwrap_or(false);
        let stream_url = if needs_proxy {
            let token = stream::register_direct_proxy(trimmed, headers);
            format!("http://127.0.0.1:{}/proxy/{}.m3u8", state.stream_port, token)
        } else {
            trimmed
        };
        return Ok(StreamSession {
            hash: String::new(),
            stream_url,
        });
    }

    let (dl_hash, _out_path) = state
        .direct_downloads
        .start(
            trimmed,
            headers,
            save_path,
            title.unwrap_or_else(|| "Direct Stream".to_string()),
            year,
            media_type,
            tmdb_id,
        )
        .await?;
    state.direct_downloads.request_stream(&dl_hash);

    Ok(StreamSession {
        stream_url: format!("http://127.0.0.1:{}/stream/{}", state.stream_port, dl_hash),
        hash: dl_hash,
    })
}

#[tauri::command]
async fn download_direct_media(
    state: State<'_, AppState>,
    direct_url: String,
    headers: Option<std::collections::HashMap<String, String>>,
    save_path: Option<String>,
    title: String,
    year: Option<i32>,
    media_type: Option<String>,
    tmdb_id: Option<i64>,
) -> Result<String, String> {
    let (_hash, out_path) = state
        .direct_downloads
        .start(direct_url, headers, save_path, title, year, media_type, tmdb_id)
        .await?;
    Ok(out_path)
}

/// Cancel an in-flight stream wait. For direct links this pauses the
/// underlying download (keeping the `.part` file so it can be resumed).
#[tauri::command]
async fn cancel_stream(state: State<'_, AppState>, hash: String) -> Result<(), String> {
    let key = hash.trim().to_ascii_lowercase();
    if direct_download::DirectDownloadManager::is_direct_hash(&key) {
        state.direct_downloads.pause(&[key]).await?;
    }
    Ok(())
}
#[tauri::command]
async fn start_torrent_stream(
    state: State<'_, AppState>,
    magnet: String,
    save_path: Option<String>,
    torrent_url: Option<String>,
    hash: Option<String>,
    title: Option<String>,
    year: Option<i32>,
    resolution: Option<String>,
    tmdb_id: Option<i64>,
    media_type: Option<String>,
) -> Result<StreamSession, String> {
    let settings = state.db.get_settings()?;
    let mt = media_type.as_deref().unwrap_or("movie");

    let resolved_hash = hash
        .filter(|h| !h.trim().is_empty())
        .or_else(|| extract_magnet_btih(&magnet))
        .ok_or_else(|| "Could not determine torrent info-hash for streaming.".to_string())?
        .to_lowercase();

    let effective_save_path = match save_path.filter(|s| !s.trim().is_empty()) {
        Some(sp) => Some(sp),
        None => {
            let folders = state.db.list_folders().unwrap_or_default();
            folders
                .into_iter()
                .find(|f| f.media_hint == mt)
                .map(|f| f.path)
        }
    };

    add_torrent_and_cache_match(
        &state,
        &settings,
        &magnet,
        effective_save_path.as_deref(),
        false,
        true,
        None,
        torrent_url.as_deref(),
        Some(&resolved_hash),
        title.as_deref(),
        year,
        resolution,
        tmdb_id,
        Some(mt),
        None,
    )
    .await?;

    // Ensure sequential + first/last piece priority & active state if torrent already existed
    let _ = torrent_engine::ensure_sequential_download(
        &state.qbt_client,
        Some(&state.builtin_torrent),
        &settings,
        &resolved_hash,
    )
    .await;
    let _ = torrent_engine::resume_torrents(
        &state.qbt_client,
        Some(&state.builtin_torrent),
        &settings,
        &[resolved_hash.clone()],
    )
    .await;

    Ok(StreamSession {
        stream_url: format!("http://127.0.0.1:{}/stream/{}", state.stream_port, resolved_hash),
        hash: resolved_hash,
    })
}

#[tauri::command]
async fn stream_existing_torrent(
    state: State<'_, AppState>,
    hash: String,
    tmdb_id: Option<i64>,
    media_type: Option<String>,
) -> Result<StreamSession, String> {
    let settings = state.db.get_settings()?;
    let hash_lc = hash.trim().to_lowercase();
    if hash_lc.starts_with("direct-") {
        let Some(item) = state.direct_downloads.get_item(&hash_lc) else {
            return Err("This download no longer exists.".to_string());
        };
        let st = item.state.to_ascii_lowercase();
        // Prioritize the head chunks before (re)starting workers so playback
        // starts quickly instead of buffering behind far-ahead chunks.
        state.direct_downloads.request_stream(&hash_lc);
        if st == "pauseddl" || st == "error" {
            // Streaming a paused/failed direct download resumes it so the
            // local stream proxy has data to serve.
            state.direct_downloads.resume(&[hash_lc.clone()]).await?;
            state.direct_downloads.request_stream(&hash_lc);
        }
        return Ok(StreamSession {
            stream_url: format!("http://127.0.0.1:{}/stream/{}", state.stream_port, hash_lc),
            hash: hash_lc,
        });
    }
    if hash_lc.is_empty() {
        return Err("Missing torrent hash.".to_string());
    }
    let _ = torrent_engine::ensure_sequential_download(
        &state.qbt_client,
        Some(&state.builtin_torrent),
        &settings,
        &hash_lc,
    )
    .await;
    torrent_engine::resume_torrents(
        &state.qbt_client,
        Some(&state.builtin_torrent),
        &settings,
        &[hash_lc.clone()],
    )
    .await?;
    spawn_auto_subtitles_for_torrent(
        state.db.clone(),
        state.qbt_client.clone(),
        state.builtin_torrent.clone(),
        hash_lc.clone(),
        tmdb_id,
        media_type,
    );
    Ok(StreamSession {
        stream_url: format!("http://127.0.0.1:{}/stream/{}", state.stream_port, hash_lc),
        hash: hash_lc,
    })
}

#[tauri::command]
async fn get_stream_buffer_status(
    state: State<'_, AppState>,
    hash: String,
) -> Result<StreamBufferStatus, String> {
    let settings = state.db.get_settings()?;
    let hash_lc = hash.trim().to_lowercase();
    if hash_lc.starts_with("direct-") {
        return Ok(state.direct_downloads.buffer_status(&hash_lc));
    }
    let (qbt_state, dl_speed) = torrent_engine::get_torrent_basic_state(
        &state.qbt_client,
        Some(&state.builtin_torrent),
        &settings,
        &hash_lc,
    )
    .await
    .unwrap_or_else(|_| ("connecting".to_string(), 0));

    let lc_state = qbt_state.to_ascii_lowercase();
    if lc_state == "unknown" {
        return Ok(StreamBufferStatus {
            ready: false,
            state: "missing".to_string(),
            progress_pct: 0.0,
            download_pct: 0.0,
            downloaded_bytes: 0,
            target_buffer_bytes: 20 * 1024 * 1024,
            download_speed: 0,
            file_path: None,
            error_message: Some("This download was removed from Downloads".to_string()),
        });
    }

    let resolved = match stream::resolve_main_video_file(
        &state.qbt_client,
        Some(&state.builtin_torrent),
        &state.db,
        &hash_lc,
    )
    .await
    {
        Ok(resolved) => resolved,
        Err(err) => {
            let (next_state, message) = if lc_state == "pauseddl" || lc_state == "stoppeddl" {
                (qbt_state.clone(), "Download is paused".to_string())
            } else if lc_state == "error" {
                (qbt_state.clone(), "Download failed".to_string())
            } else {
                (
                    "error".to_string(),
                    format!("Could not resolve the video file: {}", err),
                )
            };
            return Ok(StreamBufferStatus {
                ready: false,
                state: next_state,
                progress_pct: 0.0,
                download_pct: 0.0,
                downloaded_bytes: 0,
                target_buffer_bytes: 20 * 1024 * 1024,
                download_speed: dl_speed,
                file_path: None,
                error_message: Some(message),
            });
        }
    };

    let target_buffer_bytes = (resolved.file_size / 33)
        .clamp(8 * 1024 * 1024, 20 * 1024 * 1024)
        .min(resolved.file_size);
    let downloaded_bytes =
        ((resolved.file_progress.clamp(0.0, 1.0)) * resolved.file_size as f64) as u64;

    let mut head_ready = resolved.file_progress >= 0.99;
    if !head_ready {
        if torrent_engine::use_builtin(&settings) {
            head_ready = downloaded_bytes >= 2 * 1024 * 1024 || downloaded_bytes >= target_buffer_bytes;
        } else if let Ok(pieces) = torrent_engine::get_torrent_piece_states(
            &state.qbt_client,
            Some(&state.builtin_torrent),
            &settings,
            &hash_lc,
        )
        .await
        {
            if !pieces.is_empty() {
                let first_piece = (resolved.file_offset / resolved.piece_size) as usize;
                let last_piece =
                    ((resolved.file_offset + resolved.file_size.saturating_sub(1)) / resolved.piece_size)
                        as usize;
                let head_end = (first_piece + 2).min(last_piece);
                head_ready = (first_piece..=head_end)
                    .all(|idx| pieces.get(idx).copied().unwrap_or(0) == 2);
            } else {
                head_ready = true;
            }
        } else {
            head_ready = true;
        }
    }

    // A paused / failed / still-checking download must not be treated as ready
    // to play even if enough bytes are already on disk.
    let blocked = matches!(
        lc_state.as_str(),
        "pauseddl" | "stoppeddl" | "error" | "unknown" | "checkingdl"
    );
    let ready = !blocked
        && resolved.file_path.exists()
        && ((downloaded_bytes >= target_buffer_bytes && head_ready)
            || resolved.file_progress >= 0.99);
    let progress_pct = if target_buffer_bytes == 0 {
        100.0
    } else {
        ((downloaded_bytes as f64 / target_buffer_bytes as f64) * 100.0).min(100.0)
    };
    let error_message = if lc_state == "pauseddl" || lc_state == "stoppeddl" {
        Some("Download is paused".to_string())
    } else if lc_state == "error" {
        Some("Download failed".to_string())
    } else {
        None
    };

    Ok(StreamBufferStatus {
        ready,
        state: qbt_state,
        progress_pct,
        download_pct: (resolved.file_progress.clamp(0.0, 1.0) * 100.0).min(100.0),
        downloaded_bytes,
        target_buffer_bytes,
        download_speed: dl_speed,
        file_path: Some(resolved.file_path.to_string_lossy().to_string()),
        error_message,
    })
}

fn spawn_player_with_optional_sub(
    player_exe: &str,
    stream_url: &str,
    sub_path: Option<&str>,
) -> Result<(), String> {
    let mut cmd = Command::new(player_exe);
    cmd.arg(stream_url);
    if let Some(sub) = sub_path {
        let exe_lc = player_exe.to_lowercase();
        if exe_lc.contains("potplayer") {
            cmd.arg(format!("/sub={}", sub));
        } else if exe_lc.contains("mpc-") {
            cmd.arg("/sub").arg(sub);
        } else if exe_lc.contains("vlc") || exe_lc.contains("mpv") {
            cmd.arg(format!("--sub-file={}", sub));
        }
    }
    cmd.spawn()
        .map_err(|e| format!("Failed to launch player '{}': {}", player_exe, e))?;
    Ok(())
}

/// Resolves the subtitle files for one playable. Shared by the external-player
/// launch (`launch_stream_player`) and the built-in player's
/// `player_subtitles_for` command so both pick the same file:
/// 1. the preferred-language subtitle already next to the video;
/// 2. otherwise, when auto-download is on, the best SubDL match saved next to the video;
/// 3. then every other subtitle file already cached next to the video.
/// The preferred / freshly downloaded file comes first.
async fn resolve_playable_subtitles(
    db: &db::Database,
    settings: &models::AppSettings,
    stream_url: Option<&str>,
    file_path: Option<&str>,
    meta: Option<&models::PlaybackMeta>,
) -> Vec<String> {
    let Some(fp) = file_path.map(str::trim).filter(|s| !s.is_empty()) else {
        return Vec::new();
    };
    let mut preferred = subtitles::find_preferred_subtitle_on_disk(fp, &settings.subtitle_language);

    if preferred.is_none()
        && settings.auto_download_subtitles
        && !settings.subdl_api_key.trim().is_empty()
    {
        // Prefer the library context (built-in player), then the torrent's cached
        // match (external stream flow), then whatever the filename parses to.
        let mut tmdb_id: Option<i64> = None;
        let mut media_type: Option<String> = None;
        if let Some(m) = meta {
            if let Some(media_id) = m.media_item_id {
                if let Ok(detail) = db.get_media_detail(media_id) {
                    tmdb_id = detail.item.tmdb_id;
                    media_type = Some(detail.item.media_type);
                }
            }
            // Streams without a library item carry their TMDB context directly.
            if tmdb_id.is_none() {
                tmdb_id = m.tmdb_id;
            }
            if media_type.is_none() {
                media_type = m.media_type.clone();
            }
        }
        if tmdb_id.is_none() || media_type.is_none() {
            let hash_from_url = stream_url
                .and_then(|url| url.rsplit('/').next())
                .map(|s| s.trim().to_lowercase())
                .filter(|s| !s.is_empty());
            let cached_match =
                hash_from_url.and_then(|h| db.get_torrent_match(&h).ok().flatten());
            if let Some(m) = cached_match {
                tmdb_id = tmdb_id.or(m.tmdb_id);
                media_type = media_type.or(Some(m.media_type));
            }
        }
        let media_type = media_type.unwrap_or_else(|| "movie".to_string());
        let parsed = parser::parse_media_path(
            std::path::Path::new(fp),
            std::path::Path::new(""),
            if media_type == "tv" { "tv" } else { "movie" },
        );
        let season = meta
            .and_then(|m| m.season)
            .filter(|s| *s > 0)
            .or(parsed.season);
        let episode = meta
            .and_then(|m| m.episode)
            .filter(|e| *e > 0)
            .or(parsed.episode);
        let imdb_id = if let Some(tid) = tmdb_id {
            tmdb::get_imdb_id(settings.effective_tmdb_api_key(), tid, &media_type).await
        } else {
            None
        };
        let downloaded = subtitles::auto_download_for_file(
            &settings.subdl_api_key,
            &settings.subtitle_language,
            &settings.subtitle_download_mode,
            tmdb_id,
            imdb_id.as_deref(),
            &media_type,
            fp,
            season,
            episode,
        )
        .await;
        preferred = downloaded.into_iter().next();
    }

    let cached = subtitles::subtitle_files_for_video(fp, &settings.subtitle_language);
    subtitles::rank_subtitle_files(preferred.as_deref(), &cached)
}

/// Subtitle files for the playable loaded in the built-in player: the
/// preferred-language file first (SubDL auto-downloaded when auto-download is
/// on and nothing matches on disk), then every other subtitle file cached next
/// to the video. `path` is the loaded source (local file path or localhost
/// stream URL) and `meta` the library context from the snapshot; for streams
/// `meta.file_path` is the torrent's video file. Returns absolute paths, best
/// match first.
#[tauri::command]
async fn player_subtitles_for(
    state: State<'_, AppState>,
    path: Option<String>,
    meta: Option<models::PlaybackMeta>,
) -> Result<Vec<String>, String> {
    let settings = state.db.get_settings()?;
    let path = path
        .map(|p| p.trim().to_string())
        .filter(|p| !p.is_empty());
    let is_stream = path.as_deref().map(player::is_stream_url).unwrap_or(false);
    let file_path = if is_stream {
        meta.as_ref().and_then(|m| m.file_path.clone())
    } else {
        path.clone()
    };
    Ok(resolve_playable_subtitles(
        &state.db,
        &settings,
        if is_stream { path.as_deref() } else { None },
        file_path.as_deref(),
        meta.as_ref(),
    )
    .await)
}

/// Saved subtitle delay (milliseconds, ±60 s) for the playable loaded in the
/// built-in player (C4). 0 when nothing is stored. Keyed like the player's
/// subtitle lookup: local video path, or stream hash for streams without one.
#[tauri::command]
fn player_subtitle_delay_get(
    state: State<'_, AppState>,
    path: Option<String>,
    meta: Option<models::PlaybackMeta>,
) -> Result<i64, String> {
    match player::playable_file_key(path.as_deref(), meta.as_ref()) {
        Some(key) => state.db.get_subtitle_delay_ms(&key),
        None => Ok(0),
    }
}

/// Saves the subtitle delay (milliseconds) of the playable loaded in the
/// built-in player (C4); clamped to ±60 s, 0 resets it.
#[tauri::command]
fn player_subtitle_delay_set(
    state: State<'_, AppState>,
    path: Option<String>,
    meta: Option<models::PlaybackMeta>,
    delay_ms: i64,
) -> Result<(), String> {
    match player::playable_file_key(path.as_deref(), meta.as_ref()) {
        Some(key) => state.db.set_subtitle_delay_ms(&key, delay_ms),
        None => Ok(()),
    }
}

/// Built-in player preferences remembered across sessions (D4): volume,
/// playback speed and fullscreen.
#[tauri::command]
fn player_prefs_get(state: State<AppState>) -> Result<models::PlayerPrefs, String> {
    state.db.get_player_prefs()
}

/// Updates any subset of the remembered player preferences (D4). Omitted
/// fields keep their stored value; the result is clamped and sanitised.
#[tauri::command]
fn player_prefs_set(
    state: State<AppState>,
    volume: Option<u8>,
    speed: Option<f64>,
    fullscreen: Option<bool>,
) -> Result<(), String> {
    let mut prefs = state.db.get_player_prefs()?;
    if let Some(volume) = volume {
        prefs.volume = volume;
    }
    if let Some(speed) = speed {
        prefs.speed = speed;
    }
    if let Some(fullscreen) = fullscreen {
        prefs.fullscreen = fullscreen;
    }
    state.db.set_player_prefs(&prefs)
}

/// Last-used audio / subtitle track of the playable loaded in the built-in
/// player (D4). Keyed like the subtitle delay: local video path, or the
/// torrent's file / stream hash.
#[tauri::command]
fn player_track_prefs_get(
    state: State<AppState>,
    path: Option<String>,
    meta: Option<models::PlaybackMeta>,
) -> Result<models::TrackPrefs, String> {
    match player::playable_file_key(path.as_deref(), meta.as_ref()) {
        Some(key) => state.db.get_track_prefs(&key),
        None => Ok(models::TrackPrefs::default()),
    }
}

/// Remembers one track choice (`kind` = "audio" | "sub") for the playable in
/// the built-in player (D4). `value` is the track signature, "off" for
/// subtitles disabled, or null to forget it.
#[tauri::command]
fn player_track_pref_set(
    state: State<AppState>,
    path: Option<String>,
    meta: Option<models::PlaybackMeta>,
    kind: String,
    value: Option<String>,
) -> Result<(), String> {
    match player::playable_file_key(path.as_deref(), meta.as_ref()) {
        Some(key) => state.db.set_track_pref(&key, &kind, value.as_deref()),
        None => Ok(()),
    }
}

/// Replaces characters Windows forbids in file names with spaces and caps the
/// length, so a video name can become a safe screenshot file stem (D6).
fn sanitize_screenshot_stem(raw: &str) -> String {
    let cleaned: String = raw
        .chars()
        .map(|c| {
            if c.is_control()
                || matches!(c, '<' | '>' | ':' | '"' | '/' | '\\' | '|' | '?' | '*')
            {
                ' '
            } else {
                c
            }
        })
        .collect();
    let collapsed = cleaned.split_whitespace().collect::<Vec<_>>().join(" ");
    let trimmed = collapsed.trim_matches(|c: char| c == '.' || c == ' ');
    let capped: String = trimmed.chars().take(80).collect();
    let capped = capped.trim_end_matches(|c: char| c == '.' || c == ' ');
    if capped.is_empty() {
        "Screenshot".to_string()
    } else {
        capped.to_string()
    }
}

/// Name of the per-title screenshot folder (D8): `<Title> Screenshots`.
fn screenshot_folder_name(title: &str) -> String {
    let clean = sanitize_screenshot_stem(title);
    if clean == "Screenshot" && title.trim().is_empty() {
        "Screenshots".to_string()
    } else {
        format!("{} Screenshots", clean)
    }
}

/// First free path for `<stem> - <stamp>.png` (then ` (2)`, ` (3)`, ...) so
/// rapid captures never overwrite an earlier screenshot (D6).
fn next_screenshot_path(dir: &Path, stem: &str, stamp: &str) -> PathBuf {
    let base = format!("{} - {}", stem, stamp);
    let first = dir.join(format!("{}.png", base));
    if !first.exists() {
        return first;
    }
    for n in 2..=9999u32 {
        let candidate = dir.join(format!("{} ({}).png", base, n));
        if !candidate.exists() {
            return candidate;
        }
    }
    dir.join(format!("{}.png", base))
}

/// Base folder where the built-in player saves screenshots (D6): the chosen
/// folder, or the video's folder when empty. Each title gets its own
/// `<Title> Screenshots` subfolder inside it (D8).
#[tauri::command]
fn player_screenshot_dir_get(state: State<AppState>) -> Result<String, String> {
    state.db.get_screenshot_dir()
}

/// Saves the screenshot folder; blank resets it to the title folder beside the video.
#[tauri::command]
fn player_screenshot_dir_set(state: State<AppState>, dir: String) -> Result<String, String> {
    state.db.set_screenshot_dir(&dir)
}

/// Resolves where a screenshot file lives now (D8 follow-up). Returns the
/// recorded path when it still exists; otherwise looks for the same file name
/// in the `<Title> Screenshots` folder next to the recorded path, next to the
/// source video, and under the chosen base folder. Also checks any sibling
/// folder whose name ends with "Screenshots", so a capture whose title (and so
/// folder name) later changed is still found. `None` when the file is gone.
fn locate_screenshot_file(
    recorded: &Path,
    title: &str,
    custom_dir: Option<&Path>,
    source_path: Option<&Path>,
) -> Option<PathBuf> {
    if recorded.is_file() {
        return Some(recorded.to_path_buf());
    }
    let file_name = recorded.file_name()?;
    let title_folder = screenshot_folder_name(title);
    let mut bases: Vec<PathBuf> = Vec::new();
    let mut push_base = |dir: &Path| {
        if !dir.as_os_str().is_empty() && !bases.iter().any(|b| b == dir) {
            bases.push(dir.to_path_buf());
        }
    };
    if let Some(parent) = recorded.parent() {
        push_base(parent);
    }
    if let Some(dir) = custom_dir {
        push_base(dir);
    }
    if let Some(parent) = source_path.and_then(Path::parent) {
        push_base(parent);
    }
    // Moved back out of a `... Screenshots` folder into its parent folder.
    if let Some(parent) = recorded.parent() {
        let parent_name = parent
            .file_name()
            .map(|n| n.to_string_lossy().to_lowercase())
            .unwrap_or_default();
        if parent_name.trim_end().ends_with("screenshots") {
            if let Some(grand) = parent.parent() {
                let candidate = grand.join(file_name);
                if candidate.is_file() {
                    return Some(candidate);
                }
            }
        }
    }
    for base in &bases {
        let direct = base.join(&title_folder).join(file_name);
        if direct.is_file() {
            return Some(direct);
        }
    }
    for base in &bases {
        let Ok(entries) = std::fs::read_dir(base) else {
            continue;
        };
        for entry in entries.flatten() {
            let is_dir = entry.file_type().map(|t| t.is_dir()).unwrap_or(false);
            if !is_dir {
                continue;
            }
            let folder = entry.file_name();
            let folder = folder.to_string_lossy();
            if !folder.trim_end().to_lowercase().ends_with("screenshots") {
                continue;
            }
            let candidate = entry.path().join(file_name);
            if candidate.is_file() {
                return Some(candidate);
            }
        }
    }
    None
}

/// Screenshots of one title (D6), newest first. Each listed file is allowed
/// through the asset protocol so the UI can show it. A screenshot the user
/// moved into (or out of) the title's `Screenshots` folder is found again and
/// its stored path is repaired, so moving PNGs never hides them (D8 follow-up).
/// Files that cannot be found anywhere are skipped. A source path that no
/// longer exists is cleared so the menu only offers "Open in player at ..."
/// when the video is actually available (D8).
#[tauri::command]
fn list_screenshots(
    app: tauri::AppHandle,
    state: State<AppState>,
    media_item_id: i64,
) -> Result<Vec<models::ScreenshotRecord>, String> {
    let scope = app.asset_protocol_scope();
    let title = state.db.get_media_title(media_item_id)?.unwrap_or_default();
    let custom = state.db.get_screenshot_dir()?;
    let custom_dir = if custom.is_empty() {
        None
    } else {
        Some(PathBuf::from(custom))
    };
    let rows = state.db.list_screenshots(media_item_id)?;
    Ok(rows
        .into_iter()
        .filter_map(|mut row| {
            let recorded = Path::new(&row.file_path);
            let source = row
                .source_path
                .as_deref()
                .map(Path::new)
                .filter(|p| p.is_file());
            let path = locate_screenshot_file(recorded, &title, custom_dir.as_deref(), source)?;
            if path != recorded {
                let resolved = path.to_string_lossy().to_string();
                let _ = state.db.update_screenshot_path(row.id, &resolved);
                row.file_path = resolved;
            }
            let _ = scope.allow_file(&path);
            if let Some(source) = row.source_path.as_deref() {
                if !Path::new(source).is_file() {
                    row.source_path = None;
                }
            }
            Some(row)
        })
        .collect())
}

/// Outcome of deleting screenshots from the title page's Screenshots tab (D8).
#[derive(serde::Serialize, serde::Deserialize, Clone, Debug, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
struct DeleteScreenshotsResult {
    /// Rows removed (their PNG files were deleted or already gone).
    deleted: usize,
    /// Screenshots whose PNG could not be removed (e.g. locked by another app);
    /// those rows are kept so the screenshot stays listed.
    failed: usize,
}

/// Deletes screenshots (D8): removes each PNG from disk, drops its database
/// row, and withdraws it from the asset scope so the title page stops listing
/// it. A missing PNG still has its row removed; a PNG that cannot be deleted
/// keeps its row and counts as failed.
#[tauri::command]
fn delete_screenshots(
    app: tauri::AppHandle,
    state: State<AppState>,
    ids: Vec<i64>,
) -> Result<DeleteScreenshotsResult, String> {
    if ids.is_empty() {
        return Ok(DeleteScreenshotsResult {
            deleted: 0,
            failed: 0,
        });
    }
    let rows = state.db.get_screenshots_by_ids(&ids)?;
    let scope = app.asset_protocol_scope();
    let mut removable: Vec<i64> = Vec::new();
    let mut failed = 0usize;
    for row in &rows {
        let path = Path::new(&row.file_path);
        match std::fs::remove_file(path) {
            Ok(()) => {
                let _ = scope.forbid_file(path);
                removable.push(row.id);
            }
            Err(err) if err.kind() == std::io::ErrorKind::NotFound => {
                removable.push(row.id);
            }
            Err(_) => failed += 1,
        }
    }
    let deleted = state.db.delete_screenshot_rows(&removable)?;
    Ok(DeleteScreenshotsResult { deleted, failed })
}

/// Captures the current frame of the loaded video to a PNG (D6). Files go into
/// a `<Title> Screenshots` subfolder of the saved screenshot folder (D8), or of
/// the video's own folder by default; a stream with no local video file needs
/// a saved folder. The file is recorded against the loaded playable's title
/// (when tracked) with its source path and playback context, and allowed
/// through the asset protocol for the title page's Screenshots tab.
#[tauri::command]
async fn player_take_screenshot(
    app: tauri::AppHandle,
    state: State<'_, AppState>,
) -> Result<models::ScreenshotRecord, String> {
    let snapshot = player::current_snapshot();
    if !snapshot.loaded {
        return Err("Open a video before taking a screenshot.".to_string());
    }
    let source = snapshot
        .path
        .as_deref()
        .map(str::trim)
        .filter(|p| !p.is_empty())
        .ok_or_else(|| "Open a video before taking a screenshot.".to_string())?;
    let video_file: Option<PathBuf> = if player::is_stream_url(source) {
        snapshot
            .playback
            .as_ref()
            .and_then(|m| m.file_path.as_deref())
            .map(str::trim)
            .filter(|p| !p.is_empty())
            .map(PathBuf::from)
    } else {
        Some(PathBuf::from(source))
    };

    let custom_dir = state.db.get_screenshot_dir()?;
    let base_dir = if !custom_dir.is_empty() {
        Some(PathBuf::from(custom_dir))
    } else {
        video_file
            .as_deref()
            .and_then(|p| p.parent())
            .filter(|parent| !parent.as_os_str().is_empty())
            .map(Path::to_path_buf)
    };
    let Some(base_dir) = base_dir else {
        return Err("Choose a screenshot folder in the Playback tab first.".to_string());
    };
    let folder_title = snapshot
        .title
        .as_deref()
        .map(str::trim)
        .filter(|t| !t.is_empty())
        .unwrap_or("");
    let target_dir = base_dir.join(screenshot_folder_name(folder_title));
    std::fs::create_dir_all(&target_dir)
        .map_err(|e| format!("Could not create the screenshot folder: {}", e))?;

    let stem_source = video_file
        .as_deref()
        .and_then(|p| p.file_stem())
        .and_then(|s| s.to_str())
        .or(snapshot.title.as_deref())
        .unwrap_or("Screenshot");
    let stem = sanitize_screenshot_stem(stem_source);
    let stamp = chrono::Local::now()
        .format("%Y-%m-%d_%H-%M-%S")
        .to_string();
    let target = next_screenshot_path(&target_dir, &stem, &stamp);
    let target_string = target.to_string_lossy().to_string();

    player::send_session_command(serde_json::json!([
        "screenshot-to-file",
        target_string.as_str(),
        "subtitles"
    ]))
    .map_err(|e| format!("Could not take the screenshot: {}", e))?;

    // mpv writes the file on its own thread and sends no reply, so wait for the
    // PNG to appear and stay at a non-zero size before recording it.
    let mut last_size = 0u64;
    let mut stable_ticks = 0u32;
    let mut saved = false;
    for _ in 0..150 {
        tokio::time::sleep(std::time::Duration::from_millis(40)).await;
        let Ok(metadata) = std::fs::metadata(&target) else {
            continue;
        };
        if !metadata.is_file() || metadata.len() == 0 {
            continue;
        }
        if metadata.len() == last_size {
            stable_ticks += 1;
            if stable_ticks >= 3 {
                saved = true;
                break;
            }
        } else {
            last_size = metadata.len();
            stable_ticks = 0;
        }
    }
    if !saved {
        let _ = std::fs::remove_file(&target);
        return Err("The screenshot could not be saved.".to_string());
    }

    let _ = app.asset_protocol_scope().allow_file(&target);
    let position_ms = snapshot.position_ms.max(0.0).round() as i64;
    let playback = snapshot.playback.as_ref();
    let media_item_id = playback.and_then(|m| m.media_item_id);
    // Local files can be reopened straight from the Screenshots tab (D8);
    // stream URLs are session-bound, so no source path is stored for them.
    let source_path = if player::is_stream_url(source) {
        None
    } else {
        Some(source)
    };
    let record = state
        .db
        .add_screenshot(
            media_item_id,
            &target_string,
            position_ms,
            source_path,
            playback,
        )
        .or_else(|_| {
            state
                .db
                .add_screenshot(None, &target_string, position_ms, source_path, None)
        })
        .map_err(|e| {
            format!(
                "Screenshot saved, but it could not be listed under this title: {}",
                e
            )
        })?;
    Ok(record)
}

#[tauri::command]
async fn launch_stream_player(
    state: State<'_, AppState>,
    stream_url: String,
    file_path: Option<String>,
) -> Result<(), String> {
    let settings = state.db.get_settings()?;
    let configured = settings.player_path.trim().to_string();
    let sub_path = resolve_playable_subtitles(
        &state.db,
        &settings,
        Some(&stream_url),
        file_path.as_deref(),
        None,
    )
    .await
    .into_iter()
    .next();

    if !configured.is_empty() && PathBuf::from(&configured).exists() {
        return spawn_player_with_optional_sub(&configured, &stream_url, sub_path.as_deref());
    }

    // If System Default is selected, try detected media players first because HTTP URLs otherwise open in a browser
    for candidate in detect_video_players() {
        if PathBuf::from(&candidate.path).exists() {
            return spawn_player_with_optional_sub(
                &candidate.path,
                &stream_url,
                sub_path.as_deref(),
            );
        }
    }

    if let Some(fp) = file_path {
        #[cfg(target_os = "windows")]
        Command::new("cmd")
            .args(["/C", "start", "", &fp])
            .spawn()
            .map_err(|e| format!("Failed to open file: {}", e))?;
        return Ok(());
    }

    Err("No external video player found. Configure VLC, mpv, or PotPlayer in Settings to stream.".to_string())
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
fn extract_external_torrents<I: IntoIterator<Item = String>>(args: I) -> Vec<String> {
    args.into_iter()
        .filter_map(|raw| {
            let trimmed = raw.trim().trim_matches('"').to_string();
            let lower = trimmed.to_lowercase();
            if lower.starts_with("magnet:?") {
                Some(trimmed)
            } else if lower.ends_with(".torrent") && std::path::Path::new(&trimmed).exists() {
                Some(trimmed)
            } else {
                None
            }
        })
        .collect()
}

#[tauri::command]
fn take_pending_external_torrents(state: State<'_, AppState>) -> Vec<String> {
    state
        .pending_external
        .lock()
        .map(|mut q| std::mem::take(&mut *q))
        .unwrap_or_default()
}

#[tauri::command]
fn get_default_download_dir(state: State<'_, AppState>) -> String {
    if let Ok(settings) = state.db.get_settings() {
        if !settings.default_download_dir.trim().is_empty() {
            return settings.default_download_dir;
        }
    }
    state
        .builtin_torrent
        .default_output_folder()
        .to_string_lossy()
        .to_string()
}

#[tauri::command]
async fn add_external_torrent(
    state: State<'_, AppState>,
    source: String,
    save_path: Option<String>,
    stream_now: bool,
    paused: Option<bool>,
    only_files: Option<Vec<usize>>,
) -> Result<Option<StreamSession>, String> {
    let settings = state.db.get_settings()?;
    let trimmed = source.trim().to_string();
    let lower = trimmed.to_lowercase();
    let is_paused = paused.unwrap_or(false);
    let sp = save_path
        .as_deref()
        .map(|s| s.trim())
        .filter(|s| !s.is_empty());

    let resolved_hash = if lower.starts_with("magnet:?") {
        torrent_engine::add_magnet(
            &state.qbt_client,
            Some(&state.builtin_torrent),
            &settings,
            &trimmed,
            sp,
            is_paused,
            None,
            stream_now,
        )
        .await?;
        extract_magnet_btih(&trimmed)
    } else if lower.ends_with(".torrent") {
        let path = std::path::Path::new(&trimmed);
        let bytes = std::fs::read(path)
            .map_err(|e| format!("Failed to read .torrent file: {}", e))?;
        let fname = path
            .file_name()
            .and_then(|n| n.to_str())
            .unwrap_or("download.torrent")
            .to_string();
        torrent_engine::add_torrent_bytes_with_files(
            &state.qbt_client,
            Some(&state.builtin_torrent),
            &settings,
            bytes,
            &fname,
            sp,
            is_paused,
            stream_now,
            only_files,
        )
        .await?;
        None
    } else {
        return Err("Unsupported torrent source. Expected a magnet link or .torrent file.".to_string());
    };

    if stream_now {
        if let Some(hash) = resolved_hash {
            return Ok(Some(StreamSession {
                stream_url: format!("http://127.0.0.1:{}/stream/{}", state.stream_port, hash),
                hash,
            }));
        }
    }
    Ok(None)
}

#[tauri::command]
fn open_default_apps_settings() -> Result<(), String> {
    #[cfg(target_os = "windows")]
    {
        Command::new("cmd")
            .args(["/C", "start", "", "ms-settings:defaultapps"])
            .spawn()
            .map_err(|e| format!("Failed to open Windows Default Apps: {}", e))?;
        return Ok(());
    }
    #[cfg(not(target_os = "windows"))]
    {
        Err("Default apps settings shortcut is only available on Windows.".to_string())
    }
}

#[tauri::command]
fn prepare_for_update(state: tauri::State<'_, AppState>, quitting: bool) {
    state.is_quitting.store(quitting, Ordering::SeqCst);
}

#[tauri::command]
fn list_custom_lists(state: State<AppState>) -> Result<Vec<models::CustomListSummary>, String> {
    state.db.list_custom_lists()
}

#[tauri::command]
fn get_custom_list_detail(
    state: State<AppState>,
    list_id: i64,
) -> Result<models::CustomListDetail, String> {
    state.db.get_custom_list_detail(list_id)
}

#[tauri::command]
fn create_custom_list(
    state: State<AppState>,
    name: String,
    description: Option<String>,
    list_mode: String,
    list_type: Option<String>,
) -> Result<models::CustomListSummary, String> {
    state.db.create_custom_list(
        &name,
        description.as_deref(),
        &list_mode,
        list_type.as_deref().unwrap_or("media"),
    )
}

#[tauri::command]
fn update_custom_list(
    state: State<AppState>,
    list_id: i64,
    name: String,
    description: Option<String>,
    list_mode: String,
    default_view_mode: Option<String>,
    default_group_by: Option<String>,
) -> Result<models::CustomListSummary, String> {
    state.db.update_custom_list(
        list_id,
        &name,
        description.as_deref(),
        &list_mode,
        default_view_mode.as_deref(),
        default_group_by.as_deref(),
    )
}

#[tauri::command]
fn delete_custom_list(state: State<AppState>, list_id: i64) -> Result<(), String> {
    state.db.delete_custom_list(list_id)
}

#[tauri::command]
fn duplicate_custom_list(
    state: State<AppState>,
    list_id: i64,
    new_name: Option<String>,
) -> Result<models::CustomListSummary, String> {
    state
        .db
        .duplicate_custom_list(list_id, new_name.as_deref())
}

#[tauri::command]
async fn add_items_to_list(
    state: State<'_, AppState>,
    list_id: i64,
    items: Vec<models::ListMediaInput>,
) -> Result<usize, String> {
    let settings = state.db.get_settings()?;
    let tmdb_key = settings.effective_tmdb_api_key();
    let mut resolved = Vec::with_capacity(items.len());

    for item in items {
        let media_id = if let Some(mid) = item.media_item_id {
            mid
        } else if let Some(tmdb_id) = item.tmdb_id {
            let mtype = item.media_type.as_deref().unwrap_or("movie");
            let title = item.title.as_deref().unwrap_or("Untitled");
            let mid = state.db.ensure_discover_media_item(
                tmdb_id,
                mtype,
                title,
                item.year,
                item.overview.as_deref(),
            )?;
            let needs_enrich = state
                .db
                .get_media_detail(mid)
                .map(|d| {
                    d.item.poster_local_path.is_none()
                        || (mtype == "tv" && d.item.total_episodes_meta.is_none())
                })
                .unwrap_or(false);
            if needs_enrich {
                let _ = tmdb::apply_tmdb_match(
                    &state.db,
                    &state.cache_dir,
                    tmdb_key,
                    mid,
                    tmdb_id,
                    mtype,
                )
                .await;
            }
            mid
        } else {
            continue;
        };
        resolved.push((media_id, item.notes, item.tier, item.sort_order));
    }

    state.db.add_media_ids_to_list(list_id, &resolved)
}

#[tauri::command]
fn remove_items_from_list(
    state: State<AppState>,
    list_id: i64,
    media_item_ids: Vec<i64>,
) -> Result<usize, String> {
    state.db.remove_items_from_list(list_id, &media_item_ids)
}

#[tauri::command]
fn update_list_item(
    state: State<AppState>,
    list_id: i64,
    media_item_id: i64,
    notes: Option<String>,
    tier: Option<String>,
    clear_tier: Option<bool>,
) -> Result<(), String> {
    state.db.update_list_item(
        list_id,
        media_item_id,
        notes,
        tier,
        clear_tier.unwrap_or(false),
    )
}

#[tauri::command]
fn reorder_list_items(
    state: State<AppState>,
    list_id: i64,
    ordered_media_item_ids: Vec<i64>,
) -> Result<(), String> {
    state
        .db
        .reorder_list_items(list_id, &ordered_media_item_ids)
}

#[tauri::command]
fn bulk_set_list_item_tier(
    state: State<AppState>,
    list_id: i64,
    media_item_ids: Vec<i64>,
    tier: Option<String>,
) -> Result<usize, String> {
    state
        .db
        .bulk_set_list_item_tier(list_id, &media_item_ids, tier.as_deref())
}

#[tauri::command]
fn get_lists_for_media(
    state: State<AppState>,
    media_item_ids: Vec<i64>,
) -> Result<Vec<models::ListMembershipInfo>, String> {
    state.db.get_lists_for_media(&media_item_ids)
}

#[tauri::command]
fn add_people_to_list(
    state: State<AppState>,
    list_id: i64,
    people: Vec<models::ListPersonInput>,
) -> Result<usize, String> {
    state.db.add_people_to_list(list_id, &people)
}

#[tauri::command]
fn remove_people_from_list(
    state: State<AppState>,
    list_id: i64,
    person_row_ids: Vec<i64>,
) -> Result<usize, String> {
    state.db.remove_people_from_list(list_id, &person_row_ids)
}

#[tauri::command]
fn update_list_person(
    state: State<AppState>,
    list_id: i64,
    person_row_id: i64,
    notes: Option<String>,
    tier: Option<String>,
    clear_tier: Option<bool>,
) -> Result<(), String> {
    state.db.update_list_person(
        list_id,
        person_row_id,
        notes,
        tier,
        clear_tier.unwrap_or(false),
    )
}

#[tauri::command]
fn reorder_list_people(
    state: State<AppState>,
    list_id: i64,
    ordered_person_row_ids: Vec<i64>,
) -> Result<(), String> {
    state
        .db
        .reorder_list_people(list_id, &ordered_person_row_ids)
}

#[tauri::command]
fn bulk_set_list_person_tier(
    state: State<AppState>,
    list_id: i64,
    person_row_ids: Vec<i64>,
    tier: Option<String>,
) -> Result<usize, String> {
    state
        .db
        .bulk_set_list_person_tier(list_id, &person_row_ids, tier.as_deref())
}

#[tauri::command]
fn get_library_stats(
    state: State<AppState>,
    media_type: Option<String>,
    timeframe: Option<String>,
) -> Result<models::LibraryStats, String> {
    state
        .db
        .get_library_stats(media_type.as_deref(), timeframe.as_deref())
}

pub fn run() {
    let app = tauri::Builder::default()
        .plugin(tauri_plugin_single_instance::init(|app, args, _cwd| {
            let incoming = extract_external_torrents(args.into_iter().skip(1));
            if !incoming.is_empty() {
                if let Some(state) = app.try_state::<AppState>() {
                    if let Ok(mut q) = state.pending_external.lock() {
                        q.extend(incoming.clone());
                    }
                }
                let _ = app.emit("external-torrent-received", incoming);
            }
            if let Some(window) = app.get_webview_window("main") {
                let _ = window.unminimize();
                let _ = window.maximize();
                let _ = window.show();
                let _ = window.set_focus();
            }
        }))
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_updater::Builder::new().build())
        .plugin(tauri_plugin_process::init())
        .plugin(tauri_plugin_notification::init())
        .setup(|app| {
            let data_dir = app
                .path()
                .app_data_dir()
                .expect("failed to resolve app data dir");
            std::fs::create_dir_all(&data_dir).ok();

            let (_profiles_manifest, db_path) =
                profiles::ensure_profiles_initialized(&data_dir)
                    .expect("failed to initialize profiles");
            let sk_path = profiles::shared_keys_path(&data_dir);
            let cache_dir = data_dir.join("cache");
            std::fs::create_dir_all(&cache_dir).ok();

            // Safeguard: keep rolling SQLite backups on startup (most recent 5)
            if db_path.exists() {
                if let Ok(meta) = std::fs::metadata(&db_path) {
                    if meta.len() > 0 {
                        let backup_dir = data_dir.join("backups");
                        if std::fs::create_dir_all(&backup_dir).is_ok() {
                            let stamp = chrono::Local::now().format("%Y-%m-%d_%H-%M-%S");
                            let backup_path = backup_dir.join(format!("watchflow-{}.db", stamp));
                            let _ = std::fs::copy(&db_path, &backup_path);
                            if let Ok(entries) = std::fs::read_dir(&backup_dir) {
                                let mut backups: Vec<_> = entries
                                    .flatten()
                                    .map(|e| e.path())
                                    .filter(|p| {
                                        p.extension().and_then(|s| s.to_str()) == Some("db")
                                    })
                                    .collect();
                                backups.sort();
                                while backups.len() > 5 {
                                    let oldest = backups.remove(0);
                                    let _ = std::fs::remove_file(oldest);
                                }
                            }
                        }
                    }
                }
            }

            let db = Arc::new(
                Database::init_with_shared_keys(db_path, Some(sk_path.clone()))
                    .expect("failed to initialize sqlite db"),
            );
            let initial_settings = db.get_settings().ok();
            if !sk_path.exists() {
                if let Some(ref s) = initial_settings {
                    let _ = profiles::write_shared_keys(
                        &sk_path,
                        &profiles::SharedApiKeys {
                            tmdb_api_key: s.tmdb_api_key.trim().to_string(),
                            use_custom_tmdb_key: Some(s.use_custom_tmdb_key),
                            gemini_api_key: s.gemini_api_key.trim().to_string(),
                            subdl_api_key: s.subdl_api_key.trim().to_string(),
                        },
                    );
                }
            }
            let qbt_client = reqwest::Client::builder()
                .timeout(std::time::Duration::from_secs(20))
                .build()
                .expect("failed to build http client");
            let default_dl = initial_settings
                .as_ref()
                .map(|s| s.default_download_dir.trim())
                .filter(|s| !s.is_empty())
                .map(PathBuf::from)
                .or_else(|| {
                    app.path()
                        .download_dir()
                        .ok()
                        .map(|d| d.join("Watchflow"))
                })
                .unwrap_or_else(|| data_dir.join("downloads"));
            let builtin_torrent = Arc::new(builtin_torrent::BuiltinTorrentEngine::new(
                default_dl,
                &data_dir,
            ));
            if let Some(ref s) = initial_settings {
                let (dl, ul) = s.active_speed_limits();
                builtin_torrent.set_speed_limits(dl, ul);
                if torrent_engine::use_builtin(s) {
                    let bt = builtin_torrent.clone();
                    tauri::async_runtime::spawn(async move {
                        bt.warmup().await;
                    });
                }
            }
            let stream_server = tauri::async_runtime::block_on(stream::start_server(
                db.clone(),
                qbt_client.clone(),
                builtin_torrent.clone(),
            ))
            .expect("failed to start local stream server");
            let initial_external = extract_external_torrents(std::env::args().skip(1));
            let direct_downloads = Arc::new(direct_download::DirectDownloadManager::new(db.clone()));
            direct_downloads.restore();
            let db_for_facets = db.clone();
            let state = AppState {
                db,
                data_dir: data_dir.clone(),
                cache_dir,
                started_at: std::time::Instant::now(),
                watcher: Mutex::new(None),
                is_scanning: AtomicBool::new(false),
                cancel_requested: Arc::new(AtomicBool::new(false)),
                ai_cancel: Arc::new(tokio::sync::Notify::new()),
                qbt_client,
                builtin_torrent,
                qbt_matching: Arc::new(AtomicBool::new(false)),
                qbt_search_sem: Arc::new(tokio::sync::Semaphore::new(2)),
                stream_port: stream_server.port,
                pending_external: Mutex::new(initial_external),
                is_quitting: AtomicBool::new(false),
                direct_downloads,
            };
            let _ = refresh_watchers(app.handle(), &state);
            let _ = folder_icon::ensure_thumb_provider_registered();
            if let Some(win) = app.get_webview_window("main") {
                let _ = win.unminimize();
                let _ = win.maximize();
                let _ = win.show();
                let _ = win.set_focus();
            }
            app.manage(state);

            // Backfill original language / origin country for existing titles in background
            {
                let facet_key = initial_settings
                    .as_ref()
                    .map(|s| s.effective_tmdb_api_key().trim().to_string())
                    .unwrap_or_default();
                let facet_handle = app.handle().clone();
                tauri::async_runtime::spawn(async move {
                    if let Ok(n) = tmdb::backfill_language_country(&db_for_facets, &facet_key).await {
                        if n > 0 {
                            let _ = facet_handle.emit("library-facets-updated", ());
                        }
                    }
                });
            }

            // System tray icon & background download menu
            let show_item = tauri::menu::MenuItem::with_id(app, "tray_show", "Show Watchflow", true, None::<&str>)?;
            let pause_item = tauri::menu::MenuItem::with_id(app, "tray_pause_all", "Pause All Downloads", true, None::<&str>)?;
            let resume_item = tauri::menu::MenuItem::with_id(app, "tray_resume_all", "Resume All Downloads", true, None::<&str>)?;
            let quit_item = tauri::menu::MenuItem::with_id(app, "tray_quit", "Quit Watchflow", true, None::<&str>)?;
            let tray_menu = tauri::menu::Menu::with_items(
                app,
                &[&show_item, &pause_item, &resume_item, &quit_item],
            )?;
            let mut tray_builder = tauri::tray::TrayIconBuilder::with_id("watchflow-tray")
                .menu(&tray_menu)
                .tooltip("Watchflow")
                .show_menu_on_left_click(false)
                .on_menu_event(|app, event| match event.id.as_ref() {
                    "tray_show" => {
                        if let Some(win) = app.get_webview_window("main") {
                            let _ = win.unminimize();
                            let _ = win.maximize();
                            let _ = win.show();
                            let _ = win.set_focus();
                        }
                    }
                    "tray_pause_all" => {
                        if let Some(st) = app.try_state::<AppState>() {
                            let bt = st.builtin_torrent.clone();
                            tauri::async_runtime::spawn(async move {
                                let _ = bt.pause_all().await;
                            });
                        }
                    }
                    "tray_resume_all" => {
                        if let Some(st) = app.try_state::<AppState>() {
                            let bt = st.builtin_torrent.clone();
                            tauri::async_runtime::spawn(async move {
                                let _ = bt.resume_all().await;
                            });
                        }
                    }
                    "tray_quit" => {
                        if let Some(st) = app.try_state::<AppState>() {
                            st.is_quitting.store(true, Ordering::SeqCst);
                        }
                        app.exit(0);
                    }
                    _ => {}
                })
                .on_tray_icon_event(|tray, event| {
                    if let tauri::tray::TrayIconEvent::Click {
                        button: tauri::tray::MouseButton::Left,
                        button_state: tauri::tray::MouseButtonState::Up,
                        ..
                    } = event
                    {
                        if let Some(win) = tray.app_handle().get_webview_window("main") {
                            let _ = win.unminimize();
                            let _ = win.maximize();
                            let _ = win.show();
                            let _ = win.set_focus();
                        }
                    }
                });
            if let Some(icon) = app.default_window_icon() {
                tray_builder = tray_builder.icon(icon.clone());
            }
            let _ = tray_builder.build(app);

            Ok(())
        })
        .on_window_event(|window, event| {
            if window.label() == PLAYER_WINDOW_LABEL {
                // The player window owns mpv: closing it stops playback.
                if matches!(
                    event,
                    tauri::WindowEvent::CloseRequested { .. } | tauri::WindowEvent::Destroyed
                ) {
                    player::shutdown_session();
                }
                return;
            }
            if window.label() != "main" {
                return;
            }
            if let tauri::WindowEvent::CloseRequested { api, .. } = event {
                if let Some(state) = window.try_state::<AppState>() {
                    if !state.is_quitting.load(Ordering::SeqCst) {
                        let hide_to_tray = state
                            .db
                            .get_settings()
                            .map(|s| s.close_to_tray && torrent_engine::use_builtin(&s))
                            .unwrap_or(false);
                        if hide_to_tray {
                            api.prevent_close();
                            let _ = window.hide();
                        }
                    }
                }
            }
            if let tauri::WindowEvent::Destroyed = event {
                // Closing the main window closes the player too.
                destroy_player_chrome(window.app_handle());
                if let Some(player_window) = window.app_handle().get_webview_window(PLAYER_WINDOW_LABEL) {
                    let _ = player_window.close();
                }
                player::shutdown_session();
            }
        })
        .invoke_handler(tauri::generate_handler![
            player_probe,
            player_ensure,
            player_get_state,
            player_command,
            list_system_fonts,
            player_shutdown,
            player_attach,
            player_set_video_rect,
            player_set_overlay_regions,
            player_load,
            player_subtitles_for,
            player_subtitle_delay_get,
            player_subtitle_delay_set,
            player_prefs_get,
            player_prefs_set,
            player_track_prefs_get,
            player_track_pref_set,
            player_screenshot_dir_get,
            player_screenshot_dir_set,
            player_take_screenshot,
            list_screenshots,
            delete_screenshots,
            player_set_mini,
            player_is_attached,
            player_open_external,
            player_open_window,
            player_close_window,
            player_chrome_prepare,
            player_chrome_set,
            player_chrome_destroy,
            player_set_cursor_autohide,
            focus_main_window,
            get_settings,
            save_settings,
            set_speed_profile,
            test_torznab_connection,
            test_stremio_addon,
            start_direct_stream,
            download_direct_media,
            list_folders,
            add_folder,
            remove_folder,
            scan_library,
            cancel_scan,
            rematch_unmatched,
            rematch_items,
            remove_media_items,
            delete_media_from_disk,
            list_ignored_paths,
            unignore_path,
            unignore_all_paths,
            reset_library,
            list_media,
            get_media_detail,
            get_filter_options,
            set_watch_status,
            set_media_status,
            complete_title_manually,
            undo_manual_completion,
            toggle_want_to_watch,
            set_planned_priority,
            toggle_favorite,
            set_media_tier,
            clear_media_tracking,
            unlink_media_file,
            ignore_media_file,
            check_rewatch_status,
            save_entry,
            delete_entry,
            list_entries_for_media,
            get_unified_diary,
            list_all_entries,
            import_tracker_item,
            import_watched_episodes,
            save_text_file,
            get_watched_episodes,
            get_playback_state,
            save_playback_progress,
            clear_playback_state,
            dismiss_bookmark,
            list_title_bookmarks,
            list_home_shelf,
            get_show_next_episode,
            complete_playable,
            undo_playback_completion,
            mark_episode_watched,
            unmark_episode_watched,
            mark_season_watched,
            track_discover_title,
            set_mood,
            auto_categorize_moods,
            suggest_moods_with_ai,
            apply_mood_updates,
            set_file_watched,
            play_in_player,
            detect_video_players,
            open_in_explorer,
            get_file_thumbnail,
            search_tmdb,
            search_metadata_candidates,
            get_metadata_title_detail,
            apply_metadata_match,
            fix_tmdb_match,
            import_folder_as_title,
            get_tmdb_posters,
            set_custom_poster,
            apply_folder_posters,
            reset_folder_posters,
            chat_with_ai,
            cancel_ai_chat,
            qbt_list_torrents,
            qbt_pause_torrents,
            qbt_resume_torrents,
            qbt_delete_torrents,
            qbt_recheck_torrents,
            qbt_rematch_unmatched,
            qbt_set_location,
            qbt_add_magnet,
            qbt_fix_match,
            qbt_clear_match,
            qbt_set_torrent_type,
            provider_search_torrents,
            discover_media,
            search_tmdb_people,
            list_want_to_download,
            add_want_to_download,
            remove_want_to_download,
            check_discover_availability,
            recheck_discover_availability,
            mark_title_available,
            refresh_wishlist_availability,
            mark_wishlist_notification_read,
            clear_wishlist_notification,
            search_torrents_for_title,
            get_tmdb_tv_seasons,
            get_tmdb_tv_season_episodes,
            get_director_avatars,
            get_tmdb_person_filmography,
            get_launch_at_startup,
            set_launch_at_startup,
            get_cached_subtitles,
            search_subtitles,
            list_downloaded_subtitles,
            download_subtitle,
            start_torrent_stream,
            stream_existing_torrent,
            get_stream_buffer_status,
            cancel_stream,
            launch_stream_player,
            take_pending_external_torrents,
            get_default_download_dir,
            add_external_torrent,
            open_default_apps_settings,
            resolve_tmdb_movie_by_imdb,
            get_tmdb_title_detail,
            prepare_for_update,
            list_profiles,
            create_profile,
            rename_profile,
            switch_profile,
            delete_profile,
            list_custom_lists,
            get_custom_list_detail,
            create_custom_list,
            update_custom_list,
            delete_custom_list,
            duplicate_custom_list,
            add_items_to_list,
            remove_items_from_list,
            update_list_item,
            reorder_list_items,
            bulk_set_list_item_tier,
            get_lists_for_media,
            add_people_to_list,
            remove_people_from_list,
            update_list_person,
            reorder_list_people,
            bulk_set_list_person_tier,
            get_library_stats,
        ])
        .build(tauri::generate_context!())
        .expect("error while building tauri application");
    app.run(|app_handle, event| {
        // Last-resort cleanup: whichever exit path is taken (tray Quit,
        // updater relaunch, last window closed), mpv and its control pipe must
        // not outlive the app.
        if let tauri::RunEvent::Exit = event {
            // D7: if the app quits straight from the mini player, remember
            // where that small window was before the window goes away.
            let in_mini = MINI_RESTORE
                .lock()
                .map(|guard| guard.is_some())
                .unwrap_or(false);
            if in_mini {
                if let Some(window) = app_handle.get_webview_window(PLAYER_WINDOW_LABEL) {
                    if let Ok(position) = window.outer_position() {
                        if let Some(state) = app_handle.try_state::<AppState>() {
                            let _ = state.db.set_mini_position(position.x, position.y);
                        }
                    }
                }
            }
            clear_mini_restore();
            player::shutdown_session();
        }
    });
}

#[cfg(test)]
mod screenshot_path_tests {
    use super::*;

    #[test]
    fn sanitize_screenshot_stem_replaces_forbidden_characters() {
        assert_eq!(
            sanitize_screenshot_stem("Movie: Part 1/2?"),
            "Movie Part 1 2"
        );
        assert_eq!(sanitize_screenshot_stem("  ...  "), "Screenshot");
        assert_eq!(
            sanitize_screenshot_stem("  Name.2020.1080p.  "),
            "Name.2020.1080p"
        );
        assert_eq!(sanitize_screenshot_stem("a\u{0007}b"), "a b");
    }

    #[test]
    fn screenshot_folder_name_uses_title_and_screenshots_suffix() {
        assert_eq!(screenshot_folder_name("Movie"), "Movie Screenshots");
        assert_eq!(
            screenshot_folder_name("Movie: Part 1/2?"),
            "Movie Part 1 2 Screenshots"
        );
        assert_eq!(screenshot_folder_name(""), "Screenshots");
        assert_eq!(screenshot_folder_name("   "), "Screenshots");
    }

    #[test]
    fn next_screenshot_path_avoids_collisions() {
        let dir = std::env::temp_dir().join(format!(
            "watchflow-shot-test-{}-{}",
            std::process::id(),
            chrono::Utc::now().timestamp_nanos_opt().unwrap_or(0)
        ));
        std::fs::create_dir_all(&dir).unwrap();
        let first = next_screenshot_path(&dir, "Movie", "2026-01-01_10-00-00");
        assert_eq!(
            first.file_name().unwrap().to_string_lossy(),
            "Movie - 2026-01-01_10-00-00.png"
        );
        std::fs::write(&first, b"x").unwrap();
        let second = next_screenshot_path(&dir, "Movie", "2026-01-01_10-00-00");
        assert_eq!(
            second.file_name().unwrap().to_string_lossy(),
            "Movie - 2026-01-01_10-00-00 (2).png"
        );
        std::fs::write(&second, b"x").unwrap();
        let third = next_screenshot_path(&dir, "Movie", "2026-01-01_10-00-00");
        assert_eq!(
            third.file_name().unwrap().to_string_lossy(),
            "Movie - 2026-01-01_10-00-00 (3).png"
        );
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn locate_screenshot_file_finds_moved_capture() {
        let root = std::env::temp_dir().join(format!(
            "watchflow-shot-move-test-{}-{}",
            std::process::id(),
            chrono::Utc::now().timestamp_nanos_opt().unwrap_or(0)
        ));
        let video_dir = root.join("video");
        let title_dir = video_dir.join("Movie Screenshots");
        std::fs::create_dir_all(&title_dir).unwrap();

        // Moved from beside the video into the title's Screenshots folder.
        let moved = title_dir.join("Movie - 2026-01-01_10-00-00.png");
        std::fs::write(&moved, b"x").unwrap();
        let recorded = video_dir.join("Movie - 2026-01-01_10-00-00.png");
        assert_eq!(
            locate_screenshot_file(&recorded, "Movie", None, None),
            Some(moved.clone())
        );

        // Existing file is returned untouched.
        assert_eq!(
            locate_screenshot_file(&moved, "Movie", None, None),
            Some(moved.clone())
        );

        // A renamed title folder still counts when it ends with "Screenshots".
        let renamed_dir = root.join("custom").join("Old Name Screenshots");
        std::fs::create_dir_all(&renamed_dir).unwrap();
        let renamed = renamed_dir.join("Movie - 2026-01-01_13-00-00.png");
        std::fs::write(&renamed, b"x").unwrap();
        let custom = root.join("custom");
        let recorded_custom = video_dir.join("Movie - 2026-01-01_13-00-00.png");
        assert_eq!(
            locate_screenshot_file(&recorded_custom, "Movie", Some(&custom), None),
            Some(renamed.clone())
        );

        // Moving back out of the folder into the video's folder is found too.
        let back_rec = title_dir.join("Movie - 2026-01-01_11-00-00.png");
        let back_file = video_dir.join("Movie - 2026-01-01_11-00-00.png");
        std::fs::write(&back_file, b"x").unwrap();
        assert_eq!(
            locate_screenshot_file(&back_rec, "Movie", None, None),
            Some(back_file.clone())
        );

        // A file that exists nowhere is not listed.
        let gone = video_dir.join("Missing - 2026-01-01_12-00-00.png");
        assert_eq!(locate_screenshot_file(&gone, "Movie", None, None), None);

        let _ = std::fs::remove_dir_all(&root);
    }
}
