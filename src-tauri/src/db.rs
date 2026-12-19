use crate::models::{
    AppSettings, AutoCategorizeResult, FilterOptions, MediaDetail, MediaFile, MediaItem,
    MediaQuery, MoodUpdateItem, TorrentMatch, WantToDownloadItem, WatchedFolder,
};
use chrono::Utc;
use rusqlite::{params, Connection, OptionalExtension};
use std::collections::BTreeSet;
use std::path::PathBuf;
use std::sync::Mutex;

pub fn classify_mood(genres: &[String], keywords: &[String]) -> &'static str {
    let mut light: i32 = 0;
    let mut heavy: i32 = 0;
    let mut intense: i32 = 0;
    let mut curious: i32 = 0;

    for kw in keywords {
        let k = kw.trim().to_lowercase();
        match k.as_str() {
            "sitcom" | "stand-up comedy" | "stand-up" | "feel-good" | "parody" | "spoof"
            | "slapstick" | "buddy comedy" | "romcom" => light += 4,
            "slow cinema" | "arthouse" | "social realism" | "melodrama" | "grief" | "tragedy"
            | "bereavement" => heavy += 4,
            "slasher" | "survival" | "disaster" | "psychological thriller" | "gore"
            | "home invasion" | "body horror" => intense += 4,
            "neo-noir" | "mockumentary" | "whodunit" | "conspiracy" | "legal drama"
            | "political thriller" | "detective" | "time loop" | "murder mystery" => curious += 4,
            _ => {}
        }
    }

    let gl_list: Vec<String> = genres.iter().map(|g| g.trim().to_lowercase()).collect();
    let has_comedy = gl_list.iter().any(|g| g == "comedy");
    let has_family = gl_list.iter().any(|g| g == "family");
    let has_animation = gl_list.iter().any(|g| g == "animation");
    let has_drama = gl_list.iter().any(|g| g == "drama");
    let has_romance = gl_list.iter().any(|g| g == "romance");
    let has_action = gl_list.iter().any(|g| g == "action");
    let has_horror = gl_list.iter().any(|g| g == "horror");
    let has_thriller = gl_list.iter().any(|g| g == "thriller");
    let has_crime = gl_list.iter().any(|g| g == "crime");
    let has_mystery = gl_list.iter().any(|g| g == "mystery");
    let has_scifi = gl_list
        .iter()
        .any(|g| g == "sci-fi" || g == "science fiction");
    let has_doc = gl_list.iter().any(|g| g == "documentary");
    let has_light_anchor = has_comedy || has_family || has_animation;

    for gl in &gl_list {
        match gl.as_str() {
            "comedy" | "family" | "musical" | "sitcom" | "stand-up" | "sports" | "sport" => {
                light += 2;
            }
            "animation" => {
                // Animation is Light unless paired with serious adult drama + action/horror
                light += if has_drama && (has_action || has_horror) { 1 } else { 2 };
            }
            "romance" => {
                light += if has_comedy { 2 } else { 1 };
            }
            "adventure" => {
                // Adventure is a scale/setting genre: Light only with Comedy/Family/Animation
                if has_light_anchor {
                    light += 1;
                } else if has_action {
                    intense += 1;
                } else if has_drama {
                    heavy += 1;
                }
            }
            "fantasy" => {
                if has_light_anchor {
                    light += 1;
                } else if has_drama {
                    heavy += 1;
                }
            }
            "music" => {
                // TMDB "Music" is often used for musician dramas unless paired with Comedy/Family/Animation
                if has_light_anchor {
                    light += 2;
                } else if has_drama {
                    heavy += 1;
                } else {
                    light += 1;
                }
            }
            "drama" => heavy += 1,
            "biography" | "history" | "war" | "melodrama" => heavy += 2,
            "horror" => intense += 5,
            "thriller" | "action" => intense += 2,
            "mystery" | "sci-fi" | "science fiction" | "documentary" => curious += 2,
            "crime" => {
                // Drama + Crime without investigative genres (Mystery/Thriller/Sci-Fi/Doc) leans Heavy
                if has_drama && !has_mystery && !has_thriller && !has_scifi && !has_doc {
                    heavy += 1;
                    curious += 1;
                } else {
                    curious += 2;
                }
            }
            _ => {}
        }
    }

    // Romantic dramas without comedy/thriller/mystery lean emotional/reflective
    if has_drama && has_romance && !has_comedy && intense == 0 && curious == 0 {
        return "heavy";
    }

    let scores = [
        ("light", light),
        ("heavy", heavy),
        ("intense", intense),
        ("curious", curious),
    ];
    let max_score = scores.iter().map(|(_, s)| *s).max().unwrap_or(0);
    if max_score == 0 {
        return "uncategorized";
    }

    let winners: Vec<&'static str> = scores
        .iter()
        .filter(|(_, s)| *s == max_score)
        .map(|(name, _)| *name)
        .collect();

    if winners.len() == 1 {
        winners[0]
    } else {
        // Action-comedies without thriller/horror lean Light
        if winners.contains(&"intense")
            && winners.contains(&"light")
            && has_comedy
            && !has_thriller
            && !has_horror
        {
            return "light";
        }
        // Comedy + Crime + Thriller without Mystery/Sci-Fi/Doc leans Intense
        if winners.contains(&"intense")
            && has_thriller
            && has_crime
            && !has_mystery
            && !has_scifi
            && !has_doc
        {
            return "intense";
        }
        for preferred in ["curious", "intense", "heavy", "light"] {
            if winners.contains(&preferred) {
                return preferred;
            }
        }
        "uncategorized"
    }
}

pub fn normalize_genres(raw: Vec<String>) -> Vec<String> {
    let mut out = Vec::new();
    for g in raw {
        let parts: &[&str] = match g.trim() {
            "Action & Adventure" => &["Action", "Adventure"],
            "Sci-Fi & Fantasy" => &["Sci-Fi", "Fantasy"],
            "Science Fiction" => &["Sci-Fi"],
            "War & Politics" => &["War", "Politics"],
            other => {
                if !other.is_empty() && !out.iter().any(|x| x == other) {
                    out.push(other.to_string());
                }
                continue;
            }
        };
        for p in parts {
            if !out.iter().any(|x| x == p) {
                out.push((*p).to_string());
            }
        }
    }
    out
}

pub struct Database {
    pub conn: Mutex<Connection>,
}

