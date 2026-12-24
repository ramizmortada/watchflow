use super::status::{tracker_to_legacy_status, TrackStatusSource, LastWatchedRule, ApplyStatusOptions, apply_track_status};
use super::Database;
use crate::models::*;
use rusqlite::{params, OptionalExtension};
use chrono::Utc;
use std::collections::{BTreeSet};

pub fn derive_entry_kind(body: Option<&str>, tier: Option<&str>, is_review: bool) -> &'static str {
    let has_text = body.map(|b| !b.trim().is_empty()).unwrap_or(false);
    if has_text && (is_review || tier.map(|t| !t.trim().is_empty()).unwrap_or(false)) {
        "review"
    } else if has_text {
        "note"
    } else {
        "log"
    }
}

fn normalize_diary_tier(raw: Option<&str>) -> Option<&str> {
    raw.map(str::trim)
        .filter(|t| matches!(*t, "favorite" | "loved" | "liked" | "mixed" | "disliked"))
}

fn normalize_diary_body(raw: Option<&str>) -> Option<&str> {
    raw.map(str::trim).filter(|b| !b.is_empty())
}

/// Trims tags, drops empties, strips a leading `#`, and removes duplicates
/// case-insensitively while preserving first-seen order.
pub fn normalize_tag_list(raw: &[String]) -> Vec<String> {
    let mut out = Vec::new();
    let mut seen = std::collections::HashSet::new();
    for tag in raw {
        let clean = tag.trim().trim_start_matches('#').trim();
        if clean.is_empty() {
            continue;
        }
        if seen.insert(clean.to_lowercase()) {
            out.push(clean.to_string());
        }
    }
    out
}

pub fn tags_from_json(raw: Option<&str>) -> Vec<String> {
    raw.and_then(|s| serde_json::from_str::<Vec<String>>(s).ok())
        .map(|list| normalize_tag_list(&list))
        .unwrap_or_default()
}

pub fn tags_to_json(tags: &[String]) -> String {
    serde_json::to_string(&normalize_tag_list(tags)).unwrap_or_else(|_| "[]".to_string())
}

/// Existing entry fields inspected by the "fill missing info only" import mode.
#[derive(Debug, Clone)]
pub struct ExistingDiaryFields {
    pub tier: Option<String>,
    pub body: Option<String>,
    pub is_review: bool,
    pub has_spoilers: bool,
    pub is_rewatch: bool,
    pub tags: Vec<String>,
}

/// Fields the fill mode would write. Only fields that are blank/false on the
/// existing entry are ever set; non-empty values are never replaced.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct DiaryFillUpdate {
    pub tier: Option<String>,
    pub body: Option<String>,
    pub is_review: bool,
    pub has_spoilers: bool,
    pub is_rewatch: bool,
    pub tags: Vec<String>,
}

pub fn compute_diary_fill(
    existing: &ExistingDiaryFields,
    input: &ImportDiaryEntryInput,
) -> Option<DiaryFillUpdate> {
    let tier_blank = existing
        .tier
        .as_deref()
        .map(|t| t.trim().is_empty())
        .unwrap_or(true);
    let body_blank = existing
        .body
        .as_deref()
        .map(|b| b.trim().is_empty())
        .unwrap_or(true);

    let tier = if tier_blank {
        normalize_diary_tier(input.tier.as_deref()).map(str::to_string)
    } else {
        None
    };
    let body = if body_blank {
        normalize_diary_body(input.body.as_deref()).map(str::to_string)
    } else {
        None
    };
    let body_present = !body_blank || body.is_some();
    let is_review = body_present && !existing.is_review && input.is_review.unwrap_or(false);
    let has_spoilers = body_present && !existing.has_spoilers && input.has_spoilers.unwrap_or(false);
    let is_rewatch = !existing.is_rewatch && input.is_rewatch.unwrap_or(false);
    let tags = if existing.tags.is_empty() {
        normalize_tag_list(input.tags.as_deref().unwrap_or(&[]))
    } else {
        Vec::new()
    };

    if tier.is_none() && body.is_none() && !is_review && !has_spoilers && !is_rewatch && tags.is_empty() {
        None
    } else {
        Some(DiaryFillUpdate {
            tier,
            body,
            is_review,
            has_spoilers,
            is_rewatch,
            tags,
        })
    }
}

fn format_month_label(ym: &str) -> String {
    if ym.len() < 7 {
        return ym.to_string();
    }
    let year = &ym[0..4];
    let month_name = match &ym[5..7] {
        "01" => "January",
        "02" => "February",
        "03" => "March",
        "04" => "April",
        "05" => "May",
        "06" => "June",
        "07" => "July",
        "08" => "August",
        "09" => "September",
        "10" => "October",
        "11" => "November",
        "12" => "December",
        _ => return ym.to_string(),
    };
    format!("{} {}", month_name, year)
}

