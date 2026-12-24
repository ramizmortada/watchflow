use super::entries::{normalize_tag_list, tags_from_json, tags_to_json};
use super::Database;
use crate::models::*;
use rusqlite::{params, OptionalExtension, Transaction};
use std::collections::{HashMap, HashSet};

/// Tables that carry a `tags_json` column. Tag management never touches any
/// other column (body, tier, entry_kind, etc.), so tag-only entries stay valid.
const TAGGED_TABLES: [&str; 2] = ["entries", "custom_lists"];

fn single_tag(raw: &str, label: &str) -> Result<String, String> {
    normalize_tag_list(&[raw.to_string()])
        .into_iter()
        .next()
        .ok_or_else(|| format!("{label} cannot be empty"))
}

fn load_tag_rows(tx: &Transaction<'_>, table: &str) -> Result<Vec<(i64, Vec<String>)>, String> {
    let sql = format!(
        "SELECT id, tags_json FROM {table} WHERE tags_json IS NOT NULL AND TRIM(tags_json) NOT IN ('', '[]') ORDER BY id"
    );
    let mut stmt = tx.prepare(&sql).map_err(|e| e.to_string())?;
    let rows = stmt
        .query_map([], |r| {
            let id: i64 = r.get(0)?;
            let raw: Option<String> = r.get(1)?;
            Ok((id, tags_from_json(raw.as_deref())))
        })
        .map_err(|e| e.to_string())?;
    let mut out = Vec::new();
    for row in rows {
        out.push(row.map_err(|e| e.to_string())?);
    }
    Ok(out)
}

fn write_tag_row(
    tx: &Transaction<'_>,
    table: &str,
    id: i64,
    tags: &[String],
) -> Result<(), String> {
    let sql = format!("UPDATE {table} SET tags_json = ?1 WHERE id = ?2");
    tx.execute(&sql, params![tags_to_json(tags), id])
        .map_err(|e| e.to_string())?;
    Ok(())
}

/// Remove tags first, then append new ones (deduped case-insensitively).
/// A tag present in both lists ends up added, so "add wins".
fn apply_tag_changes(existing: &[String], add: &[String], remove: &[String]) -> Vec<String> {
    let remove_keys: HashSet<String> = normalize_tag_list(remove)
        .into_iter()
        .map(|t| t.to_lowercase())
        .collect();
    let mut out: Vec<String> = existing
        .iter()
        .filter(|t| !remove_keys.contains(&t.to_lowercase()))
        .cloned()
        .collect();
    let mut seen: HashSet<String> = out.iter().map(|t| t.to_lowercase()).collect();
    for tag in normalize_tag_list(add) {
        if seen.insert(tag.to_lowercase()) {
            out.push(tag);
        }
    }
    normalize_tag_list(&out)
}

impl Database {
    fn bulk_update_tags_in(
        &self,
        table: &str,
        ids: &[i64],
        add_tags: &[String],
        remove_tags: &[String],
    ) -> Result<usize, String> {
        if ids.is_empty() || (add_tags.is_empty() && remove_tags.is_empty()) {
            return Ok(0);
        }
        let mut conn = self.conn.lock().map_err(|e| e.to_string())?;
        let tx = conn.transaction().map_err(|e| e.to_string())?;
        let select_sql = format!("SELECT tags_json FROM {table} WHERE id = ?1");
        let mut matched = 0usize;
        for id in ids {
            let raw: Option<Option<String>> = tx
                .query_row(&select_sql, params![id], |r| r.get(0))
                .optional()
                .map_err(|e| e.to_string())?;
            let Some(raw) = raw else { continue };
            matched += 1;
            let existing = tags_from_json(raw.as_deref());
            let next = apply_tag_changes(&existing, add_tags, remove_tags);
            if next != existing {
                write_tag_row(&tx, table, *id, &next)?;
            }
        }
        tx.commit().map_err(|e| e.to_string())?;
        Ok(matched)
    }

    /// Add and/or remove tags on several diary entries. Only `tags_json` is
    /// written, so bodies, tiers and tag-only entries are left untouched.
    pub fn bulk_update_entry_tags(
        &self,
        entry_ids: &[i64],
        add_tags: &[String],
        remove_tags: &[String],
    ) -> Result<usize, String> {
        self.bulk_update_tags_in("entries", entry_ids, add_tags, remove_tags)
    }