impl Database {
    pub fn init(db_path: PathBuf) -> Result<Self, String> {
        if let Some(parent) = db_path.parent() {
            std::fs::create_dir_all(parent).map_err(|e| e.to_string())?;
        }
        let conn = Connection::open(db_path).map_err(|e| e.to_string())?;
        conn.execute_batch(
            "
            PRAGMA foreign_keys = ON;

            CREATE TABLE IF NOT EXISTS settings (
                key TEXT PRIMARY KEY,
                value TEXT NOT NULL
            );

            CREATE TABLE IF NOT EXISTS watched_folders (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                path TEXT NOT NULL UNIQUE,
                media_hint TEXT NOT NULL DEFAULT 'auto',
                created_at TEXT NOT NULL
            );

            CREATE TABLE IF NOT EXISTS media_items (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                tmdb_id INTEGER,
                media_type TEXT NOT NULL,
                title TEXT NOT NULL,
                original_title TEXT,
                year INTEGER,
                overview TEXT,
                director TEXT,
                genres_json TEXT NOT NULL DEFAULT '[]',
                keywords_json TEXT NOT NULL DEFAULT '[]',
                cast_json TEXT NOT NULL DEFAULT '[]',
                rating REAL,
                runtime INTEGER,
                poster_local_path TEXT,
                backdrop_local_path TEXT,
                watch_status TEXT NOT NULL DEFAULT 'untracked',
                mood TEXT NOT NULL DEFAULT 'uncategorized',
                mood_locked INTEGER NOT NULL DEFAULT 0,
                last_watched_at TEXT,
                added_at TEXT NOT NULL
            );

            CREATE UNIQUE INDEX IF NOT EXISTS idx_media_tmdb_type
                ON media_items(tmdb_id, media_type)
                WHERE tmdb_id IS NOT NULL;

            CREATE TABLE IF NOT EXISTS media_files (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                media_item_id INTEGER NOT NULL,
                folder_id INTEGER,
                file_path TEXT NOT NULL UNIQUE,
                file_name TEXT NOT NULL,
                file_size INTEGER NOT NULL DEFAULT 0,
                season INTEGER,
                episode INTEGER,
                episode_title TEXT,
                resolution TEXT,
                has_subtitles INTEGER NOT NULL DEFAULT 0,
                watched INTEGER NOT NULL DEFAULT 0,
                last_watched_at TEXT,
                added_at TEXT NOT NULL,
                FOREIGN KEY (media_item_id) REFERENCES media_items(id) ON DELETE CASCADE,
                FOREIGN KEY (folder_id) REFERENCES watched_folders(id) ON DELETE CASCADE
            );

            CREATE TABLE IF NOT EXISTS ignored_paths (
                file_path TEXT PRIMARY KEY,
                created_at TEXT NOT NULL
            );

            CREATE TABLE IF NOT EXISTS torrent_matches (
                hash TEXT PRIMARY KEY,
                tmdb_id INTEGER,
                media_type TEXT NOT NULL,
                title TEXT NOT NULL,
                year INTEGER,
                director TEXT,
                genres_json TEXT NOT NULL DEFAULT '[]',
                poster_local_path TEXT,
                rating REAL,
                runtime INTEGER,
                resolution TEXT,
                is_media INTEGER NOT NULL DEFAULT 1,
                media_item_id INTEGER,
                files_checked INTEGER NOT NULL DEFAULT 0,
                updated_at TEXT NOT NULL
            );

            CREATE TABLE IF NOT EXISTS want_to_download (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                tmdb_id INTEGER NOT NULL,
                media_type TEXT NOT NULL,
                title TEXT NOT NULL,
                year INTEGER,
                director TEXT,
                genres_json TEXT NOT NULL DEFAULT '[]',
                runtime INTEGER,
                poster_local_path TEXT,
                overview TEXT,
                preferred_quality TEXT,
                added_at TEXT NOT NULL,
                is_available INTEGER NOT NULL DEFAULT 0,
                available_at TEXT,
                notified_read INTEGER NOT NULL DEFAULT 0,
                notified_cleared INTEGER NOT NULL DEFAULT 0,
                UNIQUE(tmdb_id, media_type)
            );
            ",
        )
        .map_err(|e| e.to_string())?;

        let wtd_cols: Vec<String> = conn
            .prepare("PRAGMA table_info(want_to_download)")
            .and_then(|mut s| {
                let rows = s.query_map([], |r| r.get::<_, String>(1))?;
                Ok(rows.flatten().collect())
            })
            .unwrap_or_default();
        if !wtd_cols.iter().any(|c| c == "is_available") {
            let _ = conn.execute(
                "ALTER TABLE want_to_download ADD COLUMN is_available INTEGER NOT NULL DEFAULT 0",
                [],
            );
            let _ = conn.execute("ALTER TABLE want_to_download ADD COLUMN available_at TEXT", []);
            let _ = conn.execute(
                "ALTER TABLE want_to_download ADD COLUMN notified_read INTEGER NOT NULL DEFAULT 0",
                [],
            );
        }
        if !wtd_cols.iter().any(|c| c == "last_seen_season") {
            let _ = conn.execute(
                "ALTER TABLE want_to_download ADD COLUMN last_seen_season INTEGER",
                [],
            );
            let _ = conn.execute(
                "ALTER TABLE want_to_download ADD COLUMN last_seen_episode INTEGER",
                [],
            );
            let _ = conn.execute(
                "ALTER TABLE want_to_download ADD COLUMN latest_release_label TEXT",
                [],
            );
        }
        if !wtd_cols.iter().any(|c| c == "notified_cleared") {
            let _ = conn.execute(
                "ALTER TABLE want_to_download ADD COLUMN notified_cleared INTEGER NOT NULL DEFAULT 0",
                [],
            );
        }

        // Migrate torrent_matches columns safely without wiping existing Fix Match rows
        let tm_cols: Vec<String> = conn
            .prepare("PRAGMA table_info(torrent_matches)")
            .and_then(|mut s| {
                let rows = s.query_map([], |r| r.get::<_, String>(1))?;
                Ok(rows.flatten().collect())
            })
            .unwrap_or_default();
        if !tm_cols.iter().any(|c| c == "director") {
            let _ = conn.execute("ALTER TABLE torrent_matches ADD COLUMN director TEXT", []);
            let _ = conn.execute(
                "ALTER TABLE torrent_matches ADD COLUMN genres_json TEXT NOT NULL DEFAULT '[]'",
                [],
            );
        }
        if !tm_cols.iter().any(|c| c == "is_media") {
            let _ = conn.execute(
                "ALTER TABLE torrent_matches ADD COLUMN is_media INTEGER NOT NULL DEFAULT 1",
                [],
            );
            let _ = conn.execute("ALTER TABLE torrent_matches ADD COLUMN media_item_id INTEGER", []);
        }
        if !tm_cols.iter().any(|c| c == "files_checked") {
            let _ = conn.execute(
                "ALTER TABLE torrent_matches ADD COLUMN files_checked INTEGER NOT NULL DEFAULT 0",
                [],
            );
        }
        if !tm_cols.iter().any(|c| c == "runtime") {
            let _ = conn.execute("ALTER TABLE torrent_matches ADD COLUMN runtime INTEGER", []);
        }

        // Migrate legacy media_files where folder_id had NOT NULL constraint
        let needs_nullable_folder: bool = conn
            .prepare("PRAGMA table_info(media_files)")
            .and_then(|mut s| {
                let rows = s.query_map([], |r| {
                    Ok((r.get::<_, String>(1)?, r.get::<_, i64>(3)?))
                })?;
                let mut flag = false;
                for r in rows.flatten() {
                    if r.0 == "folder_id" && r.1 == 1 {
                        flag = true;
                    }
                }
                Ok(flag)
            })
            .unwrap_or(false);

        if needs_nullable_folder {
            conn.execute_batch(
                "
                PRAGMA foreign_keys = OFF;
                CREATE TABLE media_files_new (
                    id INTEGER PRIMARY KEY AUTOINCREMENT,
                    media_item_id INTEGER NOT NULL,
                    folder_id INTEGER,
                    file_path TEXT NOT NULL UNIQUE,
                    file_name TEXT NOT NULL,
                    file_size INTEGER NOT NULL DEFAULT 0,
                    season INTEGER,
                    episode INTEGER,
                    episode_title TEXT,
                    resolution TEXT,
                    has_subtitles INTEGER NOT NULL DEFAULT 0,
                    watched INTEGER NOT NULL DEFAULT 0,
                    last_watched_at TEXT,
                    added_at TEXT NOT NULL,
                    FOREIGN KEY (media_item_id) REFERENCES media_items(id) ON DELETE CASCADE,
                    FOREIGN KEY (folder_id) REFERENCES watched_folders(id) ON DELETE CASCADE
                );
                INSERT INTO media_files_new SELECT * FROM media_files;
                DROP TABLE media_files;
                ALTER TABLE media_files_new RENAME TO media_files;
                PRAGMA foreign_keys = ON;
                ",
            )
            .map_err(|e| e.to_string())?;
        }

        // Ensure duration_secs column exists on media_files
        let has_duration_col: bool = {
            let mut stmt = conn
                .prepare("PRAGMA table_info(media_files)")
                .map_err(|e| e.to_string())?;
            let names: Vec<String> = stmt
                .query_map([], |r| r.get::<_, String>(1))
                .map_err(|e| e.to_string())?
                .filter_map(|r| r.ok())
                .collect();
            names.iter().any(|n| n == "duration_secs")
        };
        if !has_duration_col {
            conn.execute("ALTER TABLE media_files ADD COLUMN duration_secs INTEGER", [])
                .map_err(|e| e.to_string())?;
        }

        // Ensure keywords_json, mood, mood_locked columns exist on media_items
        let media_cols: Vec<String> = {
            let mut stmt = conn
                .prepare("PRAGMA table_info(media_items)")
                .map_err(|e| e.to_string())?;
            let names: Vec<String> = stmt
                .query_map([], |r| r.get::<_, String>(1))
                .map_err(|e| e.to_string())?
                .filter_map(|r| r.ok())
                .collect();
            names
        };
        if !media_cols.iter().any(|n| n == "keywords_json") {
            conn.execute(
                "ALTER TABLE media_items ADD COLUMN keywords_json TEXT NOT NULL DEFAULT '[]'",
                [],
            )
            .map_err(|e| e.to_string())?;
        }
        if !media_cols.iter().any(|n| n == "mood") {
            conn.execute(
                "ALTER TABLE media_items ADD COLUMN mood TEXT NOT NULL DEFAULT 'uncategorized'",
                [],
            )
            .map_err(|e| e.to_string())?;
        }
        if !media_cols.iter().any(|n| n == "mood_locked") {
            conn.execute(
                "ALTER TABLE media_items ADD COLUMN mood_locked INTEGER NOT NULL DEFAULT 0",
                [],
            )
            .map_err(|e| e.to_string())?;
        }

        // Migrate legacy watch_status values to updated terminology
        conn.execute_batch(
            "
            UPDATE media_items SET watch_status = 'to_watch' WHERE watch_status IN ('plan_to_watch', 'unwatched', 'up_next');
            ",
        )
        .map_err(|e| e.to_string())?;

        // Standardize combined TMDB TV genres and simplify "Science Fiction" -> "Sci-Fi"
        {
            let mut stmt = conn
                .prepare("SELECT id, genres_json FROM media_items WHERE genres_json LIKE '%&%' OR genres_json LIKE '%Science Fiction%'")
                .map_err(|e| e.to_string())?;
            let rows: Vec<(i64, String)> = stmt
                .query_map([], |r| Ok((r.get(0)?, r.get(1)?)))
                .map_err(|e| e.to_string())?
                .filter_map(|r| r.ok())
                .collect();

            for (id, raw_json) in rows {
                if let Ok(parsed) = serde_json::from_str::<Vec<String>>(&raw_json) {
                    let normalized = normalize_genres(parsed);
                    if let Ok(next_json) = serde_json::to_string(&normalized) {
                        if next_json != raw_json {
                            let _ = conn.execute(
                                "UPDATE media_items SET genres_json = ?1 WHERE id = ?2",
                                params![next_json, id],
                            );
                        }
                    }
                }
            }
        }

        Ok(Self {
            conn: Mutex::new(conn),
        })
    }

