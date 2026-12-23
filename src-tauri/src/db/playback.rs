use super::Database;
use crate::models::*;
use rusqlite::{params, Connection, OptionalExtension};
use chrono::Utc;

// --- Playback progress (built-in player, plan §1.7 / §1.8) ---

/// Resume is not offered below this position.
pub const RESUME_MIN_POSITION_MS: i64 = 15_000;
/// A saved position inside the last minute of the playable counts as finished.
pub const RESUME_TAIL_MS: i64 = 60_000;
/// Playables shorter than this never count as completed from playback.
#[allow(dead_code)] // consumed by completion handling in B3/B4
pub const COMPLETION_MIN_DURATION_MS: f64 = 60_000.0;
/// Tail of the playable that counts as completed (last minute).
#[allow(dead_code)] // consumed by completion handling in B3/B4
pub const COMPLETION_TAIL_MS: f64 = 60_000.0;
/// For playables only just over the 60 s minimum, the tail is this share of
/// the duration instead of a full minute.
#[allow(dead_code)] // consumed by completion handling in B3/B4
pub const COMPLETION_TAIL_RATIO: f64 = 0.10;

/// Where a new playback session should start for `row` (plan §1.7).
///
/// `0` when there is no row, the row is finished (`finished_at` set), the saved
/// position is below 15 s, or the position lies inside the last 60 s of the
/// playable. `duration_ms` is the duration known for the playable now; when it
/// is not known, the duration saved on the row is used.
pub fn resume_position(row: Option<&PlaybackProgress>, duration_ms: Option<i64>) -> i64 {
    let Some(row) = row else {
        return 0;
    };
    if row.finished_at.is_some() {
        return 0;
    }
    if row.position_ms < RESUME_MIN_POSITION_MS {
        return 0;
    }
    let duration = duration_ms
        .filter(|d| *d > 0)
        .or_else(|| row.duration_ms.filter(|d| *d > 0));
    if let Some(duration) = duration {
        if row.position_ms > duration - RESUME_TAIL_MS {
            return 0;
        }
    }
    row.position_ms
}

/// Whether a saved position of an unfinished playable is a resumable paused
/// bookmark (same threshold as `resume_position`: >= 15 s and not inside the
/// last 60 s of the playable). Used by the home shelf and play buttons.
pub fn is_resumable_position(position_ms: i64, duration_ms: Option<i64>) -> bool {
    if position_ms < RESUME_MIN_POSITION_MS {
        return false;
    }
    match duration_ms.filter(|d| *d > 0) {
        Some(duration) => position_ms <= duration - RESUME_TAIL_MS,
        None => true,
    }
}

/// Picks the Next Episode of a show (plan 1.4) from its episode list and
/// watched ticks `(season_number, episode_number, watched_at)`.
///
/// The anchor is the ticked episode with the latest `watched_at` (ties: the
/// later one in series order; rewatches never move it because they add no
/// tick). Next is the first unticked episode after the anchor in series order,
/// falling back to the first unticked episode before it (gap filling). With
/// no ticked episode the first episode is next. `None` when the list is empty
/// or every episode is ticked (Nothing left to suggest / Completed).
pub fn pick_next_episode(
    seeds: &[EpisodeSeed],
    watched: &[(i32, i32, String)],
) -> Option<EpisodeSeed> {
    if seeds.is_empty() {
        return None;
    }
    let mut ordered: Vec<&EpisodeSeed> = seeds.iter().collect();
    ordered.sort_by_key(|s| (s.season_number, s.episode_number));
    ordered.dedup_by_key(|s| (s.season_number, s.episode_number));
    let watched_set: std::collections::HashSet<(i32, i32)> = watched
        .iter()
        .map(|(season, episode, _)| (*season, *episode))
        .collect();
    let first_unticked =
        |after: Option<(i32, i32)>, before: bool| -> Option<EpisodeSeed> {
            ordered
                .iter()
                .find(|s| {
                    let order = (s.season_number, s.episode_number);
                    let in_range = match after {
                        Some(anchor) if before => order < anchor,
                        Some(anchor) => order > anchor,
                        None => true,
                    };
                    in_range && !watched_set.contains(&order)
                })
                .map(|s| (*s).clone())
        };
    if ordered
        .iter()
        .all(|s| watched_set.contains(&(s.season_number, s.episode_number)))
    {
        return None;
    }
    let anchor = watched
        .iter()
        .max_by(|a, b| a.2.cmp(&b.2).then_with(|| (a.0, a.1).cmp(&(b.0, b.1))));
    let Some((anchor_season, anchor_episode, _)) = anchor else {
        return first_unticked(None, false);
    };
    let anchor_order = (*anchor_season, *anchor_episode);
    first_unticked(Some(anchor_order), false).or_else(|| first_unticked(Some(anchor_order), true))
}

