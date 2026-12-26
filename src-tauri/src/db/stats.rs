use super::Database;
use crate::models::*;
use chrono::Utc;

impl Database {
    /// Library stats.
    ///
    /// `mode`:
    /// - `library` (default): an all-time snapshot of the collection. The
    ///   `timeframe` argument is ignored so imports/added dates can never count
    ///   as watch activity.
    /// - `diary`: time-based stats. `timeframe` filters diary entries by their
    ///   effective date (`logged_date`, falling back to `created_at`), and the
    ///   title-based panels only include titles with a diary entry in range.
    pub fn get_library_stats(
        &self,
        media_type: Option<&str>,
        timeframe: Option<&str>,
        mode: Option<&str>,
    ) -> Result<LibraryStats, String> {
        // Diary mode needs metadata for untracked logged titles; library mode
        // applies its own tracked filter below.
        let mut all_media = self.list_media(&MediaQuery {
            include_untracked: Some(true),
            ..Default::default()
        })?;
        let mt_filter = media_type.unwrap_or("all");
        if mt_filter == "movie" || mt_filter == "tv" {
            all_media.retain(|m| m.media_type == mt_filter);
        }

        let diary_mode = mode == Some("diary");
        let now = Utc::now();
        let current_year = now.format("%Y").to_string();
        let past_year_cutoff = (now - chrono::Duration::days(365))
            .format("%Y-%m-%d")
            .to_string();
        let past_30_cutoff = (now - chrono::Duration::days(30))
            .format("%Y-%m-%d")
            .to_string();
        // Library mode has no timeframe: it is always the full snapshot.
        let tf = if diary_mode {
            timeframe.unwrap_or("all").trim()
        } else {
            "all"
        };

        let date_in_timeframe = |raw_date: &str| -> bool {
            if tf == "all" || tf.is_empty() {
                return true;
            }
            let d = &raw_date[..raw_date.len().min(10)];
            if d.len() < 4 {
                return false;
            }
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

        // Diary entries with their effective date (logged date, or the entry's
        // creation date when no logged date was recorded).
        let entry_rows: Vec<(i64, String, Option<i32>, String, bool, bool)> = {
            let conn = self.conn.lock().map_err(|e| e.to_string())?;
            let mut stmt = conn
                .prepare(
                    "SELECT e.media_item_id,
                            COALESCE(mi.media_type, e.snapshot_media_type, 'movie'),
                            COALESCE(mi.runtime, e.snapshot_runtime),
                            CASE WHEN e.logged_date IS NOT NULL AND TRIM(e.logged_date) != ''
                                 THEN e.logged_date ELSE e.created_at END,
                            e.is_rewatch,
                            CASE WHEN e.body IS NOT NULL
                                      AND TRIM(e.body) != ''
                                      AND (e.is_review != 0
                                           OR (e.tier IS NOT NULL AND TRIM(e.tier) != ''))
                                 THEN 1 ELSE 0 END
                     FROM entries e
                     LEFT JOIN media_items mi ON mi.id = e.media_item_id",
                )
                .map_err(|e| e.to_string())?;
            let rows = stmt
                .query_map([], |r| {
                    Ok((
                        r.get::<_, i64>(0)?,
                        r.get::<_, String>(1)?,
                        r.get::<_, Option<i32>>(2)?,
                        r.get::<_, String>(3)?,
                        r.get::<_, i64>(4)? != 0,
                        r.get::<_, i64>(5)? != 0,
                    ))
                })
                .map_err(|e| e.to_string())?;
            let mut out = Vec::new();
            for row in rows {
                out.push(row.map_err(|e| e.to_string())?);
            }
            out
        };

        // Available timeframe years come from every dated diary entry.
        let mut years_set: std::collections::BTreeSet<i32> = std::collections::BTreeSet::new();
        for (_, _, _, date, _, _) in &entry_rows {
            if let Ok(yr) = date[..date.len().min(4)].parse::<i32>() {
                if yr >= 1950 {
                    years_set.insert(yr);
                }
            }
        }

        let mut entry_media_ids: std::collections::HashSet<i64> = std::collections::HashSet::new();
        for (media_id, mtype, _, date, _, _) in &entry_rows {
            if (mt_filter == "movie" || mt_filter == "tv") && mtype != mt_filter {
                continue;
            }
            if date_in_timeframe(date) {
                entry_media_ids.insert(*media_id);
            }
        }

        // Tracked titles for the snapshot panels. Library mode keeps every
        // tracked title (all-time); diary mode keeps titles logged in range.
        let tracked: Vec<&MediaItem> = all_media
            .iter()
            .filter(|m| {
                if diary_mode {
                    entry_media_ids.contains(&m.id)
                } else {
                    m.track_status != "none"
                        || m.want_to_watch
                        || m.is_favorite
                        || m.tier.is_some()
                }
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
        // Highest-rated title behind each genre and director, for the
        // highlight cards on the Stats page.
        let mut genre_best: std::collections::HashMap<String, &MediaItem> =
            std::collections::HashMap::new();
        let mut director_best: std::collections::HashMap<String, &MediaItem> =
            std::collections::HashMap::new();
        let mut decade_best: std::collections::BTreeMap<i32, &MediaItem> =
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
                    if !diary_mode && m.media_type == "movie" {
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

            // In diary mode watch time is estimated from dated entries below;
            // episode timestamps are not part of the diary.
            if !diary_mode && m.media_type == "tv" {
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
                    let entry = genre_best.entry(clean.to_string()).or_insert(*m);
                    if top_title_score(m) > top_title_score(entry) {
                        *entry = *m;
                    }
                }
            }
            if let Some(dir) = &m.director {
                for d in dir.split(',') {
                    let clean = d.trim();
                    if !clean.is_empty() {
                        *director_counts.entry(clean.to_string()).or_insert(0) += 1;
                        let entry = director_best.entry(clean.to_string()).or_insert(*m);
                        if top_title_score(m) > top_title_score(entry) {
                            *entry = *m;
                        }
                    }
                }
            }
            if let Some(y) = m.year {
                if y >= 1900 {
                    let dec = (y / 10) * 10;
                    *decade_counts.entry(dec).or_insert(0) += 1;
                    let entry = decade_best.entry(dec).or_insert(*m);
                    if top_title_score(m) > top_title_score(entry) {
                        *entry = *m;
                    }
                }
            }
        }

        let mut entries_count = 0i64;
        let mut reviews_count = 0i64;
        let mut rewatches_count = 0i64;
        let mut activity_map: std::collections::BTreeMap<String, i64> =
            std::collections::BTreeMap::new();

        for (_, mtype, runtime, effective_date, is_rewatch, has_review_text) in &entry_rows {
            if (mt_filter == "movie" || mt_filter == "tv") && mtype != mt_filter {
                continue;
            }
            if !date_in_timeframe(effective_date) {
                continue;
            }

            entries_count += 1;
            // Reviews are entries with written text that are flagged as reviews
            // or carry a tier — the same rule derive_entry_kind uses.
            if *has_review_text {
                reviews_count += 1;
            }
            if *is_rewatch {
                rewatches_count += 1;
                // Library mode keeps counting rewatch movie time on top of the
                // completed-title runtime; diary mode estimates below.
                if !diary_mode && mtype == "movie" {
                    total_watch_minutes += i64::from(runtime.unwrap_or(110));
                }
            }
            if diary_mode && mtype == "movie" {
                total_watch_minutes += i64::from(runtime.unwrap_or(110));
            }

            if effective_date.len() >= 7 {
                let ym = effective_date[..7].to_string();
                *activity_map.entry(ym).or_insert(0) += 1;
            }
        }

        let mut top_genres: Vec<StatTopItem> = genre_counts
            .into_iter()
            .map(|(label, count)| {
                let best = genre_best.get(&label).copied();
                stat_top_item(label, count, best)
            })
            .collect();
        top_genres.sort_by(|a, b| b.count.cmp(&a.count).then_with(|| a.label.cmp(&b.label)));
        top_genres.truncate(10);

        let mut top_directors: Vec<StatTopItem> = director_counts
            .into_iter()
            .map(|(label, count)| {
                let best = director_best.get(&label).copied();
                stat_top_item(label, count, best)
            })
            .collect();
        top_directors.sort_by(|a, b| b.count.cmp(&a.count).then_with(|| a.label.cmp(&b.label)));
        top_directors.truncate(10);

        // Most titles first; ties go to the newer decade so the order matches
        // how the card picks its highlight.
        let mut decades: Vec<StatTopItem> = decade_counts
            .into_iter()
            .map(|(dec, count)| {
                let best = decade_best.get(&dec).copied();
                stat_top_item(format!("{}s", dec), count, best)
            })
            .collect();
        decades.sort_by(|a, b| b.count.cmp(&a.count).then_with(|| b.label.cmp(&a.label)));

        // Highest-tier titles first (favorite > loved > liked > mixed >
        // disliked > unrated, then newer, then lower id), capped for the mini
        // poster shelf that sits on the right of the top title's backdrop.
        let mut ranked_titles: Vec<&MediaItem> = tracked.clone();
        ranked_titles.sort_by(|a, b| {
            top_title_score(b)
                .cmp(&top_title_score(a))
                .then_with(|| a.title.cmp(&b.title))
        });
        let top_titles: Vec<StatTitleItem> = ranked_titles
            .into_iter()
            .take(10)
            .map(|m| StatTitleItem {
                media_id: m.id,
                title: m.title.clone(),
                year: m.year,
                tier: m.tier.clone(),
                poster_local_path: m.poster_local_path.clone(),
                backdrop_local_path: m.backdrop_local_path.clone(),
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
            top_titles,
            activity,
            available_years,
        })
    }
}

/// Higher tier = stronger personal rating; unrated ranks lowest.
fn tier_rank(tier: Option<&str>) -> i8 {
    match tier {
        Some("favorite") => 5,
        Some("loved") => 4,
        Some("liked") => 3,
        Some("mixed") => 2,
        Some("disliked") => 1,
        _ => 0,
    }
}

/// Ordering key for the top-rated title in a genre or by a director: the
/// user's own tier first (favorite highest, unrated lowest), then the newer
/// release, then the lower id for a stable pick. TMDB ratings are ignored.
fn highlight_key(id: i64, tier: Option<&str>, year: Option<i32>) -> (i8, i32, i64) {
    (tier_rank(tier), year.unwrap_or(0), -id)
}

fn top_title_score(m: &MediaItem) -> (i8, i32, i64) {
    highlight_key(m.id, m.tier.as_deref(), m.year)
}

fn stat_top_item(label: String, count: i64, best: Option<&MediaItem>) -> StatTopItem {
    StatTopItem {
        label,
        count,
        top_media_id: best.map(|m| m.id),
        top_title: best.map(|m| m.title.clone()),
        top_year: best.and_then(|m| m.year),
        top_tier: best.and_then(|m| m.tier.clone()),
        top_poster_local_path: best.and_then(|m| m.poster_local_path.clone()),
        top_backdrop_local_path: best.and_then(|m| m.backdrop_local_path.clone()),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn tier_rank_orders_favorite_highest_and_unrated_lowest() {
        assert!(tier_rank(Some("favorite")) > tier_rank(Some("loved")));
        assert!(tier_rank(Some("loved")) > tier_rank(Some("liked")));
        assert!(tier_rank(Some("liked")) > tier_rank(Some("mixed")));
        assert!(tier_rank(Some("mixed")) > tier_rank(Some("disliked")));
        assert!(tier_rank(Some("disliked")) > tier_rank(None));
        assert!(tier_rank(Some("disliked")) > tier_rank(Some("unknown")));
    }

    #[test]
    fn highlight_key_prefers_user_tier_then_newer_then_lower_id() {
        // The user's higher tier wins, even over a newer release.
        assert!(
            highlight_key(1, Some("favorite"), Some(1990))
                > highlight_key(2, Some("loved"), Some(2024))
        );
        // Any tier beats an unrated title.
        assert!(
            highlight_key(1, Some("disliked"), Some(1990))
                > highlight_key(2, None, Some(2024))
        );
        // Equal tier: the newer release wins.
        assert!(
            highlight_key(1, Some("loved"), Some(2024))
                > highlight_key(2, Some("loved"), Some(2000))
        );
        // Equal tier and year: the lower id wins so the pick is stable.
        assert!(
            highlight_key(1, Some("loved"), Some(2024))
                > highlight_key(2, Some("loved"), Some(2024))
        );
    }

    #[test]
    fn stat_top_item_copies_title_fields_and_handles_missing() {
        let none = stat_top_item("Horror".to_string(), 3, None);
        assert_eq!(none.label, "Horror");
        assert_eq!(none.count, 3);
        assert!(none.top_media_id.is_none());
        assert!(none.top_title.is_none());
        assert!(none.top_poster_local_path.is_none());
    }
}
