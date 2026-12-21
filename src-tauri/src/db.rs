use crate::models::{
    AppSettings, AutoCategorizeResult, CustomListDetail, CustomListItemView, CustomListPersonView,
    CustomListSummary, DiaryEntryItem, DiaryMonthOption, DiaryQuery, DiaryResponse, EntriesQuery,
    Entry, EpisodeRefInput, FilterOptions, ImportEpisodeInput, LibraryStats, ListMembershipInfo,
    ListPersonInput, MediaDetail, MediaFile, MediaItem, MediaQuery, MoodUpdateItem, RewatchInfo,
    SaveEntryInput, StatCountItem, StatsActivityBucket, TorrentMatch, WantToDownloadItem,
    WatchedEpisode, WatchedFolder,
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

pub fn next_completed_at(
    prev_status: &str,
    next_status: &str,
    prev_completed_at: Option<&str>,
    now: &str,
) -> Option<String> {
    if next_status != "completed" {
        return None;
    }
    if prev_status != "completed" {
        return Some(now.to_string());
    }
    prev_completed_at
        .filter(|s| !s.is_empty())
        .map(|s| s.to_string())
        .or_else(|| Some(now.to_string()))
}

pub fn legacy_status_to_tracker(watch_status: &str) -> (&'static str, bool) {
    match watch_status {
        "to_watch" | "plan_to_watch" | "unwatched" | "up_next" => ("planned", true),
        "watching" => ("in_progress", false),
        "watched" => ("completed", false),
        "rewatch" => ("completed", true),
        _ => ("none", false),
    }
}

pub fn tracker_to_legacy_status(track_status: &str, want_to_watch: bool) -> &'static str {
    match track_status {
        "in_progress" => "watching",
        "completed" if want_to_watch => "rewatch",
        "completed" => "watched",
        "planned" => "to_watch",
        _ if want_to_watch => "to_watch",
        _ => "untracked",
    }
}

pub fn prune_untracked_orphans(conn: &Connection) -> Result<usize, String> {
    conn.execute(
        "DELETE FROM media_items
         WHERE id NOT IN (SELECT DISTINCT media_item_id FROM media_files)
           AND track_status = 'none'
           AND want_to_watch = 0
           AND is_favorite = 0
           AND tier IS NULL
           AND id NOT IN (SELECT DISTINCT media_item_id FROM custom_list_items)
           AND id NOT IN (SELECT DISTINCT media_item_id FROM watched_episodes)
           AND id NOT IN (SELECT DISTINCT media_item_id FROM entries)",
        [],
    )
    .map_err(|e| e.to_string())
}

pub fn derive_entry_kind(body: Option<&str>, tier: Option<&str>, is_review: bool) -> &'static str {
    let has_text = body.map(|b| !b.trim().is_empty()).unwrap_or(false);
    if has_text && (is_review || tier.map(|t| !t.trim().is_empty()).unwrap_or(false)) {
        "review"
    } else if has_text {
        "note"
    } else {
        "log"
    }
}

fn format_month_label(ym: &str) -> String {
    if ym.len() < 7 {
        return ym.to_string();
    }
    let year = &ym[0..4];
    let month_name = match &ym[5..7] {
        "01" => "January",
        "02" => "February",
        "03" => "March",
        "04" => "April",
        "05" => "May",
        "06" => "June",
        "07" => "July",
        "08" => "August",
        "09" => "September",
        "10" => "October",
        "11" => "November",
        "12" => "December",
        _ => return ym.to_string(),
    };
    format!("{} {}", month_name, year)
}

pub fn is_derived_untracked(
    file_count: i64,
    track_status: &str,
    want_to_watch: bool,
    is_favorite: bool,
    tier: Option<&str>,
) -> bool {
    file_count > 0
        && track_status == "none"
        && !want_to_watch
        && !is_favorite
        && tier.map(|t| t.trim().is_empty()).unwrap_or(true)
}

pub struct Database {
    pub conn: Mutex<Connection>,
    pub shared_keys_path: Option<PathBuf>,
}

impl Database {
    pub fn init(db_path: PathBuf) -> Result<Self, String> {
        Self::init_with_shared_keys(db_path, None)
    }

    pub fn init_with_shared_keys(
        db_path: PathBuf,
        shared_keys_path: Option<PathBuf>,
    ) -> Result<Self, String> {
        let conn = Self::open_and_migrate(db_path)?;
        Ok(Self {
            conn: Mutex::new(conn),
            shared_keys_path,
        })
    }

    pub fn swap_db(&self, db_path: PathBuf) -> Result<(), String> {
        let new_conn = Self::open_and_migrate(db_path)?;
        let mut guard = self.conn.lock().map_err(|e| e.to_string())?;
        *guard = new_conn;
        Ok(())
    }

    pub fn checkpoint(&self) -> Result<(), String> {
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        let _ = conn.execute_batch("PRAGMA wal_checkpoint(TRUNCATE);");
        Ok(())
    }

