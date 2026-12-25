use crate::models::*;
use rusqlite::{params, Connection, OptionalExtension};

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

/// True when a row carries any user tracking signal (status, want-to-watch,
/// favorite, or tier). Rows without one only exist to keep diary entries, list
/// membership, posters and metadata linked; the Library hides them.
pub fn is_tracked_row(
    track_status: &str,
    want_to_watch: bool,
    is_favorite: bool,
    tier: Option<&str>,
) -> bool {
    track_status != "none"
        || want_to_watch
        || is_favorite
        || tier.map(|t| !t.trim().is_empty()).unwrap_or(false)
}

pub fn is_derived_untracked(
    file_count: i64,
    track_status: &str,
    want_to_watch: bool,
    is_favorite: bool,
    tier: Option<&str>,
) -> bool {
    file_count > 0 && !is_tracked_row(track_status, want_to_watch, is_favorite, tier)
}

/// Which path asked for a status change. Only `User` paths (status menu, bulk,
/// command search, entry sync, manual completion) backfill missing TV episodes
/// when the target is Completed; recompute must leave ticks alone.
#[derive(Clone, Copy, PartialEq, Eq)]
pub(super) enum TrackStatusSource {
    User,
    Recompute,
}

/// How `apply_track_status` should set `media_items.last_watched_at`.
pub(super) enum LastWatchedRule<'a> {
    /// Set it to this timestamp.
    Set(&'a str),
    /// Clear it (Planned / Untracked).
    Clear,
    /// Leave the stored value alone (On Hold / Dropped).
    Keep,
    /// Use the given timestamp when there is one, else keep the stored value.
    SetOrKeep(Option<&'a str>),
}

pub(super) struct ApplyStatusOptions<'a> {
    pub(super) status: &'a str,
    pub(super) source: TrackStatusSource,
    /// Explicit want-to-watch override (None = existing per-status default).
    pub(super) want_to_watch: Option<bool>,
    /// `Some(override)` applies the status-menu priority rules (override when
    /// the title is planned, else clear); `None` leaves the priority untouched.
    pub(super) planned_priority: Option<Option<&'a str>>,
    /// Optional tier to apply with `COALESCE` (entry sync).
    pub(super) tier: Option<&'a str>,
    /// TMDB episodes used for a user-initiated Completed backfill on TV.
    pub(super) episodes: &'a [EpisodeSeed],
    pub(super) last_watched: LastWatchedRule<'a>,
}

/// Everything needed to undo one user-initiated Completed exactly: title
/// fields, per-file watched flags, bookmarks cleared by the backfill and the
/// episode rows that call inserted.
#[derive(Clone)]
struct ManualItemSnapshot {
    track_status: String,
    watch_status: String,
    want_to_watch: i64,
    planned_priority: Option<String>,
    tier: Option<String>,
    completed_at: Option<String>,
    last_watched_at: Option<String>,
    last_watched_season: Option<i32>,
    last_watched_episode: Option<i32>,
    updated_at: Option<String>,
}

#[derive(Clone)]
struct ManualFileSnapshot {
    id: i64,
    watched: i64,
    last_watched_at: Option<String>,
}

#[derive(Clone)]
pub(super) struct ManualCompletionSnapshot {
    item: ManualItemSnapshot,
    files: Vec<ManualFileSnapshot>,
    deleted_bookmarks: Vec<PlaybackProgress>,
    added_episodes: Vec<AddedEpisode>,
}

/// What `undo_playback_completion` needs for the most recent newly-watched
/// completion of one playable.
pub(super) enum PlaybackUndoRecord {
    /// A newly ticked TV episode: delete the tick, clear the file flag, recompute.
    Episode,
    /// A movie file that was not watched before: restore its watched state.
    File {
        file_id: i64,
        watched_before: i64,
        last_watched_before: Option<String>,
    },
    /// A movie without an indexed file whose title status was set to Completed.
    Title(Box<ManualCompletionSnapshot>),
}

pub(crate) fn validate_track_status(status: &str) -> Result<(), String> {
    if matches!(
        status,
        "none" | "in_progress" | "planned" | "completed" | "on_hold" | "dropped"
    ) {
        Ok(())
    } else {
        Err(format!("Invalid track_status: {}", status))
    }
}

/// Validates and normalizes a tier: `None` / blank clears the tier, otherwise
/// it must be one of the five tiers.
pub(super) fn normalize_tier(tier: Option<&str>) -> Result<Option<&str>, String> {
    let Some(raw) = tier.map(str::trim).filter(|s| !s.is_empty()) else {
        return Ok(None);
    };
    match raw {
        "favorite" | "loved" | "liked" | "mixed" | "disliked" => Ok(Some(raw)),
        _ => Err("Invalid tier".to_string()),
    }
}

