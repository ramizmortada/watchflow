use super::Database;
use rusqlite::{params, OptionalExtension};
use chrono::Utc;

impl Database {
    pub fn get_cached_response(&self, key: &str) -> Option<String> {
        let now = Utc::now().timestamp();
        let conn = self.conn.lock().ok()?;
        let mut stmt = conn
            .prepare_cached(
                "SELECT payload, expires_at FROM response_cache WHERE cache_key = ?1",
            )
            .ok()?;
        let row: Option<(String, i64)> = stmt
            .query_row(params![key], |r| Ok((r.get(0)?, r.get(1)?)))
            .optional()
            .ok()
            .flatten();
        match row {
            Some((payload, expires_at)) if expires_at > now => Some(payload),
            Some(_) => {
                let _ = conn.execute("DELETE FROM response_cache WHERE cache_key = ?1", params![key]);
                None
            }
            None => None,
        }
    }

    pub fn set_cached_response(&self, key: &str, payload: &str, ttl_secs: i64) {
        let now = Utc::now().timestamp();
        let expires_at = now + ttl_secs;
        if let Ok(conn) = self.conn.lock() {
            if let Ok(mut stmt) = conn.prepare_cached(
                "INSERT INTO response_cache (cache_key, payload, expires_at)
                 VALUES (?1, ?2, ?3)
                 ON CONFLICT(cache_key) DO UPDATE SET
                    payload = excluded.payload,
                    expires_at = excluded.expires_at",
            ) {
                let _ = stmt.execute(params![key, payload, expires_at]);
            }
            let _ = conn.execute(
                "DELETE FROM response_cache WHERE expires_at <= ?1",
                params![now],
            );
        }
    }
}