    fn open_and_migrate(db_path: PathBuf) -> Result<Connection, String> {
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
                FOREIGN KEY (media_item_id) REFERENCES media_items(id) ON DELETE CASCADE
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

        let akwam_base_url = conn
            .query_row(
                "SELECT value FROM settings WHERE key = 'akwam_base_url'",
                [],
                |row| row.get::<_, String>(0),
            )
            .optional()
            .map_err(|e| e.to_string())?
            .filter(|s| !s.trim().is_empty())
            .unwrap_or_else(|| "https://akwam.ss".to_string());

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

        if let Some(ref shared) = shared_keys {
            if !shared.gemini_api_key.trim().is_empty() {
                gemini_api_key = shared.gemini_api_key.clone();
            }
            if !shared.subdl_api_key.trim().is_empty() {
                subdl_api_key = shared.subdl_api_key.clone();
            }
        }

        Ok(AppSettings {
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
            yts_base_url,
            tv_search_source,
            eztv_base_url,
            akwam_base_url,
            subtitle_language,
            auto_download_subtitles,
            subtitle_download_mode,
            subdl_api_key,
            notification_quality,
            show_mood_filter,
            auto_notify_up_next,
            stremio_addons,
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
            "INSERT INTO settings (key, value) VALUES ('akwam_base_url', ?1)
             ON CONFLICT(key) DO UPDATE SET value = excluded.value",
            params![settings.akwam_base_url.trim().trim_end_matches('/')],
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
        let stremio_json = serde_json::to_string(&settings.stremio_addons).unwrap_or_else(|_| "[]".to_string());
        conn.execute(
            "INSERT INTO settings (key, value) VALUES ('stremio_addons', ?1)
             ON CONFLICT(key) DO UPDATE SET value = excluded.value",
            params![stremio_json],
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

    pub fn delete_torrent_match(&self, hash: &str) -> Result<usize, String> {
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        let deleted = conn
            .execute(
                "DELETE FROM torrent_matches WHERE LOWER(hash) = LOWER(?1)",
                params![hash],
            )
            .map_err(|e| e.to_string())?;
        Ok(deleted)
    }

    pub fn clear_unmatched_torrent_matches(&self) -> Result<usize, String> {
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        let deleted = conn
            .execute(
                "DELETE FROM torrent_matches WHERE is_media = 1 AND tmdb_id IS NULL",
                [],
            )
            .map_err(|e| e.to_string())?;
        Ok(deleted)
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
               title = CASE WHEN excluded.title != '' THEN excluded.title ELSE torrent_matches.title END,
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
                "SELECT id, tmdb_id, media_type, title, year, director, genres_json, runtime, poster_local_path, overview, preferred_quality, added_at, is_available, available_at, notified_read, last_seen_season, last_seen_episode, latest_release_label, notified_cleared, original_language, origin_country_json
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
                let origin_country_str: Option<String> = row.get(20)?;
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
                    original_language: row.get(19)?,
                    origin_country: origin_country_str
                        .and_then(|s| serde_json::from_str::<Vec<String>>(&s).ok())
                        .unwrap_or_default(),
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
        let origin_country_json = if item.origin_country.is_empty() {
            "[]".to_string()
        } else {
            serde_json::to_string(&item.origin_country).unwrap_or_else(|_| "[]".to_string())
        };
        conn.execute(
            "INSERT INTO want_to_download (tmdb_id, media_type, title, year, director, genres_json, runtime, poster_local_path, overview, preferred_quality, added_at, original_language, origin_country_json)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13)
             ON CONFLICT(tmdb_id, media_type) DO UPDATE SET
               title = excluded.title,
               year = COALESCE(excluded.year, want_to_download.year),
               director = COALESCE(excluded.director, want_to_download.director),
               genres_json = CASE WHEN excluded.genres_json != '[]' THEN excluded.genres_json ELSE want_to_download.genres_json END,
               runtime = COALESCE(excluded.runtime, want_to_download.runtime),
               poster_local_path = COALESCE(excluded.poster_local_path, want_to_download.poster_local_path),
               overview = COALESCE(excluded.overview, want_to_download.overview),
               preferred_quality = COALESCE(excluded.preferred_quality, want_to_download.preferred_quality),
               original_language = COALESCE(excluded.original_language, want_to_download.original_language),
               origin_country_json = CASE WHEN excluded.origin_country_json != '[]' THEN excluded.origin_country_json ELSE want_to_download.origin_country_json END",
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
                now,
                item.original_language,
                origin_country_json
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

    pub fn find_discover_library_state(
        &self,
        tmdb_id: i64,
        media_type: &str,
    ) -> (Option<i64>, bool, Option<String>, bool, Option<String>, Option<String>) {
        let Ok(conn) = self.conn.lock() else {
            return (None, false, None, false, None, None);
        };
        conn.query_row(
            "SELECT m.id,
                    (SELECT COUNT(*) FROM media_files mf WHERE mf.media_item_id = m.id) > 0,
                    m.track_status,
                    m.want_to_watch,
                    m.planned_priority,
                    m.tier
             FROM media_items m
             WHERE m.tmdb_id = ?1 AND m.media_type = ?2
             LIMIT 1",
            params![tmdb_id, media_type],
            |r| {
                let id: i64 = r.get(0)?;
                let on_disk: bool = r.get::<_, i64>(1)? > 0;
                let ts: Option<String> = r.get(2)?;
                let wtw: i64 = r.get(3)?;
                let prio: Option<String> = r.get(4)?;
                let tier: Option<String> = r.get(5)?;
                let want_to_watch = wtw != 0 || ts.as_deref() == Some("planned");
                Ok((Some(id), on_disk, ts, want_to_watch, prio, tier))
            },
        )
        .unwrap_or((None, false, None, false, None, None))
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
        // Only prune completely untracked orphaned media_items
        prune_untracked_orphans(&conn)?;
        Ok(())
    }

    pub fn reset_library(&self) -> Result<(), String> {
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        conn.execute("DELETE FROM media_files", [])
            .map_err(|e| e.to_string())?;
        conn.execute("DELETE FROM ignored_paths", [])
            .map_err(|e| e.to_string())?;
        // Preserve tracked titles (they remain in tracker as Not on Disk)
        prune_untracked_orphans(&conn)?;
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
                        last_watched_at, added_at,
                        external_id, track_status, want_to_watch, planned_priority, is_favorite,
                        tier, total_seasons, total_episodes, last_watched_season, last_watched_episode,
                        completed_at, updated_at, sync_dirty, synced_at,
                        original_language, origin_country_json
                 FROM media_items",
            )
            .map_err(|e| e.to_string())?;

        let raw_items = stmt
            .query_map([], |row| {
                let genres_str: String = row.get(8)?;
                let keywords_str: String = row.get(9)?;
                let cast_str: String = row.get(10)?;
                let origin_country_str: Option<String> = row.get(35)?;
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
                    external_id: row.get(20)?,
                    track_status: row.get(21)?,
                    want_to_watch: row.get::<_, i64>(22)? != 0,
                    planned_priority: row.get(23)?,
                    is_favorite: row.get::<_, i64>(24)? != 0,
                    tier: row.get(25)?,
                    total_seasons: row.get(26)?,
                    total_episodes_meta: row.get(27)?,
                    last_watched_season: row.get(28)?,
                    last_watched_episode: row.get(29)?,
                    completed_at: row.get(30)?,
                    updated_at: row.get(31)?,
                    sync_dirty: row.get::<_, i64>(32)? != 0,
                    synced_at: row.get(33)?,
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
                    original_language: row.get(34)?,
                    origin_country: origin_country_str
                        .and_then(|s| serde_json::from_str::<Vec<String>>(&s).ok())
                        .unwrap_or_default(),
                })
            })
            .map_err(|e| e.to_string())?;

        let mut files_by_item: std::collections::HashMap<
            i64,
            Vec<(i64, String, Option<i32>, Option<i32>, Option<String>, bool, bool)>,
        > = std::collections::HashMap::new();
        {
            let mut fstmt = conn
                .prepare_cached(
                    "SELECT media_item_id, id, file_path, season, episode, resolution, has_subtitles, watched
                     FROM media_files
                     ORDER BY media_item_id ASC, COALESCE(season, 0) ASC, COALESCE(episode, 0) ASC, file_name ASC",
                )
                .map_err(|e| e.to_string())?;
            let frows = fstmt
                .query_map([], |row| {
                    Ok((
                        row.get::<_, i64>(0)?,
                        row.get::<_, i64>(1)?,
                        row.get::<_, String>(2)?,
                        row.get::<_, Option<i32>>(3)?,
                        row.get::<_, Option<i32>>(4)?,
                        row.get::<_, Option<String>>(5)?,
                        row.get::<_, i64>(6)? != 0,
                        row.get::<_, i64>(7)? != 0,
                    ))
                })
                .map_err(|e| e.to_string())?;
            for r in frows {
                let (mid, fid, fpath, season, episode, res, subs, watched) =
                    r.map_err(|e| e.to_string())?;
                files_by_item.entry(mid).or_default().push((
                    fid,
                    fpath,
                    season,
                    episode,
                    res,
                    subs,
                    watched,
                ));
            }
        }

        let mut watched_by_item: std::collections::HashMap<i64, std::collections::HashSet<(i32, i32)>> =
            std::collections::HashMap::new();
        {
            let mut wstmt = conn
                .prepare_cached(
                    "SELECT media_item_id, season_number, episode_number FROM watched_episodes",
                )
                .map_err(|e| e.to_string())?;
            let wrows = wstmt
                .query_map([], |r| {
                    Ok((r.get::<_, i64>(0)?, r.get::<_, i32>(1)?, r.get::<_, i32>(2)?))
                })
                .map_err(|e| e.to_string())?;
            for r in wrows {
                if let Ok((mid, s, e)) = r {
                    watched_by_item.entry(mid).or_default().insert((s, e));
                }
            }
        }

        let empty_files: Vec<(i64, String, Option<i32>, Option<i32>, Option<String>, bool, bool)> =
            Vec::new();
        let empty_watched: std::collections::HashSet<(i32, i32)> = std::collections::HashSet::new();

        let mut items = Vec::new();
        for row in raw_items {
            let mut item = row.map_err(|e| e.to_string())?;
            let files = files_by_item.get(&item.id).unwrap_or(&empty_files);
            let watched_eps = watched_by_item.get(&item.id).unwrap_or(&empty_watched);
            Self::apply_file_stats(&mut item, files, watched_eps);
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
            if let Some(lp) = &query.library_presence {
                match lp.as_str() {
                    "in_library" if item.file_count == 0 => return false,
                    "not_in_library" if item.file_count > 0 => return false,
                    "untracked"
                        if !is_derived_untracked(
                            item.file_count,
                            &item.track_status,
                            item.want_to_watch,
                            item.is_favorite,
                            item.tier.as_deref(),
                        ) =>
                    {
                        return false
                    }
                    _ => {}
                }
            }
            if let Some(ts) = &query.track_status {
                if !ts.is_empty() && ts != "all" {
                    if ts == "planned" {
                        if item.track_status != "planned" && !item.want_to_watch {
                            return false;
                        }
                    } else if item.track_status != *ts {
                        return false;
                    }
                }
            }
            if let Some(wtw) = query.want_to_watch {
                if item.want_to_watch != wtw {
                    return false;
                }
            }
            if let Some(pp) = &query.planned_priority {
                if !pp.is_empty() && pp != "all" {
                    let effective = item.planned_priority.as_deref().unwrap_or("normal");
                    if effective != pp.as_str() {
                        return false;
                    }
                }
            }
            if let Some(fav) = query.is_favorite {
                if item.is_favorite != fav {
                    return false;
                }
            }
            if let Some(t) = &query.tier {
                if !t.is_empty() && t != "all" {
                    if t == "unrated" {
                        if item.tier.is_some() {
                            return false;
                        }
                    } else if item.tier.as_deref() != Some(t.as_str()) {
                        return false;
                    }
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
            if let Some(lang) = &query.language {
                if !lang.is_empty()
                    && lang != "all"
                    && item.original_language.as_deref() != Some(lang.as_str())
                {
                    return false;
                }
            }
            if let Some(country) = &query.country {
                if !country.is_empty()
                    && country != "all"
                    && !item.origin_country.iter().any(|c| c == country)
                {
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
            .prepare_cached(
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

        let mut files = Vec::new();
        for r in rows {
            files.push(r.map_err(|e| e.to_string())?);
        }

        let watched_ep_set: std::collections::HashSet<(i32, i32)> = if item.media_type == "tv" {
            let mut ep_stmt = conn
                .prepare_cached(
                    "SELECT season_number, episode_number FROM watched_episodes WHERE media_item_id = ?1",
                )
                .map_err(|e| e.to_string())?;
            let set = ep_stmt
                .query_map(params![item.id], |r| Ok((r.get::<_, i32>(0)?, r.get::<_, i32>(1)?)))
                .map_err(|e| e.to_string())?
                .filter_map(|r| r.ok())
                .collect();
            set
        } else {
            std::collections::HashSet::new()
        };

        Self::apply_file_stats(item, &files, &watched_ep_set);
        Ok(())
    }

    fn apply_file_stats(
        item: &mut MediaItem,
        files: &[(i64, String, Option<i32>, Option<i32>, Option<String>, bool, bool)],
        watched_ep_set: &std::collections::HashSet<(i32, i32)>,
    ) {
        let mut file_count = 0i64;
        let mut movie_watched = false;
        let mut any_subs = false;
        let mut best_res: Option<String> = None;
        let mut first_path: Option<String> = None;
        let mut next_ep: Option<(i64, String, String)> = None;

        for (fid, fpath, season, episode, res, subs, watched) in files {
            file_count += 1;
            if first_path.is_none() {
                first_path = Some(fpath.clone());
            }
            if *subs {
                any_subs = true;
            }
            if best_res.is_none() && res.is_some() {
                best_res = res.clone();
            }
            if item.media_type == "tv" {
                let is_ep_watched = match (season, episode) {
                    (Some(s), Some(e)) => watched_ep_set.contains(&(*s, *e)),
                    _ => *watched,
                };
                if !is_ep_watched && next_ep.is_none() {
                    let label = match (season, episode) {
                        (Some(s), Some(e)) => format!("S{:02}E{:02}", s, e),
                        (None, Some(e)) => format!("E{:02}", e),
                        _ => "Next Episode".to_string(),
                    };
                    next_ep = Some((*fid, label, fpath.clone()));
                }
            } else if *watched {
                movie_watched = true;
            }
        }

        item.file_count = file_count;
        item.total_episodes = if item.media_type == "tv" {
            item.total_episodes_meta
                .map(|n| n as i64)
                .filter(|&n| n > 0)
                .unwrap_or(file_count)
        } else {
            0
        };
        item.watched_episodes = if item.media_type == "tv" {
            watched_ep_set.len() as i64
        } else if movie_watched {
            1
        } else {
            0
        };
        item.has_subtitles = any_subs;
        item.resolution = best_res;
        item.primary_file_path = first_path;
        if let Some((nid, label, path)) = next_ep {
            item.next_episode_id = Some(nid);
            item.next_episode_label = Some(label);
            item.next_episode_file_path = Some(path);
        }
    }

    pub fn get_media_detail(&self, media_id: i64) -> Result<MediaDetail, String> {
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        let mut item = conn
            .query_row(
                "SELECT id, tmdb_id, media_type, title, original_title, year, overview,
                        director, genres_json, keywords_json, cast_json, rating, runtime,
                        poster_local_path, backdrop_local_path, watch_status, mood, mood_locked,
                        last_watched_at, added_at,
                        external_id, track_status, want_to_watch, planned_priority, is_favorite,
                        tier, total_seasons, total_episodes, last_watched_season, last_watched_episode,
                        completed_at, updated_at, sync_dirty, synced_at,
                        original_language, origin_country_json
                 FROM media_items WHERE id = ?1",
                params![media_id],
                |row| {
                    let genres_str: String = row.get(8)?;
                    let keywords_str: String = row.get(9)?;
                    let cast_str: String = row.get(10)?;
                    let origin_country_str: Option<String> = row.get(35)?;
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
                        external_id: row.get(20)?,
                        track_status: row.get(21)?,
                        want_to_watch: row.get::<_, i64>(22)? != 0,
                        planned_priority: row.get(23)?,
                        is_favorite: row.get::<_, i64>(24)? != 0,
                        tier: row.get(25)?,
                        total_seasons: row.get(26)?,
                        total_episodes_meta: row.get(27)?,
                        last_watched_season: row.get(28)?,
                        last_watched_episode: row.get(29)?,
                        completed_at: row.get(30)?,
                        updated_at: row.get(31)?,
                        sync_dirty: row.get::<_, i64>(32)? != 0,
                        synced_at: row.get(33)?,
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
                        original_language: row.get(34)?,
                        origin_country: origin_country_str
                            .and_then(|s| serde_json::from_str::<Vec<String>>(&s).ok())
                            .unwrap_or_default(),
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
        let now = Utc::now().to_rfc3339();
        let (prev_track_status, prev_completed_at): (String, Option<String>) = conn
            .query_row(
                "SELECT track_status, completed_at FROM media_items WHERE id = ?1",
                params![media_id],
                |r| Ok((r.get(0)?, r.get(1)?)),
            )
            .unwrap_or_else(|_| ("none".to_string(), None));
        let (next_track_status, next_want_to_watch) = legacy_status_to_tracker(status);
        let next_comp = next_completed_at(
            &prev_track_status,
            next_track_status,
            prev_completed_at.as_deref(),
            &now,
        );

        if status == "to_watch" || status == "untracked" {
            conn.execute(
                "UPDATE media_items
                 SET watch_status = ?1,
                     track_status = ?2,
                     want_to_watch = ?3,
                     completed_at = ?4,
                     updated_at = ?5,
                     sync_dirty = 1,
                     last_watched_at = NULL
                 WHERE id = ?6",
                params![
                    status,
                    next_track_status,
                    if next_want_to_watch { 1 } else { 0 },
                    next_comp,
                    now,
                    media_id
                ],
            )
            .map_err(|e| e.to_string())?;
        } else if status == "watching" || status == "watched" {
            conn.execute(
                "UPDATE media_items
                 SET watch_status = ?1,
                     track_status = ?2,
                     want_to_watch = ?3,
                     completed_at = ?4,
                     updated_at = ?5,
                     sync_dirty = 1,
                     last_watched_at = ?5
                 WHERE id = ?6",
                params![
                    status,
                    next_track_status,
                    if next_want_to_watch { 1 } else { 0 },
                    next_comp,
                    now,
                    media_id
                ],
            )
            .map_err(|e| e.to_string())?;
        } else {
            // For rewatch, preserve existing last_watched_at (do not fabricate a watch date)
            conn.execute(
                "UPDATE media_items
                 SET watch_status = ?1,
                     track_status = ?2,
                     want_to_watch = ?3,
                     completed_at = ?4,
                     updated_at = ?5,
                     sync_dirty = 1
                 WHERE id = ?6",
                params![
                    status,
                    next_track_status,
                    if next_want_to_watch { 1 } else { 0 },
                    next_comp,
                    now,
                    media_id
                ],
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

        let (media_item_id, season, episode, ep_title, dur_secs, media_type): (
            i64,
            Option<i32>,
            Option<i32>,
            Option<String>,
            Option<i64>,
            String,
        ) = conn
            .query_row(
                "SELECT mf.media_item_id, mf.season, mf.episode, mf.episode_title, mf.duration_secs, mi.media_type
                 FROM media_files mf
                 JOIN media_items mi ON mi.id = mf.media_item_id
                 WHERE mf.id = ?1",
                params![file_id],
                |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?, r.get(4)?, r.get(5)?)),
            )
            .map_err(|e| e.to_string())?;

        if media_type == "tv" {
            if let (Some(s), Some(e)) = (season, episode) {
                if watched {
                    let runtime_min = dur_secs.filter(|&d| d > 0).map(|d| ((d as f64) / 60.0).round() as i32);
                    conn.execute(
                        "INSERT INTO watched_episodes (media_item_id, season_number, episode_number, episode_title, runtime, watched_at)
                         VALUES (?1, ?2, ?3, ?4, ?5, ?6)
                         ON CONFLICT(media_item_id, season_number, episode_number) DO UPDATE SET
                            watched_at = excluded.watched_at,
                            episode_title = COALESCE(excluded.episode_title, watched_episodes.episode_title),
                            runtime = COALESCE(excluded.runtime, watched_episodes.runtime)",
                        params![media_item_id, s, e, ep_title, runtime_min, now],
                    )
                    .map_err(|e| e.to_string())?;
                } else {
                    conn.execute(
                        "DELETE FROM watched_episodes WHERE media_item_id = ?1 AND season_number = ?2 AND episode_number = ?3",
                        params![media_item_id, s, e],
                    )
                    .map_err(|e| e.to_string())?;
                }
            }
        }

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
        let (media_type, prev_track_status, prev_want_to_watch, prev_completed_at, total_eps_meta): (
            String,
            String,
            i64,
            Option<String>,
            Option<i32>,
        ) = conn
            .query_row(
                "SELECT media_type, track_status, want_to_watch, completed_at, total_episodes
                 FROM media_items WHERE id = ?1",
                params![media_item_id],
                |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?, r.get(4)?)),
            )
            .map_err(|e| e.to_string())?;

        // Never overwrite manual on_hold / dropped status during recompute
        if prev_track_status == "on_hold" || prev_track_status == "dropped" {
            return Ok(());
        }

        let (total, watched_count): (i64, i64) = if media_type == "tv" {
            let file_count: i64 = conn
                .query_row(
                    "SELECT COUNT(*) FROM media_files WHERE media_item_id = ?1",
                    params![media_item_id],
                    |r| r.get(0),
                )
                .map_err(|e| e.to_string())?;
            let watched_eps: i64 = conn
                .query_row(
                    "SELECT COUNT(*) FROM watched_episodes WHERE media_item_id = ?1",
                    params![media_item_id],
                    |r| r.get(0),
                )
                .map_err(|e| e.to_string())?;
            let effective_total = total_eps_meta
                .map(|n| n as i64)
                .filter(|&n| n > 0)
                .unwrap_or(file_count);
            (effective_total, watched_eps)
        } else {
            conn.query_row(
                "SELECT COUNT(*), COALESCE(SUM(watched), 0) FROM media_files WHERE media_item_id = ?1",
                params![media_item_id],
                |r| Ok((r.get(0)?, r.get(1)?)),
            )
            .map_err(|e| e.to_string())?
        };

        let (next_track_status, next_want_to_watch): (&str, bool) = if watched_count == 0 {
            if prev_want_to_watch != 0 || prev_track_status == "planned" {
                ("planned", true)
            } else {
                ("none", false)
            }
        } else if total > 0 && watched_count >= total {
            ("completed", false)
        } else {
            ("in_progress", prev_want_to_watch != 0)
        };

        let legacy_status = tracker_to_legacy_status(next_track_status, next_want_to_watch);
        let now = Utc::now().to_rfc3339();
        let next_comp = next_completed_at(
            &prev_track_status,
            next_track_status,
            prev_completed_at.as_deref(),
            watched_at.unwrap_or(&now),
        );

        if next_track_status == "none" || next_track_status == "planned" {
            conn.execute(
                "UPDATE media_items
                 SET watch_status = ?1,
                     track_status = ?2,
                     want_to_watch = ?3,
                     completed_at = ?4,
                     updated_at = ?5,
                     sync_dirty = 1,
                     last_watched_at = NULL
                 WHERE id = ?6",
                params![
                    legacy_status,
                    next_track_status,
                    if next_want_to_watch { 1 } else { 0 },
                    next_comp,
                    now,
                    media_item_id
                ],
            )
            .map_err(|e| e.to_string())?;
        } else {
            conn.execute(
                "UPDATE media_items
                 SET watch_status = ?1,
                     track_status = ?2,
                     want_to_watch = ?3,
                     completed_at = ?4,
                     updated_at = ?5,
                     sync_dirty = 1,
                     last_watched_at = COALESCE(?6, last_watched_at)
                 WHERE id = ?7",
                params![
                    legacy_status,
                    next_track_status,
                    if next_want_to_watch { 1 } else { 0 },
                    next_comp,
                    now,
                    watched_at,
                    media_item_id
                ],
            )
            .map_err(|e| e.to_string())?;
        }
        Ok(())
    }

    fn maybe_auto_notify_up_next(&self, conn: &Connection, media_id: i64) -> Result<(), String> {
        let enabled: bool = conn
            .query_row(
                "SELECT value FROM settings WHERE key = 'auto_notify_up_next'",
                [],
                |r| r.get::<_, String>(0),
            )
            .optional()
            .map_err(|e| e.to_string())?
            .map(|v| v == "true")
            .unwrap_or(false);
        if !enabled {
            return Ok(());
        }

        let row: Option<(Option<i64>, String, String, Option<i32>, Option<String>, String, Option<i32>, Option<String>, Option<String>)> = conn
            .query_row(
                "SELECT tmdb_id, media_type, title, year, director, genres_json, runtime, poster_local_path, overview
                 FROM media_items WHERE id = ?1",
                params![media_id],
                |r| {
                    Ok((
                        r.get(0)?,
                        r.get(1)?,
                        r.get(2)?,
                        r.get(3)?,
                        r.get(4)?,
                        r.get(5)?,
                        r.get(6)?,
                        r.get(7)?,
                        r.get(8)?,
                    ))
                },
            )
            .optional()
            .map_err(|e| e.to_string())?;

        if let Some((Some(tmdb_id), media_type, title, year, director, genres_json, runtime, poster_local_path, overview)) = row {
            let now = Utc::now().to_rfc3339();
            conn.execute(
                "INSERT INTO want_to_download
                    (tmdb_id, media_type, title, year, director, genres_json, runtime, poster_local_path, overview, added_at)
                 VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10)
                 ON CONFLICT(tmdb_id, media_type) DO NOTHING",
                params![tmdb_id, media_type, title, year, director, genres_json, runtime, poster_local_path, overview, now],
            )
            .map_err(|e| e.to_string())?;
        }
        Ok(())
    }

    pub fn ensure_discover_media_item(
        &self,
        tmdb_id: i64,
        media_type: &str,
        title: &str,
        year: Option<i32>,
        overview: Option<&str>,
    ) -> Result<i64, String> {
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        let existing: Option<i64> = conn
            .query_row(
                "SELECT id FROM media_items WHERE tmdb_id = ?1 AND media_type = ?2 LIMIT 1",
                params![tmdb_id, media_type],
                |r| r.get(0),
            )
            .optional()
            .map_err(|e| e.to_string())?;
        if let Some(id) = existing {
            return Ok(id);
        }

        let now = Utc::now().to_rfc3339();
        let ext_id = tmdb_id.to_string();
        conn.execute(
            "INSERT INTO media_items (tmdb_id, external_id, media_type, title, year, overview, track_status, want_to_watch, added_at, updated_at)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, 'none', 0, ?7, ?7)",
            params![tmdb_id, ext_id, media_type, title, year, overview, now],
        )
        .map_err(|e| e.to_string())?;
        Ok(conn.last_insert_rowid())
    }

    pub fn ensure_imported_media_item(
        &self,
        tmdb_id: Option<i64>,
        external_id: Option<&str>,
        media_type: &str,
        title: &str,
        year: Option<i32>,
        overview: Option<&str>,
    ) -> Result<i64, String> {
        if let Some(tid) = tmdb_id {
            return self.ensure_discover_media_item(tid, media_type, title, year, overview);
        }

        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        let trimmed_ext = external_id.map(str::trim).filter(|s| !s.is_empty());

        if let Some(ext) = trimmed_ext {
            let existing: Option<i64> = conn
                .query_row(
                    "SELECT id FROM media_items WHERE external_id = ?1 AND media_type = ?2 LIMIT 1",
                    params![ext, media_type],
                    |r| r.get(0),
                )
                .optional()
                .map_err(|e| e.to_string())?;
            if let Some(id) = existing {
                return Ok(id);
            }
        } else {
            let existing: Option<i64> = conn
                .query_row(
                    "SELECT id FROM media_items
                     WHERE LOWER(title) = LOWER(?1)
                       AND media_type = ?2
                       AND (?3 IS NULL OR year = ?3)
                     LIMIT 1",
                    params![title, media_type, year],
                    |r| r.get(0),
                )
                .optional()
                .map_err(|e| e.to_string())?;
            if let Some(id) = existing {
                return Ok(id);
            }
        }

        let now = Utc::now().to_rfc3339();
        conn.execute(
            "INSERT INTO media_items (tmdb_id, external_id, media_type, title, year, overview, track_status, want_to_watch, added_at, updated_at)
             VALUES (NULL, ?1, ?2, ?3, ?4, ?5, 'none', 0, ?6, ?6)",
            params![trimmed_ext, media_type, title, year, overview, now],
        )
        .map_err(|e| e.to_string())?;
        Ok(conn.last_insert_rowid())
    }

    pub fn set_media_status(
        &self,
        media_id: i64,
        status: &str,
        want_to_watch_override: Option<bool>,
        planned_priority_override: Option<&str>,
    ) -> Result<(), String> {
        let valid = matches!(
            status,
            "none" | "in_progress" | "planned" | "completed" | "on_hold" | "dropped"
        );
        if !valid {
            return Err(format!("Invalid track_status: {}", status));
        }

        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        let now = Utc::now().to_rfc3339();
        let (prev_status, prev_want, prev_priority, prev_completed): (
            String,
            i64,
            Option<String>,
            Option<String>,
        ) = conn
            .query_row(
                "SELECT track_status, want_to_watch, planned_priority, completed_at
                 FROM media_items WHERE id = ?1",
                params![media_id],
                |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?)),
            )
            .map_err(|e| e.to_string())?;

        let mut next_want = want_to_watch_override.unwrap_or(prev_want != 0);
        if status == "completed" && want_to_watch_override.is_none() {
            next_want = false;
        } else if status == "planned" && want_to_watch_override.is_none() {
            next_want = true;
        }

        let is_planned = status == "planned" || next_want;
        let next_priority: Option<String> = if is_planned {
            match planned_priority_override {
                Some("up_next") | Some("high") | Some("normal") => {
                    planned_priority_override.map(|s| s.to_string())
                }
                _ => prev_priority,
            }
        } else {
            None
        };

        let next_comp = next_completed_at(&prev_status, status, prev_completed.as_deref(), &now);
        let legacy_status = tracker_to_legacy_status(status, next_want);
        let next_last_watched: Option<String> = match status {
            "in_progress" | "completed" => Some(now.clone()),
            "none" | "planned" => None,
            _ => conn
                .query_row(
                    "SELECT last_watched_at FROM media_items WHERE id = ?1",
                    params![media_id],
                    |r| r.get(0),
                )
                .ok()
                .flatten(),
        };

        conn.execute(
            "UPDATE media_items
             SET track_status = ?1,
                 want_to_watch = ?2,
                 planned_priority = ?3,
                 watch_status = ?4,
                 completed_at = ?5,
                 last_watched_at = ?6,
                 updated_at = ?7,
                 sync_dirty = 1
             WHERE id = ?8",
            params![
                status,
                if next_want { 1 } else { 0 },
                next_priority,
                legacy_status,
                next_comp,
                next_last_watched,
                now,
                media_id
            ],
        )
        .map_err(|e| e.to_string())?;

        if status == "completed" {
            conn.execute(
                "UPDATE media_files SET watched = 1 WHERE media_item_id = ?1",
                params![media_id],
            )
            .map_err(|e| e.to_string())?;
        } else if status == "none" || status == "planned" {
            conn.execute(
                "UPDATE media_files SET watched = 0, last_watched_at = NULL WHERE media_item_id = ?1",
                params![media_id],
            )
            .map_err(|e| e.to_string())?;
        }

        if next_priority.as_deref() == Some("up_next") {
            let _ = self.maybe_auto_notify_up_next(&conn, media_id);
        }
        Ok(())
    }

    pub fn toggle_want_to_watch(
        &self,
        media_id: i64,
        planned_priority: Option<Option<&str>>,
    ) -> Result<bool, String> {
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        let now = Utc::now().to_rfc3339();
        let (prev_status, prev_want, prev_priority, prev_completed): (
            String,
            i64,
            Option<String>,
            Option<String>,
        ) = conn
            .query_row(
                "SELECT track_status, want_to_watch, planned_priority, completed_at
                 FROM media_items WHERE id = ?1",
                params![media_id],
                |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?)),
            )
            .map_err(|e| e.to_string())?;

        let current_want = prev_want != 0 || prev_status == "planned";
        let next_want = match planned_priority {
            Some(None) => false,
            Some(Some(_)) => true,
            None => !current_want,
        };

        let next_status = if !next_want && (prev_status == "planned" || prev_status == "none") {
            "none".to_string()
        } else {
            prev_status.clone()
        };

        let next_priority: Option<String> = if next_want {
            match planned_priority {
                Some(Some(p)) if matches!(p, "up_next" | "high" | "normal") => Some(p.to_string()),
                _ => prev_priority,
            }
        } else {
            None
        };

        let legacy_status = tracker_to_legacy_status(&next_status, next_want);
        let next_comp =
            next_completed_at(&prev_status, &next_status, prev_completed.as_deref(), &now);

        conn.execute(
            "UPDATE media_items
             SET want_to_watch = ?1,
                 planned_priority = ?2,
                 track_status = ?3,
                 watch_status = ?4,
                 completed_at = ?5,
                 updated_at = ?6,
                 sync_dirty = 1
             WHERE id = ?7",
            params![
                if next_want { 1 } else { 0 },
                next_priority,
                next_status,
                legacy_status,
                next_comp,
                now,
                media_id
            ],
        )
        .map_err(|e| e.to_string())?;

        if next_want && next_priority.as_deref() == Some("up_next") {
            let _ = self.maybe_auto_notify_up_next(&conn, media_id);
        }
        Ok(next_want)
    }

    pub fn set_planned_priority(
        &self,
        media_id: i64,
        priority: Option<&str>,
    ) -> Result<(), String> {
        let valid = match priority {
            None => true,
            Some("up_next") | Some("high") | Some("normal") => true,
            _ => false,
        };
        if !valid {
            return Err("Invalid planned_priority".to_string());
        }

        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        let now = Utc::now().to_rfc3339();
        let (prev_status, prev_want): (String, i64) = conn
            .query_row(
                "SELECT track_status, want_to_watch FROM media_items WHERE id = ?1",
                params![media_id],
                |r| Ok((r.get(0)?, r.get(1)?)),
            )
            .map_err(|e| e.to_string())?;

        let next_want = priority.is_some() || prev_want != 0;
        let legacy_status = tracker_to_legacy_status(&prev_status, next_want);

        conn.execute(
            "UPDATE media_items
             SET planned_priority = ?1,
                 want_to_watch = ?2,
                 watch_status = ?3,
                 updated_at = ?4,
                 sync_dirty = 1
             WHERE id = ?5",
            params![
                priority,
                if next_want { 1 } else { 0 },
                legacy_status,
                now,
                media_id
            ],
        )
        .map_err(|e| e.to_string())?;

        if priority == Some("up_next") {
            let _ = self.maybe_auto_notify_up_next(&conn, media_id);
        }
        Ok(())
    }

    pub fn toggle_favorite(&self, media_id: i64) -> Result<bool, String> {
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        let now = Utc::now().to_rfc3339();
        let current: i64 = conn
            .query_row(
                "SELECT is_favorite FROM media_items WHERE id = ?1",
                params![media_id],
                |r| r.get(0),
            )
            .map_err(|e| e.to_string())?;
        let next = current == 0;
        conn.execute(
            "UPDATE media_items SET is_favorite = ?1, updated_at = ?2, sync_dirty = 1 WHERE id = ?3",
            params![if next { 1 } else { 0 }, now, media_id],
        )
        .map_err(|e| e.to_string())?;
        Ok(next)
    }

    pub fn set_media_tier(&self, media_id: i64, tier: Option<&str>) -> Result<(), String> {
        let valid = match tier {
            None | Some("") => true,
            Some("favorite") | Some("loved") | Some("liked") | Some("mixed") | Some("disliked") => {
                true
            }
            _ => false,
        };
        if !valid {
            return Err("Invalid tier".to_string());
        }
        let norm_tier = tier.filter(|s| !s.is_empty());
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        let now = Utc::now().to_rfc3339();
        conn.execute(
            "UPDATE media_items SET tier = ?1, updated_at = ?2, sync_dirty = 1 WHERE id = ?3",
            params![norm_tier, now, media_id],
        )
        .map_err(|e| e.to_string())?;
        Ok(())
    }

    pub fn get_watched_episodes(&self, media_item_id: i64) -> Result<Vec<WatchedEpisode>, String> {
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        let mut stmt = conn
            .prepare(
                "SELECT id, media_item_id, season_number, episode_number, episode_title, runtime, watched_at
                 FROM watched_episodes
                 WHERE media_item_id = ?1
                 ORDER BY season_number ASC, episode_number ASC",
            )
            .map_err(|e| e.to_string())?;
        let rows = stmt
            .query_map(params![media_item_id], |r| {
                Ok(WatchedEpisode {
                    id: r.get(0)?,
                    media_item_id: r.get(1)?,
                    season_number: r.get(2)?,
                    episode_number: r.get(3)?,
                    episode_title: r.get(4)?,
                    runtime: r.get(5)?,
                    watched_at: r.get(6)?,
                })
            })
            .map_err(|e| e.to_string())?;
        let mut out = Vec::new();
        for r in rows {
            out.push(r.map_err(|e| e.to_string())?);
        }
        Ok(out)
    }

    pub fn toggle_episode_watched(
        &self,
        media_item_id: i64,
        season_number: i32,
        episode_number: i32,
        episode_title: Option<&str>,
        runtime: Option<i32>,
    ) -> Result<bool, String> {
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        let exists: bool = conn
            .query_row(
                "SELECT EXISTS(SELECT 1 FROM watched_episodes WHERE media_item_id = ?1 AND season_number = ?2 AND episode_number = ?3)",
                params![media_item_id, season_number, episode_number],
                |r| r.get(0),
            )
            .map_err(|e| e.to_string())?;

        let now = Utc::now().to_rfc3339();
        let next_watched = !exists;

        if next_watched {
            conn.execute(
                "INSERT INTO watched_episodes (media_item_id, season_number, episode_number, episode_title, runtime, watched_at)
                 VALUES (?1, ?2, ?3, ?4, ?5, ?6)
                 ON CONFLICT(media_item_id, season_number, episode_number) DO UPDATE SET
                    watched_at = excluded.watched_at,
                    episode_title = COALESCE(excluded.episode_title, watched_episodes.episode_title),
                    runtime = COALESCE(excluded.runtime, watched_episodes.runtime)",
                params![media_item_id, season_number, episode_number, episode_title, runtime, now],
            )
            .map_err(|e| e.to_string())?;
            conn.execute(
                "UPDATE media_files SET watched = 1, last_watched_at = ?1
                 WHERE media_item_id = ?2 AND season = ?3 AND episode = ?4",
                params![now, media_item_id, season_number, episode_number],
            )
            .map_err(|e| e.to_string())?;
            conn.execute(
                "UPDATE media_items SET last_watched_season = ?1, last_watched_episode = ?2 WHERE id = ?3",
                params![season_number, episode_number, media_item_id],
            )
            .map_err(|e| e.to_string())?;
        } else {
            conn.execute(
                "DELETE FROM watched_episodes WHERE media_item_id = ?1 AND season_number = ?2 AND episode_number = ?3",
                params![media_item_id, season_number, episode_number],
            )
            .map_err(|e| e.to_string())?;
            conn.execute(
                "UPDATE media_files SET watched = 0
                 WHERE media_item_id = ?1 AND season = ?2 AND episode = ?3",
                params![media_item_id, season_number, episode_number],
            )
            .map_err(|e| e.to_string())?;
        }

        self.recompute_media_watch_status(
            &conn,
            media_item_id,
            if next_watched { Some(&now) } else { None },
        )?;
        Ok(next_watched)
    }

    pub fn mark_season_watched(
        &self,
        media_item_id: i64,
        season_number: i32,
        episodes: &[EpisodeRefInput],
        watched: bool,
    ) -> Result<(), String> {
        let mut conn = self.conn.lock().map_err(|e| e.to_string())?;
        let now = Utc::now().to_rfc3339();
        let tx = conn.transaction().map_err(|e| e.to_string())?;

        if watched {
            let mut max_ep = 0i32;
            for ep in episodes {
                if ep.episode_number > max_ep {
                    max_ep = ep.episode_number;
                }
                tx.execute(
                    "INSERT INTO watched_episodes (media_item_id, season_number, episode_number, episode_title, runtime, watched_at)
                     VALUES (?1, ?2, ?3, ?4, ?5, ?6)
                     ON CONFLICT(media_item_id, season_number, episode_number) DO UPDATE SET
                        watched_at = excluded.watched_at,
                        episode_title = COALESCE(excluded.episode_title, watched_episodes.episode_title),
                        runtime = COALESCE(excluded.runtime, watched_episodes.runtime)",
                    params![
                        media_item_id,
                        season_number,
                        ep.episode_number,
                        ep.episode_title,
                        ep.runtime,
                        now
                    ],
                )
                .map_err(|e| e.to_string())?;
                tx.execute(
                    "UPDATE media_files SET watched = 1, last_watched_at = ?1
                     WHERE media_item_id = ?2 AND season = ?3 AND episode = ?4",
                    params![now, media_item_id, season_number, ep.episode_number],
                )
                .map_err(|e| e.to_string())?;
            }
            if max_ep > 0 {
                tx.execute(
                    "UPDATE media_items SET last_watched_season = ?1, last_watched_episode = ?2 WHERE id = ?3",
                    params![season_number, max_ep, media_item_id],
                )
                .map_err(|e| e.to_string())?;
            }
        } else {
            tx.execute(
                "DELETE FROM watched_episodes WHERE media_item_id = ?1 AND season_number = ?2",
                params![media_item_id, season_number],
            )
            .map_err(|e| e.to_string())?;
            tx.execute(
                "UPDATE media_files SET watched = 0 WHERE media_item_id = ?1 AND season = ?2",
                params![media_item_id, season_number],
            )
            .map_err(|e| e.to_string())?;
        }

        tx.commit().map_err(|e| e.to_string())?;
        self.recompute_media_watch_status(&conn, media_item_id, if watched { Some(&now) } else { None })
    }

    pub fn clear_media_tracking(&self, media_id: i64) -> Result<(), String> {
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        let now = Utc::now().to_rfc3339();
        conn.execute(
            "UPDATE media_items
             SET track_status = 'none',
                 watch_status = 'untracked',
                 want_to_watch = 0,
                 planned_priority = NULL,
                 is_favorite = 0,
                 tier = NULL,
                 last_watched_season = NULL,
                 last_watched_episode = NULL,
                 completed_at = NULL,
                 last_watched_at = NULL,
                 updated_at = ?1,
                 sync_dirty = 1
             WHERE id = ?2",
            params![now, media_id],
        )
        .map_err(|e| e.to_string())?;
        conn.execute(
            "DELETE FROM watched_episodes WHERE media_item_id = ?1",
            params![media_id],
        )
        .map_err(|e| e.to_string())?;
        conn.execute(
            "UPDATE media_files SET watched = 0, last_watched_at = NULL WHERE media_item_id = ?1",
            params![media_id],
        )
        .map_err(|e| e.to_string())?;
        prune_untracked_orphans(&conn)?;
        Ok(())
    }

    pub fn unlink_media_file(&self, file_id: i64) -> Result<i64, String> {
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        let (file_name, media_type): (String, String) = conn
            .query_row(
                "SELECT mf.file_name, mi.media_type
                 FROM media_files mf
                 JOIN media_items mi ON mi.id = mf.media_item_id
                 WHERE mf.id = ?1",
                params![file_id],
                |r| Ok((r.get(0)?, r.get(1)?)),
            )
            .map_err(|e| e.to_string())?;
        let now = Utc::now().to_rfc3339();
        let clean_title = std::path::Path::new(&file_name)
            .file_stem()
            .and_then(|s| s.to_str())
            .unwrap_or(&file_name)
            .to_string();
        conn.execute(
            "INSERT INTO media_items (media_type, title, track_status, watch_status, want_to_watch, added_at, updated_at, auto_match_disabled)
             VALUES (?1, ?2, 'none', 'untracked', 0, ?3, ?3, 1)",
            params![media_type, clean_title, now],
        )
        .map_err(|e| e.to_string())?;
        let new_item_id = conn.last_insert_rowid();
        conn.execute(
            "UPDATE media_files SET media_item_id = ?1 WHERE id = ?2",
            params![new_item_id, file_id],
        )
        .map_err(|e| e.to_string())?;
        Ok(new_item_id)
    }

    pub fn ignore_media_file(&self, file_id: i64) -> Result<(), String> {
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        let file_path: String = conn
            .query_row(
                "SELECT file_path FROM media_files WHERE id = ?1",
                params![file_id],
                |r| r.get(0),
            )
            .map_err(|e| e.to_string())?;
        let now = Utc::now().to_rfc3339();
        conn.execute(
            "INSERT OR IGNORE INTO ignored_paths (file_path, created_at) VALUES (?1, ?2)",
            params![file_path, now],
        )
        .map_err(|e| e.to_string())?;
        conn.execute("DELETE FROM media_files WHERE id = ?1", params![file_id])
            .map_err(|e| e.to_string())?;
        prune_untracked_orphans(&conn)?;
        Ok(())
    }

    pub fn check_rewatch_status(&self, media_item_id: i64) -> Result<RewatchInfo, String> {
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        let previous_count: i64 = conn
            .query_row(
                "SELECT COUNT(*) FROM entries
                 WHERE media_item_id = ?1 AND status IS NOT NULL AND status != ''",
                params![media_item_id],
                |r| r.get(0),
            )
            .map_err(|e| e.to_string())?;
        let is_completed: bool = conn
            .query_row(
                "SELECT track_status = 'completed' FROM media_items WHERE id = ?1",
                params![media_item_id],
                |r| r.get(0),
            )
            .unwrap_or(false);
        let is_rewatch = previous_count > 0 || is_completed;
        Ok(RewatchInfo {
            is_rewatch,
            previous_count,
            suggested_watch_number: previous_count + 1,
        })
    }

    pub fn save_entry(&self, input: &SaveEntryInput) -> Result<i64, String> {
        if let Some(ref b) = input.body {
            if b.len() > 20_000 {
                return Err("Entry body too long (max 20,000 chars).".to_string());
            }
        }
        let now = Utc::now().to_rfc3339();
        let logged_date = input
            .logged_date
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty());
        let date_precision = logged_date.map(|d| {
            input
                .date_precision
                .as_deref()
                .filter(|p| matches!(*p, "day" | "month" | "year"))
                .unwrap_or(if d.len() == 4 {
                    "year"
                } else if d.len() == 7 {
                    "month"
                } else {
                    "day"
                })
        });
        let status = input
            .status
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty());
        let tier = input
            .tier
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty());
        let body = input
            .body
            .as_deref()
            .map(|s| s.to_string())
            .filter(|s| !s.trim().is_empty());
        let is_rewatch = input.is_rewatch.unwrap_or(false);
        let is_review = input.is_review.unwrap_or(false);
        let has_spoilers = input.has_spoilers.unwrap_or(false);

        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        let entry_id = if let Some(eid) = input.entry_id {
            conn.execute(
                "UPDATE entries
                 SET status = ?1,
                     logged_date = ?2,
                     date_precision = ?3,
                     is_rewatch = ?4,
                     tier = ?5,
                     body = ?6,
                     is_review = ?7,
                     has_spoilers = ?8,
                     updated_at = ?9,
                     sync_dirty = 1
                 WHERE id = ?10",
                params![
                    status,
                    logged_date,
                    date_precision,
                    if is_rewatch { 1 } else { 0 },
                    tier,
                    body,
                    if is_review { 1 } else { 0 },
                    if has_spoilers { 1 } else { 0 },
                    now,
                    eid
                ],
            )
            .map_err(|e| e.to_string())?;
            eid
        } else {
            conn.execute(
                "INSERT INTO entries
                    (media_item_id, status, logged_date, date_precision, is_rewatch, tier, body, is_review, has_spoilers, created_at, updated_at, sync_dirty)
                 VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?10, 1)",
                params![
                    input.media_item_id,
                    status,
                    logged_date,
                    date_precision,
                    if is_rewatch { 1 } else { 0 },
                    tier,
                    body,
                    if is_review { 1 } else { 0 },
                    if has_spoilers { 1 } else { 0 },
                    now
                ],
            )
            .map_err(|e| e.to_string())?;
            conn.last_insert_rowid()
        };

        // Sync entry → media_items (Musubi rule: rating with no status implies completed)
        let (prev_status, prev_want, prev_completed): (String, i64, Option<String>) = conn
            .query_row(
                "SELECT track_status, want_to_watch, completed_at FROM media_items WHERE id = ?1",
                params![input.media_item_id],
                |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
            )
            .map_err(|e| e.to_string())?;

        let mut effective_status = status.unwrap_or("none");
        if tier.is_some() && effective_status == "none" && prev_status == "none" {
            effective_status = "completed";
        }
        let next_status = if effective_status != "none" {
            effective_status
        } else {
            prev_status.as_str()
        };
        let next_want = if next_status == "completed" {
            false
        } else {
            prev_want != 0
        };
        let next_comp = next_completed_at(&prev_status, next_status, prev_completed.as_deref(), &now);
        let legacy_status = tracker_to_legacy_status(next_status, next_want);

        conn.execute(
            "UPDATE media_items
             SET track_status = ?1,
                 watch_status = ?2,
                 want_to_watch = ?3,
                 tier = COALESCE(?4, tier),
                 completed_at = ?5,
                 last_watched_at = CASE WHEN ?1 IN ('in_progress', 'completed') THEN ?6 ELSE last_watched_at END,
                 updated_at = ?6,
                 sync_dirty = 1
             WHERE id = ?7",
            params![
                next_status,
                legacy_status,
                if next_want { 1 } else { 0 },
                tier,
                next_comp,
                now,
                input.media_item_id
            ],
        )
        .map_err(|e| e.to_string())?;

        Ok(entry_id)
    }

