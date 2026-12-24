use super::shared::{
    http_client, parse_year, tmdb_genre_name, tmdb_get, Credits, DetailResponse,
};
use crate::db::Database;
use serde::Deserialize;

#[derive(Deserialize)]
struct MultiSearchResponse {
    #[serde(default)]
    total_pages: Option<u32>,
    #[serde(default)]
    total_results: Option<u32>,
    results: Vec<MultiSearchItem>,
}

#[derive(Deserialize)]
struct MultiSearchItem {
    id: i64,
    media_type: Option<String>,
    title: Option<String>,
    name: Option<String>,
    release_date: Option<String>,
    first_air_date: Option<String>,
    overview: Option<String>,
    poster_path: Option<String>,
    genre_ids: Option<Vec<i64>>,
}

fn tmdb_genre_id(name: &str, media_type: &str) -> Option<i64> {
    match name.trim().to_lowercase().as_str() {
        "action" => Some(if media_type == "tv" { 10759 } else { 28 }),
        "adventure" => Some(if media_type == "tv" { 10759 } else { 12 }),
        "action & adventure" => Some(10759),
        "animation" => Some(16),
        "comedy" => Some(35),
        "crime" => Some(80),
        "documentary" => Some(99),
        "drama" => Some(18),
        "family" => Some(10751),
        "fantasy" => Some(if media_type == "tv" { 10765 } else { 14 }),
        "history" => Some(36),
        "horror" => Some(27),
        "kids" => Some(10762),
        "music" => Some(10402),
        "mystery" => Some(9648),
        "romance" => Some(10749),
        "science fiction" | "sci-fi" => Some(if media_type == "tv" { 10765 } else { 878 }),
        "sci-fi & fantasy" => Some(10765),
        "thriller" => Some(53),
        "war" | "politics" => Some(if media_type == "tv" { 10768 } else { 10752 }),
        "war & politics" => Some(10768),
        "western" => Some(37),
        _ => None,
    }
}

fn apply_discover_filters(
    mut req: reqwest::RequestBuilder,
    mt: &str,
    year: Option<&str>,
    genres: Option<&[String]>,
    sort_by: Option<&str>,
    language: Option<&str>,
    country: Option<&str>,
) -> reqwest::RequestBuilder {
    let raw_sort = sort_by.filter(|s| !s.trim().is_empty()).unwrap_or("popularity.desc");
    let sort = if mt == "tv" && raw_sort == "primary_release_date.desc" {
        "first_air_date.desc"
    } else {
        raw_sort
    };
    req = req.query(&[("sort_by", sort)]);
    if sort == "vote_average.desc" {
        req = req.query(&[("vote_count.gte", "150")]);
    }

    if let Some(g_list) = genres {
        let ids: Vec<String> = g_list
            .iter()
            .filter_map(|g| tmdb_genre_id(g, mt).map(|id| id.to_string()))
            .collect();
        if !ids.is_empty() {
            req = req.query(&[("with_genres", ids.join(","))]);
        }
    }

    if let Some(y) = year.map(str::trim).filter(|s| !s.is_empty() && *s != "all") {
        let date_field = if mt == "tv" {
            "first_air_date"
        } else {
            "primary_release_date"
        };
        let year_field = if mt == "tv" {
            "first_air_date_year"
        } else {
            "primary_release_year"
        };
        if y.ends_with('s') && y.len() == 5 {
            if let Ok(dec) = y[..4].parse::<i32>() {
                req = req.query(&[
                    (format!("{}.gte", date_field), format!("{}-01-01", dec)),
                    (format!("{}.lte", date_field), format!("{}-12-31", dec + 9)),
                ]);
            }
        } else if y.len() == 4 && y.chars().all(|c| c.is_ascii_digit()) {
            req = req.query(&[(year_field, y)]);
        }
    }
    if let Some(lang) = language.map(str::trim).filter(|s| !s.is_empty() && *s != "all") {
        req = req.query(&[("with_original_language", lang)]);
    }
    if let Some(ctry) = country.map(str::trim).filter(|s| !s.is_empty() && *s != "all") {
        req = req.query(&[("with_origin_country", ctry)]);
    }
    req
}

