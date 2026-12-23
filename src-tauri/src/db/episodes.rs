use super::media::{prune_untracked_orphans};
use super::playback::{is_resumable_position, pick_next_episode};
use super::Database;
use crate::models::*;
use rusqlite::{params, OptionalExtension};
use chrono::Utc;

impl Database {
    /// X on a home-shelf card: clears only that playable's bookmark (the same
    /// as "Start over" in the player). Ticks and title status are untouched.
    pub fn dismiss_bookmark(
        &self,
        media_item_id: i64,
        season_number: i32,
        episode_number: i32,
    ) -> Result<(), String> {
        self.clear_playback_state(media_item_id, season_number, episode_number)
    }

    /// Resumable paused bookmarks of one title, newest activity first. Drives
    /// episode progress bars and play-button labels on the title page.
    pub fn list_title_bookmarks(
        &self,
        media_item_id: i64,
    ) -> Result<Vec<PlaybackProgress>, String> {
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        let mut stmt = conn
            .prepare_cached(
                "SELECT media_item_id, season_number, episode_number, position_ms, duration_ms,
                        watch_seconds, finished_at, updated_at
                 FROM playback_progress
                 WHERE media_item_id = ?1 AND finished_at IS NULL
                 ORDER BY updated_at DESC, rowid DESC",
            )
            .map_err(|e| e.to_string())?;
        let rows = stmt
            .query_map(params![media_item_id], |r| {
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
            })
            .map_err(|e| e.to_string())?;
        let mut out = Vec::new();
        for r in rows {
            let row = r.map_err(|e| e.to_string())?;
            if is_resumable_position(row.position_ms, row.duration_ms) {
                out.push(row);
            }
        }
        Ok(out)
    }

    /// Paused cards for the home shelf split into `(continue_watching,
    /// continue_rewatching)` by the title's current status: Completed titles
    /// go to Continue Rewatching, every other status to Continue Watching
    /// (plan 1.6). A status change therefore only moves a card between the
    /// two; it never hides or deletes it. Newest activity first, 12 per
    /// section. Rows that are finished or not resumable (< 15 s, inside the
    /// last minute) are not cards.
    pub fn list_home_shelf_paused(
        &self,
    ) -> Result<(Vec<ShelfCard>, Vec<ShelfCard>), String> {
        const SECTION_LIMIT: usize = 12;
        struct RawCard {
            card: ShelfCard,
            finished: Option<String>,
            completed: bool,
        }
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        let mut watching: Vec<ShelfCard> = Vec::new();
        let mut rewatching: Vec<ShelfCard> = Vec::new();
        {
            let mut stmt = conn
                .prepare_cached(
                    "SELECT p.media_item_id, p.season_number, p.episode_number, p.position_ms,
                            p.duration_ms, p.finished_at, p.updated_at,
                            mi.media_type, mi.title, mi.year, mi.poster_local_path,
                            mi.backdrop_local_path, mi.track_status
                     FROM playback_progress p
                     JOIN media_items mi ON mi.id = p.media_item_id
                     ORDER BY p.updated_at DESC, p.rowid DESC",
                )
                .map_err(|e| e.to_string())?;
            let rows = stmt
                .query_map([], |r| {
                    Ok(RawCard {
                        card: ShelfCard {
                            media_item_id: r.get(0)?,
                            season_number: r.get(1)?,
                            episode_number: r.get(2)?,
                            position_ms: r.get(3)?,
                            duration_ms: r.get(4)?,
                            episode_title: None,
                            updated_at: r.get(6)?,
                            media_type: r.get(7)?,
                            title: r.get(8)?,
                            year: r.get(9)?,
                            poster_local_path: r.get(10)?,
                            backdrop_local_path: r.get(11)?,
                            file_id: None,
                            file_path: None,
                        },
                        finished: r.get(5)?,
                        completed: r.get::<_, String>(12)? == "completed",
                    })
                })
                .map_err(|e| e.to_string())?;
            for row in rows {
                let raw = row.map_err(|e| e.to_string())?;
                if raw.finished.is_some()
                    || !is_resumable_position(raw.card.position_ms, raw.card.duration_ms)
                {
                    continue;
                }
                let target = if raw.completed {
                    &mut rewatching
                } else {
                    &mut watching
                };
                if target.len() < SECTION_LIMIT {
                    target.push(raw.card);
                }
                if watching.len() >= SECTION_LIMIT && rewatching.len() >= SECTION_LIMIT {
                    break;
                }
            }
        }
        for cards in [&mut watching, &mut rewatching] {
            for card in cards.iter_mut() {
                let file: Option<(i64, String, Option<String>)> =
                    if card.media_type == "movie" {
                        conn.query_row(
                            "SELECT id, file_path, episode_title FROM media_files
                             WHERE media_item_id = ?1
                             ORDER BY id LIMIT 1",
                            params![card.media_item_id],
                            |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
                        )
                        .optional()
                        .map_err(|e| e.to_string())?
                    } else {
                        conn.query_row(
                            "SELECT id, file_path, episode_title FROM media_files
                             WHERE media_item_id = ?1 AND season = ?2 AND episode = ?3
                             ORDER BY id LIMIT 1",
                            params![
                                card.media_item_id,
                                card.season_number,
                                card.episode_number
                            ],
                            |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
                        )
                        .optional()
                        .map_err(|e| e.to_string())?
                    };
                if let Some((id, path, ep_title)) = file {
                    card.file_id = Some(id);
                    card.file_path = Some(path);
                    if card.media_type == "tv" {
                        card.episode_title = ep_title;
                    }
                }
            }
        }
        Ok((watching, rewatching))
    }