    pub fn delete_entry(&self, entry_id: i64) -> Result<(), String> {
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        // Deleting an entry never deletes the title or alters its current status/tier (Musubi rule)
        conn.execute("DELETE FROM entries WHERE id = ?1", params![entry_id])
            .map_err(|e| e.to_string())?;
        Ok(())
    }

    pub fn list_entries_for_media(&self, media_item_id: i64) -> Result<Vec<Entry>, String> {
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        let mut stmt = conn
            .prepare(
                "SELECT id, media_item_id, status, logged_date, date_precision, is_rewatch,
                        tier, body, is_review, has_spoilers, created_at, updated_at, sync_dirty
                 FROM entries
                 WHERE media_item_id = ?1
                 ORDER BY COALESCE(logged_date, created_at) DESC, created_at DESC",
            )
            .map_err(|e| e.to_string())?;
        let rows = stmt
            .query_map(params![media_item_id], |r| {
                let body: Option<String> = r.get(7)?;
                let tier: Option<String> = r.get(6)?;
                let is_review = r.get::<_, i64>(8)? != 0;
                let entry_kind =
                    derive_entry_kind(body.as_deref(), tier.as_deref(), is_review).to_string();
                Ok(Entry {
                    id: r.get(0)?,
                    media_item_id: r.get(1)?,
                    status: r.get(2)?,
                    logged_date: r.get(3)?,
                    date_precision: r.get(4)?,
                    is_rewatch: r.get::<_, i64>(5)? != 0,
                    tier,
                    body,
                    is_review,
                    has_spoilers: r.get::<_, i64>(9)? != 0,
                    entry_kind,
                    created_at: r.get(10)?,
                    updated_at: r.get(11)?,
                    sync_dirty: r.get::<_, i64>(12)? != 0,
                })
            })
            .map_err(|e| e.to_string())?;
        let mut out = Vec::new();
        for r in rows {
            out.push(r.map_err(|e| e.to_string())?);
        }
        Ok(out)
    }

