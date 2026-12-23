use super::Database;
use crate::models::*;
use chrono::Utc;

impl Database {
    pub fn get_library_stats(
        &self,
        media_type: Option<&str>,
        timeframe: Option<&str>,
    ) -> Result<LibraryStats, String> {
        let mut all_media = self.list_media(&MediaQuery::default())?;
        let mt_filter = media_type.unwrap_or("all");
        if mt_filter == "movie" || mt_filter == "tv" {
            all_media.retain(|m| m.media_type == mt_filter);
        }

        let now = Utc::now();
        let current_year = now.format("%Y").to_string();
        let past_year_cutoff = (now - chrono::Duration::days(365))
            .format("%Y-%m-%d")
            .to_string();
        let past_30_cutoff = (now - chrono::Duration::days(30))
            .format("%Y-%m-%d")
            .to_string();
        let tf = timeframe.unwrap_or("all").trim();

        let date_in_timeframe = |raw_date: Option<&str>| -> bool {
            if tf == "all" || tf.is_empty() {
                return true;
            }
            let d = match raw_date {
                Some(s) if s.len() >= 4 => &s[..s.len().min(10)],
                _ => return false,
            };
            match tf {
                "this_year" => d.starts_with(&current_year),
                "past_year" => d >= past_year_cutoff.as_str(),
                "past_30_days" => d >= past_30_cutoff.as_str(),
                year if year.len() == 4 && year.chars().all(|c| c.is_ascii_digit()) => {
                    d.starts_with(year)
                }
                _ => true,
            }
        };

        // Keep only tracked items (or items with files if untracked? No, stats are for tracked titles)
        let tracked: Vec<&MediaItem> = all_media
            .iter()
            .filter(|m| {
                let is_tracked = m.track_status != "none"
                    || m.want_to_watch
                    || m.is_favorite
                    || m.tier.is_some();
                if !is_tracked {
                    return false;
                }
                if tf == "all" || tf.is_empty() {
                    return true;
                }
                date_in_timeframe(m.completed_at.as_deref())
                    || date_in_timeframe(m.last_watched_at.as_deref())
                    || date_in_timeframe(Some(m.added_at.as_str()))
            })
            .collect();

        let mut movies_count = 0i64;
        let mut tv_count = 0i64;
        let mut on_disk_count = 0i64;
        let mut off_disk_count = 0i64;
        let mut completed_count = 0i64;
        let mut in_progress_count = 0i64;
        let mut planned_count = 0i64;
        let mut planned_up_next = 0i64;
        let mut planned_high = 0i64;
        let mut planned_normal = 0i64;
        let mut on_hold_count = 0i64;
        let mut dropped_count = 0i64;
        let mut total_watch_minutes = 0i64;
        let mut episodes_watched = 0i64;
        let mut tier_favorite = 0i64;
        let mut tier_loved = 0i64;
        let mut tier_liked = 0i64;
        let mut tier_mixed = 0i64;
        let mut tier_disliked = 0i64;
        let mut tier_unrated = 0i64;

        let mut genre_counts: std::collections::HashMap<String, i64> =
            std::collections::HashMap::new();
        let mut director_counts: std::collections::HashMap<String, i64> =
            std::collections::HashMap::new();
        let mut decade_counts: std::collections::BTreeMap<i32, i64> =
            std::collections::BTreeMap::new();

        for m in &tracked {
            if m.media_type == "tv" {
                tv_count += 1;
            } else {
                movies_count += 1;
            }
            if m.file_count > 0 {
                on_disk_count += 1;
            } else {
                off_disk_count += 1;
            }

            let status = if m.track_status == "none" && m.want_to_watch {
                "planned"
            } else {
                m.track_status.as_str()
            };
            match status {
                "completed" => {
                    completed_count += 1;
                    if m.media_type == "movie" {
                        total_watch_minutes += i64::from(m.runtime.unwrap_or(110));
                    }
                }
                "in_progress" => in_progress_count += 1,
                "planned" => {
                    planned_count += 1;
                    match m.planned_priority.as_deref() {
                        Some("up_next") => planned_up_next += 1,
                        Some("high") => planned_high += 1,
                        _ => planned_normal += 1,
                    }
                }
                "on_hold" => on_hold_count += 1,
                "dropped" => dropped_count += 1,
                _ => {}
            }

            if m.media_type == "tv" {
                let eps = m.watched_episodes;
                episodes_watched += eps;
                let ep_runtime = i64::from(m.runtime.filter(|&r| r > 0 && r <= 120).unwrap_or(42));
                total_watch_minutes += eps * ep_runtime;
            }

            match m.tier.as_deref() {
                Some("favorite") => tier_favorite += 1,
                Some("loved") => tier_loved += 1,
                Some("liked") => tier_liked += 1,
                Some("mixed") => tier_mixed += 1,
                Some("disliked") => tier_disliked += 1,
                _ => tier_unrated += 1,
            }

            for g in &m.genres {
                let clean = g.trim();
                if !clean.is_empty() {
                    *genre_counts.entry(clean.to_string()).or_insert(0) += 1;
                }
            }
            if let Some(dir) = &m.director {
                for d in dir.split(',') {
                    let clean = d.trim();
                    if !clean.is_empty() {
                        *director_counts.entry(clean.to_string()).or_insert(0) += 1;
                    }
                }
            }
            if let Some(y) = m.year {
                if y >= 1900 {
                    let dec = (y / 10) * 10;
                    *decade_counts.entry(dec).or_insert(0) += 1;
                }
            }
        }

        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        let mut stmt = conn
            .prepare(
                "SELECT COALESCE(mi.media_type, e.snapshot_media_type, 'movie'),
                        COALESCE(mi.runtime, e.snapshot_runtime),
                        e.logged_date, e.created_at, e.is_rewatch, e.is_review
                 FROM entries e
                 LEFT JOIN media_items mi ON mi.id = e.media_item_id",
            )
            .map_err(|e| e.to_string())?;

        let mut entries_count = 0i64;
        let mut reviews_count = 0i64;
        let mut rewatches_count = 0i64;
        let mut activity_map: std::collections::BTreeMap<String, i64> =
            std::collections::BTreeMap::new();
        let mut years_set: std::collections::BTreeSet<i32> = std::collections::BTreeSet::new();

        let rows = stmt
            .query_map([], |r| {
                Ok((
                    r.get::<_, String>(0)?,
                    r.get::<_, Option<i32>>(1)?,
                    r.get::<_, Option<String>>(2)?,
                    r.get::<_, String>(3)?,
                    r.get::<_, i64>(4)? != 0,
                    r.get::<_, i64>(5)? != 0,
                ))
            })
            .map_err(|e| e.to_string())?;

        for row in rows {
            let (mtype, runtime, logged_date, created_at, is_rewatch, is_review) =
                row.map_err(|e| e.to_string())?;
            if (mt_filter == "movie" || mt_filter == "tv") && mtype != mt_filter {
                continue;
            }
            let effective_date = logged_date
                .as_deref()
                .filter(|s| !s.trim().is_empty())
                .unwrap_or_else(|| &created_at[..created_at.len().min(10)]);

            if let Ok(yr) = effective_date[..effective_date.len().min(4)].parse::<i32>() {
                if yr >= 1950 {
                    years_set.insert(yr);
                }
            }

            if !date_in_timeframe(Some(effective_date)) {
                continue;
            }

            entries_count += 1;
            if is_review {
                reviews_count += 1;
            }
            if is_rewatch {
                rewatches_count += 1;
                if mtype == "movie" {
                    total_watch_minutes += i64::from(runtime.unwrap_or(110));
                }
            }

            if effective_date.len() >= 7 {
                let ym = effective_date[..7].to_string();
                *activity_map.entry(ym).or_insert(0) += 1;
            }
        }

        let mut top_genres: Vec<StatCountItem> = genre_counts
            .into_iter()
            .map(|(label, count)| StatCountItem { label, count })
            .collect();
        top_genres.sort_by(|a, b| b.count.cmp(&a.count).then_with(|| a.label.cmp(&b.label)));
        top_genres.truncate(10);

        let mut top_directors: Vec<StatCountItem> = director_counts
            .into_iter()
            .map(|(label, count)| StatCountItem { label, count })
            .collect();
        top_directors.sort_by(|a, b| b.count.cmp(&a.count).then_with(|| a.label.cmp(&b.label)));
        top_directors.truncate(10);

        let decades: Vec<StatCountItem> = decade_counts
            .into_iter()
            .map(|(dec, count)| StatCountItem {
                label: format!("{}s", dec),
                count,
            })
            .collect();

        let activity: Vec<StatsActivityBucket> = activity_map
            .into_iter()
            .rev()
            .take(12)
            .collect::<Vec<_>>()
            .into_iter()
            .rev()
            .map(|(period, count)| StatsActivityBucket { period, count })
            .collect();

        let available_years: Vec<i32> = years_set.into_iter().rev().collect();

        Ok(LibraryStats {
            total_tracked: tracked.len() as i64,
            movies_count,
            tv_count,
            on_disk_count,
            off_disk_count,
            completed_count,
            in_progress_count,
            planned_count,
            planned_up_next,
            planned_high,
            planned_normal,
            on_hold_count,
            dropped_count,
            total_watch_minutes,
            episodes_watched,
            entries_count,
            reviews_count,
            rewatches_count,
            tier_favorite,
            tier_loved,
            tier_liked,
            tier_mixed,
            tier_disliked,
            tier_unrated,
            top_genres,
            top_directors,
            decades,
            activity,
            available_years,
        })
    }
}
