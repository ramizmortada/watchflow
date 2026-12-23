use super::Database;
use crate::models::*;
use rusqlite::{params, OptionalExtension};

impl Database {
    pub fn get_settings(&self) -> Result<AppSettings, String> {
        let shared_keys = self
            .shared_keys_path
            .as_ref()
            .and_then(|p| crate::profiles::read_shared_keys(p));

        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        let mut tmdb_api_key = conn
            .query_row(
                "SELECT value FROM settings WHERE key = 'tmdb_api_key'",
                [],
                |row| row.get::<_, String>(0),
            )
            .optional()
            .map_err(|e| e.to_string())?
            .unwrap_or_default();

        if let Some(ref shared) = shared_keys {
            if !shared.tmdb_api_key.trim().is_empty() {
                tmdb_api_key = shared.tmdb_api_key.clone();
            }
        }

        let use_custom_tmdb_key = conn
            .query_row(
                "SELECT value FROM settings WHERE key = 'use_custom_tmdb_key'",
                [],
                |row| row.get::<_, String>(0),
            )
            .optional()
            .map_err(|e| e.to_string())?
            .map(|v| v == "true")
            .or_else(|| shared_keys.as_ref().and_then(|s| s.use_custom_tmdb_key))
            .unwrap_or_else(|| !tmdb_api_key.trim().is_empty());

        let player_path = conn
            .query_row(
                "SELECT value FROM settings WHERE key = 'player_path'",
                [],
                |row| row.get::<_, String>(0),
            )
            .optional()
            .map_err(|e| e.to_string())?
            .unwrap_or_default();

        let player_mode = conn
            .query_row(
                "SELECT value FROM settings WHERE key = 'player_mode'",
                [],
                |row| row.get::<_, String>(0),
            )
            .optional()
            .map_err(|e| e.to_string())?
            .filter(|mode| mode == "builtin" || mode == "external")
            .unwrap_or_else(|| "external".to_string());

        let auto_apply_folder_posters = conn
            .query_row(
                "SELECT value FROM settings WHERE key = 'auto_apply_folder_posters'",
                [],
                |row| row.get::<_, String>(0),
            )
            .optional()
            .map_err(|e| e.to_string())?
            .map(|v| v == "true")
            .unwrap_or(false);

        let mut gemini_api_key = conn
            .query_row(
                "SELECT value FROM settings WHERE key = 'gemini_api_key'",
                [],
                |row| row.get::<_, String>(0),
            )
            .optional()
            .map_err(|e| e.to_string())?
            .unwrap_or_default();

        let raw_gemini_model = conn
            .query_row(
                "SELECT value FROM settings WHERE key = 'gemini_model'",
                [],
                |row| row.get::<_, String>(0),
            )
            .optional()
            .map_err(|e| e.to_string())?
            .unwrap_or_else(|| "gemini-3.5-flash-lite".to_string());

        let gemini_model = match raw_gemini_model.as_str() {
            "" | "gemini-2.0-flash" | "gemini-2.5-flash" | "gemini-2.5-pro" | "gemini-3.1-flash-lite" | "gemini-3.1-flash-lite-preview" => {
                "gemini-3.5-flash-lite".to_string()
            }
            _ => raw_gemini_model,
        };

        let qbt_url_row = conn
            .query_row(
                "SELECT value FROM settings WHERE key = 'qbt_url'",
                [],
                |row| row.get::<_, String>(0),
            )
            .optional()
            .map_err(|e| e.to_string())?
            .filter(|s| !s.trim().is_empty());

        let has_saved_qbt_url = qbt_url_row.is_some();
        let qbt_url = qbt_url_row.unwrap_or_else(|| "http://127.0.0.1:8080".to_string());

        let qbt_username = conn
            .query_row(
                "SELECT value FROM settings WHERE key = 'qbt_username'",
                [],
                |row| row.get::<_, String>(0),
            )
            .optional()
            .map_err(|e| e.to_string())?
            .unwrap_or_default();

        let qbt_password = conn
            .query_row(
                "SELECT value FROM settings WHERE key = 'qbt_password'",
                [],
                |row| row.get::<_, String>(0),
            )
            .optional()
            .map_err(|e| e.to_string())?
            .unwrap_or_default();

        let torrent_engine = conn
            .query_row(
                "SELECT value FROM settings WHERE key = 'torrent_engine'",
                [],
                |row| row.get::<_, String>(0),
            )
            .optional()
            .map_err(|e| e.to_string())?
            .filter(|s| s == "builtin" || s == "qbittorrent")
            .unwrap_or_else(|| {
                if !qbt_username.trim().is_empty()
                    || !qbt_password.is_empty()
                    || (has_saved_qbt_url && qbt_url != "http://127.0.0.1:8080")
                {
                    "qbittorrent".to_string()
                } else {
                    "builtin".to_string()
                }
            });

        let default_download_dir = conn
            .query_row(
                "SELECT value FROM settings WHERE key = 'default_download_dir'",
                [],
                |row| row.get::<_, String>(0),
            )
            .optional()
            .map_err(|e| e.to_string())?
            .unwrap_or_default();

        let subtitle_language = conn
            .query_row(
                "SELECT value FROM settings WHERE key = 'subtitle_language'",
                [],
                |row| row.get::<_, String>(0),
            )
            .optional()
            .map_err(|e| e.to_string())?
            .filter(|s| !s.trim().is_empty())
            .unwrap_or_else(|| "Arabic,English".to_string());

        let auto_download_subtitles = conn
            .query_row(
                "SELECT value FROM settings WHERE key = 'auto_download_subtitles'",
                [],
                |row| row.get::<_, String>(0),
            )
            .optional()
            .map_err(|e| e.to_string())?
            .map(|v| v == "true")
            .unwrap_or(true);

        let subtitle_download_mode = conn
            .query_row(
                "SELECT value FROM settings WHERE key = 'subtitle_download_mode'",
                [],
                |row| row.get::<_, String>(0),
            )
            .optional()
            .map_err(|e| e.to_string())?
            .filter(|s| s == "both" || s == "fallback")
            .unwrap_or_else(|| "both".to_string());

        let mut subdl_api_key = conn
            .query_row(
                "SELECT value FROM settings WHERE key = 'subdl_api_key'",
                [],
                |row| row.get::<_, String>(0),
            )
            .optional()
            .map_err(|e| e.to_string())?
            .unwrap_or_default();

        let dl_speed_limit_kbps = conn
            .query_row(
                "SELECT value FROM settings WHERE key = 'dl_speed_limit_kbps'",
                [],
                |row| row.get::<_, String>(0),
            )
            .optional()
            .map_err(|e| e.to_string())?
            .and_then(|s| s.trim().parse::<u32>().ok())
            .unwrap_or(0);

        let ul_speed_limit_kbps = conn
            .query_row(
                "SELECT value FROM settings WHERE key = 'ul_speed_limit_kbps'",
                [],
                |row| row.get::<_, String>(0),
            )
            .optional()
            .map_err(|e| e.to_string())?
            .and_then(|s| s.trim().parse::<u32>().ok())
            .unwrap_or(0);

        let speed_profile = conn
            .query_row(
                "SELECT value FROM settings WHERE key = 'speed_profile'",
                [],
                |row| row.get::<_, String>(0),
            )
            .optional()
            .map_err(|e| e.to_string())?
            .filter(|s| s == "low" || s == "medium" || s == "high")
            .unwrap_or_else(|| "high".to_string());

        let read_u32 = |key: &str, default: u32| -> Result<u32, String> {
            conn.query_row(
                "SELECT value FROM settings WHERE key = ?1",
                params![key],
                |row| row.get::<_, String>(0),
            )
            .optional()
            .map_err(|e| e.to_string())?
            .and_then(|s| s.trim().parse::<u32>().ok())
            .map_or(Ok(default), Ok)
        };

        let speed_low_dl_kbps = read_u32("speed_low_dl_kbps", 256)?;
        let speed_low_ul_kbps = read_u32("speed_low_ul_kbps", 256)?;
        let speed_medium_dl_kbps = read_u32("speed_medium_dl_kbps", 2048)?;
        let speed_medium_ul_kbps = read_u32("speed_medium_ul_kbps", 2048)?;
        let speed_high_dl_kbps = read_u32("speed_high_dl_kbps", dl_speed_limit_kbps)?;
        let speed_high_ul_kbps = read_u32("speed_high_ul_kbps", ul_speed_limit_kbps)?;

        let close_to_tray = conn
            .query_row(
                "SELECT value FROM settings WHERE key = 'close_to_tray'",
                [],
                |row| row.get::<_, String>(0),
            )
            .optional()
            .map_err(|e| e.to_string())?
            .map(|v| v != "false")
            .unwrap_or(true);

        let torznab_url = conn
            .query_row(
                "SELECT value FROM settings WHERE key = 'torznab_url'",
                [],
                |row| row.get::<_, String>(0),
            )
            .optional()
            .map_err(|e| e.to_string())?
            .unwrap_or_default();

        let torznab_api_key = conn
            .query_row(
                "SELECT value FROM settings WHERE key = 'torznab_api_key'",
                [],
                |row| row.get::<_, String>(0),
            )
            .optional()
            .map_err(|e| e.to_string())?
            .unwrap_or_default();

        let notification_quality = conn
            .query_row(
                "SELECT value FROM settings WHERE key = 'notification_quality'",
                [],
                |row| row.get::<_, String>(0),
            )
            .optional()
            .map_err(|e| e.to_string())?
            .filter(|s| !s.trim().is_empty())
            .unwrap_or_else(|| "any".to_string());

        let show_mood_filter = conn
            .query_row(
                "SELECT value FROM settings WHERE key = 'show_mood_filter'",
                [],
                |row| row.get::<_, String>(0),
            )
            .optional()
            .map_err(|e| e.to_string())?
            .map(|v| v == "true")
            .unwrap_or(false);

        let auto_notify_up_next = conn
            .query_row(
                "SELECT value FROM settings WHERE key = 'auto_notify_up_next'",
                [],
                |row| row.get::<_, String>(0),
            )
            .optional()
            .map_err(|e| e.to_string())?
            .map(|v| v == "true")
            .unwrap_or(false);

        let stremio_addons: Vec<crate::models::StremioAddonConfig> = conn
            .query_row(
                "SELECT value FROM settings WHERE key = 'stremio_addons'",
                [],
                |row| row.get::<_, String>(0),
            )
            .optional()
            .map_err(|e| e.to_string())?
            .and_then(|raw| serde_json::from_str(&raw).ok())
            .unwrap_or_default();

        // Built-in player subtitle style (C5); missing keys use the mpv defaults.
        let read_setting = |key: &str| -> Result<Option<String>, String> {
            conn.query_row(
                "SELECT value FROM settings WHERE key = ?1",
                params![key],
                |row| row.get::<_, String>(0),
            )
            .optional()
            .map_err(|e| e.to_string())
        };
        let subtitle_font = read_setting("subtitle_font")?.unwrap_or_default();
        let subtitle_font_size = read_setting("subtitle_font_size")?
            .and_then(|v| v.trim().parse::<u32>().ok())
            .unwrap_or(38);
        let subtitle_color = read_setting("subtitle_color")?.unwrap_or_else(|| "#ffffff".to_string());
        let subtitle_outline_size = read_setting("subtitle_outline_size")?
            .and_then(|v| v.trim().parse::<f64>().ok())
            .unwrap_or(1.65);
        let subtitle_outline_color =
            read_setting("subtitle_outline_color")?.unwrap_or_else(|| "#000000".to_string());
        let subtitle_background_color =
            read_setting("subtitle_background_color")?.unwrap_or_else(|| "#000000".to_string());
        let subtitle_background_opacity = read_setting("subtitle_background_opacity")?
            .and_then(|v| v.trim().parse::<u32>().ok())
            .unwrap_or(69);
        let subtitle_position = read_setting("subtitle_position")?
            .and_then(|v| v.trim().parse::<u32>().ok())
            .unwrap_or(100);
        let subtitle_bold = read_setting("subtitle_bold")?
            .map(|v| v.trim() == "true")
            .unwrap_or(false);
        let subtitle_italic = read_setting("subtitle_italic")?
            .map(|v| v.trim() == "true")
            .unwrap_or(false);
        let subtitle_ass_override =
            read_setting("subtitle_ass_override")?.unwrap_or_else(|| "force".to_string());

        // Built-in player shortcut overrides (D1); a missing/corrupt value means "all defaults".
        let player_shortcuts: std::collections::BTreeMap<String, String> = read_setting("player_shortcuts")?
            .and_then(|raw| serde_json::from_str(&raw).ok())
            .unwrap_or_default();
        // Built-in player mouse & wheel bindings (E1); a missing/corrupt value
        // is filled with the defaults by sanitize_player_mouse_buttons below.
        let player_mouse_buttons: std::collections::BTreeMap<String, String> =
            read_setting("player_mouse_buttons")?
                .and_then(|raw| serde_json::from_str(&raw).ok())
                .unwrap_or_default();

        if let Some(ref shared) = shared_keys {
            if !shared.gemini_api_key.trim().is_empty() {
                gemini_api_key = shared.gemini_api_key.clone();
            }
            if !shared.subdl_api_key.trim().is_empty() {
                subdl_api_key = shared.subdl_api_key.clone();
            }
        }

        let mut settings = AppSettings {
            tmdb_api_key,
            use_custom_tmdb_key,
            player_path,
            player_mode,
            auto_apply_folder_posters,
            gemini_api_key,
            gemini_model,
            torrent_engine,
            default_download_dir,
            dl_speed_limit_kbps,
            ul_speed_limit_kbps,
            speed_profile,
            speed_low_dl_kbps,
            speed_low_ul_kbps,
            speed_medium_dl_kbps,
            speed_medium_ul_kbps,
            speed_high_dl_kbps,
            speed_high_ul_kbps,
            close_to_tray,
            torznab_url,
            torznab_api_key,
            qbt_url,
            qbt_username,
            qbt_password,
            subtitle_language,
            auto_download_subtitles,
            subtitle_download_mode,
            subtitle_font,
            subtitle_font_size,
            subtitle_color,
            subtitle_outline_size,
            subtitle_outline_color,
            subtitle_background_color,
            subtitle_background_opacity,
            subtitle_position,
            subtitle_bold,
            subtitle_italic,
            subtitle_ass_override,
            subdl_api_key,
            notification_quality,
            show_mood_filter,
            auto_notify_up_next,
            stremio_addons,
            player_shortcuts,
            player_mouse_buttons,
        };
        settings.sanitize_subtitle_style();
        settings.sanitize_player_shortcuts();
        settings.sanitize_player_mouse_buttons();
        Ok(settings)
    }

