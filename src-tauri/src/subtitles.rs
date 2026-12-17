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
        .split(|c: char| !c.is_ascii_alphanumeric())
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

    let client = reqwest::Client::builder()
        .timeout(std::time::Duration::from_secs(12))
        .build()
        .map_err(|e| e.to_string())?;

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

pub async fn download_subdl_subtitle(
    download_url: &str,
    video_file_path: &str,
    language: &str,
    season: Option<i32>,
    episode: Option<i32>,
) -> Result<String, String> {
    let client = reqwest::Client::builder()
        .timeout(std::time::Duration::from_secs(20))
        .build()
        .map_err(|e| e.to_string())?;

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

    write_subtitle_next_to_video(video_file_path, language, &chosen_ext, &sub_bytes)
}

fn write_subtitle_next_to_video(
    video_file_path: &str,
    language: &str,
    ext: &str,
    bytes: &[u8],
) -> Result<String, String> {
    let video_path = Path::new(video_file_path);
    let parent = video_path
        .parent()
        .ok_or_else(|| "Invalid video file path".to_string())?;
    let stem = video_path
        .file_stem()
        .and_then(|s| s.to_str())
        .ok_or_else(|| "Invalid video filename".to_string())?;

    let code = lang_code(language);
    let out_name = format!("{}.{}.{}", stem, code, ext);
    let out_path = parent.join(out_name);

    std::fs::write(&out_path, bytes)
        .map_err(|e| format!("Failed to write subtitle file: {}", e))?;

    Ok(out_path.to_string_lossy().to_string())
}
