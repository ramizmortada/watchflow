use super::shared::{http_client, tmdb_get, TMDB_IMG_POSTER};
use crate::db::Database;
use crate::folder_icon;
use crate::models::TmdbPosterOption;
use chrono::Utc;
use reqwest::redirect::Policy;
use rusqlite::{params, Connection, OptionalExtension};
use serde::Deserialize;
use std::io::Read;
use std::path::{Path, PathBuf};
use std::sync::LazyLock;
use std::time::Duration;

const MAX_POSTER_BYTES: usize = 10 * 1024 * 1024;
const MAX_POSTER_REDIRECTS: usize = 3;
const POSTER_TIMEOUT_SECS: u64 = 15;

static POSTER_HTTP_CLIENT: LazyLock<reqwest::Client> = LazyLock::new(|| {
    reqwest::Client::builder()
        .connect_timeout(Duration::from_secs(8))
        .timeout(Duration::from_secs(POSTER_TIMEOUT_SECS))
        .redirect(Policy::custom(|attempt| {
            if attempt.previous().len() >= MAX_POSTER_REDIRECTS {
                return attempt.error(std::io::Error::new(
                    std::io::ErrorKind::Other,
                    "Too many redirects",
                ));
            }
            match validate_poster_url(attempt.url().as_str()) {
                Ok(_) => attempt.follow(),
                Err(message) => attempt.error(std::io::Error::new(
                    std::io::ErrorKind::Other,
                    message,
                )),
            }
        }))
        .build()
        .expect("failed to build poster reqwest client")
});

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

/// Detects a supported poster image type from its magic bytes only.
/// SVG and every other format are rejected.
pub fn detect_image_extension(bytes: &[u8]) -> Option<&'static str> {
    if bytes.starts_with(&[0xFF, 0xD8, 0xFF]) {
        return Some("jpg");
    }
    if bytes.starts_with(&[0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A]) {
        return Some("png");
    }
    if bytes.starts_with(b"GIF87a") || bytes.starts_with(b"GIF89a") {
        return Some("gif");
    }
    if bytes.len() >= 12 && &bytes[0..4] == b"RIFF" && &bytes[8..12] == b"WEBP" {
        return Some("webp");
    }
    None
}

/// Validates a user-supplied poster URL: http/https only, a host is required,
/// and embedded credentials are rejected.
pub fn validate_poster_url(raw: &str) -> Result<String, String> {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return Err("Enter a poster image URL.".to_string());
    }
    let url = reqwest::Url::parse(trimmed).map_err(|_| "Poster URL is not valid.".to_string())?;
    if !matches!(url.scheme(), "http" | "https") {
        return Err("Poster URL must start with http:// or https://.".to_string());
    }
    if !url.username().is_empty() || url.password().is_some() {
        return Err("Poster URL must not include a username or password.".to_string());
    }
    if url.host_str().is_none() {
        return Err("Poster URL must include a host.".to_string());
    }
    Ok(trimmed.to_string())
}

fn ensure_media_exists(db: &Database, media_id: i64) -> Result<(), String> {
    let conn = db.conn.lock().map_err(|e| e.to_string())?;
    let count: i64 = conn
        .query_row(
            "SELECT COUNT(*) FROM media_items WHERE id = ?1",
            params![media_id],
            |row| row.get(0),
        )
        .map_err(|e| e.to_string())?;
    if count == 0 {
        Err("Title not found.".to_string())
    } else {
        Ok(())
    }
}

fn poster_referenced_elsewhere(
    conn: &Connection,
    previous: &str,
    media_id: i64,
) -> rusqlite::Result<bool> {
    let count: i64 = conn.query_row(
        "SELECT COUNT(*) FROM media_items WHERE poster_local_path = ?1 AND id != ?2",
        params![previous, media_id],
        |row| row.get(0),
    )?;
    Ok(count > 0)
}

/// True only when `previous` is an existing file directly inside the cache
/// `posters` directory, so cleanup never touches user files or other folders.
fn is_managed_poster_path(previous: &str, posters_dir: &Path) -> bool {
    let previous_path = Path::new(previous);
    let (Ok(previous_canon), Ok(dir_canon)) = (
        std::fs::canonicalize(previous_path),
        std::fs::canonicalize(posters_dir),
    ) else {
        return false;
    };
    previous_canon.is_file() && previous_canon.parent() == Some(dir_canon.as_path())
}

