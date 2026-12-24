//! Official genre table shared by every title in the library.
//!
//! The list is the 18 TMDB movie genres (same official list as Musubi's
//! `MOVIE_GENRES`). Compound TMDB TV genres ("Action & Adventure",
//! "Sci-Fi & Fantasy", "War & Politics") are expanded into their official
//! parts, and non-movie genres (Talk, Soap, Kids, News, Reality, TV Movie, ...)
//! are dropped. All genre writers normalize through this module so the
//! `genres` table and every `genres_json` column stay consistent.

use rusqlite::{params, Connection};

pub struct GenreDef {
    pub name: &'static str,
    pub slug: &'static str,
    pub tmdb_movie_id: i64,
    pub tmdb_tv_id: i64,
    pub aliases: &'static [&'static str],
}

/// The one official genre list, in display order.
pub const OFFICIAL_GENRES: [GenreDef; 18] = [
    GenreDef { name: "Action", slug: "action", tmdb_movie_id: 28, tmdb_tv_id: 10759, aliases: &[] },
    GenreDef { name: "Adventure", slug: "adventure", tmdb_movie_id: 12, tmdb_tv_id: 10759, aliases: &[] },
    GenreDef { name: "Animation", slug: "animation", tmdb_movie_id: 16, tmdb_tv_id: 16, aliases: &[] },
    GenreDef { name: "Comedy", slug: "comedy", tmdb_movie_id: 35, tmdb_tv_id: 35, aliases: &[] },
    GenreDef { name: "Crime", slug: "crime", tmdb_movie_id: 80, tmdb_tv_id: 80, aliases: &[] },
    GenreDef { name: "Documentary", slug: "documentary", tmdb_movie_id: 99, tmdb_tv_id: 99, aliases: &[] },
    GenreDef { name: "Drama", slug: "drama", tmdb_movie_id: 18, tmdb_tv_id: 18, aliases: &[] },
    GenreDef { name: "Family", slug: "family", tmdb_movie_id: 10751, tmdb_tv_id: 10751, aliases: &[] },
    GenreDef { name: "Fantasy", slug: "fantasy", tmdb_movie_id: 14, tmdb_tv_id: 10765, aliases: &[] },
    GenreDef { name: "History", slug: "history", tmdb_movie_id: 36, tmdb_tv_id: 36, aliases: &[] },
    GenreDef { name: "Horror", slug: "horror", tmdb_movie_id: 27, tmdb_tv_id: 27, aliases: &[] },
    GenreDef { name: "Music", slug: "music", tmdb_movie_id: 10402, tmdb_tv_id: 10402, aliases: &["Musical"] },
    GenreDef { name: "Mystery", slug: "mystery", tmdb_movie_id: 9648, tmdb_tv_id: 9648, aliases: &[] },
    GenreDef { name: "Romance", slug: "romance", tmdb_movie_id: 10749, tmdb_tv_id: 10749, aliases: &[] },
    GenreDef {
        name: "Science Fiction",
        slug: "science-fiction",
        tmdb_movie_id: 878,
        tmdb_tv_id: 10765,
        aliases: &["Sci-Fi", "Sci Fi", "Science-Fiction", "SciFi", "SF"],
    },
    GenreDef { name: "Thriller", slug: "thriller", tmdb_movie_id: 53, tmdb_tv_id: 53, aliases: &[] },
    GenreDef { name: "War", slug: "war", tmdb_movie_id: 10752, tmdb_tv_id: 10768, aliases: &[] },
    GenreDef { name: "Western", slug: "western", tmdb_movie_id: 37, tmdb_tv_id: 37, aliases: &[] },
];

/// Lowercase, trim and collapse internal whitespace for loose comparisons.
fn normalize_key(raw: &str) -> String {
    raw.split_whitespace().collect::<Vec<_>>().join(" ").to_lowercase()
}

/// Returns the official genre name for an exact name, slug or alias.
pub fn canonical_genre(raw: &str) -> Option<&'static str> {
    let key = normalize_key(raw);
    if key.is_empty() {
        return None;
    }
    for def in OFFICIAL_GENRES.iter() {
        if normalize_key(def.name) == key || def.slug == key {
            return Some(def.name);
        }
        if def.aliases.iter().any(|a| normalize_key(a) == key) {
            return Some(def.name);
        }
    }
    None
}

/// Splits compound genres ("Action & Adventure", "Sci-Fi & Fantasy") into parts.
fn expand_genre(raw: &str) -> Vec<&'static str> {
    if let Some(name) = canonical_genre(raw) {
        return vec![name];
    }
    let mut out = Vec::new();
    for part in raw.split(['&', '/', ',']) {
        // " and " is a compound separator too ("Action and Adventure").
        for sub in part.split(" and ") {
            if let Some(name) = canonical_genre(sub) {
                if !out.contains(&name) {
                    out.push(name);
                }
            }
        }
    }
    out
}

/// Normalizes a raw genre list: expands compounds, maps aliases to the
/// official name, drops non-official genres, dedupes and keeps input order.
pub fn normalize_genres(raw: Vec<String>) -> Vec<String> {
    let mut out: Vec<String> = Vec::new();
    for g in raw {
        for name in expand_genre(&g) {
            if !out.iter().any(|x| x == name) {
                out.push(name.to_string());
            }
        }
    }
    out
}

