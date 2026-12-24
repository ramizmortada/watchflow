use super::shared::{http_client, parse_year, tmdb_get};
use crate::db::Database;
use serde::Deserialize;
use std::path::{Path, PathBuf};

#[derive(Deserialize)]
struct PersonKnownForRaw {
    title: Option<String>,
    name: Option<String>,
}

#[derive(Deserialize)]
struct PersonSearchResp {
    #[serde(default)]
    total_pages: Option<u32>,
    #[serde(default)]
    total_results: Option<u32>,
    #[serde(default)]
    results: Vec<PersonSearchRaw>,
}

#[derive(Deserialize)]
struct PersonSearchRaw {
    id: i64,
    name: String,
    #[serde(default)]
    profile_path: Option<String>,
    #[serde(default)]
    known_for_department: Option<String>,
    #[serde(default)]
    known_for: Vec<PersonKnownForRaw>,
}

fn format_department_noun(dept: Option<&str>) -> Option<String> {
    let d = dept?.trim();
    if d.is_empty() {
        return None;
    }
    let mapped = match d.to_ascii_lowercase().as_str() {
        "acting" => "Actor",
        "directing" => "Director",
        "writing" => "Writer",
        "production" => "Producer",
        "editing" => "Editor",
        "camera" => "Cinematographer",
        "sound" => "Sound",
        "art" => "Art Director",
        _ => d,
    };
    Some(mapped.to_string())
}

pub async fn search_tmdb_people(
    api_key: &str,
    query: &str,
    page: Option<u32>,
    limit: Option<u32>,
) -> Result<crate::models::TmdbPeopleResponse, String> {
    let trimmed = query.trim();
    let page_num = page.unwrap_or(1).max(1);
    // A small limit (command search shows ≤ 8 people) means one TMDB page
    // instead of the default three.
    let page_size: u32 = limit.unwrap_or(48).clamp(1, 48);
    let client = http_client()?;

    let start_idx = (page_num - 1) * page_size;
    let start_tp = (start_idx / 20) + 1;
    let end_tp = ((start_idx + page_size - 1) / 20) + 1;
    let offset = (start_idx % 20) as usize;

    let mut join_set = tokio::task::JoinSet::new();
    for tp in start_tp..=end_tp {
        let c = client.clone();
        let k = api_key.to_string();
        let q = trimmed.to_string();
        join_set.spawn(async move {
            let req = if q.is_empty() {
                tmdb_get(&c, &k, "person/popular").query(&[("page", &tp.to_string())])
            } else {
                tmdb_get(&c, &k, "search/person")
                    .query(&[("query", q.as_str()), ("page", &tp.to_string())])
            };
            let resp = req.send().await.ok()?;
            if !resp.status().is_success() {
                return None;
            }
            let parsed: PersonSearchResp = resp.json().await.ok()?;
            Some((tp, parsed))
        });
    }

    let mut pages_data: Vec<(u32, PersonSearchResp)> = Vec::new();
    while let Some(res) = join_set.join_next().await {
        if let Ok(Some(pair)) = res {
            pages_data.push(pair);
        }
    }
    pages_data.sort_by_key(|(tp, _)| *tp);

    let mut total_results = 0u32;
    let mut total_pages = 1u32;
    if let Some((_, first)) = pages_data.first() {
        total_results = first.total_results.unwrap_or(first.results.len() as u32);
        let max_tmdb_items = first.total_pages.unwrap_or(1).min(500) * 20;
        let capped = total_results.min(max_tmdb_items);
        total_pages = ((capped + page_size - 1) / page_size).max(1);
    }

    let items = pages_data
        .into_iter()
        .flat_map(|(_, p)| p.results.into_iter())
        .skip(offset)
        .take(page_size as usize)
        .map(|p| crate::models::TmdbPersonSearchItem {
            tmdb_id: p.id,
            name: p.name,
            department: format_department_noun(p.known_for_department.as_deref()),
            profile_url: p
                .profile_path
                .map(|path| format!("https://image.tmdb.org/t/p/w185{}", path)),
            known_for: p
                .known_for
                .into_iter()
                .filter_map(|k| k.title.or(k.name))
                .filter(|t| !t.trim().is_empty())
                .take(3)
                .collect(),
        })
        .collect();

    Ok(crate::models::TmdbPeopleResponse {
        items,
        page: page_num,
        total_pages,
        total_results,
    })
}

