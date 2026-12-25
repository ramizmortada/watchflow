//! People & credits persistence (see `docs/people-custom-titles-plan.md`).
//!
//! `people` stores one row per person; `credits` links a person to a media
//! item with the role on the credit. `media_items.director` and `cast_json`
//! stay in sync through `sync_credit_columns_conn` so existing queries,
//! filters, stats and exports keep working unchanged.

use super::Database;
use crate::models::{
    CreateCustomTitleInput, CreditInput, DiscoverItem, DuplicateTitleMatch,
    ImportCustomTitleInput, ImportCustomTitleOutcome, MediaCredit, Person, PersonLibraryTitle,
    PersonLocalTitle, PersonSummary, UnlinkedDirector, UpdateMediaDetailsInput,
};
use rusqlite::{params, Connection, OptionalExtension};

/// SQL expression generating a random UUID v4 string using SQLite's RNG.
pub(crate) const NEW_UID_SQL: &str = "lower(hex(randomblob(4))) || '-' || lower(hex(randomblob(2))) || '-4' || substr(lower(hex(randomblob(2))), 2) || '-' || substr('89ab', abs(random()) % 4 + 1, 1) || substr(lower(hex(randomblob(2))), 2) || '-' || lower(hex(randomblob(6)))";

const DIRECTOR_JOB_FILTER: &str =
    "c.job IN ('Director', 'Creator', 'Series Director')";

/// Minimal-schema test databases may not have the credits table yet.
pub(crate) fn credits_table_exists(conn: &Connection) -> bool {
    conn.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'credits'")
        .and_then(|mut s| s.exists([]))
        .unwrap_or(false)
}

pub(crate) fn delete_media_credits_conn(conn: &Connection, media_id: i64) -> Result<(), String> {
    if !credits_table_exists(conn) {
        return Ok(());
    }
    conn.execute("DELETE FROM credits WHERE media_id = ?1", params![media_id])
        .map_err(|e| e.to_string())?;
    Ok(())
}

/// Remove credits for media items that no longer exist.
pub(crate) fn prune_orphan_credits_conn(conn: &Connection) -> Result<(), String> {
    if !credits_table_exists(conn) {
        return Ok(());
    }
    conn.execute(
        "DELETE FROM credits WHERE media_id NOT IN (SELECT id FROM media_items)",
        [],
    )
    .map_err(|e| e.to_string())?;
    Ok(())
}

/// Role key for a local library title: matches the TMDB `{media_type}-{id}`
/// format when a TMDB id exists, otherwise falls back to imdb id or the local
/// media id.
pub(crate) fn person_local_title_key(item: &DiscoverItem, media_id: i64) -> String {
    let suffix = if item.tmdb_id > 0 {
        item.tmdb_id.to_string()
    } else if let Some(imdb) = item
        .imdb_id
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
    {
        imdb.to_string()
    } else {
        media_id.to_string()
    };
    format!("{}-{}", item.media_type, suffix)
}

/// Trim and collapse internal whitespace, preserving original casing.
pub fn clean_person_name(raw: &str) -> String {
    raw.split_whitespace().collect::<Vec<_>>().join(" ")
}

/// Canonical name used for matching people: cleaned + lowercase.
pub fn normalize_person_name(raw: &str) -> String {
    clean_person_name(raw).to_lowercase()
}

/// Split a legacy comma-joined `director` string into clean names.
pub(crate) fn split_person_names(raw: &str) -> Vec<String> {
    raw.split(',')
        .map(clean_person_name)
        .filter(|n| !n.is_empty())
        .collect()
}

fn person_select_sql() -> &'static str {
    "SELECT id, COALESCE(uid, ''), name, tmdb_person_id, biography, photo_local_path,
            COALESCE(origin, 'local'), created_at, updated_at
     FROM people"
}

fn map_person(row: &rusqlite::Row<'_>) -> rusqlite::Result<Person> {
    Ok(Person {
        id: row.get(0)?,
        uid: row.get(1)?,
        name: row.get(2)?,
        tmdb_person_id: row.get(3)?,
        biography: row.get(4)?,
        photo_local_path: row.get(5)?,
        origin: row.get(6)?,
        created_at: row.get(7)?,
        updated_at: row.get(8)?,
    })
}

fn get_person_conn(conn: &Connection, person_id: i64) -> Result<Person, String> {
    conn.query_row(
        &format!("{} WHERE id = ?1", person_select_sql()),
        params![person_id],
        map_person,
    )
    .optional()
    .map_err(|e| e.to_string())?
    .ok_or_else(|| format!("Person {} not found", person_id))
}

/// Find a person id by normalised exact name (prefers a TMDB-linked row).
pub(crate) fn find_person_id_by_name_conn(
    conn: &Connection,
    name: &str,
) -> Result<Option<i64>, String> {
    let norm = normalize_person_name(name);
    if norm.is_empty() {
        return Ok(None);
    }
    let mut stmt = conn
        .prepare("SELECT id, name, tmdb_person_id IS NOT NULL FROM people ORDER BY id ASC")
        .map_err(|e| e.to_string())?;
    let rows = stmt
        .query_map([], |row| {
            Ok((
                row.get::<_, i64>(0)?,
                row.get::<_, String>(1)?,
                row.get::<_, bool>(2)?,
            ))
        })
        .map_err(|e| e.to_string())?;
    let mut best: Option<(bool, i64)> = None;
    for row in rows {
        let (id, n, linked) = row.map_err(|e| e.to_string())?;
        if normalize_person_name(&n) != norm {
            continue;
        }
        best = match best {
            None => Some((linked, id)),
            Some((b_linked, b_id)) => {
                if (linked && !b_linked) || (linked == b_linked && id < b_id) {
                    Some((linked, id))
                } else {
                    Some((b_linked, b_id))
                }
            }
        };
    }
    Ok(best.map(|(_, id)| id))
}

pub(crate) fn find_or_create_person_by_name_conn(
    conn: &Connection,
    name: &str,
) -> Result<i64, String> {
    let clean = clean_person_name(name);
    if clean.is_empty() {
        return Err("Person name is required".to_string());
    }
    if let Some(id) = find_person_id_by_name_conn(conn, &clean)? {
        return Ok(id);
    }
    let now = chrono::Utc::now().to_rfc3339();
    conn.execute(
        &format!(
            "INSERT INTO people (uid, name, origin, created_at, updated_at)
             VALUES ({}, ?1, 'local', ?2, ?2)",
            NEW_UID_SQL
        ),
        params![clean, now],
    )
    .map_err(|e| e.to_string())?;
    Ok(conn.last_insert_rowid())
}

