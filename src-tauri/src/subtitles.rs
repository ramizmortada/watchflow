use crate::builtin_torrent;
use crate::db::Database;
use crate::parser;
use crate::stream;
use crate::tmdb;
use std::sync::Arc;
use crate::models::SubtitleOption;
use serde::Deserialize;
use std::io::{Cursor, Read};
use std::path::Path;

const SUBDL_API: &str = "https://api.subdl.com/api/v1/subtitles";
const SUBDL_DL_BASE: &str = "https://dl.subdl.com";

fn lang_code(language: &str) -> &'static str {
    match language.trim().to_lowercase().as_str() {
        "english" | "en" => "en",
        "arabic" | "ar" => "ar",
        "spanish" | "es" => "es",
        "french" | "fr" => "fr",
        "german" | "de" => "de",
        "italian" | "it" => "it",
        "portuguese" | "brazilian portuguese" | "pt" | "pt-br" => "pt",
        "turkish" | "tr" => "tr",
        "dutch" | "nl" => "nl",
        "russian" | "ru" => "ru",
        "polish" | "pl" => "pl",
        "indonesian" | "id" => "id",
        "korean" | "ko" => "ko",
        "japanese" | "ja" => "ja",
        "chinese" | "zh" => "zh",
        _ => "sub",
    }
}

fn lang_codes_csv(languages: &str) -> String {
    let mut codes: Vec<&'static str> = Vec::new();
    for part in languages.split(',') {
        let trimmed = part.trim().to_lowercase();
        if trimmed.is_empty() || trimmed == "all" {
            return String::new();
        }
        let code = lang_code(&trimmed);
        if code != "sub" && !codes.contains(&code) {
            codes.push(code);
        }
    }
    codes.join(",")
}

fn lang_display_name(code_or_name: &str) -> String {
    match code_or_name.trim().to_lowercase().as_str() {
        "en" | "english" => "English".to_string(),
        "ar" | "arabic" => "Arabic".to_string(),
        "es" | "spanish" => "Spanish".to_string(),
        "fr" | "french" => "French".to_string(),
        "de" | "german" => "German".to_string(),
        "it" | "italian" => "Italian".to_string(),
        "pt" | "pt-br" | "portuguese" => "Portuguese".to_string(),
        "tr" | "turkish" => "Turkish".to_string(),
        "nl" | "dutch" => "Dutch".to_string(),
        "ru" | "russian" => "Russian".to_string(),
        "pl" | "polish" => "Polish".to_string(),
        "id" | "indonesian" => "Indonesian".to_string(),
        "ko" | "korean" => "Korean".to_string(),
        "ja" | "japanese" => "Japanese".to_string(),
        "zh" | "chinese" => "Chinese".to_string(),
        other => other.to_string(),
    }
}

pub fn compute_match_score(release_name: &str, video_filename: &str, popularity: i32) -> i32 {
    let rel_lower = release_name.to_lowercase();
    let vid_lower = video_filename.to_lowercase();
    let mut score = popularity.clamp(0, 40);

    let tokens: Vec<&str> = vid_lower
        .split(|c: char| !c.is_alphanumeric())
        .filter(|t| t.len() >= 3)
        .collect();

    for tok in tokens {
        if rel_lower.contains(tok) {
            score += 12;
        }
    }
    score
}

#[derive(Deserialize)]
struct SubdlSearchResp {
    #[serde(default)]
    status: bool,
    #[serde(default)]
    subtitles: Vec<SubdlRawSub>,
}

#[derive(Deserialize)]
struct SubdlRawSub {
    #[serde(default)]
    release_name: String,
    #[serde(default)]
    name: String,
    #[serde(default)]
    lang: String,
    #[serde(default)]
    url: String,
    #[serde(default)]
    hi: bool,
}

