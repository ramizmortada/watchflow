use super::shared::{detail_origin_countries, http_client, tmdb_get, DetailResponse, KeywordsBlock};
use crate::db::Database;
use rusqlite::params;

pub async fn backfill_missing_keywords(db: &Database, api_key: &str) -> Result<usize, String> {
    if api_key.trim().is_empty() {
        return Ok(0);
    }
    let _ = api_key;
    let targets: Vec<(i64, i64, String)> = {
        let conn = db.conn.lock().map_err(|e| e.to_string())?;
        let mut stmt = conn
            .prepare(
                "SELECT id, tmdb_id, media_type
                 FROM media_items
                 WHERE tmdb_id IS NOT NULL AND keywords_json = '[]'",
            )
            .map_err(|e| e.to_string())?;
        let rows: Vec<(i64, i64, String)> = stmt
            .query_map([], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)))
            .map_err(|e| e.to_string())?
            .filter_map(|r| r.ok())
            .collect();
        rows
    };

    if targets.is_empty() {
        return Ok(0);
    }

    let client = http_client()?;
    let mut updated = 0usize;

    for chunk in targets.chunks(8) {
        let mut handles = Vec::with_capacity(chunk.len());
        for (item_id, tmdb_id, media_type) in chunk {
            let client = client.clone();
            let api_key = api_key.to_string();
            let endpoint = if media_type == "tv" { "tv" } else { "movie" };
            let path = format!("{}/{}/keywords", endpoint, tmdb_id);
            let item_id = *item_id;
            handles.push(tokio::spawn(async move {
                let resp = tmdb_get(&client, &api_key, &path)
                    .send()
                    .await
                    .ok()?;
                if !resp.status().is_success() {
                    return None;
                }
                let kb = resp.json::<KeywordsBlock>().await.ok()?;
                let kws: Vec<String> = kb
                    .keywords
                    .or(kb.results)
                    .unwrap_or_default()
                    .into_iter()
                    .map(|k| k.name.trim().to_string())
                    .filter(|k| !k.is_empty())
                    .take(20)
                    .collect();
                Some((item_id, kws))
            }));
        }

        for h in handles {
            if let Ok(Some((item_id, kws))) = h.await {
                if !kws.is_empty() {
                    if let Ok(json) = serde_json::to_string(&kws) {
                        if let Ok(conn) = db.conn.lock() {
                            if conn
                                .execute(
                                    "UPDATE media_items SET keywords_json = ?1 WHERE id = ?2",
                                    params![json, item_id],
                                )
                                .is_ok()
                            {
                                updated += 1;
                            }
                        }
                    }
                }
            }
        }
    }

    Ok(updated)
}

pub async fn fetch_title_facets(
    api_key: &str,
    tmdb_id: i64,
    media_type: &str,
) -> Option<(Option<String>, Vec<String>)> {
    let endpoint = if media_type == "tv" { "tv" } else { "movie" };
    let client = http_client().ok()?;
    let resp = tmdb_get(&client, api_key, &format!("{}/{}", endpoint, tmdb_id))
        .send()
        .await
        .ok()?;
    if !resp.status().is_success() {
        return None;
    }
    let detail: DetailResponse = resp.json().await.ok()?;
    let language = detail
        .original_language
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty());
    let countries = detail_origin_countries(&detail.origin_country, &detail.production_countries);
    Some((language, countries))
}

pub async fn backfill_language_country(db: &Database, api_key: &str) -> Result<usize, String> {
    if api_key.trim().is_empty() {
        return Ok(0);
    }
    // (row id, tmdb id, media type, is_want_to_download)
    let targets: Vec<(i64, i64, String, bool)> = {
        let conn = db.conn.lock().map_err(|e| e.to_string())?;
        let mut rows: Vec<(i64, i64, String, bool)> = Vec::new();
        {
            let mut stmt = conn
                .prepare(
                    "SELECT id, tmdb_id, media_type
                     FROM media_items
                     WHERE tmdb_id IS NOT NULL AND original_language IS NULL",
                )
                .map_err(|e| e.to_string())?;
            let mapped = stmt
                .query_map([], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)))
                .map_err(|e| e.to_string())?;
            for r in mapped.flatten() {
                rows.push((r.0, r.1, r.2, false));
            }
        }
        {
            let mut stmt = conn
                .prepare(
                    "SELECT id, tmdb_id, media_type
                     FROM want_to_download
                     WHERE original_language IS NULL",
                )
                .map_err(|e| e.to_string())?;
            let mapped = stmt
                .query_map([], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)))
                .map_err(|e| e.to_string())?;
            for r in mapped.flatten() {
                rows.push((r.0, r.1, r.2, true));
            }
        }
        rows
    };

    if targets.is_empty() {
        return Ok(0);
    }

    let mut updated = 0usize;

    for chunk in targets.chunks(8) {
        let mut handles = Vec::with_capacity(chunk.len());
        for (row_id, tmdb_id, media_type, is_wtd) in chunk {
            let api_key = api_key.to_string();
            let media_type = media_type.clone();
            let row_id = *row_id;
            let tmdb_id = *tmdb_id;
            let is_wtd = *is_wtd;
            handles.push(tokio::spawn(async move {
                let (lang, countries) = fetch_title_facets(&api_key, tmdb_id, &media_type).await?;
                Some((row_id, is_wtd, lang, countries))
            }));
        }

        for h in handles {
            if let Ok(Some((row_id, is_wtd, lang, countries))) = h.await {
                if lang.is_none() && countries.is_empty() {
                    continue;
                }
                let countries_json = if countries.is_empty() {
                    "[]".to_string()
                } else {
                    serde_json::to_string(&countries).unwrap_or_else(|_| "[]".to_string())
                };
                if let Ok(conn) = db.conn.lock() {
                    let table = if is_wtd { "want_to_download" } else { "media_items" };
                    let sql = format!(
                        "UPDATE {} SET
                            original_language = COALESCE(?1, original_language),
                            origin_country_json = CASE WHEN ?2 != '[]' THEN ?2 ELSE origin_country_json END
                         WHERE id = ?3",
                        table
                    );
                    if conn.execute(&sql, params![lang, countries_json, row_id]).is_ok() {
                        updated += 1;
                    }
                }
            }
        }
    }

    Ok(updated)
}
