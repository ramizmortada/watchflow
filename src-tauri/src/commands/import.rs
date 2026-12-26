use crate::models;
use crate::shared_http_client;
use crate::AppState;
use std::collections::BTreeMap;
use std::fs::File;
use std::io::{Read, Seek};
use std::path::Path;
use tauri::State;

/// Cap for a single CSV inside the export; Letterboxd CSVs are well below this.
const MAX_FILE_BYTES: u64 = 20 * 1024 * 1024;

/// Public Letterboxd list pages are ~150 KB each; cap the HTML we accept and
/// the number of pages we follow so a huge list cannot run away.
const LB_MAX_PAGE_BYTES: usize = 5 * 1024 * 1024;
const LB_MAX_PAGES: usize = 40;
const LB_BROWSER_UA: &str = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0 Safari/537.36";

const KNOWN_TOP_FILES: &[&str] = &[
    "watched.csv",
    "diary.csv",
    "watchlist.csv",
    "ratings.csv",
    "reviews.csv",
    "profile.csv",
    "comments.csv",
];

/// Export folders whose contents are never imported.
const IGNORED_FOLDERS: &[&str] = &["deleted", "orphaned", "likes"];

enum PathAction {
    Read(String),
    Ignored(String),
    Skip,
}

fn is_junk_name(name: &str) -> bool {
    let lower = name.to_ascii_lowercase();
    name.is_empty()
        || lower == ".ds_store"
        || lower == "thumbs.db"
        || lower.starts_with("__macosx")
}

/// Classifies a forward-slash, root-relative path from a Letterboxd export.
fn classify_export_path(rel: &str) -> PathAction {
    let rel = rel.trim().trim_start_matches("./").trim_start_matches('/');
    if rel.is_empty() {
        return PathAction::Skip;
    }
    let parts: Vec<&str> = rel.split('/').filter(|p| !p.is_empty()).collect();
    if parts.is_empty() || parts.iter().any(|p| is_junk_name(p)) {
        return PathAction::Skip;
    }
    let lower_parts: Vec<String> = parts.iter().map(|p| p.to_ascii_lowercase()).collect();
    if lower_parts.len() == 1 {
        let name = &lower_parts[0];
        if KNOWN_TOP_FILES.contains(&name.as_str()) {
            return PathAction::Read(name.clone());
        }
        return PathAction::Ignored(format!("Not a recognised Letterboxd export file: {}", parts[0]));
    }
    let folder = &lower_parts[0];
    if IGNORED_FOLDERS.contains(&folder.as_str()) {
        let reason = match folder.as_str() {
            "likes" => "Likes are not imported",
            _ => "Deleted / orphaned items are not imported",
        };
        return PathAction::Ignored(format!("{}/ — {}", folder, reason));
    }
    if folder == "lists" && lower_parts.len() == 2 && lower_parts[1].ends_with(".csv") {
        return PathAction::Read(format!("lists/{}", lower_parts[1]));
    }
    PathAction::Ignored(format!("Not a recognised Letterboxd export file: {}", parts.join("/")))
}

fn read_text_capped<R: Read>(reader: R, label: &str) -> Result<Option<String>, String> {
    let mut buf = Vec::new();
    reader
        .take(MAX_FILE_BYTES + 1)
        .read_to_end(&mut buf)
        .map_err(|e| format!("Failed to read {}: {}", label, e))?;
    if buf.len() as u64 > MAX_FILE_BYTES {
        return Ok(None);
    }
    Ok(Some(String::from_utf8_lossy(&buf).into_owned()))
}

fn read_letterboxd_from_zip<R: Read + Seek>(
    reader: R,
    source_name: &str,
) -> Result<models::LetterboxdExportFiles, String> {
    let mut archive = zip::ZipArchive::new(reader)
        .map_err(|e| format!("Could not open the zip archive: {}", e))?;

    // Collect file entries first so a single wrapping folder inside the zip
    // (e.g. `letterboxd-user-2026-12-07/watched.csv`) can be stripped.
    let mut entries: Vec<(usize, String)> = Vec::new();
    for i in 0..archive.len() {
        let entry = archive.by_index(i).map_err(|e| e.to_string())?;
        if entry.is_dir() {
            continue;
        }
        let name = entry.name().replace('\\', "/");
        if name.trim().is_empty() {
            continue;
        }
        entries.push((i, name));
    }

    let prefix = common_root_prefix(&entries);

    let mut files = BTreeMap::new();
    let mut ignored: Vec<String> = Vec::new();
    for (idx, raw_name) in entries {
        let rel = match prefix.as_deref() {
            Some(p) => raw_name
                .strip_prefix(p)
                .map(|s| s.trim_start_matches('/').to_string())
                .unwrap_or_else(|| raw_name.clone()),
            None => raw_name.clone(),
        };
        match classify_export_path(&rel) {
            PathAction::Skip => {}
            PathAction::Ignored(reason) => {
                if !ignored.contains(&reason) {
                    ignored.push(reason);
                }
            }
            PathAction::Read(key) => {
                let mut entry = archive.by_index(idx).map_err(|e| e.to_string())?;
                match read_text_capped(&mut entry, &key)? {
                    Some(text) => {
                        files.insert(key, text);
                    }
                    None => {
                        let reason = format!("{} — file is too large and was skipped", key);
                        if !ignored.contains(&reason) {
                            ignored.push(reason);
                        }
                    }
                }
            }
        }
    }

    Ok(models::LetterboxdExportFiles {
        source_name: source_name.to_string(),
        files,
        ignored,
    })
}