    pub fn migrate_cache_prefix(&self, old_prefix: &str, new_prefix: &str) -> Result<(), String> {
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        let pattern = format!("{old_prefix}%");
        conn.execute(
            "UPDATE media_items SET poster_local_path = REPLACE(poster_local_path, ?1, ?2) WHERE poster_local_path LIKE ?3",
            params![old_prefix, new_prefix, pattern],
        )
        .map_err(|e| e.to_string())?;
        conn.execute(
            "UPDATE media_items SET backdrop_local_path = REPLACE(backdrop_local_path, ?1, ?2) WHERE backdrop_local_path LIKE ?3",
            params![old_prefix, new_prefix, pattern],
        )
        .map_err(|e| e.to_string())?;
        Ok(())
    }

    pub fn get_settings(&self) -> Result<AppSettings, String> {
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        let tmdb_api_key = conn
            .query_row(
                "SELECT value FROM settings WHERE key = 'tmdb_api_key'",
                [],
                |row| row.get::<_, String>(0),
            )
            .optional()
            .map_err(|e| e.to_string())?
            .unwrap_or_default();

        let use_custom_tmdb_key = conn
            .query_row(
                "SELECT value FROM settings WHERE key = 'use_custom_tmdb_key'",
                [],
                |row| row.get::<_, String>(0),
            )
            .optional()
            .map_err(|e| e.to_string())?
            .map(|v| v == "true")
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

        let gemini_api_key = conn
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

        let yts_base_url = conn
            .query_row(
                "SELECT value FROM settings WHERE key = 'yts_base_url'",
                [],
                |row| row.get::<_, String>(0),
            )
            .optional()
            .map_err(|e| e.to_string())?
            .filter(|s| !s.trim().is_empty())
            .unwrap_or_else(|| "https://yts.pw".to_string());

        let tv_search_source = conn
            .query_row(
                "SELECT value FROM settings WHERE key = 'tv_search_source'",
                [],
                |row| row.get::<_, String>(0),
            )
            .optional()
            .map_err(|e| e.to_string())?
            .filter(|s| !s.trim().is_empty())
            .unwrap_or_else(|| "both".to_string());

        let eztv_base_url = conn
            .query_row(
                "SELECT value FROM settings WHERE key = 'eztv_base_url'",
                [],
                |row| row.get::<_, String>(0),
            )
            .optional()
            .map_err(|e| e.to_string())?
            .filter(|s| !s.trim().is_empty())
            .unwrap_or_else(|| "https://eztvx.to".to_string());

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

        let subdl_api_key = conn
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

        Ok(AppSettings {
            tmdb_api_key,
            use_custom_tmdb_key,
            player_path,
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
            yts_base_url,
            tv_search_source,
            eztv_base_url,
            subtitle_language,
            auto_download_subtitles,
            subtitle_download_mode,
            subdl_api_key,
            notification_quality,
        })
    }

    pub fn save_settings(&self, settings: &AppSettings) -> Result<(), String> {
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
            "INSERT INTO settings (key, value) VALUES ('yts_base_url', ?1)
             ON CONFLICT(key) DO UPDATE SET value = excluded.value",
            params![settings.yts_base_url.trim().trim_end_matches('/')],
        )
        .map_err(|e| e.to_string())?;
        conn.execute(
            "INSERT INTO settings (key, value) VALUES ('tv_search_source', ?1)
             ON CONFLICT(key) DO UPDATE SET value = excluded.value",
            params![settings.tv_search_source.trim()],
        )
        .map_err(|e| e.to_string())?;
        conn.execute(
            "INSERT INTO settings (key, value) VALUES ('eztv_base_url', ?1)
             ON CONFLICT(key) DO UPDATE SET value = excluded.value",
            params![settings.eztv_base_url.trim().trim_end_matches('/')],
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
        Ok(())
    }

    pub fn mark_file_has_subtitles(&self, _media_id: i64, file_path: &str) -> Result<(), String> {
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        conn.execute(
            "UPDATE media_files SET has_subtitles = 1 WHERE file_path = ?1",
            params![file_path],
        )
        .map_err(|e| e.to_string())?;
        Ok(())
    }

    pub fn get_torrent_match(&self, hash: &str) -> Result<Option<TorrentMatch>, String> {
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        conn.query_row(
            "SELECT hash, tmdb_id, media_type, title, year, director, genres_json, poster_local_path, rating, runtime, resolution, is_media, media_item_id, files_checked
             FROM torrent_matches WHERE hash = ?1",
            params![hash],
            |row| {
                let genres_json: String = row.get(6)?;
                let genres: Vec<String> = serde_json::from_str(&genres_json).unwrap_or_default();
                let is_media_int: i64 = row.get(11)?;
                let files_checked_int: i64 = row.get(13)?;
                Ok(TorrentMatch {
                    hash: row.get(0)?,
                    tmdb_id: row.get(1)?,
                    media_type: row.get(2)?,
                    title: row.get(3)?,
                    year: row.get(4)?,
                    director: row.get(5)?,
                    genres,
                    poster_local_path: row.get(7)?,
                    rating: row.get(8)?,
                    runtime: row.get(9)?,
                    resolution: row.get(10)?,
                    is_media: is_media_int != 0,
                    media_item_id: row.get(12)?,
                    files_checked: files_checked_int != 0,
                })
            },
        )
        .optional()
        .map_err(|e| e.to_string())
    }