/// Stores poster bytes for any media item (no TMDB id required), detecting the
/// image type from magic bytes, writing into `cache_dir/posters`, updating
/// `poster_local_path` + `updated_at`, and cleaning up a superseded managed file.
pub fn store_poster_image(
    db: &Database,
    cache_dir: &Path,
    media_id: i64,
    bytes: &[u8],
) -> Result<String, String> {
    if bytes.is_empty() {
        return Err("The image file is empty.".to_string());
    }
    if bytes.len() > MAX_POSTER_BYTES {
        return Err("Image is too large (max 10 MB).".to_string());
    }
    let ext = detect_image_extension(bytes).ok_or_else(|| {
        "Unsupported image format. Use a JPEG, PNG, WebP, or GIF image.".to_string()
    })?;

    let posters_dir = cache_dir.join("posters");
    std::fs::create_dir_all(&posters_dir).map_err(|e| e.to_string())?;

    let previous: Option<String> = {
        let conn = db.conn.lock().map_err(|e| e.to_string())?;
        conn.query_row(
            "SELECT poster_local_path FROM media_items WHERE id = ?1",
            params![media_id],
            |row| row.get(0),
        )
        .optional()
        .map_err(|e| e.to_string())?
        .ok_or_else(|| "Title not found.".to_string())?
    };

    let mut stamp = Utc::now().timestamp_millis();
    let mut dest = posters_dir.join(format!("media_{}_{}.{}", media_id, stamp, ext));
    while dest.exists() {
        stamp += 1;
        dest = posters_dir.join(format!("media_{}_{}.{}", media_id, stamp, ext));
    }
    std::fs::write(&dest, bytes).map_err(|e| e.to_string())?;
    let dest_str = dest.to_string_lossy().to_string();

    let now = Utc::now().to_rfc3339();
    let update_result: Result<(), String> = {
        let conn = db.conn.lock().map_err(|e| e.to_string())?;
        let changed = conn
            .execute(
                "UPDATE media_items SET poster_local_path = ?1, updated_at = ?2 WHERE id = ?3",
                params![dest_str, now, media_id],
            )
            .map_err(|e| e.to_string())?;
        if changed == 0 {
            Err("Title not found.".to_string())
        } else {
            if let Some(prev) = previous.as_deref() {
                if prev != dest_str
                    && is_managed_poster_path(prev, &posters_dir)
                    && !poster_referenced_elsewhere(&conn, prev, media_id)
                        .map_err(|e| e.to_string())?
                {
                    let _ = std::fs::remove_file(prev);
                }
            }
            Ok(())
        }
    };
    if let Err(err) = update_result {
        let _ = std::fs::remove_file(&dest);
        return Err(err);
    }

    if let Ok(settings) = db.get_settings() {
        if settings.auto_apply_folder_posters {
            let _ = folder_icon::apply_item_folder_poster(db, media_id, &dest_str);
        }
    }

    Ok(dest_str)
}

pub async fn set_media_poster_from_url(
    db: &Database,
    cache_dir: &Path,
    media_id: i64,
    url: &str,
) -> Result<String, String> {
    ensure_media_exists(db, media_id)?;
    let validated = validate_poster_url(url)?;

    let mut resp = POSTER_HTTP_CLIENT
        .get(&validated)
        .header(reqwest::header::ACCEPT, "image/*")
        .send()
        .await
        .map_err(|e| format!("Failed to download poster image: {}", e))?;
    if !resp.status().is_success() {
        return Err(format!("Image URL returned status {}.", resp.status()));
    }
    if let Some(length) = resp.content_length() {
        if length > MAX_POSTER_BYTES as u64 {
            return Err("Image is too large (max 10 MB).".to_string());
        }
    }

    let mut bytes: Vec<u8> = Vec::new();
    while let Some(chunk) = resp
        .chunk()
        .await
        .map_err(|e| format!("Failed to download poster image: {}", e))?
    {
        if bytes.len() + chunk.len() > MAX_POSTER_BYTES {
            return Err("Image is too large (max 10 MB).".to_string());
        }
        bytes.extend_from_slice(&chunk);
    }

    store_poster_image(db, cache_dir, media_id, &bytes)
}