pub async fn search_subdl(
    api_key: &str,
    tmdb_id: Option<i64>,
    imdb_id: Option<&str>,
    media_type: &str,
    season: Option<i32>,
    episode: Option<i32>,
    preferred_language: &str,
    video_filename: &str,
) -> Result<Vec<SubtitleOption>, String> {
    let key = api_key.trim();
    if key.is_empty() {
        return Ok(vec![]);
    }

    let client = crate::shared_http_client();

    let mut params: Vec<(&str, String)> = vec![
        ("api_key", key.to_string()),
        (
            "type",
            if media_type == "tv" {
                "tv".to_string()
            } else {
                "movie".to_string()
            },
        ),
        ("subs_per_page", "30".to_string()),
    ];

    if let Some(tid) = tmdb_id {
        params.push(("tmdb_id", tid.to_string()));
    } else if let Some(iid) = imdb_id {
        if !iid.trim().is_empty() {
            params.push(("imdb_id", iid.trim().to_string()));
        }
    }

    if media_type == "tv" {
        if let Some(s) = season {
            params.push(("season_number", s.to_string()));
        }
        if let Some(e) = episode {
            params.push(("episode_number", e.to_string()));
        }
    }

    let langs_csv = lang_codes_csv(preferred_language);
    if !langs_csv.is_empty() {
        params.push(("languages", langs_csv.to_uppercase()));
    }

    let resp = client
        .get(SUBDL_API)
        .query(&params)
        .send()
        .await
        .map_err(|e| format!("SubDL request failed: {}", e))?;

    if !resp.status().is_success() {
        return Err(format!("SubDL returned status {}", resp.status()));
    }

    let parsed: SubdlSearchResp = resp.json().await.map_err(|e| e.to_string())?;
    if !parsed.status {
        return Ok(vec![]);
    }

    let mut out = Vec::new();
    for (idx, sub) in parsed.subtitles.into_iter().enumerate() {
        if sub.url.trim().is_empty() {
            continue;
        }
        let download_url = if sub.url.starts_with("http") {
            sub.url
        } else {
            format!("{}{}", SUBDL_DL_BASE, sub.url)
        };
        let release_name = if !sub.release_name.trim().is_empty() {
            sub.release_name
        } else {
            sub.name
        };
        let language = lang_display_name(&sub.lang);
        let match_score = compute_match_score(&release_name, video_filename, 10);

        out.push(SubtitleOption {
            id: format!("subdl_{}", idx),
            source: "subdl".to_string(),
            language,
            release_name,
            rating: 0,
            download_url,
            is_hi: sub.hi,
            match_score,
        });
    }
    Ok(out)
}

async fn fetch_subdl_archive(
    download_url: &str,
    season: Option<i32>,
    episode: Option<i32>,
) -> Result<(String, Vec<u8>), String> {
    let client = crate::shared_http_client();

    let resp = client
        .get(download_url)
        .send()
        .await
        .map_err(|e| format!("SubDL download failed: {}", e))?;

    if !resp.status().is_success() {
        return Err(format!("SubDL download returned status {}", resp.status()));
    }

    let bytes = resp.bytes().await.map_err(|e| e.to_string())?;
    let reader = Cursor::new(bytes);
    let mut archive =
        zip::ZipArchive::new(reader).map_err(|e| format!("Invalid subtitle zip: {}", e))?;

    let ep_tag = match (season, episode) {
        (Some(s), Some(e)) => Some(format!("s{:02}e{:02}", s, e)),
        _ => None,
    };

    let mut chosen_index: Option<usize> = None;
    let mut chosen_ext = "srt".to_string();

    for i in 0..archive.len() {
        let Ok(file) = archive.by_index(i) else {
            continue;
        };
        if file.is_dir() {
            continue;
        }
        let name = file.name().to_lowercase();
        let is_sub = name.ends_with(".srt") || name.ends_with(".ass") || name.ends_with(".vtt");
        if !is_sub {
            continue;
        }
        let ext = Path::new(&name)
            .extension()
            .and_then(|e| e.to_str())
            .unwrap_or("srt")
            .to_string();

        if let Some(tag) = &ep_tag {
            if name.contains(tag) {
                chosen_index = Some(i);
                chosen_ext = ext;
                break;
            }
        }
        if chosen_index.is_none() && name.ends_with(".srt") {
            chosen_index = Some(i);
            chosen_ext = "srt".to_string();
        } else if chosen_index.is_none() {
            chosen_index = Some(i);
            chosen_ext = ext;
        }
    }

    let idx = chosen_index.ok_or_else(|| "No subtitle file found inside archive".to_string())?;
    let mut sub_bytes = Vec::new();
    {
        let mut entry = archive.by_index(idx).map_err(|e| e.to_string())?;
        entry.read_to_end(&mut sub_bytes).map_err(|e| e.to_string())?;
    }

    Ok((chosen_ext, sub_bytes))
}