    pub fn upsert_torrent_match(&self, m: &TorrentMatch) -> Result<(), String> {
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        let now = Utc::now().to_rfc3339();
        let genres_json = serde_json::to_string(&m.genres).unwrap_or_else(|_| "[]".to_string());
        conn.execute(
            "INSERT INTO torrent_matches (hash, tmdb_id, media_type, title, year, director, genres_json, poster_local_path, rating, runtime, resolution, is_media, media_item_id, files_checked, updated_at)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?15)
             ON CONFLICT(hash) DO UPDATE SET
               tmdb_id = excluded.tmdb_id,
               media_type = excluded.media_type,
               title = excluded.title,
               year = excluded.year,
               director = excluded.director,
               genres_json = excluded.genres_json,
               poster_local_path = excluded.poster_local_path,
               rating = excluded.rating,
               runtime = excluded.runtime,
               resolution = excluded.resolution,
               is_media = excluded.is_media,
               media_item_id = excluded.media_item_id,
               files_checked = excluded.files_checked,
               updated_at = excluded.updated_at",
            params![
                m.hash,
                m.tmdb_id,
                m.media_type,
                m.title,
                m.year,
                m.director,
                genres_json,
                m.poster_local_path,
                m.rating,
                m.runtime,
                m.resolution,
                if m.is_media { 1 } else { 0 },
                m.media_item_id,
                if m.files_checked { 1 } else { 0 },
                now
            ],
        )
        .map_err(|e| e.to_string())?;
        Ok(())
    }

    pub fn update_torrent_classification(
        &self,
        hash: &str,
        is_media: bool,
        media_type: Option<&str>,
    ) -> Result<(), String> {
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        if let Some(mt) = media_type {
            conn.execute(
                "UPDATE torrent_matches SET is_media = ?1, media_type = ?2, files_checked = 1 WHERE hash = ?3",
                params![if is_media { 1 } else { 0 }, mt, hash],
            )
            .map_err(|e| e.to_string())?;
        } else {
            conn.execute(
                "UPDATE torrent_matches SET is_media = ?1, files_checked = 1 WHERE hash = ?2",
                params![if is_media { 1 } else { 0 }, hash],
            )
            .map_err(|e| e.to_string())?;
        }
        Ok(())
    }

    pub fn set_torrent_type(
        &self,
        hash: &str,
        title: &str,
        media_type: &str,
    ) -> Result<(), String> {
        let is_media = media_type == "movie" || media_type == "tv";
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        let now = Utc::now().to_rfc3339();
        conn.execute(
            "INSERT INTO torrent_matches (hash, tmdb_id, media_type, title, year, director, genres_json, poster_local_path, rating, runtime, resolution, is_media, media_item_id, files_checked, updated_at)
             VALUES (?1, NULL, ?2, ?3, NULL, NULL, '[]', NULL, NULL, NULL, NULL, ?4, NULL, 1, ?5)
             ON CONFLICT(hash) DO UPDATE SET
               media_type = excluded.media_type,
               is_media = excluded.is_media,
               files_checked = 1,
               updated_at = excluded.updated_at",
            params![hash, media_type, title, if is_media { 1 } else { 0 }, now],
        )
        .map_err(|e| e.to_string())?;
        Ok(())
    }

    pub fn list_want_to_download(&self) -> Result<Vec<WantToDownloadItem>, String> {
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        let mut stmt = conn
            .prepare(
                "SELECT id, tmdb_id, media_type, title, year, director, genres_json, runtime, poster_local_path, overview, preferred_quality, added_at, is_available, available_at, notified_read, last_seen_season, last_seen_episode, latest_release_label, notified_cleared
                 FROM want_to_download
                 ORDER BY id DESC",
            )
            .map_err(|e| e.to_string())?;
        let rows = stmt
            .query_map([], |row| {
                let genres_json: String = row.get(6)?;
                let genres: Vec<String> = serde_json::from_str(&genres_json).unwrap_or_default();
                let is_avail: i64 = row.get(12)?;
                let is_read: i64 = row.get(14)?;
                let is_cleared: i64 = row.get(18)?;
                Ok(WantToDownloadItem {
                    id: row.get(0)?,
                    tmdb_id: row.get(1)?,
                    media_type: row.get(2)?,
                    title: row.get(3)?,
                    year: row.get(4)?,
                    director: row.get(5)?,
                    genres,
                    runtime: row.get(7)?,
                    poster_local_path: row.get(8)?,
                    overview: row.get(9)?,
                    preferred_quality: row.get(10)?,
                    added_at: row.get(11)?,
                    is_available: is_avail != 0,
                    available_at: row.get(13)?,
                    notified_read: is_read != 0,
                    notified_cleared: is_cleared != 0,
                    last_seen_season: row.get(15)?,
                    last_seen_episode: row.get(16)?,
                    latest_release_label: row.get(17)?,
                })
            })
            .map_err(|e| e.to_string())?;
        let mut out = Vec::new();
        for r in rows {
            out.push(r.map_err(|e| e.to_string())?);
        }
        Ok(out)
    }

    pub fn set_want_to_download_tv_progress(
        &self,
        tmdb_id: i64,
        media_type: &str,
        season: i32,
        episode: i32,
        label: &str,
        mark_read: bool,
    ) -> Result<(), String> {
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        let prev: Option<(Option<i32>, Option<i32>)> = conn
            .query_row(
                "SELECT last_seen_season, last_seen_episode FROM want_to_download WHERE tmdb_id = ?1 AND media_type = ?2",
                params![tmdb_id, media_type],
                |r| Ok((r.get(0)?, r.get(1)?)),
            )
            .ok();

        let is_newer = match prev {
            Some((Some(ps), Some(pe))) => (season, episode) > (ps, pe),
            Some((None, _)) | Some((_, None)) => true,
            None => false,
        };

        let now = Utc::now().to_rfc3339();
        if is_newer {
            conn.execute(
                "UPDATE want_to_download
                 SET is_available = 1,
                     available_at = ?1,
                     last_seen_season = ?2,
                     last_seen_episode = ?3,
                     latest_release_label = ?4,
                     notified_read = ?5,
                     notified_cleared = ?5
                 WHERE tmdb_id = ?6 AND media_type = ?7",
                params![
                    now,
                    season,
                    episode,
                    label,
                    if mark_read { 1 } else { 0 },
                    tmdb_id,
                    media_type
                ],
            )
            .map_err(|e| e.to_string())?;
        } else {
            conn.execute(
                "UPDATE want_to_download
                 SET is_available = 1,
                     available_at = COALESCE(available_at, ?1),
                     notified_read = CASE WHEN ?4 = 1 THEN 1 ELSE notified_read END,
                     notified_cleared = CASE WHEN ?4 = 1 THEN 1 ELSE notified_cleared END
                 WHERE tmdb_id = ?2 AND media_type = ?3",
                params![now, tmdb_id, media_type, if mark_read { 1 } else { 0 }],
            )
            .map_err(|e| e.to_string())?;
        }
        Ok(())
    }

    pub fn set_want_to_download_availability(
        &self,
        tmdb_id: i64,
        media_type: &str,
        available: bool,
        baseline_only: bool,
    ) -> Result<(), String> {
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        let now = Utc::now().to_rfc3339();
        if available {
            if baseline_only {
                conn.execute(
                    "UPDATE want_to_download
                     SET is_available = 1,
                         available_at = COALESCE(available_at, ?1),
                         notified_read = 1,
                         notified_cleared = 1
                     WHERE tmdb_id = ?2 AND media_type = ?3",
                    params![now, tmdb_id, media_type],
                )
                .map_err(|e| e.to_string())?;
            } else {
                conn.execute(
                    "UPDATE want_to_download
                     SET is_available = 1,
                         available_at = COALESCE(available_at, ?1),
                         notified_read = CASE WHEN is_available = 0 THEN 0 ELSE notified_read END,
                         notified_cleared = CASE WHEN is_available = 0 THEN 0 ELSE notified_cleared END
                     WHERE tmdb_id = ?2 AND media_type = ?3",
                    params![now, tmdb_id, media_type],
                )
                .map_err(|e| e.to_string())?;
            }
        } else {
            conn.execute(
                "UPDATE want_to_download
                 SET is_available = 0,
                     available_at = NULL,
                     notified_read = 0,
                     notified_cleared = 0,
                     latest_release_label = NULL
                 WHERE tmdb_id = ?1 AND media_type = ?2",
                params![tmdb_id, media_type],
            )
            .map_err(|e| e.to_string())?;
        }
        Ok(())
    }