/// Return the person row for a TMDB person id, linking an exact-name unlinked
/// row when one exists, otherwise inserting a new row. Never duplicates by
/// TMDB id and never touches other same-name rows.
pub(crate) fn upsert_person_from_tmdb_conn(
    conn: &Connection,
    tmdb_id: i64,
    name: &str,
) -> Result<i64, String> {
    let clean = clean_person_name(name);
    if clean.is_empty() {
        return Err("Person name is required".to_string());
    }
    let now = chrono::Utc::now().to_rfc3339();

    if let Some(id) = conn
        .query_row(
            "SELECT id FROM people WHERE tmdb_person_id = ?1",
            params![tmdb_id],
            |r| r.get::<_, i64>(0),
        )
        .optional()
        .map_err(|e| e.to_string())?
    {
        return Ok(id);
    }

    let norm = normalize_person_name(&clean);
    let match_id: Option<i64> = {
        let mut stmt = conn
            .prepare("SELECT id, name FROM people WHERE tmdb_person_id IS NULL ORDER BY id ASC")
            .map_err(|e| e.to_string())?;
        let rows = stmt
            .query_map([], |r| {
                Ok((r.get::<_, i64>(0)?, r.get::<_, String>(1)?))
            })
            .map_err(|e| e.to_string())?;
        let mut found = None;
        for row in rows {
            let (id, n) = row.map_err(|e| e.to_string())?;
            if normalize_person_name(&n) == norm {
                found = Some(id);
                break;
            }
        }
        found
    };

    if let Some(id) = match_id {
        conn.execute(
            "UPDATE people SET tmdb_person_id = ?1, updated_at = ?2 WHERE id = ?3",
            params![tmdb_id, now, id],
        )
        .map_err(|e| e.to_string())?;
        return Ok(id);
    }

    conn.execute(
        &format!(
            "INSERT INTO people (uid, name, tmdb_person_id, origin, created_at, updated_at)
             VALUES ({}, ?1, ?2, 'local', ?3, ?3)",
            NEW_UID_SQL
        ),
        params![clean, tmdb_id, now],
    )
    .map_err(|e| e.to_string())?;
    Ok(conn.last_insert_rowid())
}

/// Trim and collapse internal whitespace for a title string.
fn clean_title(raw: &str) -> String {
    raw.split_whitespace().collect::<Vec<_>>().join(" ")
}

fn normalize_custom_media_type(raw: &str) -> Result<String, String> {
    match raw.trim().to_ascii_lowercase().as_str() {
        "movie" => Ok("movie".to_string()),
        "tv" => Ok("tv".to_string()),
        _ => Err(format!("Invalid media type '{}'", raw)),
    }
}

fn optional_trimmed(raw: Option<&str>) -> Option<String> {
    raw.map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_string)
}

/// Validates an optional "where to watch" link: blank clears it, anything else
/// must be a full http(s) URL. Returns the trimmed link.
fn normalize_watch_url(raw: Option<&str>) -> Result<Option<String>, String> {
    let Some(trimmed) = optional_trimmed(raw) else {
        return Ok(None);
    };
    let parsed = reqwest::Url::parse(&trimmed)
        .map_err(|_| "Where to watch must be a full http(s) link, or blank.".to_string())?;
    match parsed.scheme() {
        "http" | "https" => {}
        _ => return Err("Where to watch must be a full http(s) link, or blank.".to_string()),
    }
    if parsed.host_str().map(|h| h.trim().is_empty()).unwrap_or(true) {
        return Err("Where to watch must be a full http(s) link, or blank.".to_string());
    }
    Ok(Some(trimmed))
}

/// Validates an optional Letterboxd link: blank clears it, anything else must
/// be a full http(s) URL. Returns the trimmed link.
pub(crate) fn normalize_letterboxd_url(raw: Option<&str>) -> Result<Option<String>, String> {
    let Some(trimmed) = optional_trimmed(raw) else {
        return Ok(None);
    };
    let parsed = reqwest::Url::parse(&trimmed)
        .map_err(|_| "Letterboxd link must be a full http(s) link, or blank.".to_string())?;
    match parsed.scheme() {
        "http" | "https" => {}
        _ => return Err("Letterboxd link must be a full http(s) link, or blank.".to_string()),
    }
    if parsed.host_str().map(|h| h.trim().is_empty()).unwrap_or(true) {
        return Err("Letterboxd link must be a full http(s) link, or blank.".to_string());
    }
    Ok(Some(trimmed))
}

/// True when the row is a local custom title: manual metadata, no provider
/// identity, and no media files attached.
pub(crate) fn is_custom_title_conn(conn: &Connection, media_id: i64) -> Result<bool, String> {
    conn.query_row(
        "SELECT EXISTS(
            SELECT 1 FROM media_items mi
            WHERE mi.id = ?1
              AND mi.tmdb_id IS NULL
              AND (mi.external_id IS NULL OR TRIM(mi.external_id) = '')
              AND COALESCE(mi.metadata_source, 'auto') = 'manual'
              AND NOT EXISTS (SELECT 1 FROM media_files mf WHERE mf.media_item_id = mi.id)
        )",
        params![media_id],
        |r| r.get::<_, i64>(0),
    )
    .map(|v| v != 0)
    .map_err(|e| e.to_string())
}

/// True when the row's metadata marks it as a local custom title: manual
/// source, no TMDB id and no external id. Mirrors the frontend `isCustomTitle`
/// check; attached media files don't matter because editing is non-destructive.
fn is_custom_title_metadata_conn(conn: &Connection, media_id: i64) -> Result<bool, String> {
    conn.query_row(
        "SELECT EXISTS(
            SELECT 1 FROM media_items mi
            WHERE mi.id = ?1
              AND mi.tmdb_id IS NULL
              AND (mi.external_id IS NULL OR TRIM(mi.external_id) = '')
              AND COALESCE(mi.metadata_source, 'auto') = 'manual'
        )",
        params![media_id],
        |r| r.get::<_, i64>(0),
    )
    .map(|v| v != 0)
    .map_err(|e| e.to_string())
}

/// Find an exact duplicate: same title (case/whitespace-insensitive), same
/// media type and same year (NULL matches only NULL).
fn find_exact_duplicate_conn(
    conn: &Connection,
    clean_title: &str,
    media_type: &str,
    year: Option<i32>,
) -> Result<Option<i64>, String> {
    conn.query_row(
        "SELECT id FROM media_items
         WHERE LOWER(TRIM(title)) = LOWER(?1)
           AND media_type = ?2
           AND ((?3 IS NULL AND year IS NULL) OR year = ?3)
         ORDER BY id ASC
         LIMIT 1",
        params![clean_title, media_type, year],
        |r| r.get::<_, i64>(0),
    )
    .optional()
    .map_err(|e| e.to_string())
}

fn validate_credit_type(raw: &str) -> Result<String, String> {
    let ct = raw.trim().to_ascii_lowercase();
    if ct == "cast" || ct == "crew" {
        Ok(ct)
    } else {
        Err(format!("Invalid credit type '{}'", raw))
    }
}

