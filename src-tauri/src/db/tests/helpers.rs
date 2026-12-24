use super::*;

pub(super) fn progress(position_ms: i64, duration_ms: Option<i64>, finished: bool) -> PlaybackProgress {
    PlaybackProgress {
        media_item_id: 1,
        season_number: 0,
        episode_number: 0,
        position_ms,
        duration_ms,
        watch_seconds: 0,
        finished_at: finished.then(|| "2026-01-01T00:00:00Z".to_string()),
        updated_at: "2026-01-01T00:00:00Z".to_string(),
    }
}

pub(super) fn memory_db() -> Database {
    let conn = Connection::open_in_memory().expect("open in-memory db");
    conn.execute_batch(
        "PRAGMA foreign_keys = ON;
         CREATE TABLE media_items (
             id INTEGER PRIMARY KEY AUTOINCREMENT,
             media_type TEXT NOT NULL,
             title TEXT NOT NULL,
             added_at TEXT NOT NULL
         );
         INSERT INTO media_items (media_type, title, added_at)
         VALUES ('movie', 'Test Movie', '2026-01-01T00:00:00Z');",
    )
    .expect("base schema");
    conn.execute_batch(PLAYBACK_PROGRESS_SQL)
        .expect("playback schema");
    conn.execute_batch(SUBTITLE_PREFS_SQL)
        .expect("subtitle prefs schema");
    let (manual_undo, playback_undo) = new_undo_maps();
    Database {
        conn: Mutex::new(conn),
        shared_keys_path: None,
        manual_undo,
        playback_undo,
    }
}

pub(super) fn temp_db_path(tag: &str) -> std::path::PathBuf {
    std::env::temp_dir().join(format!(
        "watchflow-test-{}-{}-{}.db",
        tag,
        std::process::id(),
        Utc::now().timestamp_nanos_opt().unwrap_or(0)
    ))
}

pub(super) fn remove_db_files(path: &std::path::Path) {
    for suffix in ["", "-wal", "-shm"] {
        let _ = std::fs::remove_file(format!("{}{}", path.display(), suffix));
    }
}

pub(super) fn test_show_db(tag: &str) -> (Database, std::path::PathBuf) {
    let path = temp_db_path(tag);
    let db = Database::init(path.clone()).unwrap();
    {
        let conn = db.conn.lock().unwrap();
        conn.execute(
            "INSERT INTO media_items (media_type, title, added_at)
             VALUES ('tv', 'Test Show', '2026-01-01T00:00:00Z')",
            [],
        )
        .unwrap();
        conn.execute_batch(
            "INSERT INTO media_files (media_item_id, file_path, file_name, season, episode, added_at)
             VALUES (1, 'C:/shows/s01e01.mkv', 's01e01.mkv', 1, 1, '2026-01-01T00:00:00Z'),
                    (1, 'C:/shows/s01e02.mkv', 's01e02.mkv', 1, 2, '2026-01-01T00:00:00Z');",
        )
        .unwrap();
    }
    (db, path)
}

pub(super) fn query_i64(db: &Database, sql: &str) -> i64 {
    db.conn
        .lock()
        .unwrap()
        .query_row(sql, [], |r| r.get(0))
        .unwrap()
}

pub(super) fn query_string(db: &Database, sql: &str) -> String {
    db.conn
        .lock()
        .unwrap()
        .query_row(sql, [], |r| r.get(0))
        .unwrap()
}

pub(super) fn seed(season: i32, episode: i32, title: &str, runtime: i32) -> EpisodeSeed {
    EpisodeSeed {
        season_number: season,
        episode_number: episode,
        episode_title: Some(title.to_string()),
        runtime: Some(runtime),
    }
}

pub(super) fn ep_ref(episode: i32, title: &str, runtime: i32) -> EpisodeRefInput {
    EpisodeRefInput {
        episode_number: episode,
        episode_title: Some(title.to_string()),
        runtime: Some(runtime),
    }
}

pub(super) fn show_seeds() -> Vec<EpisodeSeed> {
    vec![
        seed(1, 1, "One", 40),
        seed(1, 2, "Two", 42),
        seed(1, 3, "Three", 44),
        seed(2, 1, "Four", 45),
    ]
}

pub(super) fn watched_pairs(db: &Database, media_id: i64) -> Vec<(i32, i32)> {
    let mut v: Vec<(i32, i32)> = db
        .get_watched_episodes(media_id)
        .unwrap()
        .into_iter()
        .map(|e| (e.season_number, e.episode_number))
        .collect();
    v.sort();
    v
}

