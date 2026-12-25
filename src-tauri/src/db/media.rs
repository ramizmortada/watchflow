use super::status::{is_derived_untracked, is_tracked_row};
use super::playback::{attach_paused};
use super::Database;
use crate::models::*;
use rusqlite::{params, Connection, OptionalExtension};
use std::collections::{BTreeSet};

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



pub fn prune_untracked_orphans(conn: &Connection) -> Result<usize, String> {
    let deleted = conn.execute(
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
    .map_err(|e| e.to_string())?;
    super::people::prune_orphan_credits_conn(conn)?;
    Ok(deleted)
}

/// Refresh the detached snapshots stored on every diary/entry row linked to
/// `media_id` so entry views keep showing the title's current metadata.
pub(crate) fn sync_entry_snapshots_conn(conn: &Connection, media_id: i64) -> Result<(), String> {
    conn.execute(
        "UPDATE entries
         SET snapshot_title = (SELECT title FROM media_items WHERE id = ?1),
             snapshot_media_type = (SELECT media_type FROM media_items WHERE id = ?1),
             snapshot_year = (SELECT year FROM media_items WHERE id = ?1),
             snapshot_poster_local_path = (SELECT poster_local_path FROM media_items WHERE id = ?1),
             snapshot_runtime = (SELECT runtime FROM media_items WHERE id = ?1)
         WHERE media_item_id = ?1
           AND EXISTS (SELECT 1 FROM media_items WHERE id = ?1)",
        params![media_id],
    )
    .map_err(|e| e.to_string())?;
    Ok(())
}

/// Merge every link that points at `source_id` onto `target_id`, carrying the
/// source's tracking state when the target has none, then delete the source
/// row. Shared by the TMDB matcher and the Fix Match force path so both fold
/// duplicate titles the same way (files, diary entries, lists, links).
pub(crate) fn merge_media_item_conn(
    conn: &Connection,
    source_id: i64,
    target_id: i64,
    now: &str,
) -> Result<(), String> {
    if source_id == target_id {
        return Ok(());
    }
    let map_err = |e: rusqlite::Error| e.to_string();

    // Files, diary entries, torrent links and screenshots point at the item id
    // directly; move them before the source row is deleted.
    conn.execute(
        "UPDATE media_files SET media_item_id = ?1 WHERE media_item_id = ?2",
        params![target_id, source_id],
    )
    .map_err(map_err)?;
    conn.execute(
        "UPDATE entries SET media_item_id = ?1 WHERE media_item_id = ?2",
        params![target_id, source_id],
    )
    .map_err(map_err)?;
    conn.execute(
        "UPDATE torrent_matches SET media_item_id = ?1 WHERE media_item_id = ?2",
        params![target_id, source_id],
    )
    .map_err(map_err)?;
    conn.execute(
        "UPDATE screenshots SET media_item_id = ?1 WHERE media_item_id = ?2",
        params![target_id, source_id],
    )
    .map_err(map_err)?;

    // Rows with a uniqueness constraint are copied then removed so an item
    // already on the target list/episode keeps the target's row.
    conn.execute(
        "INSERT OR IGNORE INTO watched_episodes
            (media_item_id, season_number, episode_number, episode_title, runtime, watched_at)
         SELECT ?1, season_number, episode_number, episode_title, runtime, watched_at
         FROM watched_episodes WHERE media_item_id = ?2",
        params![target_id, source_id],
    )
    .map_err(map_err)?;
    conn.execute(
        "DELETE FROM watched_episodes WHERE media_item_id = ?1",
        params![source_id],
    )
    .map_err(map_err)?;
    conn.execute(
        "INSERT OR IGNORE INTO custom_list_items
            (list_id, media_item_id, notes, tier, sort_order, added_at)
         SELECT list_id, ?1, notes, tier, sort_order, added_at
         FROM custom_list_items WHERE media_item_id = ?2",
        params![target_id, source_id],
    )
    .map_err(map_err)?;
    conn.execute(
        "DELETE FROM custom_list_items WHERE media_item_id = ?1",
        params![source_id],
    )
    .map_err(map_err)?;
    conn.execute(
        "INSERT OR IGNORE INTO playback_progress
            (media_item_id, season_number, episode_number, position_ms, duration_ms, watch_seconds, finished_at, updated_at)
         SELECT ?1, season_number, episode_number, position_ms, duration_ms, watch_seconds, finished_at, updated_at
         FROM playback_progress WHERE media_item_id = ?2",
        params![target_id, source_id],
    )
    .map_err(map_err)?;
    conn.execute(
        "DELETE FROM playback_progress WHERE media_item_id = ?1",
        params![source_id],
    )
    .map_err(map_err)?;

    // A local wishlist row keyed to the source title follows it to the target
    // unless the target already has one.
    conn.execute(
        "UPDATE OR IGNORE want_to_download
         SET external_key = 'media:' || ?1
         WHERE external_key = 'media:' || ?2",
        params![target_id, source_id],
    )
    .map_err(map_err)?;
    conn.execute(
        "DELETE FROM want_to_download WHERE external_key = 'media:' || ?1",
        params![source_id],
    )
    .map_err(map_err)?;

    // Entries moved from the source now read the target's metadata.
    sync_entry_snapshots_conn(conn, target_id)?;

    // If target had no tracking state yet, preserve any tracking state from
    // the source item.
    let target_untracked: bool = conn
        .query_row(
            "SELECT track_status = 'none' AND want_to_watch = 0 AND is_favorite = 0 AND tier IS NULL
             FROM media_items WHERE id = ?1",
            params![target_id],
            |r| r.get(0),
        )
        .unwrap_or(false);
    if target_untracked {
        let _ = conn.execute(
            "UPDATE media_items SET
                watch_status = (SELECT watch_status FROM media_items WHERE id = ?2),
                track_status = (SELECT track_status FROM media_items WHERE id = ?2),
                want_to_watch = (SELECT want_to_watch FROM media_items WHERE id = ?2),
                planned_priority = (SELECT planned_priority FROM media_items WHERE id = ?2),
                is_favorite = (SELECT is_favorite FROM media_items WHERE id = ?2),
                tier = (SELECT tier FROM media_items WHERE id = ?2),
                completed_at = (SELECT completed_at FROM media_items WHERE id = ?2),
                last_watched_at = (SELECT last_watched_at FROM media_items WHERE id = ?2),
                updated_at = ?3,
                sync_dirty = 1
             WHERE id = ?1",
            params![target_id, source_id, now],
        );
    }

    crate::db::people::delete_media_credits_conn(conn, source_id)?;
    conn.execute("DELETE FROM media_items WHERE id = ?1", params![source_id])
        .map_err(map_err)?;
    Ok(())
}

/// Find a row of the same `media_type` that already owns one of the given
/// provider ids, ignoring `exclude_id`. Prefers TMDB, then IMDb, then the
/// legacy external id.
fn find_id_owner_conn(
    conn: &Connection,
    media_type: &str,
    tmdb_id: Option<i64>,
    imdb_id: Option<&str>,
    external_id: Option<&str>,
    exclude_id: i64,
) -> Result<Option<i64>, String> {
    if let Some(tid) = tmdb_id {
        let found = conn
            .query_row(
                "SELECT id FROM media_items
                 WHERE tmdb_id = ?1 AND media_type = ?2 AND id != ?3 LIMIT 1",
                params![tid, media_type, exclude_id],
                |r| r.get::<_, i64>(0),
            )
            .optional()
            .map_err(|e| e.to_string())?;
        if found.is_some() {
            return Ok(found);
        }
    }
    if let Some(imdb) = imdb_id.map(str::trim).filter(|s| !s.is_empty()) {
        let found = conn
            .query_row(
                "SELECT id FROM media_items
                 WHERE LOWER(imdb_id) = LOWER(?1) AND media_type = ?2 AND id != ?3 LIMIT 1",
                params![imdb, media_type, exclude_id],
                |r| r.get::<_, i64>(0),
            )
            .optional()
            .map_err(|e| e.to_string())?;
        if found.is_some() {
            return Ok(found);
        }
    }
    if let Some(ext) = external_id.map(str::trim).filter(|s| !s.is_empty()) {
        let found = conn
            .query_row(
                "SELECT id FROM media_items
                 WHERE external_id = ?1 AND media_type = ?2 AND id != ?3 LIMIT 1",
                params![ext, media_type, exclude_id],
                |r| r.get::<_, i64>(0),
            )
            .optional()
            .map_err(|e| e.to_string())?;
        if found.is_some() {
            return Ok(found);
        }
    }
    Ok(None)
}

/// Resolve which library row should end up owning the chosen match. When a
/// row already owns one of the provider ids it is kept (its id is referenced
/// by links outside the DB and avoids churn) and `item_id` is merged into it;
/// any other row that owns one of the remaining ids is merged in too so the
/// identifier overwrite cannot trip the unique indexes.
pub(crate) fn resolve_match_target_conn(
    conn: &Connection,
    item_id: i64,
    media_type: &str,
    tmdb_id: Option<i64>,
    imdb_id: Option<&str>,
    external_id: Option<&str>,
    now: &str,
) -> Result<i64, String> {
    let mut final_id = item_id;
    if let Some(owner) =
        find_id_owner_conn(conn, media_type, tmdb_id, imdb_id, external_id, final_id)?
    {
        merge_media_item_conn(conn, final_id, owner, now)?;
        final_id = owner;
    }
    loop {
        let Some(other) =
            find_id_owner_conn(conn, media_type, tmdb_id, imdb_id, external_id, final_id)?
        else {
            break;
        };
        merge_media_item_conn(conn, other, final_id, now)?;
    }
    Ok(final_id)
}

impl Database {
    pub fn mark_file_has_subtitles(&self, _media_id: i64, file_path: &str) -> Result<(), String> {
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        conn.execute(
            "UPDATE media_files SET has_subtitles = 1 WHERE file_path = ?1",
            params![file_path],
        )
        .map_err(|e| e.to_string())?;
        Ok(())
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

    pub fn find_media_item_by_external_ids(
        &self,
        imdb_id: Option<&str>,
        tmdb_id: Option<i64>,
        external_id: Option<&str>,
        title: Option<&str>,
        year: Option<i32>,
        media_type: &str,
    ) -> Option<i64> {
        let Ok(conn) = self.conn.lock() else {
            return None;
        };
        if let Some(imdb) = imdb_id.map(str::trim).filter(|s| !s.is_empty()) {
            if let Ok(id) = conn.query_row(
                "SELECT id FROM media_items WHERE LOWER(imdb_id) = LOWER(?1) AND media_type = ?2 LIMIT 1",
                params![imdb, media_type],
                |r| r.get::<_, i64>(0),
            ) {
                return Some(id);
            }
        }
        if let Some(tid) = tmdb_id {
            if let Ok(id) = conn.query_row(
                "SELECT id FROM media_items WHERE tmdb_id = ?1 AND media_type = ?2 LIMIT 1",
                params![tid, media_type],
                |r| r.get::<_, i64>(0),
            ) {
                return Some(id);
            }
        }
        if let Some(ext) = external_id.map(str::trim).filter(|s| !s.is_empty()) {
            if let Ok(id) = conn.query_row(
                "SELECT id FROM media_items WHERE external_id = ?1 AND media_type = ?2 LIMIT 1",
                params![ext, media_type],
                |r| r.get::<_, i64>(0),
            ) {
                return Some(id);
            }
        }
        if let Some(t) = title.map(str::trim).filter(|s| !s.is_empty()) {
            if let Ok(id) = conn.query_row(
                "SELECT id FROM media_items
                 WHERE LOWER(title) = LOWER(?1)
                   AND media_type = ?2
                   AND (?3 IS NULL OR year = ?3)
                 LIMIT 1",
                params![t, media_type, year],
                |r| r.get::<_, i64>(0),
            ) {
                return Some(id);
            }
        }
        None
    }

    pub fn attach_external_ids(
        &self,
        media_id: i64,
        imdb_id: Option<&str>,
        tmdb_id: Option<i64>,
        external_id: Option<&str>,
    ) -> Result<(), String> {
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        let trimmed_imdb = imdb_id.map(str::trim).filter(|s| !s.is_empty());
        let trimmed_ext = external_id.map(str::trim).filter(|s| !s.is_empty());
        conn.execute(
            "UPDATE media_items
             SET imdb_id = COALESCE(imdb_id, ?1),
                 tmdb_id = COALESCE(tmdb_id, ?2),
                 external_id = COALESCE(external_id, ?3)
             WHERE id = ?4",
            params![trimmed_imdb, tmdb_id, trimmed_ext, media_id],
        )
        .map_err(|e| e.to_string())?;
        Ok(())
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
            "SELECT mi.id, mi.tmdb_id, mi.imdb_id, mi.media_type, mi.title, mi.year, mi.director, mi.genres_json, mi.poster_local_path, mi.rating, mi.runtime
             FROM media_files mf
             JOIN media_items mi ON mi.id = mf.media_item_id
             WHERE LOWER(mf.file_path) = LOWER(?1)
                OR LOWER(mf.file_path) LIKE LOWER(?2)
                OR LOWER(mf.file_path) LIKE LOWER(?3)
             LIMIT 1",
            params![norm, prefix_win, prefix_unix],
            |row| {
                let genres_json: String = row.get(7)?;
                let genres: Vec<String> = serde_json::from_str(&genres_json).unwrap_or_default();
                Ok(TorrentMatch {
                    hash: hash.to_string(),
                    tmdb_id: row.get(1)?,
                    imdb_id: row.get(2)?,
                    media_type: row.get(3)?,
                    title: row.get(4)?,
                    year: row.get(5)?,
                    director: row.get(6)?,
                    genres,
                    poster_local_path: row.get(8)?,
                    rating: row.get(9)?,
                    runtime: row.get(10)?,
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
                        original_language, origin_country_json, imdb_id, metadata_source,
                        watch_url, letterboxd_url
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
                    imdb_id: row.get(36)?,
                    metadata_source: row.get(37)?,
                    watch_url: row.get(38)?,
                    letterboxd_url: row.get(39)?,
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
                    paused: None,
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
        let include_untracked = query.include_untracked == Some(true)
            || query.library_presence.as_deref() == Some("untracked");
        items.retain(|item| {
            if !include_untracked
                && !is_tracked_row(
                    &item.track_status,
                    item.want_to_watch,
                    item.is_favorite,
                    item.tier.as_deref(),
                )
            {
                return false;
            }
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

        attach_paused(&conn, &mut items)?;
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
                        original_language, origin_country_json, imdb_id, metadata_source,
                        watch_url, letterboxd_url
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
                        imdb_id: row.get(36)?,
                        metadata_source: row.get(37)?,
                        watch_url: row.get(38)?,
                        letterboxd_url: row.get(39)?,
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
                        paused: None,
                    })
                },
            )
            .map_err(|e| e.to_string())?;

        self.populate_file_stats(&conn, &mut item)?;
        attach_paused(&conn, std::slice::from_mut(&mut item))?;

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

        let credits = super::people::get_media_credits_conn(&conn, media_id)?;

        Ok(MediaDetail {
            item,
            files,
            credits,
        })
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
                for g in super::genres::normalize_genres(list) {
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
}
