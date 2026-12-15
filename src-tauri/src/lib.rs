mod db;
mod folder_icon;
mod gemini;
mod models;
mod parser;
mod scanner;
mod tmdb;

use db::Database;
use models::{
    AiChatMessage, AiChatResponse, AppSettings, FilterOptions, MediaDetail, MediaItem, MediaQuery,
    ScanProgress, ScanResult, TmdbPosterOption, TmdbSearchCandidate, WatchedFolder,
};
use notify::{RecommendedWatcher, RecursiveMode, Watcher};
use std::path::PathBuf;
use std::process::Command;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use tauri::{Emitter, Manager, State};

pub struct AppState {
    pub db: Arc<Database>,
    pub cache_dir: PathBuf,
    pub watcher: Mutex<Option<RecommendedWatcher>>,
    pub is_scanning: AtomicBool,
    pub cancel_requested: Arc<AtomicBool>,
    pub ai_cancel: Arc<tokio::sync::Notify>,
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
fn get_settings(state: State<AppState>) -> Result<AppSettings, String> {
    state.db.get_settings()
}

#[tauri::command]
fn save_settings(state: State<AppState>, settings: AppSettings) -> Result<(), String> {
    state.db.save_settings(&settings)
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

    scanner::scan_all_folders(
        &app,
        &state.db,
        &state.cache_dir,
        media_type.as_deref(),
        &state.cancel_requested,
    )
    .await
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

    scanner::rematch_unmatched(&app, &state.db, &state.cache_dir, &state.cancel_requested).await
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
fn list_media(state: State<AppState>, query: MediaQuery) -> Result<Vec<MediaItem>, String> {
    state.db.list_media(&query)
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
fn get_filter_options(
    state: State<AppState>,
    media_type: Option<String>,
) -> Result<FilterOptions, String> {
    state.db.get_filter_options(media_type.as_deref())
}

#[tauri::command]
fn set_watch_status(
    state: State<AppState>,
    media_id: i64,
    status: String,
) -> Result<(), String> {
    state.db.set_watch_status(media_id, &status)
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
        if !settings.tmdb_api_key.trim().is_empty() {
            let _ = tmdb::backfill_missing_keywords(&state.db, &settings.tmdb_api_key).await;
        }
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
        Command::new("explorer")
            .args(["/select,", &file_path])
            .spawn()
            .map_err(|e| format!("Failed to open Explorer: {}", e))?;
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
    tmdb::search_candidates(&settings.tmdb_api_key, &query, &media_type, year).await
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
        &settings.tmdb_api_key,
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
    tmdb::get_tmdb_posters(&settings.tmdb_api_key, tmdb_id, &media_type).await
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
                // Ignore non-video files (e.g. poster.ico, poster.jpg, desktop.ini, .srt),
                // but include directory moves/renames so newly moved folders are scanned.
                let relevant = event.paths.iter().any(|p| {
                    parser::is_video_file(p) || p.is_dir() || p.extension().is_none()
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

#[tauri::command]
fn detect_video_players() -> Vec<DetectedPlayer> {
    let mut found = Vec::new();
    let mut candidates: Vec<(&str, PathBuf)> = vec![
        ("PotPlayer (64-bit)", PathBuf::from(r"C:\Program Files\DAUM\PotPlayer\PotPlayerMini64.exe")),
        ("PotPlayer (32-bit)", PathBuf::from(r"C:\Program Files (x86)\DAUM\PotPlayer\PotPlayerMini.exe")),
        ("VLC Media Player", PathBuf::from(r"C:\Program Files\VideoLAN\VLC\vlc.exe")),
        ("VLC Media Player (32-bit)", PathBuf::from(r"C:\Program Files (x86)\VideoLAN\VLC\vlc.exe")),
        ("mpv", PathBuf::from(r"C:\Program Files\mpv\mpv.exe")),
        ("MPC-HC", PathBuf::from(r"C:\Program Files\MPC-HC\mpc-hc64.exe")),
        ("MPC-HC (K-Lite)", PathBuf::from(r"C:\Program Files\K-Lite Codec Pack\MPC-HC64\mpc-hc64.exe")),
        ("MPC-BE", PathBuf::from(r"C:\Program Files\MPC-BE x64\mpc-be64.exe")),
    ];

    if let Ok(local_app_data) = std::env::var("LOCALAPPDATA") {
        let base = PathBuf::from(local_app_data);
        candidates.push(("mpv", base.join(r"Programs\mpv\mpv.exe")));
        candidates.push(("PotPlayer", base.join(r"Programs\PotPlayer\PotPlayerMini64.exe")));
    }

    for (name, path) in candidates {
        if path.exists() {
            found.push(DetectedPlayer {
                name: name.to_string(),
                path: path.to_string_lossy().to_string(),
            });
        }
    }
    found
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_single_instance::init(|app, _args, _cwd| {
            if let Some(window) = app.get_webview_window("main") {
                let _ = window.unminimize();
                let _ = window.show();
                let _ = window.set_focus();
            }
        }))
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_updater::Builder::new().build())
        .plugin(tauri_plugin_process::init())
        .setup(|app| {
            let data_dir = app
                .path()
                .app_data_dir()
                .expect("failed to resolve app data dir");
            std::fs::create_dir_all(&data_dir).ok();

            let db_path = data_dir.join("watchflow.db");
            let cache_dir = data_dir.join("cache");
            std::fs::create_dir_all(&cache_dir).ok();

            let db = Arc::new(Database::init(db_path).expect("failed to initialize sqlite db"));
            let state = AppState {
                db,
                cache_dir,
                watcher: Mutex::new(None),
                is_scanning: AtomicBool::new(false),
                cancel_requested: Arc::new(AtomicBool::new(false)),
                ai_cancel: Arc::new(tokio::sync::Notify::new()),
            };
            let _ = refresh_watchers(app.handle(), &state);
            let _ = folder_icon::ensure_thumb_provider_registered();
            if let Some(win) = app.get_webview_window("main") {
                if let Ok(Some(monitor)) = win.current_monitor() {
                    let work = monitor.work_area();
                    if let Ok(size) = win.outer_size() {
                        let w = size.width.min(work.size.width);
                        let h = size.height.min(work.size.height);
                        if w != size.width || h != size.height {
                            let _ = win.set_size(tauri::PhysicalSize::new(w, h));
                            let _ = win.center();
                        }
                    }
                }
            }
            app.manage(state);
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            get_settings,
            save_settings,
            list_folders,
            add_folder,
            remove_folder,
            scan_library,
            cancel_scan,
            rematch_unmatched,
            rematch_items,
            remove_media_items,
            reset_library,
            list_media,
            get_media_detail,
            get_filter_options,
            set_watch_status,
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
            fix_tmdb_match,
            import_folder_as_title,
            get_tmdb_posters,
            set_custom_poster,
            apply_folder_posters,
            reset_folder_posters,
            chat_with_ai,
            cancel_ai_chat,
        ])
        .run(tauri::generate_context!())
        .expect("error while running tauri application");
}