#[derive(Deserialize)]
struct PersonDetailResp {
    id: i64,
    name: String,
    known_for_department: Option<String>,
    biography: Option<String>,
    birthday: Option<String>,
    place_of_birth: Option<String>,
    profile_path: Option<String>,
    combined_credits: Option<PersonCombinedCredits>,
}

#[derive(Deserialize)]
struct PersonCombinedCredits {
    #[serde(default)]
    crew: Vec<PersonCrewCredit>,
    #[serde(default)]
    cast: Vec<PersonCastCredit>,
}

#[derive(Deserialize)]
struct PersonCrewCredit {
    id: i64,
    media_type: Option<String>,
    title: Option<String>,
    name: Option<String>,
    release_date: Option<String>,
    first_air_date: Option<String>,
    overview: Option<String>,
    poster_path: Option<String>,
    #[serde(default)]
    genre_ids: Vec<i64>,
    job: Option<String>,
    popularity: Option<f64>,
    #[serde(default)]
    video: Option<bool>,
}

#[derive(Deserialize)]
struct PersonCastCredit {
    id: i64,
    media_type: Option<String>,
    title: Option<String>,
    name: Option<String>,
    release_date: Option<String>,
    first_air_date: Option<String>,
    overview: Option<String>,
    poster_path: Option<String>,
    #[serde(default)]
    genre_ids: Vec<i64>,
    popularity: Option<f64>,
    #[serde(default)]
    video: Option<bool>,
}

#[derive(Deserialize)]
struct FilmographyMovieDetail {
    runtime: Option<i32>,
    #[serde(default)]
    video: Option<bool>,
    keywords: Option<FilmographyKeywords>,
}

#[derive(Deserialize)]
struct FilmographyKeywords {
    #[serde(default)]
    keywords: Vec<FilmographyKeyword>,
}

#[derive(Deserialize)]
struct FilmographyKeyword {
    name: String,
}

fn is_non_feature_keyword(name: &str) -> bool {
    let lower = name.trim().to_ascii_lowercase();
    matches!(
        lower.as_str(),
        "music video" | "short film" | "lyric video" | "short"
    )
}

fn is_upcoming_release(release_date: Option<&str>) -> bool {
    let Some(raw) = release_date.map(str::trim).filter(|s| !s.is_empty()) else {
        return true;
    };
    let today = chrono::Utc::now().format("%Y-%m-%d").to_string();
    raw > today.as_str()
}

fn sanitize_director_slug(name: &str) -> String {
    let mut slug: String = name
        .trim()
        .to_lowercase()
        .chars()
        .map(|c| if c.is_ascii_alphanumeric() { c } else { '_' })
        .collect();
    if slug.is_empty() {
        slug = "director".to_string();
    }
    slug
}

#[derive(Deserialize)]
struct PersonProfileImageRaw {
    #[serde(default)]
    profile_path: Option<String>,
}