pub(super) fn bookmark(db: &Database, media_id: i64, season: i32, episode: i32) -> Option<PlaybackProgress> {
    db.get_playback_state(media_id, season, episode, None)
        .unwrap()
        .progress
}

/// (track_status, want_to_watch, planned_priority, completed_at,
///  last_watched_at, last_watched_season, last_watched_episode, tier)
#[allow(clippy::type_complexity)]
pub(super) fn item_row(
    db: &Database,
    media_id: i64,
) -> (
    String,
    i64,
    Option<String>,
    Option<String>,
    Option<String>,
    Option<i32>,
    Option<i32>,
    Option<String>,
) {
    db.conn
        .lock()
        .unwrap()
        .query_row(
            "SELECT track_status, want_to_watch, planned_priority, completed_at,
                    last_watched_at, last_watched_season, last_watched_episode, tier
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
                ))
            },
        )
        .unwrap()
}

/// (id, watched, last_watched_at) for each file of a title, ordered by id.
pub(super) fn file_rows(db: &Database, media_id: i64) -> Vec<(i64, i64, Option<String>)> {
    let conn = db.conn.lock().unwrap();
    let mut stmt = conn
        .prepare(
            "SELECT id, watched, last_watched_at FROM media_files
             WHERE media_item_id = ?1 ORDER BY id",
        )
        .unwrap();
    let rows = stmt
        .query_map(params![media_id], |r| {
            Ok((r.get(0)?, r.get(1)?, r.get(2)?))
        })
        .unwrap()
        .collect::<Result<Vec<_>, _>>()
        .unwrap();
    rows
}

pub(super) fn test_movie_db(tag: &str) -> (Database, std::path::PathBuf) {
    let path = temp_db_path(tag);
    let db = Database::init(path.clone()).unwrap();
    {
        let conn = db.conn.lock().unwrap();
        conn.execute(
            "INSERT INTO media_items (media_type, title, added_at)
             VALUES ('movie', 'Test Movie', '2026-01-01T00:00:00Z')",
            [],
        )
        .unwrap();
        conn.execute(
            "INSERT INTO media_files (media_item_id, file_path, file_name, added_at)
             VALUES (1, 'C:/movies/movie.mp4', 'movie.mp4', '2026-01-01T00:00:00Z')",
            [],
        )
        .unwrap();
    }
    (db, path)
}

pub(super) fn entry_input(status: Option<&str>, tier: Option<&str>, body: Option<&str>) -> SaveEntryInput {
    SaveEntryInput {
        entry_id: None,
        media_item_id: 1,
        status: status.map(str::to_string),
        logged_date: Some("2026-12-22".to_string()),
        date_precision: None,
        is_rewatch: None,
        tier: tier.map(str::to_string),
        body: body.map(str::to_string),
        is_review: None,
        has_spoilers: None,
        tags: None,
    }
}

pub(super) fn w(season: i32, episode: i32, at: &str) -> (i32, i32, String) {
    (season, episode, at.to_string())
}

pub(super) fn card_triples(cards: &[ShelfCard]) -> Vec<(i64, i32, i32)> {
    cards
        .iter()
        .map(|c| (c.media_item_id, c.season_number, c.episode_number))
        .collect()
}

pub(super) fn set_progress_updated(db: &Database, media_id: i64, season: i32, episode: i32, at: &str) {
    db.conn
        .lock()
        .unwrap()
        .execute(
            "UPDATE playback_progress SET updated_at = ?1
             WHERE media_item_id = ?2 AND season_number = ?3 AND episode_number = ?4",
            params![at, media_id, season, episode],
        )
        .unwrap();
}

pub(super) fn tick_row(db: &Database, media_id: i64, season: i32, episode: i32, at: &str) {
    db.conn
        .lock()
        .unwrap()
        .execute(
            "INSERT INTO watched_episodes
                 (media_item_id, season_number, episode_number, watched_at)
             VALUES (?1, ?2, ?3, ?4)",
            params![media_id, season, episode, at],
        )
        .unwrap();
}

pub(super) fn empty_entries_query() -> EntriesQuery {
    EntriesQuery {
        media_type: None,
        entry_type: None,
        status: None,
        tier: None,
        sort_by: None,
        search: None,
    }
}

pub(super) fn empty_diary_query() -> DiaryQuery {
    DiaryQuery {
        media_type: None,
        entry_type: None,
        tier: None,
        year: None,
        month: None,
        rewatches_only: None,
        search: None,
    }
}
