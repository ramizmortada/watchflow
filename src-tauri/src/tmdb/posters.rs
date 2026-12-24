use super::shared::{http_client, tmdb_get, TMDB_IMG_POSTER};
use crate::db::Database;
use crate::folder_icon;
use crate::models::TmdbPosterOption;
use rusqlite::params;
use serde::Deserialize;
use std::path::{Path, PathBuf};

#[derive(Deserialize)]
struct ImagesResponse {
    posters: Vec<ImageItem>,
}

#[derive(Deserialize)]
struct ImageItem {
    file_path: String,
    iso_639_1: Option<String>,
}

pub(super) async fn download_image(
    client: &reqwest::Client,
    url: &str,
    dest: &PathBuf,
) -> Result<PathBuf, String> {
    if dest.exists() {
        return Ok(dest.clone());
    }
    let bytes = client
        .get(url)
        .send()
        .await
        .map_err(|e| e.to_string())?
        .bytes()
        .await
        .map_err(|e| e.to_string())?;
    std::fs::write(dest, &bytes).map_err(|e| e.to_string())?;
    Ok(dest.clone())
}

pub async fn get_tmdb_posters(
    api_key: &str,
    tmdb_id: i64,
    media_type: &str,
) -> Result<Vec<TmdbPosterOption>, String> {
    let endpoint = if media_type == "tv" { "tv" } else { "movie" };
    let client = http_client()?;
    let resp = tmdb_get(&client, api_key, &format!("{}/{}/images", endpoint, tmdb_id))
        .send()
        .await
        .map_err(|e| format!("TMDB images request failed: {}", e))?;

    if !resp.status().is_success() {
        return Err(format!("TMDB returned status {}", resp.status()));
    }

    let parsed: ImagesResponse = resp.json().await.map_err(|e| e.to_string())?;
    Ok(parsed
        .posters
        .into_iter()
        .take(24)
        .map(|p| TmdbPosterOption {
            preview_url: format!("https://image.tmdb.org/t/p/w342{}", p.file_path),
            file_path: p.file_path,
            language: p.iso_639_1,
        })
        .collect())
}

pub async fn set_custom_poster(
    db: &Database,
    cache_dir: &Path,
    item_id: i64,
    tmdb_id: i64,
    media_type: &str,
    tmdb_file_path: &str,
) -> Result<String, String> {
    let endpoint = if media_type == "tv" { "tv" } else { "movie" };
    let images_dir = cache_dir.join("images");
    std::fs::create_dir_all(&images_dir).map_err(|e| e.to_string())?;

    let clean_slug: String = tmdb_file_path
        .trim_start_matches('/')
        .chars()
        .filter(|c| c.is_ascii_alphanumeric())
        .collect();
    let dest = images_dir.join(format!("{}_{}_poster_{}.jpg", endpoint, tmdb_id, clean_slug));

    let client = http_client()?;
    let url = format!("{}{}", TMDB_IMG_POSTER, tmdb_file_path);
    download_image(&client, &url, &dest).await?;

    let dest_str = dest.to_string_lossy().to_string();
    {
        let conn = db.conn.lock().map_err(|e| e.to_string())?;
        conn.execute(
            "UPDATE media_items SET poster_local_path = ?1 WHERE id = ?2",
            params![dest_str, item_id],
        )
        .map_err(|e| e.to_string())?;
    }

    if let Ok(settings) = db.get_settings() {
        if settings.auto_apply_folder_posters {
            let _ = folder_icon::apply_item_folder_poster(db, item_id, &dest_str);
        }
    }

    Ok(dest_str)
}