/// Replace every credit for a media item and re-sync `director` / `cast_json`.
/// Runs inside a savepoint so it is safe to call from a surrounding transaction.
pub(crate) fn replace_media_credits_conn(
    conn: &Connection,
    media_id: i64,
    inputs: &[CreditInput],
) -> Result<(), String> {
    let exists: bool = conn
        .query_row(
            "SELECT EXISTS(SELECT 1 FROM media_items WHERE id = ?1)",
            params![media_id],
            |r| r.get::<_, i64>(0),
        )
        .map(|v| v != 0)
        .map_err(|e| e.to_string())?;
    if !exists {
        return Err(format!("Media item {} not found", media_id));
    }

    conn.execute_batch("SAVEPOINT wf_replace_credits")
        .map_err(|e| e.to_string())?;
    let result = (|| -> Result<(), String> {
        conn.execute("DELETE FROM credits WHERE media_id = ?1", params![media_id])
            .map_err(|e| e.to_string())?;
        let now = chrono::Utc::now().to_rfc3339();

        for (idx, input) in inputs.iter().enumerate() {
            let credit_type = validate_credit_type(&input.credit_type)?;
            let job = input.job.trim().to_string();
            if job.is_empty() {
                return Err("Credit job is required".to_string());
            }
            let mut department = input.department.trim().to_string();
            if department.is_empty() && credit_type == "cast" {
                department = "Acting".to_string();
            }
            let character = input
                .character
                .as_deref()
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .map(str::to_string);

            let person_id = if let Some(pid) = input.person_id {
                let person_exists: bool = conn
                    .query_row(
                        "SELECT EXISTS(SELECT 1 FROM people WHERE id = ?1)",
                        params![pid],
                        |r| r.get::<_, i64>(0),
                    )
                    .map(|v| v != 0)
                    .map_err(|e| e.to_string())?;
                if !person_exists {
                    return Err(format!("Person {} not found", pid));
                }
                if input.unlink_tmdb {
                    // Explicit "not the right person": clear the TMDB link.
                    conn.execute(
                        "UPDATE people SET tmdb_person_id = NULL, updated_at = ?1
                         WHERE id = ?2 AND tmdb_person_id IS NOT NULL",
                        params![now, pid],
                    )
                    .map_err(|e| e.to_string())?;
                    pid
                } else if let Some(tid) = input.tmdb_person_id {
                    let current: Option<i64> = conn
                        .query_row(
                            "SELECT tmdb_person_id FROM people WHERE id = ?1",
                            params![pid],
                            |r| r.get::<_, Option<i64>>(0),
                        )
                        .map_err(|e| e.to_string())?;
                    if current == Some(tid) {
                        pid
                    } else {
                        let owner: Option<i64> = conn
                            .query_row(
                                "SELECT id FROM people WHERE tmdb_person_id = ?1",
                                params![tid],
                                |r| r.get::<_, i64>(0),
                            )
                            .optional()
                            .map_err(|e| e.to_string())?;
                        match owner {
                            // Another local person already holds this link: point
                            // the credit at that row instead of duplicating it.
                            Some(owner_id) if owner_id != pid => owner_id,
                            _ => {
                                let clean_name = input
                                    .name
                                    .as_deref()
                                    .map(str::trim)
                                    .filter(|s| !s.is_empty());
                                if let Some(new_name) = clean_name {
                                    conn.execute(
                                        "UPDATE people SET tmdb_person_id = ?1, name = ?2,
                                                updated_at = ?3
                                         WHERE id = ?4",
                                        params![tid, new_name, now, pid],
                                    )
                                    .map_err(|e| e.to_string())?;
                                } else {
                                    conn.execute(
                                        "UPDATE people SET tmdb_person_id = ?1, updated_at = ?2
                                         WHERE id = ?3",
                                        params![tid, now, pid],
                                    )
                                    .map_err(|e| e.to_string())?;
                                }
                                pid
                            }
                        }
                    }
                } else {
                    pid
                }
            } else if let Some(tid) = input.tmdb_person_id {
                let name = input
                    .name
                    .as_deref()
                    .map(str::trim)
                    .filter(|s| !s.is_empty())
                    .ok_or_else(|| "Credit with tmdb_person_id requires a name".to_string())?;
                upsert_person_from_tmdb_conn(conn, tid, name)?
            } else if let Some(name) = input
                .name
                .as_deref()
                .map(str::trim)
                .filter(|s| !s.is_empty())
            {
                find_or_create_person_by_name_conn(conn, name)?
            } else {
                return Err("Credit needs a person".to_string());
            };

            let position = input.position.unwrap_or(idx as i32) as i64;
            conn.execute(
                "INSERT OR IGNORE INTO credits
                    (media_id, person_id, credit_type, department, job, character, position)
                 VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)",
                params![
                    media_id,
                    person_id,
                    credit_type,
                    department,
                    job,
                    character,
                    position
                ],
            )
            .map_err(|e| e.to_string())?;
        }

        sync_credit_columns_conn(conn, media_id)
    })();

    match result {
        Ok(()) => {
            conn.execute_batch("RELEASE wf_replace_credits")
                .map_err(|e| e.to_string())?;
            Ok(())
        }
        Err(e) => {
            let _ = conn.execute_batch(
                "ROLLBACK TO wf_replace_credits; RELEASE wf_replace_credits",
            );
            Err(e)
        }
    }
}

/// Rebuild `media_items.director` and `cast_json` from the credits table.
pub(crate) fn sync_credit_columns_conn(conn: &Connection, media_id: i64) -> Result<(), String> {
    let director: Option<String> = {
        let mut stmt = conn
            .prepare(&format!(
                "SELECT p.name
                 FROM credits c JOIN people p ON p.id = c.person_id
                 WHERE c.media_id = ?1 AND {}
                 ORDER BY c.position ASC, c.id ASC",
                DIRECTOR_JOB_FILTER
            ))
            .map_err(|e| e.to_string())?;
        let rows = stmt
            .query_map(params![media_id], |r| r.get::<_, String>(0))
            .map_err(|e| e.to_string())?;
        let mut names: Vec<String> = Vec::new();
        for row in rows {
            let name = clean_person_name(&row.map_err(|e| e.to_string())?);
            if !name.is_empty() && !names.iter().any(|n| n.eq_ignore_ascii_case(&name)) {
                names.push(name);
            }
        }
        if names.is_empty() {
            None
        } else {
            Some(names.join(", "))
        }
    };

    let cast_json = {
        let mut stmt = conn
            .prepare(
                "SELECT p.name
                 FROM credits c JOIN people p ON p.id = c.person_id
                 WHERE c.media_id = ?1 AND c.credit_type = 'cast'
                 ORDER BY c.position ASC, c.id ASC
                 LIMIT 8",
            )
            .map_err(|e| e.to_string())?;
        let rows = stmt
            .query_map(params![media_id], |r| r.get::<_, String>(0))
            .map_err(|e| e.to_string())?;
        let mut names: Vec<String> = Vec::new();
        for row in rows {
            let name = clean_person_name(&row.map_err(|e| e.to_string())?);
            if !name.is_empty() {
                names.push(name);
            }
        }
        serde_json::to_string(&names).unwrap_or_else(|_| "[]".to_string())
    };

    conn.execute(
        "UPDATE media_items SET director = ?1, cast_json = ?2 WHERE id = ?3",
        params![director, cast_json, media_id],
    )
    .map_err(|e| e.to_string())?;
    Ok(())
}

/// Write name-only credits (Cinemeta and other non-TMDB metadata paths).
pub(crate) fn apply_credits_from_names_conn(
    conn: &Connection,
    media_id: i64,
    director: Option<&str>,
    cast: &[String],
) -> Result<(), String> {
    let mut inputs: Vec<CreditInput> = Vec::new();
    if let Some(raw) = director {
        for (idx, name) in split_person_names(raw).into_iter().enumerate() {
            inputs.push(CreditInput {
                person_id: None,
                unlink_tmdb: false,
                tmdb_person_id: None,
                name: Some(name),
                credit_type: "crew".to_string(),
                department: "Directing".to_string(),
                job: "Director".to_string(),
                character: None,
                position: Some(idx as i32),
            });
        }
    }
    for (idx, raw) in cast.iter().enumerate() {
        let name = clean_person_name(raw);
        if name.is_empty() {
            continue;
        }
        inputs.push(CreditInput {
            person_id: None,
            unlink_tmdb: false,
            tmdb_person_id: None,
            name: Some(name),
            credit_type: "cast".to_string(),
            department: "Acting".to_string(),
            job: "Actor".to_string(),
            character: None,
            position: Some(idx as i32),
        });
    }
    replace_media_credits_conn(conn, media_id, &inputs)
}