pub async fn download_subdl_subtitle(
    download_url: &str,
    video_file_path: &str,
    language: &str,
    season: Option<i32>,
    episode: Option<i32>,
) -> Result<String, String> {
    let (ext, bytes) = fetch_subdl_archive(download_url, season, episode).await?;
    write_subtitle_next_to_video(video_file_path, language, &ext, &bytes)
}

/// Saves a SubDL subtitle for a stream that has no local video file into
/// `dir` (the app cache) under `stem`; the returned path is passed to mpv's
/// `sub-add` for the current session.
pub async fn download_subdl_subtitle_for_stream(
    download_url: &str,
    dir: &Path,
    stem: &str,
    language: &str,
    season: Option<i32>,
    episode: Option<i32>,
) -> Result<String, String> {
    let (ext, bytes) = fetch_subdl_archive(download_url, season, episode).await?;
    write_subtitle_to_dir(dir, stem, language, &ext, &bytes)
}

/// File-system-safe stem for a cached stream subtitle: the title (when known)
/// plus `SxxEyy` for episodes; `"stream"` when there is nothing else.
pub fn stream_subtitle_stem(title: &str, season: Option<i32>, episode: Option<i32>) -> String {
    let cleaned: String = title
        .chars()
        .map(|c| {
            if c.is_control() || matches!(c, '<' | '>' | ':' | '"' | '/' | '\\' | '|' | '?' | '*') {
                '_'
            } else {
                c
            }
        })
        .collect();
    let mut stem = cleaned.split_whitespace().collect::<Vec<_>>().join(" ");
    if stem.is_empty() {
        stem = "stream".to_string();
    }
    if stem.chars().count() > 80 {
        stem = stem.chars().take(80).collect();
    }
    match (season, episode) {
        (Some(s), Some(e)) if s > 0 && e > 0 => format!("{} S{:02}E{:02}", stem, s, e),
        _ => stem,
    }
}

/// Strips an ASCII suffix (case-insensitive) from a path string.
fn strip_suffix_ci<'a>(value: &'a str, suffix: &str) -> &'a str {
    let bytes = value.as_bytes();
    let suffix = suffix.as_bytes();
    if bytes.len() >= suffix.len()
        && bytes[bytes.len() - suffix.len()..].eq_ignore_ascii_case(suffix)
    {
        &value[..bytes.len() - suffix.len()]
    } else {
        value
    }
}

fn clean_video_path_str(video_file_path: &str) -> &str {
    // qBittorrent's `.!qB` and the direct downloader's `.part` are temporary
    // suffixes: subtitles belong next to the final video file name so they
    // are picked up automatically after the download finishes.
    let cleaned = strip_suffix_ci(video_file_path, ".!qb");
    strip_suffix_ci(cleaned, ".part")
}

fn is_video_file(path: &Path) -> bool {
    matches!(
        path.extension()
            .and_then(|e| e.to_str())
            .map(|e| e.to_lowercase())
            .as_deref(),
        Some("mkv" | "mp4" | "avi" | "mov" | "wmv" | "m4v" | "webm" | "ts" | "m2ts")
    )
}

