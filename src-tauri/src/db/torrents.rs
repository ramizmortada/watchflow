use super::Database;
use crate::models::*;
use rusqlite::{params, OptionalExtension};
use chrono::Utc;

#[derive(Debug, Clone)]
pub struct DirectDownloadRecord {
    pub hash: String,
    pub url: String,
    pub headers_json: String,
    pub title: String,
    pub year: Option<i32>,
    pub media_type: String,
    pub tmdb_id: Option<i64>,
    pub save_path: String,
    pub out_path: String,
    pub total_size: i64,
    pub downloaded: i64,
    pub state: String,
    pub chunk_size: i64,
    pub completed_json: String,
    pub etag: Option<String>,
    pub last_modified: Option<String>,
    pub added_on: i64,
    pub updated_at: i64,
}

impl Database {
    pub fn get_torrent_match(&self, hash: &str) -> Result<Option<TorrentMatch>, String> {
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        conn.query_row(
            "SELECT hash, tmdb_id, imdb_id, media_type, title, year, director, genres_json, poster_local_path, rating, runtime, resolution, is_media, media_item_id, files_checked
             FROM torrent_matches WHERE hash = ?1",
            params![hash],
            |row| {
                let genres_json: String = row.get(7)?;
                let genres: Vec<String> = serde_json::from_str(&genres_json).unwrap_or_default();
                let is_media_int: i64 = row.get(12)?;
                let files_checked_int: i64 = row.get(14)?;
                Ok(TorrentMatch {
                    hash: row.get(0)?,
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
                    resolution: row.get(11)?,
                    is_media: is_media_int != 0,
                    media_item_id: row.get(13)?,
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
                "DELETE FROM torrent_matches WHERE is_media = 1 AND tmdb_id IS NULL AND imdb_id IS NULL",
                [],
            )
            .map_err(|e| e.to_string())?;
        Ok(deleted)
    }

    pub fn upsert_torrent_match(&self, m: &TorrentMatch) -> Result<(), String> {
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        let now = Utc::now().to_rfc3339();
        let genres_json = serde_json::to_string(&super::genres::normalize_genres(m.genres.clone()))
            .unwrap_or_else(|_| "[]".to_string());
        conn.execute(
            "INSERT INTO torrent_matches (hash, tmdb_id, imdb_id, media_type, title, year, director, genres_json, poster_local_path, rating, runtime, resolution, is_media, media_item_id, files_checked, updated_at)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?15, ?16)
             ON CONFLICT(hash) DO UPDATE SET
               tmdb_id = COALESCE(excluded.tmdb_id, torrent_matches.tmdb_id),
               imdb_id = COALESCE(excluded.imdb_id, torrent_matches.imdb_id),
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
                m.imdb_id,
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

    pub fn upsert_direct_download(&self, r: &DirectDownloadRecord) -> Result<(), String> {
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        conn.execute(
            "INSERT INTO direct_downloads (hash, url, headers_json, title, year, media_type, tmdb_id, save_path, out_path, total_size, downloaded, state, chunk_size, completed_json, etag, last_modified, added_on, updated_at)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?15, ?16, ?17, ?18)
             ON CONFLICT(hash) DO UPDATE SET
               url = excluded.url,
               headers_json = excluded.headers_json,
               title = excluded.title,
               year = excluded.year,
               media_type = excluded.media_type,
               tmdb_id = excluded.tmdb_id,
               save_path = excluded.save_path,
               out_path = excluded.out_path,
               total_size = excluded.total_size,
               downloaded = excluded.downloaded,
               state = excluded.state,
               chunk_size = excluded.chunk_size,
               completed_json = excluded.completed_json,
               etag = excluded.etag,
               last_modified = excluded.last_modified,
               added_on = excluded.added_on,
               updated_at = excluded.updated_at",
            params![
                r.hash,
                r.url,
                r.headers_json,
                r.title,
                r.year,
                r.media_type,
                r.tmdb_id,
                r.save_path,
                r.out_path,
                r.total_size,
                r.downloaded,
                r.state,
                r.chunk_size,
                r.completed_json,
                r.etag,
                r.last_modified,
                r.added_on,
                r.updated_at,
            ],
        )
        .map_err(|e| e.to_string())?;
        Ok(())
    }

    pub fn list_direct_downloads(&self) -> Result<Vec<DirectDownloadRecord>, String> {
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        let mut stmt = conn
            .prepare(
                "SELECT hash, url, headers_json, title, year, media_type, tmdb_id, save_path, out_path,
                        total_size, downloaded, state, chunk_size, completed_json, etag, last_modified,
                        added_on, updated_at
                 FROM direct_downloads ORDER BY added_on DESC, hash ASC",
            )
            .map_err(|e| e.to_string())?;
        let rows = stmt
            .query_map([], |row| {
                Ok(DirectDownloadRecord {
                    hash: row.get(0)?,
                    url: row.get(1)?,
                    headers_json: row.get(2)?,
                    title: row.get(3)?,
                    year: row.get(4)?,
                    media_type: row.get(5)?,
                    tmdb_id: row.get(6)?,
                    save_path: row.get(7)?,
                    out_path: row.get(8)?,
                    total_size: row.get(9)?,
                    downloaded: row.get(10)?,
                    state: row.get(11)?,
                    chunk_size: row.get(12)?,
                    completed_json: row.get(13)?,
                    etag: row.get(14)?,
                    last_modified: row.get(15)?,
                    added_on: row.get(16)?,
                    updated_at: row.get(17)?,
                })
            })
            .map_err(|e| e.to_string())?;
        let mut out = Vec::new();
        for row in rows {
            out.push(row.map_err(|e| e.to_string())?);
        }
        Ok(out)
    }

    pub fn get_torrent_added_on(&self, hash: &str) -> Result<Option<i64>, String> {
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        conn.query_row(
            "SELECT added_on FROM torrent_added WHERE hash = ?1",
            params![hash.to_ascii_lowercase()],
            |row| row.get(0),
        )
        .optional()
        .map_err(|e| e.to_string())
    }

    pub fn set_torrent_added_on(&self, hash: &str, added_on: i64) -> Result<(), String> {
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        conn.execute(
            "INSERT OR IGNORE INTO torrent_added (hash, added_on) VALUES (?1, ?2)",
            params![hash.to_ascii_lowercase(), added_on],
        )
        .map_err(|e| e.to_string())?;
        Ok(())
    }

    pub fn delete_torrent_added_on(&self, hash: &str) -> Result<(), String> {
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        conn.execute(
            "DELETE FROM torrent_added WHERE hash = ?1",
            params![hash.to_ascii_lowercase()],
        )
        .map_err(|e| e.to_string())?;
        Ok(())
    }

    pub fn delete_direct_download(&self, hash: &str) -> Result<(), String> {
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        conn.execute(
            "DELETE FROM direct_downloads WHERE hash = ?1",
            params![hash],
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
}