/// Remote TMDB portrait URLs (w185) keyed by TMDB person id. Ids without a
/// portrait map to `None`; failed lookups are omitted.
pub async fn fetch_person_avatars_by_tmdb_ids(
    api_key: &str,
    tmdb_ids: Vec<i64>,
) -> std::collections::HashMap<i64, Option<String>> {
    use std::collections::{HashMap, HashSet};
    let mut out: HashMap<i64, Option<String>> = HashMap::new();
    let mut seen: HashSet<i64> = HashSet::new();
    let ids: Vec<i64> = tmdb_ids
        .into_iter()
        .filter(|id| *id > 0 && seen.insert(*id))
        .take(40)
        .collect();
    if ids.is_empty() {
        return out;
    }
    let client = match http_client() {
        Ok(c) => c,
        Err(_) => return out,
    };
    let mut join_set = tokio::task::JoinSet::new();
    for id in ids {
        let c = client.clone();
        let k = api_key.to_string();
        join_set.spawn(async move {
            let resp = tmdb_get(&c, &k, &format!("person/{}", id))
                .send()
                .await
                .ok()?;
            if !resp.status().is_success() {
                return None;
            }
            let parsed: PersonProfileImageRaw = resp.json().await.ok()?;
            let url = parsed
                .profile_path
                .map(|path| format!("https://image.tmdb.org/t/p/w185{}", path));
            Some((id, url))
        });
    }
    while let Some(res) = join_set.join_next().await {
        if let Ok(Some((id, url))) = res {
            out.insert(id, url);
        }
    }
    out
}

pub async fn fetch_director_avatars(
    api_key: &str,
    cache_dir: &Path,
    names: Vec<String>,
) -> std::collections::HashMap<String, Option<String>> {
    use std::collections::HashMap;
    let mut result: HashMap<String, Option<String>> = HashMap::new();
    let dir = cache_dir.join("directors");
    let _ = std::fs::create_dir_all(&dir);

    let mut to_fetch: Vec<(String, PathBuf, PathBuf)> = Vec::new();
    for raw_name in names {
        let name = raw_name.trim().to_string();
        if name.is_empty() || result.contains_key(&name) {
            continue;
        }
        let slug = sanitize_director_slug(&name);
        let jpg_path = dir.join(format!("{}.jpg", slug));
        let none_path = dir.join(format!("{}.none", slug));
        if jpg_path.exists() {
            result.insert(name, Some(jpg_path.to_string_lossy().to_string()));
        } else if none_path.exists() {
            result.insert(name, None);
        } else {
            to_fetch.push((name, jpg_path, none_path));
        }
    }

    if to_fetch.is_empty() {
        return result;
    }

    let Ok(client) = http_client() else {
        return result;
    };
    let sem = std::sync::Arc::new(tokio::sync::Semaphore::new(6));
    let mut join_set = tokio::task::JoinSet::new();

    for (name, jpg_path, none_path) in to_fetch {
        let c = client.clone();
        let key = api_key.to_string();
        let sem_c = sem.clone();
        join_set.spawn(async move {
            let Ok(_permit) = sem_c.acquire().await else {
                return (name, None);
            };
            let resp = tmdb_get(&c, &key, "search/person")
                .query(&[("query", name.as_str())])
                .send()
                .await;
            let Ok(resp) = resp else {
                return (name, None);
            };
            if !resp.status().is_success() {
                return (name, None);
            }
            let Ok(parsed) = resp.json::<PersonSearchResp>().await else {
                return (name, None);
            };
            let profile_path = parsed
                .results
                .iter()
                .find(|p| p.name.eq_ignore_ascii_case(&name) && p.profile_path.is_some())
                .or_else(|| parsed.results.iter().find(|p| p.profile_path.is_some()))
                .and_then(|p| p.profile_path.as_ref());

            if let Some(pp) = profile_path {
                let url = format!("https://image.tmdb.org/t/p/w342{}", pp);
                if let Ok(img_resp) = c.get(&url).send().await {
                    if img_resp.status().is_success() {
                        if let Ok(bytes) = img_resp.bytes().await {
                            if std::fs::write(&jpg_path, &bytes).is_ok() {
                                return (name, Some(jpg_path.to_string_lossy().to_string()));
                            }
                        }
                    }
                }
            }
            let _ = std::fs::write(&none_path, b"");
            (name, None)
        });
    }

    while let Some(res) = join_set.join_next().await {
        if let Ok((name, path_opt)) = res {
            result.insert(name, path_opt);
        }
    }

    result
}

