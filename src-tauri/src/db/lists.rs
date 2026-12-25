use super::entries::{tags_from_json, tags_to_json};
use super::Database;
use crate::models::*;
use rusqlite::{params, Connection};
use chrono::Utc;

impl Database {
    fn slugify_list_name(name: &str) -> String {
        let mut slug = String::new();
        let mut prev_dash = false;
        for ch in name.trim().to_lowercase().chars() {
            if ch.is_ascii_alphanumeric() {
                slug.push(ch);
                prev_dash = false;
            } else if !prev_dash && !slug.is_empty() {
                slug.push('-');
                prev_dash = true;
            }
        }
        let slug = slug.trim_matches('-').to_string();
        if slug.is_empty() {
            "list".to_string()
        } else {
            slug
        }
    }

    fn next_unique_list_slug(&self, conn: &Connection, base_name: &str) -> Result<String, String> {
        let base = Self::slugify_list_name(base_name);
        let mut candidate = base.clone();
        let mut suffix = 2usize;
        loop {
            let exists: bool = conn
                .query_row(
                    "SELECT EXISTS(SELECT 1 FROM custom_lists WHERE slug = ?1)",
                    params![&candidate],
                    |r| r.get(0),
                )
                .map_err(|e| e.to_string())?;
            if !exists {
                return Ok(candidate);
            }
            candidate = format!("{}-{}", base, suffix);
            suffix += 1;
        }
    }