pub(crate) fn validate_tier(tier: Option<&str>) -> Result<(), String> {
    normalize_tier(tier).map(|_| ())
}

fn capture_manual_snapshot(
    conn: &Connection,
    media_id: i64,
) -> Result<ManualCompletionSnapshot, String> {
    let item = conn
        .query_row(
            "SELECT track_status, watch_status, want_to_watch, planned_priority, tier,
                    completed_at, last_watched_at, last_watched_season, last_watched_episode,
                    updated_at
             FROM media_items WHERE id = ?1",
            params![media_id],
            |r| {
                Ok(ManualItemSnapshot {
                    track_status: r.get(0)?,
                    watch_status: r.get(1)?,
                    want_to_watch: r.get(2)?,
                    planned_priority: r.get(3)?,
                    tier: r.get(4)?,
                    completed_at: r.get(5)?,
                    last_watched_at: r.get(6)?,
                    last_watched_season: r.get(7)?,
                    last_watched_episode: r.get(8)?,
                    updated_at: r.get(9)?,
                })
            },
        )
        .map_err(|e| e.to_string())?;
    let mut stmt = conn
        .prepare("SELECT id, watched, last_watched_at FROM media_files WHERE media_item_id = ?1 ORDER BY id")
        .map_err(|e| e.to_string())?;
    let files = stmt
        .query_map(params![media_id], |r| {
            Ok(ManualFileSnapshot {
                id: r.get(0)?,
                watched: r.get(1)?,
                last_watched_at: r.get(2)?,
            })
        })
        .map_err(|e| e.to_string())?
        .collect::<Result<Vec<_>, _>>()
        .map_err(|e| e.to_string())?;
    Ok(ManualCompletionSnapshot {
        item,
        files,
        deleted_bookmarks: Vec::new(),
        added_episodes: Vec::new(),
    })
}

pub(super) fn restore_manual_snapshot(
    conn: &Connection,
    media_id: i64,
    snapshot: &ManualCompletionSnapshot,
) -> Result<(), String> {
    for ep in &snapshot.added_episodes {
        conn.execute(
            "DELETE FROM watched_episodes
             WHERE media_item_id = ?1 AND season_number = ?2 AND episode_number = ?3",
            params![media_id, ep.season_number, ep.episode_number],
        )
        .map_err(|e| e.to_string())?;
    }
    for file in &snapshot.files {
        conn.execute(
            "UPDATE media_files SET watched = ?1, last_watched_at = ?2
             WHERE id = ?3 AND media_item_id = ?4",
            params![file.watched, file.last_watched_at, file.id, media_id],
        )
        .map_err(|e| e.to_string())?;
    }
    let item = &snapshot.item;
    conn.execute(
        "UPDATE media_items
         SET track_status = ?1,
             watch_status = ?2,
             want_to_watch = ?3,
             planned_priority = ?4,
             tier = ?5,
             completed_at = ?6,
             last_watched_at = ?7,
             last_watched_season = ?8,
             last_watched_episode = ?9,
             updated_at = ?10,
             sync_dirty = 1
         WHERE id = ?11",
        params![
            item.track_status,
            item.watch_status,
            item.want_to_watch,
            item.planned_priority,
            item.tier,
            item.completed_at,
            item.last_watched_at,
            item.last_watched_season,
            item.last_watched_episode,
            item.updated_at,
            media_id
        ],
    )
    .map_err(|e| e.to_string())?;
    for bookmark in &snapshot.deleted_bookmarks {
        conn.execute(
            "INSERT OR REPLACE INTO playback_progress
                 (media_item_id, season_number, episode_number, position_ms, duration_ms,
                  watch_seconds, finished_at, updated_at)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8)",
            params![
                bookmark.media_item_id,
                bookmark.season_number,
                bookmark.episode_number,
                bookmark.position_ms,
                bookmark.duration_ms,
                bookmark.watch_seconds,
                bookmark.finished_at,
                bookmark.updated_at
            ],
        )
        .map_err(|e| e.to_string())?;
    }
    Ok(())
}

/// Stamps a playback_progress row as finished at position 0 (player
/// completion). Keeps accumulated watch time and the known duration.
pub(super) fn mark_progress_finished(
    conn: &Connection,
    media_item_id: i64,
    season_number: i32,
    episode_number: i32,
    duration_ms: Option<i64>,
    now: &str,
) -> Result<(), String> {
    conn.execute(
        "INSERT INTO playback_progress
             (media_item_id, season_number, episode_number, position_ms, duration_ms,
              watch_seconds, finished_at, updated_at)
         VALUES (?1, ?2, ?3, 0, ?4, 0, ?5, ?5)
         ON CONFLICT(media_item_id, season_number, episode_number) DO UPDATE SET
             position_ms = 0,
             duration_ms = COALESCE(excluded.duration_ms, playback_progress.duration_ms),
             finished_at = excluded.finished_at,
             updated_at = excluded.updated_at",
        params![
            media_item_id,
            season_number,
            episode_number,
            duration_ms.filter(|d| *d > 0),
            now
        ],
    )
    .map_err(|e| e.to_string())?;
    Ok(())
}