pub async fn fetch_person_filmography(
    db: &Database,
    api_key: &str,
    person_name: &str,
) -> Result<crate::models::TmdbPersonProfile, String> {
    let client = http_client()?;
    let search_resp = tmdb_get(&client, api_key, "search/person")
        .query(&[("query", person_name.trim())])
        .send()
        .await
        .map_err(|e| format!("TMDB person search failed: {}", e))?;

    if !search_resp.status().is_success() {
        return Err(format!("TMDB returned status {}", search_resp.status()));
    }
    let search_parsed: PersonSearchResp = search_resp.json().await.map_err(|e| e.to_string())?;
    let trimmed_name = person_name.trim();
    let person_id = search_parsed
        .results
        .iter()
        .filter(|p| p.name.eq_ignore_ascii_case(trimmed_name))
        .max_by_key(|p| {
            let is_directing = p
                .known_for_department
                .as_deref()
                .map(|d| d.eq_ignore_ascii_case("Directing"))
                .unwrap_or(false);
            let has_known_for = !p.known_for.is_empty();
            let has_avatar = p.profile_path.is_some();
            (is_directing, has_known_for, has_avatar)
        })
        .or_else(|| search_parsed.results.first())
        .map(|p| p.id)
        .ok_or_else(|| format!("Person \"{}\" not found on TMDB", person_name))?;

    fetch_person_profile_by_tmdb_id(db, api_key, person_id).await
}