/// Official genre names for a TMDB genre id (TV-only ids map to their parts).
pub fn tmdb_genre_names(id: i64) -> &'static [&'static str] {
    match id {
        28 => &["Action"],
        12 => &["Adventure"],
        16 => &["Animation"],
        35 => &["Comedy"],
        80 => &["Crime"],
        99 => &["Documentary"],
        18 => &["Drama"],
        10751 => &["Family"],
        14 => &["Fantasy"],
        36 => &["History"],
        27 => &["Horror"],
        10402 => &["Music"],
        9648 => &["Mystery"],
        10749 => &["Romance"],
        878 => &["Science Fiction"],
        53 => &["Thriller"],
        10752 => &["War"],
        37 => &["Western"],
        10759 => &["Action", "Adventure"],
        10765 => &["Science Fiction", "Fantasy"],
        10768 => &["War"],
        _ => &[],
    }
}

/// TMDB genre id for an official genre name, honoring movie vs TV ids.
pub fn tmdb_genre_id(name: &str, media_type: &str) -> Option<i64> {
    let key = normalize_key(name);
    if media_type == "tv" {
        match key.as_str() {
            "action & adventure" => return Some(10759),
            "sci-fi & fantasy" | "science fiction & fantasy" => return Some(10765),
            "war & politics" => return Some(10768),
            "kids" => return Some(10762),
            _ => {}
        }
    }
    let canonical = canonical_genre(name)?;
    let def = OFFICIAL_GENRES.iter().find(|d| d.name == canonical)?;
    Some(if media_type == "tv" { def.tmdb_tv_id } else { def.tmdb_movie_id })
}

/// Cinemeta catalog genre names differ from TMDB for Science Fiction.
pub fn cinemeta_genre_name(name: &str) -> &str {
    match canonical_genre(name) {
        Some("Science Fiction") => "Sci-Fi",
        Some(other) => other,
        None => name.trim(),
    }
}

/// Creates the `genres` table and syncs it with `OFFICIAL_GENRES`. Non-official
/// rows are removed, so the table is always exactly the official list.
pub(super) fn seed_official_genres(conn: &Connection) -> Result<(), String> {
    conn.execute_batch(
        "CREATE TABLE IF NOT EXISTS genres (
            id INTEGER PRIMARY KEY,
            name TEXT NOT NULL UNIQUE,
            slug TEXT NOT NULL UNIQUE,
            sort_order INTEGER NOT NULL,
            tmdb_movie_id INTEGER NOT NULL,
            tmdb_tv_id INTEGER NOT NULL
        );",
    )
    .map_err(|e| e.to_string())?;

    let names: Vec<&str> = OFFICIAL_GENRES.iter().map(|g| g.name).collect();
    let placeholders = vec!["?"; names.len()].join(", ");
    let sql = format!("DELETE FROM genres WHERE name NOT IN ({})", placeholders);
    conn.execute(&sql, rusqlite::params_from_iter(names.iter()))
        .map_err(|e| e.to_string())?;

    for (idx, g) in OFFICIAL_GENRES.iter().enumerate() {
        conn.execute(
            "INSERT INTO genres (name, slug, sort_order, tmdb_movie_id, tmdb_tv_id)
             VALUES (?1, ?2, ?3, ?4, ?5)
             ON CONFLICT(name) DO UPDATE SET
               slug = excluded.slug,
               sort_order = excluded.sort_order,
               tmdb_movie_id = excluded.tmdb_movie_id,
               tmdb_tv_id = excluded.tmdb_tv_id",
            params![g.name, g.slug, idx as i64, g.tmdb_movie_id, g.tmdb_tv_id],
        )
        .map_err(|e| e.to_string())?;
    }
    Ok(())
}

fn normalize_json_column(conn: &Connection, table: &str, key_col: &str) -> Result<(), String> {
    let mut stmt = conn
        .prepare(&format!(
            "SELECT CAST({} AS TEXT), genres_json FROM {}",
            key_col, table
        ))
        .map_err(|e| e.to_string())?;
    let rows: Vec<(String, String)> = stmt
        .query_map([], |r| Ok((r.get(0)?, r.get(1)?)))
        .map_err(|e| e.to_string())?
        .filter_map(|r| r.ok())
        .collect();
    drop(stmt);

    for (key, raw_json) in rows {
        let Ok(parsed) = serde_json::from_str::<Vec<String>>(&raw_json) else {
            continue;
        };
        let normalized = normalize_genres(parsed.clone());
        if normalized != parsed {
            if let Ok(next_json) = serde_json::to_string(&normalized) {
                conn.execute(
                    &format!("UPDATE {} SET genres_json = ?1 WHERE {} = ?2", table, key_col),
                    params![next_json, key],
                )
                .map_err(|e| e.to_string())?;
            }
        }
    }
    Ok(())
}

/// Rewrites legacy genre values in every table that stores `genres_json`.
/// Idempotent; runs on each startup after the official table is seeded.
pub(super) fn migrate_existing_genres(conn: &Connection) -> Result<(), String> {
    for (table, key_col) in [
        ("media_items", "id"),
        ("want_to_download", "id"),
        ("torrent_matches", "hash"),
    ] {
        normalize_json_column(conn, table, key_col)?;
    }
    Ok(())
}