    pub fn get_unified_diary(&self, query: &DiaryQuery) -> Result<DiaryResponse, String> {
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        let mut stmt = conn
            .prepare(
                "SELECT e.id, e.media_item_id, mi.media_type, mi.title, mi.year, mi.poster_local_path,
                        e.status, e.logged_date, e.date_precision, e.is_rewatch,
                        e.tier, e.body, e.is_review, e.has_spoilers, e.created_at, e.updated_at
                 FROM entries e
                 JOIN media_items mi ON mi.id = e.media_item_id
                 WHERE e.status IS NOT NULL AND e.status != ''
                   AND e.logged_date IS NOT NULL AND e.logged_date != ''
                 ORDER BY e.logged_date DESC, e.created_at DESC
                 LIMIT 500",
            )
            .map_err(|e| e.to_string())?;
        let rows = stmt
            .query_map([], |r| {
                let body: Option<String> = r.get(11)?;
                let tier: Option<String> = r.get(10)?;
                let is_review = r.get::<_, i64>(12)? != 0;
                let entry_kind =
                    derive_entry_kind(body.as_deref(), tier.as_deref(), is_review).to_string();
                Ok(DiaryEntryItem {
                    id: r.get(0)?,
                    media_item_id: r.get(1)?,
                    media_type: r.get(2)?,
                    title: r.get(3)?,
                    year: r.get(4)?,
                    poster_local_path: r.get(5)?,
                    status: r.get(6)?,
                    logged_date: r.get(7)?,
                    date_precision: r.get(8)?,
                    is_rewatch: r.get::<_, i64>(9)? != 0,
                    tier,
                    body,
                    is_review,
                    has_spoilers: r.get::<_, i64>(13)? != 0,
                    entry_kind,
                    created_at: r.get(14)?,
                    updated_at: r.get(15)?,
                })
            })
            .map_err(|e| e.to_string())?;

        let mut all_items = Vec::new();
        for r in rows {
            all_items.push(r.map_err(|e| e.to_string())?);
        }

        let mut years_set = BTreeSet::<i32>::new();
        let mut months_map = std::collections::BTreeMap::<String, usize>::new();
        let mut total_logs = 0usize;
        let mut total_reviews = 0usize;
        let mut total_rewatches = 0usize;

        for item in &all_items {
            if let Some(ref d) = item.logged_date {
                if d.len() >= 4 {
                    if let Ok(y) = d[0..4].parse::<i32>() {
                        years_set.insert(y);
                    }
                }
                if d.len() >= 7 {
                    let ym = d[0..7].to_string();
                    *months_map.entry(ym).or_insert(0) += 1;
                }
            }
            if item.entry_kind == "log" {
                total_logs += 1;
            } else {
                total_reviews += 1;
            }
            if item.is_rewatch {
                total_rewatches += 1;
            }
        }

        let available_years: Vec<i32> = years_set.into_iter().rev().collect();
        let available_months: Vec<DiaryMonthOption> = months_map
            .into_iter()
            .rev()
            .map(|(key, count)| DiaryMonthOption {
                label: format_month_label(&key),
                key,
                count,
            })
            .collect();

        let search_lc = query.search.as_ref().map(|s| s.trim().to_lowercase());
        let items: Vec<DiaryEntryItem> = all_items
            .into_iter()
            .filter(|e| {
                if let Some(ref mt) = query.media_type {
                    if !mt.is_empty() && mt != "all" && e.media_type != *mt {
                        return false;
                    }
                }
                if let Some(ref et) = query.entry_type {
                    match et.as_str() {
                        "logs_only" if e.entry_kind != "log" => return false,
                        "reviews_only" if e.entry_kind == "log" => return false,
                        _ => {}
                    }
                }
                if let Some(ref t) = query.tier {
                    if !t.is_empty() && t != "all" {
                        if t == "unrated" {
                            if e.tier.is_some() {
                                return false;
                            }
                        } else if e.tier.as_deref() != Some(t.as_str()) {
                            return false;
                        }
                    }
                }
                if let Some(ref m) = query.month {
                    if !m.is_empty() && m != "all" {
                        if !e
                            .logged_date
                            .as_deref()
                            .map(|d| d.starts_with(m.as_str()))
                            .unwrap_or(false)
                        {
                            return false;
                        }
                    }
                } else if let Some(y) = query.year {
                    let prefix = y.to_string();
                    if !e
                        .logged_date
                        .as_deref()
                        .map(|d| d.starts_with(&prefix))
                        .unwrap_or(false)
                    {
                        return false;
                    }
                }
                if query.rewatches_only == Some(true) && !e.is_rewatch {
                    return false;
                }
                if let Some(ref q) = search_lc {
                    if !q.is_empty() {
                        let in_title = e.title.to_lowercase().contains(q);
                        let in_body = e
                            .body
                            .as_deref()
                            .map(|b| b.to_lowercase().contains(q))
                            .unwrap_or(false);
                        if !in_title && !in_body {
                            return false;
                        }
                    }
                }
                true
            })
            .collect();

        Ok(DiaryResponse {
            items,
            available_years,
            available_months,
            total_logs,
            total_reviews,
            total_rewatches,
        })
    }