/// Fetch a TMDB person profile (bio, portrait, combined credits) directly by
/// TMDB person id, applying the same mapping and filtering rules as the name
/// search path.
pub async fn fetch_person_profile_by_tmdb_id(
    db: &Database,
    api_key: &str,
    person_id: i64,
) -> Result<crate::models::TmdbPersonProfile, String> {
    let client = http_client()?;
    let detail_resp = tmdb_get(&client, api_key, &format!("person/{}", person_id))
        .query(&[("append_to_response", "combined_credits")])
        .send()
        .await
        .map_err(|e| format!("TMDB person detail failed: {}", e))?;

    if !detail_resp.status().is_success() {
        return Err(format!("TMDB returned status {}", detail_resp.status()));
    }

    let detail: PersonDetailResp = detail_resp.json().await.map_err(|e| e.to_string())?;
    let credits = detail.combined_credits.unwrap_or(PersonCombinedCredits {
        crew: vec![],
        cast: vec![],
    });

    let mut directed: Vec<PersonCrewCredit> = credits
        .crew
        .iter()
        .filter(|c| {
            matches!(
                c.job.as_deref(),
                Some("Director" | "Creator" | "Series Director")
            )
        })
        .map(|c| PersonCrewCredit {
            id: c.id,
            media_type: c.media_type.clone(),
            title: c.title.clone(),
            name: c.name.clone(),
            release_date: c.release_date.clone(),
            first_air_date: c.first_air_date.clone(),
            overview: c.overview.clone(),
            poster_path: c.poster_path.clone(),
            genre_ids: c.genre_ids.clone(),
            job: c.job.clone(),
            popularity: c.popularity,
            video: c.video,
        })
        .collect();

    directed.sort_by(|a, b| {
        let ya = parse_year(a.release_date.as_deref().or(a.first_air_date.as_deref())).unwrap_or(0);
        let yb = parse_year(b.release_date.as_deref().or(b.first_air_date.as_deref())).unwrap_or(0);
        yb.cmp(&ya).then_with(|| {
            b.popularity
                .unwrap_or(0.0)
                .partial_cmp(&a.popularity.unwrap_or(0.0))
                .unwrap_or(std::cmp::Ordering::Equal)
        })
    });

    let mut cast_sorted = credits.cast;
    cast_sorted.sort_by(|a, b| {
        b.popularity
            .unwrap_or(0.0)
            .partial_cmp(&a.popularity.unwrap_or(0.0))
            .unwrap_or(std::cmp::Ordering::Equal)
            .then_with(|| {
                let ya = parse_year(a.release_date.as_deref().or(a.first_air_date.as_deref())).unwrap_or(0);
                let yb = parse_year(b.release_date.as_deref().or(b.first_air_date.as_deref())).unwrap_or(0);
                yb.cmp(&ya)
            })
    });

    let mut seen = std::collections::HashSet::new();
    let mut filmography = Vec::new();
    let mut directed_keys: Vec<String> = Vec::new();
    let mut acted_keys: Vec<String> = Vec::new();
    let mut movie_meta: Vec<(usize, i64, bool, bool)> = Vec::new();

    for c in directed {
        let mt = match c.media_type.as_deref() {
            Some("movie") => "movie",
            Some("tv") => "tv",
            _ => continue,
        };
        if mt == "movie" && c.video == Some(true) {
            continue;
        }
        let key = format!("{}-{}", mt, c.id);
        directed_keys.push(key);
        if !seen.insert((mt.to_string(), c.id)) {
            continue;
        }
        let title = match c.title.or(c.name) {
            Some(t) if !t.trim().is_empty() => t,
            _ => continue,
        };
        let is_music_genre = mt == "movie" && c.genre_ids.contains(&10402);
        let is_upcoming = mt == "movie" && is_upcoming_release(c.release_date.as_deref());
        let year = parse_year(c.release_date.as_deref().or(c.first_air_date.as_deref()));
        let genres = crate::db::normalize_genres(
            c.genre_ids
                .into_iter()
                .flat_map(|id| crate::db::tmdb_genre_names(id).iter().map(|s| s.to_string()))
                .collect(),
        );
        let poster_url = c
            .poster_path
            .map(|p| format!("https://image.tmdb.org/t/p/w342{}", p));
        let (in_library_id, on_disk, track_status, want_to_watch, planned_priority, tier) =
            db.find_discover_library_state(c.id, mt);
        let in_wishlist = db.is_in_want_to_download(c.id, mt);

        let idx = filmography.len();
        if mt == "movie" {
            movie_meta.push((idx, c.id, is_music_genre, is_upcoming));
        }

        filmography.push(crate::models::DiscoverItem {
            tmdb_id: c.id,
            media_type: mt.to_string(),
            title,
            year,
            director: Some(detail.name.clone()),
            genres,
            runtime: None,
            overview: c.overview,
            poster_url,
            imdb_id: None,
            in_library_id,
            on_disk,
            track_status,
            want_to_watch,
            planned_priority,
            tier,
            in_wishlist,
            poster_local_path: None,
        });
    }

    for c in cast_sorted.into_iter().take(120) {
        let mt = match c.media_type.as_deref() {
            Some("movie") => "movie",
            Some("tv") => "tv",
            _ => continue,
        };
        if mt == "movie" && c.video == Some(true) {
            continue;
        }
        let key = format!("{}-{}", mt, c.id);
        acted_keys.push(key);
        if !seen.insert((mt.to_string(), c.id)) {
            continue;
        }
        let title = match c.title.or(c.name) {
            Some(t) if !t.trim().is_empty() => t,
            _ => continue,
        };
        let is_music_genre = mt == "movie" && c.genre_ids.contains(&10402);
        let is_upcoming = mt == "movie" && is_upcoming_release(c.release_date.as_deref());
        let year = parse_year(c.release_date.as_deref().or(c.first_air_date.as_deref()));
        let genres = crate::db::normalize_genres(
            c.genre_ids
                .into_iter()
                .flat_map(|id| crate::db::tmdb_genre_names(id).iter().map(|s| s.to_string()))
                .collect(),
        );
        let poster_url = c
            .poster_path
            .map(|p| format!("https://image.tmdb.org/t/p/w342{}", p));
        let (in_library_id, on_disk, track_status, want_to_watch, planned_priority, tier) =
            db.find_discover_library_state(c.id, mt);
        let in_wishlist = db.is_in_want_to_download(c.id, mt);

        let idx = filmography.len();
        if mt == "movie" && movie_meta.len() < 24 {
            movie_meta.push((idx, c.id, is_music_genre, is_upcoming));
        }

        filmography.push(crate::models::DiscoverItem {
            tmdb_id: c.id,
            media_type: mt.to_string(),
            title,
            year,
            director: None,
            genres,
            runtime: None,
            overview: c.overview,
            poster_url,
            imdb_id: None,
            in_library_id,
            on_disk,
            track_status,
            want_to_watch,
            planned_priority,
            tier,
            in_wishlist,
            poster_local_path: None,
        });
    }

    // Filter out short films (< 40 min) and music videos, and populate movie runtimes.
    if !movie_meta.is_empty() {
        let sem = std::sync::Arc::new(tokio::sync::Semaphore::new(8));
        let mut join_set: tokio::task::JoinSet<(usize, bool, Option<i32>)> =
            tokio::task::JoinSet::new();

        for (idx, tmdb_id, is_music_genre, is_upcoming) in movie_meta {
            let client = client.clone();
            let key = api_key.to_string();
            let sem = sem.clone();
            join_set.spawn(async move {
                let _permit = sem.acquire_owned().await.ok();
                let resp = tmdb_get(&client, &key, &format!("movie/{}", tmdb_id))
                    .query(&[("append_to_response", "keywords")])
                    .send()
                    .await;

                let Ok(resp) = resp else {
                    return (idx, true, None);
                };
                if !resp.status().is_success() {
                    return (idx, true, None);
                }
                let Ok(md) = resp.json::<FilmographyMovieDetail>().await else {
                    return (idx, true, None);
                };

                let runtime = md.runtime.filter(|&r| r > 0);
                let is_video = md.video == Some(true);
                let has_non_feature_keyword = md
                    .keywords
                    .map(|kw| kw.keywords.iter().any(|k| is_non_feature_keyword(&k.name)))
                    .unwrap_or(false);
                let is_short = runtime.is_some_and(|r| r < 40);
                let is_unverified_music_video = is_music_genre && !is_upcoming && runtime.is_none();

                let keep = !is_video
                    && !has_non_feature_keyword
                    && !is_short
                    && !is_unverified_music_video;
                (idx, keep, runtime)
            });
        }

        let mut keep_flags = vec![true; filmography.len()];
        while let Some(res) = join_set.join_next().await {
            if let Ok((idx, keep, runtime)) = res {
                keep_flags[idx] = keep;
                if let Some(r) = runtime {
                    filmography[idx].runtime = Some(r);
                }
            }
        }

        let mut i = 0;
        filmography.retain(|_| {
            let keep = keep_flags[i];
            i += 1;
            keep
        });
    }

    let surviving: std::collections::HashSet<String> = filmography
        .iter()
        .map(|item| format!("{}-{}", item.media_type, item.tmdb_id))
        .collect();
    directed_keys.retain(|k| surviving.contains(k));
    acted_keys.retain(|k| surviving.contains(k));

    Ok(crate::models::TmdbPersonProfile {
        id: detail.id,
        person_id: None,
        tmdb_person_id: Some(detail.id),
        photo_local_path: None,
        name: detail.name,
        department: format_department_noun(detail.known_for_department.as_deref()),
        biography: detail.biography.filter(|b| !b.trim().is_empty()),
        birthday: detail.birthday.filter(|b| !b.trim().is_empty()),
        place_of_birth: detail.place_of_birth.filter(|p| !p.trim().is_empty()),
        profile_url: detail
            .profile_path
            .map(|p| format!("https://image.tmdb.org/t/p/w342{}", p)),
        filmography,
        directed_keys,
        acted_keys,
    })
}
