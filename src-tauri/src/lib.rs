mod availability;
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
mod commands;

use db::Database;
use notify::RecommendedWatcher;
use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, LazyLock, Mutex};
use tauri::{Emitter, Manager};

use scanner::refresh_watchers;
use commands::player_window::{
    clear_mini_restore, destroy_player_chrome, MINI_RESTORE, PLAYER_WINDOW_LABEL,
};
use commands::system::extract_external_torrents;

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
                db.clone(),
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
            let direct_downloads = Arc::new(direct_download::DirectDownloadManager::new(db.clone()));
            let stream_server = tauri::async_runtime::block_on(stream::start_server(
                db.clone(),
                qbt_client.clone(),
                builtin_torrent.clone(),
                direct_downloads.clone(),
            ))
            .expect("failed to start local stream server");
            let initial_external = extract_external_torrents(std::env::args().skip(1));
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
            commands::player::player_probe,
            commands::player::player_ensure,
            commands::player::player_get_state,
            commands::player::player_command,
            commands::settings::list_system_fonts,
            commands::player::player_shutdown,
            commands::player::player_attach,
            commands::player::player_set_video_rect,
            commands::player::player_set_overlay_regions,
            commands::player::player_load,
            commands::subtitles::player_subtitles_for,
            commands::subtitles::player_subtitle_delay_get,
            commands::subtitles::player_subtitle_delay_set,
            commands::player::player_prefs_get,
            commands::player::player_prefs_set,
            commands::player::player_track_prefs_get,
            commands::player::player_track_pref_set,
            commands::player::player_seek_thumbnail,
            commands::screenshots::player_screenshot_dir_get,
            commands::screenshots::player_screenshot_dir_set,
            commands::screenshots::player_take_screenshot,
            commands::screenshots::list_screenshots,
            commands::screenshots::delete_screenshots,
            commands::player_window::player_set_mini,
            commands::player::player_is_attached,
            commands::player::player_open_external,
            commands::player_window::player_open_window,
            commands::player_window::player_close_window,
            commands::player_window::player_chrome_prepare,
            commands::player_window::player_chrome_set,
            commands::player_window::player_chrome_destroy,
            commands::player_window::player_seek_preview_set,
            commands::player_window::player_set_cursor_autohide,
            commands::player::focus_main_window,
            commands::settings::get_settings,
            commands::settings::save_settings,
            commands::settings::set_speed_profile,
            commands::settings::test_torznab_connection,
            commands::settings::test_stremio_addon,
            commands::streams::start_direct_stream,
            commands::streams::download_direct_media,
            commands::folders::list_folders,
            commands::folders::add_folder,
            commands::folders::remove_folder,
            commands::folders::scan_library,
            commands::folders::cancel_scan,
            commands::folders::rematch_unmatched,
            commands::folders::rematch_items,
            commands::folders::remove_media_items,
            commands::folders::delete_media_from_disk,
            commands::folders::list_ignored_paths,
            commands::folders::unignore_path,
            commands::folders::unignore_all_paths,
            commands::folders::reset_library,
            commands::library::list_media,
            commands::library::get_media_detail,
            commands::library::get_filter_options,
            commands::library::set_watch_status,
            commands::library::set_media_status,
            commands::library::complete_title_manually,
            commands::library::undo_manual_completion,
            commands::library::toggle_want_to_watch,
            commands::library::set_planned_priority,
            commands::library::toggle_favorite,
            commands::library::set_media_tier,
            commands::library::clear_media_tracking,
            commands::library::unlink_media_file,
            commands::library::ignore_media_file,
            commands::library::check_rewatch_status,
            commands::entries::save_entry,
            commands::entries::delete_entry,
            commands::entries::list_entries_for_media,
            commands::entries::get_unified_diary,
            commands::entries::list_all_entries,
            commands::entries::list_diary_activity,
            commands::entries::import_tracker_item,
            commands::entries::import_watched_episodes,
            commands::entries::save_text_file,
            commands::import::read_letterboxd_export,
            commands::import::fetch_letterboxd_list,
            commands::import::import_diary_entries,
            commands::playback::get_watched_episodes,
            commands::playback::get_playback_state,
            commands::playback::save_playback_progress,
            commands::playback::clear_playback_state,
            commands::playback::dismiss_bookmark,
            commands::playback::list_title_bookmarks,
            commands::playback::list_home_shelf,
            commands::playback::get_show_next_episode,
            commands::playback::complete_playable,
            commands::playback::undo_playback_completion,
            commands::playback::mark_episode_watched,
            commands::playback::unmark_episode_watched,
            commands::playback::mark_season_watched,
            commands::discover::track_discover_title,
            commands::library::set_mood,
            commands::library::auto_categorize_moods,
            commands::library::suggest_moods_with_ai,
            commands::library::apply_mood_updates,
            commands::library::set_file_watched,
            commands::player_window::play_in_player,
            commands::player::detect_video_players,
            commands::files::open_in_explorer,
            commands::files::get_file_thumbnail,
            commands::files::read_image_data_url,
            commands::tmdb::search_tmdb,
            commands::metadata::fetch_url_metadata,
            commands::metadata::search_metadata_candidates,
            commands::metadata::get_metadata_title_detail,
            commands::metadata::apply_metadata_match,
            commands::tmdb::fix_tmdb_match,
            commands::tmdb::import_folder_as_title,
            commands::tmdb::get_tmdb_posters,
            commands::tmdb::set_custom_poster,
            commands::tmdb::set_media_poster_from_url,
            commands::tmdb::set_media_poster_from_file,
            commands::tmdb::apply_folder_posters,
            commands::tmdb::reset_folder_posters,
            commands::ai::chat_with_ai,
            commands::ai::cancel_ai_chat,
            commands::torrents::qbt_list_torrents,
            commands::torrents::qbt_pause_torrents,
            commands::torrents::qbt_resume_torrents,
            commands::torrents::qbt_delete_torrents,
            commands::torrents::qbt_recheck_torrents,
            commands::folders::qbt_rematch_unmatched,
            commands::torrents::qbt_set_location,
            commands::torrents::qbt_add_magnet,
            commands::torrents::qbt_fix_match,
            commands::torrents::qbt_clear_match,
            commands::torrents::qbt_set_torrent_type,
            commands::torrents::provider_search_torrents,
            commands::discover::discover_media,
            commands::discover::search_tmdb_people,
            commands::wishlist::list_want_to_download,
            commands::wishlist::add_want_to_download,
            commands::wishlist::remove_want_to_download,
            commands::wishlist::add_local_title_want_to_download,
            commands::wishlist::remove_local_title_want_to_download,
            commands::availability::check_discover_availability,
            commands::availability::recheck_discover_availability,
            commands::availability::mark_title_available,
            commands::wishlist::refresh_wishlist_availability,
            commands::wishlist::mark_wishlist_notification_read,
            commands::wishlist::clear_wishlist_notification,
            commands::availability::search_torrents_for_title,
            commands::tmdb::get_tmdb_tv_seasons,
            commands::tmdb::get_tmdb_tv_season_episodes,
            commands::tmdb::get_director_avatars,
            commands::tmdb::get_tmdb_person_avatars,
            commands::tmdb::get_person_filmography,
            commands::startup::get_launch_at_startup,
            commands::startup::set_launch_at_startup,
            commands::subtitles::get_cached_subtitles,
            commands::subtitles::search_subtitles,
            commands::subtitles::list_downloaded_subtitles,
            commands::subtitles::download_subtitle,
            commands::streams::start_torrent_stream,
            commands::streams::stream_existing_torrent,
            commands::streams::get_stream_buffer_status,
            commands::streams::cancel_stream,
            commands::system::launch_stream_player,
            commands::system::take_pending_external_torrents,
            commands::system::get_default_download_dir,
            commands::system::add_external_torrent,
            commands::system::open_default_apps_settings,
            commands::tmdb::resolve_tmdb_movie_by_imdb,
            commands::tmdb::get_tmdb_title_detail,
            commands::tmdb::get_title_trailer,
            commands::system::prepare_for_update,
            commands::profiles::list_profiles,
            commands::profiles::create_profile,
            commands::profiles::rename_profile,
            commands::profiles::switch_profile,
            commands::profiles::delete_profile,
            commands::lists::list_custom_lists,
            commands::lists::get_custom_list_detail,
            commands::lists::create_custom_list,
            commands::lists::update_custom_list,
            commands::lists::delete_custom_list,
            commands::lists::duplicate_custom_list,
            commands::lists::add_items_to_list,
            commands::lists::remove_items_from_list,
            commands::lists::update_list_item,
            commands::lists::reorder_list_items,
            commands::lists::bulk_set_list_item_tier,
            commands::lists::get_lists_for_media,
            commands::lists::add_people_to_list,
            commands::lists::remove_people_from_list,
            commands::lists::update_list_person,
            commands::lists::reorder_list_people,
            commands::lists::bulk_set_list_person_tier,
            commands::lists::get_library_stats,
            commands::tags::list_all_tags,
            commands::tags::rename_tag,
            commands::tags::delete_tag,
            commands::tags::bulk_update_entry_tags,
            commands::tags::bulk_update_list_tags,
            commands::entries::bulk_delete_entries,
            commands::lists::bulk_delete_custom_lists,
            commands::lists::bulk_update_custom_list_mode,
            commands::people::create_custom_title,
            commands::people::import_custom_title,
            commands::people::update_media_details,
            commands::people::delete_custom_title,
            commands::people::convert_media_to_custom_title,
            commands::people::list_unlinked_directors,
            commands::people::find_duplicate_titles,
            commands::people::save_media_credits,
            commands::people::search_local_people,
            commands::people::get_person,
            commands::people::create_person,
            commands::people::update_person,
            commands::people::link_person,
            commands::people::unlink_person_tmdb,
            commands::people::delete_person,
            commands::people::list_library_people,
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