/// If every usable archive entry lives under the same top-level folder, return
/// that folder including its trailing slash.
fn common_root_prefix(entries: &[(usize, String)]) -> Option<String> {
    let mut prefix: Option<&str> = None;
    let mut saw_any = false;
    for (_, name) in entries {
        let trimmed = name.trim_start_matches('/');
        let lower = trimmed.to_ascii_lowercase();
        if lower.starts_with("__macosx/") || lower.ends_with(".ds_store") {
            continue;
        }
        let (first, _) = trimmed.split_once('/')?;
        match prefix {
            None => prefix = Some(first),
            Some(p) if p.eq_ignore_ascii_case(first) => {}
            Some(_) => return None,
        }
        saw_any = true;
    }
    if !saw_any {
        return None;
    }
    prefix.map(|p| format!("{}/", p))
}

fn read_letterboxd_from_dir(dir: &Path, source_name: &str) -> Result<models::LetterboxdExportFiles, String> {
    let mut files = BTreeMap::new();
    let mut ignored: Vec<String> = Vec::new();
    let entries = std::fs::read_dir(dir).map_err(|e| format!("Could not read folder: {}", e))?;

    for entry in entries.flatten() {
        let path = entry.path();
        let name = entry.file_name().to_string_lossy().to_string();
        if is_junk_name(&name) {
            continue;
        }
        let lower = name.to_ascii_lowercase();
        if path.is_dir() {
            if lower == "lists" {
                let list_entries = match std::fs::read_dir(&path) {
                    Ok(v) => v,
                    Err(_) => continue,
                };
                for list_entry in list_entries.flatten() {
                    let list_path = list_entry.path();
                    let list_name = list_entry.file_name().to_string_lossy().to_string();
                    if is_junk_name(&list_name) || !list_path.is_file() {
                        continue;
                    }
                    if !list_name.to_ascii_lowercase().ends_with(".csv") {
                        continue;
                    }
                    match read_file_capped(&list_path, &list_name)? {
                        Some(text) => {
                            files.insert(format!("lists/{}", list_name.to_ascii_lowercase()), text);
                        }
                        None => ignored.push(format!(
                            "lists/{} — file is too large and was skipped",
                            list_name
                        )),
                    }
                }
            } else if IGNORED_FOLDERS.contains(&lower.as_str()) {
                let reason = match lower.as_str() {
                    "likes" => "Likes are not imported",
                    _ => "Deleted / orphaned items are not imported",
                };
                ignored.push(format!("{}/ — {}", lower, reason));
            } else {
                ignored.push(format!("{}/ — folder is not imported", name));
            }
            continue;
        }
        if !path.is_file() {
            continue;
        }
        match classify_export_path(&name) {
            PathAction::Skip => {}
            PathAction::Ignored(reason) => {
                if !ignored.contains(&reason) {
                    ignored.push(reason);
                }
            }
            PathAction::Read(key) => match read_file_capped(&path, &key)? {
                Some(text) => {
                    files.insert(key, text);
                }
                None => {
                    let reason = format!("{} — file is too large and was skipped", key);
                    if !ignored.contains(&reason) {
                        ignored.push(reason);
                    }
                }
            },
        }
    }

    Ok(models::LetterboxdExportFiles {
        source_name: source_name.to_string(),
        files,
        ignored,
    })
}

fn read_file_capped(path: &Path, label: &str) -> Result<Option<String>, String> {
    let file = File::open(path).map_err(|e| format!("Failed to open {}: {}", label, e))?;
    read_text_capped(file, label)
}