pub(crate) fn get_media_credits_conn(
    conn: &Connection,
    media_id: i64,
) -> Result<Vec<MediaCredit>, String> {
    if !credits_table_exists(conn) {
        return Ok(Vec::new());
    }
    let mut stmt = conn
        .prepare(
            "SELECT c.id, c.media_id, c.person_id, p.name, p.tmdb_person_id, p.photo_local_path,
                    c.credit_type, c.department, c.job, c.character, c.position
             FROM credits c
             JOIN people p ON p.id = c.person_id
             WHERE c.media_id = ?1
             ORDER BY CASE c.credit_type WHEN 'crew' THEN 0 ELSE 1 END,
                      c.position ASC, c.id ASC",
        )
        .map_err(|e| e.to_string())?;
    let rows = stmt
        .query_map(params![media_id], |row| {
            Ok(MediaCredit {
                id: row.get(0)?,
                media_id: row.get(1)?,
                person_id: row.get(2)?,
                person_name: row.get(3)?,
                tmdb_person_id: row.get(4)?,
                photo_local_path: row.get(5)?,
                credit_type: row.get(6)?,
                department: row.get(7)?,
                job: row.get(8)?,
                character: row.get(9)?,
                position: row.get(10)?,
            })
        })
        .map_err(|e| e.to_string())?;
    let mut out = Vec::new();
    for row in rows {
        out.push(row.map_err(|e| e.to_string())?);
    }
    Ok(out)
}

impl Database {
    /// True when this title's metadata was entered/edited by the user.
    pub fn is_manual_metadata(&self, media_id: i64) -> bool {
        let Ok(conn) = self.conn.lock() else {
            return false;
        };
        conn.query_row(
            "SELECT metadata_source = 'manual' FROM media_items WHERE id = ?1",
            params![media_id],
            |r| r.get::<_, bool>(0),
        )
        .unwrap_or(false)
    }

    pub fn find_person_by_name(&self, name: &str) -> Result<Option<Person>, String> {
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        match find_person_id_by_name_conn(&conn, name)? {
            Some(id) => Ok(Some(get_person_conn(&conn, id)?)),
            None => Ok(None),
        }
    }

    pub fn find_or_create_person_by_name(&self, name: &str) -> Result<i64, String> {
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        find_or_create_person_by_name_conn(&conn, name)
    }

    pub fn upsert_person_from_tmdb(&self, tmdb_id: i64, name: &str) -> Result<i64, String> {
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        upsert_person_from_tmdb_conn(&conn, tmdb_id, name)
    }

    pub fn replace_media_credits(
        &self,
        media_id: i64,
        inputs: &[CreditInput],
    ) -> Result<(), String> {
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        replace_media_credits_conn(&conn, media_id, inputs)
    }

    /// Name-only credit write used by non-TMDB metadata paths.
    pub fn apply_credits_from_names(
        &self,
        media_id: i64,
        director: Option<&str>,
        cast: &[String],
    ) -> Result<(), String> {
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        apply_credits_from_names_conn(&conn, media_id, director, cast)
    }

    pub fn get_media_credits(&self, media_id: i64) -> Result<Vec<MediaCredit>, String> {
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        get_media_credits_conn(&conn, media_id)
    }

    /// Titles that already match this title/type/year (for the create dialog's
    /// duplicate check). Same rule as the duplicate guard in
    /// `create_custom_title`.
    pub fn find_duplicate_titles(
        &self,
        title: &str,
        media_type: &str,
        year: Option<i32>,
        exclude_media_id: Option<i64>,
    ) -> Result<Vec<DuplicateTitleMatch>, String> {
        let clean = clean_title(title);
        if clean.is_empty() {
            return Ok(Vec::new());
        }
        let media_type = normalize_custom_media_type(media_type)?;
        let year = year.filter(|y| *y > 0);
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        let mut stmt = conn
            .prepare(
                "SELECT id, title, media_type, year, COALESCE(metadata_source, 'auto')
                 FROM media_items
                 WHERE LOWER(TRIM(title)) = LOWER(?1)
                   AND media_type = ?2
                   AND ((?3 IS NULL AND year IS NULL) OR year = ?3)
                   AND (?4 IS NULL OR id != ?4)
                 ORDER BY id ASC
                 LIMIT 10",
            )
            .map_err(|e| e.to_string())?;
        let rows = stmt
            .query_map(params![clean, media_type, year, exclude_media_id], |row| {
                Ok(DuplicateTitleMatch {
                    id: row.get(0)?,
                    title: row.get(1)?,
                    media_type: row.get(2)?,
                    year: row.get(3)?,
                    metadata_source: row.get(4)?,
                })
            })
            .map_err(|e| e.to_string())?;
        let mut out = Vec::new();
        for row in rows {
            out.push(row.map_err(|e| e.to_string())?);
        }
        Ok(out)
    }

    /// Create a local custom title (`metadata_source = 'manual'`, no TMDB or
    /// external id) with its credits. An exact duplicate (same lower title,
    /// type and year) returns the existing id instead of creating a new row.
    pub fn create_custom_title(&self, input: &CreateCustomTitleInput) -> Result<i64, String> {
        let title = clean_title(&input.title);
        if title.is_empty() {
            return Err("Title is required".to_string());
        }
        let media_type = normalize_custom_media_type(&input.media_type)?;
        let year = input.year.filter(|y| *y > 0);
        let overview = optional_trimmed(input.overview.as_deref());
        let runtime = input.runtime.filter(|r| *r > 0);
        let genres = crate::db::normalize_genres(input.genres.clone());
        let genres_json = serde_json::to_string(&genres).unwrap_or_else(|_| "[]".to_string());
        let watch_url = normalize_watch_url(input.watch_url.as_deref())?;
        let letterboxd_url = normalize_letterboxd_url(input.letterboxd_url.as_deref())?;

        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        let tx = conn.unchecked_transaction().map_err(|e| e.to_string())?;
        if let Some(existing) = find_exact_duplicate_conn(&tx, &title, &media_type, year)? {
            return Ok(existing);
        }
        let now = chrono::Utc::now().to_rfc3339();
        tx.execute(
            &format!(
                "INSERT INTO media_items
                    (uid, origin, tmdb_id, external_id, media_type, title, year, overview,
                     genres_json, runtime, metadata_source, auto_match_disabled,
                     track_status, want_to_watch, watch_status, watch_url, letterboxd_url,
                     added_at, updated_at)
                 VALUES ({}, 'local', NULL, NULL, ?1, ?2, ?3, ?4, ?5, ?6,
                         'manual', 1, 'none', 0, 'untracked', ?7, ?8, ?9, ?9)",
                NEW_UID_SQL
            ),
            params![
                media_type,
                title,
                year,
                overview,
                genres_json,
                runtime,
                watch_url,
                letterboxd_url,
                now
            ],
        )
        .map_err(|e| e.to_string())?;
        let id = tx.last_insert_rowid();
        replace_media_credits_conn(&tx, id, &input.credits)?;
        tx.commit().map_err(|e| e.to_string())?;
        Ok(id)
    }