/// Attaches the newest resumable paused bookmark to each item, plus the local
/// file that bookmark would resume (plan 1.6 / 1.9: Play buttons, episode
/// progress bars).
pub(super) fn attach_paused(conn: &Connection, items: &mut [MediaItem]) -> Result<(), String> {
    if items.is_empty() {
        return Ok(());
    }
    let mut newest: std::collections::HashMap<i64, (i32, i32, i64, Option<i64>)> =
        std::collections::HashMap::new();
    {
        let mut stmt = conn
            .prepare_cached(
                "SELECT media_item_id, season_number, episode_number, position_ms, duration_ms, finished_at
                 FROM playback_progress
                 ORDER BY updated_at DESC, rowid DESC",
            )
            .map_err(|e| e.to_string())?;
        let rows = stmt
            .query_map([], |r| {
                Ok((
                    r.get::<_, i64>(0)?,
                    r.get::<_, i32>(1)?,
                    r.get::<_, i32>(2)?,
                    r.get::<_, i64>(3)?,
                    r.get::<_, Option<i64>>(4)?,
                    r.get::<_, Option<String>>(5)?,
                ))
            })
            .map_err(|e| e.to_string())?;
        for row in rows {
            let (media_id, season, episode, position_ms, duration_ms, finished_at) =
                row.map_err(|e| e.to_string())?;
            if finished_at.is_some() || !is_resumable_position(position_ms, duration_ms) {
                continue;
            }
            newest
                .entry(media_id)
                .or_insert((season, episode, position_ms, duration_ms));
        }
    }
    for item in items.iter_mut() {
        let Some(&(season, episode, position_ms, duration_ms)) = newest.get(&item.id) else {
            continue;
        };
        let file_path: Option<String> = if item.media_type == "tv" {
            conn.query_row(
                "SELECT file_path FROM media_files
                 WHERE media_item_id = ?1 AND season = ?2 AND episode = ?3
                 ORDER BY id LIMIT 1",
                params![item.id, season, episode],
                |r| r.get(0),
            )
            .optional()
            .map_err(|e| e.to_string())?
        } else {
            item.primary_file_path.clone()
        };
        item.paused = Some(PausedPlayable {
            season_number: season,
            episode_number: episode,
            position_ms,
            duration_ms,
            file_path,
        });
    }
    Ok(())
}

/// Whether a playback observation counts as completed (rule R3): duration is
/// known and at least 60 s, and either EOF was reached or the position is in
/// the very end of the playable — its last minute (or last 10 % when the
/// playable is only a little over 60 s long). Seeking into that tail counts.
#[allow(dead_code)] // consumed by completion handling in B3/B4
pub fn is_completion(position_ms: f64, duration_ms: Option<f64>, eof: bool) -> bool {
    let Some(duration) = duration_ms.filter(|d| d.is_finite() && *d >= COMPLETION_MIN_DURATION_MS)
    else {
        return false;
    };
    if eof {
        return true;
    }
    let tail = COMPLETION_TAIL_MS.min(duration * COMPLETION_TAIL_RATIO);
    position_ms.is_finite() && position_ms >= duration - tail
}

/// Watches one playback session so completion is reported at most once (R3).
#[allow(dead_code)] // consumed by completion handling in B3/B4
#[derive(Debug, Default)]
pub struct CompletionTracker {
    completed: bool,
}