fn read_single_csv(path: &Path, source_name: &str) -> Result<models::LetterboxdExportFiles, String> {
    let mut files = BTreeMap::new();
    match read_file_capped(path, source_name)? {
        Some(text) => {
            files.insert(source_name.to_ascii_lowercase(), text);
        }
        None => {
            return Err("This CSV is too large to import (max 20 MB).".to_string());
        }
    }
    Ok(models::LetterboxdExportFiles {
        source_name: source_name.to_string(),
        files,
        ignored: Vec::new(),
    })
}

pub(crate) fn read_letterboxd_export_from_path(path: &Path) -> Result<models::LetterboxdExportFiles, String> {
    if !path.exists() {
        return Err("The selected export could not be found.".to_string());
    }
    let source_name = path
        .file_name()
        .map(|s| s.to_string_lossy().to_string())
        .unwrap_or_else(|| path.to_string_lossy().to_string());

    if path.is_dir() {
        return read_letterboxd_from_dir(path, &source_name);
    }

    let is_csv = path
        .extension()
        .map(|e| e.eq_ignore_ascii_case("csv"))
        .unwrap_or(false);
    if is_csv {
        return read_single_csv(path, &source_name);
    }

    let file = File::open(path).map_err(|e| format!("Failed to open {}: {}", source_name, e))?;
    read_letterboxd_from_zip(file, &source_name)
}

#[tauri::command]
pub(crate) fn read_letterboxd_export(path: String) -> Result<models::LetterboxdExportFiles, String> {
    read_letterboxd_export_from_path(Path::new(&path))
}

/// Validates a pasted Letterboxd list link and returns the canonical list URL
/// (`https://letterboxd.com/<user>/list/<slug>/`). Sub-pages such as
/// `/page/2/`, `/detail/` or `/by/name/` collapse to the list itself.
fn canonical_letterboxd_list_url(raw: &str) -> Result<String, String> {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return Err("Paste a Letterboxd list link first.".to_string());
    }
    if trimmed.chars().any(char::is_whitespace) {
        return Err("That doesn't look like a valid link.".to_string());
    }
    let with_scheme = if trimmed.contains("://") {
        trimmed.to_string()
    } else {
        format!("https://{}", trimmed.trim_start_matches('/'))
    };
    let mut url = reqwest::Url::parse(&with_scheme)
        .map_err(|_| "That doesn't look like a valid link.".to_string())?;
    if url.scheme() != "https" && url.scheme() != "http" {
        return Err("Only http and https links are supported.".to_string());
    }
    let host = url
        .host_str()
        .unwrap_or("")
        .trim()
        .trim_end_matches('.')
        .to_ascii_lowercase();
    if host != "letterboxd.com" && host != "www.letterboxd.com" {
        return Err(
            "Paste a link from letterboxd.com, like https://letterboxd.com/username/list/list-name/."
                .to_string(),
        );
    }
    let segments: Vec<String> = url
        .path()
        .split('/')
        .filter(|s| !s.is_empty())
        .map(|s| s.to_string())
        .collect();
    let (user, slug) = match segments.as_slice() {
        [user, list, slug, ..] if list.eq_ignore_ascii_case("list") => (user, slug),
        _ => {
            return Err(
                "That link isn't a Letterboxd list. It should look like https://letterboxd.com/username/list/list-name/."
                    .to_string(),
            )
        }
    };
    let safe = |part: &str| {
        !part.is_empty()
            && part
                .chars()
                .all(|c| c.is_ascii_alphanumeric() || matches!(c, '-' | '_' | '.' | '~' | '%'))
    };
    if !safe(user) || !safe(slug) {
        return Err("That Letterboxd list link has unexpected characters.".to_string());
    }
    // Build from the percent-encoded path segments so non-ASCII links survive.
    url.set_path(&format!("/{}/list/{}/", user, slug));
    url.set_query(None);
    url.set_fragment(None);
    Ok(url.to_string())
}

/// Highest `/page/N/` number linked from a list page (the pagination strip).
fn highest_letterboxd_page(html: &str, list_path: &str) -> usize {
    let pattern = format!(
        r#"href="(?:https?://(?:www[.])?letterboxd[.]com)?{}page/([0-9]+)/?"#,
        regex::escape(list_path)
    );
    let re = regex::Regex::new(&pattern).expect("valid letterboxd pagination regex");
    re.captures_iter(html)
        .filter_map(|c| c.get(1).and_then(|m| m.as_str().parse::<usize>().ok()))
        .max()
        .unwrap_or(1)
}

