//! SQLite persistence layer, split by domain (see `docs/db-split-plan.md`).

mod cache;
mod entries;
mod episodes;
mod folders;
pub(crate) mod genres;
mod lists;
pub(crate) mod media;
mod migrations;
pub(crate) mod people;
mod playback;
mod settings;
mod stats;
mod status;
mod tags;
mod torrents;
mod tracking;
pub(crate) mod wishlist;

#[cfg(test)]
mod tests;

use std::collections::HashMap;
use std::path::PathBuf;
use std::sync::Mutex;

use rusqlite::Connection;

use status::{ManualCompletionSnapshot, PlaybackUndoRecord};

pub use genres::{normalize_genres, tmdb_genre_id, tmdb_genre_names};
pub use media::{classify_mood, prune_untracked_orphans};
pub use torrents::DirectDownloadRecord;
pub(crate) use status::{validate_tier, validate_track_status};

pub struct Database {
    pub conn: Mutex<Connection>,
    pub shared_keys_path: Option<PathBuf>,
    manual_undo: Mutex<HashMap<i64, ManualCompletionSnapshot>>,
    playback_undo: Mutex<HashMap<(i64, i32, i32), PlaybackUndoRecord>>,
}

fn new_undo_maps() -> (
    Mutex<HashMap<i64, ManualCompletionSnapshot>>,
    Mutex<HashMap<(i64, i32, i32), PlaybackUndoRecord>>,
) {
    (Mutex::new(HashMap::new()), Mutex::new(HashMap::new()))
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
        let (manual_undo, playback_undo) = new_undo_maps();
        Ok(Self {
            conn: Mutex::new(conn),
            shared_keys_path,
            manual_undo,
            playback_undo,
        })
    }

    pub fn swap_db(&self, db_path: PathBuf) -> Result<(), String> {
        let new_conn = Self::open_and_migrate(db_path)?;
        let mut guard = self.conn.lock().map_err(|e| e.to_string())?;
        *guard = new_conn;
        Ok(())
    }

    pub fn conn_lock(&self) -> Result<std::sync::MutexGuard<'_, Connection>, String> {
        self.conn.lock().map_err(|e| e.to_string())
    }

    pub fn checkpoint(&self) -> Result<(), String> {
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        let _ = conn.execute_batch("PRAGMA wal_checkpoint(TRUNCATE);");
        Ok(())
    }
}
