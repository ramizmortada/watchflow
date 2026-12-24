use super::media::{normalize_genres};
use super::playback::{PLAYBACK_PROGRESS_SQL, SUBTITLE_PREFS_SQL, SCREENSHOTS_SQL};
use super::Database;
use rusqlite::{params, Connection, OptionalExtension};
use std::path::PathBuf;

impl Database {
    pub(super) fn open_and_migrate(db_path: PathBuf) -> Result<Connection, String> {
        if let Some(parent) = db_path.parent() {
            std::fs::create_dir_all(parent).map_err(|e| e.to_string())?;
        }
        // Write a one-time safety backup before running schema v2 migration on an existing DB
        let backup_path = db_path.with_file_name("watchflow.db.bak");
        let db_existed = db_path.exists();
        let conn = Connection::open(&db_path).map_err(|e| e.to_string())?;
        if db_existed && !backup_path.exists() {
            let already_migrated: bool = conn
                .query_row(
                    "SELECT value FROM settings WHERE key = 'schema_v2_tracker_migrated'",
                    [],
                    |r| r.get::<_, String>(0),
                )
                .optional()
                .ok()
                .flatten()
                .map(|v| v == "true")
                .unwrap_or(false);
            if !already_migrated {
                let _ = std::fs::copy(&db_path, &backup_path);
            }
        }
        // Write a one-time safety backup before running schema v3 migration on an existing DB
        if db_existed {
            let v3_migrated: bool = conn
                .query_row(
                    "SELECT value FROM settings WHERE key = 'schema_v3_provider_agnostic_migrated'",
                    [],
                    |r| r.get::<_, String>(0),
                )
                .optional()
                .ok()
                .flatten()
                .map(|v| v == "true")
                .unwrap_or(false);
            if !v3_migrated {
                let _ = conn.execute_batch("PRAGMA wal_checkpoint(TRUNCATE);");
                let backup_v3 = db_path.with_file_name("watchflow.db.bak-pre-v3");
                if !backup_v3.exists() {
                    let _ = std::fs::copy(&db_path, &backup_v3);
                }
            }
        }
        conn.execute_batch(
            "
            PRAGMA foreign_keys = ON;
            PRAGMA journal_mode = WAL;
            PRAGMA synchronous = NORMAL;
            PRAGMA temp_store = MEMORY;
            PRAGMA cache_size = -16000;
            PRAGMA busy_timeout = 5000;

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
                created_at TEXT NOT NULL,
                title TEXT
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

            CREATE TABLE IF NOT EXISTS watched_episodes (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                media_item_id INTEGER NOT NULL,
                season_number INTEGER NOT NULL,
                episode_number INTEGER NOT NULL,
                episode_title TEXT,
                runtime INTEGER,
                watched_at TEXT NOT NULL,
                FOREIGN KEY (media_item_id) REFERENCES media_items(id) ON DELETE CASCADE,
                UNIQUE(media_item_id, season_number, episode_number)
            );

            CREATE TABLE IF NOT EXISTS custom_lists (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                name TEXT NOT NULL,
                slug TEXT NOT NULL UNIQUE,
                description TEXT,
                list_mode TEXT NOT NULL DEFAULT 'standard',
                default_view_mode TEXT NOT NULL DEFAULT 'minimal',
                default_group_by TEXT NOT NULL DEFAULT 'none',
                created_at TEXT NOT NULL,
                updated_at TEXT NOT NULL
            );

            CREATE TABLE IF NOT EXISTS custom_list_items (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                list_id INTEGER NOT NULL,
                media_item_id INTEGER NOT NULL,
                notes TEXT,
                tier TEXT,
                sort_order INTEGER NOT NULL DEFAULT 0,
                added_at TEXT NOT NULL,
                FOREIGN KEY (list_id) REFERENCES custom_lists(id) ON DELETE CASCADE,
                FOREIGN KEY (media_item_id) REFERENCES media_items(id) ON DELETE CASCADE,
                UNIQUE(list_id, media_item_id)
            );

            CREATE TABLE IF NOT EXISTS custom_list_people (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                list_id INTEGER NOT NULL,
                tmdb_person_id INTEGER,
                name TEXT NOT NULL,
                department TEXT,
                known_for TEXT,
                profile_url TEXT,
                notes TEXT,
                tier TEXT,
                sort_order INTEGER NOT NULL DEFAULT 0,
                added_at TEXT NOT NULL,
                FOREIGN KEY (list_id) REFERENCES custom_lists(id) ON DELETE CASCADE,
                UNIQUE(list_id, name)
            );

            CREATE TABLE IF NOT EXISTS entries (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                media_item_id INTEGER NOT NULL,
                status TEXT,
                logged_date TEXT,
                date_precision TEXT,
                is_rewatch INTEGER NOT NULL DEFAULT 0,
                tier TEXT,
                body TEXT,
                is_review INTEGER NOT NULL DEFAULT 0,
                has_spoilers INTEGER NOT NULL DEFAULT 0,
                created_at TEXT NOT NULL,
                updated_at TEXT NOT NULL,
                sync_dirty INTEGER NOT NULL DEFAULT 0,
                snapshot_title TEXT,
                snapshot_media_type TEXT,
                snapshot_year INTEGER,
                snapshot_poster_local_path TEXT,
                snapshot_runtime INTEGER
            );

            CREATE INDEX IF NOT EXISTS idx_entries_media
                ON entries(media_item_id, logged_date DESC);

            CREATE INDEX IF NOT EXISTS idx_entries_date
                ON entries(logged_date DESC, created_at DESC);

            CREATE INDEX IF NOT EXISTS idx_media_files_item
                ON media_files(media_item_id);

            CREATE INDEX IF NOT EXISTS idx_watched_episodes_item
                ON watched_episodes(media_item_id);

            CREATE INDEX IF NOT EXISTS idx_media_items_tmdb
                ON media_items(tmdb_id, media_type);

            CREATE TABLE IF NOT EXISTS response_cache (
                cache_key TEXT PRIMARY KEY,
                payload TEXT NOT NULL,
                expires_at INTEGER NOT NULL
            );

            CREATE INDEX IF NOT EXISTS idx_response_cache_expires
                ON response_cache(expires_at);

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

            CREATE TABLE IF NOT EXISTS direct_downloads (
                hash TEXT PRIMARY KEY,
                url TEXT NOT NULL,
                headers_json TEXT NOT NULL DEFAULT '{}',
                title TEXT NOT NULL,
                year INTEGER,
                media_type TEXT NOT NULL DEFAULT 'movie',
                tmdb_id INTEGER,
                save_path TEXT NOT NULL,
                out_path TEXT NOT NULL,
                total_size INTEGER NOT NULL DEFAULT 0,
                downloaded INTEGER NOT NULL DEFAULT 0,
                state TEXT NOT NULL DEFAULT 'pausedDL',
                chunk_size INTEGER NOT NULL DEFAULT 0,
                completed_json TEXT NOT NULL DEFAULT '[]',
                etag TEXT,
                last_modified TEXT,
                added_on INTEGER NOT NULL,
                updated_at INTEGER NOT NULL
            );
            ",
        )
        .map_err(|e| e.to_string())?;

        conn.execute_batch(PLAYBACK_PROGRESS_SQL)
            .map_err(|e| e.to_string())?;
        conn.execute_batch(SUBTITLE_PREFS_SQL)
            .map_err(|e| e.to_string())?;
        conn.execute_batch(SCREENSHOTS_SQL)
            .map_err(|e| e.to_string())?;

        // D8: screenshots remember where they were taken from so the title
        // page can reopen that video at the capture time. Existing databases
        // get the new nullable columns added in place.
        let shot_cols: Vec<String> = conn
            .prepare("PRAGMA table_info(screenshots)")
            .and_then(|mut s| {
                let rows = s.query_map([], |r| r.get::<_, String>(1))?;
                Ok(rows.flatten().collect())
            })
            .unwrap_or_default();
        for (col, def) in [
            ("source_path", "TEXT"),
            ("season", "INTEGER"),
            ("episode", "INTEGER"),
            ("file_id", "INTEGER"),
            ("episode_title", "TEXT"),
            ("runtime", "INTEGER"),
        ] {
            if !shot_cols.iter().any(|c| c == col) {
                let _ = conn.execute(
                    &format!("ALTER TABLE screenshots ADD COLUMN {} {}", col, def),
                    [],
                );
            }
        }

        let wtd_cols: Vec<String> = conn
            .prepare("PRAGMA table_info(want_to_download)")
            .and_then(|mut s| {
                let rows = s.query_map([], |r| r.get::<_, String>(1))?;
                Ok(rows.flatten().collect())
            })
            .unwrap_or_default();
        let cl_cols: Vec<String> = conn
            .prepare("PRAGMA table_info(custom_lists)")
            .and_then(|mut s| {
                let rows = s.query_map([], |r| r.get::<_, String>(1))?;
                Ok(rows.flatten().collect())
            })
            .unwrap_or_default();
        if !cl_cols.iter().any(|c| c == "list_type") {
            let _ = conn.execute(
                "ALTER TABLE custom_lists ADD COLUMN list_type TEXT NOT NULL DEFAULT 'media'",
                [],
            );
        }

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
        if !wtd_cols.iter().any(|c| c == "original_language") {
            let _ = conn.execute(
                "ALTER TABLE want_to_download ADD COLUMN original_language TEXT",
                [],
            );
        }
        if !wtd_cols.iter().any(|c| c == "origin_country_json") {
            let _ = conn.execute(
                "ALTER TABLE want_to_download ADD COLUMN origin_country_json TEXT",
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

        // Schema v2 tracker columns (Musubi-aligned, non-destructive)
        for (col_name, col_def) in [
            ("imdb_id", "TEXT"),
            ("external_id", "TEXT"),
            ("track_status", "TEXT NOT NULL DEFAULT 'none'"),
            ("want_to_watch", "INTEGER NOT NULL DEFAULT 0"),
            ("planned_priority", "TEXT"),
            ("is_favorite", "INTEGER NOT NULL DEFAULT 0"),
            ("tier", "TEXT"),
            ("total_seasons", "INTEGER"),
            ("total_episodes", "INTEGER"),
            ("last_watched_season", "INTEGER"),
            ("last_watched_episode", "INTEGER"),
            ("completed_at", "TEXT"),
            ("updated_at", "TEXT"),
            ("sync_dirty", "INTEGER NOT NULL DEFAULT 0"),
            ("synced_at", "TEXT"),
            ("auto_match_disabled", "INTEGER NOT NULL DEFAULT 0"),
            ("original_language", "TEXT"),
            ("origin_country_json", "TEXT"),
        ] {
            if !media_cols.iter().any(|n| n == col_name) {
                let sql = format!("ALTER TABLE media_items ADD COLUMN {} {}", col_name, col_def);
                conn.execute(&sql, []).map_err(|e| e.to_string())?;
            }
        }

        conn.execute(
            "CREATE UNIQUE INDEX IF NOT EXISTS idx_media_external_type
             ON media_items(external_id, media_type)
             WHERE external_id IS NOT NULL",
            [],
        )
        .map_err(|e| e.to_string())?;

        conn.execute(
            "CREATE UNIQUE INDEX IF NOT EXISTS idx_media_imdb_type
             ON media_items(imdb_id, media_type)
             WHERE imdb_id IS NOT NULL",
            [],
        )
        .map_err(|e| e.to_string())?;

        // Migrate legacy watch_status values to updated terminology
        conn.execute_batch(
            "
            UPDATE media_items SET watch_status = 'to_watch' WHERE watch_status IN ('plan_to_watch', 'unwatched', 'up_next');
            ",
        )
        .map_err(|e| e.to_string())?;

        // One-time v2 tracker data backfill (guarded so future runs never overwrite user changes)
        let v2_migrated: bool = conn
            .query_row(
                "SELECT value FROM settings WHERE key = 'schema_v2_tracker_migrated'",
                [],
                |r| r.get::<_, String>(0),
            )
            .optional()
            .map_err(|e| e.to_string())?
            .map(|v| v == "true")
            .unwrap_or(false);

        if !v2_migrated {
            conn.execute_batch(
                "
                UPDATE media_items
                SET external_id = CAST(tmdb_id AS TEXT)
                WHERE tmdb_id IS NOT NULL AND external_id IS NULL;

                UPDATE media_items
                SET updated_at = COALESCE(last_watched_at, added_at)
                WHERE updated_at IS NULL;

                UPDATE media_items
                SET track_status = 'none', want_to_watch = 0
                WHERE watch_status = 'untracked';

                UPDATE media_items
                SET track_status = 'planned', want_to_watch = 1
                WHERE watch_status = 'to_watch';

                UPDATE media_items
                SET track_status = 'in_progress', want_to_watch = 0
                WHERE watch_status = 'watching';

                UPDATE media_items
                SET track_status = 'completed',
                    want_to_watch = 0,
                    completed_at = COALESCE(completed_at, last_watched_at, added_at)
                WHERE watch_status = 'watched';

                UPDATE media_items
                SET track_status = 'completed',
                    want_to_watch = 1,
                    completed_at = COALESCE(completed_at, last_watched_at, added_at)
                WHERE watch_status = 'rewatch';

                INSERT OR IGNORE INTO watched_episodes
                    (media_item_id, season_number, episode_number, episode_title, runtime, watched_at)
                SELECT
                    mf.media_item_id,
                    mf.season,
                    mf.episode,
                    mf.episode_title,
                    CASE WHEN mf.duration_secs IS NOT NULL AND mf.duration_secs > 0
                         THEN CAST(ROUND(mf.duration_secs / 60.0) AS INTEGER)
                         ELSE NULL END,
                    COALESCE(mf.last_watched_at, mi.last_watched_at, mf.added_at)
                FROM media_files mf
                JOIN media_items mi ON mi.id = mf.media_item_id
                WHERE mi.media_type = 'tv'
                  AND mf.watched = 1
                  AND mf.season IS NOT NULL
                  AND mf.episode IS NOT NULL;

                INSERT INTO settings (key, value)
                VALUES ('schema_v2_tracker_migrated', 'true')
                ON CONFLICT(key) DO UPDATE SET value = 'true';
                ",
            )
            .map_err(|e| e.to_string())?;
        }

        // Idempotent v3 provider-agnostic columns on torrent_matches & direct_downloads
        for table in ["torrent_matches", "direct_downloads"] {
            let pragma_sql = format!("PRAGMA table_info({})", table);
            let mut cols_stmt = conn.prepare(&pragma_sql).map_err(|e| e.to_string())?;
            let cols: Vec<String> = cols_stmt
                .query_map([], |r| r.get(1))
                .map_err(|e| e.to_string())?
                .filter_map(|r| r.ok())
                .collect();
            for (col_name, col_def) in [("imdb_id", "TEXT"), ("external_key", "TEXT")] {
                if !cols.iter().any(|c| c == col_name) {
                    let sql = format!("ALTER TABLE {} ADD COLUMN {} {}", table, col_name, col_def);
                    conn.execute(&sql, []).map_err(|e| e.to_string())?;
                }
            }
        }

        // One-time atomic v3 migration: make want_to_download provider-agnostic (nullable tmdb_id + imdb_id + external_key)
        let v3_migrated: bool = conn
            .query_row(
                "SELECT value FROM settings WHERE key = 'schema_v3_provider_agnostic_migrated'",
                [],
                |r| r.get::<_, String>(0),
            )
            .optional()
            .map_err(|e| e.to_string())?
            .map(|v| v == "true")
            .unwrap_or(false);

        if !v3_migrated {
            let wtd_cols: Vec<String> = conn
                .prepare("PRAGMA table_info(want_to_download)")
                .map_err(|e| e.to_string())?
                .query_map([], |r| r.get(1))
                .map_err(|e| e.to_string())?
                .filter_map(|r| r.ok())
                .collect();

            if !wtd_cols.iter().any(|c| c == "external_key") {
                conn.execute_batch(
                    "
                    BEGIN IMMEDIATE;

                    CREATE TABLE want_to_download_new (
                        id INTEGER PRIMARY KEY AUTOINCREMENT,
                        tmdb_id INTEGER,
                        imdb_id TEXT,
                        external_key TEXT NOT NULL,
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
                        last_seen_season INTEGER,
                        last_seen_episode INTEGER,
                        latest_release_label TEXT,
                        original_language TEXT,
                        origin_country_json TEXT,
                        UNIQUE(external_key, media_type)
                    );

                    INSERT INTO want_to_download_new (
                        id, tmdb_id, imdb_id, external_key, media_type, title, year, director,
                        genres_json, runtime, poster_local_path, overview, preferred_quality,
                        added_at, is_available, available_at, notified_read, notified_cleared,
                        last_seen_season, last_seen_episode, latest_release_label,
                        original_language, origin_country_json
                    )
                    SELECT
                        id,
                        tmdb_id,
                        NULL,
                        'tmdb:' || CAST(tmdb_id AS TEXT),
                        media_type,
                        title,
                        year,
                        director,
                        genres_json,
                        runtime,
                        poster_local_path,
                        overview,
                        preferred_quality,
                        added_at,
                        is_available,
                        available_at,
                        notified_read,
                        notified_cleared,
                        last_seen_season,
                        last_seen_episode,
                        latest_release_label,
                        original_language,
                        origin_country_json
                    FROM want_to_download;

                    DROP TABLE want_to_download;
                    ALTER TABLE want_to_download_new RENAME TO want_to_download;

                    INSERT INTO settings (key, value)
                    VALUES ('schema_v3_provider_agnostic_migrated', 'true')
                    ON CONFLICT(key) DO UPDATE SET value = 'true';

                    COMMIT;
                    ",
                )
                .map_err(|e| e.to_string())?;
            } else {
                conn.execute(
                    "INSERT INTO settings (key, value)
                     VALUES ('schema_v3_provider_agnostic_migrated', 'true')
                     ON CONFLICT(key) DO UPDATE SET value = 'true'",
                    [],
                )
                .map_err(|e| e.to_string())?;
            }
        }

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

        // Migrate entries into detached snapshots: diary entries must survive
        // when a title is removed from the library, so the FK cascade to
        // media_items is dropped and snapshot fields hold the title metadata.
        let entry_cols: Vec<String> = conn
            .prepare("PRAGMA table_info(entries)")
            .and_then(|mut s| {
                let rows = s.query_map([], |r| r.get::<_, String>(1))?;
                Ok(rows.flatten().collect())
            })
            .unwrap_or_default();
        if !entry_cols.iter().any(|c| c == "snapshot_title") {
            conn.execute_batch(
                "
                BEGIN;
                CREATE TABLE entries_snapshot (
                    id INTEGER PRIMARY KEY AUTOINCREMENT,
                    media_item_id INTEGER NOT NULL,
                    status TEXT,
                    logged_date TEXT,
                    date_precision TEXT,
                    is_rewatch INTEGER NOT NULL DEFAULT 0,
                    tier TEXT,
                    body TEXT,
                    is_review INTEGER NOT NULL DEFAULT 0,
                    has_spoilers INTEGER NOT NULL DEFAULT 0,
                    created_at TEXT NOT NULL,
                    updated_at TEXT NOT NULL,
                    sync_dirty INTEGER NOT NULL DEFAULT 0,
                    snapshot_title TEXT,
                    snapshot_media_type TEXT,
                    snapshot_year INTEGER,
                    snapshot_poster_local_path TEXT,
                    snapshot_runtime INTEGER
                );
                INSERT INTO entries_snapshot
                    (id, media_item_id, status, logged_date, date_precision, is_rewatch, tier,
                     body, is_review, has_spoilers, created_at, updated_at, sync_dirty,
                     snapshot_title, snapshot_media_type, snapshot_year,
                     snapshot_poster_local_path, snapshot_runtime)
                SELECT e.id, e.media_item_id, e.status, e.logged_date, e.date_precision,
                       e.is_rewatch, e.tier, e.body, e.is_review, e.has_spoilers,
                       e.created_at, e.updated_at, e.sync_dirty,
                       mi.title, mi.media_type, mi.year, mi.poster_local_path, mi.runtime
                FROM entries e
                LEFT JOIN media_items mi ON mi.id = e.media_item_id;
                DROP TABLE entries;
                ALTER TABLE entries_snapshot RENAME TO entries;
                CREATE INDEX IF NOT EXISTS idx_entries_media
                    ON entries(media_item_id, logged_date DESC);
                CREATE INDEX IF NOT EXISTS idx_entries_date
                    ON entries(logged_date DESC, created_at DESC);
                COMMIT;
                ",
            )
            .map_err(|e| e.to_string())?;
        }

        let ignored_cols: Vec<String> = conn
            .prepare("PRAGMA table_info(ignored_paths)")
            .and_then(|mut s| {
                let rows = s.query_map([], |r| r.get::<_, String>(1))?;
                Ok(rows.flatten().collect())
            })
            .unwrap_or_default();
        if !ignored_cols.iter().any(|c| c == "title") {
            let _ = conn.execute("ALTER TABLE ignored_paths ADD COLUMN title TEXT", []);
        }

        for (table, column, ddl) in [
            (
                "entries",
                "tags_json",
                "ALTER TABLE entries ADD COLUMN tags_json TEXT NOT NULL DEFAULT '[]'",
            ),
            (
                "custom_lists",
                "tags_json",
                "ALTER TABLE custom_lists ADD COLUMN tags_json TEXT NOT NULL DEFAULT '[]'",
            ),
        ] {
            let cols: Vec<String> = conn
                .prepare(&format!("PRAGMA table_info({})", table))
                .and_then(|mut s| {
                    let rows = s.query_map([], |r| r.get::<_, String>(1))?;
                    Ok(rows.flatten().collect())
                })
                .unwrap_or_default();
            if !cols.iter().any(|c| c == column) {
                let _ = conn.execute(ddl, []);
            }
        }

        Ok(conn)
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
}