    pub fn list_all_entries(&self, query: &EntriesQuery) -> Result<Vec<DiaryEntryItem>, String> {
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        let order_sql = if query.sort_by.as_deref() == Some("oldest") {
            "ORDER BY COALESCE(NULLIF(e.logged_date, ''), substr(e.created_at, 1, 10)) ASC, e.created_at ASC, e.id ASC"
        } else {
            "ORDER BY COALESCE(NULLIF(e.logged_date, ''), substr(e.created_at, 1, 10)) DESC, e.created_at DESC, e.id DESC"
        };
        let sql = format!(
            "SELECT e.id, e.media_item_id, mi.media_type, mi.title, mi.year, mi.poster_local_path,
                    e.status, e.logged_date, e.date_precision, e.is_rewatch,
                    e.tier, e.body, e.is_review, e.has_spoilers, e.created_at, e.updated_at
             FROM entries e
             JOIN media_items mi ON mi.id = e.media_item_id
             {}
             LIMIT 500",
            order_sql
        );
        let mut stmt = conn.prepare(&sql).map_err(|e| e.to_string())?;
        let rows = stmt
            .query_map([], |r| {
                let body: Option<String> = r.get(11)?;
                let tier: Option<String> = r.get(10)?;
                let is_review = r.get::<_, i64>(12)? != 0;
                let entry_kind =
                    derive_entry_kind(body.as_deref(), tier.as_deref(), is_review).to_string();
                Ok(DiaryEntryItem {
                    id: r.get(0)?,
                    media_item_id: r.get(1)?,
                    media_type: r.get(2)?,
                    title: r.get(3)?,
                    year: r.get(4)?,
                    poster_local_path: r.get(5)?,
                    status: r.get(6)?,
                    logged_date: r.get(7)?,
                    date_precision: r.get(8)?,
                    is_rewatch: r.get::<_, i64>(9)? != 0,
                    tier,
                    body,
                    is_review,
                    has_spoilers: r.get::<_, i64>(13)? != 0,
                    entry_kind,
                    created_at: r.get(14)?,
                    updated_at: r.get(15)?,
                })
            })
            .map_err(|e| e.to_string())?;

        let mut all_items = Vec::new();
        for r in rows {
            all_items.push(r.map_err(|e| e.to_string())?);
        }

        let search_lc = query.search.as_ref().map(|s| s.trim().to_lowercase());
        let filtered = all_items
            .into_iter()
            .filter(|e| {
                if let Some(ref mt) = query.media_type {
                    if !mt.is_empty() && mt != "all" && e.media_type != *mt {
                        return false;
                    }
                }
                if let Some(ref et) = query.entry_type {
                    match et.as_str() {
                        "logs_only" if e.entry_kind != "log" => return false,
                        "reviews_only" if e.entry_kind == "log" => return false,
                        _ => {}
                    }
                }
                if let Some(ref st) = query.status {
                    if !st.is_empty() && st != "all" && e.status.as_deref() != Some(st.as_str()) {
                        return false;
                    }
                }
                if let Some(ref t) = query.tier {
                    if !t.is_empty() && t != "all" {
                        if t == "unrated" {
                            if e.tier.is_some() {
                                return false;
                            }
                        } else if e.tier.as_deref() != Some(t.as_str()) {
                            return false;
                        }
                    }
                }
                if let Some(ref q) = search_lc {
                    if !q.is_empty() {
                        let in_title = e.title.to_lowercase().contains(q);
                        let in_body = e
                            .body
                            .as_deref()
                            .map(|b| b.to_lowercase().contains(q))
                            .unwrap_or(false);
                        if !in_title && !in_body {
                            return false;
                        }
                    }
                }
                true
            })
            .collect();
        Ok(filtered)
    }

