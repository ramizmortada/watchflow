use super::Database;
use crate::models::*;
use rusqlite::{params};
use chrono::Utc;

/// `media:{media_id}` external key for wishlist rows backed by a local library
/// row (custom titles without a TMDB id).
pub fn local_media_external_key(media_id: i64) -> String {
    format!("media:{}", media_id)
}

/// Local library row id encoded in a `media:{id}` wishlist external key.
pub fn local_media_id_from_external_key(external_key: Option<&str>) -> Option<i64> {
    external_key
        .map(str::trim)
        .and_then(|k| k.strip_prefix("media:"))
        .and_then(|rest| rest.parse::<i64>().ok())
        .filter(|id| *id > 0)
}

impl Database {
    pub fn list_want_to_download(&self) -> Result<Vec<WantToDownloadItem>, String> {
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        let mut stmt = conn
            .prepare(
                "SELECT id, tmdb_id, imdb_id, external_key, media_type, title, year, director, genres_json, runtime, poster_local_path, overview, preferred_quality, added_at, is_available, available_at, notified_read, last_seen_season, last_seen_episode, latest_release_label, notified_cleared, original_language, origin_country_json
                 FROM want_to_download
                 ORDER BY id DESC",
            )
            .map_err(|e| e.to_string())?;
        let rows = stmt
            .query_map([], |row| {
                let genres_json: String = row.get(8)?;
                let genres: Vec<String> = serde_json::from_str(&genres_json).unwrap_or_default();
                let is_avail: i64 = row.get(14)?;
                let is_read: i64 = row.get(16)?;
                let is_cleared: i64 = row.get(20)?;
                let origin_country_str: Option<String> = row.get(22)?;
                Ok(WantToDownloadItem {
                    id: row.get(0)?,
                    tmdb_id: row.get(1)?,
                    imdb_id: row.get(2)?,
                    external_key: row.get(3)?,
                    media_type: row.get(4)?,
                    title: row.get(5)?,
                    year: row.get(6)?,
                    director: row.get(7)?,
                    genres,
                    runtime: row.get(9)?,
                    poster_local_path: row.get(10)?,
                    overview: row.get(11)?,
                    preferred_quality: row.get(12)?,
                    added_at: row.get(13)?,
                    is_available: is_avail != 0,
                    available_at: row.get(15)?,
                    notified_read: is_read != 0,
                    notified_cleared: is_cleared != 0,
                    last_seen_season: row.get(17)?,
                    last_seen_episode: row.get(18)?,
                    latest_release_label: row.get(19)?,
                    original_language: row.get(21)?,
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
        self.set_want_to_download_tv_progress_by(
            "tmdb_id",
            rusqlite::types::Value::Integer(tmdb_id),
            media_type,
            season,
            episode,
            label,
            mark_read,
        )
    }

    /// TV progress update keyed by `external_key` (local custom titles have no
    /// TMDB id and use the `media:{media_id}` key instead).
    pub fn set_want_to_download_tv_progress_by_key(
        &self,
        external_key: &str,
        media_type: &str,
        season: i32,
        episode: i32,
        label: &str,
        mark_read: bool,
    ) -> Result<(), String> {
        self.set_want_to_download_tv_progress_by(
            "external_key",
            rusqlite::types::Value::Text(external_key.to_string()),
            media_type,
            season,
            episode,
            label,
            mark_read,
        )
    }

    fn set_want_to_download_tv_progress_by(
        &self,
        key_column: &str,
        key: rusqlite::types::Value,
        media_type: &str,
        season: i32,
        episode: i32,
        label: &str,
        mark_read: bool,
    ) -> Result<(), String> {
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        let prev: Option<(Option<i32>, Option<i32>)> = conn
            .query_row(
                &format!(
                    "SELECT last_seen_season, last_seen_episode FROM want_to_download WHERE {} = ?1 AND media_type = ?2",
                    key_column
                ),
                params![&key, media_type],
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
                &format!(
                    "UPDATE want_to_download
                     SET is_available = 1,
                         available_at = ?1,
                         last_seen_season = ?2,
                         last_seen_episode = ?3,
                         latest_release_label = ?4,
                         notified_read = ?5,
                         notified_cleared = ?5
                     WHERE {} = ?6 AND media_type = ?7",
                    key_column
                ),
                params![
                    now,
                    season,
                    episode,
                    label,
                    if mark_read { 1 } else { 0 },
                    &key,
                    media_type
                ],
            )
            .map_err(|e| e.to_string())?;
        } else {
            conn.execute(
                &format!(
                    "UPDATE want_to_download
                     SET is_available = 1,
                         available_at = COALESCE(available_at, ?1),
                         notified_read = CASE WHEN ?4 = 1 THEN 1 ELSE notified_read END,
                         notified_cleared = CASE WHEN ?4 = 1 THEN 1 ELSE notified_cleared END
                     WHERE {} = ?2 AND media_type = ?3",
                    key_column
                ),
                params![now, &key, media_type, if mark_read { 1 } else { 0 }],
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
        self.set_want_to_download_availability_by(
            "tmdb_id",
            rusqlite::types::Value::Integer(tmdb_id),
            media_type,
            available,
            baseline_only,
        )
    }

    /// Availability update keyed by `external_key` (used for local custom
    /// titles whose wishlist row has no TMDB id).
    pub fn set_want_to_download_availability_by_key(
        &self,
        external_key: &str,
        media_type: &str,
        available: bool,
        baseline_only: bool,
    ) -> Result<(), String> {
        self.set_want_to_download_availability_by(
            "external_key",
            rusqlite::types::Value::Text(external_key.to_string()),
            media_type,
            available,
            baseline_only,
        )
    }

    fn set_want_to_download_availability_by(
        &self,
        key_column: &str,
        key: rusqlite::types::Value,
        media_type: &str,
        available: bool,
        baseline_only: bool,
    ) -> Result<(), String> {
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        let now = Utc::now().to_rfc3339();
        if available {
            let sql = if baseline_only {
                format!(
                    "UPDATE want_to_download
                     SET is_available = 1,
                         available_at = COALESCE(available_at, ?1),
                         notified_read = 1,
                         notified_cleared = 1
                     WHERE {} = ?2 AND media_type = ?3",
                    key_column
                )
            } else {
                format!(
                    "UPDATE want_to_download
                     SET is_available = 1,
                         available_at = COALESCE(available_at, ?1),
                         notified_read = CASE WHEN is_available = 0 THEN 0 ELSE notified_read END,
                         notified_cleared = CASE WHEN is_available = 0 THEN 0 ELSE notified_cleared END
                     WHERE {} = ?2 AND media_type = ?3",
                    key_column
                )
            };
            conn.execute(&sql, params![now, &key, media_type])
                .map_err(|e| e.to_string())?;
        } else {
            let sql = format!(
                "UPDATE want_to_download
                 SET is_available = 0,
                     available_at = NULL,
                     notified_read = 0,
                     notified_cleared = 0,
                     latest_release_label = NULL
                 WHERE {} = ?1 AND media_type = ?2",
                key_column
            );
            conn.execute(&sql, params![&key, media_type])
                .map_err(|e| e.to_string())?;
        }
        Ok(())
    }

    pub fn mark_wishlist_notification_read(
        &self,
        tmdb_id: Option<i64>,
        external_key: Option<&str>,
        media_type: Option<&str>,
    ) -> Result<(), String> {
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        match (tmdb_id, external_key, media_type) {
            (Some(id), _, Some(mt)) => {
                conn.execute(
                    "UPDATE want_to_download SET notified_read = 1 WHERE tmdb_id = ?1 AND media_type = ?2",
                    params![id, mt],
                )
                .map_err(|e| e.to_string())?;
            }
            (None, Some(ek), Some(mt)) => {
                conn.execute(
                    "UPDATE want_to_download SET notified_read = 1 WHERE external_key = ?1 AND media_type = ?2",
                    params![ek, mt],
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
        external_key: Option<&str>,
        media_type: Option<&str>,
    ) -> Result<(), String> {
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        match (tmdb_id, external_key, media_type) {
            (Some(id), _, Some(mt)) => {
                conn.execute(
                    "UPDATE want_to_download SET notified_cleared = 1, notified_read = 1 WHERE tmdb_id = ?1 AND media_type = ?2",
                    params![id, mt],
                )
                .map_err(|e| e.to_string())?;
            }
            (None, Some(ek), Some(mt)) => {
                conn.execute(
                    "UPDATE want_to_download SET notified_cleared = 1, notified_read = 1 WHERE external_key = ?1 AND media_type = ?2",
                    params![ek, mt],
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
        let genres_json = serde_json::to_string(&super::genres::normalize_genres(item.genres.clone()))
            .unwrap_or_else(|_| "[]".to_string());
        let origin_country_json = if item.origin_country.is_empty() {
            "[]".to_string()
        } else {
            serde_json::to_string(&item.origin_country).unwrap_or_else(|_| "[]".to_string())
        };
        let ext_key = item
            .external_key
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(str::to_string)
            .or_else(|| {
                item.imdb_id
                    .as_deref()
                    .map(str::trim)
                    .filter(|s| !s.is_empty())
                    .map(|id| format!("imdb:{}", id))
            })
            .or_else(|| item.tmdb_id.map(|id| format!("tmdb:{}", id)))
            .unwrap_or_else(|| {
                format!(
                    "title:{}:{}",
                    item.title.trim().to_lowercase(),
                    item.year.unwrap_or(0)
                )
            });
        conn.execute(
            "INSERT INTO want_to_download (tmdb_id, imdb_id, external_key, media_type, title, year, director, genres_json, runtime, poster_local_path, overview, preferred_quality, added_at, original_language, origin_country_json)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?15)
             ON CONFLICT(external_key, media_type) DO UPDATE SET
               tmdb_id = COALESCE(excluded.tmdb_id, want_to_download.tmdb_id),
               imdb_id = COALESCE(excluded.imdb_id, want_to_download.imdb_id),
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
                item.imdb_id,
                ext_key,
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

    pub fn remove_want_to_download_by_key(
        &self,
        external_key: &str,
        media_type: &str,
    ) -> Result<(), String> {
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        conn.execute(
            "DELETE FROM want_to_download WHERE external_key = ?1 AND media_type = ?2",
            params![external_key, media_type],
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

    pub fn is_in_want_to_download_by_key(&self, external_key: &str, media_type: &str) -> bool {
        let Ok(conn) = self.conn.lock() else {
            return false;
        };
        conn.query_row(
            "SELECT EXISTS(SELECT 1 FROM want_to_download WHERE external_key = ?1 AND media_type = ?2)",
            params![external_key, media_type],
            |r| r.get::<_, bool>(0),
        )
        .unwrap_or(false)
    }
}