fn find_largest_video_in_dir(dir: &Path) -> Option<std::path::PathBuf> {
    let mut best_regular: Option<(u64, std::path::PathBuf)> = None;
    let mut best_sample: Option<(u64, std::path::PathBuf)> = None;
    let mut stack = vec![dir.to_path_buf()];

    while let Some(current) = stack.pop() {
        let Ok(entries) = std::fs::read_dir(&current) else {
            continue;
        };
        for entry in entries.flatten() {
            let path = entry.path();
            if path.is_dir() {
                stack.push(path);
                continue;
            }
            let raw_name = path
                .file_name()
                .and_then(|n| n.to_str())
                .unwrap_or("")
                .to_lowercase();
            let clean_str = clean_video_path_str(&path.to_string_lossy()).to_string();
            let clean_path = Path::new(&clean_str);
            if !is_video_file(clean_path) {
                continue;
            }
            let size = entry.metadata().map(|m| m.len()).unwrap_or(0);
            let target = if raw_name.contains("sample") {
                &mut best_sample
            } else {
                &mut best_regular
            };
            if target.as_ref().map(|(s, _)| size > *s).unwrap_or(true) {
                *target = Some((size, clean_path.to_path_buf()));
            }
        }
    }

    best_regular.or(best_sample).map(|(_, p)| p)
}

/// Resolves a video file path, including when given a movie folder (such as qBittorrent's
/// `content_path`). For directories, returns the largest video file inside so subtitles are
/// always saved inside the folder that contains the film file.
pub fn resolve_video_file_path(video_file_path: &str) -> std::path::PathBuf {
    let cleaned = clean_video_path_str(video_file_path);
    let path = Path::new(cleaned);
    if path.is_dir() {
        if let Some(found) = find_largest_video_in_dir(path) {
            return found;
        }
    }
    path.to_path_buf()
}

fn write_subtitle_next_to_video(
    video_file_path: &str,
    language: &str,
    ext: &str,
    bytes: &[u8],
) -> Result<String, String> {
    let video_path = resolve_video_file_path(video_file_path);
    let parent = video_path
        .parent()
        .ok_or_else(|| "Invalid video file path".to_string())?;
    let stem = video_path
        .file_stem()
        .and_then(|s| s.to_str())
        .ok_or_else(|| "Invalid video filename".to_string())?;

    write_subtitle_to_dir(parent, stem, language, ext, bytes)
}

fn write_subtitle_to_dir(
    dir: &Path,
    stem: &str,
    language: &str,
    ext: &str,
    bytes: &[u8],
) -> Result<String, String> {
    let code = lang_code(language);
    let out_name = format!("{}.{}.{}", stem, code, ext);
    let out_path = dir.join(out_name);

    let _ = std::fs::create_dir_all(dir);
    std::fs::write(&out_path, bytes)
        .map_err(|e| format!("Failed to write subtitle file: {}", e))?;

    Ok(out_path.to_string_lossy().to_string())
}

pub fn list_downloaded_subtitles(
    video_file_path: &str,
) -> std::collections::HashMap<String, String> {
    let mut map = std::collections::HashMap::new();
    let video_path = resolve_video_file_path(video_file_path);
    let Some(parent) = video_path.parent() else {
        return map;
    };
    let Some(stem) = video_path.file_stem().and_then(|s| s.to_str()) else {
        return map;
    };
    let stem_lc = stem.to_lowercase();

    let Ok(entries) = std::fs::read_dir(parent) else {
        return map;
    };
    for entry in entries.flatten() {
        let path = entry.path();
        if !path.is_file() {
            continue;
        }
        let Some(ext) = path.extension().and_then(|e| e.to_str()).map(|e| e.to_lowercase()) else {
            continue;
        };
        if !matches!(ext.as_str(), "srt" | "ass" | "vtt") {
            continue;
        }
        let Some(file_stem) = path.file_stem().and_then(|s| s.to_str()) else {
            continue;
        };
        let file_stem_lc = file_stem.to_lowercase();
        if file_stem_lc == stem_lc {
            // Untracked/generic subtitle matching video name directly
            map.entry("unknown".to_string())
                .or_insert_with(|| path.to_string_lossy().to_string());
        } else if let Some(rest) = file_stem_lc.strip_prefix(&format!("{}.", stem_lc)) {
            let code = lang_code(rest);
            let key = if code != "sub" {
                lang_display_name(code).to_lowercase()
            } else {
                rest.to_string()
            };
            map.entry(key)
                .or_insert_with(|| path.to_string_lossy().to_string());
        }
    }
    map
}