    pub fn apply_imported_tracker_fields(
        &self,
        media_id: i64,
        status: Option<&str>,
        want_to_watch: Option<bool>,
        planned_priority: Option<&str>,
        tier: Option<&str>,
        added_at: Option<&str>,
        completed_at: Option<&str>,
        skip_existing: bool,
    ) -> Result<bool, String> {
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        let (prev_status, prev_want, prev_priority, prev_tier, prev_added, prev_completed): (
            String,
            i64,
            Option<String>,
            Option<String>,
            String,
            Option<String>,
        ) = conn
            .query_row(
                "SELECT track_status, want_to_watch, planned_priority, tier, added_at, completed_at FROM media_items WHERE id = ?1",
                params![media_id],
                |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?, r.get(4)?, r.get(5)?)),
            )
            .map_err(|e| e.to_string())?;

        let already_tracked = prev_status != "none" || prev_want != 0 || prev_tier.is_some();
        if skip_existing && already_tracked {
            return Ok(false);
        }

        let now = Utc::now().to_rfc3339();
        let next_status = status
            .filter(|s| {
                matches!(
                    *s,
                    "none" | "in_progress" | "planned" | "completed" | "on_hold" | "dropped"
                )
            })
            .unwrap_or(prev_status.as_str());
        let next_want = want_to_watch.unwrap_or(if next_status == "completed" {
            false
        } else if next_status == "planned" {
            true
        } else {
            prev_want != 0
        });
        let is_planned = next_status == "planned" || next_want;
        let next_priority: Option<&str> = if is_planned {
            planned_priority
                .filter(|p| matches!(*p, "up_next" | "high" | "normal"))
                .or(prev_priority.as_deref())
        } else {
            None
        };
        let next_tier = tier
            .filter(|t| {
                matches!(
                    *t,
                    "favorite" | "loved" | "liked" | "mixed" | "disliked"
                )
            })
            .or(prev_tier.as_deref());
        let next_added = added_at
            .filter(|s| !s.trim().is_empty())
            .unwrap_or(prev_added.as_str());
        let next_comp = if next_status == "completed" {
            completed_at
                .filter(|s| !s.trim().is_empty())
                .map(|s| s.to_string())
                .or(prev_completed)
                .or_else(|| Some(now.clone()))
        } else {
            None
        };
        let legacy_status = tracker_to_legacy_status(next_status, next_want);

        conn.execute(
            "UPDATE media_items
             SET track_status = ?1,
                 watch_status = ?2,
                 want_to_watch = ?3,
                 planned_priority = ?4,
                 tier = ?5,
                 added_at = ?6,
                 completed_at = ?7,
                 last_watched_at = COALESCE(?7, last_watched_at),
                 updated_at = ?8,
                 sync_dirty = 1
             WHERE id = ?9",
            params![
                next_status,
                legacy_status,
                if next_want { 1 } else { 0 },
                next_priority,
                next_tier,
                next_added,
                next_comp,
                now,
                media_id
            ],
        )
        .map_err(|e| e.to_string())?;
        Ok(true)
    }

    pub fn import_watched_episodes(
        &self,
        media_item_id: i64,
        episodes: &[ImportEpisodeInput],
    ) -> Result<usize, String> {
        if episodes.is_empty() {
            return Ok(0);
        }
        let mut conn = self.conn.lock().map_err(|e| e.to_string())?;
        let now = Utc::now().to_rfc3339();
        let tx = conn.transaction().map_err(|e| e.to_string())?;
        let mut inserted = 0usize;
        let mut latest_pair: Option<(i32, i32)> = None;

        for ep in episodes {
            let wat = ep
                .watched_at
                .as_deref()
                .filter(|s| !s.trim().is_empty())
                .unwrap_or(&now);
            let changed = tx
                .execute(
                    "INSERT OR IGNORE INTO watched_episodes
                        (media_item_id, season_number, episode_number, episode_title, watched_at)
                     VALUES (?1, ?2, ?3, ?4, ?5)",
                    params![
                        media_item_id,
                        ep.season_number,
                        ep.episode_number,
                        ep.episode_title,
                        wat
                    ],
                )
                .map_err(|e| e.to_string())?;
            inserted += changed;
            tx.execute(
                "UPDATE media_files SET watched = 1, last_watched_at = ?1
                 WHERE media_item_id = ?2 AND season = ?3 AND episode = ?4",
                params![wat, media_item_id, ep.season_number, ep.episode_number],
            )
            .map_err(|e| e.to_string())?;
            let cand = (ep.season_number, ep.episode_number);
            if latest_pair.map(|p| cand > p).unwrap_or(true) {
                latest_pair = Some(cand);
            }
        }
        if let Some((ls, le)) = latest_pair {
            tx.execute(
                "UPDATE media_items SET last_watched_season = ?1, last_watched_episode = ?2 WHERE id = ?3",
                params![ls, le, media_item_id],
            )
            .map_err(|e| e.to_string())?;
        }
        tx.commit().map_err(|e| e.to_string())?;
        self.recompute_media_watch_status(&conn, media_item_id, Some(&now))?;
        Ok(inserted)
    }

    pub fn get_cached_response(&self, key: &str) -> Option<String> {
        let now = Utc::now().timestamp();
        let conn = self.conn.lock().ok()?;
        let mut stmt = conn
            .prepare_cached(
                "SELECT payload, expires_at FROM response_cache WHERE cache_key = ?1",
            )
            .ok()?;
        let row: Option<(String, i64)> = stmt
            .query_row(params![key], |r| Ok((r.get(0)?, r.get(1)?)))
            .optional()
            .ok()
            .flatten();
        match row {
            Some((payload, expires_at)) if expires_at > now => Some(payload),
            Some(_) => {
                let _ = conn.execute("DELETE FROM response_cache WHERE cache_key = ?1", params![key]);
                None
            }
            None => None,
        }
    }

    pub fn set_cached_response(&self, key: &str, payload: &str, ttl_secs: i64) {
        let now = Utc::now().timestamp();
        let expires_at = now + ttl_secs;
        if let Ok(conn) = self.conn.lock() {
            if let Ok(mut stmt) = conn.prepare_cached(
                "INSERT INTO response_cache (cache_key, payload, expires_at)
                 VALUES (?1, ?2, ?3)
                 ON CONFLICT(cache_key) DO UPDATE SET
                    payload = excluded.payload,
                    expires_at = excluded.expires_at",
            ) {
                let _ = stmt.execute(params![key, payload, expires_at]);
            }
            let _ = conn.execute(
                "DELETE FROM response_cache WHERE expires_at <= ?1",
                params![now],
            );
        }
    }

    fn slugify_list_name(name: &str) -> String {
        let mut slug = String::new();
        let mut prev_dash = false;
        for ch in name.trim().to_lowercase().chars() {
            if ch.is_ascii_alphanumeric() {
                slug.push(ch);
                prev_dash = false;
            } else if !prev_dash && !slug.is_empty() {
                slug.push('-');
                prev_dash = true;
            }
        }
        let slug = slug.trim_matches('-').to_string();
        if slug.is_empty() {
            "list".to_string()
        } else {
            slug
        }
    }

    fn next_unique_list_slug(&self, conn: &Connection, base_name: &str) -> Result<String, String> {
        let base = Self::slugify_list_name(base_name);
        let mut candidate = base.clone();
        let mut suffix = 2usize;
        loop {
            let exists: bool = conn
                .query_row(
                    "SELECT EXISTS(SELECT 1 FROM custom_lists WHERE slug = ?1)",
                    params![&candidate],
                    |r| r.get(0),
                )
                .map_err(|e| e.to_string())?;
            if !exists {
                return Ok(candidate);
            }
            candidate = format!("{}-{}", base, suffix);
            suffix += 1;
        }
    }

    fn normalize_list_mode(mode: &str) -> &'static str {
        match mode.trim().to_lowercase().as_str() {
            "ranked" => "ranked",
            "tiered" => "tiered",
            _ => "standard",
        }
    }

    fn normalize_list_type(list_type: &str) -> &'static str {
        match list_type.trim().to_lowercase().as_str() {
            "person" => "person",
            _ => "media",
        }
    }

    fn normalize_list_tier(tier: Option<&str>) -> Option<String> {
        let t = tier?.trim().to_lowercase();
        match t.as_str() {
            "favorite" | "loved" | "liked" | "mixed" | "disliked" => Some(t),
            _ => None,
        }
    }

    fn fetch_list_summary_by_id(
        &self,
        conn: &Connection,
        list_id: i64,
    ) -> Result<CustomListSummary, String> {
        let mut row = conn
            .query_row(
                "SELECT cl.id, cl.name, cl.slug, cl.description, cl.list_mode,
                        COALESCE(cl.list_type, 'media') AS list_type,
                        cl.default_view_mode, cl.default_group_by, cl.created_at, cl.updated_at,
                        CASE
                          WHEN COALESCE(cl.list_type, 'media') = 'person' THEN
                            (SELECT COUNT(*) FROM custom_list_people clp WHERE clp.list_id = cl.id)
                          ELSE
                            (SELECT COUNT(*) FROM custom_list_items cli WHERE cli.list_id = cl.id)
                        END AS item_count
                 FROM custom_lists cl
                 WHERE cl.id = ?1",
                params![list_id],
                |r| {
                    Ok(CustomListSummary {
                        id: r.get(0)?,
                        name: r.get(1)?,
                        slug: r.get(2)?,
                        description: r.get(3)?,
                        list_mode: r.get(4)?,
                        list_type: r.get(5)?,
                        default_view_mode: r.get(6)?,
                        default_group_by: r.get(7)?,
                        created_at: r.get(8)?,
                        updated_at: r.get(9)?,
                        item_count: r.get(10)?,
                        preview_posters: Vec::new(),
                    })
                },
            )
            .map_err(|e| format!("List not found: {}", e))?;

        let posters: Vec<Option<String>> = if row.list_type == "person" {
            let mut poster_stmt = conn
                .prepare(
                    "SELECT profile_url
                     FROM custom_list_people
                     WHERE list_id = ?1
                     ORDER BY sort_order ASC, added_at ASC
                     LIMIT 4",
                )
                .map_err(|e| e.to_string())?;
            poster_stmt
                .query_map(params![list_id], |r| r.get::<_, Option<String>>(0))
                .map_err(|e| e.to_string())?
                .filter_map(|r| r.ok())
                .collect()
        } else {
            let mut poster_stmt = conn
                .prepare(
                    "SELECT mi.poster_local_path
                     FROM custom_list_items cli
                     JOIN media_items mi ON mi.id = cli.media_item_id
                     WHERE cli.list_id = ?1
                     ORDER BY cli.sort_order ASC, cli.added_at ASC
                     LIMIT 4",
                )
                .map_err(|e| e.to_string())?;
            poster_stmt
                .query_map(params![list_id], |r| r.get::<_, Option<String>>(0))
                .map_err(|e| e.to_string())?
                .filter_map(|r| r.ok())
                .collect()
        };
        row.preview_posters = posters;
        Ok(row)
    }

    pub fn list_custom_lists(&self) -> Result<Vec<CustomListSummary>, String> {
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        let mut stmt = conn
            .prepare("SELECT id FROM custom_lists ORDER BY updated_at DESC, id DESC")
            .map_err(|e| e.to_string())?;
        let ids: Vec<i64> = stmt
            .query_map([], |r| r.get(0))
            .map_err(|e| e.to_string())?
            .filter_map(|r| r.ok())
            .collect();
        drop(stmt);

        let mut lists = Vec::with_capacity(ids.len());
        for id in ids {
            if let Ok(summary) = self.fetch_list_summary_by_id(&conn, id) {
                lists.push(summary);
            }
        }
        Ok(lists)
    }

    pub fn create_custom_list(
        &self,
        name: &str,
        description: Option<&str>,
        list_mode: &str,
        list_type: &str,
    ) -> Result<CustomListSummary, String> {
        let clean_name = name.trim();
        if clean_name.is_empty() {
            return Err("List name cannot be empty".to_string());
        }
        let clean_desc = description
            .map(|d| d.trim().to_string())
            .filter(|d| !d.is_empty());
        let mode = Self::normalize_list_mode(list_mode);
        let ltype = Self::normalize_list_type(list_type);
        let default_view = "minimal";
        let default_group = if mode == "tiered" { "curator_tier" } else { "none" };
        let now = Utc::now().to_rfc3339();

        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        let slug = self.next_unique_list_slug(&conn, clean_name)?;
        conn.execute(
            "INSERT INTO custom_lists (name, slug, description, list_mode, list_type, default_view_mode, default_group_by, created_at, updated_at)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9)",
            params![clean_name, slug, clean_desc, mode, ltype, default_view, default_group, now, now],
        )
        .map_err(|e| e.to_string())?;
        let id = conn.last_insert_rowid();
        self.fetch_list_summary_by_id(&conn, id)
    }

    pub fn update_custom_list(
        &self,
        list_id: i64,
        name: &str,
        description: Option<&str>,
        list_mode: &str,
        default_view_mode: Option<&str>,
        default_group_by: Option<&str>,
    ) -> Result<CustomListSummary, String> {
        let clean_name = name.trim();
        if clean_name.is_empty() {
            return Err("List name cannot be empty".to_string());
        }
        let clean_desc = description
            .map(|d| d.trim().to_string())
            .filter(|d| !d.is_empty());
        let mode = Self::normalize_list_mode(list_mode);
        let now = Utc::now().to_rfc3339();

        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        let existing = self.fetch_list_summary_by_id(&conn, list_id)?;
        let view_mode = default_view_mode
            .map(|v| v.trim().to_string())
            .filter(|v| matches!(v.as_str(), "minimal" | "detailed" | "mini" | "notes"))
            .unwrap_or(existing.default_view_mode);
        let group_by = default_group_by
            .map(|g| g.trim().to_string())
            .filter(|g| {
                matches!(
                    g.as_str(),
                    "none" | "curator_tier" | "status" | "media_type" | "decade" | "department"
                )
            })
            .unwrap_or(existing.default_group_by);

        conn.execute(
            "UPDATE custom_lists
             SET name = ?1, description = ?2, list_mode = ?3, default_view_mode = ?4, default_group_by = ?5, updated_at = ?6
             WHERE id = ?7",
            params![clean_name, clean_desc, mode, view_mode, group_by, now, list_id],
        )
        .map_err(|e| e.to_string())?;
        self.fetch_list_summary_by_id(&conn, list_id)
    }

    pub fn delete_custom_list(&self, list_id: i64) -> Result<(), String> {
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        conn.execute("DELETE FROM custom_lists WHERE id = ?1", params![list_id])
            .map_err(|e| e.to_string())?;
        Ok(())
    }

    pub fn duplicate_custom_list(
        &self,
        list_id: i64,
        new_name: Option<&str>,
    ) -> Result<CustomListSummary, String> {
        let now = Utc::now().to_rfc3339();
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        let src = self.fetch_list_summary_by_id(&conn, list_id)?;
        let target_name = new_name
            .map(|n| n.trim().to_string())
            .filter(|n| !n.is_empty())
            .unwrap_or_else(|| format!("{} (Copy)", src.name));
        let slug = self.next_unique_list_slug(&conn, &target_name)?;

        conn.execute(
            "INSERT INTO custom_lists (name, slug, description, list_mode, list_type, default_view_mode, default_group_by, created_at, updated_at)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9)",
            params![
                target_name,
                slug,
                src.description,
                src.list_mode,
                src.list_type,
                src.default_view_mode,
                src.default_group_by,
                now,
                now
            ],
        )
        .map_err(|e| e.to_string())?;
        let new_id = conn.last_insert_rowid();

        if src.list_type == "person" {
            conn.execute(
                "INSERT INTO custom_list_people (list_id, tmdb_person_id, name, department, known_for, profile_url, notes, tier, sort_order, added_at)
                 SELECT ?1, tmdb_person_id, name, department, known_for, profile_url, notes, tier, sort_order, ?2
                 FROM custom_list_people
                 WHERE list_id = ?3
                 ORDER BY sort_order ASC, id ASC",
                params![new_id, now, list_id],
            )
            .map_err(|e| e.to_string())?;
        } else {
            conn.execute(
                "INSERT INTO custom_list_items (list_id, media_item_id, notes, tier, sort_order, added_at)
                 SELECT ?1, media_item_id, notes, tier, sort_order, ?2
                 FROM custom_list_items
                 WHERE list_id = ?3
                 ORDER BY sort_order ASC, id ASC",
                params![new_id, now, list_id],
            )
            .map_err(|e| e.to_string())?;
        }

        self.fetch_list_summary_by_id(&conn, new_id)
    }

    pub fn get_custom_list_detail(&self, list_id: i64) -> Result<CustomListDetail, String> {
        let all_media = self.list_media(&MediaQuery::default())?;
        let media_map: std::collections::HashMap<i64, MediaItem> =
            all_media.into_iter().map(|m| (m.id, m)).collect();

        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        let list = self.fetch_list_summary_by_id(&conn, list_id)?;

        let mut items = Vec::new();
        let mut people = Vec::new();

        if list.list_type == "person" {
            let mut stmt = conn
                .prepare(
                    "SELECT id, list_id, tmdb_person_id, name, department, known_for, profile_url, notes, tier, sort_order, added_at
                     FROM custom_list_people
                     WHERE list_id = ?1
                     ORDER BY sort_order ASC, added_at ASC, id ASC",
                )
                .map_err(|e| e.to_string())?;
            let rows = stmt
                .query_map(params![list_id], |r| {
                    Ok(CustomListPersonView {
                        id: r.get(0)?,
                        list_id: r.get(1)?,
                        tmdb_person_id: r.get(2)?,
                        name: r.get(3)?,
                        department: r.get(4)?,
                        known_for: r.get(5)?,
                        profile_url: r.get(6)?,
                        notes: r.get(7)?,
                        tier: r.get(8)?,
                        sort_order: r.get(9)?,
                        added_at: r.get(10)?,
                    })
                })
                .map_err(|e| e.to_string())?;
            for row in rows {
                people.push(row.map_err(|e| e.to_string())?);
            }
        } else {
            let mut stmt = conn
                .prepare(
                    "SELECT id, list_id, media_item_id, notes, tier, sort_order, added_at
                     FROM custom_list_items
                     WHERE list_id = ?1
                     ORDER BY sort_order ASC, added_at ASC, id ASC",
                )
                .map_err(|e| e.to_string())?;

            let rows = stmt
                .query_map(params![list_id], |r| {
                    Ok((
                        r.get::<_, i64>(0)?,
                        r.get::<_, i64>(1)?,
                        r.get::<_, i64>(2)?,
                        r.get::<_, Option<String>>(3)?,
                        r.get::<_, Option<String>>(4)?,
                        r.get::<_, i64>(5)?,
                        r.get::<_, String>(6)?,
                    ))
                })
                .map_err(|e| e.to_string())?;

            for row in rows {
                let (id, lid, mid, notes, tier, sort_order, added_at) =
                    row.map_err(|e| e.to_string())?;
                if let Some(media) = media_map.get(&mid).cloned() {
                    items.push(CustomListItemView {
                        id,
                        list_id: lid,
                        media_item_id: mid,
                        notes,
                        tier,
                        sort_order,
                        added_at,
                        media,
                    });
                }
            }
        }

        Ok(CustomListDetail { list, items, people })
    }

    pub fn add_media_ids_to_list(
        &self,
        list_id: i64,
        items: &[(i64, Option<String>, Option<String>, Option<i64>)],
    ) -> Result<usize, String> {
        if items.is_empty() {
            return Ok(0);
        }
        let now = Utc::now().to_rfc3339();
        let mut conn = self.conn.lock().map_err(|e| e.to_string())?;
        let tx = conn.transaction().map_err(|e| e.to_string())?;

        let max_order: i64 = tx
            .query_row(
                "SELECT COALESCE(MAX(sort_order), -1) FROM custom_list_items WHERE list_id = ?1",
                params![list_id],
                |r| r.get(0),
            )
            .unwrap_or(-1);
        let mut next_order = max_order + 1;
        let mut inserted = 0usize;

        for (media_id, notes, tier, explicit_order) in items {
            let norm_tier = Self::normalize_list_tier(tier.as_deref());
            let clean_notes = notes
                .as_ref()
                .map(|n| n.trim().to_string())
                .filter(|n| !n.is_empty());
            let order_val = explicit_order.unwrap_or(next_order);
            if explicit_order.is_none() {
                next_order += 1;
            }
            let changed = tx
                .execute(
                    "INSERT INTO custom_list_items (list_id, media_item_id, notes, tier, sort_order, added_at)
                     VALUES (?1, ?2, ?3, ?4, ?5, ?6)
                     ON CONFLICT(list_id, media_item_id) DO NOTHING",
                    params![list_id, media_id, clean_notes, norm_tier, order_val, now],
                )
                .map_err(|e| e.to_string())?;
            inserted += changed;
        }

        tx.execute(
            "UPDATE custom_lists SET updated_at = ?1 WHERE id = ?2",
            params![now, list_id],
        )
        .map_err(|e| e.to_string())?;
        tx.commit().map_err(|e| e.to_string())?;
        Ok(inserted)
    }

    pub fn remove_items_from_list(
        &self,
        list_id: i64,
        media_item_ids: &[i64],
    ) -> Result<usize, String> {
        if media_item_ids.is_empty() {
            return Ok(0);
        }
        let now = Utc::now().to_rfc3339();
        let mut conn = self.conn.lock().map_err(|e| e.to_string())?;
        let tx = conn.transaction().map_err(|e| e.to_string())?;
        let mut removed = 0usize;
        for mid in media_item_ids {
            removed += tx
                .execute(
                    "DELETE FROM custom_list_items WHERE list_id = ?1 AND media_item_id = ?2",
                    params![list_id, mid],
                )
                .map_err(|e| e.to_string())?;
        }
        tx.execute(
            "UPDATE custom_lists SET updated_at = ?1 WHERE id = ?2",
            params![now, list_id],
        )
        .map_err(|e| e.to_string())?;
        tx.commit().map_err(|e| e.to_string())?;
        Ok(removed)
    }

    pub fn update_list_item(
        &self,
        list_id: i64,
        media_item_id: i64,
        notes: Option<String>,
        tier: Option<String>,
        clear_tier: bool,
    ) -> Result<(), String> {
        let now = Utc::now().to_rfc3339();
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        if let Some(n) = notes {
            let clean = if n.trim().is_empty() {
                None
            } else {
                Some(n.trim().to_string())
            };
            conn.execute(
                "UPDATE custom_list_items SET notes = ?1 WHERE list_id = ?2 AND media_item_id = ?3",
                params![clean, list_id, media_item_id],
            )
            .map_err(|e| e.to_string())?;
        }
        if clear_tier || tier.is_some() {
            let norm_tier = if clear_tier {
                None
            } else {
                Self::normalize_list_tier(tier.as_deref())
            };
            conn.execute(
                "UPDATE custom_list_items SET tier = ?1 WHERE list_id = ?2 AND media_item_id = ?3",
                params![norm_tier, list_id, media_item_id],
            )
            .map_err(|e| e.to_string())?;
        }
        conn.execute(
            "UPDATE custom_lists SET updated_at = ?1 WHERE id = ?2",
            params![now, list_id],
        )
        .map_err(|e| e.to_string())?;
        Ok(())
    }

    pub fn reorder_list_items(
        &self,
        list_id: i64,
        ordered_media_item_ids: &[i64],
    ) -> Result<(), String> {
        let now = Utc::now().to_rfc3339();
        let mut conn = self.conn.lock().map_err(|e| e.to_string())?;
        let tx = conn.transaction().map_err(|e| e.to_string())?;
        for (idx, mid) in ordered_media_item_ids.iter().enumerate() {
            tx.execute(
                "UPDATE custom_list_items SET sort_order = ?1 WHERE list_id = ?2 AND media_item_id = ?3",
                params![idx as i64, list_id, mid],
            )
            .map_err(|e| e.to_string())?;
        }
        tx.execute(
            "UPDATE custom_lists SET updated_at = ?1 WHERE id = ?2",
            params![now, list_id],
        )
        .map_err(|e| e.to_string())?;
        tx.commit().map_err(|e| e.to_string())?;
        Ok(())
    }

    pub fn bulk_set_list_item_tier(
        &self,
        list_id: i64,
        media_item_ids: &[i64],
        tier: Option<&str>,
    ) -> Result<usize, String> {
        if media_item_ids.is_empty() {
            return Ok(0);
        }
        let now = Utc::now().to_rfc3339();
        let norm_tier = Self::normalize_list_tier(tier);
        let mut conn = self.conn.lock().map_err(|e| e.to_string())?;
        let tx = conn.transaction().map_err(|e| e.to_string())?;
        let mut updated = 0usize;
        for mid in media_item_ids {
            updated += tx
                .execute(
                    "UPDATE custom_list_items SET tier = ?1 WHERE list_id = ?2 AND media_item_id = ?3",
                    params![norm_tier, list_id, mid],
                )
                .map_err(|e| e.to_string())?;
        }
        tx.execute(
            "UPDATE custom_lists SET updated_at = ?1 WHERE id = ?2",
            params![now, list_id],
        )
        .map_err(|e| e.to_string())?;
        tx.commit().map_err(|e| e.to_string())?;
        Ok(updated)
    }

    pub fn get_lists_for_media(
        &self,
        media_item_ids: &[i64],
    ) -> Result<Vec<ListMembershipInfo>, String> {
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        let mut stmt = conn
            .prepare(
                "SELECT cl.id, cl.name, cl.list_mode, COALESCE(cl.list_type, 'media') AS list_type,
                        (SELECT COUNT(*) FROM custom_list_items cli WHERE cli.list_id = cl.id) AS item_count
                 FROM custom_lists cl
                 WHERE COALESCE(cl.list_type, 'media') = 'media'
                 ORDER BY cl.updated_at DESC, cl.id DESC",
            )
            .map_err(|e| e.to_string())?;
        let lists: Vec<(i64, String, String, String, i64)> = stmt
            .query_map([], |r| {
                Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?, r.get(4)?))
            })
            .map_err(|e| e.to_string())?
            .filter_map(|r| r.ok())
            .collect();
        drop(stmt);

        let id_set: std::collections::HashSet<i64> = media_item_ids.iter().copied().collect();
        let mut result = Vec::with_capacity(lists.len());
        for (list_id, name, list_mode, list_type, item_count) in lists {
            let included_count = if id_set.is_empty() {
                0
            } else {
                let mut m_stmt = conn
                    .prepare("SELECT media_item_id FROM custom_list_items WHERE list_id = ?1")
                    .map_err(|e| e.to_string())?;
                m_stmt
                    .query_map(params![list_id], |r| r.get::<_, i64>(0))
                    .map_err(|e| e.to_string())?
                    .filter_map(|r| r.ok())
                    .filter(|mid| id_set.contains(mid))
                    .count()
            };
            result.push(ListMembershipInfo {
                list_id,
                name,
                list_mode,
                list_type,
                item_count,
                included_count,
            });
        }
        Ok(result)
    }

    pub fn add_people_to_list(
        &self,
        list_id: i64,
        people: &[ListPersonInput],
    ) -> Result<usize, String> {
        if people.is_empty() {
            return Ok(0);
        }
        let now = Utc::now().to_rfc3339();
        let mut conn = self.conn.lock().map_err(|e| e.to_string())?;
        let tx = conn.transaction().map_err(|e| e.to_string())?;

        let max_order: i64 = tx
            .query_row(
                "SELECT COALESCE(MAX(sort_order), -1) FROM custom_list_people WHERE list_id = ?1",
                params![list_id],
                |r| r.get(0),
            )
            .unwrap_or(-1);
        let mut next_order = max_order + 1;
        let mut inserted = 0usize;

        for p in people {
            let name = p.name.trim();
            if name.is_empty() {
                continue;
            }
            let norm_tier = Self::normalize_list_tier(p.tier.as_deref());
            let clean_notes = p
                .notes
                .as_ref()
                .map(|n| n.trim().to_string())
                .filter(|n| !n.is_empty());
            let order_val = p.sort_order.unwrap_or(next_order);
            if p.sort_order.is_none() {
                next_order += 1;
            }
            inserted += tx
                .execute(
                    "INSERT INTO custom_list_people
                     (list_id, tmdb_person_id, name, department, known_for, profile_url, notes, tier, sort_order, added_at)
                     VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10)
                     ON CONFLICT(list_id, name) DO NOTHING",
                    params![
                        list_id,
                        p.tmdb_person_id,
                        name,
                        p.department.as_deref(),
                        p.known_for.as_deref(),
                        p.profile_url.as_deref(),
                        clean_notes,
                        norm_tier,
                        order_val,
                        now
                    ],
                )
                .map_err(|e| e.to_string())?;
        }

        tx.execute(
            "UPDATE custom_lists SET updated_at = ?1 WHERE id = ?2",
            params![now, list_id],
        )
        .map_err(|e| e.to_string())?;
        tx.commit().map_err(|e| e.to_string())?;
        Ok(inserted)
    }

    pub fn remove_people_from_list(
        &self,
        list_id: i64,
        person_row_ids: &[i64],
    ) -> Result<usize, String> {
        if person_row_ids.is_empty() {
            return Ok(0);
        }
        let now = Utc::now().to_rfc3339();
        let mut conn = self.conn.lock().map_err(|e| e.to_string())?;
        let tx = conn.transaction().map_err(|e| e.to_string())?;
        let mut removed = 0usize;
        for pid in person_row_ids {
            removed += tx
                .execute(
                    "DELETE FROM custom_list_people WHERE list_id = ?1 AND id = ?2",
                    params![list_id, pid],
                )
                .map_err(|e| e.to_string())?;
        }
        tx.execute(
            "UPDATE custom_lists SET updated_at = ?1 WHERE id = ?2",
            params![now, list_id],
        )
        .map_err(|e| e.to_string())?;
        tx.commit().map_err(|e| e.to_string())?;
        Ok(removed)
    }

    pub fn update_list_person(
        &self,
        list_id: i64,
        person_row_id: i64,
        notes: Option<String>,
        tier: Option<String>,
        clear_tier: bool,
    ) -> Result<(), String> {
        let now = Utc::now().to_rfc3339();
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        if let Some(n) = notes {
            let clean = if n.trim().is_empty() {
                None
            } else {
                Some(n.trim().to_string())
            };
            conn.execute(
                "UPDATE custom_list_people SET notes = ?1 WHERE list_id = ?2 AND id = ?3",
                params![clean, list_id, person_row_id],
            )
            .map_err(|e| e.to_string())?;
        }
        if clear_tier || tier.is_some() {
            let norm_tier = if clear_tier {
                None
            } else {
                Self::normalize_list_tier(tier.as_deref())
            };
            conn.execute(
                "UPDATE custom_list_people SET tier = ?1 WHERE list_id = ?2 AND id = ?3",
                params![norm_tier, list_id, person_row_id],
            )
            .map_err(|e| e.to_string())?;
        }
        conn.execute(
            "UPDATE custom_lists SET updated_at = ?1 WHERE id = ?2",
            params![now, list_id],
        )
        .map_err(|e| e.to_string())?;
        Ok(())
    }

    pub fn reorder_list_people(
        &self,
        list_id: i64,
        ordered_person_row_ids: &[i64],
    ) -> Result<(), String> {
        let now = Utc::now().to_rfc3339();
        let mut conn = self.conn.lock().map_err(|e| e.to_string())?;
        let tx = conn.transaction().map_err(|e| e.to_string())?;
        for (idx, pid) in ordered_person_row_ids.iter().enumerate() {
            tx.execute(
                "UPDATE custom_list_people SET sort_order = ?1 WHERE list_id = ?2 AND id = ?3",
                params![idx as i64, list_id, pid],
            )
            .map_err(|e| e.to_string())?;
        }
        tx.execute(
            "UPDATE custom_lists SET updated_at = ?1 WHERE id = ?2",
            params![now, list_id],
        )
        .map_err(|e| e.to_string())?;
        tx.commit().map_err(|e| e.to_string())?;
        Ok(())
    }

    pub fn bulk_set_list_person_tier(
        &self,
        list_id: i64,
        person_row_ids: &[i64],
        tier: Option<&str>,
    ) -> Result<usize, String> {
        if person_row_ids.is_empty() {
            return Ok(0);
        }
        let now = Utc::now().to_rfc3339();
        let norm_tier = Self::normalize_list_tier(tier);
        let mut conn = self.conn.lock().map_err(|e| e.to_string())?;
        let tx = conn.transaction().map_err(|e| e.to_string())?;
        let mut updated = 0usize;
        for pid in person_row_ids {
            updated += tx
                .execute(
                    "UPDATE custom_list_people SET tier = ?1 WHERE list_id = ?2 AND id = ?3",
                    params![norm_tier, list_id, pid],
                )
                .map_err(|e| e.to_string())?;
        }
        tx.execute(
            "UPDATE custom_lists SET updated_at = ?1 WHERE id = ?2",
            params![now, list_id],
        )
        .map_err(|e| e.to_string())?;
        tx.commit().map_err(|e| e.to_string())?;
        Ok(updated)
    }

    pub fn get_library_stats(
        &self,
        media_type: Option<&str>,
        timeframe: Option<&str>,
    ) -> Result<LibraryStats, String> {
        let mut all_media = self.list_media(&MediaQuery::default())?;
        let mt_filter = media_type.unwrap_or("all");
        if mt_filter == "movie" || mt_filter == "tv" {
            all_media.retain(|m| m.media_type == mt_filter);
        }

        let now = Utc::now();
        let current_year = now.format("%Y").to_string();
        let past_year_cutoff = (now - chrono::Duration::days(365))
            .format("%Y-%m-%d")
            .to_string();
        let past_30_cutoff = (now - chrono::Duration::days(30))
            .format("%Y-%m-%d")
            .to_string();
        let tf = timeframe.unwrap_or("all").trim();

        let date_in_timeframe = |raw_date: Option<&str>| -> bool {
            if tf == "all" || tf.is_empty() {
                return true;
            }
            let d = match raw_date {
                Some(s) if s.len() >= 4 => &s[..s.len().min(10)],
                _ => return false,
            };
            match tf {
                "this_year" => d.starts_with(&current_year),
                "past_year" => d >= past_year_cutoff.as_str(),
                "past_30_days" => d >= past_30_cutoff.as_str(),
                year if year.len() == 4 && year.chars().all(|c| c.is_ascii_digit()) => {
                    d.starts_with(year)
                }
                _ => true,
            }
        };

        // Keep only tracked items (or items with files if untracked? No, stats are for tracked titles)
        let tracked: Vec<&MediaItem> = all_media
            .iter()
            .filter(|m| {
                let is_tracked = m.track_status != "none"
                    || m.want_to_watch
                    || m.is_favorite
                    || m.tier.is_some();
                if !is_tracked {
                    return false;
                }
                if tf == "all" || tf.is_empty() {
                    return true;
                }
                date_in_timeframe(m.completed_at.as_deref())
                    || date_in_timeframe(m.last_watched_at.as_deref())
                    || date_in_timeframe(Some(m.added_at.as_str()))
            })
            .collect();

        let mut movies_count = 0i64;
        let mut tv_count = 0i64;
        let mut on_disk_count = 0i64;
        let mut off_disk_count = 0i64;
        let mut completed_count = 0i64;
        let mut in_progress_count = 0i64;
        let mut planned_count = 0i64;
        let mut planned_up_next = 0i64;
        let mut planned_high = 0i64;
        let mut planned_normal = 0i64;
        let mut on_hold_count = 0i64;
        let mut dropped_count = 0i64;
        let mut total_watch_minutes = 0i64;
        let mut episodes_watched = 0i64;
        let mut tier_favorite = 0i64;
        let mut tier_loved = 0i64;
        let mut tier_liked = 0i64;
        let mut tier_mixed = 0i64;
        let mut tier_disliked = 0i64;
        let mut tier_unrated = 0i64;

        let mut genre_counts: std::collections::HashMap<String, i64> =
            std::collections::HashMap::new();
        let mut director_counts: std::collections::HashMap<String, i64> =
            std::collections::HashMap::new();
        let mut decade_counts: std::collections::BTreeMap<i32, i64> =
            std::collections::BTreeMap::new();

        for m in &tracked {
            if m.media_type == "tv" {
                tv_count += 1;
            } else {
                movies_count += 1;
            }
            if m.file_count > 0 {
                on_disk_count += 1;
            } else {
                off_disk_count += 1;
            }

            let status = if m.track_status == "none" && m.want_to_watch {
                "planned"
            } else {
                m.track_status.as_str()
            };
            match status {
                "completed" => {
                    completed_count += 1;
                    if m.media_type == "movie" {
                        total_watch_minutes += i64::from(m.runtime.unwrap_or(110));
                    }
                }
                "in_progress" => in_progress_count += 1,
                "planned" => {
                    planned_count += 1;
                    match m.planned_priority.as_deref() {
                        Some("up_next") => planned_up_next += 1,
                        Some("high") => planned_high += 1,
                        _ => planned_normal += 1,
                    }
                }
                "on_hold" => on_hold_count += 1,
                "dropped" => dropped_count += 1,
                _ => {}
            }

            if m.media_type == "tv" {
                let eps = m.watched_episodes;
                episodes_watched += eps;
                let ep_runtime = i64::from(m.runtime.filter(|&r| r > 0 && r <= 120).unwrap_or(42));
                total_watch_minutes += eps * ep_runtime;
            }

            match m.tier.as_deref() {
                Some("favorite") => tier_favorite += 1,
                Some("loved") => tier_loved += 1,
                Some("liked") => tier_liked += 1,
                Some("mixed") => tier_mixed += 1,
                Some("disliked") => tier_disliked += 1,
                _ => tier_unrated += 1,
            }

            for g in &m.genres {
                let clean = g.trim();
                if !clean.is_empty() {
                    *genre_counts.entry(clean.to_string()).or_insert(0) += 1;
                }
            }
            if let Some(dir) = &m.director {
                for d in dir.split(',') {
                    let clean = d.trim();
                    if !clean.is_empty() {
                        *director_counts.entry(clean.to_string()).or_insert(0) += 1;
                    }
                }
            }
            if let Some(y) = m.year {
                if y >= 1900 {
                    let dec = (y / 10) * 10;
                    *decade_counts.entry(dec).or_insert(0) += 1;
                }
            }
        }

        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        let mut stmt = conn
            .prepare(
                "SELECT mi.media_type, mi.runtime, e.logged_date, e.created_at, e.is_rewatch, e.is_review
                 FROM entries e
                 JOIN media_items mi ON mi.id = e.media_item_id",
            )
            .map_err(|e| e.to_string())?;

        let mut entries_count = 0i64;
        let mut reviews_count = 0i64;
        let mut rewatches_count = 0i64;
        let mut activity_map: std::collections::BTreeMap<String, i64> =
            std::collections::BTreeMap::new();
        let mut years_set: std::collections::BTreeSet<i32> = std::collections::BTreeSet::new();

        let rows = stmt
            .query_map([], |r| {
                Ok((
                    r.get::<_, String>(0)?,
                    r.get::<_, Option<i32>>(1)?,
                    r.get::<_, Option<String>>(2)?,
                    r.get::<_, String>(3)?,
                    r.get::<_, i64>(4)? != 0,
                    r.get::<_, i64>(5)? != 0,
                ))
            })
            .map_err(|e| e.to_string())?;

        for row in rows {
            let (mtype, runtime, logged_date, created_at, is_rewatch, is_review) =
                row.map_err(|e| e.to_string())?;
            if (mt_filter == "movie" || mt_filter == "tv") && mtype != mt_filter {
                continue;
            }
            let effective_date = logged_date
                .as_deref()
                .filter(|s| !s.trim().is_empty())
                .unwrap_or_else(|| &created_at[..created_at.len().min(10)]);

            if let Ok(yr) = effective_date[..effective_date.len().min(4)].parse::<i32>() {
                if yr >= 1950 {
                    years_set.insert(yr);
                }
            }

            if !date_in_timeframe(Some(effective_date)) {
                continue;
            }

            entries_count += 1;
            if is_review {
                reviews_count += 1;
            }
            if is_rewatch {
                rewatches_count += 1;
                if mtype == "movie" {
                    total_watch_minutes += i64::from(runtime.unwrap_or(110));
                }
            }

            if effective_date.len() >= 7 {
                let ym = effective_date[..7].to_string();
                *activity_map.entry(ym).or_insert(0) += 1;
            }
        }

        let mut top_genres: Vec<StatCountItem> = genre_counts
            .into_iter()
            .map(|(label, count)| StatCountItem { label, count })
            .collect();
        top_genres.sort_by(|a, b| b.count.cmp(&a.count).then_with(|| a.label.cmp(&b.label)));
        top_genres.truncate(10);

        let mut top_directors: Vec<StatCountItem> = director_counts
            .into_iter()
            .map(|(label, count)| StatCountItem { label, count })
            .collect();
        top_directors.sort_by(|a, b| b.count.cmp(&a.count).then_with(|| a.label.cmp(&b.label)));
        top_directors.truncate(10);

        let decades: Vec<StatCountItem> = decade_counts
            .into_iter()
            .map(|(dec, count)| StatCountItem {
                label: format!("{}s", dec),
                count,
            })
            .collect();

        let activity: Vec<StatsActivityBucket> = activity_map
            .into_iter()
            .rev()
            .take(12)
            .collect::<Vec<_>>()
            .into_iter()
            .rev()
            .map(|(period, count)| StatsActivityBucket { period, count })
            .collect();

        let available_years: Vec<i32> = years_set.into_iter().rev().collect();

        Ok(LibraryStats {
            total_tracked: tracked.len() as i64,
            movies_count,
            tv_count,
            on_disk_count,
            off_disk_count,
            completed_count,
            in_progress_count,
            planned_count,
            planned_up_next,
            planned_high,
            planned_normal,
            on_hold_count,
            dropped_count,
            total_watch_minutes,
            episodes_watched,
            entries_count,
            reviews_count,
            rewatches_count,
            tier_favorite,
            tier_loved,
            tier_liked,
            tier_mixed,
            tier_disliked,
            tier_unrated,
            top_genres,
            top_directors,
            decades,
            activity,
            available_years,
        })
    }
}