pub async fn discover_search(
    db: &Database,
    api_key: &str,
    query: &str,
    media_type: &str,
    page: Option<u32>,
    year: Option<&str>,
    genres: Option<&[String]>,
    sort_by: Option<&str>,
    language: Option<&str>,
    country: Option<&str>,
    limit: Option<u32>,
) -> Result<crate::models::DiscoverResponse, String> {
    let client = http_client()?;
    let trimmed = query.trim();
    let page_num = page.unwrap_or(1).max(1);
    // Callers that only show a handful of rows (command search) can request a
    // smaller page so a single TMDB page is fetched instead of 2–3.
    let page_size: u32 = limit.unwrap_or(36).clamp(1, 48);
    let has_filters = year
        .map(|y| !y.trim().is_empty() && y != "all")
        .unwrap_or(false)
        || genres.map(|g| !g.is_empty()).unwrap_or(false)
        || sort_by
            .map(|s| !s.trim().is_empty() && s != "popularity.desc")
            .unwrap_or(false)
        || language
            .map(|l| !l.trim().is_empty() && l != "all")
            .unwrap_or(false)
        || country
            .map(|c| !c.trim().is_empty() && c != "all")
            .unwrap_or(false);

    let mut raw_results: Vec<(MultiSearchItem, Option<&'static str>)> = Vec::new();
    let resp_page = page_num;
    let mut total_pages = 1u32;
    let mut total_results = 0u32;

    if !trimmed.is_empty() {
        let path = match media_type {
            "movie" => "search/movie",
            "tv" => "search/tv",
            _ => "search/multi",
        };
        let start_idx = (page_num - 1) * page_size;
        let start_tmdb_page = (start_idx / 20) + 1;
        let end_tmdb_page = ((start_idx + page_size - 1) / 20) + 1;
        let offset = (start_idx % 20) as usize;

        let mut join_set = tokio::task::JoinSet::new();
        for tp in start_tmdb_page..=end_tmdb_page {
            let c = client.clone();
            let k = api_key.to_string();
            let p = path.to_string();
            let q = trimmed.to_string();
            let y_opt = year
                .map(str::trim)
                .filter(|s| s.len() == 4 && s.chars().all(|ch| ch.is_ascii_digit()))
                .map(|s| s.to_string());
            let mt = media_type.to_string();
            join_set.spawn(async move {
                let mut req = tmdb_get(&c, &k, &p)
                    .query(&[("query", q.as_str()), ("page", &tp.to_string())]);
                if let Some(y) = y_opt {
                    if mt == "movie" {
                        req = req.query(&[("primary_release_year", y.as_str())]);
                    } else if mt == "tv" {
                        req = req.query(&[("first_air_date_year", y.as_str())]);
                    }
                }
                let resp = req.send().await.ok()?;
                if !resp.status().is_success() {
                    return None;
                }
                let parsed: MultiSearchResponse = resp.json().await.ok()?;
                Some((tp, parsed))
            });
        }
        let mut pages_data: Vec<(u32, MultiSearchResponse)> = Vec::new();
        while let Some(res) = join_set.join_next().await {
            if let Ok(Some(pair)) = res {
                pages_data.push(pair);
            }
        }
        pages_data.sort_by_key(|(tp, _)| *tp);
        if let Some((_, first)) = pages_data.first() {
            total_results = first.total_results.unwrap_or(first.results.len() as u32);
            let max_tmdb_items = first.total_pages.unwrap_or(1).min(500) * 20;
            let capped = total_results.min(max_tmdb_items);
            total_pages = ((capped + page_size - 1) / page_size).max(1);
        }
        let flat: Vec<MultiSearchItem> = pages_data
            .into_iter()
            .flat_map(|(_, p)| p.results.into_iter())
            .collect();
        for item in flat.into_iter().skip(offset).take(page_size as usize) {
            raw_results.push((item, None));
        }
    } else if has_filters || media_type == "movie" || media_type == "tv" {
        if media_type == "movie" || media_type == "tv" {
            let path = if media_type == "tv" {
                "discover/tv"
            } else {
                "discover/movie"
            };
            let start_idx = (page_num - 1) * page_size;
            let start_tmdb_page = (start_idx / 20) + 1;
            let end_tmdb_page = ((start_idx + page_size - 1) / 20) + 1;
            let offset = (start_idx % 20) as usize;
            let forced_mt = if media_type == "tv" { "tv" } else { "movie" };

            let mut join_set = tokio::task::JoinSet::new();
            for tp in start_tmdb_page..=end_tmdb_page {
                let c = client.clone();
                let k = api_key.to_string();
                let p = path.to_string();
                let mt = media_type.to_string();
                let yr = year.map(|s| s.to_string());
                let gn = genres.map(|g| g.to_vec());
                let sb = sort_by.map(|s| s.to_string());
                let lg = language.map(|s| s.to_string());
                let ct = country.map(|s| s.to_string());
                join_set.spawn(async move {
                    let mut req = tmdb_get(&c, &k, &p)
                        .query(&[("page", &tp.to_string())]);
                    req = apply_discover_filters(
                        req,
                        &mt,
                        yr.as_deref(),
                        gn.as_deref(),
                        sb.as_deref(),
                        lg.as_deref(),
                        ct.as_deref(),
                    );
                    let resp = req.send().await.ok()?;
                    if !resp.status().is_success() {
                        return None;
                    }
                    let parsed: MultiSearchResponse = resp.json().await.ok()?;
                    Some((tp, parsed))
                });
            }
            let mut pages_data: Vec<(u32, MultiSearchResponse)> = Vec::new();
            while let Some(res) = join_set.join_next().await {
                if let Ok(Some(pair)) = res {
                    pages_data.push(pair);
                }
            }
            pages_data.sort_by_key(|(tp, _)| *tp);
            if let Some((_, first)) = pages_data.first() {
                total_results = first.total_results.unwrap_or(first.results.len() as u32);
                let max_tmdb_items = first.total_pages.unwrap_or(1).min(500) * 20;
                let capped = total_results.min(max_tmdb_items);
                total_pages = ((capped + page_size - 1) / page_size).max(1);
            }
            let flat: Vec<MultiSearchItem> = pages_data
                .into_iter()
                .flat_map(|(_, p)| p.results.into_iter())
                .collect();
            for item in flat.into_iter().skip(offset).take(page_size as usize) {
                raw_results.push((item, Some(forced_mt)));
            }
        } else {
            // "all" with filters: 24 movies + 24 tv shows per page
            let half = page_size / 2;
            let start_idx = (page_num - 1) * half;
            let start_tp = (start_idx / 20) + 1;
            let end_tp = ((start_idx + half - 1) / 20) + 1;
            let offset = (start_idx % 20) as usize;

            let mut movies_pages: Vec<(u32, MultiSearchResponse)> = Vec::new();
            let mut tv_pages: Vec<(u32, MultiSearchResponse)> = Vec::new();
            let mut join_set = tokio::task::JoinSet::new();
            for tp in start_tp..=end_tp {
                for mt in ["movie", "tv"] {
                    let c = client.clone();
                    let k = api_key.to_string();
                    let p = if mt == "tv" { "discover/tv" } else { "discover/movie" }.to_string();
                    let mt_s = mt.to_string();
                    let yr = year.map(|s| s.to_string());
                    let gn = genres.map(|g| g.to_vec());
                    let sb = sort_by.map(|s| s.to_string());
                    let lg = language.map(|s| s.to_string());
                    let ct = country.map(|s| s.to_string());
                    join_set.spawn(async move {
                        let mut req = tmdb_get(&c, &k, &p).query(&[("page", &tp.to_string())]);
                        req = apply_discover_filters(
                            req,
                            &mt_s,
                            yr.as_deref(),
                            gn.as_deref(),
                            sb.as_deref(),
                            lg.as_deref(),
                            ct.as_deref(),
                        );
                        let resp = req.send().await.ok()?;
                        if !resp.status().is_success() {
                            return None;
                        }
                        let parsed: MultiSearchResponse = resp.json().await.ok()?;
                        Some((mt_s, tp, parsed))
                    });
                }
            }
            while let Some(res) = join_set.join_next().await {
                if let Ok(Some((mt_s, tp, parsed))) = res {
                    if mt_s == "tv" {
                        tv_pages.push((tp, parsed));
                    } else {
                        movies_pages.push((tp, parsed));
                    }
                }
            }
            movies_pages.sort_by_key(|(tp, _)| *tp);
            tv_pages.sort_by_key(|(tp, _)| *tp);
            let m_total = movies_pages.first().and_then(|(_, p)| p.total_results).unwrap_or(0);
            let t_total = tv_pages.first().and_then(|(_, p)| p.total_results).unwrap_or(0);
            total_results = m_total + t_total;
            let max_tp = movies_pages
                .first()
                .and_then(|(_, p)| p.total_pages)
                .unwrap_or(1)
                .max(tv_pages.first().and_then(|(_, p)| p.total_pages).unwrap_or(1))
                .min(500);
            total_pages = (((max_tp * 20) + half - 1) / half).max(1);

            let m_items: Vec<MultiSearchItem> = movies_pages
                .into_iter()
                .flat_map(|(_, p)| p.results.into_iter())
                .skip(offset)
                .take(half as usize)
                .collect();
            let t_items: Vec<MultiSearchItem> = tv_pages
                .into_iter()
                .flat_map(|(_, p)| p.results.into_iter())
                .skip(offset)
                .take(half as usize)
                .collect();
            let max_len = m_items.len().max(t_items.len());
            let mut m_iter = m_items.into_iter();
            let mut t_iter = t_items.into_iter();
            for _ in 0..max_len {
                if let Some(m) = m_iter.next() {
                    raw_results.push((m, Some("movie")));
                }
                if let Some(t) = t_iter.next() {
                    raw_results.push((t, Some("tv")));
                }
            }
        }
    } else {
        let start_idx = (page_num - 1) * page_size;
        let start_tmdb_page = (start_idx / 20) + 1;
        let end_tmdb_page = ((start_idx + page_size - 1) / 20) + 1;
        let offset = (start_idx % 20) as usize;

        let mut join_set = tokio::task::JoinSet::new();
        for tp in start_tmdb_page..=end_tmdb_page {
            let c = client.clone();
            let k = api_key.to_string();
            join_set.spawn(async move {
                let resp = tmdb_get(&c, &k, "trending/all/week")
                    .query(&[("page", &tp.to_string())])
                    .send()
                    .await
                    .ok()?;
                if !resp.status().is_success() {
                    return None;
                }
                let parsed: MultiSearchResponse = resp.json().await.ok()?;
                Some((tp, parsed))
            });
        }
        let mut pages_data: Vec<(u32, MultiSearchResponse)> = Vec::new();
        while let Some(res) = join_set.join_next().await {
            if let Ok(Some(pair)) = res {
                pages_data.push(pair);
            }
        }
        pages_data.sort_by_key(|(tp, _)| *tp);
        if let Some((_, first)) = pages_data.first() {
            total_results = first.total_results.unwrap_or(first.results.len() as u32);
            let max_tmdb_items = first.total_pages.unwrap_or(1).min(500) * 20;
            let capped = total_results.min(max_tmdb_items);
            total_pages = ((capped + page_size - 1) / page_size).max(1);
        }
        let flat: Vec<MultiSearchItem> = pages_data
            .into_iter()
            .flat_map(|(_, p)| p.results.into_iter())
            .collect();
        for item in flat.into_iter().skip(offset).take(page_size as usize) {
            raw_results.push((item, None));
        }
    }

    let mut out = Vec::new();
    for (item, forced_mt) in raw_results.into_iter().take(page_size as usize) {
        let mt = if let Some(fmt) = forced_mt {
            fmt
        } else {
            match item.media_type.as_deref() {
                Some("movie") => "movie",
                Some("tv") => "tv",
                Some(_) => continue,
                None => {
                    if media_type == "tv" {
                        "tv"
                    } else {
                        "movie"
                    }
                }
            }
        };
        let title = match item.title.or(item.name) {
            Some(t) if !t.trim().is_empty() => t,
            _ => continue,
        };
        let year = parse_year(item.release_date.as_deref().or(item.first_air_date.as_deref()));
        let genres = crate::db::normalize_genres(
            item.genre_ids
                .unwrap_or_default()
                .into_iter()
                .filter_map(|id| tmdb_genre_name(id).map(|s| s.to_string()))
                .collect(),
        );
        let poster_url = item
            .poster_path
            .map(|p| format!("https://image.tmdb.org/t/p/w342{}", p));

        let (in_library_id, on_disk, track_status, want_to_watch, planned_priority, tier) =
            db.find_discover_library_state(item.id, mt);
        let in_wishlist = db.is_in_want_to_download(item.id, mt);

        out.push(crate::models::DiscoverItem {
            tmdb_id: item.id,
            media_type: mt.to_string(),
            title,
            year,
            director: None,
            genres,
            runtime: None,
            overview: item.overview,
            poster_url,
            imdb_id: None,
            in_library_id,
            on_disk,
            track_status,
            want_to_watch,
            planned_priority,
            tier,
            in_wishlist,
        });
    }

    // Populate directors/creators concurrently for Discover cards
    if !out.is_empty() {
        let mut join_set: tokio::task::JoinSet<(usize, Option<String>)> = tokio::task::JoinSet::new();
        for (idx, d) in out.iter().enumerate() {
            let client = client.clone();
            let key = api_key.to_string();
            let tmdb_id = d.tmdb_id;
            let mt = d.media_type.clone();
            join_set.spawn(async move {
                let director = if mt == "tv" {
                    let path = format!("tv/{}", tmdb_id);
                    if let Ok(resp) = tmdb_get(&client, &key, &path).send().await {
                        if let Ok(detail) = resp.json::<DetailResponse>().await {
                            let creators: Vec<String> = detail
                                .created_by
                                .unwrap_or_default()
                                .into_iter()
                                .map(|c| c.name)
                                .collect();
                            if creators.is_empty() {
                                None
                            } else {
                                Some(creators.join(", "))
                            }
                        } else {
                            None
                        }
                    } else {
                        None
                    }
                } else {
                    let path = format!("movie/{}/credits", tmdb_id);
                    if let Ok(resp) = tmdb_get(&client, &key, &path).send().await {
                        if let Ok(credits) = resp.json::<Credits>().await {
                            let dirs: Vec<String> = credits
                                .crew
                                .unwrap_or_default()
                                .into_iter()
                                .filter(|c| c.job == "Director")
                                .map(|c| c.name)
                                .collect();
                            if dirs.is_empty() {
                                None
                            } else {
                                Some(dirs.join(", "))
                            }
                        } else {
                            None
                        }
                    } else {
                        None
                    }
                };
                (idx, director)
            });
        }
        while let Some(res) = join_set.join_next().await {
            if let Ok((idx, Some(dir))) = res {
                if let Some(item) = out.get_mut(idx) {
                    item.director = Some(dir);
                }
            }
        }
    }

    Ok(crate::models::DiscoverResponse {
        items: out,
        page: resp_page,
        total_pages,
        total_results,
    })
}
