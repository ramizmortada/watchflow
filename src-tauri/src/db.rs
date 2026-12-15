use crate::models::{
    AppSettings, FilterOptions, MediaDetail, MediaFile, MediaItem, MediaQuery, WatchedFolder,
};
use chrono::Utc;
use rusqlite::{params, Connection, OptionalExtension};
use std::collections::BTreeSet;
use std::path::PathBuf;
use std::sync::Mutex;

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
                cast_json TEXT NOT NULL DEFAULT '[]',
                rating REAL,
                runtime INTEGER,
                poster_local_path TEXT,
                backdrop_local_path TEXT,
                watch_status TEXT NOT NULL DEFAULT 'untracked',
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
            ",
        )
        .map_err(|e| e.to_string())?;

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

        Ok(AppSettings {
            tmdb_api_key,
            player_path,
            auto_apply_folder_posters,
            gemini_api_key,
            gemini_model,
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
        Ok(())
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
                        director, genres_json, cast_json, rating, runtime,
                        poster_local_path, backdrop_local_path, watch_status,
                        last_watched_at, added_at
                 FROM media_items",
            )
            .map_err(|e| e.to_string())?;

        let raw_items = stmt
            .query_map([], |row| {
                let genres_str: String = row.get(8)?;
                let cast_str: String = row.get(9)?;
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
                    cast_members: serde_json::from_str(&cast_str).unwrap_or_default(),
                    rating: row.get(10)?,
                    runtime: row.get(11)?,
                    poster_local_path: row.get(12)?,
                    backdrop_local_path: row.get(13)?,
                    watch_status: row.get(14)?,
                    last_watched_at: row.get(15)?,
                    added_at: row.get(16)?,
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
                    if item.director.as_deref() != Some(dir.as_str()) {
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
                        director, genres_json, cast_json, rating, runtime,
                        poster_local_path, backdrop_local_path, watch_status,
                        last_watched_at, added_at
                 FROM media_items WHERE id = ?1",
                params![media_id],
                |row| {
                    let genres_str: String = row.get(8)?;
                    let cast_str: String = row.get(9)?;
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
                        cast_members: serde_json::from_str(&cast_str).unwrap_or_default(),
                        rating: row.get(10)?,
                        runtime: row.get(11)?,
                        poster_local_path: row.get(12)?,
                        backdrop_local_path: row.get(13)?,
                        watch_status: row.get(14)?,
                        last_watched_at: row.get(15)?,
                        added_at: row.get(16)?,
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