    fn normalize_list_mode(mode: &str) -> &'static str {
        match mode.trim().to_lowercase().as_str() {
            "ranked" => "ranked",
            "tiered" => "tiered",
            _ => "standard",
        }
    }

    fn normalize_list_type(list_type: &str) -> &'static str {
        match list_type.trim().to_lowercase().as_str() {
            "person" => "person",
            _ => "media",
        }
    }

    fn normalize_list_tier(tier: Option<&str>) -> Option<String> {
        let t = tier?.trim().to_lowercase();
        match t.as_str() {
            "favorite" | "loved" | "liked" | "mixed" | "disliked" => Some(t),
            _ => None,
        }
    }

    fn fetch_list_summary_by_id(
        &self,
        conn: &Connection,
        list_id: i64,
    ) -> Result<CustomListSummary, String> {
        let mut row = conn
            .query_row(
                "SELECT cl.id, cl.name, cl.slug, cl.description, cl.list_mode,
                        COALESCE(cl.list_type, 'media') AS list_type,
                        cl.default_view_mode, cl.default_group_by, cl.created_at, cl.updated_at,
                        COALESCE(cl.tags_json, '[]') AS tags_json,
                        CASE
                          WHEN COALESCE(cl.list_type, 'media') = 'person' THEN
                            (SELECT COUNT(*) FROM custom_list_people clp WHERE clp.list_id = cl.id)
                          ELSE
                            (SELECT COUNT(*) FROM custom_list_items cli WHERE cli.list_id = cl.id)
                        END AS item_count
                 FROM custom_lists cl
                 WHERE cl.id = ?1",
                params![list_id],
                |r| {
                    let tags_json: String = r.get(10)?;
                    Ok(CustomListSummary {
                        id: r.get(0)?,
                        name: r.get(1)?,
                        slug: r.get(2)?,
                        description: r.get(3)?,
                        tags: tags_from_json(Some(tags_json.as_str())),
                        list_mode: r.get(4)?,
                        list_type: r.get(5)?,
                        default_view_mode: r.get(6)?,
                        default_group_by: r.get(7)?,
                        created_at: r.get(8)?,
                        updated_at: r.get(9)?,
                        item_count: r.get(11)?,
                        preview_posters: Vec::new(),
                    })
                },
            )
            .map_err(|e| format!("List not found: {}", e))?;

        let posters: Vec<Option<String>> = if row.list_type == "person" {
            let mut poster_stmt = conn
                .prepare(
                    "SELECT profile_url
                     FROM custom_list_people
                     WHERE list_id = ?1
                     ORDER BY sort_order ASC, added_at ASC
                     LIMIT 4",
                )
                .map_err(|e| e.to_string())?;
            poster_stmt
                .query_map(params![list_id], |r| r.get::<_, Option<String>>(0))
                .map_err(|e| e.to_string())?
                .filter_map(|r| r.ok())
                .collect()
        } else {
            let mut poster_stmt = conn
                .prepare(
                    "SELECT mi.poster_local_path
                     FROM custom_list_items cli
                     JOIN media_items mi ON mi.id = cli.media_item_id
                     WHERE cli.list_id = ?1
                     ORDER BY cli.sort_order ASC, cli.added_at ASC
                     LIMIT 4",
                )
                .map_err(|e| e.to_string())?;
            poster_stmt
                .query_map(params![list_id], |r| r.get::<_, Option<String>>(0))
                .map_err(|e| e.to_string())?
                .filter_map(|r| r.ok())
                .collect()
        };
        row.preview_posters = posters;
        Ok(row)
    }

    pub fn list_custom_lists(&self) -> Result<Vec<CustomListSummary>, String> {
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        let mut stmt = conn
            .prepare("SELECT id FROM custom_lists ORDER BY updated_at DESC, id DESC")
            .map_err(|e| e.to_string())?;
        let ids: Vec<i64> = stmt
            .query_map([], |r| r.get(0))
            .map_err(|e| e.to_string())?
            .filter_map(|r| r.ok())
            .collect();
        drop(stmt);

        let mut lists = Vec::with_capacity(ids.len());
        for id in ids {
            if let Ok(summary) = self.fetch_list_summary_by_id(&conn, id) {
                lists.push(summary);
            }
        }
        Ok(lists)
    }

    pub fn create_custom_list(
        &self,
        name: &str,
        description: Option<&str>,
        tags: Option<&[String]>,
        list_mode: &str,
        list_type: &str,
    ) -> Result<CustomListSummary, String> {
        let clean_name = name.trim();
        if clean_name.is_empty() {
            return Err("List name cannot be empty".to_string());
        }
        let clean_desc = description
            .map(|d| d.trim().to_string())
            .filter(|d| !d.is_empty());
        let clean_tags = tags_to_json(tags.unwrap_or(&[]));
        let mode = Self::normalize_list_mode(list_mode);
        let ltype = Self::normalize_list_type(list_type);
        let default_view = "minimal";
        let default_group = if mode == "tiered" { "curator_tier" } else { "none" };
        let now = Utc::now().to_rfc3339();

        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        let slug = self.next_unique_list_slug(&conn, clean_name)?;
        conn.execute(
            "INSERT INTO custom_lists (name, slug, description, list_mode, list_type, default_view_mode, default_group_by, created_at, updated_at, tags_json)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10)",
            params![clean_name, slug, clean_desc, mode, ltype, default_view, default_group, now, now, clean_tags],
        )
        .map_err(|e| e.to_string())?;
        let id = conn.last_insert_rowid();
        self.fetch_list_summary_by_id(&conn, id)
    }

    pub fn update_custom_list(
        &self,
        list_id: i64,
        name: &str,
        description: Option<&str>,
        tags: Option<&[String]>,
        list_mode: &str,
        default_view_mode: Option<&str>,
        default_group_by: Option<&str>,
    ) -> Result<CustomListSummary, String> {
        let clean_name = name.trim();
        if clean_name.is_empty() {
            return Err("List name cannot be empty".to_string());
        }
        let clean_desc = description
            .map(|d| d.trim().to_string())
            .filter(|d| !d.is_empty());
        let mode = Self::normalize_list_mode(list_mode);
        let now = Utc::now().to_rfc3339();

        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        let existing = self.fetch_list_summary_by_id(&conn, list_id)?;
        let view_mode = default_view_mode
            .map(|v| v.trim().to_string())
            .filter(|v| matches!(v.as_str(), "minimal" | "detailed" | "mini" | "notes"))
            .unwrap_or(existing.default_view_mode);
        let group_by = default_group_by
            .map(|g| g.trim().to_string())
            .filter(|g| {
                matches!(
                    g.as_str(),
                    "none" | "curator_tier" | "status" | "media_type" | "decade" | "department"
                )
            })
            .unwrap_or(existing.default_group_by);
        let clean_tags = match tags {
            Some(list) => tags_to_json(list),
            None => tags_to_json(&existing.tags),
        };

        conn.execute(
            "UPDATE custom_lists
             SET name = ?1, description = ?2, list_mode = ?3, default_view_mode = ?4, default_group_by = ?5, updated_at = ?6, tags_json = ?7
             WHERE id = ?8",
            params![clean_name, clean_desc, mode, view_mode, group_by, now, clean_tags, list_id],
        )
        .map_err(|e| e.to_string())?;
        self.fetch_list_summary_by_id(&conn, list_id)
    }

    pub fn delete_custom_list(&self, list_id: i64) -> Result<(), String> {
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        conn.execute("DELETE FROM custom_lists WHERE id = ?1", params![list_id])
            .map_err(|e| e.to_string())?;
        Ok(())
    }

    /// Delete several custom lists in one transaction (their items cascade).
    pub fn bulk_delete_custom_lists(&self, list_ids: &[i64]) -> Result<usize, String> {
        if list_ids.is_empty() {
            return Ok(0);
        }
        let mut conn = self.conn.lock().map_err(|e| e.to_string())?;
        let tx = conn.transaction().map_err(|e| e.to_string())?;
        let mut deleted = 0usize;
        for id in list_ids {
            deleted += tx
                .execute("DELETE FROM custom_lists WHERE id = ?1", params![id])
                .map_err(|e| e.to_string())?;
        }
        tx.commit().map_err(|e| e.to_string())?;
        Ok(deleted)
    }

    /// Switch several custom lists between standard and ranked in one
    /// transaction. Returns how many list rows were updated.
    pub fn bulk_update_custom_list_mode(
        &self,
        list_ids: &[i64],
        list_mode: &str,
    ) -> Result<usize, String> {
        if list_ids.is_empty() {
            return Ok(0);
        }
        let mode = Self::normalize_list_mode(list_mode);
        let now = Utc::now().to_rfc3339();
        let mut conn = self.conn.lock().map_err(|e| e.to_string())?;
        let tx = conn.transaction().map_err(|e| e.to_string())?;
        let mut updated = 0usize;
        for id in list_ids {
            updated += tx
                .execute(
                    "UPDATE custom_lists SET list_mode = ?1, updated_at = ?2 WHERE id = ?3",
                    params![mode, now, id],
                )
                .map_err(|e| e.to_string())?;
        }
        tx.commit().map_err(|e| e.to_string())?;
        Ok(updated)
    }

    pub fn duplicate_custom_list(
        &self,
        list_id: i64,
        new_name: Option<&str>,
    ) -> Result<CustomListSummary, String> {
        let now = Utc::now().to_rfc3339();
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        let src = self.fetch_list_summary_by_id(&conn, list_id)?;
        let target_name = new_name
            .map(|n| n.trim().to_string())
            .filter(|n| !n.is_empty())
            .unwrap_or_else(|| format!("{} (Copy)", src.name));
        let slug = self.next_unique_list_slug(&conn, &target_name)?;

        conn.execute(
            "INSERT INTO custom_lists (name, slug, description, list_mode, list_type, default_view_mode, default_group_by, created_at, updated_at, tags_json)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10)",
            params![
                target_name,
                slug,
                src.description,
                src.list_mode,
                src.list_type,
                src.default_view_mode,
                src.default_group_by,
                now,
                now,
                tags_to_json(&src.tags)
            ],
        )
        .map_err(|e| e.to_string())?;
        let new_id = conn.last_insert_rowid();

        if src.list_type == "person" {
            conn.execute(
                "INSERT INTO custom_list_people (list_id, tmdb_person_id, name, department, known_for, profile_url, notes, tier, sort_order, added_at)
                 SELECT ?1, tmdb_person_id, name, department, known_for, profile_url, notes, tier, sort_order, ?2
                 FROM custom_list_people
                 WHERE list_id = ?3
                 ORDER BY sort_order ASC, id ASC",
                params![new_id, now, list_id],
            )
            .map_err(|e| e.to_string())?;
        } else {
            conn.execute(
                "INSERT INTO custom_list_items (list_id, media_item_id, notes, tier, sort_order, added_at)
                 SELECT ?1, media_item_id, notes, tier, sort_order, ?2
                 FROM custom_list_items
                 WHERE list_id = ?3
                 ORDER BY sort_order ASC, id ASC",
                params![new_id, now, list_id],
            )
            .map_err(|e| e.to_string())?;
        }

        self.fetch_list_summary_by_id(&conn, new_id)
    }

    pub fn get_custom_list_detail(&self, list_id: i64) -> Result<CustomListDetail, String> {
        // Lists may hold untracked reference titles, so read every row.
        let all_media = self.list_media(&MediaQuery {
            include_untracked: Some(true),
            ..Default::default()
        })?;
        let media_map: std::collections::HashMap<i64, MediaItem> =
            all_media.into_iter().map(|m| (m.id, m)).collect();

        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        let list = self.fetch_list_summary_by_id(&conn, list_id)?;

        let mut items = Vec::new();
        let mut people = Vec::new();

        if list.list_type == "person" {
            let mut stmt = conn
                .prepare(
                    "SELECT id, list_id, tmdb_person_id, name, department, known_for, profile_url, notes, tier, sort_order, added_at
                     FROM custom_list_people
                     WHERE list_id = ?1
                     ORDER BY sort_order ASC, added_at ASC, id ASC",
                )
                .map_err(|e| e.to_string())?;
            let rows = stmt
                .query_map(params![list_id], |r| {
                    Ok(CustomListPersonView {
                        id: r.get(0)?,
                        list_id: r.get(1)?,
                        tmdb_person_id: r.get(2)?,
                        name: r.get(3)?,
                        department: r.get(4)?,
                        known_for: r.get(5)?,
                        profile_url: r.get(6)?,
                        notes: r.get(7)?,
                        tier: r.get(8)?,
                        sort_order: r.get(9)?,
                        added_at: r.get(10)?,
                    })
                })
                .map_err(|e| e.to_string())?;
            for row in rows {
                people.push(row.map_err(|e| e.to_string())?);
            }
        } else {
            let mut stmt = conn
                .prepare(
                    "SELECT id, list_id, media_item_id, notes, tier, sort_order, added_at
                     FROM custom_list_items
                     WHERE list_id = ?1
                     ORDER BY sort_order ASC, added_at ASC, id ASC",
                )
                .map_err(|e| e.to_string())?;

            let rows = stmt
                .query_map(params![list_id], |r| {
                    Ok((
                        r.get::<_, i64>(0)?,
                        r.get::<_, i64>(1)?,
                        r.get::<_, i64>(2)?,
                        r.get::<_, Option<String>>(3)?,
                        r.get::<_, Option<String>>(4)?,
                        r.get::<_, i64>(5)?,
                        r.get::<_, String>(6)?,
                    ))
                })
                .map_err(|e| e.to_string())?;

            for row in rows {
                let (id, lid, mid, notes, tier, sort_order, added_at) =
                    row.map_err(|e| e.to_string())?;
                if let Some(media) = media_map.get(&mid).cloned() {
                    items.push(CustomListItemView {
                        id,
                        list_id: lid,
                        media_item_id: mid,
                        notes,
                        tier,
                        sort_order,
                        added_at,
                        media,
                    });
                }
            }
        }

        Ok(CustomListDetail { list, items, people })
    }

    pub fn add_media_ids_to_list(
        &self,
        list_id: i64,
        items: &[(i64, Option<String>, Option<String>, Option<i64>)],
    ) -> Result<usize, String> {
        if items.is_empty() {
            return Ok(0);
        }
        let now = Utc::now().to_rfc3339();
        let mut conn = self.conn.lock().map_err(|e| e.to_string())?;
        let tx = conn.transaction().map_err(|e| e.to_string())?;

        let max_order: i64 = tx
            .query_row(
                "SELECT COALESCE(MAX(sort_order), -1) FROM custom_list_items WHERE list_id = ?1",
                params![list_id],
                |r| r.get(0),
            )
            .unwrap_or(-1);
        let mut next_order = max_order + 1;
        let mut inserted = 0usize;

        for (media_id, notes, tier, explicit_order) in items {
            let norm_tier = Self::normalize_list_tier(tier.as_deref());
            let clean_notes = notes
                .as_ref()
                .map(|n| n.trim().to_string())
                .filter(|n| !n.is_empty());
            let order_val = explicit_order.unwrap_or(next_order);
            if explicit_order.is_none() {
                next_order += 1;
            }
            let changed = tx
                .execute(
                    "INSERT INTO custom_list_items (list_id, media_item_id, notes, tier, sort_order, added_at)
                     VALUES (?1, ?2, ?3, ?4, ?5, ?6)
                     ON CONFLICT(list_id, media_item_id) DO NOTHING",
                    params![list_id, media_id, clean_notes, norm_tier, order_val, now],
                )
                .map_err(|e| e.to_string())?;
            inserted += changed;
        }

        tx.execute(
            "UPDATE custom_lists SET updated_at = ?1 WHERE id = ?2",
            params![now, list_id],
        )
        .map_err(|e| e.to_string())?;
        tx.commit().map_err(|e| e.to_string())?;
        Ok(inserted)
    }

    pub fn remove_items_from_list(
        &self,
        list_id: i64,
        media_item_ids: &[i64],
    ) -> Result<usize, String> {
        if media_item_ids.is_empty() {
            return Ok(0);
        }
        let now = Utc::now().to_rfc3339();
        let mut conn = self.conn.lock().map_err(|e| e.to_string())?;
        let tx = conn.transaction().map_err(|e| e.to_string())?;
        let mut removed = 0usize;
        for mid in media_item_ids {
            removed += tx
                .execute(
                    "DELETE FROM custom_list_items WHERE list_id = ?1 AND media_item_id = ?2",
                    params![list_id, mid],
                )
                .map_err(|e| e.to_string())?;
        }
        tx.execute(
            "UPDATE custom_lists SET updated_at = ?1 WHERE id = ?2",
            params![now, list_id],
        )
        .map_err(|e| e.to_string())?;
        tx.commit().map_err(|e| e.to_string())?;
        Ok(removed)
    }

    pub fn update_list_item(
        &self,
        list_id: i64,
        media_item_id: i64,
        notes: Option<String>,
        tier: Option<String>,
        clear_tier: bool,
    ) -> Result<(), String> {
        let now = Utc::now().to_rfc3339();
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        if let Some(n) = notes {
            let clean = if n.trim().is_empty() {
                None
            } else {
                Some(n.trim().to_string())
            };
            conn.execute(
                "UPDATE custom_list_items SET notes = ?1 WHERE list_id = ?2 AND media_item_id = ?3",
                params![clean, list_id, media_item_id],
            )
            .map_err(|e| e.to_string())?;
        }
        if clear_tier || tier.is_some() {
            let norm_tier = if clear_tier {
                None
            } else {
                Self::normalize_list_tier(tier.as_deref())
            };
            conn.execute(
                "UPDATE custom_list_items SET tier = ?1 WHERE list_id = ?2 AND media_item_id = ?3",
                params![norm_tier, list_id, media_item_id],
            )
            .map_err(|e| e.to_string())?;
        }
        conn.execute(
            "UPDATE custom_lists SET updated_at = ?1 WHERE id = ?2",
            params![now, list_id],
        )
        .map_err(|e| e.to_string())?;
        Ok(())
    }

    pub fn reorder_list_items(
        &self,
        list_id: i64,
        ordered_media_item_ids: &[i64],
    ) -> Result<(), String> {
        let now = Utc::now().to_rfc3339();
        let mut conn = self.conn.lock().map_err(|e| e.to_string())?;
        let tx = conn.transaction().map_err(|e| e.to_string())?;
        for (idx, mid) in ordered_media_item_ids.iter().enumerate() {
            tx.execute(
                "UPDATE custom_list_items SET sort_order = ?1 WHERE list_id = ?2 AND media_item_id = ?3",
                params![idx as i64, list_id, mid],
            )
            .map_err(|e| e.to_string())?;
        }
        tx.execute(
            "UPDATE custom_lists SET updated_at = ?1 WHERE id = ?2",
            params![now, list_id],
        )
        .map_err(|e| e.to_string())?;
        tx.commit().map_err(|e| e.to_string())?;
        Ok(())
    }

    pub fn bulk_set_list_item_tier(
        &self,
        list_id: i64,
        media_item_ids: &[i64],
        tier: Option<&str>,
    ) -> Result<usize, String> {
        if media_item_ids.is_empty() {
            return Ok(0);
        }
        let now = Utc::now().to_rfc3339();
        let norm_tier = Self::normalize_list_tier(tier);
        let mut conn = self.conn.lock().map_err(|e| e.to_string())?;
        let tx = conn.transaction().map_err(|e| e.to_string())?;
        let mut updated = 0usize;
        for mid in media_item_ids {
            updated += tx
                .execute(
                    "UPDATE custom_list_items SET tier = ?1 WHERE list_id = ?2 AND media_item_id = ?3",
                    params![norm_tier, list_id, mid],
                )
                .map_err(|e| e.to_string())?;
        }
        tx.execute(
            "UPDATE custom_lists SET updated_at = ?1 WHERE id = ?2",
            params![now, list_id],
        )
        .map_err(|e| e.to_string())?;
        tx.commit().map_err(|e| e.to_string())?;
        Ok(updated)
    }

    pub fn get_lists_for_media(
        &self,
        media_item_ids: &[i64],
    ) -> Result<Vec<ListMembershipInfo>, String> {
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        let mut stmt = conn
            .prepare(
                "SELECT cl.id, cl.name, cl.list_mode, COALESCE(cl.list_type, 'media') AS list_type,
                        (SELECT COUNT(*) FROM custom_list_items cli WHERE cli.list_id = cl.id) AS item_count
                 FROM custom_lists cl
                 WHERE COALESCE(cl.list_type, 'media') = 'media'
                 ORDER BY cl.updated_at DESC, cl.id DESC",
            )
            .map_err(|e| e.to_string())?;
        let lists: Vec<(i64, String, String, String, i64)> = stmt
            .query_map([], |r| {
                Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?, r.get(4)?))
            })
            .map_err(|e| e.to_string())?
            .filter_map(|r| r.ok())
            .collect();
        drop(stmt);

        let id_set: std::collections::HashSet<i64> = media_item_ids.iter().copied().collect();
        let mut result = Vec::with_capacity(lists.len());
        for (list_id, name, list_mode, list_type, item_count) in lists {
            let included_count = if id_set.is_empty() {
                0
            } else {
                let mut m_stmt = conn
                    .prepare("SELECT media_item_id FROM custom_list_items WHERE list_id = ?1")
                    .map_err(|e| e.to_string())?;
                m_stmt
                    .query_map(params![list_id], |r| r.get::<_, i64>(0))
                    .map_err(|e| e.to_string())?
                    .filter_map(|r| r.ok())
                    .filter(|mid| id_set.contains(mid))
                    .count()
            };
            result.push(ListMembershipInfo {
                list_id,
                name,
                list_mode,
                list_type,
                item_count,
                included_count,
            });
        }
        Ok(result)
    }

    pub fn add_people_to_list(
        &self,
        list_id: i64,
        people: &[ListPersonInput],
    ) -> Result<usize, String> {
        if people.is_empty() {
            return Ok(0);
        }
        let now = Utc::now().to_rfc3339();
        let mut conn = self.conn.lock().map_err(|e| e.to_string())?;
        let tx = conn.transaction().map_err(|e| e.to_string())?;

        let max_order: i64 = tx
            .query_row(
                "SELECT COALESCE(MAX(sort_order), -1) FROM custom_list_people WHERE list_id = ?1",
                params![list_id],
                |r| r.get(0),
            )
            .unwrap_or(-1);
        let mut next_order = max_order + 1;
        let mut inserted = 0usize;

        for p in people {
            let name = p.name.trim();
            if name.is_empty() {
                continue;
            }
            let norm_tier = Self::normalize_list_tier(p.tier.as_deref());
            let clean_notes = p
                .notes
                .as_ref()
                .map(|n| n.trim().to_string())
                .filter(|n| !n.is_empty());
            let order_val = p.sort_order.unwrap_or(next_order);
            if p.sort_order.is_none() {
                next_order += 1;
            }
            inserted += tx
                .execute(
                    "INSERT INTO custom_list_people
                     (list_id, tmdb_person_id, name, department, known_for, profile_url, notes, tier, sort_order, added_at)
                     VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10)
                     ON CONFLICT(list_id, name) DO NOTHING",
                    params![
                        list_id,
                        p.tmdb_person_id,
                        name,
                        p.department.as_deref(),
                        p.known_for.as_deref(),
                        p.profile_url.as_deref(),
                        clean_notes,
                        norm_tier,
                        order_val,
                        now
                    ],
                )
                .map_err(|e| e.to_string())?;
        }

        tx.execute(
            "UPDATE custom_lists SET updated_at = ?1 WHERE id = ?2",
            params![now, list_id],
        )
        .map_err(|e| e.to_string())?;
        tx.commit().map_err(|e| e.to_string())?;
        Ok(inserted)
    }

    pub fn remove_people_from_list(
        &self,
        list_id: i64,
        person_row_ids: &[i64],
    ) -> Result<usize, String> {
        if person_row_ids.is_empty() {
            return Ok(0);
        }
        let now = Utc::now().to_rfc3339();
        let mut conn = self.conn.lock().map_err(|e| e.to_string())?;
        let tx = conn.transaction().map_err(|e| e.to_string())?;
        let mut removed = 0usize;
        for pid in person_row_ids {
            removed += tx
                .execute(
                    "DELETE FROM custom_list_people WHERE list_id = ?1 AND id = ?2",
                    params![list_id, pid],
                )
                .map_err(|e| e.to_string())?;
        }
        tx.execute(
            "UPDATE custom_lists SET updated_at = ?1 WHERE id = ?2",
            params![now, list_id],
        )
        .map_err(|e| e.to_string())?;
        tx.commit().map_err(|e| e.to_string())?;
        Ok(removed)
    }

    pub fn update_list_person(
        &self,
        list_id: i64,
        person_row_id: i64,
        notes: Option<String>,
        tier: Option<String>,
        clear_tier: bool,
    ) -> Result<(), String> {
        let now = Utc::now().to_rfc3339();
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        if let Some(n) = notes {
            let clean = if n.trim().is_empty() {
                None
            } else {
                Some(n.trim().to_string())
            };
            conn.execute(
                "UPDATE custom_list_people SET notes = ?1 WHERE list_id = ?2 AND id = ?3",
                params![clean, list_id, person_row_id],
            )
            .map_err(|e| e.to_string())?;
        }
        if clear_tier || tier.is_some() {
            let norm_tier = if clear_tier {
                None
            } else {
                Self::normalize_list_tier(tier.as_deref())
            };
            conn.execute(
                "UPDATE custom_list_people SET tier = ?1 WHERE list_id = ?2 AND id = ?3",
                params![norm_tier, list_id, person_row_id],
            )
            .map_err(|e| e.to_string())?;
        }
        conn.execute(
            "UPDATE custom_lists SET updated_at = ?1 WHERE id = ?2",
            params![now, list_id],
        )
        .map_err(|e| e.to_string())?;
        Ok(())
    }

    pub fn reorder_list_people(
        &self,
        list_id: i64,
        ordered_person_row_ids: &[i64],
    ) -> Result<(), String> {
        let now = Utc::now().to_rfc3339();
        let mut conn = self.conn.lock().map_err(|e| e.to_string())?;
        let tx = conn.transaction().map_err(|e| e.to_string())?;
        for (idx, pid) in ordered_person_row_ids.iter().enumerate() {
            tx.execute(
                "UPDATE custom_list_people SET sort_order = ?1 WHERE list_id = ?2 AND id = ?3",
                params![idx as i64, list_id, pid],
            )
            .map_err(|e| e.to_string())?;
        }
        tx.execute(
            "UPDATE custom_lists SET updated_at = ?1 WHERE id = ?2",
            params![now, list_id],
        )
        .map_err(|e| e.to_string())?;
        tx.commit().map_err(|e| e.to_string())?;
        Ok(())
    }

    pub fn bulk_set_list_person_tier(
        &self,
        list_id: i64,
        person_row_ids: &[i64],
        tier: Option<&str>,
    ) -> Result<usize, String> {
        if person_row_ids.is_empty() {
            return Ok(0);
        }
        let now = Utc::now().to_rfc3339();
        let norm_tier = Self::normalize_list_tier(tier);
        let mut conn = self.conn.lock().map_err(|e| e.to_string())?;
        let tx = conn.transaction().map_err(|e| e.to_string())?;
        let mut updated = 0usize;
        for pid in person_row_ids {
            updated += tx
                .execute(
                    "UPDATE custom_list_people SET tier = ?1 WHERE list_id = ?2 AND id = ?3",
                    params![norm_tier, list_id, pid],
                )
                .map_err(|e| e.to_string())?;
        }
        tx.execute(
            "UPDATE custom_lists SET updated_at = ?1 WHERE id = ?2",
            params![now, list_id],
        )
        .map_err(|e| e.to_string())?;
        tx.commit().map_err(|e| e.to_string())?;
        Ok(updated)
    }
}