    /// Save an imported non-TMDB film (e.g. from Letterboxd) as a local custom
    /// title. An existing row from an older import (matched by its legacy
    /// `letterboxd:` external id, no TMDB id) is upgraded in place; an existing
    /// exact duplicate (e.g. a custom title the user already edited) is reused
    /// untouched with `applied: false`. The where-to-watch link always stays
    /// empty for imports.
    pub fn import_custom_title(
        &self,
        input: &ImportCustomTitleInput,
    ) -> Result<ImportCustomTitleOutcome, String> {
        let title = clean_title(&input.title);
        if title.is_empty() {
            return Err("Title is required".to_string());
        }
        let media_type = normalize_custom_media_type(&input.media_type)?;
        let year = input.year.filter(|y| *y > 0);
        let overview = optional_trimmed(input.overview.as_deref());
        let runtime = input.runtime.filter(|r| *r > 0);
        let genres = crate::db::normalize_genres(input.genres.clone());
        let genres_json = serde_json::to_string(&genres).unwrap_or_else(|_| "[]".to_string());
        let legacy_external_id = optional_trimmed(input.legacy_external_id.as_deref());
        // An import link is best-effort: a malformed value is dropped instead
        // of failing the whole film import.
        let letterboxd_url =
            normalize_letterboxd_url(input.letterboxd_url.as_deref()).unwrap_or(None);

        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        let tx = conn.unchecked_transaction().map_err(|e| e.to_string())?;
        let now = chrono::Utc::now().to_rfc3339();

        // Older Letterboxd imports stored local films with a `letterboxd:...`
        // external id. Such rows are upgraded in place so they become custom
        // titles instead of creating duplicates. Rows matched to TMDB are
        // never touched.
        let mut upgrade_id: Option<i64> = None;
        let mut reuse_id: Option<i64> = None;
        // True when a bare manual custom title from an earlier Letterboxd
        // import is being filled in: keep any where-to-watch link the user set.
        let mut upgrade_bare = false;

        if let Some(legacy_ext) = legacy_external_id.as_deref() {
            if legacy_ext.to_ascii_lowercase().starts_with("letterboxd:") {
                let existing: Option<(i64, Option<i64>)> = tx
                    .query_row(
                        "SELECT id, tmdb_id FROM media_items
                         WHERE external_id = ?1 AND media_type = ?2
                         ORDER BY id ASC
                         LIMIT 1",
                        params![legacy_ext, media_type],
                        |r| Ok((r.get(0)?, r.get(1)?)),
                    )
                    .optional()
                    .map_err(|e| e.to_string())?;
                if let Some((id, tmdb_id)) = existing {
                    if tmdb_id.is_some() {
                        reuse_id = Some(id);
                    } else {
                        upgrade_id = Some(id);
                    }
                }
            }
        }

        if upgrade_id.is_none() && reuse_id.is_none() {
            if let Some(existing) = find_exact_duplicate_conn(&tx, &title, &media_type, year)? {
                // A duplicate created by an older Letterboxd import (no TMDB
                // id, `letterboxd:` external id, automatic metadata) is
                // upgraded too. A bare custom title from a Letterboxd import
                // (manual, linked to Letterboxd, no overview/genres/runtime/
                // poster/credits) is filled in as well; any other existing
                // title (e.g. a custom title the user already edited) is
                // reused untouched.
                let row: Option<(Option<i64>, Option<String>, String, String, String, i64, String, String)> = tx
                    .query_row(
                        "SELECT tmdb_id, external_id, COALESCE(metadata_source, 'auto'),
                                COALESCE(overview, ''), COALESCE(genres_json, '[]'),
                                COALESCE(runtime, 0), COALESCE(poster_local_path, ''),
                                COALESCE(letterboxd_url, '')
                         FROM media_items WHERE id = ?1",
                        params![existing],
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
                    .optional()
                    .map_err(|e| e.to_string())?;
                let mut legacy_letterboxd = false;
                let mut bare_letterboxd_custom = false;
                if let Some((tmdb_id, ext, source, overview, genres_json, runtime, poster, link)) = row {
                    legacy_letterboxd = tmdb_id.is_none()
                        && source != "manual"
                        && ext
                            .as_deref()
                            .map(|e| e.trim().to_ascii_lowercase().starts_with("letterboxd:"))
                            .unwrap_or(false);
                    let genres_empty = serde_json::from_str::<Vec<String>>(&genres_json)
                        .map(|genres| genres.is_empty())
                        .unwrap_or_else(|_| genres_json.trim() == "[]" || genres_json.trim().is_empty());
                    let has_credits = if credits_table_exists(&tx) {
                        tx.query_row(
                            "SELECT EXISTS(SELECT 1 FROM credits WHERE media_id = ?1)",
                            params![existing],
                            |r| r.get::<_, i64>(0),
                        )
                        .map(|v| v != 0)
                        .map_err(|e| e.to_string())?
                    } else {
                        false
                    };
                    bare_letterboxd_custom = tmdb_id.is_none()
                        && source == "manual"
                        && ext.as_deref().map(|e| e.trim().is_empty()).unwrap_or(true)
                        && !link.trim().is_empty()
                        && overview.trim().is_empty()
                        && genres_empty
                        && runtime <= 0
                        && poster.trim().is_empty()
                        && !has_credits;
                }
                if legacy_letterboxd || bare_letterboxd_custom {
                    upgrade_bare = bare_letterboxd_custom && !legacy_letterboxd;
                    upgrade_id = Some(existing);
                } else {
                    reuse_id = Some(existing);
                }
            }
        }

        if let Some(id) = reuse_id {
            // The existing custom title is kept as-is, but never leave an
            // imported title without its Letterboxd link when it has none yet.
            if let Some(url) = letterboxd_url.as_deref() {
                tx.execute(
                    "UPDATE media_items SET letterboxd_url = ?1
                     WHERE id = ?2
                       AND (letterboxd_url IS NULL OR TRIM(letterboxd_url) = '')",
                    params![url, id],
                )
                .map_err(|e| e.to_string())?;
                tx.commit().map_err(|e| e.to_string())?;
            }
            return Ok(ImportCustomTitleOutcome {
                media_id: id,
                applied: false,
            });
        }

        if let Some(id) = upgrade_id {
            tx.execute(
                "UPDATE media_items SET
                    title = ?1,
                    year = ?2,
                    overview = ?3,
                    runtime = ?4,
                    genres_json = ?5,
                    external_id = NULL,
                    metadata_source = 'manual',
                    auto_match_disabled = 1,
                    watch_url = CASE WHEN ?9 = 1 THEN watch_url ELSE NULL END,
                    letterboxd_url = COALESCE(?8, letterboxd_url),
                    updated_at = ?6
                 WHERE id = ?7",
                params![
                    title,
                    year,
                    overview,
                    runtime,
                    genres_json,
                    now,
                    id,
                    letterboxd_url,
                    if upgrade_bare { 1 } else { 0 }
                ],
            )
            .map_err(|e| e.to_string())?;
            if !input.credits.is_empty() {
                replace_media_credits_conn(&tx, id, &input.credits)?;
            }
            tx.commit().map_err(|e| e.to_string())?;
            return Ok(ImportCustomTitleOutcome {
                media_id: id,
                applied: true,
            });
        }

        tx.execute(
            &format!(
                "INSERT INTO media_items
                    (uid, origin, tmdb_id, external_id, media_type, title, year, overview,
                     genres_json, runtime, metadata_source, auto_match_disabled,
                     track_status, want_to_watch, watch_status, watch_url, letterboxd_url,
                     added_at, updated_at)
                 VALUES ({}, 'local', NULL, NULL, ?1, ?2, ?3, ?4, ?5, ?6,
                         'manual', 1, 'none', 0, 'untracked', NULL, ?8, ?7, ?7)",
                NEW_UID_SQL
            ),
            params![
                media_type,
                title,
                year,
                overview,
                genres_json,
                runtime,
                now,
                letterboxd_url
            ],
        )
        .map_err(|e| e.to_string())?;
        let id = tx.last_insert_rowid();
        replace_media_credits_conn(&tx, id, &input.credits)?;
        tx.commit().map_err(|e| e.to_string())?;
        Ok(ImportCustomTitleOutcome {
            media_id: id,
            applied: true,
        })
    }

    /// Edit a local custom title's details and replace its credits. Only
    /// custom titles (manual metadata, no TMDB or external id) are editable;
    /// provider-matched titles keep their TMDB data and are rejected. Media
    /// type, poster, external ids and the auto-match flag are not touched.
    pub fn update_media_details(
        &self,
        media_id: i64,
        input: &UpdateMediaDetailsInput,
    ) -> Result<(), String> {
        let title = clean_title(&input.title);
        if title.is_empty() {
            return Err("Title is required".to_string());
        }
        let original_title = optional_trimmed(input.original_title.as_deref());
        let year = input.year.filter(|y| *y > 0);
        let overview = optional_trimmed(input.overview.as_deref());
        let runtime = input.runtime.filter(|r| *r > 0);
        let genres = crate::db::normalize_genres(input.genres.clone());
        let genres_json = serde_json::to_string(&genres).unwrap_or_else(|_| "[]".to_string());
        let watch_url = normalize_watch_url(input.watch_url.as_deref())?;
        let letterboxd_url = normalize_letterboxd_url(input.letterboxd_url.as_deref())?;

        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        let tx = conn.unchecked_transaction().map_err(|e| e.to_string())?;
        let exists: bool = tx
            .query_row(
                "SELECT EXISTS(SELECT 1 FROM media_items WHERE id = ?1)",
                params![media_id],
                |r| r.get::<_, i64>(0),
            )
            .map(|v| v != 0)
            .map_err(|e| e.to_string())?;
        if !exists {
            return Err(format!("Media item {} not found", media_id));
        }
        if !is_custom_title_metadata_conn(&tx, media_id)? {
            return Err("Only custom titles can be edited".to_string());
        }
        let now = chrono::Utc::now().to_rfc3339();
        tx.execute(
            "UPDATE media_items SET
                title = ?1,
                original_title = ?2,
                year = ?3,
                overview = ?4,
                runtime = ?5,
                genres_json = ?6,
                watch_url = ?7,
                letterboxd_url = ?8,
                metadata_source = 'manual',
                updated_at = ?9
             WHERE id = ?10",
            params![
                title,
                original_title,
                year,
                overview,
                runtime,
                genres_json,
                watch_url,
                letterboxd_url,
                now,
                media_id
            ],
        )
        .map_err(|e| e.to_string())?;
        replace_media_credits_conn(&tx, media_id, &input.credits)?;
        tx.commit().map_err(|e| e.to_string())?;
        Ok(())
    }

    /// Delete a local custom title and its tracking data. Only rows that are
    /// still custom titles (no provider id, no media files) can be deleted;
    /// diary entries stay as detached snapshots.
    pub fn delete_custom_title(&self, media_id: i64) -> Result<(), String> {
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        let tx = conn.unchecked_transaction().map_err(|e| e.to_string())?;
        let exists: bool = tx
            .query_row(
                "SELECT EXISTS(SELECT 1 FROM media_items WHERE id = ?1)",
                params![media_id],
                |r| r.get::<_, i64>(0),
            )
            .map(|v| v != 0)
            .map_err(|e| e.to_string())?;
        if !exists {
            return Err(format!("Media item {} not found", media_id));
        }
        if !is_custom_title_conn(&tx, media_id)? {
            return Err("Only custom titles can be deleted this way".to_string());
        }
        tx.execute(
            "UPDATE torrent_matches SET media_item_id = NULL WHERE media_item_id = ?1",
            params![media_id],
        )
        .map_err(|e| e.to_string())?;
        delete_media_credits_conn(&tx, media_id)?;
        for sql in [
            "DELETE FROM watched_episodes WHERE media_item_id = ?1",
            "DELETE FROM playback_progress WHERE media_item_id = ?1",
            "DELETE FROM custom_list_items WHERE media_item_id = ?1",
            "DELETE FROM media_files WHERE media_item_id = ?1",
            "DELETE FROM want_to_download WHERE external_key = 'media:' || ?1",
        ] {
            tx.execute(sql, params![media_id])
                .map_err(|e| e.to_string())?;
        }
        tx.execute("DELETE FROM media_items WHERE id = ?1", params![media_id])
            .map_err(|e| e.to_string())?;
        tx.commit().map_err(|e| e.to_string())?;
        Ok(())
    }

    /// Every library title credited to this person (any role), one row per
    /// title, with directed/acted flags for the person page role filter.
    pub fn person_library_items(&self, person_id: i64) -> Result<Vec<PersonLocalTitle>, String> {
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        if !credits_table_exists(&conn) {
            return Ok(Vec::new());
        }
        let mut stmt = conn
            .prepare(
                "SELECT mi.id, mi.tmdb_id, mi.imdb_id, mi.media_type, mi.title, mi.year,
                        mi.director, COALESCE(mi.genres_json, '[]'), mi.runtime, mi.overview,
                        mi.track_status, mi.want_to_watch, mi.planned_priority, mi.tier,
                        mi.poster_local_path,
                        EXISTS(SELECT 1 FROM media_files mf WHERE mf.media_item_id = mi.id),
                        EXISTS(SELECT 1 FROM credits c
                               WHERE c.media_id = mi.id AND c.person_id = ?1
                                 AND c.credit_type = 'crew'
                                 AND c.job IN ('Director', 'Creator', 'Series Director')),
                        EXISTS(SELECT 1 FROM credits c
                               WHERE c.media_id = mi.id AND c.person_id = ?1
                                 AND c.credit_type = 'cast'),
                        EXISTS(SELECT 1 FROM want_to_download w
                               WHERE w.media_type = mi.media_type
                                 AND (w.tmdb_id = mi.tmdb_id
                                      OR w.external_key = 'media:' || mi.id))
                 FROM media_items mi
                 WHERE EXISTS(SELECT 1 FROM credits c
                              WHERE c.media_id = mi.id AND c.person_id = ?1)
                 ORDER BY mi.year DESC, mi.title ASC",
            )
            .map_err(|e| e.to_string())?;
        let rows = stmt
            .query_map(params![person_id], |row| {
                let genres_str: String = row.get(7)?;
                Ok((
                    row.get::<_, i64>(0)?,
                    row.get::<_, Option<i64>>(1)?,
                    row.get::<_, Option<String>>(2)?,
                    row.get::<_, String>(3)?,
                    row.get::<_, String>(4)?,
                    row.get::<_, Option<i32>>(5)?,
                    row.get::<_, Option<String>>(6)?,
                    genres_str,
                    row.get::<_, Option<i32>>(8)?,
                    row.get::<_, Option<String>>(9)?,
                    row.get::<_, Option<String>>(10)?,
                    row.get::<_, i64>(11)?,
                    row.get::<_, Option<String>>(12)?,
                    row.get::<_, Option<String>>(13)?,
                    row.get::<_, Option<String>>(14)?,
                    row.get::<_, i64>(15)?,
                    row.get::<_, i64>(16)?,
                    row.get::<_, i64>(17)?,
                    row.get::<_, i64>(18)?,
                ))
            })
            .map_err(|e| e.to_string())?;
        let mut out = Vec::new();
        for row in rows {
            let (
                media_id,
                tmdb_id,
                imdb_id,
                media_type,
                title,
                year,
                director,
                genres_json,
                runtime,
                overview,
                track_status,
                want_to_watch_raw,
                planned_priority,
                tier,
                poster_local_path,
                on_disk,
                directed,
                acted,
                in_wishlist,
            ) = row.map_err(|e| e.to_string())?;
            let genres: Vec<String> = serde_json::from_str(&genres_json).unwrap_or_default();
            let item = DiscoverItem {
                tmdb_id: tmdb_id.unwrap_or(0),
                media_type,
                title,
                year,
                director,
                genres,
                runtime,
                overview,
                poster_url: None,
                imdb_id,
                in_library_id: Some(media_id),
                on_disk: on_disk > 0,
                track_status,
                want_to_watch: false,
                planned_priority,
                tier,
                in_wishlist: in_wishlist > 0,
                poster_local_path,
            };
            let want_to_watch = want_to_watch_raw != 0
                || item.track_status.as_deref() == Some("planned");
            let key = person_local_title_key(&item, media_id);
            out.push(PersonLocalTitle {
                key,
                item: DiscoverItem {
                    want_to_watch,
                    ..item
                },
                directed: directed > 0,
                acted: acted > 0,
            });
        }
        Ok(out)
    }

    pub fn person_library_titles(&self, person_id: i64) -> Result<Vec<PersonLibraryTitle>, String> {
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        let mut stmt = conn
            .prepare(
                "SELECT c.media_id, c.credit_type, c.department, c.job
                 FROM credits c
                 JOIN media_items mi ON mi.id = c.media_id
                 WHERE c.person_id = ?1
                 ORDER BY CASE c.credit_type WHEN 'crew' THEN 0 ELSE 1 END,
                          c.position ASC, c.id ASC",
            )
            .map_err(|e| e.to_string())?;
        let rows = stmt
            .query_map(params![person_id], |row| {
                Ok(PersonLibraryTitle {
                    media_id: row.get(0)?,
                    credit_type: row.get(1)?,
                    department: row.get(2)?,
                    job: row.get(3)?,
                })
            })
            .map_err(|e| e.to_string())?;
        let mut out = Vec::new();
        for row in rows {
            out.push(row.map_err(|e| e.to_string())?);
        }
        Ok(out)
    }

    pub fn get_person(&self, person_id: i64) -> Result<Person, String> {
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        get_person_conn(&conn, person_id)
    }

    pub fn create_person(
        &self,
        name: &str,
        biography: Option<&str>,
        tmdb_person_id: Option<i64>,
    ) -> Result<Person, String> {
        let clean = clean_person_name(name);
        if clean.is_empty() {
            return Err("Person name is required".to_string());
        }
        let biography = biography
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(str::to_string);
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        let now = chrono::Utc::now().to_rfc3339();

        let id = if let Some(tid) = tmdb_person_id {
            if let Some(owner) = conn
                .query_row(
                    "SELECT id FROM people WHERE tmdb_person_id = ?1",
                    params![tid],
                    |r| r.get::<_, i64>(0),
                )
                .optional()
                .map_err(|e| e.to_string())?
            {
                owner
            } else if let Some(existing) = find_person_id_by_name_conn(&conn, &clean)? {
                let existing_tid: Option<i64> = conn
                    .query_row(
                        "SELECT tmdb_person_id FROM people WHERE id = ?1",
                        params![existing],
                        |r| r.get(0),
                    )
                    .map_err(|e| e.to_string())?;
                if existing_tid.is_some() && existing_tid != Some(tid) {
                    return Err(
                        "A person with this name is already linked to a different TMDB person"
                            .to_string(),
                    );
                }
                conn.execute(
                    "UPDATE people SET tmdb_person_id = ?1, updated_at = ?2 WHERE id = ?3",
                    params![tid, now, existing],
                )
                .map_err(|e| e.to_string())?;
                existing
            } else {
                conn.execute(
                    &format!(
                        "INSERT INTO people (uid, name, tmdb_person_id, biography, origin, created_at, updated_at)
                         VALUES ({}, ?1, ?2, ?3, 'local', ?4, ?4)",
                        NEW_UID_SQL
                    ),
                    params![clean, tid, biography, now],
                )
                .map_err(|e| e.to_string())?;
                conn.last_insert_rowid()
            }
        } else if let Some(existing) = find_person_id_by_name_conn(&conn, &clean)? {
            existing
        } else {
            conn.execute(
                &format!(
                    "INSERT INTO people (uid, name, biography, origin, created_at, updated_at)
                     VALUES ({}, ?1, ?2, 'local', ?3, ?3)",
                    NEW_UID_SQL
                ),
                params![clean, biography, now],
            )
            .map_err(|e| e.to_string())?;
            conn.last_insert_rowid()
        };

        if let Some(bio) = biography {
            let _ = conn.execute(
                "UPDATE people SET biography = ?1, updated_at = ?2
                 WHERE id = ?3 AND (biography IS NULL OR biography = '')",
                params![bio, now, id],
            );
        }
        get_person_conn(&conn, id)
    }

    pub fn update_person(
        &self,
        person_id: i64,
        name: &str,
        biography: Option<&str>,
    ) -> Result<Person, String> {
        let clean = clean_person_name(name);
        if clean.is_empty() {
            return Err("Person name is required".to_string());
        }
        let biography = biography
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(str::to_string);
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        let _ = get_person_conn(&conn, person_id)?;
        if let Some(other) = find_person_id_by_name_conn(&conn, &clean)? {
            if other != person_id {
                return Err(format!("A person named '{}' already exists", clean));
            }
        }
        let now = chrono::Utc::now().to_rfc3339();
        conn.execute(
            "UPDATE people SET name = ?1, biography = ?2, updated_at = ?3 WHERE id = ?4",
            params![clean, biography, now, person_id],
        )
        .map_err(|e| e.to_string())?;
        get_person_conn(&conn, person_id)
    }

    /// Link a local person (by id, or by exact name) to a TMDB person id.
    pub fn link_person(
        &self,
        person_id: Option<i64>,
        name: Option<&str>,
        tmdb_person_id: i64,
    ) -> Result<Person, String> {
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        let now = chrono::Utc::now().to_rfc3339();

        let owner: Option<i64> = conn
            .query_row(
                "SELECT id FROM people WHERE tmdb_person_id = ?1",
                params![tmdb_person_id],
                |r| r.get::<_, i64>(0),
            )
            .optional()
            .map_err(|e| e.to_string())?;

        let target = if let Some(pid) = person_id {
            let _ = get_person_conn(&conn, pid)?;
            pid
        } else {
            let clean = clean_person_name(name.unwrap_or(""));
            if clean.is_empty() {
                return Err("Person name is required".to_string());
            }
            if let Some(existing) = find_person_id_by_name_conn(&conn, &clean)? {
                existing
            } else {
                if let Some(owner_id) = owner {
                    return Err(format!(
                        "This TMDB person is already linked to another person (#{})",
                        owner_id
                    ));
                }
                conn.execute(
                    &format!(
                        "INSERT INTO people (uid, name, tmdb_person_id, origin, created_at, updated_at)
                         VALUES ({}, ?1, ?2, 'local', ?3, ?3)",
                        NEW_UID_SQL
                    ),
                    params![clean, tmdb_person_id, now],
                )
                .map_err(|e| e.to_string())?;
                return get_person_conn(&conn, conn.last_insert_rowid());
            }
        };

        if let Some(owner_id) = owner {
            if owner_id != target {
                return Err(format!(
                    "This TMDB person is already linked to another person (#{})",
                    owner_id
                ));
            }
            return get_person_conn(&conn, target);
        }

        conn.execute(
            "UPDATE people SET tmdb_person_id = ?1, updated_at = ?2 WHERE id = ?3",
            params![tmdb_person_id, now, target],
        )
        .map_err(|e| e.to_string())?;
        get_person_conn(&conn, target)
    }

    pub fn unlink_person_tmdb(&self, person_id: i64) -> Result<Person, String> {
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        let _ = get_person_conn(&conn, person_id)?;
        let now = chrono::Utc::now().to_rfc3339();
        conn.execute(
            "UPDATE people SET tmdb_person_id = NULL, updated_at = ?1 WHERE id = ?2",
            params![now, person_id],
        )
        .map_err(|e| e.to_string())?;
        get_person_conn(&conn, person_id)
    }

    pub fn delete_person(&self, person_id: i64) -> Result<(), String> {
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        let _ = get_person_conn(&conn, person_id)?;
        let credit_count: i64 = conn
            .query_row(
                "SELECT COUNT(*) FROM credits WHERE person_id = ?1",
                params![person_id],
                |r| r.get(0),
            )
            .map_err(|e| e.to_string())?;
        if credit_count > 0 {
            return Err(
                "Cannot delete a person who is still credited on titles".to_string(),
            );
        }
        conn.execute("DELETE FROM people WHERE id = ?1", params![person_id])
            .map_err(|e| e.to_string())?;
        Ok(())
    }

    pub fn list_people_with_counts(
        &self,
        query: Option<&str>,
        limit: Option<i64>,
    ) -> Result<Vec<PersonSummary>, String> {
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        let search = query.map(str::trim).unwrap_or("").to_string();
        let limit = limit.unwrap_or(20).clamp(1, 200);
        let mut stmt = conn
            .prepare(
                "SELECT p.id, COALESCE(p.uid, ''), p.name, p.tmdb_person_id,
                        p.photo_local_path, COALESCE(p.origin, 'local'),
                        (SELECT COUNT(DISTINCT c.media_id) FROM credits c WHERE c.person_id = p.id)
                 FROM people p
                 WHERE (?1 = '' OR p.name LIKE '%' || ?1 || '%' COLLATE NOCASE)
                 ORDER BY 7 DESC, p.name COLLATE NOCASE ASC, p.id ASC
                 LIMIT ?2",
            )
            .map_err(|e| e.to_string())?;
        let rows = stmt
            .query_map(params![search, limit], |row| {
                Ok(PersonSummary {
                    id: row.get(0)?,
                    uid: row.get(1)?,
                    name: row.get(2)?,
                    tmdb_person_id: row.get(3)?,
                    photo_local_path: row.get(4)?,
                    origin: row.get(5)?,
                    title_count: row.get(6)?,
                })
            })
            .map_err(|e| e.to_string())?;
        let mut out = Vec::new();
        for row in rows {
            out.push(row.map_err(|e| e.to_string())?);
        }
        Ok(out)
    }

    /// Convert a provider-matched title into a local custom title in place.
    /// The row keeps its id, so entries, credits, lists, files, tracking state
    /// and screenshots stay attached. Idempotent: a custom title is left
    /// unchanged. Returns true when the row was changed.
    pub fn convert_media_to_custom_title(&self, media_id: i64) -> Result<bool, String> {
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        let exists: Option<i64> = conn
            .query_row(
                "SELECT id FROM media_items WHERE id = ?1",
                params![media_id],
                |r| r.get(0),
            )
            .optional()
            .map_err(|e| e.to_string())?;
        if exists.is_none() {
            return Err("Title not found".to_string());
        }
        if is_custom_title_metadata_conn(&conn, media_id)? {
            return Ok(false);
        }
        let now = chrono::Utc::now().to_rfc3339();
        conn.execute(
            "UPDATE media_items SET
                tmdb_id = NULL,
                imdb_id = NULL,
                external_id = NULL,
                metadata_source = 'manual',
                auto_match_disabled = 1,
                updated_at = ?1
             WHERE id = ?2",
            params![now, media_id],
        )
        .map_err(|e| e.to_string())?;
        Ok(true)
    }

    /// Local people credited as director/creator on the given titles who are
    /// not linked to TMDB. Used after a Letterboxd import to offer one-click
    /// linking; linking itself is always manual. Ordered by title count, then
    /// name.
    pub fn unlinked_directors_for_media(
        &self,
        media_ids: &[i64],
    ) -> Result<Vec<UnlinkedDirector>, String> {
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        if media_ids.is_empty() || !credits_table_exists(&conn) {
            return Ok(Vec::new());
        }
        let mut totals: std::collections::HashMap<i64, (String, i64)> =
            std::collections::HashMap::new();
        for chunk in media_ids.chunks(400) {
            let placeholders = vec!["?"; chunk.len()].join(",");
            let sql = format!(
                "SELECT p.id, p.name, COUNT(DISTINCT c.media_id)
                 FROM credits c
                 JOIN people p ON p.id = c.person_id
                 WHERE c.media_id IN ({})
                   AND c.credit_type = 'crew'
                   AND {}
                   AND p.tmdb_person_id IS NULL
                 GROUP BY p.id, p.name",
                placeholders, DIRECTOR_JOB_FILTER
            );
            let mut stmt = conn.prepare(&sql).map_err(|e| e.to_string())?;
            let rows = stmt
                .query_map(rusqlite::params_from_iter(chunk.iter()), |row| {
                    Ok((
                        row.get::<_, i64>(0)?,
                        row.get::<_, String>(1)?,
                        row.get::<_, i64>(2)?,
                    ))
                })
                .map_err(|e| e.to_string())?;
            for row in rows {
                let (person_id, name, count) = row.map_err(|e| e.to_string())?;
                let entry = totals.entry(person_id).or_insert((name, 0));
                entry.1 += count;
            }
        }
        let mut out: Vec<UnlinkedDirector> = totals
            .into_iter()
            .map(|(person_id, (name, film_count))| UnlinkedDirector {
                person_id,
                name,
                film_count,
            })
            .collect();
        out.sort_by(|a, b| {
            b.film_count
                .cmp(&a.film_count)
                .then_with(|| {
                    a.name
                        .to_lowercase()
                        .cmp(&b.name.to_lowercase())
                })
                .then_with(|| a.person_id.cmp(&b.person_id))
        });
        Ok(out)
    }

    pub fn list_library_people(&self) -> Result<Vec<PersonSummary>, String> {
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        let mut stmt = conn
            .prepare(
                "SELECT p.id, COALESCE(p.uid, ''), p.name, p.tmdb_person_id,
                        p.photo_local_path, COALESCE(p.origin, 'local'),
                        (SELECT COUNT(DISTINCT c.media_id) FROM credits c WHERE c.person_id = p.id)
                 FROM people p
                 ORDER BY p.name COLLATE NOCASE ASC, p.id ASC",
            )
            .map_err(|e| e.to_string())?;
        let rows = stmt
            .query_map([], |row| {
                Ok(PersonSummary {
                    id: row.get(0)?,
                    uid: row.get(1)?,
                    name: row.get(2)?,
                    tmdb_person_id: row.get(3)?,
                    photo_local_path: row.get(4)?,
                    origin: row.get(5)?,
                    title_count: row.get(6)?,
                })
            })
            .map_err(|e| e.to_string())?;
        let mut out = Vec::new();
        for row in rows {
            out.push(row.map_err(|e| e.to_string())?);
        }
        Ok(out)
    }
}