/// Turns a finished playback_progress row back into a paused bookmark when
/// Undo is pressed in the player. Creates the row if it was removed meanwhile.
pub(super) fn restore_progress_unfinished(
    conn: &Connection,
    media_item_id: i64,
    season_number: i32,
    episode_number: i32,
    position_ms: i64,
    now: &str,
) -> Result<(), String> {
    let position = position_ms.max(0);
    let changed = conn
        .execute(
            "UPDATE playback_progress
             SET finished_at = NULL, position_ms = ?4, updated_at = ?5
             WHERE media_item_id = ?1 AND season_number = ?2 AND episode_number = ?3",
            params![
                media_item_id,
                season_number,
                episode_number,
                position,
                now
            ],
        )
        .map_err(|e| e.to_string())?;
    if changed == 0 {
        conn.execute(
            "INSERT INTO playback_progress
                 (media_item_id, season_number, episode_number, position_ms, duration_ms,
                  watch_seconds, finished_at, updated_at)
             VALUES (?1, ?2, ?3, ?4, NULL, 0, NULL, ?5)",
            params![
                media_item_id,
                season_number,
                episode_number,
                position,
                now
            ],
        )
        .map_err(|e| e.to_string())?;
    }
    Ok(())
}

/// One status-transition helper (plan §1.2.1). Every change of
/// `track_status` — explicit status changes, entry sync, recompute and
/// playback completion — goes through here, so the fixed side effects live in
/// one place:
/// - Completed by the user: TV backfills every missing episode from `episodes`
///   (clearing only the bookmarks of the episodes just ticked); movie files
///   become watched. Recomputed Completed never changes ticks.
/// - Planned / Untracked: TV tick rows and `last_watched_season/episode` are
///   cleared and files become unwatched. Bookmarks stay.
/// - Active / On Hold / Dropped: ticks, files and bookmarks are unchanged.
///
/// Returns the outcome plus (for a user-initiated Completed) the snapshot
/// needed by the undo paths.
pub(super) fn apply_track_status(
    conn: &Connection,
    media_id: i64,
    opts: &ApplyStatusOptions<'_>,
    now: &str,
) -> Result<(TrackStatusOutcome, Option<ManualCompletionSnapshot>), String> {
    validate_track_status(opts.status)?;
    let status = opts.status;
    let (
        media_type,
        prev_status,
        prev_want,
        prev_priority,
        prev_completed,
        prev_last_watched,
        prev_last_season,
        prev_last_episode,
    ): (
        String,
        String,
        i64,
        Option<String>,
        Option<String>,
        Option<String>,
        Option<i32>,
        Option<i32>,
    ) = conn
        .query_row(
            "SELECT media_type, track_status, want_to_watch, planned_priority, completed_at,
                    last_watched_at, last_watched_season, last_watched_episode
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
        .map_err(|e| e.to_string())?;

    let mut snapshot = if opts.source == TrackStatusSource::User && status == "completed" {
        Some(capture_manual_snapshot(conn, media_id)?)
    } else {
        None
    };

    let prev_want_bool = prev_want != 0;
    let next_want = match opts.want_to_watch {
        Some(v) => v,
        None => {
            if status == "completed" {
                false
            } else if status == "planned" {
                true
            } else {
                prev_want_bool
            }
        }
    };
    let is_planned = status == "planned" || next_want;
    let next_priority: Option<String> = match opts.planned_priority {
        Some(override_priority) => {
            if is_planned {
                match override_priority {
                    Some(p @ ("up_next" | "high" | "normal")) => Some(p.to_string()),
                    _ => prev_priority.clone(),
                }
            } else {
                None
            }
        }
        None => prev_priority.clone(),
    };
    let next_completed = next_completed_at(&prev_status, status, prev_completed.as_deref(), now);
    let legacy_status = tracker_to_legacy_status(status, next_want);
    let next_last_watched: Option<String> = match opts.last_watched {
        LastWatchedRule::Set(ts) => Some(ts.to_string()),
        LastWatchedRule::Clear => None,
        LastWatchedRule::Keep => prev_last_watched.clone(),
        LastWatchedRule::SetOrKeep(ts) => {
            ts.map(|s| s.to_string()).or_else(|| prev_last_watched.clone())
        }
    };

    conn.execute(
        "UPDATE media_items
         SET track_status = ?1,
             want_to_watch = ?2,
             planned_priority = ?3,
             watch_status = ?4,
             completed_at = ?5,
             last_watched_at = ?6,
             last_watched_season = ?7,
             last_watched_episode = ?8,
             updated_at = ?9,
             sync_dirty = 1,
             tier = COALESCE(?10, tier)
         WHERE id = ?11",
        params![
            status,
            if next_want { 1 } else { 0 },
            next_priority,
            legacy_status,
            next_completed,
            next_last_watched,
            prev_last_season,
            prev_last_episode,
            now,
            opts.tier,
            media_id
        ],
    )
    .map_err(|e| e.to_string())?;

    let mut added_episodes: Vec<AddedEpisode> = Vec::new();
    if status == "completed" {
        if opts.source == TrackStatusSource::User {
            if media_type == "tv" && !opts.episodes.is_empty() {
                let mut last_added: Option<(i32, i32)> = None;
                let mut cleared_bookmarks: Vec<PlaybackProgress> = Vec::new();
                for ep in opts.episodes {
                    let exists: bool = conn
                        .query_row(
                            "SELECT EXISTS(SELECT 1 FROM watched_episodes
                             WHERE media_item_id = ?1 AND season_number = ?2 AND episode_number = ?3)",
                            params![media_id, ep.season_number, ep.episode_number],
                            |r| r.get(0),
                        )
                        .map_err(|e| e.to_string())?;
                    if exists {
                        continue;
                    }
                    let changed = conn
                        .execute(
                            "INSERT OR IGNORE INTO watched_episodes
                                (media_item_id, season_number, episode_number, episode_title, runtime, watched_at)
                             VALUES (?1, ?2, ?3, ?4, ?5, ?6)",
                            params![
                                media_id,
                                ep.season_number,
                                ep.episode_number,
                                ep.episode_title,
                                ep.runtime,
                                now
                            ],
                        )
                        .map_err(|e| e.to_string())?;
                    if changed == 0 {
                        continue;
                    }
                    added_episodes.push(AddedEpisode {
                        season_number: ep.season_number,
                        episode_number: ep.episode_number,
                    });
                    let pair = (ep.season_number, ep.episode_number);
                    if last_added.map(|p| pair > p).unwrap_or(true) {
                        last_added = Some(pair);
                    }
                    // A playable that just got ticked loses its own bookmark;
                    // bookmarks on already-ticked episodes were never touched.
                    let bookmark: Option<PlaybackProgress> = conn
                        .query_row(
                            "SELECT media_item_id, season_number, episode_number, position_ms,
                                    duration_ms, watch_seconds, finished_at, updated_at
                             FROM playback_progress
                             WHERE media_item_id = ?1 AND season_number = ?2 AND episode_number = ?3",
                            params![media_id, ep.season_number, ep.episode_number],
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
                    if let Some(row) = bookmark {
                        cleared_bookmarks.push(row);
                        conn.execute(
                            "DELETE FROM playback_progress
                             WHERE media_item_id = ?1 AND season_number = ?2 AND episode_number = ?3",
                            params![media_id, ep.season_number, ep.episode_number],
                        )
                        .map_err(|e| e.to_string())?;
                    }
                }
                if let Some((season_number, episode_number)) = last_added {
                    conn.execute(
                        "UPDATE media_items SET last_watched_season = ?1, last_watched_episode = ?2 WHERE id = ?3",
                        params![season_number, episode_number, media_id],
                    )
                    .map_err(|e| e.to_string())?;
                }
                if let Some(snap) = snapshot.as_mut() {
                    snap.deleted_bookmarks = cleared_bookmarks;
                }
            }
            // Existing rule: marking Completed marks the title's files watched.
            conn.execute(
                "UPDATE media_files SET watched = 1 WHERE media_item_id = ?1",
                params![media_id],
            )
            .map_err(|e| e.to_string())?;
        }
    } else if status == "none" || status == "planned" {
        if media_type == "tv" {
            conn.execute(
                "DELETE FROM watched_episodes WHERE media_item_id = ?1",
                params![media_id],
            )
            .map_err(|e| e.to_string())?;
            conn.execute(
                "UPDATE media_items SET last_watched_season = NULL, last_watched_episode = NULL WHERE id = ?1",
                params![media_id],
            )
            .map_err(|e| e.to_string())?;
        }
        conn.execute(
            "UPDATE media_files SET watched = 0, last_watched_at = NULL WHERE media_item_id = ?1",
            params![media_id],
        )
        .map_err(|e| e.to_string())?;
    }

    if let Some(snap) = snapshot.as_mut() {
        snap.added_episodes = added_episodes.clone();
    }
    let outcome = TrackStatusOutcome {
        previous_status: prev_status,
        status: status.to_string(),
        can_undo: !added_episodes.is_empty(),
        added_episodes,
    };
    Ok((outcome, snapshot))
}
