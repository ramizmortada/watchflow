use super::media::{classify_mood};
use super::status::{next_completed_at, legacy_status_to_tracker, tracker_to_legacy_status, TrackStatusSource, LastWatchedRule, ApplyStatusOptions, PlaybackUndoRecord, validate_track_status, normalize_tier, restore_manual_snapshot, mark_progress_finished, restore_progress_unfinished, apply_track_status};
use super::Database;
use crate::models::*;
use rusqlite::{params, Connection, OptionalExtension};
use chrono::Utc;

impl Database {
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

        let (media_item_id, season, episode, ep_title, dur_secs, media_type, prev_watched): (
            i64,
            Option<i32>,
            Option<i32>,
            Option<String>,
            Option<i64>,
            String,
            i64,
        ) = conn
            .query_row(
                "SELECT mf.media_item_id, mf.season, mf.episode, mf.episode_title, mf.duration_secs,
                        mi.media_type, mf.watched
                 FROM media_files mf
                 JOIN media_items mi ON mi.id = mf.media_item_id
                 WHERE mf.id = ?1",
                params![file_id],
                |r| {
                    Ok((
                        r.get(0)?,
                        r.get(1)?,
                        r.get(2)?,
                        r.get(3)?,
                        r.get(4)?,
                        r.get(5)?,
                        r.get(6)?,
                    ))
                },
            )
            .map_err(|e| e.to_string())?;

        conn.execute(
            "UPDATE media_files SET watched = ?1, last_watched_at = CASE WHEN ?1 = 1 THEN ?2 ELSE last_watched_at END WHERE id = ?3",
            params![if watched { 1 } else { 0 }, now, file_id],
        )
        .map_err(|e| e.to_string())?;