    /// Active TV shows that may get a Next Episode card (plan 1.4 / 1.6):
    /// status Active (`in_progress`), a TMDB id for the episode list, and no
    /// paused bookmark. Newest activity first.
    pub fn list_next_episode_shows(&self) -> Result<Vec<ShelfShow>, String> {
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        let mut paused_ids = std::collections::HashSet::new();
        {
            let mut pstmt = conn
                .prepare_cached(
                    "SELECT media_item_id, position_ms, duration_ms, finished_at
                     FROM playback_progress",
                )
                .map_err(|e| e.to_string())?;
            let rows = pstmt
                .query_map([], |r| {
                    Ok((
                        r.get::<_, i64>(0)?,
                        r.get::<_, i64>(1)?,
                        r.get::<_, Option<i64>>(2)?,
                        r.get::<_, Option<String>>(3)?,
                    ))
                })
                .map_err(|e| e.to_string())?;
            for r in rows {
                let (id, position_ms, duration_ms, finished_at) =
                    r.map_err(|e| e.to_string())?;
                if finished_at.is_none() && is_resumable_position(position_ms, duration_ms) {
                    paused_ids.insert(id);
                }
            }
        }
        let mut stmt = conn
            .prepare_cached(
                "SELECT id, tmdb_id, title, year, poster_local_path, backdrop_local_path,
                        COALESCE(last_watched_at, updated_at, '')
                 FROM media_items
                 WHERE media_type = 'tv' AND track_status = 'in_progress'
                   AND tmdb_id IS NOT NULL
                 ORDER BY COALESCE(last_watched_at, updated_at, '') DESC, id ASC",
            )
            .map_err(|e| e.to_string())?;
        let rows = stmt
            .query_map([], |r| {
                Ok(ShelfShow {
                    media_item_id: r.get(0)?,
                    tmdb_id: r.get(1)?,
                    title: r.get(2)?,
                    year: r.get(3)?,
                    poster_local_path: r.get(4)?,
                    backdrop_local_path: r.get(5)?,
                    activity_at: r.get(6)?,
                })
            })
            .map_err(|e| e.to_string())?;
        let mut out = Vec::new();
        for r in rows {
            let show = r.map_err(|e| e.to_string())?;
            if !paused_ids.contains(&show.media_item_id) {
                out.push(show);
            }
        }
        Ok(out)
    }

    /// Eligibility half of `get_show_next_episode` (plan 1.4 / B6): the same
    /// rules as the shelf's Next Episode section — Active TV show with a TMDB
    /// id and no paused bookmark. `None` for anything else (Completed, On
    /// Hold, Dropped, Planned/Untracked, movies, shows without TMDB id, shows
    /// with a resumable paused bookmark).
    pub fn next_episode_show(&self, media_item_id: i64) -> Result<Option<ShelfShow>, String> {
        Ok(self
            .list_next_episode_shows()?
            .into_iter()
            .find(|s| s.media_item_id == media_item_id))
    }