pub fn find_preferred_subtitle_on_disk(
    video_file_path: &str,
    subtitle_language: &str,
) -> Option<String> {
    let video_path = resolve_video_file_path(video_file_path);
    let parent = video_path.parent()?;
    let stem = video_path.file_stem()?.to_str()?;

    for lang in subtitle_language.split(',').map(|s| s.trim()).filter(|s| !s.is_empty()) {
        let code = lang_code(lang);
        for ext in ["srt", "ass", "vtt"] {
            let candidate = parent.join(format!("{}.{}.{}", stem, code, ext));
            if candidate.exists() {
                return Some(candidate.to_string_lossy().to_string());
            }
        }
    }
    None
}

/// Normalized key used to compare subtitle paths (Windows paths are
/// case-insensitive and may mix `/` and `\`).
fn subtitle_path_key(path: &str) -> String {
    path.trim().replace('/', "\\").to_lowercase()
}

/// Orders the subtitle files for one playable: `preferred` first, then the
/// cached files in their given order, dropping empty entries and duplicates.
pub fn rank_subtitle_files(preferred: Option<&str>, cached: &[String]) -> Vec<String> {
    let mut out: Vec<String> = Vec::new();
    let mut seen = std::collections::HashSet::new();
    for candidate in preferred
        .into_iter()
        .chain(cached.iter().map(String::as_str))
    {
        let trimmed = candidate.trim();
        if trimmed.is_empty() || !seen.insert(subtitle_path_key(trimmed)) {
            continue;
        }
        out.push(trimmed.to_string());
    }
    out
}

/// Every subtitle file next to the video, in preference order: languages from
/// the setting (`"English, Arabic"` → en files, then ar files; srt before ass
/// before vtt), then any other cached subtitle file for the video (generic
/// `{stem}.srt` and languages not in the preference list).
pub fn subtitle_files_for_video(video_file_path: &str, subtitle_language: &str) -> Vec<String> {
    let video_path = resolve_video_file_path(video_file_path);
    let Some(parent) = video_path.parent() else {
        return Vec::new();
    };
    let Some(stem) = video_path.file_stem().and_then(|s| s.to_str()) else {
        return Vec::new();
    };

    let mut ordered: Vec<String> = Vec::new();
    for lang in subtitle_language
        .split(',')
        .map(|s| s.trim())
        .filter(|s| !s.is_empty())
    {
        let code = lang_code(lang);
        for ext in ["srt", "ass", "vtt"] {
            let candidate = parent.join(format!("{}.{}.{}", stem, code, ext));
            if candidate.exists() {
                ordered.push(candidate.to_string_lossy().to_string());
            }
        }
    }

    let mut others: Vec<String> = list_downloaded_subtitles(video_file_path)
        .into_values()
        .collect();
    others.sort();
    ordered.extend(others);
    rank_subtitle_files(None, &ordered)
}