        let mut newly_watched = false;
        if media_type == "tv" {
            if let (Some(s), Some(e)) = (season, episode) {
                if watched {
                    let exists: bool = conn
                        .query_row(
                            "SELECT EXISTS(SELECT 1 FROM watched_episodes
                             WHERE media_item_id = ?1 AND season_number = ?2 AND episode_number = ?3)",
                            params![media_item_id, s, e],
                            |r| r.get(0),
                        )
                        .map_err(|e| e.to_string())?;
                    if !exists {
                        let runtime_min = dur_secs.filter(|&d| d > 0).map(|d| ((d as f64) / 60.0).round() as i32);
                        conn.execute(
                            "INSERT INTO watched_episodes (media_item_id, season_number, episode_number, episode_title, runtime, watched_at)
                             VALUES (?1, ?2, ?3, ?4, ?5, ?6)",
                            params![media_item_id, s, e, ep_title, runtime_min, now],
                        )
                        .map_err(|e| e.to_string())?;
                        // Ticking this playable clears its own bookmark.
                        conn.execute(
                            "DELETE FROM playback_progress
                             WHERE media_item_id = ?1 AND season_number = ?2 AND episode_number = ?3",
                            params![media_item_id, s, e],
                        )
                        .map_err(|e| e.to_string())?;
                        newly_watched = true;
                    }
                } else {
                    conn.execute(
                        "DELETE FROM watched_episodes WHERE media_item_id = ?1 AND season_number = ?2 AND episode_number = ?3",
                        params![media_item_id, s, e],
                    )
                    .map_err(|e| e.to_string())?;
                }
            }
        } else if watched && prev_watched == 0 {
            newly_watched = true;
            // Movie files share the movie's (0, 0) bookmark.
            conn.execute(
                "DELETE FROM playback_progress
                 WHERE media_item_id = ?1 AND season_number = 0 AND episode_number = 0",
                params![media_item_id],
            )
            .map_err(|e| e.to_string())?;
        }

        if watched {
            // Recompute only when the playable was newly marked watched; a
            // rewatch changes no tracking.
            if newly_watched {
                self.recompute_media_watch_status(&conn, media_item_id, Some(&now))?;
            }
            Ok(())
        } else {
            self.recompute_media_watch_status(&conn, media_item_id, None)
        }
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

    pub(super) fn recompute_media_watch_status(
        &self,
        conn: &Connection,
        media_item_id: i64,
        watched_at: Option<&str>,
    ) -> Result<(), String> {
        let (media_type, prev_track_status, prev_want_to_watch, total_eps_meta): (
            String,
            String,
            i64,
            Option<i32>,
        ) = conn
            .query_row(
                "SELECT media_type, track_status, want_to_watch, total_episodes
                 FROM media_items WHERE id = ?1",
                params![media_item_id],
                |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?)),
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

        let now = Utc::now().to_rfc3339();
        let last_watched = if next_track_status == "none" || next_track_status == "planned" {
            LastWatchedRule::Clear
        } else {
            LastWatchedRule::SetOrKeep(watched_at)
        };
        apply_track_status(
            conn,
            media_item_id,
            &ApplyStatusOptions {
                status: next_track_status,
                source: TrackStatusSource::Recompute,
                want_to_watch: Some(next_want_to_watch),
                planned_priority: None,
                tier: None,
                episodes: &[],
                last_watched,
            },
            &now,
        )?;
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

    /// Remember the Letterboxd film page an imported title came from. Only
    /// fills a missing link, so a re-import never overwrites one the user has
    /// edited; a malformed value is ignored instead of failing the import.
    pub fn set_letterboxd_url_if_missing(&self, media_id: i64, url: &str) -> Result<(), String> {
        let Some(clean) = super::people::normalize_letterboxd_url(Some(url)).unwrap_or(None) else {
            return Ok(());
        };
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        conn.execute(
            "UPDATE media_items SET letterboxd_url = ?1
             WHERE id = ?2
               AND (letterboxd_url IS NULL OR TRIM(letterboxd_url) = '')",
            params![clean, media_id],
        )
        .map_err(|e| e.to_string())?;
        Ok(())
    }

    /// Explicit status change (status menu, bulk, command search, discover
    /// tracking). `episodes` is the show's TMDB episode list when the target
    /// status is Completed on TV; it is used to tick the missing episodes and
    /// is ignored for every other status.
    pub fn set_media_status(
        &self,
        media_id: i64,
        status: &str,
        want_to_watch_override: Option<bool>,
        planned_priority_override: Option<&str>,
        episodes: &[EpisodeSeed],
    ) -> Result<TrackStatusOutcome, String> {
        validate_track_status(status)?;
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        let now = Utc::now().to_rfc3339();
        let last_watched = match status {
            "in_progress" | "completed" => LastWatchedRule::Set(&now),
            "none" | "planned" => LastWatchedRule::Clear,
            _ => LastWatchedRule::Keep,
        };
        let (outcome, snapshot) = apply_track_status(
            &conn,
            media_id,
            &ApplyStatusOptions {
                status,
                source: TrackStatusSource::User,
                want_to_watch: want_to_watch_override,
                planned_priority: Some(planned_priority_override),
                tier: None,
                episodes,
                last_watched,
            },
            &now,
        )?;
        {
            let mut undo = self.manual_undo.lock().map_err(|e| e.to_string())?;
            undo.remove(&media_id);
            if outcome.can_undo {
                if let Some(snap) = snapshot {
                    undo.insert(media_id, snap);
                }
            }
        }
        let next_priority: Option<String> = conn
            .query_row(
                "SELECT planned_priority FROM media_items WHERE id = ?1",
                params![media_id],
                |r| r.get(0),
            )
            .optional()
            .map_err(|e| e.to_string())?
            .flatten();
        if next_priority.as_deref() == Some("up_next") {
            let _ = self.maybe_auto_notify_up_next(&conn, media_id);
        }
        Ok(outcome)
    }

    /// "Mark Completed" on the title page: the user-initiated Completed path,
    /// including TV backfill and Undo support.
    pub fn complete_title_manually(
        &self,
        media_id: i64,
        want_to_watch_override: Option<bool>,
        planned_priority_override: Option<&str>,
        episodes: &[EpisodeSeed],
    ) -> Result<TrackStatusOutcome, String> {
        self.set_media_status(
            media_id,
            "completed",
            want_to_watch_override,
            planned_priority_override,
            episodes,
        )
    }

    /// Undoes the most recent user-initiated Completed that ticked episodes:
    /// removes exactly the rows that call added and restores the previous
    /// title fields, file flags and cleared bookmarks.
    pub fn undo_manual_completion(&self, media_id: i64) -> Result<(), String> {
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        let snapshot = {
            let mut undo = self.manual_undo.lock().map_err(|e| e.to_string())?;
            undo.remove(&media_id)
        };
        let Some(snapshot) = snapshot else {
            return Ok(());
        };
        let tx = conn.unchecked_transaction().map_err(|e| e.to_string())?;
        restore_manual_snapshot(&tx, media_id, &snapshot)?;
        tx.commit().map_err(|e| e.to_string())?;
        Ok(())
    }

    /// Player completion (plan R5). Ticks the TV episode or movie file only if
    /// it was not watched before, recomputes only when something was newly
    /// marked, and always stamps `playback_progress` as finished at 0.
    #[allow(clippy::too_many_arguments)]
    pub fn complete_playable(
        &self,
        media_item_id: i64,
        season_number: i32,
        episode_number: i32,
        episode_title: Option<&str>,
        runtime: Option<i32>,
        file_id: Option<i64>,
        duration_ms: Option<i64>,
    ) -> Result<PlaybackCompletionOutcome, String> {
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        let now = Utc::now().to_rfc3339();
        let media_type: String = conn
            .query_row(
                "SELECT media_type FROM media_items WHERE id = ?1",
                params![media_item_id],
                |r| r.get(0),
            )
            .map_err(|e| e.to_string())?;

        let mut newly_watched = false;
        let mut undo_record: Option<PlaybackUndoRecord> = None;

        if media_type == "tv" {
            let exists: bool = conn
                .query_row(
                    "SELECT EXISTS(SELECT 1 FROM watched_episodes
                     WHERE media_item_id = ?1 AND season_number = ?2 AND episode_number = ?3)",
                    params![media_item_id, season_number, episode_number],
                    |r| r.get(0),
                )
                .map_err(|e| e.to_string())?;
            if !exists {
                conn.execute(
                    "INSERT INTO watched_episodes (media_item_id, season_number, episode_number, episode_title, runtime, watched_at)
                     VALUES (?1, ?2, ?3, ?4, ?5, ?6)",
                    params![
                        media_item_id,
                        season_number,
                        episode_number,
                        episode_title,
                        runtime,
                        now
                    ],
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
                newly_watched = true;
                undo_record = Some(PlaybackUndoRecord::Episode);
            }
            mark_progress_finished(
                &conn,
                media_item_id,
                season_number,
                episode_number,
                duration_ms,
                &now,
            )?;
            if newly_watched {
                self.recompute_media_watch_status(&conn, media_item_id, Some(&now))?;
            }
        } else {
            // Movie: prefer the played file; fall back to the title's first
            // indexed file. When there is none, mark the title Watched directly.
            let target_file: Option<(i64, i64, Option<String>)> = if let Some(fid) = file_id {
                conn.query_row(
                    "SELECT id, watched, last_watched_at FROM media_files
                     WHERE id = ?1 AND media_item_id = ?2",
                    params![fid, media_item_id],
                    |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
                )
                .optional()
                .map_err(|e| e.to_string())?
            } else {
                conn.query_row(
                    "SELECT id, watched, last_watched_at FROM media_files
                     WHERE media_item_id = ?1 ORDER BY id LIMIT 1",
                    params![media_item_id],
                    |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
                )
                .optional()
                .map_err(|e| e.to_string())?
            };

            if let Some((fid, watched_before, last_watched_before)) = target_file {
                if watched_before == 0 {
                    conn.execute(
                        "UPDATE media_files SET watched = 1, last_watched_at = ?1 WHERE id = ?2",
                        params![now, fid],
                    )
                    .map_err(|e| e.to_string())?;
                    newly_watched = true;
                    undo_record = Some(PlaybackUndoRecord::File {
                        file_id: fid,
                        watched_before,
                        last_watched_before,
                    });
                }
                mark_progress_finished(&conn, media_item_id, 0, 0, duration_ms, &now)?;
                if newly_watched {
                    self.recompute_media_watch_status(&conn, media_item_id, Some(&now))?;
                }
            } else {
                let current_status: String = conn
                    .query_row(
                        "SELECT track_status FROM media_items WHERE id = ?1",
                        params![media_item_id],
                        |r| r.get(0),
                    )
                    .map_err(|e| e.to_string())?;
                if current_status != "completed" {
                    let (_, snapshot) = apply_track_status(
                        &conn,
                        media_item_id,
                        &ApplyStatusOptions {
                            status: "completed",
                            source: TrackStatusSource::User,
                            want_to_watch: Some(false),
                            planned_priority: Some(None),
                            tier: None,
                            episodes: &[],
                            last_watched: LastWatchedRule::Set(&now),
                        },
                        &now,
                    )?;
                    newly_watched = true;
                    undo_record = snapshot.map(|s| PlaybackUndoRecord::Title(Box::new(s)));
                }
                mark_progress_finished(&conn, media_item_id, 0, 0, duration_ms, &now)?;
            }
        }

        let key = if media_type == "tv" {
            (media_item_id, season_number, episode_number)
        } else {
            (media_item_id, 0, 0)
        };
        {
            let mut undo = self.playback_undo.lock().map_err(|e| e.to_string())?;
            undo.remove(&key);
            if newly_watched {
                if let Some(record) = undo_record {
                    undo.insert(key, record);
                }
            }
        }
        // TV: did this newly ticked episode finish the show? Total = TMDB
        // episode count when known, else the indexed file count (same rule as
        // `recompute_media_watch_status`). Rewatching an already ticked
        // episode never counts as finishing the series.
        let series_complete = if media_type == "tv" && newly_watched {
            let (total_eps_meta, file_count, watched_count): (Option<i32>, i64, i64) = conn
                .query_row(
                    "SELECT (SELECT total_episodes FROM media_items WHERE id = ?1),
                            (SELECT COUNT(*) FROM media_files WHERE media_item_id = ?1),
                            (SELECT COUNT(*) FROM watched_episodes WHERE media_item_id = ?1)",
                    params![media_item_id],
                    |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
                )
                .map_err(|e| e.to_string())?;
            let total = total_eps_meta
                .filter(|&n| n > 0)
                .map(|n| n as i64)
                .unwrap_or(file_count);
            total > 0 && watched_count >= total
        } else {
            false
        };
        Ok(PlaybackCompletionOutcome {
            newly_watched,
            can_undo: newly_watched,
            media_type,
            series_complete,
        })
    }

    /// Undoes one playback completion that was newly watched: removes the
    /// tick / restores the file flag or completed title snapshot, recomputes
    /// when needed and turns the finished progress row back into a paused
    /// bookmark at `position_ms` (plan R5).
    pub fn undo_playback_completion(
        &self,
        media_item_id: i64,
        season_number: i32,
        episode_number: i32,
        position_ms: i64,
    ) -> Result<(), String> {
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        let now = Utc::now().to_rfc3339();
        let key = (media_item_id, season_number, episode_number);
        let record = {
            let mut undo = self.playback_undo.lock().map_err(|e| e.to_string())?;
            undo.remove(&key)
        };
        let Some(record) = record else {
            return Ok(());
        };
        let needs_recompute = !matches!(&record, PlaybackUndoRecord::Title(_));
        let tx = conn.unchecked_transaction().map_err(|e| e.to_string())?;
        match &record {
            PlaybackUndoRecord::Episode => {
                tx.execute(
                    "DELETE FROM watched_episodes
                     WHERE media_item_id = ?1 AND season_number = ?2 AND episode_number = ?3",
                    params![media_item_id, season_number, episode_number],
                )
                .map_err(|e| e.to_string())?;
                tx.execute(
                    "UPDATE media_files SET watched = 0
                     WHERE media_item_id = ?1 AND season = ?2 AND episode = ?3",
                    params![media_item_id, season_number, episode_number],
                )
                .map_err(|e| e.to_string())?;
                restore_progress_unfinished(
                    &tx,
                    media_item_id,
                    season_number,
                    episode_number,
                    position_ms,
                    &now,
                )?;
            }
            PlaybackUndoRecord::File {
                file_id,
                watched_before,
                last_watched_before,
            } => {
                tx.execute(
                    "UPDATE media_files SET watched = ?1, last_watched_at = ?2
                     WHERE id = ?3 AND media_item_id = ?4",
                    params![watched_before, last_watched_before, file_id, media_item_id],
                )
                .map_err(|e| e.to_string())?;
                restore_progress_unfinished(&tx, media_item_id, 0, 0, position_ms, &now)?;
            }
            PlaybackUndoRecord::Title(snapshot) => {
                restore_manual_snapshot(&tx, media_item_id, snapshot)?;
                restore_progress_unfinished(&tx, media_item_id, 0, 0, position_ms, &now)?;
            }
        }
        tx.commit().map_err(|e| e.to_string())?;
        if needs_recompute {
            self.recompute_media_watch_status(&conn, media_item_id, None)?;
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

    pub fn get_track_status(&self, media_id: i64) -> Result<String, String> {
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        conn.query_row(
            "SELECT track_status FROM media_items WHERE id = ?1",
            params![media_id],
            |r| r.get(0),
        )
        .map_err(|e| e.to_string())
    }

    /// Updates only the tier column, with no status side effects. Used when an
    /// explicit status was already applied in the same operation.
    pub fn set_media_tier_only(&self, media_id: i64, tier: Option<&str>) -> Result<(), String> {
        let norm_tier = normalize_tier(tier)?;
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        let now = Utc::now().to_rfc3339();
        conn.execute(
            "UPDATE media_items SET tier = ?1, updated_at = ?2, sync_dirty = 1 WHERE id = ?3",
            params![norm_tier, now, media_id],
        )
        .map_err(|e| e.to_string())?;
        Ok(())
    }

    /// Applies a tier. Assigning any tier implies Completed whenever the title
    /// is not already Completed: a TV show backfills its missing episodes from
    /// `episodes` (with Undo support), movie files become watched, and Planned
    /// state is cleared. Clearing a tier, or rating an already-Completed title,
    /// only changes the tier and never touches status, ticks or files.
    pub fn set_media_tier(
        &self,
        media_id: i64,
        tier: Option<&str>,
        episodes: &[EpisodeSeed],
    ) -> Result<TrackStatusOutcome, String> {
        let norm_tier = normalize_tier(tier)?;
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        let now = Utc::now().to_rfc3339();
        let prev_status: String = conn
            .query_row(
                "SELECT track_status FROM media_items WHERE id = ?1",
                params![media_id],
                |r| r.get(0),
            )
            .map_err(|e| e.to_string())?;
        if let (Some(tier_value), true) = (norm_tier, prev_status != "completed") {
            let (outcome, snapshot) = apply_track_status(
                &conn,
                media_id,
                &ApplyStatusOptions {
                    status: "completed",
                    source: TrackStatusSource::User,
                    want_to_watch: None,
                    planned_priority: Some(None),
                    tier: Some(tier_value),
                    episodes,
                    last_watched: LastWatchedRule::Set(&now),
                },
                &now,
            )?;
            {
                let mut undo = self.manual_undo.lock().map_err(|e| e.to_string())?;
                undo.remove(&media_id);
                if outcome.can_undo {
                    if let Some(snap) = snapshot {
                        undo.insert(media_id, snap);
                    }
                }
            }
            return Ok(outcome);
        }
        conn.execute(
            "UPDATE media_items SET tier = ?1, updated_at = ?2, sync_dirty = 1 WHERE id = ?3",
            params![norm_tier, now, media_id],
        )
        .map_err(|e| e.to_string())?;
        Ok(TrackStatusOutcome {
            previous_status: prev_status.clone(),
            status: prev_status,
            added_episodes: Vec::new(),
            can_undo: false,
        })
    }
}