    pub fn mark_wishlist_notification_read(
        &self,
        tmdb_id: Option<i64>,
        media_type: Option<&str>,
    ) -> Result<(), String> {
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        match (tmdb_id, media_type) {
            (Some(id), Some(mt)) => {
                conn.execute(
                    "UPDATE want_to_download SET notified_read = 1 WHERE tmdb_id = ?1 AND media_type = ?2",
                    params![id, mt],
                )
                .map_err(|e| e.to_string())?;
            }
            _ => {
                conn.execute(
                    "UPDATE want_to_download SET notified_read = 1 WHERE is_available = 1",
                    [],
                )
                .map_err(|e| e.to_string())?;
            }
        }
        Ok(())
    }

    pub fn clear_want_to_download_notification(
        &self,
        tmdb_id: Option<i64>,
        media_type: Option<&str>,
    ) -> Result<(), String> {
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        match (tmdb_id, media_type) {
            (Some(id), Some(mt)) => {
                conn.execute(
                    "UPDATE want_to_download SET notified_cleared = 1, notified_read = 1 WHERE tmdb_id = ?1 AND media_type = ?2",
                    params![id, mt],
                )
                .map_err(|e| e.to_string())?;
            }
            _ => {
                conn.execute(
                    "UPDATE want_to_download SET notified_cleared = 1, notified_read = 1 WHERE is_available = 1",
                    [],
                )
                .map_err(|e| e.to_string())?;
            }
        }
        Ok(())
    }

    pub fn upsert_want_to_download(&self, item: &WantToDownloadItem) -> Result<(), String> {
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        let now = Utc::now().to_rfc3339();
        let genres_json = serde_json::to_string(&item.genres).unwrap_or_else(|_| "[]".to_string());
        conn.execute(
            "INSERT INTO want_to_download (tmdb_id, media_type, title, year, director, genres_json, runtime, poster_local_path, overview, preferred_quality, added_at)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11)
             ON CONFLICT(tmdb_id, media_type) DO UPDATE SET
               title = excluded.title,
               year = COALESCE(excluded.year, want_to_download.year),
               director = COALESCE(excluded.director, want_to_download.director),
               genres_json = CASE WHEN excluded.genres_json != '[]' THEN excluded.genres_json ELSE want_to_download.genres_json END,
               runtime = COALESCE(excluded.runtime, want_to_download.runtime),
               poster_local_path = COALESCE(excluded.poster_local_path, want_to_download.poster_local_path),
               overview = COALESCE(excluded.overview, want_to_download.overview),
               preferred_quality = COALESCE(excluded.preferred_quality, want_to_download.preferred_quality)",
            params![
                item.tmdb_id,
                item.media_type,
                item.title,
                item.year,
                item.director,
                genres_json,
                item.runtime,
                item.poster_local_path,
                item.overview,
                item.preferred_quality,
                now
            ],
        )
        .map_err(|e| e.to_string())?;
        Ok(())
    }

    pub fn remove_want_to_download(&self, tmdb_id: i64, media_type: &str) -> Result<(), String> {
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        conn.execute(
            "DELETE FROM want_to_download WHERE tmdb_id = ?1 AND media_type = ?2",
            params![tmdb_id, media_type],
        )
        .map_err(|e| e.to_string())?;
        Ok(())
    }

    pub fn is_in_want_to_download(&self, tmdb_id: i64, media_type: &str) -> bool {
        let Ok(conn) = self.conn.lock() else {
            return false;
        };
        conn.query_row(
            "SELECT EXISTS(SELECT 1 FROM want_to_download WHERE tmdb_id = ?1 AND media_type = ?2)",
            params![tmdb_id, media_type],
            |r| r.get::<_, bool>(0),
        )
        .unwrap_or(false)
    }

    pub fn find_library_id_by_tmdb(&self, tmdb_id: i64, media_type: &str) -> Option<i64> {
        let Ok(conn) = self.conn.lock() else {
            return None;
        };
        conn.query_row(
            "SELECT id FROM media_items WHERE tmdb_id = ?1 AND media_type = ?2 LIMIT 1",
            params![tmdb_id, media_type],
            |r| r.get::<_, i64>(0),
        )
        .ok()
    }