async fn fetch_letterboxd_page(url: &str, not_found_ok: bool) -> Result<Option<String>, String> {
    let resp = shared_http_client()
        .get(url)
        .header(reqwest::header::USER_AGENT, LB_BROWSER_UA)
        .header(reqwest::header::ACCEPT, "text/html,application/xhtml+xml")
        .send()
        .await
        .map_err(|e| format!("Couldn't reach Letterboxd: {}", e))?;
    let status = resp.status();
    if status == reqwest::StatusCode::NOT_FOUND && not_found_ok {
        return Ok(None);
    }
    if status == reqwest::StatusCode::FORBIDDEN {
        return Err("Letterboxd refused the request for this list. It may be private.".to_string());
    }
    if !status.is_success() {
        return Err(format!(
            "Letterboxd returned an error ({}) for this list.",
            status.as_u16()
        ));
    }
    let mut body: Vec<u8> = Vec::new();
    let mut resp = resp;
    while let Some(chunk) = resp.chunk().await.map_err(|e| format!("Couldn't read the Letterboxd page: {}", e))? {
        if body.len() + chunk.len() > LB_MAX_PAGE_BYTES {
            return Err("That Letterboxd page is too large to import.".to_string());
        }
        body.extend_from_slice(&chunk);
    }
    Ok(Some(String::from_utf8_lossy(&body).into_owned()))
}

/// Fetches the HTML of a public Letterboxd list, following its `/page/N/`
/// pagination. Each returned string is one list page in order.
#[tauri::command]
pub(crate) async fn fetch_letterboxd_list(url: String) -> Result<Vec<String>, String> {
    let base = canonical_letterboxd_list_url(&url)?;
    let parsed = reqwest::Url::parse(&base).map_err(|e| e.to_string())?;
    let list_path = parsed.path().to_string();

    let first = fetch_letterboxd_page(&base, false).await?.ok_or_else(|| {
        "That Letterboxd list could not be found. Check the link and that the list is public."
            .to_string()
    })?;
    let total_pages = highest_letterboxd_page(&first, &list_path)
        .clamp(1, LB_MAX_PAGES);
    let mut pages = vec![first];
    for page in 2..=total_pages {
        let page_url = format!("{}page/{}/", base, page);
        match fetch_letterboxd_page(&page_url, true).await? {
            Some(html) => pages.push(html),
            None => break,
        }
    }
    Ok(pages)
}

#[tauri::command]
pub(crate) fn import_diary_entries(
    state: State<AppState>,
    inputs: Vec<models::ImportDiaryEntryInput>,
    mode: String,
) -> Result<models::ImportDiaryEntriesResult, String> {
    state.db.import_diary_entries(&inputs, &mode)
}

// Kept so tests can build in-memory archives without touching disk.
#[cfg(test)]
mod tests {
    use super::*;
    use std::io::{Cursor, Write};
    use std::path::PathBuf;
    use zip::write::SimpleFileOptions;
    use zip::CompressionMethod;

    fn zip_cursor() -> Cursor<Vec<u8>> {
        Cursor::new(Vec::new())
    }

    fn build_zip(files: &[(&str, &str)]) -> Vec<u8> {
        let mut cursor = zip_cursor();
        {
            let mut writer = zip::ZipWriter::new(&mut cursor);
            let options = SimpleFileOptions::default().compression_method(CompressionMethod::Stored);
            for (name, content) in files {
                writer.start_file(*name, options).unwrap();
                writer.write_all(content.as_bytes()).unwrap();
            }
            writer.finish().unwrap();
        }
        cursor.into_inner()
    }

    #[test]
    fn reads_zip_with_wrapping_folder_and_ignores_private_folders() {
        let bytes = build_zip(&[
            ("letterboxd-user/watched.csv", "Date,Name,Year,Letterboxd URI\n2020-01-02,Film,2020,https://boxd.it/abc\n"),
            ("letterboxd-user/diary.csv", "Date,Name,Year,Letterboxd URI,Rating,Rewatch,Tags,Watched Date\n2020-01-03,Film,2020,https://boxd.it/abc,,,,2020-01-02\n"),
            ("letterboxd-user/watchlist.csv", "Date,Name,Year,Letterboxd URI\n"),
            ("letterboxd-user/lists/2015.csv", "Letterboxd list export v7\n"),
            ("letterboxd-user/profile.csv", "Date Joined,Username\n"),
            ("letterboxd-user/deleted/watched.csv", "Date,Name\n"),
            ("letterboxd-user/orphaned/diary.csv", "Date,Name\n"),
            ("letterboxd-user/likes/films.csv", "Date,Name\n"),
            ("__MACOSX/letterboxd-user/._watched.csv", "junk"),
        ]);
        let export = read_letterboxd_from_zip(Cursor::new(bytes), "export.zip").unwrap();
        assert_eq!(export.source_name, "export.zip");
        assert!(export.files.contains_key("watched.csv"));
        assert!(export.files.contains_key("diary.csv"));
        assert!(export.files.contains_key("watchlist.csv"));
        assert!(export.files.contains_key("lists/2015.csv"));
        assert!(export.files.contains_key("profile.csv"));
        assert!(!export.files.keys().any(|k| k.contains("deleted") || k.contains("orphaned") || k.contains("likes")));
        assert!(export.ignored.iter().any(|i| i.starts_with("deleted/")));
        assert!(export.ignored.iter().any(|i| i.starts_with("orphaned/")));
        assert!(export.ignored.iter().any(|i| i.starts_with("likes/")));
    }

