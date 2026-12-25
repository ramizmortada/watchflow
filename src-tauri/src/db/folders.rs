use super::media::{prune_untracked_orphans};
use super::Database;
use crate::models::*;
use rusqlite::{params};
use chrono::Utc;

impl Database {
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

    pub fn list_ignored_paths(&self) -> Result<Vec<IgnoredPathItem>, String> {
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        let mut stmt = conn
            .prepare(
                "SELECT file_path, title, created_at
                 FROM ignored_paths
                 ORDER BY created_at DESC, file_path ASC",
            )
            .map_err(|e| e.to_string())?;
        let rows = stmt
            .query_map([], |r| {
                Ok((
                    r.get::<_, String>(0)?,
                    r.get::<_, Option<String>>(1)?,
                    r.get::<_, String>(2)?,
                ))
            })
            .map_err(|e| e.to_string())?;
        let mut items = Vec::new();
        for row in rows {
            let (file_path, title, created_at) = row.map_err(|e| e.to_string())?;
            let file_name = std::path::Path::new(&file_path)
                .file_name()
                .map(|n| n.to_string_lossy().into_owned())
                .unwrap_or_else(|| file_path.clone());
            items.push(IgnoredPathItem {
                file_path,
                file_name,
                title,
                created_at,
            });
        }
        Ok(items)
    }

    pub fn unignore_path(&self, file_path: &str) -> Result<(), String> {
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        conn.execute(
            "DELETE FROM ignored_paths WHERE file_path = ?1",
            params![file_path],
        )
        .map_err(|e| e.to_string())?;
        Ok(())
    }

    pub fn unignore_all_paths(&self) -> Result<usize, String> {
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        conn.execute("DELETE FROM ignored_paths", [])
            .map_err(|e| e.to_string())
    }

    pub fn list_media_file_paths(&self, media_ids: &[i64]) -> Result<Vec<String>, String> {
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        let mut stmt = conn
            .prepare("SELECT file_path FROM media_files WHERE media_item_id = ?1")
            .map_err(|e| e.to_string())?;
        let mut out = Vec::new();
        for &id in media_ids {
            let rows = stmt
                .query_map(params![id], |r| r.get::<_, String>(0))
                .map_err(|e| e.to_string())?;
            for row in rows {
                out.push(row.map_err(|e| e.to_string())?);
            }
        }
        Ok(out)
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

    /// Removes titles from the library. Files on disk are kept; when
    /// `ignore_files` is true their paths are remembered so a later scan does
    /// not re-add them. By default diary entries survive as detached
    /// snapshots; `delete_entries` makes the removal also delete every entry
    /// that belongs to these titles.
    pub fn remove_media_items(
        &self,
        media_ids: &[i64],
        ignore_files: bool,
        delete_entries: bool,
    ) -> Result<(), String> {
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        let now = Utc::now().to_rfc3339();

        for &id in media_ids {
            if delete_entries {
                conn.execute(
                    "DELETE FROM entries WHERE media_item_id = ?1",
                    params![id],
                )
                .map_err(|e| e.to_string())?;
            }
            if ignore_files {
                let mut stmt = conn
                    .prepare(
                        "SELECT mf.file_path, mi.title
                         FROM media_files mf
                         LEFT JOIN media_items mi ON mi.id = mf.media_item_id
                         WHERE mf.media_item_id = ?1",
                    )
                    .map_err(|e| e.to_string())?;
                let paths = stmt
                    .query_map(params![id], |r| {
                        Ok((r.get::<_, String>(0)?, r.get::<_, Option<String>>(1)?))
                    })
                    .map_err(|e| e.to_string())?;
                let mut to_ignore = Vec::new();
                for p in paths {
                    to_ignore.push(p.map_err(|e| e.to_string())?);
                }
                drop(stmt);
                for (p, title) in to_ignore {
                    conn.execute(
                        "INSERT OR IGNORE INTO ignored_paths (file_path, created_at, title)
                         VALUES (?1, ?2, ?3)",
                        params![p, now, title],
                    )
                    .map_err(|e| e.to_string())?;
                }
            }
            conn.execute(
                "UPDATE torrent_matches SET media_item_id = NULL WHERE media_item_id = ?1",
                params![id],
            )
            .map_err(|e| e.to_string())?;
            super::people::delete_media_credits_conn(&conn, id)?;
            conn.execute(
                "DELETE FROM want_to_download WHERE external_key = 'media:' || ?1",
                params![id],
            )
            .map_err(|e| e.to_string())?;
            conn.execute("DELETE FROM media_items WHERE id = ?1", params![id])
                .map_err(|e| e.to_string())?;
        }
        Ok(())
    }

    /// Removes `media_files` rows for files that were physically deleted, then
    /// prunes titles left with no files and no tracking. Titles that still carry
    /// tracking, watched episodes, resume progress or list membership are kept
    /// (with zero files); diary entries stay as detached snapshots when a title
    /// row is pruned.
    pub fn finish_delete_media_files(
        &self,
        media_ids: &[i64],
        deleted_paths: &[String],
    ) -> Result<(), String> {
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        for path in deleted_paths {
            conn.execute(
                "DELETE FROM media_files WHERE file_path = ?1",
                params![path],
            )
            .map_err(|e| e.to_string())?;
        }
        for &id in media_ids {
            let remaining: i64 = conn
                .query_row(
                    "SELECT COUNT(*) FROM media_files WHERE media_item_id = ?1",
                    params![id],
                    |r| r.get(0),
                )
                .map_err(|e| e.to_string())?;
            if remaining > 0 {
                continue;
            }
            let tracked: i64 = conn
                .query_row(
                    "SELECT EXISTS(
                        SELECT 1 FROM media_items mi
                        WHERE mi.id = ?1 AND (
                            mi.track_status != 'none'
                            OR mi.want_to_watch != 0
                            OR mi.planned_priority IS NOT NULL
                            OR mi.is_favorite != 0
                            OR mi.tier IS NOT NULL
                            OR EXISTS (SELECT 1 FROM watched_episodes we WHERE we.media_item_id = mi.id)
                            OR EXISTS (SELECT 1 FROM playback_progress pp WHERE pp.media_item_id = mi.id)
                            OR EXISTS (SELECT 1 FROM custom_list_items cli WHERE cli.media_item_id = mi.id)
                        )
                    )",
                    params![id],
                    |r| r.get(0),
                )
                .map_err(|e| e.to_string())?;
            if tracked != 0 {
                continue;
            }
            conn.execute(
                "UPDATE torrent_matches SET media_item_id = NULL WHERE media_item_id = ?1",
                params![id],
            )
            .map_err(|e| e.to_string())?;
            super::people::delete_media_credits_conn(&conn, id)?;
            conn.execute(
                "DELETE FROM want_to_download WHERE external_key = 'media:' || ?1",
                params![id],
            )
            .map_err(|e| e.to_string())?;
            conn.execute("DELETE FROM media_items WHERE id = ?1", params![id])
                .map_err(|e| e.to_string())?;
        }
        Ok(())
    }
}