    pub fn find_media_item_by_torrent_path(
        &self,
        hash: &str,
        content_path: &str,
        resolution: Option<String>,
    ) -> Result<Option<TorrentMatch>, String> {
        let norm = content_path.trim().trim_end_matches(['\\', '/']);
        if norm.is_empty() {
            return Ok(None);
        }
        let prefix_win = format!("{}\\%", norm);
        let prefix_unix = format!("{}/%", norm);
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        // Never treat a watched folder root as a single torrent's content path
        let is_watched_root: bool = conn
            .query_row(
                "SELECT EXISTS(
                    SELECT 1 FROM watched_folders
                    WHERE LOWER(RTRIM(RTRIM(path, '\\'), '/')) = LOWER(?1)
                )",
                params![norm],
                |row| row.get(0),
            )
            .unwrap_or(false);
        if is_watched_root {
            return Ok(None);
        }
        conn.query_row(
            "SELECT mi.id, mi.tmdb_id, mi.media_type, mi.title, mi.year, mi.director, mi.genres_json, mi.poster_local_path, mi.rating, mi.runtime
             FROM media_files mf
             JOIN media_items mi ON mi.id = mf.media_item_id
             WHERE LOWER(mf.file_path) = LOWER(?1)
                OR LOWER(mf.file_path) LIKE LOWER(?2)
                OR LOWER(mf.file_path) LIKE LOWER(?3)
             LIMIT 1",
            params![norm, prefix_win, prefix_unix],
            |row| {
                let genres_json: String = row.get(6)?;
                let genres: Vec<String> = serde_json::from_str(&genres_json).unwrap_or_default();
                Ok(TorrentMatch {
                    hash: hash.to_string(),
                    tmdb_id: row.get(1)?,
                    media_type: row.get(2)?,
                    title: row.get(3)?,
                    year: row.get(4)?,
                    director: row.get(5)?,
                    genres,
                    poster_local_path: row.get(7)?,
                    rating: row.get(8)?,
                    runtime: row.get(9)?,
                    resolution: resolution.clone(),
                    is_media: true,
                    media_item_id: Some(row.get(0)?),
                    files_checked: true,
                })
            },
        )
        .optional()
        .map_err(|e| e.to_string())
    }

    pub fn list_folders(&self) -> Result<Vec<WatchedFolder>, String> {
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        let mut stmt = conn
            .prepare("SELECT id, path, media_hint, created_at FROM watched_folders ORDER BY id ASC")
            .map_err(|e| e.to_string())?;
        let rows = stmt
            .query_map([], |row| {
                Ok(WatchedFolder {
                    id: row.get(0)?,
                    path: row.get(1)?,
                    media_hint: row.get(2)?,
                    created_at: row.get(3)?,
                })
            })
            .map_err(|e| e.to_string())?;

        let mut out = Vec::new();
        for r in rows {
            out.push(r.map_err(|e| e.to_string())?);
        }
        Ok(out)
    }

    pub fn add_folder(&self, path: &str, media_hint: &str) -> Result<WatchedFolder, String> {
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        let now = Utc::now().to_rfc3339();
        conn.execute(
            "INSERT INTO watched_folders (path, media_hint, created_at) VALUES (?1, ?2, ?3)
             ON CONFLICT(path) DO UPDATE SET media_hint = excluded.media_hint",
            params![path, media_hint, now],
        )
        .map_err(|e| e.to_string())?;

        conn.query_row(
            "SELECT id, path, media_hint, created_at FROM watched_folders WHERE path = ?1",
            params![path],
            |row| {
                Ok(WatchedFolder {
                    id: row.get(0)?,
                    path: row.get(1)?,
                    media_hint: row.get(2)?,
                    created_at: row.get(3)?,
                })
            },
        )
        .map_err(|e| e.to_string())
    }

    pub fn remove_folder(&self, folder_id: i64) -> Result<(), String> {
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        conn.execute("DELETE FROM watched_folders WHERE id = ?1", params![folder_id])
            .map_err(|e| e.to_string())?;
        // Clean up orphaned media_items that no longer have any files
        conn.execute(
            "DELETE FROM media_items WHERE id NOT IN (SELECT DISTINCT media_item_id FROM media_files)",
            [],
        )
        .map_err(|e| e.to_string())?;
        Ok(())
    }

    pub fn reset_library(&self) -> Result<(), String> {
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        conn.execute("DELETE FROM media_files", [])
            .map_err(|e| e.to_string())?;
        conn.execute("DELETE FROM media_items", [])
            .map_err(|e| e.to_string())?;
        conn.execute("DELETE FROM ignored_paths", [])
            .map_err(|e| e.to_string())?;
        Ok(())
    }

    pub fn is_path_ignored(&self, file_path: &str) -> bool {
        let Ok(conn) = self.conn.lock() else {
            return false;
        };
        conn.query_row(
            "SELECT EXISTS(SELECT 1 FROM ignored_paths WHERE file_path = ?1)",
            params![file_path],
            |r| r.get::<_, bool>(0),
        )
        .unwrap_or(false)
    }

    pub fn unignore_path_prefix(&self, path: &str) -> Result<(), String> {
        let norm = path.trim().trim_end_matches(['\\', '/']);
        if norm.is_empty() {
            return Ok(());
        }
        let prefix_win = format!("{}\\%", norm);
        let prefix_unix = format!("{}/%", norm);
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        conn.execute(
            "DELETE FROM ignored_paths
             WHERE LOWER(file_path) = LOWER(?1)
                OR LOWER(file_path) LIKE LOWER(?2)
                OR LOWER(file_path) LIKE LOWER(?3)",
            params![norm, prefix_win, prefix_unix],
        )
        .map_err(|e| e.to_string())?;
        Ok(())
    }

    pub fn remove_media_items(&self, media_ids: &[i64], ignore_files: bool) -> Result<(), String> {
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        let now = Utc::now().to_rfc3339();

        for &id in media_ids {
            if ignore_files {
                let mut stmt = conn
                    .prepare("SELECT file_path FROM media_files WHERE media_item_id = ?1")
                    .map_err(|e| e.to_string())?;
                let paths = stmt
                    .query_map(params![id], |r| r.get::<_, String>(0))
                    .map_err(|e| e.to_string())?;
                let mut to_ignore = Vec::new();
                for p in paths {
                    to_ignore.push(p.map_err(|e| e.to_string())?);
                }
                drop(stmt);
                for p in to_ignore {
                    conn.execute(
                        "INSERT OR IGNORE INTO ignored_paths (file_path, created_at) VALUES (?1, ?2)",
                        params![p, now],
                    )
                    .map_err(|e| e.to_string())?;
                }
            }
            conn.execute(
                "UPDATE torrent_matches SET media_item_id = NULL WHERE media_item_id = ?1",
                params![id],
            )
            .map_err(|e| e.to_string())?;
            conn.execute("DELETE FROM media_items WHERE id = ?1", params![id])
                .map_err(|e| e.to_string())?;
        }
        Ok(())
    }

    pub fn list_media(&self, query: &MediaQuery) -> Result<Vec<MediaItem>, String> {
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        let mut stmt = conn
            .prepare(
                "SELECT id, tmdb_id, media_type, title, original_title, year, overview,
                        director, genres_json, keywords_json, cast_json, rating, runtime,
                        poster_local_path, backdrop_local_path, watch_status, mood, mood_locked,
                        last_watched_at, added_at
                 FROM media_items",
            )
            .map_err(|e| e.to_string())?;

        let raw_items = stmt
            .query_map([], |row| {
                let genres_str: String = row.get(8)?;
                let keywords_str: String = row.get(9)?;
                let cast_str: String = row.get(10)?;
                Ok(MediaItem {
                    id: row.get(0)?,
                    tmdb_id: row.get(1)?,
                    media_type: row.get(2)?,
                    title: row.get(3)?,
                    original_title: row.get(4)?,
                    year: row.get(5)?,
                    overview: row.get(6)?,
                    director: row.get(7)?,
                    genres: serde_json::from_str(&genres_str).unwrap_or_default(),
                    keywords: serde_json::from_str(&keywords_str).unwrap_or_default(),
                    cast_members: serde_json::from_str(&cast_str).unwrap_or_default(),
                    rating: row.get(11)?,
                    runtime: row.get(12)?,
                    poster_local_path: row.get(13)?,
                    backdrop_local_path: row.get(14)?,
                    watch_status: row.get(15)?,
                    mood: row.get(16)?,
                    mood_locked: row.get::<_, i64>(17)? != 0,
                    last_watched_at: row.get(18)?,
                    added_at: row.get(19)?,
                    resolution: None,
                    has_subtitles: false,
                    file_count: 0,
                    watched_episodes: 0,
                    total_episodes: 0,
                    next_episode_label: None,
                    next_episode_file_path: None,
                    next_episode_id: None,
                    primary_file_path: None,
                })
            })
            .map_err(|e| e.to_string())?;

        let mut items = Vec::new();
        for row in raw_items {
            let mut item = row.map_err(|e| e.to_string())?;
            self.populate_file_stats(&conn, &mut item)?;
            items.push(item);
        }

        // Apply filters in Rust for clean flexibility with JSON arrays (genres, cast)
        let search_lc = query.search.as_ref().map(|s| s.trim().to_lowercase());
        items.retain(|item| {
            if let Some(mt) = &query.media_type {
                if !mt.is_empty() && mt != "all" && item.media_type != *mt {
                    return false;
                }
            }
            if let Some(ws) = &query.watch_status {
                if !ws.is_empty() && ws != "all" && item.watch_status != *ws {
                    return false;
                }
            }
            if let Some(m) = &query.mood {
                if !m.is_empty() && m != "all" && item.mood != *m {
                    return false;
                }
            }
            if let Some(y) = query.year {
                if item.year != Some(y) {
                    return false;
                }
            }
            if let Some(dec) = query.decade {
                match item.year {
                    Some(y) if y >= dec && y <= dec + 9 => {}
                    _ => return false,
                }
            }
            if let Some(dir) = &query.director {
                if !dir.is_empty() && dir != "all" {
                    let has_dir = item
                        .director
                        .as_deref()
                        .map(|d| d.split(',').any(|part| part.trim() == dir.as_str()))
                        .unwrap_or(false);
                    if !has_dir {
                        return false;
                    }
                }
            }
            if let Some(genre_filter) = &query.genre {
                if !genre_filter.is_empty()
                    && genre_filter != "all"
                    && !item.genres.iter().any(|g| g == genre_filter)
                {
                    return false;
                }
            }
            if let Some(genres_filter) = &query.genres {
                if !genres_filter.is_empty()
                    && !genres_filter
                        .iter()
                        .all(|gf| item.genres.iter().any(|ig| ig == gf))
                {
                    return false;
                }
            }
            if let Some(res) = &query.resolution {
                if !res.is_empty() && res != "all" && item.resolution.as_deref() != Some(res.as_str()) {
                    return false;
                }
            }
            if let Some(fid) = query.folder_id {
                let has_folder: bool = conn
                    .query_row(
                        "SELECT EXISTS(SELECT 1 FROM media_files WHERE media_item_id = ?1 AND folder_id = ?2)",
                        params![item.id, fid],
                        |r| r.get(0),
                    )
                    .unwrap_or(false);
                if !has_folder {
                    return false;
                }
            }
            if let Some(q) = &search_lc {
                if !q.is_empty() {
                    let in_title = item.title.to_lowercase().contains(q);
                    let in_dir = item
                        .director
                        .as_ref()
                        .map(|d| d.to_lowercase().contains(q))
                        .unwrap_or(false);
                    let in_cast = item
                        .cast_members
                        .iter()
                        .any(|c| c.to_lowercase().contains(q));
                    let in_genre = item.genres.iter().any(|g| g.to_lowercase().contains(q));
                    if !in_title && !in_dir && !in_cast && !in_genre {
                        return false;
                    }
                }
            }
            true
        });

        // Sort
        match query.sort_by.as_deref().unwrap_or("added_desc") {
            "year_desc" => items.sort_by(|a, b| b.year.unwrap_or(0).cmp(&a.year.unwrap_or(0))),
            "rating_desc" => items.sort_by(|a, b| {
                b.rating
                    .unwrap_or(0.0)
                    .partial_cmp(&a.rating.unwrap_or(0.0))
                    .unwrap_or(std::cmp::Ordering::Equal)
            }),
            "title_asc" => items.sort_by(|a, b| a.title.to_lowercase().cmp(&b.title.to_lowercase())),
            "last_watched_desc" => items.sort_by(|a, b| b.last_watched_at.cmp(&a.last_watched_at)),
            _ => items.sort_by(|a, b| b.added_at.cmp(&a.added_at)),
        }

        Ok(items)
    }

    fn populate_file_stats(&self, conn: &Connection, item: &mut MediaItem) -> Result<(), String> {
        let mut stmt = conn
            .prepare(
                "SELECT id, file_path, season, episode, resolution, has_subtitles, watched
                 FROM media_files
                 WHERE media_item_id = ?1
                 ORDER BY COALESCE(season, 0) ASC, COALESCE(episode, 0) ASC, file_name ASC",
            )
            .map_err(|e| e.to_string())?;

        let rows = stmt
            .query_map(params![item.id], |row| {
                Ok((
                    row.get::<_, i64>(0)?,
                    row.get::<_, String>(1)?,
                    row.get::<_, Option<i32>>(2)?,
                    row.get::<_, Option<i32>>(3)?,
                    row.get::<_, Option<String>>(4)?,
                    row.get::<_, i64>(5)? != 0,
                    row.get::<_, i64>(6)? != 0,
                ))
            })
            .map_err(|e| e.to_string())?;

        let mut file_count = 0i64;
        let mut watched_eps = 0i64;
        let mut any_subs = false;
        let mut best_res: Option<String> = None;
        let mut first_path: Option<String> = None;
        let mut next_ep: Option<(i64, String, String)> = None;

        for r in rows {
            let (fid, fpath, season, episode, res, subs, watched) =
                r.map_err(|e| e.to_string())?;
            file_count += 1;
            if first_path.is_none() {
                first_path = Some(fpath.clone());
            }
            if subs {
                any_subs = true;
            }
            if best_res.is_none() && res.is_some() {
                best_res = res;
            }
            if watched {
                watched_eps += 1;
            } else if item.media_type == "tv" && next_ep.is_none() {
                let label = match (season, episode) {
                    (Some(s), Some(e)) => format!("S{:02}E{:02}", s, e),
                    (None, Some(e)) => format!("E{:02}", e),
                    _ => "Next Episode".to_string(),
                };
                next_ep = Some((fid, label, fpath));
            }
        }

        item.file_count = file_count;
        item.total_episodes = if item.media_type == "tv" { file_count } else { 0 };
        item.watched_episodes = watched_eps;
        item.has_subtitles = any_subs;
        item.resolution = best_res;
        item.primary_file_path = first_path;
        if let Some((nid, label, path)) = next_ep {
            item.next_episode_id = Some(nid);
            item.next_episode_label = Some(label);
            item.next_episode_file_path = Some(path);
        }
        Ok(())
    }

    pub fn get_media_detail(&self, media_id: i64) -> Result<MediaDetail, String> {
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        let mut item = conn
            .query_row(
                "SELECT id, tmdb_id, media_type, title, original_title, year, overview,
                        director, genres_json, keywords_json, cast_json, rating, runtime,
                        poster_local_path, backdrop_local_path, watch_status, mood, mood_locked,
                        last_watched_at, added_at
                 FROM media_items WHERE id = ?1",
                params![media_id],
                |row| {
                    let genres_str: String = row.get(8)?;
                    let keywords_str: String = row.get(9)?;
                    let cast_str: String = row.get(10)?;
                    Ok(MediaItem {
                        id: row.get(0)?,
                        tmdb_id: row.get(1)?,
                        media_type: row.get(2)?,
                        title: row.get(3)?,
                        original_title: row.get(4)?,
                        year: row.get(5)?,
                        overview: row.get(6)?,
                        director: row.get(7)?,
                        genres: serde_json::from_str(&genres_str).unwrap_or_default(),
                        keywords: serde_json::from_str(&keywords_str).unwrap_or_default(),
                        cast_members: serde_json::from_str(&cast_str).unwrap_or_default(),
                        rating: row.get(11)?,
                        runtime: row.get(12)?,
                        poster_local_path: row.get(13)?,
                        backdrop_local_path: row.get(14)?,
                        watch_status: row.get(15)?,
                        mood: row.get(16)?,
                        mood_locked: row.get::<_, i64>(17)? != 0,
                        last_watched_at: row.get(18)?,
                        added_at: row.get(19)?,
                        resolution: None,
                        has_subtitles: false,
                        file_count: 0,
                        watched_episodes: 0,
                        total_episodes: 0,
                        next_episode_label: None,
                        next_episode_file_path: None,
                        next_episode_id: None,
                        primary_file_path: None,
                    })
                },
            )
            .map_err(|e| e.to_string())?;

        self.populate_file_stats(&conn, &mut item)?;

        let mut stmt = conn
            .prepare(
                "SELECT id, media_item_id, folder_id, file_path, file_name, file_size,
                        season, episode, episode_title, resolution, duration_secs, has_subtitles,
                        watched, last_watched_at, added_at
                 FROM media_files
                 WHERE media_item_id = ?1
                 ORDER BY COALESCE(season, 0) ASC, COALESCE(episode, 0) ASC, file_name ASC",
            )
            .map_err(|e| e.to_string())?;

        let rows = stmt
            .query_map(params![media_id], |row| {
                Ok(MediaFile {
                    id: row.get(0)?,
                    media_item_id: row.get(1)?,
                    folder_id: row.get(2)?,
                    file_path: row.get(3)?,
                    file_name: row.get(4)?,
                    file_size: row.get(5)?,
                    season: row.get(6)?,
                    episode: row.get(7)?,
                    episode_title: row.get(8)?,
                    resolution: row.get(9)?,
                    duration_secs: row.get(10)?,
                    has_subtitles: row.get::<_, i64>(11)? != 0,
                    watched: row.get::<_, i64>(12)? != 0,
                    last_watched_at: row.get(13)?,
                    added_at: row.get(14)?,
                })
            })
            .map_err(|e| e.to_string())?;

        let mut files = Vec::new();
        for r in rows {
            files.push(r.map_err(|e| e.to_string())?);
        }

        Ok(MediaDetail { item, files })
    }

    pub fn get_filter_options(&self, media_type: Option<&str>) -> Result<FilterOptions, String> {
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        let mut genres = BTreeSet::new();
        let mut directors = BTreeSet::new();
        let mut years = BTreeSet::new();
        let mut resolutions = BTreeSet::new();

        let filter_type = media_type.filter(|t| *t == "movie" || *t == "tv");

        let mut stmt = conn
            .prepare("SELECT media_type, genres_json, director, year FROM media_items")
            .map_err(|e| e.to_string())?;
        let rows = stmt
            .query_map([], |row| {
                Ok((
                    row.get::<_, String>(0)?,
                    row.get::<_, String>(1)?,
                    row.get::<_, Option<String>>(2)?,
                    row.get::<_, Option<i32>>(3)?,
                ))
            })
            .map_err(|e| e.to_string())?;

        for r in rows {
            let (mt, g_json, dir, yr) = r.map_err(|e| e.to_string())?;
            if let Some(ft) = filter_type {
                if mt != ft {
                    continue;
                }
            }
            if let Ok(list) = serde_json::from_str::<Vec<String>>(&g_json) {
                for g in list {
                    genres.insert(g);
                }
            }
            if let Some(d) = dir {
                if !d.trim().is_empty() {
                    directors.insert(d);
                }
            }
            if let Some(y) = yr {
                years.insert(y);
            }
        }

        let mut r_stmt = conn
            .prepare(
                "SELECT DISTINCT mf.resolution
                 FROM media_files mf
                 JOIN media_items m ON m.id = mf.media_item_id
                 WHERE mf.resolution IS NOT NULL AND (?1 IS NULL OR m.media_type = ?1)",
            )
            .map_err(|e| e.to_string())?;
        let r_rows = r_stmt
            .query_map(params![filter_type], |row| row.get::<_, String>(0))
            .map_err(|e| e.to_string())?;
        for r in r_rows {
            resolutions.insert(r.map_err(|e| e.to_string())?);
        }

        Ok(FilterOptions {
            genres: genres.into_iter().collect(),
            directors: directors.into_iter().collect(),
            years: years.into_iter().rev().collect(),
            resolutions: resolutions.into_iter().collect(),
        })
    }

    pub fn set_watch_status(&self, media_id: i64, status: &str) -> Result<(), String> {
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        if status == "to_watch" || status == "untracked" {
            conn.execute(
                "UPDATE media_items SET watch_status = ?1, last_watched_at = NULL WHERE id = ?2",
                params![status, media_id],
            )
            .map_err(|e| e.to_string())?;
        } else if status == "watching" || status == "watched" {
            let now = Utc::now().to_rfc3339();
            conn.execute(
                "UPDATE media_items SET watch_status = ?1, last_watched_at = ?2 WHERE id = ?3",
                params![status, now, media_id],
            )
            .map_err(|e| e.to_string())?;
        } else {
            // For rewatch, preserve existing last_watched_at (do not fabricate a watch date)
            conn.execute(
                "UPDATE media_items SET watch_status = ?1 WHERE id = ?2",
                params![status, media_id],
            )
            .map_err(|e| e.to_string())?;
        }

        if status == "watched" {
            conn.execute(
                "UPDATE media_files SET watched = 1 WHERE media_item_id = ?1",
                params![media_id],
            )
            .map_err(|e| e.to_string())?;
        } else if status == "to_watch" || status == "untracked" {
            conn.execute(
                "UPDATE media_files SET watched = 0, last_watched_at = NULL WHERE media_item_id = ?1",
                params![media_id],
            )
            .map_err(|e| e.to_string())?;
        }
        Ok(())
    }

    pub fn set_mood(&self, media_id: i64, mood: &str) -> Result<(), String> {
        let valid = matches!(
            mood,
            "uncategorized" | "light" | "heavy" | "intense" | "curious"
        );
        if !valid {
            return Err(format!("Invalid mood: {}", mood));
        }
        let locked: i64 = if mood == "uncategorized" { 0 } else { 1 };
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        conn.execute(
            "UPDATE media_items SET mood = ?1, mood_locked = ?2 WHERE id = ?3",
            params![mood, locked, media_id],
        )
        .map_err(|e| e.to_string())?;
        Ok(())
    }

    pub fn auto_categorize_moods(&self) -> Result<AutoCategorizeResult, String> {
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        let mut stmt = conn
            .prepare(
                "SELECT id, mood, genres_json, keywords_json
                 FROM media_items
                 WHERE mood_locked = 0",
            )
            .map_err(|e| e.to_string())?;

        let rows: Vec<(i64, String, String, String)> = stmt
            .query_map([], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?)))
            .map_err(|e| e.to_string())?
            .filter_map(|r| r.ok())
            .collect();
        drop(stmt);

        let mut categorized = 0usize;
        let mut remaining = 0usize;

        for (id, current_mood, genres_json, keywords_json) in rows {
            let genres: Vec<String> = serde_json::from_str(&genres_json).unwrap_or_default();
            let keywords: Vec<String> = serde_json::from_str(&keywords_json).unwrap_or_default();
            let next_mood = classify_mood(&genres, &keywords);
            if next_mood != "uncategorized" {
                if next_mood != current_mood {
                    conn.execute(
                        "UPDATE media_items SET mood = ?1 WHERE id = ?2",
                        params![next_mood, id],
                    )
                    .map_err(|e| e.to_string())?;
                    categorized += 1;
                }
            } else {
                remaining += 1;
            }
        }

        Ok(AutoCategorizeResult {
            categorized,
            remaining,
        })
    }

    pub fn apply_mood_updates(&self, updates: &[MoodUpdateItem]) -> Result<usize, String> {
        let mut conn = self.conn.lock().map_err(|e| e.to_string())?;
        let tx = conn.transaction().map_err(|e| e.to_string())?;
        let mut updated = 0usize;

        for u in updates {
            let valid = matches!(
                u.mood.as_str(),
                "uncategorized" | "light" | "heavy" | "intense" | "curious"
            );
            if !valid {
                continue;
            }
            let locked: i64 = if u.mood == "uncategorized" { 0 } else { 1 };
            tx.execute(
                "UPDATE media_items SET mood = ?1, mood_locked = ?2 WHERE id = ?3",
                params![u.mood, locked, u.media_id],
            )
            .map_err(|e| e.to_string())?;
            updated += 1;
        }

        tx.commit().map_err(|e| e.to_string())?;
        Ok(updated)
    }

    pub fn set_file_watched(&self, file_id: i64, watched: bool) -> Result<(), String> {
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        let now = Utc::now().to_rfc3339();
        conn.execute(
            "UPDATE media_files SET watched = ?1, last_watched_at = CASE WHEN ?1 = 1 THEN ?2 ELSE last_watched_at END WHERE id = ?3",
            params![if watched { 1 } else { 0 }, now, file_id],
        )
        .map_err(|e| e.to_string())?;

        let media_item_id: i64 = conn
            .query_row(
                "SELECT media_item_id FROM media_files WHERE id = ?1",
                params![file_id],
                |r| r.get(0),
            )
            .map_err(|e| e.to_string())?;

        self.recompute_media_watch_status(&conn, media_item_id, if watched { Some(&now) } else { None })
    }

    pub fn mark_file_played(&self, file_path: &str) -> Result<(), String> {
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        let now = Utc::now().to_rfc3339();
        let row: Option<(i64, i64)> = conn
            .query_row(
                "SELECT id, media_item_id FROM media_files WHERE file_path = ?1",
                params![file_path],
                |r| Ok((r.get(0)?, r.get(1)?)),
            )
            .optional()
            .map_err(|e| e.to_string())?;

        if let Some((fid, mid)) = row {
            conn.execute(
                "UPDATE media_files SET last_watched_at = ?1 WHERE id = ?2",
                params![now, fid],
            )
            .map_err(|e| e.to_string())?;
            conn.execute(
                "UPDATE media_items SET watch_status = 'watching', last_watched_at = ?1 WHERE id = ?2",
                params![now, mid],
            )
            .map_err(|e| e.to_string())?;
        }
        Ok(())
    }

    fn recompute_media_watch_status(
        &self,
        conn: &Connection,
        media_item_id: i64,
        watched_at: Option<&str>,
    ) -> Result<(), String> {
        let (total, watched_count): (i64, i64) = conn
            .query_row(
                "SELECT COUNT(*), COALESCE(SUM(watched), 0) FROM media_files WHERE media_item_id = ?1",
                params![media_item_id],
                |r| Ok((r.get(0)?, r.get(1)?)),
            )
            .map_err(|e| e.to_string())?;

        let status = if watched_count == 0 {
            "to_watch"
        } else if watched_count >= total {
            "watched"
        } else {
            "watching"
        };

        if status == "to_watch" || status == "untracked" {
            conn.execute(
                "UPDATE media_items SET watch_status = ?1, last_watched_at = NULL WHERE id = ?2",
                params![status, media_item_id],
            )
            .map_err(|e| e.to_string())?;
        } else {
            conn.execute(
                "UPDATE media_items SET watch_status = ?1, last_watched_at = COALESCE(?2, last_watched_at) WHERE id = ?3",
                params![status, watched_at, media_item_id],
            )
            .map_err(|e| e.to_string())?;
        }
        Ok(())
    }
}