pub fn set_media_poster_from_file(
    db: &Database,
    cache_dir: &Path,
    media_id: i64,
    path: &str,
) -> Result<String, String> {
    ensure_media_exists(db, media_id)?;
    let trimmed = path.trim();
    if trimmed.is_empty() {
        return Err("Choose an image file.".to_string());
    }
    let file_path = Path::new(trimmed);
    let metadata = std::fs::metadata(file_path)
        .map_err(|_| format!("Image file not found: {}", trimmed))?;
    if !metadata.is_file() {
        return Err("Selected path is not a file.".to_string());
    }
    if metadata.len() > MAX_POSTER_BYTES as u64 {
        return Err("Image is too large (max 10 MB).".to_string());
    }

    let file = std::fs::File::open(file_path)
        .map_err(|e| format!("Failed to open image file: {}", e))?;
    let mut bytes: Vec<u8> = Vec::new();
    let mut reader = file.take(MAX_POSTER_BYTES as u64 + 1);
    reader
        .read_to_end(&mut bytes)
        .map_err(|e| format!("Failed to read image file: {}", e))?;
    if bytes.len() > MAX_POSTER_BYTES {
        return Err("Image is too large (max 10 MB).".to_string());
    }

    store_poster_image(db, cache_dir, media_id, &bytes)
}

#[cfg(test)]
mod tests {
    use super::*;

    const PNG: &[u8] = &[
        0x89, b'P', b'N', b'G', 0x0D, 0x0A, 0x1A, 0x0A, 0, 0, 0, 0,
    ];
    const JPEG: &[u8] = &[0xFF, 0xD8, 0xFF, 0xE0, 0, 0];
    const GIF: &[u8] = b"GIF89a\x01\x00\x01\x00";
    const WEBP: &[u8] = b"RIFF\x10\x00\x00\x00WEBPVP8 ";

    fn temp_path(tag: &str) -> PathBuf {
        std::env::temp_dir().join(format!(
            "watchflow-test-{}-{}-{}",
            tag,
            std::process::id(),
            Utc::now().timestamp_nanos_opt().unwrap_or(0)
        ))
    }

    fn setup(tag: &str, rows: usize) -> (Database, PathBuf, PathBuf) {
        let db_path = temp_path(&format!("{}-db", tag));
        let cache_dir = temp_path(&format!("{}-cache", tag));
        let db = Database::init(db_path.clone()).unwrap();
        {
            let conn = db.conn.lock().unwrap();
            for index in 0..rows {
                conn.execute(
                    "INSERT INTO media_items (media_type, title, added_at)
                     VALUES ('movie', ?1, '2026-01-01T00:00:00Z')",
                    params![format!("Title {}", index + 1)],
                )
                .unwrap();
            }
        }
        (db, db_path, cache_dir)
    }

    fn cleanup(db: Database, db_path: &Path, cache_dir: &Path) {
        drop(db);
        for suffix in ["", "-wal", "-shm"] {
            let _ = std::fs::remove_file(format!("{}{}", db_path.display(), suffix));
        }
        let _ = std::fs::remove_dir_all(cache_dir);
    }

    fn stored_path(db: &Database, media_id: i64) -> Option<String> {
        db.conn
            .lock()
            .unwrap()
            .query_row(
                "SELECT poster_local_path FROM media_items WHERE id = ?1",
                params![media_id],
                |row| row.get(0),
            )
            .unwrap()
    }

    #[test]
    fn magic_bytes_detect_supported_formats_only() {
        assert_eq!(detect_image_extension(JPEG), Some("jpg"));
        assert_eq!(detect_image_extension(PNG), Some("png"));
        assert_eq!(detect_image_extension(GIF), Some("gif"));
        assert_eq!(detect_image_extension(WEBP), Some("webp"));
        assert_eq!(detect_image_extension(b"GIF87a\x01\x00\x01\x00"), Some("gif"));

        let svg = br#"<svg xmlns="http://www.w3.org/2000/svg"></svg>"#;
        assert_eq!(detect_image_extension(svg), None);
        assert_eq!(detect_image_extension(b"<?xml version=\"1.0\"?><svg/>"), None);
        assert_eq!(detect_image_extension(b"<html><body>hi</body></html>"), None);
        assert_eq!(detect_image_extension(b"RIFF\x10\x00\x00\x00WAVEfmt "), None);
        assert_eq!(detect_image_extension(b"RIFF\x10\x00\x00\x00WEB"), None);
        assert_eq!(detect_image_extension(b"\xFF\xD8"), None);
        assert_eq!(detect_image_extension(b""), None);
    }