    /// Add and/or remove tags on several custom lists.
    pub fn bulk_update_list_tags(
        &self,
        list_ids: &[i64],
        add_tags: &[String],
        remove_tags: &[String],
    ) -> Result<usize, String> {
        self.bulk_update_tags_in("custom_lists", list_ids, add_tags, remove_tags)
    }

    /// Every tag in use across diary entries and custom lists, with the number
    /// of items carrying it. Deduped case-insensitively (first casing wins),
    /// sorted by count desc then name asc.
    pub fn list_all_tags(&self) -> Result<Vec<TagSummary>, String> {
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        let mut counts: HashMap<String, (String, i64)> = HashMap::new();
        for table in TAGGED_TABLES {
            let sql = format!(
                "SELECT tags_json FROM {table} WHERE tags_json IS NOT NULL AND TRIM(tags_json) NOT IN ('', '[]') ORDER BY id"
            );
            let mut stmt = conn.prepare(&sql).map_err(|e| e.to_string())?;
            let rows = stmt
                .query_map([], |r| r.get::<_, Option<String>>(0))
                .map_err(|e| e.to_string())?;
            for row in rows {
                let raw = row.map_err(|e| e.to_string())?;
                for tag in tags_from_json(raw.as_deref()) {
                    let key = tag.to_lowercase();
                    let entry = counts
                        .entry(key)
                        .or_insert_with(|| (tag.clone(), 0));
                    entry.1 += 1;
                }
            }
        }
        let mut out: Vec<TagSummary> = counts
            .into_values()
            .map(|(name, count)| TagSummary { name, count })
            .collect();
        out.sort_by(|a, b| {
            b.count
                .cmp(&a.count)
                .then_with(|| a.name.to_lowercase().cmp(&b.name.to_lowercase()))
                .then_with(|| a.name.cmp(&b.name))
        });
        Ok(out)
    }

    /// Rename a tag everywhere (case-insensitive match). If the new name already
    /// exists on an item, the two are merged/deduped keeping the first position.
    pub fn rename_tag(&self, old_tag: &str, new_tag: &str) -> Result<(), String> {
        let old_name = single_tag(old_tag, "Tag name")?;
        let new_name = single_tag(new_tag, "New tag name")?;
        let old_key = old_name.to_lowercase();

        let mut conn = self.conn.lock().map_err(|e| e.to_string())?;
        let tx = conn.transaction().map_err(|e| e.to_string())?;
        let mut matched = 0usize;
        for table in TAGGED_TABLES {
            for (id, tags) in load_tag_rows(&tx, table)? {
                if !tags.iter().any(|t| t.to_lowercase() == old_key) {
                    continue;
                }
                matched += 1;
                let renamed: Vec<String> = tags
                    .iter()
                    .map(|t| {
                        if t.to_lowercase() == old_key {
                            new_name.clone()
                        } else {
                            t.clone()
                        }
                    })
                    .collect();
                write_tag_row(&tx, table, id, &normalize_tag_list(&renamed))?;
            }
        }
        if matched == 0 {
            return Err(format!("Tag \"{old_name}\" was not found"));
        }
        tx.commit().map_err(|e| e.to_string())?;
        Ok(())
    }

    /// Remove a tag from every diary entry and custom list.
    pub fn delete_tag(&self, tag: &str) -> Result<(), String> {
        let clean = single_tag(tag, "Tag name")?;
        let key = clean.to_lowercase();

        let mut conn = self.conn.lock().map_err(|e| e.to_string())?;
        let tx = conn.transaction().map_err(|e| e.to_string())?;
        let mut matched = 0usize;
        for table in TAGGED_TABLES {
            for (id, tags) in load_tag_rows(&tx, table)? {
                if !tags.iter().any(|t| t.to_lowercase() == key) {
                    continue;
                }
                matched += 1;
                let remaining: Vec<String> = tags
                    .into_iter()
                    .filter(|t| t.to_lowercase() != key)
                    .collect();
                write_tag_row(&tx, table, id, &normalize_tag_list(&remaining))?;
            }
        }
        if matched == 0 {
            return Err(format!("Tag \"{clean}\" was not found"));
        }
        tx.commit().map_err(|e| e.to_string())?;
        Ok(())
    }
}