#[allow(dead_code)] // consumed by completion handling in B3/B4
impl CompletionTracker {
    /// Feeds a player observation; returns true only the first time this
    /// session reaches completion.
    pub fn observe(&mut self, position_ms: f64, duration_ms: Option<f64>, eof: bool) -> bool {
        if self.completed || !is_completion(position_ms, duration_ms, eof) {
            return false;
        }
        self.completed = true;
        true
    }

    pub fn completed(&self) -> bool {
        self.completed
    }
}

/// Resume-point table (plan §1.8), applied on every open like the rest of the
/// schema so existing databases gain it without a separate migration step.
pub(super) const PLAYBACK_PROGRESS_SQL: &str = "
CREATE TABLE IF NOT EXISTS playback_progress (
    media_item_id   INTEGER NOT NULL,
    season_number   INTEGER NOT NULL DEFAULT 0,
    episode_number  INTEGER NOT NULL DEFAULT 0,
    position_ms     INTEGER NOT NULL DEFAULT 0,
    duration_ms     INTEGER,
    watch_seconds   INTEGER NOT NULL DEFAULT 0,
    finished_at     TEXT,
    updated_at      TEXT NOT NULL,
    PRIMARY KEY (media_item_id, season_number, episode_number),
    FOREIGN KEY (media_item_id) REFERENCES media_items(id) ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS idx_playback_progress_updated ON playback_progress(updated_at DESC);
";

/// Subtitle preferences per playable (plan §1.8): the subtitle delay (C4) and
/// room for the remembered subtitle / audio track choices. Keyed by the
/// playable's file (`file_key`: lowercased video path or stream hash; see
/// `playable_file_key` in `lib.rs`). Applied on every open like the rest of
/// the schema.
pub(super) const SUBTITLE_PREFS_SQL: &str = "
CREATE TABLE IF NOT EXISTS subtitle_prefs (
    file_key     TEXT PRIMARY KEY,
    delay_ms     INTEGER NOT NULL DEFAULT 0,
    sub_track    TEXT,
    audio_track  TEXT
);
";

/// Video screenshots taken in the built-in player (D6), listed in the title
/// page's Screenshots tab. `media_item_id` is nullable so a screenshot of an
/// untracked file / stream still gets a row; deleting a title removes its rows.
pub(super) const SCREENSHOTS_SQL: &str = "
CREATE TABLE IF NOT EXISTS screenshots (
    id            INTEGER PRIMARY KEY AUTOINCREMENT,
    media_item_id INTEGER,
    file_path     TEXT NOT NULL,
    position_ms   INTEGER NOT NULL DEFAULT 0,
    created_at    TEXT NOT NULL,
    source_path   TEXT,
    season        INTEGER,
    episode       INTEGER,
    file_id       INTEGER,
    episode_title TEXT,
    runtime       INTEGER,
    FOREIGN KEY (media_item_id) REFERENCES media_items(id) ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS idx_screenshots_media ON screenshots(media_item_id, created_at DESC);
";

/// Trims a screenshot folder path and drops control characters (D6). Empty
/// means the default title folder beside the video (D8).
fn normalize_screenshot_dir(raw: &str) -> String {
    raw.chars()
        .filter(|c| !c.is_control())
        .take(1024)
        .collect::<String>()
        .trim()
        .to_string()
}

/// Largest subtitle delay accepted either way (one minute), in milliseconds.
pub const SUBTITLE_DELAY_MAX_MS: i64 = 60_000;

impl Database {
    // --- Playback progress: resume points (plan §1.8) ---

    /// Stored resume point for one playable plus the position the player should
    /// start at (`resume_position_ms`, already reduced to 0 when not resumable).
    pub fn get_playback_state(
        &self,
        media_item_id: i64,
        season_number: i32,
        episode_number: i32,
        duration_ms: Option<i64>,
    ) -> Result<PlaybackState, String> {
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        let progress = conn
            .query_row(
                "SELECT media_item_id, season_number, episode_number, position_ms, duration_ms,
                        watch_seconds, finished_at, updated_at
                 FROM playback_progress
                 WHERE media_item_id = ?1 AND season_number = ?2 AND episode_number = ?3",
                params![media_item_id, season_number, episode_number],
                |r| {
                    Ok(PlaybackProgress {
                        media_item_id: r.get(0)?,
                        season_number: r.get(1)?,
                        episode_number: r.get(2)?,
                        position_ms: r.get(3)?,
                        duration_ms: r.get(4)?,
                        watch_seconds: r.get(5)?,
                        finished_at: r.get(6)?,
                        updated_at: r.get(7)?,
                    })
                },
            )
            .optional()
            .map_err(|e| e.to_string())?;
        let resume_position_ms = resume_position(progress.as_ref(), duration_ms);
        Ok(PlaybackState {
            progress,
            resume_position_ms,
        })
    }

    /// Saves one heartbeat for a playable. Creates the row if needed, stores
    /// the new position, adds `watch_seconds` (played time since the previous
    /// save; 0 for pause/seek/close saves) to the row's total and clears
    /// `finished_at`, so the first heartbeat of a rewatch turns a finished row
    /// back into a paused bookmark (§1.7).
    pub fn save_playback_progress(
        &self,
        media_item_id: i64,
        season_number: i32,
        episode_number: i32,
        position_ms: i64,
        duration_ms: Option<i64>,
        watch_seconds: i64,
    ) -> Result<(), String> {
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        let now = Utc::now().to_rfc3339();
        conn.execute(
            "INSERT INTO playback_progress
                 (media_item_id, season_number, episode_number, position_ms, duration_ms,
                  watch_seconds, finished_at, updated_at)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, NULL, ?7)
             ON CONFLICT(media_item_id, season_number, episode_number) DO UPDATE SET
                 position_ms = excluded.position_ms,
                 duration_ms = COALESCE(excluded.duration_ms, playback_progress.duration_ms),
                 watch_seconds = playback_progress.watch_seconds + excluded.watch_seconds,
                 finished_at = NULL,
                 updated_at = excluded.updated_at",
            params![
                media_item_id,
                season_number,
                episode_number,
                position_ms.max(0),
                duration_ms.filter(|d| *d > 0),
                watch_seconds.max(0),
                now
            ],
        )
        .map_err(|e| e.to_string())?;
        Ok(())
    }

    /// Removes the resume point and its watch-time row (X on a shelf card,
    /// "Start over" in the player). Ticks and status are not touched.
    pub fn clear_playback_state(
        &self,
        media_item_id: i64,
        season_number: i32,
        episode_number: i32,
    ) -> Result<(), String> {
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        conn.execute(
            "DELETE FROM playback_progress
             WHERE media_item_id = ?1 AND season_number = ?2 AND episode_number = ?3",
            params![media_item_id, season_number, episode_number],
        )
        .map_err(|e| e.to_string())?;
        Ok(())
    }

    /// Stored subtitle delay for one playable in milliseconds (C4). 0 when
    /// nothing is stored. Clamped to ±`SUBTITLE_DELAY_MAX_MS`.
    pub fn get_subtitle_delay_ms(&self, file_key: &str) -> Result<i64, String> {
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        let delay: Option<i64> = conn
            .query_row(
                "SELECT delay_ms FROM subtitle_prefs WHERE file_key = ?1",
                params![file_key],
                |r| r.get(0),
            )
            .optional()
            .map_err(|e| e.to_string())?;
        Ok(delay
            .unwrap_or(0)
            .clamp(-SUBTITLE_DELAY_MAX_MS, SUBTITLE_DELAY_MAX_MS))
    }

    /// Saves the subtitle delay of one playable (clamped to ±60 s). A reset to
    /// 0 keeps the row so the other per-playable preferences in it survive.
    pub fn set_subtitle_delay_ms(&self, file_key: &str, delay_ms: i64) -> Result<(), String> {
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        let delay = delay_ms.clamp(-SUBTITLE_DELAY_MAX_MS, SUBTITLE_DELAY_MAX_MS);
        conn.execute(
            "INSERT INTO subtitle_prefs (file_key, delay_ms) VALUES (?1, ?2)
             ON CONFLICT(file_key) DO UPDATE SET delay_ms = excluded.delay_ms",
            params![file_key, delay],
        )
        .map_err(|e| e.to_string())?;
        Ok(())
    }

    /// Built-in player preferences (D4): volume, speed, fullscreen. Missing
    /// keys fall back to the defaults (80, 1.0, windowed).
    pub fn get_player_prefs(&self) -> Result<crate::models::PlayerPrefs, String> {
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        let read = |key: &str| -> Result<Option<String>, String> {
            conn.query_row(
                "SELECT value FROM settings WHERE key = ?1",
                params![key],
                |row| row.get::<_, String>(0),
            )
            .optional()
            .map_err(|e| e.to_string())
        };
        let mut prefs = crate::models::PlayerPrefs::default();
        if let Some(value) = read("player_volume")?.and_then(|v| v.trim().parse::<u8>().ok()) {
            prefs.volume = value;
        }
        if let Some(value) = read("player_speed")?.and_then(|v| v.trim().parse::<f64>().ok()) {
            prefs.speed = value;
        }
        if let Some(value) = read("player_fullscreen")? {
            prefs.fullscreen = value.trim() == "true";
        }
        prefs.sanitize();
        Ok(prefs)
    }

    /// Saves the built-in player preferences, clamped to sane ranges.
    pub fn set_player_prefs(&self, prefs: &crate::models::PlayerPrefs) -> Result<(), String> {
        let mut clean = prefs.clone();
        clean.sanitize();
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        for (key, value) in [
            ("player_volume", clean.volume.to_string()),
            ("player_speed", format!("{:.2}", clean.speed)),
            (
                "player_fullscreen",
                if clean.fullscreen { "true" } else { "false" }.to_string(),
            ),
        ] {
            conn.execute(
                "INSERT INTO settings (key, value) VALUES (?1, ?2)
                 ON CONFLICT(key) DO UPDATE SET value = excluded.value",
                params![key, value],
            )
            .map_err(|e| e.to_string())?;
        }
        Ok(())
    }

    /// Last-used audio and subtitle track signatures of one playable (D4).
    /// Empty fields mean "never chosen" for that kind.
    pub fn get_track_prefs(&self, file_key: &str) -> Result<crate::models::TrackPrefs, String> {
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        let row: Option<(Option<String>, Option<String>)> = conn
            .query_row(
                "SELECT sub_track, audio_track FROM subtitle_prefs WHERE file_key = ?1",
                params![file_key],
                |r| Ok((r.get(0)?, r.get(1)?)),
            )
            .optional()
            .map_err(|e| e.to_string())?;
        let clean = |value: Option<String>| {
            value
                .map(|v| v.trim().to_string())
                .filter(|v| !v.is_empty())
        };
        let (sub_track, audio_track) = match row {
            Some((sub, audio)) => (clean(sub), clean(audio)),
            None => (None, None),
        };
        Ok(crate::models::TrackPrefs {
            audio_track,
            sub_track,
        })
    }

    /// Remembers one track choice (`kind` = "audio" | "sub") for a playable
    /// (D4). The subtitle delay in the same row is preserved; a new row starts
    /// at delay 0.
    pub fn set_track_pref(
        &self,
        file_key: &str,
        kind: &str,
        value: Option<&str>,
    ) -> Result<(), String> {
        let column = match kind {
            "audio" => "audio_track",
            "sub" => "sub_track",
            _ => return Err(format!("Unknown track preference: {}", kind)),
        };
        let clean: Option<String> = value
            .map(|v| {
                v.chars()
                    .filter(|c| !c.is_control())
                    .take(200)
                    .collect::<String>()
                    .trim()
                    .to_string()
            })
            .filter(|v| !v.is_empty());
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        let sql = format!(
            "INSERT INTO subtitle_prefs (file_key, delay_ms, {col}) VALUES (?1, 0, ?2)
             ON CONFLICT(file_key) DO UPDATE SET {col} = excluded.{col}",
            col = column
        );
        conn.execute(&sql, params![file_key, clean])
            .map_err(|e| e.to_string())?;
        Ok(())
    }

    /// Records a video screenshot taken in the built-in player (D6).
    /// `media_item_id` is `None` for untracked files / streams. `source_path`
    /// and `playback` let the Screenshots tab reopen the video at the capture
    /// time (D8); both are optional for older captures.
    pub fn add_screenshot(
        &self,
        media_item_id: Option<i64>,
        file_path: &str,
        position_ms: i64,
        source_path: Option<&str>,
        playback: Option<&crate::models::PlaybackMeta>,
    ) -> Result<ScreenshotRecord, String> {
        let path = file_path.trim().to_string();
        if path.is_empty() {
            return Err("Screenshot path is empty.".to_string());
        }
        let source = source_path
            .map(str::trim)
            .filter(|p| !p.is_empty())
            .map(str::to_string);
        let season = playback.and_then(|m| m.season);
        let episode = playback.and_then(|m| m.episode);
        let file_id = playback.and_then(|m| m.file_id);
        let episode_title = playback.and_then(|m| m.episode_title.clone());
        let runtime = playback.and_then(|m| m.runtime);
        let created_at = Utc::now().to_rfc3339();
        let position_ms = position_ms.max(0);
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        conn.execute(
            "INSERT INTO screenshots
                (media_item_id, file_path, position_ms, created_at, source_path, season,
                 episode, file_id, episode_title, runtime)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10)",
            params![
                media_item_id,
                path,
                position_ms,
                created_at,
                source,
                season,
                episode,
                file_id,
                episode_title,
                runtime
            ],
        )
        .map_err(|e| e.to_string())?;
        Ok(ScreenshotRecord {
            id: conn.last_insert_rowid(),
            media_item_id,
            file_path: path,
            position_ms,
            created_at,
            source_path: source,
            season,
            episode,
            file_id,
            episode_title,
            runtime,
        })
    }

    /// Screenshots linked to one title (D6), newest first.
    pub fn list_screenshots(&self, media_item_id: i64) -> Result<Vec<ScreenshotRecord>, String> {
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        let mut stmt = conn
            .prepare(
                "SELECT id, media_item_id, file_path, position_ms, created_at,
                        source_path, season, episode, file_id, episode_title, runtime
                 FROM screenshots WHERE media_item_id = ?1
                 ORDER BY created_at DESC, id DESC",
            )
            .map_err(|e| e.to_string())?;
        let rows = stmt
            .query_map(params![media_item_id], |r| {
                Ok(ScreenshotRecord {
                    id: r.get(0)?,
                    media_item_id: r.get(1)?,
                    file_path: r.get(2)?,
                    position_ms: r.get(3)?,
                    created_at: r.get(4)?,
                    source_path: r.get(5)?,
                    season: r.get(6)?,
                    episode: r.get(7)?,
                    file_id: r.get(8)?,
                    episode_title: r.get(9)?,
                    runtime: r.get(10)?,
                })
            })
            .map_err(|e| e.to_string())?;
        rows.collect::<Result<Vec<_>, _>>().map_err(|e| e.to_string())
    }

    /// Title of one media item, used to find its `<Title> Screenshots` folder
    /// when a screenshot file was moved on disk (D8 follow-up).
    pub fn get_media_title(&self, media_id: i64) -> Result<Option<String>, String> {
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        conn.query_row(
            "SELECT title FROM media_items WHERE id = ?1",
            params![media_id],
            |row| row.get::<_, String>(0),
        )
        .optional()
        .map_err(|e| e.to_string())
    }

    /// Points a screenshot record at the file's new location after the user
    /// moved it on disk, so the title page keeps listing it (D8 follow-up).
    pub fn update_screenshot_path(&self, id: i64, file_path: &str) -> Result<(), String> {
        let path = file_path.trim();
        if path.is_empty() {
            return Err("Screenshot path is empty.".to_string());
        }
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        conn.execute(
            "UPDATE screenshots SET file_path = ?1 WHERE id = ?2",
            params![path, id],
        )
        .map_err(|e| e.to_string())?;
        Ok(())
    }

    /// Specific screenshot rows by id (used when deleting selected captures).
    pub fn get_screenshots_by_ids(&self, ids: &[i64]) -> Result<Vec<ScreenshotRecord>, String> {
        if ids.is_empty() {
            return Ok(Vec::new());
        }
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        let mut stmt = conn
            .prepare(
                "SELECT id, media_item_id, file_path, position_ms, created_at,
                        source_path, season, episode, file_id, episode_title, runtime
                 FROM screenshots WHERE id = ?1",
            )
            .map_err(|e| e.to_string())?;
        let mut rows = Vec::new();
        for id in ids {
            let found = stmt
                .query_row(params![id], |r| {
                    Ok(ScreenshotRecord {
                        id: r.get(0)?,
                        media_item_id: r.get(1)?,
                        file_path: r.get(2)?,
                        position_ms: r.get(3)?,
                        created_at: r.get(4)?,
                        source_path: r.get(5)?,
                        season: r.get(6)?,
                        episode: r.get(7)?,
                        file_id: r.get(8)?,
                        episode_title: r.get(9)?,
                        runtime: r.get(10)?,
                    })
                })
                .optional()
                .map_err(|e| e.to_string())?;
            if let Some(row) = found {
                rows.push(row);
            }
        }
        Ok(rows)
    }

    /// Removes screenshot rows by id; returns how many rows were deleted.
    pub fn delete_screenshot_rows(&self, ids: &[i64]) -> Result<usize, String> {
        if ids.is_empty() {
            return Ok(0);
        }
        let mut conn = self.conn.lock().map_err(|e| e.to_string())?;
        let tx = conn.transaction().map_err(|e| e.to_string())?;
        let mut removed = 0usize;
        for id in ids {
            removed += tx
                .execute("DELETE FROM screenshots WHERE id = ?1", params![id])
                .map_err(|e| e.to_string())?;
        }
        tx.commit().map_err(|e| e.to_string())?;
        Ok(removed)
    }

    /// Folder where screenshots are saved (D6). Empty = the default title
    /// folder beside the video (D8).
    pub fn get_screenshot_dir(&self) -> Result<String, String> {
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        let stored: Option<String> = conn
            .query_row(
                "SELECT value FROM settings WHERE key = 'screenshot_dir'",
                [],
                |row| row.get::<_, String>(0),
            )
            .optional()
            .map_err(|e| e.to_string())?;
        Ok(normalize_screenshot_dir(stored.as_deref().unwrap_or("")))
    }

    /// Saves the screenshot folder; blank resets it to the default title
    /// folder beside the video. Returns the stored (trimmed, control-stripped) value.
    pub fn set_screenshot_dir(&self, dir: &str) -> Result<String, String> {
        let clean = normalize_screenshot_dir(dir);
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        conn.execute(
            "INSERT INTO settings (key, value) VALUES ('screenshot_dir', ?1)
             ON CONFLICT(key) DO UPDATE SET value = excluded.value",
            params![clean],
        )
        .map_err(|e| e.to_string())?;
        Ok(clean)
    }

    /// Last on-screen position of the mini player window (D7), in physical
    /// pixels. `None` until the mini player has been used and left once.
    pub fn get_mini_position(&self) -> Result<Option<(i32, i32)>, String> {
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        let stored: Option<String> = conn
            .query_row(
                "SELECT value FROM settings WHERE key = 'player_mini_pos'",
                [],
                |row| row.get::<_, String>(0),
            )
            .optional()
            .map_err(|e| e.to_string())?;
        let Some(raw) = stored else {
            return Ok(None);
        };
        let mut parts = raw.split(',');
        let parsed = parts
            .next()
            .and_then(|x| x.trim().parse::<i32>().ok())
            .zip(parts.next().and_then(|y| y.trim().parse::<i32>().ok()));
        Ok(parsed)
    }

    /// Remembers the mini player window position (D7). Out-of-range values are
    /// ignored rather than stored.
    pub fn set_mini_position(&self, x: i32, y: i32) -> Result<(), String> {
        if !(-100_000..=100_000).contains(&x) || !(-100_000..=100_000).contains(&y) {
            return Ok(());
        }
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        conn.execute(
            "INSERT INTO settings (key, value) VALUES ('player_mini_pos', ?1)
             ON CONFLICT(key) DO UPDATE SET value = excluded.value",
            params![format!("{},{}", x, y)],
        )
        .map_err(|e| e.to_string())?;
        Ok(())
    }
}