    #[test]
    fn validate_poster_url_accepts_http_and_rejects_unsafe_urls() {
        assert_eq!(
            validate_poster_url("  https://example.com/poster.jpg  ").unwrap(),
            "https://example.com/poster.jpg"
        );
        assert_eq!(
            validate_poster_url("http://example.com/a.png").unwrap(),
            "http://example.com/a.png"
        );
        assert!(validate_poster_url("").is_err());
        assert!(validate_poster_url("   ").is_err());
        assert!(validate_poster_url("example.com/poster.jpg").is_err());
        assert!(validate_poster_url("file:///C:/poster.jpg").is_err());
        assert!(validate_poster_url("ftp://example.com/poster.jpg").is_err());
        assert!(validate_poster_url("javascript:alert(1)").is_err());
        assert!(validate_poster_url("data:image/png;base64,AAAA").is_err());
        assert!(validate_poster_url("https://user:pass@example.com/poster.jpg").is_err());
        assert!(validate_poster_url("https://user@example.com/poster.jpg").is_err());
        assert!(validate_poster_url("https://").is_err());
    }

    #[test]
    fn store_poster_image_writes_managed_file_and_replaces_previous() {
        let (db, db_path, cache_dir) = setup("poster_replace", 1);
        let first = store_poster_image(&db, &cache_dir, 1, PNG).unwrap();
        let first_path = PathBuf::from(&first);
        assert!(first_path.is_file());
        assert_eq!(first_path.parent().unwrap(), cache_dir.join("posters"));
        let file_name = first_path.file_name().unwrap().to_string_lossy().to_string();
        assert!(file_name.starts_with("media_1_"));
        assert!(file_name.ends_with(".png"));
        assert_eq!(stored_path(&db, 1).as_deref(), Some(first.as_str()));
        let updated_at: String = db
            .conn
            .lock()
            .unwrap()
            .query_row(
                "SELECT updated_at FROM media_items WHERE id = 1",
                [],
                |row| row.get(0),
            )
            .unwrap();
        assert!(!updated_at.is_empty());

        let second = store_poster_image(&db, &cache_dir, 1, JPEG).unwrap();
        assert_ne!(first, second);
        assert!(second.ends_with(".jpg"));
        assert!(Path::new(&second).is_file());
        assert!(!Path::new(&first).exists());
        assert_eq!(stored_path(&db, 1).as_deref(), Some(second.as_str()));

        cleanup(db, &db_path, &cache_dir);
    }

    #[test]
    fn store_poster_image_keeps_previous_file_shared_with_another_row() {
        let (db, db_path, cache_dir) = setup("poster_shared_guard", 2);
        let shared = store_poster_image(&db, &cache_dir, 1, PNG).unwrap();
        db.conn
            .lock()
            .unwrap()
            .execute(
                "UPDATE media_items SET poster_local_path = ?1 WHERE id = 2",
                params![shared],
            )
            .unwrap();

        let first_new = store_poster_image(&db, &cache_dir, 1, JPEG).unwrap();
        assert!(Path::new(&shared).is_file(), "shared file must be kept for row 2");
        assert_eq!(stored_path(&db, 1).as_deref(), Some(first_new.as_str()));

        let second_new = store_poster_image(&db, &cache_dir, 2, GIF).unwrap();
        assert_eq!(stored_path(&db, 2).as_deref(), Some(second_new.as_str()));
        assert!(!Path::new(&shared).exists(), "now-unreferenced file is deleted");
        assert!(Path::new(&first_new).is_file());
        assert!(Path::new(&second_new).is_file());

        cleanup(db, &db_path, &cache_dir);
    }