impl Database {
    /// Saves a diary entry and applies its status to the title through the
    /// shared status helper. `episodes` is the show's TMDB episode list (used
    /// only when the entry completes a TV show). An entry with no status (or
    /// status `none`) leaves status, ticks, files and bookmarks untouched.
    pub fn save_entry(
        &self,
        input: &SaveEntryInput,
        episodes: &[EpisodeSeed],
    ) -> Result<SaveEntryResult, String> {
        if let Some(ref b) = input.body {
            if b.len() > 20_000 {
                return Err("Entry body too long (max 20,000 chars).".to_string());
            }
        }
        let now = Utc::now().to_rfc3339();
        let logged_date = input
            .logged_date
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty());
        let date_precision = logged_date.map(|d| {
            input
                .date_precision
                .as_deref()
                .filter(|p| matches!(*p, "day" | "month" | "year"))
                .unwrap_or(if d.len() == 4 {
                    "year"
                } else if d.len() == 7 {
                    "month"
                } else {
                    "day"
                })
        });
        let status = input
            .status
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty());
        let tier = input
            .tier
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty());
        let body = input
            .body
            .as_deref()
            .map(|s| s.to_string())
            .filter(|s| !s.trim().is_empty());
        let is_rewatch = input.is_rewatch.unwrap_or(false);
        let is_review = input.is_review.unwrap_or(false);
        let has_spoilers = input.has_spoilers.unwrap_or(false);
        let tags_json: Option<String> = input.tags.as_ref().map(|t| tags_to_json(t));

        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        // Snapshot of the title for this entry; None when the title has been
        // removed from the library (editing a detached entry still works).
        let media_snapshot: Option<(String, String, Option<i32>, Option<String>, Option<i32>)> = conn
            .query_row(
                "SELECT title, media_type, year, poster_local_path, runtime
                 FROM media_items WHERE id = ?1",
                params![input.media_item_id],
                |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?, r.get(4)?)),
            )
            .optional()
            .map_err(|e| e.to_string())?;
        let entry_id = if let Some(eid) = input.entry_id {
            conn.execute(
                "UPDATE entries
                 SET status = ?1,
                     logged_date = ?2,
                     date_precision = ?3,
                     is_rewatch = ?4,
                     tier = ?5,
                     body = ?6,
                     is_review = ?7,
                     has_spoilers = ?8,
                     tags_json = COALESCE(?9, tags_json),
                     updated_at = ?10,
                     sync_dirty = 1
                 WHERE id = ?11",
                params![
                    status,
                    logged_date,
                    date_precision,
                    if is_rewatch { 1 } else { 0 },
                    tier,
                    body,
                    if is_review { 1 } else { 0 },
                    if has_spoilers { 1 } else { 0 },
                    tags_json,
                    now,
                    eid
                ],
            )
            .map_err(|e| e.to_string())?;
            eid
        } else {
            let snapshot = media_snapshot
                .as_ref()
                .ok_or_else(|| "Title not found".to_string())?;
            conn.execute(
                "INSERT INTO entries
                    (media_item_id, status, logged_date, date_precision, is_rewatch, tier, body,
                     is_review, has_spoilers, created_at, updated_at, sync_dirty,
                     snapshot_title, snapshot_media_type, snapshot_year,
                     snapshot_poster_local_path, snapshot_runtime, tags_json)
                 VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?10, 1, ?11, ?12, ?13, ?14, ?15, ?16)",
                params![
                    input.media_item_id,
                    status,
                    logged_date,
                    date_precision,
                    if is_rewatch { 1 } else { 0 },
                    tier,
                    body,
                    if is_review { 1 } else { 0 },
                    if has_spoilers { 1 } else { 0 },
                    now,
                    snapshot.0,
                    snapshot.1,
                    snapshot.2,
                    snapshot.3,
                    snapshot.4,
                    tags_json.clone().unwrap_or_else(|| "[]".to_string())
                ],
            )
            .map_err(|e| e.to_string())?;
            conn.last_insert_rowid()
        };

        // Sync entry → media_items (Musubi rule: rating with no status implies completed)
        // Sync entry -> media_items (Musubi rule: a rating/tier with no status
        // implies Completed for any title not already Completed; an explicit
        // status in the same entry always wins). Every change of status goes
        // through the shared helper; a plain log (no status and no tier)
        // changes nothing about the title's status, ticks, files or bookmarks.
        // Detached entries (title removed from the library) skip this sync.
        let prev: Option<(String, i64)> = conn
            .query_row(
                "SELECT track_status, want_to_watch FROM media_items WHERE id = ?1",
                params![input.media_item_id],
                |r| Ok((r.get(0)?, r.get(1)?)),
            )
            .optional()
            .map_err(|e| e.to_string())?;

        let outcome = if let Some((prev_status, prev_want)) = prev {
            let requested_status = status.filter(|s| *s != "none");
            let implies_completed =
                requested_status.is_none() && tier.is_some() && prev_status != "completed";
            let target_status = requested_status.or(if implies_completed {
                Some("completed")
            } else {
                None
            });

            if let Some(target_status) = target_status {
                let next_want = if target_status == "completed" {
                    false
                } else {
                    prev_want != 0
                };
                let last_watched = match target_status {
                    "in_progress" | "completed" => LastWatchedRule::Set(&now),
                    "none" | "planned" => LastWatchedRule::Clear,
                    _ => LastWatchedRule::Keep,
                };
                let (outcome, snapshot) = apply_track_status(
                    &conn,
                    input.media_item_id,
                    &ApplyStatusOptions {
                        status: target_status,
                        source: TrackStatusSource::User,
                        want_to_watch: Some(next_want),
                        planned_priority: None,
                        tier,
                        episodes: if target_status == "completed" { episodes } else { &[] },
                        last_watched,
                    },
                    &now,
                )?;
                {
                    let mut undo = self.manual_undo.lock().map_err(|e| e.to_string())?;
                    undo.remove(&input.media_item_id);
                    if outcome.can_undo {
                        if let Some(snap) = snapshot {
                            undo.insert(input.media_item_id, snap);
                        }
                    }
                }
                outcome
            } else {
                if tier.is_some() {
                    conn.execute(
                        "UPDATE media_items
                         SET tier = COALESCE(?1, tier), updated_at = ?2, sync_dirty = 1
                         WHERE id = ?3",
                        params![tier, now, input.media_item_id],
                    )
                    .map_err(|e| e.to_string())?;
                }
                TrackStatusOutcome {
                    previous_status: prev_status.clone(),
                    status: prev_status,
                    added_episodes: Vec::new(),
                    can_undo: false,
                }
            }
        } else {
            TrackStatusOutcome {
                previous_status: "none".to_string(),
                status: "none".to_string(),
                added_episodes: Vec::new(),
                can_undo: false,
            }
        };

        Ok(SaveEntryResult { entry_id, outcome })
    }

    pub fn delete_entry(&self, entry_id: i64) -> Result<(), String> {
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        // Deleting an entry never deletes the title or alters its current status/tier (Musubi rule)
        conn.execute("DELETE FROM entries WHERE id = ?1", params![entry_id])
            .map_err(|e| e.to_string())?;
        Ok(())
    }

    /// Delete several entries in one transaction. Titles and their status/tier
    /// are never touched. Returns how many rows were actually removed.
    pub fn bulk_delete_entries(&self, entry_ids: &[i64]) -> Result<usize, String> {
        if entry_ids.is_empty() {
            return Ok(0);
        }
        let mut conn = self.conn.lock().map_err(|e| e.to_string())?;
        let tx = conn.transaction().map_err(|e| e.to_string())?;
        let mut deleted = 0usize;
        for id in entry_ids {
            deleted += tx
                .execute("DELETE FROM entries WHERE id = ?1", params![id])
                .map_err(|e| e.to_string())?;
        }
        tx.commit().map_err(|e| e.to_string())?;
        Ok(deleted)
    }

    pub fn list_entries_for_media(&self, media_item_id: i64) -> Result<Vec<Entry>, String> {
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        let mut stmt = conn
            .prepare(
                "SELECT id, media_item_id, status, logged_date, date_precision, is_rewatch,
                        tier, body, is_review, has_spoilers, created_at, updated_at, sync_dirty,
                        tags_json
                 FROM entries
                 WHERE media_item_id = ?1
                 ORDER BY COALESCE(logged_date, created_at) DESC, created_at DESC",
            )
            .map_err(|e| e.to_string())?;
        let rows = stmt
            .query_map(params![media_item_id], |r| {
                let body: Option<String> = r.get(7)?;
                let tier: Option<String> = r.get(6)?;
                let is_review = r.get::<_, i64>(8)? != 0;
                let entry_kind =
                    derive_entry_kind(body.as_deref(), tier.as_deref(), is_review).to_string();
                Ok(Entry {
                    id: r.get(0)?,
                    media_item_id: r.get(1)?,
                    status: r.get(2)?,
                    logged_date: r.get(3)?,
                    date_precision: r.get(4)?,
                    is_rewatch: r.get::<_, i64>(5)? != 0,
                    tier,
                    body,
                    is_review,
                    has_spoilers: r.get::<_, i64>(9)? != 0,
                    tags: tags_from_json(r.get::<_, Option<String>>(13)?.as_deref()),
                    entry_kind,
                    created_at: r.get(10)?,
                    updated_at: r.get(11)?,
                    sync_dirty: r.get::<_, i64>(12)? != 0,
                })
            })
            .map_err(|e| e.to_string())?;
        let mut out = Vec::new();
        for r in rows {
            out.push(r.map_err(|e| e.to_string())?);
        }
        Ok(out)
    }

    pub fn get_unified_diary(&self, query: &DiaryQuery) -> Result<DiaryResponse, String> {
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        let mut stmt = conn
            .prepare(
                "SELECT e.id, e.media_item_id,
                        COALESCE(mi.media_type, e.snapshot_media_type, 'movie'),
                        COALESCE(mi.title, e.snapshot_title, 'Unknown'),
                        COALESCE(mi.year, e.snapshot_year),
                        COALESCE(mi.poster_local_path, e.snapshot_poster_local_path),
                        e.status, e.logged_date, e.date_precision, e.is_rewatch,
                        e.tier, e.body, e.is_review, e.has_spoilers, e.created_at, e.updated_at,
                        CASE WHEN mi.id IS NULL THEN 0 ELSE 1 END, e.tags_json
                 FROM entries e
                 LEFT JOIN media_items mi ON mi.id = e.media_item_id
                 WHERE e.status IS NOT NULL AND e.status != ''
                   AND e.logged_date IS NOT NULL AND e.logged_date != ''
                 ORDER BY e.logged_date DESC, e.created_at DESC
                 LIMIT 500",
            )
            .map_err(|e| e.to_string())?;
        let rows = stmt
            .query_map([], |r| {
                let body: Option<String> = r.get(11)?;
                let tier: Option<String> = r.get(10)?;
                let is_review = r.get::<_, i64>(12)? != 0;
                let entry_kind =
                    derive_entry_kind(body.as_deref(), tier.as_deref(), is_review).to_string();
                Ok(DiaryEntryItem {
                    id: r.get(0)?,
                    media_item_id: r.get(1)?,
                    media_exists: r.get::<_, i64>(16)? != 0,
                    media_type: r.get(2)?,
                    title: r.get(3)?,
                    year: r.get(4)?,
                    poster_local_path: r.get(5)?,
                    status: r.get(6)?,
                    logged_date: r.get(7)?,
                    date_precision: r.get(8)?,
                    is_rewatch: r.get::<_, i64>(9)? != 0,
                    tier,
                    body,
                    is_review,
                    has_spoilers: r.get::<_, i64>(13)? != 0,
                    tags: tags_from_json(r.get::<_, Option<String>>(17)?.as_deref()),
                    entry_kind,
                    created_at: r.get(14)?,
                    updated_at: r.get(15)?,
                })
            })
            .map_err(|e| e.to_string())?;

        let mut all_items = Vec::new();
        for r in rows {
            all_items.push(r.map_err(|e| e.to_string())?);
        }

        let mut years_set = BTreeSet::<i32>::new();
        let mut months_map = std::collections::BTreeMap::<String, usize>::new();
        let mut total_logs = 0usize;
        let mut total_reviews = 0usize;
        let mut total_rewatches = 0usize;

        for item in &all_items {
            if let Some(ref d) = item.logged_date {
                if d.len() >= 4 {
                    if let Ok(y) = d[0..4].parse::<i32>() {
                        years_set.insert(y);
                    }
                }
                if d.len() >= 7 {
                    let ym = d[0..7].to_string();
                    *months_map.entry(ym).or_insert(0) += 1;
                }
            }
            if item.entry_kind == "log" {
                total_logs += 1;
            } else {
                total_reviews += 1;
            }
            if item.is_rewatch {
                total_rewatches += 1;
            }
        }

        let available_years: Vec<i32> = years_set.into_iter().rev().collect();
        let available_months: Vec<DiaryMonthOption> = months_map
            .into_iter()
            .rev()
            .map(|(key, count)| DiaryMonthOption {
                label: format_month_label(&key),
                key,
                count,
            })
            .collect();

        let search_lc = query.search.as_ref().map(|s| s.trim().to_lowercase());
        let items: Vec<DiaryEntryItem> = all_items
            .into_iter()
            .filter(|e| {
                if let Some(ref mt) = query.media_type {
                    if !mt.is_empty() && mt != "all" && e.media_type != *mt {
                        return false;
                    }
                }
                if let Some(ref et) = query.entry_type {
                    match et.as_str() {
                        "logs_only" if e.entry_kind != "log" => return false,
                        "reviews_only" if e.entry_kind == "log" => return false,
                        _ => {}
                    }
                }
                if let Some(ref t) = query.tier {
                    if !t.is_empty() && t != "all" {
                        if t == "unrated" {
                            if e.tier.is_some() {
                                return false;
                            }
                        } else if e.tier.as_deref() != Some(t.as_str()) {
                            return false;
                        }
                    }
                }
                if let Some(ref m) = query.month {
                    if !m.is_empty() && m != "all" {
                        if !e
                            .logged_date
                            .as_deref()
                            .map(|d| d.starts_with(m.as_str()))
                            .unwrap_or(false)
                        {
                            return false;
                        }
                    }
                } else if let Some(y) = query.year {
                    let prefix = y.to_string();
                    if !e
                        .logged_date
                        .as_deref()
                        .map(|d| d.starts_with(&prefix))
                        .unwrap_or(false)
                    {
                        return false;
                    }
                }
                if query.rewatches_only == Some(true) && !e.is_rewatch {
                    return false;
                }
                if let Some(ref q) = search_lc {
                    if !q.is_empty() {
                        let in_title = e.title.to_lowercase().contains(q);
                        let in_body = e
                            .body
                            .as_deref()
                            .map(|b| b.to_lowercase().contains(q))
                            .unwrap_or(false);
                        if !in_title && !in_body {
                            return false;
                        }
                    }
                }
                true
            })
            .collect();

        Ok(DiaryResponse {
            items,
            available_years,
            available_months,
            total_logs,
            total_reviews,
            total_rewatches,
        })
    }

    /// All diary rows with just the fields needed to derive watch dates.
    /// Not capped by the list views' 500-row limit.
    pub fn list_diary_activity(&self) -> Result<Vec<DiaryActivityRow>, String> {
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        let mut stmt = conn
            .prepare("SELECT media_item_id, logged_date, created_at FROM entries")
            .map_err(|e| e.to_string())?;
        let rows = stmt
            .query_map([], |r| {
                Ok(DiaryActivityRow {
                    media_item_id: r.get(0)?,
                    logged_date: r.get(1)?,
                    created_at: r.get(2)?,
                })
            })
            .map_err(|e| e.to_string())?;
        let mut out = Vec::new();
        for row in rows {
            out.push(row.map_err(|e| e.to_string())?);
        }
        Ok(out)
    }

    pub fn list_all_entries(&self, query: &EntriesQuery) -> Result<Vec<DiaryEntryItem>, String> {
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        let order_sql = if query.sort_by.as_deref() == Some("oldest") {
            "ORDER BY COALESCE(NULLIF(e.logged_date, ''), substr(e.created_at, 1, 10)) ASC, e.created_at ASC, e.id ASC"
        } else {
            "ORDER BY COALESCE(NULLIF(e.logged_date, ''), substr(e.created_at, 1, 10)) DESC, e.created_at DESC, e.id DESC"
        };
        let sql = format!(
            "SELECT e.id, e.media_item_id,
                    COALESCE(mi.media_type, e.snapshot_media_type, 'movie'),
                    COALESCE(mi.title, e.snapshot_title, 'Unknown'),
                    COALESCE(mi.year, e.snapshot_year),
                    COALESCE(mi.poster_local_path, e.snapshot_poster_local_path),
                    e.status, e.logged_date, e.date_precision, e.is_rewatch,
                    e.tier, e.body, e.is_review, e.has_spoilers, e.created_at, e.updated_at,
                    CASE WHEN mi.id IS NULL THEN 0 ELSE 1 END, e.tags_json
             FROM entries e
             LEFT JOIN media_items mi ON mi.id = e.media_item_id
             {}
             LIMIT 500",
            order_sql
        );
        let mut stmt = conn.prepare(&sql).map_err(|e| e.to_string())?;
        let rows = stmt
            .query_map([], |r| {
                let body: Option<String> = r.get(11)?;
                let tier: Option<String> = r.get(10)?;
                let is_review = r.get::<_, i64>(12)? != 0;
                let entry_kind =
                    derive_entry_kind(body.as_deref(), tier.as_deref(), is_review).to_string();
                Ok(DiaryEntryItem {
                    id: r.get(0)?,
                    media_item_id: r.get(1)?,
                    media_exists: r.get::<_, i64>(16)? != 0,
                    media_type: r.get(2)?,
                    title: r.get(3)?,
                    year: r.get(4)?,
                    poster_local_path: r.get(5)?,
                    status: r.get(6)?,
                    logged_date: r.get(7)?,
                    date_precision: r.get(8)?,
                    is_rewatch: r.get::<_, i64>(9)? != 0,
                    tier,
                    body,
                    is_review,
                    has_spoilers: r.get::<_, i64>(13)? != 0,
                    tags: tags_from_json(r.get::<_, Option<String>>(17)?.as_deref()),
                    entry_kind,
                    created_at: r.get(14)?,
                    updated_at: r.get(15)?,
                })
            })
            .map_err(|e| e.to_string())?;

        let mut all_items = Vec::new();
        for r in rows {
            all_items.push(r.map_err(|e| e.to_string())?);
        }

        let search_lc = query.search.as_ref().map(|s| s.trim().to_lowercase());
        let filtered = all_items
            .into_iter()
            .filter(|e| {
                if let Some(ref mt) = query.media_type {
                    if !mt.is_empty() && mt != "all" && e.media_type != *mt {
                        return false;
                    }
                }
                if let Some(ref et) = query.entry_type {
                    match et.as_str() {
                        "logs_only" if e.entry_kind != "log" => return false,
                        "reviews_only" if e.entry_kind == "log" => return false,
                        _ => {}
                    }
                }
                if let Some(ref st) = query.status {
                    if !st.is_empty() && st != "all" && e.status.as_deref() != Some(st.as_str()) {
                        return false;
                    }
                }
                if let Some(ref t) = query.tier {
                    if !t.is_empty() && t != "all" {
                        if t == "unrated" {
                            if e.tier.is_some() {
                                return false;
                            }
                        } else if e.tier.as_deref() != Some(t.as_str()) {
                            return false;
                        }
                    }
                }
                if let Some(ref q) = search_lc {
                    if !q.is_empty() {
                        let in_title = e.title.to_lowercase().contains(q);
                        let in_body = e
                            .body
                            .as_deref()
                            .map(|b| b.to_lowercase().contains(q))
                            .unwrap_or(false);
                        if !in_title && !in_body {
                            return false;
                        }
                    }
                }
                true
            })
            .collect();
        Ok(filtered)
    }

    pub fn apply_imported_tracker_fields(
        &self,
        media_id: i64,
        status: Option<&str>,
        want_to_watch: Option<bool>,
        planned_priority: Option<&str>,
        tier: Option<&str>,
        added_at: Option<&str>,
        completed_at: Option<&str>,
        skip_existing: bool,
    ) -> Result<bool, String> {
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        let (prev_status, prev_want, prev_priority, prev_tier, prev_added, prev_completed): (
            String,
            i64,
            Option<String>,
            Option<String>,
            String,
            Option<String>,
        ) = conn
            .query_row(
                "SELECT track_status, want_to_watch, planned_priority, tier, added_at, completed_at FROM media_items WHERE id = ?1",
                params![media_id],
                |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?, r.get(4)?, r.get(5)?)),
            )
            .map_err(|e| e.to_string())?;

        let already_tracked = prev_status != "none" || prev_want != 0 || prev_tier.is_some();
        if skip_existing && already_tracked {
            return Ok(false);
        }

        let now = Utc::now().to_rfc3339();
        let next_status = status
            .filter(|s| {
                matches!(
                    *s,
                    "none" | "in_progress" | "planned" | "completed" | "on_hold" | "dropped"
                )
            })
            .unwrap_or(prev_status.as_str());
        // Completed titles never go back on Want to Watch (a watchlist import
        // that runs over an already-watched title keeps it Completed).
        let next_want = if next_status == "completed" {
            false
        } else {
            want_to_watch.unwrap_or(if next_status == "planned" {
                true
            } else {
                prev_want != 0
            })
        };
        let is_planned = next_status == "planned" || next_want;
        let next_priority: Option<&str> = if is_planned {
            planned_priority
                .filter(|p| matches!(*p, "up_next" | "high" | "normal"))
                .or(prev_priority.as_deref())
        } else {
            None
        };
        let next_tier = tier
            .filter(|t| {
                matches!(
                    *t,
                    "favorite" | "loved" | "liked" | "mixed" | "disliked"
                )
            })
            .or(prev_tier.as_deref());
        let next_added = added_at
            .filter(|s| !s.trim().is_empty())
            .unwrap_or(prev_added.as_str());
        let next_comp = if next_status == "completed" {
            completed_at
                .filter(|s| !s.trim().is_empty())
                .map(|s| s.to_string())
                .or(prev_completed)
                .or_else(|| Some(now.clone()))
        } else {
            None
        };
        let legacy_status = tracker_to_legacy_status(next_status, next_want);

        conn.execute(
            "UPDATE media_items
             SET track_status = ?1,
                 watch_status = ?2,
                 want_to_watch = ?3,
                 planned_priority = ?4,
                 tier = ?5,
                 added_at = ?6,
                 completed_at = ?7,
                 last_watched_at = COALESCE(?7, last_watched_at),
                 updated_at = ?8,
                 sync_dirty = 1
             WHERE id = ?9",
            params![
                next_status,
                legacy_status,
                if next_want { 1 } else { 0 },
                next_priority,
                next_tier,
                next_added,
                next_comp,
                now,
                media_id
            ],
        )
        .map_err(|e| e.to_string())?;
        Ok(true)
    }

    /// Batch-imports diary rows (Letterboxd diary, later reviews) without
    /// touching any title status/tier — title fields are applied separately by
    /// the tracker import. Dedupe key: same title + effective logged date
    /// (`COALESCE(NULLIF(logged_date, ''), created_at date)`).
    ///
    /// - `mode == "skip"` (default): an existing matching entry is untouched.
    /// - `mode == "fill"`: existing matching entries only receive fields they
    ///   are missing (tier, body, review/spoiler/rewatch flags); non-empty
    ///   values are never replaced.
    pub fn import_diary_entries(
        &self,
        inputs: &[ImportDiaryEntryInput],
        mode: &str,
    ) -> Result<ImportDiaryEntriesResult, String> {
        let fill_mode = mode == "fill";
        let now = Utc::now().to_rfc3339();
        let today = now[..10].to_string();
        let mut conn = self.conn.lock().map_err(|e| e.to_string())?;
        let tx = conn.transaction().map_err(|e| e.to_string())?;
        let mut result = ImportDiaryEntriesResult::default();

        for input in inputs {
            let body = normalize_diary_body(input.body.as_deref());
            if let Some(b) = body {
                if b.len() > 20_000 {
                    return Err("Entry body too long (max 20,000 chars).".to_string());
                }
            }
            let tier = normalize_diary_tier(input.tier.as_deref());
            let logged = input
                .logged_date
                .as_deref()
                .map(str::trim)
                .filter(|s| !s.is_empty());
            let effective = logged.unwrap_or(today.as_str());
            let precision = logged.map(|d| {
                input
                    .date_precision
                    .as_deref()
                    .filter(|p| matches!(*p, "day" | "month" | "year"))
                    .unwrap_or(if d.len() == 4 {
                        "year"
                    } else if d.len() == 7 {
                        "month"
                    } else {
                        "day"
                    })
            });

            let snapshot: Option<(String, String, Option<i32>, Option<String>, Option<i32>)> = tx
                .query_row(
                    "SELECT title, media_type, year, poster_local_path, runtime
                     FROM media_items WHERE id = ?1",
                    params![input.media_item_id],
                    |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?, r.get(4)?)),
                )
                .optional()
                .map_err(|e| e.to_string())?;
            let Some(snapshot) = snapshot else {
                result.skipped += 1;
                continue;
            };

            let existing: Option<(i64, Option<String>, Option<String>, bool, bool, bool, Option<String>)> = tx
                .query_row(
                    "SELECT id, tier, body, is_review, has_spoilers, is_rewatch, tags_json
                     FROM entries
                     WHERE media_item_id = ?1
                       AND COALESCE(NULLIF(TRIM(logged_date), ''), substr(created_at, 1, 10)) = ?2
                     ORDER BY id LIMIT 1",
                    params![input.media_item_id, effective],
                    |r| {
                        Ok((
                            r.get(0)?,
                            r.get(1)?,
                            r.get(2)?,
                            r.get::<_, i64>(3)? != 0,
                            r.get::<_, i64>(4)? != 0,
                            r.get::<_, i64>(5)? != 0,
                            r.get(6)?,
                        ))
                    },
                )
                .optional()
                .map_err(|e| e.to_string())?;

            let imported_tags = normalize_tag_list(input.tags.as_deref().unwrap_or(&[]));

            if let Some((entry_id, prev_tier, prev_body, prev_is_review, prev_has_spoilers, prev_is_rewatch, prev_tags_json)) = existing {
                if !fill_mode {
                    result.skipped += 1;
                    continue;
                }
                let existing_fields = ExistingDiaryFields {
                    tier: prev_tier.clone(),
                    body: prev_body.clone(),
                    is_review: prev_is_review,
                    has_spoilers: prev_has_spoilers,
                    is_rewatch: prev_is_rewatch,
                    tags: tags_from_json(prev_tags_json.as_deref()),
                };
                let Some(fill) = compute_diary_fill(&existing_fields, input) else {
                    result.skipped += 1;
                    continue;
                };
                let next_tier = fill.tier.clone().or(prev_tier);
                let next_body = fill.body.clone().or(prev_body);
                let next_is_review = prev_is_review || fill.is_review;
                let next_has_spoilers = prev_has_spoilers || fill.has_spoilers;
                let next_is_rewatch = prev_is_rewatch || fill.is_rewatch;
                let next_tags_json = if fill.tags.is_empty() {
                    prev_tags_json.unwrap_or_else(|| "[]".to_string())
                } else {
                    tags_to_json(&fill.tags)
                };
                tx.execute(
                    "UPDATE entries
                     SET tier = ?1, body = ?2, is_review = ?3, has_spoilers = ?4,
                         is_rewatch = ?5, tags_json = ?6, updated_at = ?7, sync_dirty = 1
                     WHERE id = ?8",
                    params![
                        next_tier,
                        next_body,
                        if next_is_review { 1 } else { 0 },
                        if next_has_spoilers { 1 } else { 0 },
                        if next_is_rewatch { 1 } else { 0 },
                        next_tags_json,
                        now,
                        entry_id
                    ],
                )
                .map_err(|e| e.to_string())?;
                result.updated += 1;
                continue;
            }

            let is_rewatch = input.is_rewatch.unwrap_or(false);
            let is_review = input.is_review.unwrap_or(false) && body.is_some();
            let has_spoilers = input.has_spoilers.unwrap_or(false) && body.is_some();
            tx.execute(
                "INSERT INTO entries
                    (media_item_id, status, logged_date, date_precision, is_rewatch, tier, body,
                     is_review, has_spoilers, created_at, updated_at, sync_dirty,
                     snapshot_title, snapshot_media_type, snapshot_year,
                     snapshot_poster_local_path, snapshot_runtime, tags_json)
                 VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?10, 1, ?11, ?12, ?13, ?14, ?15, ?16)",
                params![
                    input.media_item_id,
                    Some("completed"),
                    logged,
                    precision,
                    if is_rewatch { 1 } else { 0 },
                    tier,
                    body,
                    if is_review { 1 } else { 0 },
                    if has_spoilers { 1 } else { 0 },
                    now,
                    snapshot.0,
                    snapshot.1,
                    snapshot.2,
                    snapshot.3,
                    snapshot.4,
                    tags_to_json(&imported_tags)
                ],
            )
            .map_err(|e| e.to_string())?;
            result.inserted += 1;
        }

        tx.commit().map_err(|e| e.to_string())?;
        Ok(result)
    }

    pub fn import_watched_episodes(
        &self,
        media_item_id: i64,
        episodes: &[ImportEpisodeInput],
    ) -> Result<usize, String> {
        if episodes.is_empty() {
            return Ok(0);
        }
        let mut conn = self.conn.lock().map_err(|e| e.to_string())?;
        let now = Utc::now().to_rfc3339();
        let tx = conn.transaction().map_err(|e| e.to_string())?;
        let mut inserted = 0usize;
        let mut latest_pair: Option<(i32, i32)> = None;

        for ep in episodes {
            let wat = ep
                .watched_at
                .as_deref()
                .filter(|s| !s.trim().is_empty())
                .unwrap_or(&now);
            let changed = tx
                .execute(
                    "INSERT OR IGNORE INTO watched_episodes
                        (media_item_id, season_number, episode_number, episode_title, watched_at)
                     VALUES (?1, ?2, ?3, ?4, ?5)",
                    params![
                        media_item_id,
                        ep.season_number,
                        ep.episode_number,
                        ep.episode_title,
                        wat
                    ],
                )
                .map_err(|e| e.to_string())?;
            inserted += changed;
            if changed > 0 {
                // A newly ticked playable clears its own bookmark.
                tx.execute(
                    "DELETE FROM playback_progress
                     WHERE media_item_id = ?1 AND season_number = ?2 AND episode_number = ?3",
                    params![media_item_id, ep.season_number, ep.episode_number],
                )
                .map_err(|e| e.to_string())?;
            }
            tx.execute(
                "UPDATE media_files SET watched = 1, last_watched_at = ?1
                 WHERE media_item_id = ?2 AND season = ?3 AND episode = ?4",
                params![wat, media_item_id, ep.season_number, ep.episode_number],
            )
            .map_err(|e| e.to_string())?;
            let cand = (ep.season_number, ep.episode_number);
            if latest_pair.map(|p| cand > p).unwrap_or(true) {
                latest_pair = Some(cand);
            }
        }
        if let Some((ls, le)) = latest_pair {
            tx.execute(
                "UPDATE media_items SET last_watched_season = ?1, last_watched_episode = ?2 WHERE id = ?3",
                params![ls, le, media_item_id],
            )
            .map_err(|e| e.to_string())?;
        }
        tx.commit().map_err(|e| e.to_string())?;
        self.recompute_media_watch_status(&conn, media_item_id, Some(&now))?;
        Ok(inserted)
    }
}