pub async fn auto_download_for_file(
    subdl_api_key: &str,
    subtitle_language: &str,
    download_mode: &str,
    tmdb_id: Option<i64>,
    imdb_id: Option<&str>,
    media_type: &str,
    video_file_path: &str,
    season: Option<i32>,
    episode: Option<i32>,
) -> Vec<String> {
    if subdl_api_key.trim().is_empty() || (tmdb_id.is_none() && imdb_id.is_none()) {
        return Vec::new();
    }
    let video_path = resolve_video_file_path(video_file_path);
    let cleaned = video_path.to_string_lossy().to_string();
    let Some(parent) = video_path.parent() else {
        return Vec::new();
    };
    let Some(stem) = video_path.file_stem().and_then(|s| s.to_str()) else {
        return Vec::new();
    };
    let file_name = video_path
        .file_name()
        .and_then(|s| s.to_str())
        .unwrap_or(stem);

    let langs: Vec<String> = subtitle_language
        .split(',')
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty())
        .take(2)
        .collect();
    if langs.is_empty() {
        return Vec::new();
    }

    let mut saved_paths = Vec::new();
    for lang in langs {
        let code = lang_code(&lang);
        let existing = ["srt", "ass", "vtt"]
            .iter()
            .map(|ext| parent.join(format!("{}.{}.{}", stem, code, ext)))
            .find(|p| p.exists());
        if let Some(p) = existing {
            saved_paths.push(p.to_string_lossy().to_string());
            if download_mode == "fallback" {
                break;
            }
            continue;
        }

        let Ok(mut list) = search_subdl(
            subdl_api_key,
            tmdb_id,
            imdb_id,
            media_type,
            season,
            episode,
            &lang,
            file_name,
        )
        .await
        else {
            continue;
        };

        list.sort_by(|a, b| {
            b.match_score
                .cmp(&a.match_score)
                .then_with(|| b.rating.cmp(&a.rating))
        });

        if let Some(best) = list.into_iter().next() {
            if let Ok(saved) =
                download_subdl_subtitle(&best.download_url, &cleaned, &lang, season, episode).await
            {
                saved_paths.push(saved);
                if download_mode == "fallback" {
                    break;
                }
            }
        }
    }

    saved_paths
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::path::PathBuf;

    fn temp_dir(name: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!(
            "watchflow_subtitles_test_{}_{}",
            std::process::id(),
            name
        ));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).expect("create temp dir");
        dir
    }

    #[test]
    fn rank_subtitle_files_puts_preferred_first_and_dedupes() {
        let cached = vec![
            "c:/videos/show.en.srt".to_string(),
            "C:\\Videos\\Show.ar.srt".to_string(),
            "  ".to_string(),
            "C:\\Videos\\Show.en.srt".to_string(),
        ];
        let ranked = rank_subtitle_files(Some("C:\\Videos\\Show.en.srt"), &cached);
        assert_eq!(
            ranked,
            vec![
                "C:\\Videos\\Show.en.srt".to_string(),
                "C:\\Videos\\Show.ar.srt".to_string(),
            ]
        );
    }

    #[test]
    fn rank_subtitle_files_without_preferred_keeps_cached_order() {
        let cached = vec![
            "C:\\Videos\\Show.ass".to_string(),
            "C:\\Videos\\Show.srt".to_string(),
        ];
        assert_eq!(
            rank_subtitle_files(None, &cached),
            vec![
                "C:\\Videos\\Show.ass".to_string(),
                "C:\\Videos\\Show.srt".to_string(),
            ]
        );
        assert!(rank_subtitle_files(None, &[]).is_empty());
    }

    #[test]
    fn subtitle_files_for_video_orders_languages_then_others() {
        let dir = temp_dir("order");
        for name in [
            "Show.S01E01.mkv",
            "Show.S01E01.en.srt",
            "Show.S01E01.en.ass",
            "Show.S01E01.ar.srt",
            "Show.S01E01.fr.srt",
            "Show.S01E01.srt",
        ] {
            std::fs::write(dir.join(name), b"x").expect("write fixture");
        }
        let video = dir.join("Show.S01E01.mkv").to_string_lossy().to_string();
        let ranked = subtitle_files_for_video(&video, "English, Arabic");
        let names: Vec<String> = ranked
            .iter()
            .map(|p| {
                Path::new(p)
                    .file_name()
                    .and_then(|n| n.to_str())
                    .unwrap_or("")
                    .to_string()
            })
            .collect();
        assert_eq!(
            names,
            vec![
                "Show.S01E01.en.srt",
                "Show.S01E01.en.ass",
                "Show.S01E01.ar.srt",
                "Show.S01E01.fr.srt",
                "Show.S01E01.srt",
            ]
        );
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn preferred_disk_subtitle_keeps_existing_behaviour() {
        let dir = temp_dir("preferred");
        for name in [
            "Film.mkv",
            "Film.srt", // generic, not a language match
            "Film.ar.srt",
        ] {
            std::fs::write(dir.join(name), b"x").expect("write fixture");
        }
        let video = dir.join("Film.mkv").to_string_lossy().to_string();

        // Arabic is the second preference: picked when English is absent.
        let preferred = find_preferred_subtitle_on_disk(&video, "English, Arabic")
            .expect("arabic subtitle picked");
        assert!(preferred.ends_with("Film.ar.srt"));

        // A generic `Film.srt` never counts as the preferred-language file
        // (it used to leave the auto-download step running).
        assert_eq!(find_preferred_subtitle_on_disk(&video, "English"), None);

        // The cached list still exposes the generic file, after preferred languages.
        let ranked = subtitle_files_for_video(&video, "English, Arabic");
        assert_eq!(
            ranked.last().map(|p| p.ends_with("Film.srt")),
            Some(true),
            "generic file comes last: {ranked:?}"
        );
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn stream_part_paths_and_subtitle_stems_are_cleaned() {
        assert_eq!(clean_video_path_str("D:\\Movies\\Film.mkv.part"), "D:\\Movies\\Film.mkv");
        assert_eq!(clean_video_path_str("D:\\Movies\\Film.mkv.!qB"), "D:\\Movies\\Film.mkv");
        assert_eq!(clean_video_path_str("D:\\Movies\\Film.mkv"), "D:\\Movies\\Film.mkv");
        let resolved = resolve_video_file_path("D:\\Movies\\Film.mkv.part");
        assert_eq!(
            resolved.file_stem().and_then(|s| s.to_str()),
            Some("Film"),
            "subtitle saved next to the final video name"
        );

        assert_eq!(
            stream_subtitle_stem("Dune: Part Two", None, None),
            "Dune_ Part Two"
        );
        assert_eq!(
            stream_subtitle_stem("Show", Some(1), Some(2)),
            "Show S01E02"
        );
        assert_eq!(stream_subtitle_stem("", None, None), "stream");
    }
}

pub fn spawn_auto_subtitles_for_torrent(
    db: Arc<Database>,
    qbt_client: reqwest::Client,
    builtin: Arc<builtin_torrent::BuiltinTorrentEngine>,
    hash: String,
    tmdb_id_hint: Option<i64>,
    media_type_hint: Option<String>,
) {
    let hash_lc = hash.trim().to_lowercase();
    if hash_lc.is_empty() {
        return;
    }
    tauri::async_runtime::spawn(async move {
        let Ok(settings) = db.get_settings() else {
            return;
        };
        if !settings.auto_download_subtitles || settings.subdl_api_key.trim().is_empty() {
            return;
        }

        // Wait up to 30s for the engine to resolve the main video file path
        let mut resolved_file = None;
        for _ in 0..20 {
            if let Ok(r) =
                stream::resolve_main_video_file(&qbt_client, Some(&builtin), &db, &hash_lc).await
            {
                if r.file_path.parent().map(|p| p.exists()).unwrap_or(false) {
                    resolved_file = Some(r);
                    break;
                }
            }
            tokio::time::sleep(std::time::Duration::from_millis(1500)).await;
        }

        let Some(resolved) = resolved_file else {
            return;
        };
        let file_path_str = resolved.file_path.to_string_lossy().to_string();

        let cached_match = db.get_torrent_match(&hash_lc).ok().flatten();
        let tmdb_id = tmdb_id_hint.or_else(|| cached_match.as_ref().and_then(|m| m.tmdb_id));
        let media_type = media_type_hint
            .or_else(|| cached_match.as_ref().map(|m| m.media_type.clone()))
            .unwrap_or_else(|| "movie".to_string());

        let parsed = parser::parse_media_path(
            &resolved.file_path,
            std::path::Path::new(""),
            if media_type == "tv" { "tv" } else { "movie" },
        );
        let imdb_id = if let Some(tid) = tmdb_id {
            tmdb::get_imdb_id(settings.effective_tmdb_api_key(), tid, &media_type).await
        } else {
            None
        };

        let _ = auto_download_for_file(
            &settings.subdl_api_key,
            &settings.subtitle_language,
            &settings.subtitle_download_mode,
            tmdb_id,
            imdb_id.as_deref(),
            &media_type,
            &file_path_str,
            parsed.season,
            parsed.episode,
        )
        .await;
    });
}