    #[test]
    fn store_poster_image_never_deletes_files_outside_posters_cache() {
        let (db, db_path, cache_dir) = setup("poster_outside_guard", 1);
        let outside_dir = temp_path("poster-outside-dir");
        std::fs::create_dir_all(&outside_dir).unwrap();
        let outside_file = outside_dir.join("my-poster.png");
        std::fs::write(&outside_file, PNG).unwrap();
        let outside_str = outside_file.to_string_lossy().to_string();
        db.conn
            .lock()
            .unwrap()
            .execute(
                "UPDATE media_items SET poster_local_path = ?1 WHERE id = 1",
                params![outside_str],
            )
            .unwrap();

        let stored = store_poster_image(&db, &cache_dir, 1, JPEG).unwrap();
        assert!(outside_file.is_file(), "files outside cache/posters must not be deleted");
        assert!(Path::new(&stored).is_file());

        // Traversal path pointing at a sibling file of `posters` is also refused.
        let sibling_file = cache_dir.join("sibling.png");
        std::fs::create_dir_all(cache_dir.join("posters")).unwrap();
        std::fs::write(&sibling_file, PNG).unwrap();
        let traversal = cache_dir.join("posters").join("..").join("sibling.png");
        let traversal_str = traversal.to_string_lossy().to_string();
        db.conn
            .lock()
            .unwrap()
            .execute(
                "UPDATE media_items SET poster_local_path = ?1 WHERE id = 1",
                params![traversal_str],
            )
            .unwrap();
        let stored_again = store_poster_image(&db, &cache_dir, 1, GIF).unwrap();
        assert!(sibling_file.is_file(), "path traversal must not delete sibling files");
        assert!(Path::new(&stored_again).is_file());

        cleanup(db, &db_path, &cache_dir);
        let _ = std::fs::remove_dir_all(&outside_dir);
        let _ = stored_again;
    }

    #[test]
    fn store_poster_image_rejects_unsupported_and_oversized_images() {
        let (db, db_path, cache_dir) = setup("poster_reject", 1);
        let svg = br#"<svg xmlns="http://www.w3.org/2000/svg"><rect width="1" height="1"/></svg>"#;
        assert!(store_poster_image(&db, &cache_dir, 1, svg).is_err());
        assert!(store_poster_image(&db, &cache_dir, 1, b"").is_err());

        let oversized = vec![0xFFu8; MAX_POSTER_BYTES + 1];
        assert!(store_poster_image(&db, &cache_dir, 1, &oversized).is_err());
        assert_eq!(stored_path(&db, 1), None);
        let posters_dir = cache_dir.join("posters");
        assert!(std::fs::read_dir(&posters_dir).map(|mut it| it.next().is_none()).unwrap_or(true));
        assert!(store_poster_image(&db, &cache_dir, 99, PNG).is_err());

        cleanup(db, &db_path, &cache_dir);
    }

    #[test]
    fn set_media_poster_from_file_reads_image_bytes() {
        let (db, db_path, cache_dir) = setup("poster_file", 1);
        let source_dir = temp_path("poster-file-src");
        std::fs::create_dir_all(&source_dir).unwrap();
        let good_file = source_dir.join("upload.bin");
        std::fs::write(&good_file, WEBP).unwrap();
        let stored = set_media_poster_from_file(
            &db,
            &cache_dir,
            1,
            &good_file.to_string_lossy(),
        )
        .unwrap();
        assert!(stored.ends_with(".webp"));
        assert!(Path::new(&stored).is_file());
        assert_eq!(stored_path(&db, 1).as_deref(), Some(stored.as_str()));

        let missing = set_media_poster_from_file(
            &db,
            &cache_dir,
            1,
            &source_dir.join("missing.png").to_string_lossy(),
        );
        assert!(missing.is_err());
        let not_image = source_dir.join("note.txt");
        std::fs::write(&not_image, b"just text").unwrap();
        assert!(set_media_poster_from_file(&db, &cache_dir, 1, &not_image.to_string_lossy()).is_err());

        cleanup(db, &db_path, &cache_dir);
        let _ = std::fs::remove_dir_all(&source_dir);
    }

    #[tokio::test]
    async fn set_media_poster_from_url_rejects_bad_urls_before_downloading() {
        let (db, db_path, cache_dir) = setup("poster_url_validation", 1);
        for bad in [
            "",
            "example.com/poster.jpg",
            "file:///C:/poster.png",
            "ftp://example.com/poster.png",
            "https://user:pass@example.com/poster.png",
        ] {
            assert!(set_media_poster_from_url(&db, &cache_dir, 1, bad).await.is_err());
        }
        assert_eq!(stored_path(&db, 1), None);
        cleanup(db, &db_path, &cache_dir);
    }
}