    pub fn save_settings(&self, settings: &AppSettings) -> Result<(), String> {
        // Normalise the subtitle style and shortcut overrides so the database
        // only holds valid values.
        let mut sanitized = settings.clone();
        sanitized.sanitize_subtitle_style();
        sanitized.sanitize_player_shortcuts();
        sanitized.sanitize_player_mouse_buttons();
        let settings = &sanitized;
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        conn.execute(
            "INSERT INTO settings (key, value) VALUES ('tmdb_api_key', ?1)
             ON CONFLICT(key) DO UPDATE SET value = excluded.value",
            params![settings.tmdb_api_key.trim()],
        )
        .map_err(|e| e.to_string())?;
        conn.execute(
            "INSERT INTO settings (key, value) VALUES ('use_custom_tmdb_key', ?1)
             ON CONFLICT(key) DO UPDATE SET value = excluded.value",
            params![if settings.use_custom_tmdb_key { "true" } else { "false" }],
        )
        .map_err(|e| e.to_string())?;
        conn.execute(
            "INSERT INTO settings (key, value) VALUES ('player_path', ?1)
             ON CONFLICT(key) DO UPDATE SET value = excluded.value",
            params![settings.player_path.trim()],
        )
        .map_err(|e| e.to_string())?;
        conn.execute(
            "INSERT INTO settings (key, value) VALUES ('player_mode', ?1)
             ON CONFLICT(key) DO UPDATE SET value = excluded.value",
            params![if settings.player_mode == "builtin" {
                "builtin"
            } else {
                "external"
            }],
        )
        .map_err(|e| e.to_string())?;
        conn.execute(
            "INSERT INTO settings (key, value) VALUES ('auto_apply_folder_posters', ?1)
             ON CONFLICT(key) DO UPDATE SET value = excluded.value",
            params![if settings.auto_apply_folder_posters { "true" } else { "false" }],
        )
        .map_err(|e| e.to_string())?;
        conn.execute(
            "INSERT INTO settings (key, value) VALUES ('gemini_api_key', ?1)
             ON CONFLICT(key) DO UPDATE SET value = excluded.value",
            params![settings.gemini_api_key.trim()],
        )
        .map_err(|e| e.to_string())?;
        conn.execute(
            "INSERT INTO settings (key, value) VALUES ('gemini_model', ?1)
             ON CONFLICT(key) DO UPDATE SET value = excluded.value",
            params![settings.gemini_model.trim()],
        )
        .map_err(|e| e.to_string())?;
        conn.execute(
            "INSERT INTO settings (key, value) VALUES ('torrent_engine', ?1)
             ON CONFLICT(key) DO UPDATE SET value = excluded.value",
            params![if settings.torrent_engine.trim() == "qbittorrent" { "qbittorrent" } else { "builtin" }],
        )
        .map_err(|e| e.to_string())?;
        conn.execute(
            "INSERT INTO settings (key, value) VALUES ('default_download_dir', ?1)
             ON CONFLICT(key) DO UPDATE SET value = excluded.value",
            params![settings.default_download_dir.trim()],
        )
        .map_err(|e| e.to_string())?;
        conn.execute(
            "INSERT INTO settings (key, value) VALUES ('qbt_url', ?1)
             ON CONFLICT(key) DO UPDATE SET value = excluded.value",
            params![settings.qbt_url.trim().trim_end_matches('/')],
        )
        .map_err(|e| e.to_string())?;
        conn.execute(
            "INSERT INTO settings (key, value) VALUES ('qbt_username', ?1)
             ON CONFLICT(key) DO UPDATE SET value = excluded.value",
            params![settings.qbt_username.trim()],
        )
        .map_err(|e| e.to_string())?;
        conn.execute(
            "INSERT INTO settings (key, value) VALUES ('qbt_password', ?1)
             ON CONFLICT(key) DO UPDATE SET value = excluded.value",
            params![settings.qbt_password],
        )
        .map_err(|e| e.to_string())?;
        conn.execute(
            "INSERT INTO settings (key, value) VALUES ('subtitle_language', ?1)
             ON CONFLICT(key) DO UPDATE SET value = excluded.value",
            params![settings.subtitle_language.trim()],
        )
        .map_err(|e| e.to_string())?;
        conn.execute(
            "INSERT INTO settings (key, value) VALUES ('auto_download_subtitles', ?1)
             ON CONFLICT(key) DO UPDATE SET value = excluded.value",
            params![if settings.auto_download_subtitles { "true" } else { "false" }],
        )
        .map_err(|e| e.to_string())?;
        conn.execute(
            "INSERT INTO settings (key, value) VALUES ('subtitle_download_mode', ?1)
             ON CONFLICT(key) DO UPDATE SET value = excluded.value",
            params![settings.subtitle_download_mode.trim()],
        )
        .map_err(|e| e.to_string())?;
        let subtitle_style = [
            ("subtitle_font", settings.subtitle_font.clone()),
            ("subtitle_font_size", settings.subtitle_font_size.to_string()),
            ("subtitle_color", settings.subtitle_color.clone()),
            ("subtitle_outline_size", format!("{:.2}", settings.subtitle_outline_size)),
            ("subtitle_outline_color", settings.subtitle_outline_color.clone()),
            ("subtitle_background_color", settings.subtitle_background_color.clone()),
            (
                "subtitle_background_opacity",
                settings.subtitle_background_opacity.to_string(),
            ),
            ("subtitle_position", settings.subtitle_position.to_string()),
            (
                "subtitle_bold",
                if settings.subtitle_bold { "true" } else { "false" }.to_string(),
            ),
            (
                "subtitle_italic",
                if settings.subtitle_italic { "true" } else { "false" }.to_string(),
            ),
            ("subtitle_ass_override", settings.subtitle_ass_override.clone()),
        ];
        for (key, value) in subtitle_style {
            conn.execute(
                "INSERT INTO settings (key, value) VALUES (?1, ?2)
                 ON CONFLICT(key) DO UPDATE SET value = excluded.value",
                params![key, value],
            )
            .map_err(|e| e.to_string())?;
        }
        conn.execute(
            "INSERT INTO settings (key, value) VALUES ('subdl_api_key', ?1)
             ON CONFLICT(key) DO UPDATE SET value = excluded.value",
            params![settings.subdl_api_key.trim()],
        )
        .map_err(|e| e.to_string())?;
        conn.execute(
            "INSERT INTO settings (key, value) VALUES ('dl_speed_limit_kbps', ?1)
             ON CONFLICT(key) DO UPDATE SET value = excluded.value",
            params![settings.dl_speed_limit_kbps.to_string()],
        )
        .map_err(|e| e.to_string())?;
        conn.execute(
            "INSERT INTO settings (key, value) VALUES ('ul_speed_limit_kbps', ?1)
             ON CONFLICT(key) DO UPDATE SET value = excluded.value",
            params![settings.ul_speed_limit_kbps.to_string()],
        )
        .map_err(|e| e.to_string())?;
        let prof = match settings.speed_profile.trim() {
            "low" => "low",
            "medium" => "medium",
            _ => "high",
        };
        for (k, v) in [
            ("speed_profile", prof.to_string()),
            ("speed_low_dl_kbps", settings.speed_low_dl_kbps.to_string()),
            ("speed_low_ul_kbps", settings.speed_low_ul_kbps.to_string()),
            ("speed_medium_dl_kbps", settings.speed_medium_dl_kbps.to_string()),
            ("speed_medium_ul_kbps", settings.speed_medium_ul_kbps.to_string()),
            ("speed_high_dl_kbps", settings.speed_high_dl_kbps.to_string()),
            ("speed_high_ul_kbps", settings.speed_high_ul_kbps.to_string()),
        ] {
            conn.execute(
                "INSERT INTO settings (key, value) VALUES (?1, ?2)
                 ON CONFLICT(key) DO UPDATE SET value = excluded.value",
                params![k, v],
            )
            .map_err(|e| e.to_string())?;
        }
        conn.execute(
            "INSERT INTO settings (key, value) VALUES ('close_to_tray', ?1)
             ON CONFLICT(key) DO UPDATE SET value = excluded.value",
            params![if settings.close_to_tray { "true" } else { "false" }],
        )
        .map_err(|e| e.to_string())?;
        conn.execute(
            "INSERT INTO settings (key, value) VALUES ('torznab_url', ?1)
             ON CONFLICT(key) DO UPDATE SET value = excluded.value",
            params![settings.torznab_url.trim().trim_end_matches('/')],
        )
        .map_err(|e| e.to_string())?;
        let stremio_json = serde_json::to_string(&settings.stremio_addons).unwrap_or_else(|_| "[]".to_string());
        conn.execute(
            "INSERT INTO settings (key, value) VALUES ('stremio_addons', ?1)
             ON CONFLICT(key) DO UPDATE SET value = excluded.value",
            params![stremio_json],
        )
        .map_err(|e| e.to_string())?;
        let shortcuts_json =
            serde_json::to_string(&settings.player_shortcuts).unwrap_or_else(|_| "{}".to_string());
        conn.execute(
            "INSERT INTO settings (key, value) VALUES ('player_shortcuts', ?1)
             ON CONFLICT(key) DO UPDATE SET value = excluded.value",
            params![shortcuts_json],
        )
        .map_err(|e| e.to_string())?;
        let mouse_json = serde_json::to_string(&settings.player_mouse_buttons)
            .unwrap_or_else(|_| "{}".to_string());
        conn.execute(
            "INSERT INTO settings (key, value) VALUES ('player_mouse_buttons', ?1)
             ON CONFLICT(key) DO UPDATE SET value = excluded.value",
            params![mouse_json],
        )
        .map_err(|e| e.to_string())?;
        conn.execute(
            "INSERT INTO settings (key, value) VALUES ('torznab_api_key', ?1)
             ON CONFLICT(key) DO UPDATE SET value = excluded.value",
            params![settings.torznab_api_key.trim()],
        )
        .map_err(|e| e.to_string())?;
        let nq = match settings.notification_quality.trim() {
            "720p+" | "1080p+" | "1080p" | "2160p" | "720p" => settings.notification_quality.trim(),
            _ => "any",
        };
        conn.execute(
            "INSERT INTO settings (key, value) VALUES ('notification_quality', ?1)
             ON CONFLICT(key) DO UPDATE SET value = excluded.value",
            params![nq],
        )
        .map_err(|e| e.to_string())?;
        conn.execute(
            "INSERT INTO settings (key, value) VALUES ('show_mood_filter', ?1)
             ON CONFLICT(key) DO UPDATE SET value = excluded.value",
            params![if settings.show_mood_filter { "true" } else { "false" }],
        )
        .map_err(|e| e.to_string())?;
        conn.execute(
            "INSERT INTO settings (key, value) VALUES ('auto_notify_up_next', ?1)
             ON CONFLICT(key) DO UPDATE SET value = excluded.value",
            params![if settings.auto_notify_up_next { "true" } else { "false" }],
        )
        .map_err(|e| e.to_string())?;

        if let Some(ref sk_path) = self.shared_keys_path {
            let shared = crate::profiles::SharedApiKeys {
                tmdb_api_key: settings.tmdb_api_key.trim().to_string(),
                use_custom_tmdb_key: Some(settings.use_custom_tmdb_key),
                gemini_api_key: settings.gemini_api_key.trim().to_string(),
                subdl_api_key: settings.subdl_api_key.trim().to_string(),
            };
            let _ = crate::profiles::write_shared_keys(sk_path, &shared);
        }

        Ok(())
    }
}