    /// Builds the Next Episode card for one show from its TMDB episode list
    /// (plan 1.4: anchor = latest ticked episode, next unticked after it, gap
    /// fallback, none when everything is ticked). The local file is attached
    /// when the episode is on disk.
    pub fn next_episode_for_show(
        &self,
        show: &ShelfShow,
        seeds: &[EpisodeSeed],
    ) -> Result<Option<NextEpisodeCard>, String> {
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        let watched: Vec<(i32, i32, String)> = {
            let mut stmt = conn
                .prepare_cached(
                    "SELECT season_number, episode_number, watched_at
                     FROM watched_episodes WHERE media_item_id = ?1",
                )
                .map_err(|e| e.to_string())?;
            let rows = stmt
                .query_map(params![show.media_item_id], |r| {
                    Ok((r.get::<_, i32>(0)?, r.get::<_, i32>(1)?, r.get::<_, String>(2)?))
                })
                .map_err(|e| e.to_string())?;
            let mut out = Vec::new();
            for r in rows {
                out.push(r.map_err(|e| e.to_string())?);
            }
            out
        };
        let Some(next) = pick_next_episode(seeds, &watched) else {
            return Ok(None);
        };
        let file: Option<(i64, String)> = conn
            .query_row(
                "SELECT id, file_path FROM media_files
                 WHERE media_item_id = ?1 AND season = ?2 AND episode = ?3
                 ORDER BY id LIMIT 1",
                params![
                    show.media_item_id,
                    next.season_number,
                    next.episode_number
                ],
                |r| Ok((r.get(0)?, r.get(1)?)),
            )
            .optional()
            .map_err(|e| e.to_string())?;
        Ok(Some(NextEpisodeCard {
            media_item_id: show.media_item_id,
            media_type: "tv".to_string(),
            title: show.title.clone(),
            year: show.year,
            poster_local_path: show.poster_local_path.clone(),
            backdrop_local_path: show.backdrop_local_path.clone(),
            season_number: next.season_number,
            episode_number: next.episode_number,
            episode_title: next.episode_title,
            runtime: next.runtime,
            file_id: file.as_ref().map(|(id, _)| *id),
            file_path: file.map(|(_, path)| path),
        }))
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

    /// Ticks one episode watched (plan B2). Idempotent: when the episode is
    /// already ticked nothing changes — in particular `watched_at` is not
    /// moved and no bookmark is touched — and `false` is returned. `true` means
    /// the episode was newly added; that also clears the episode's own
    /// bookmark (plan §1.2.1) and recomputes the show's status.
    pub fn mark_episode_watched(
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
        if exists {
            return Ok(false);
        }

        let now = Utc::now().to_rfc3339();
        conn.execute(
            "INSERT INTO watched_episodes (media_item_id, season_number, episode_number, episode_title, runtime, watched_at)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6)",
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
        // Ticking a playable clears its own bookmark (plan §1.2.1).
        conn.execute(
            "DELETE FROM playback_progress
             WHERE media_item_id = ?1 AND season_number = ?2 AND episode_number = ?3",
            params![media_item_id, season_number, episode_number],
        )
        .map_err(|e| e.to_string())?;

        self.recompute_media_watch_status(&conn, media_item_id, Some(&now))?;
        Ok(true)
    }

    /// Removes the watched tick of one episode (idempotent). Bookmarks are left
    /// alone; the show's status is recomputed without a new `watched_at`.
    pub fn unmark_episode_watched(
        &self,
        media_item_id: i64,
        season_number: i32,
        episode_number: i32,
    ) -> Result<(), String> {
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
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
        self.recompute_media_watch_status(&conn, media_item_id, None)?;
        Ok(())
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

        let mut inserted_any = false;
        if watched {
            let mut max_ep = 0i32;
            for ep in episodes {
                if ep.episode_number > max_ep {
                    max_ep = ep.episode_number;
                }
                let exists: bool = tx
                    .query_row(
                        "SELECT EXISTS(SELECT 1 FROM watched_episodes
                         WHERE media_item_id = ?1 AND season_number = ?2 AND episode_number = ?3)",
                        params![media_item_id, season_number, ep.episode_number],
                        |r| r.get(0),
                    )
                    .map_err(|e| e.to_string())?;
                if !exists {
                    tx.execute(
                        "INSERT INTO watched_episodes (media_item_id, season_number, episode_number, episode_title, runtime, watched_at)
                         VALUES (?1, ?2, ?3, ?4, ?5, ?6)",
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
                    // Each newly ticked playable clears its own bookmark;
                    // bookmarks on already-ticked episodes are left alone.
                    tx.execute(
                        "DELETE FROM playback_progress
                         WHERE media_item_id = ?1 AND season_number = ?2 AND episode_number = ?3",
                        params![media_item_id, season_number, ep.episode_number],
                    )
                    .map_err(|e| e.to_string())?;
                    inserted_any = true;
                }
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
        if watched {
            if inserted_any {
                self.recompute_media_watch_status(&conn, media_item_id, Some(&now))?;
            }
            Ok(())
        } else {
            self.recompute_media_watch_status(&conn, media_item_id, None)
        }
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
        conn.execute(
            "DELETE FROM playback_progress WHERE media_item_id = ?1",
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
        let (file_path, title): (String, Option<String>) = conn
            .query_row(
                "SELECT mf.file_path, mi.title
                 FROM media_files mf
                 LEFT JOIN media_items mi ON mi.id = mf.media_item_id
                 WHERE mf.id = ?1",
                params![file_id],
                |r| Ok((r.get(0)?, r.get(1)?)),
            )
            .map_err(|e| e.to_string())?;
        let now = Utc::now().to_rfc3339();
        conn.execute(
            "INSERT OR IGNORE INTO ignored_paths (file_path, created_at, title) VALUES (?1, ?2, ?3)",
            params![file_path, now, title],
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
}