    #[test]
    fn reads_zip_without_wrapping_folder() {
        let bytes = build_zip(&[("watched.csv", "Date,Name,Year,Letterboxd URI\n"), ("lists/a.csv", "x")]);
        let export = read_letterboxd_from_zip(Cursor::new(bytes), "flat.zip").unwrap();
        assert!(export.files.contains_key("watched.csv"));
        assert!(export.files.contains_key("lists/a.csv"));
    }

    #[test]
    fn reads_unpacked_folder_and_single_csv() {
        let dir: PathBuf = std::env::temp_dir().join(format!(
            "watchflow-lb-export-{}-{}",
            std::process::id(),
            chrono::Utc::now().timestamp_nanos_opt().unwrap_or(0)
        ));
        std::fs::create_dir_all(dir.join("lists")).unwrap();
        std::fs::create_dir_all(dir.join("deleted")).unwrap();
        std::fs::write(dir.join("watched.csv"), "Date,Name,Year,Letterboxd URI\n").unwrap();
        std::fs::write(dir.join("lists/2015.csv"), "Letterboxd list export v7\n").unwrap();
        std::fs::write(dir.join("deleted/diary.csv"), "junk").unwrap();

        let export = read_letterboxd_export_from_path(&dir).unwrap();
        assert!(export.files.contains_key("watched.csv"));
        assert!(export.files.contains_key("lists/2015.csv"));
        assert!(!export.files.keys().any(|k| k.contains("deleted")));
        assert!(export.ignored.iter().any(|i| i.starts_with("deleted/")));

        let csv = dir.join("watched.csv");
        let single = read_letterboxd_export_from_path(&csv).unwrap();
        assert_eq!(single.source_name, "watched.csv");
        assert!(single.files.contains_key("watched.csv"));

        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn canonicalises_letterboxd_list_links() {
        assert_eq!(
            canonical_letterboxd_list_url(
                "https://letterboxd.com/ramizmortada/list/films-i-designed-tribute-posters-for/"
            )
            .unwrap(),
            "https://letterboxd.com/ramizmortada/list/films-i-designed-tribute-posters-for/"
        );
        // Missing scheme, www host, sub-pages and trailing junk collapse to the list URL.
        assert_eq!(
            canonical_letterboxd_list_url(
                "letterboxd.com/friend/list/best-of-2024/page/2/?sort=added#top"
            )
            .unwrap(),
            "https://letterboxd.com/friend/list/best-of-2024/"
        );
        assert_eq!(
            canonical_letterboxd_list_url("https://www.letterboxd.com/friend/list/best-of-2024/detail/")
                .unwrap(),
            "https://www.letterboxd.com/friend/list/best-of-2024/"
        );

        for bad in [
            "",
            "not a url",
            "https://example.com/friend/list/best-of-2024/",
            "https://letterboxd.com/friend/",
            "https://letterboxd.com/friend/list/",
            "https://letterboxd.com/film/perfect-days-2023/",
            "ftp://letterboxd.com/friend/list/x/",
            "https://letterboxd.com/friend/list/bad slug/",
        ] {
            assert!(canonical_letterboxd_list_url(bad).is_err(), "should reject: {bad}");
        }
    }

    #[test]
    fn finds_highest_pagination_page_for_the_list_only() {
        let html = r#"
            <a href="/friend/list/best-of-2024/page/2/">2</a>
            <a href="/friend/list/best-of-2024/page/5/">5</a>
            <a href="/friend/list/other-list/page/9/">other list</a>
            <a href="/friend/list/best-of-2024/page/3/">3</a>
        "#;
        assert_eq!(highest_letterboxd_page(html, "/friend/list/best-of-2024/"), 5);
        assert_eq!(highest_letterboxd_page("<html>no pagination</html>", "/friend/list/best-of-2024/"), 1);
    }
}
