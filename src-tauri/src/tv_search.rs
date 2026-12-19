use crate::models::{AppSettings, UnifiedTorrentOption};
use crate::parser;
use crate::qbittorrent;
use reqwest::StatusCode;
use serde::Deserialize;
use std::path::Path;

#[derive(Deserialize)]
struct EztvResponse {
    #[serde(default)]
    torrents: Vec<EztvRawTorrent>,
}

#[derive(Deserialize)]
struct EztvRawTorrent {
    #[serde(default)]
    hash: String,
    #[serde(default)]
    title: String,
    #[serde(default)]
    magnet_url: String,
    #[serde(default)]
    torrent_url: String,
    #[serde(default)]
    season: String,
    #[serde(default)]
    episode: String,
    #[serde(default)]
    seeds: i64,
    #[serde(default)]
    peers: i64,
    #[serde(default)]
    size_bytes: String,
}

#[derive(Deserialize)]
struct QbtSearchStartResp {
    id: i64,
}

#[derive(Deserialize)]
struct QbtSearchStatusItem {
    #[serde(default)]
    status: String,
}

#[derive(Deserialize)]
struct QbtSearchResultsResp {
    #[serde(default)]
    results: Vec<QbtRawSearchResult>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct QbtRawSearchResult {
    #[serde(default)]
    file_name: String,
    #[serde(default)]
    file_url: String,
    #[serde(default)]
    file_size: i64,
    #[serde(default)]
    nb_seeders: i64,
    #[serde(default)]
    nb_leechers: i64,
}

fn format_bytes(bytes: i64) -> String {
    if bytes <= 0 {
        return "—".to_string();
    }
    let units = ["B", "KB", "MB", "GB", "TB"];
    let mut val = bytes as f64;
    let mut idx = 0usize;
    while val >= 1024.0 && idx < units.len() - 1 {
        val /= 1024.0;
        idx += 1;
    }
    if idx >= 2 {
        format!("{:.2} {}", val, units[idx])
    } else {
        format!("{:.0} {}", val, units[idx])
    }
}

fn detect_quality_and_type(name: &str) -> (String, String) {
    let lc = name.to_lowercase();
    let quality = if lc.contains("2160p") || lc.contains("4k") || lc.contains("uhd") {
        "2160p"
    } else if lc.contains("1080p") {
        "1080p"
    } else if lc.contains("720p") {
        "720p"
    } else if lc.contains("480p") {
        "480p"
    } else {
        "SD"
    };

    let ttype = if lc.contains("bluray") || lc.contains("bdrip") {
        "BluRay"
    } else if lc.contains("web-dl") || lc.contains("webdl") || lc.contains("webrip") || lc.contains("web") {
        "WEB"
    } else if lc.contains("hdtv") {
        "HDTV"
    } else {
        ""
    };

    (quality.to_string(), ttype.to_string())
}

pub async fn search_eztv(
    base_url: &str,
    imdb_id: &str,
) -> Result<Vec<UnifiedTorrentOption>, String> {
    let numeric_id = imdb_id.trim().trim_start_matches("tt");
    if numeric_id.is_empty() || !numeric_id.chars().all(|c| c.is_ascii_digit()) {
        return Ok(vec![]);
    }

    let base = base_url.trim().trim_end_matches('/');
    let base = if base.is_empty() { "https://eztvx.to" } else { base };

    let client = reqwest::Client::builder()
        .timeout(std::time::Duration::from_secs(12))
        .build()
        .map_err(|e| e.to_string())?;

    let mut all_raw = Vec::new();
    for page in 1..=3 {
        let resp = client
            .get(format!("{}/api/get-torrents", base))
            .query(&[
                ("imdb_id", numeric_id),
                ("limit", "100"),
                ("page", &page.to_string()),
            ])
            .send()
            .await
            .map_err(|e| format!("EZTV request failed: {}", e))?;

        if !resp.status().is_success() {
            if page == 1 {
                return Err(format!("EZTV returned status {}", resp.status()));
            }
            break;
        }

        let parsed: EztvResponse = resp.json().await.map_err(|e| e.to_string())?;
        let batch_len = parsed.torrents.len();
        all_raw.extend(parsed.torrents);
        if batch_len < 100 {
            break;
        }
    }

    let out = all_raw
        .into_iter()
        .filter(|t| !t.magnet_url.trim().is_empty())
        .map(|t| {
            let (quality, ttype) = detect_quality_and_type(&t.title);
            let size_bytes = t.size_bytes.parse::<i64>().unwrap_or(0);
            let parsed_fn = parser::parse_media_path(
                Path::new(&format!("{}.mkv", t.title)),
                Path::new(""),
                "tv",
            );
            let season = t
                .season
                .parse::<i32>()
                .ok()
                .filter(|&s| s > 0)
                .or(parsed_fn.season);
            let episode = t
                .episode
                .parse::<i32>()
                .ok()
                .filter(|&e| e > 0)
                .or(parsed_fn.episode);
            UnifiedTorrentOption {
                title: t.title,
                quality,
                torrent_type: ttype,
                size: format_bytes(size_bytes),
                seeds: t.seeds,
                peers: t.peers,
                magnet: t.magnet_url,
                torrent_url: if t.torrent_url.trim().is_empty() {
                    None
                } else {
                    Some(t.torrent_url)
                },
                hash: t.hash,
                season,
                episode,
                source: "eztv".to_string(),
            }
        })
        .collect();

    Ok(out)
}

pub async fn has_qbt_plugin_match<F>(
    client: &reqwest::Client,
    settings: &AppSettings,
    query: &str,
    mut predicate: F,
) -> bool
where
    F: FnMut(&str) -> bool,
{
    if crate::torrent_engine::use_builtin(settings) {
        return false;
    }
    let base = settings.qbt_url.trim().trim_end_matches('/');
    let base = if base.is_empty() { "http://127.0.0.1:8080" } else { base };
    let start_url = format!("{}/api/v2/search/start", base);

    let mut start_resp = match client
        .post(&start_url)
        .form(&[
            ("pattern", query.trim()),
            ("plugins", "enabled"),
            ("category", "all"),
        ])
        .send()
        .await
    {
        Ok(r) => r,
        Err(_) => return false,
    };

    if start_resp.status() == StatusCode::FORBIDDEN {
        if qbittorrent::login(client, settings).await.is_err() {
            return false;
        }
        start_resp = match client
            .post(&start_url)
            .form(&[
                ("pattern", query.trim()),
                ("plugins", "enabled"),
                ("category", "all"),
            ])
            .send()
            .await
        {
            Ok(r) => r,
            Err(_) => return false,
        };
    }

    if !start_resp.status().is_success() {
        return false;
    }

    let Ok(started) = start_resp.json::<QbtSearchStartResp>().await else {
        return false;
    };
    let search_id = started.id.to_string();
    let mut found = false;

    // Poll every 500ms up to 8s, exiting immediately as soon as a match is found
    for _ in 0..16 {
        tokio::time::sleep(std::time::Duration::from_millis(500)).await;

        if let Ok(res_resp) = client
            .get(format!("{}/api/v2/search/results", base))
            .query(&[("id", search_id.as_str()), ("limit", "30")])
            .send()
            .await
        {
            if res_resp.status().is_success() {
                if let Ok(parsed) = res_resp.json::<QbtSearchResultsResp>().await {
                    if parsed
                        .results
                        .iter()
                        .any(|r| !r.file_url.trim().is_empty() && predicate(&r.file_name))
                    {
                        found = true;
                        break;
                    }
                }
            }
        }

        if let Ok(st_resp) = client
            .get(format!("{}/api/v2/search/status", base))
            .query(&[("id", search_id.as_str())])
            .send()
            .await
        {
            if let Ok(items) = st_resp.json::<Vec<QbtSearchStatusItem>>().await {
                if items.first().map(|s| s.status == "Stopped").unwrap_or(false) {
                    break;
                }
            }
        }
    }

    let _ = client
        .post(format!("{}/api/v2/search/delete", base))
        .form(&[("id", search_id.as_str())])
        .send()
        .await;

    found
}

pub async fn search_qbt_plugins(
    client: &reqwest::Client,
    settings: &AppSettings,
    query: &str,
) -> Result<Vec<UnifiedTorrentOption>, String> {
    search_qbt_plugins_with_polls(client, settings, query, 12).await
}

pub async fn search_qbt_plugins_with_polls(
    client: &reqwest::Client,
    settings: &AppSettings,
    query: &str,
    max_polls: usize,
) -> Result<Vec<UnifiedTorrentOption>, String> {
    if crate::torrent_engine::use_builtin(settings) {
        return Ok(Vec::new());
    }
    let base = settings.qbt_url.trim().trim_end_matches('/');
    let base = if base.is_empty() { "http://127.0.0.1:8080" } else { base };

    let start_url = format!("{}/api/v2/search/start", base);
    let mut start_resp = client
        .post(&start_url)
        .form(&[
            ("pattern", query.trim()),
            ("plugins", "enabled"),
            ("category", "all"),
        ])
        .send()
        .await
        .map_err(|e| format!("qBittorrent search failed: {}", e))?;

    if start_resp.status() == StatusCode::FORBIDDEN {
        qbittorrent::login(client, settings).await?;
        start_resp = client
            .post(&start_url)
            .form(&[
                ("pattern", query.trim()),
                ("plugins", "enabled"),
                ("category", "all"),
            ])
            .send()
            .await
            .map_err(|e| format!("qBittorrent search failed: {}", e))?;
    }

    if !start_resp.status().is_success() {
        return Err(format!("qBittorrent search start failed ({})", start_resp.status()));
    }

    let started: QbtSearchStartResp = start_resp.json().await.map_err(|e| e.to_string())?;
    let search_id = started.id.to_string();

    // Poll up to max_polls * 500ms for search plugins to return results
    for _ in 0..max_polls {
        tokio::time::sleep(std::time::Duration::from_millis(500)).await;
        if let Ok(st_resp) = client
            .get(format!("{}/api/v2/search/status", base))
            .query(&[("id", search_id.as_str())])
            .send()
            .await
        {
            if let Ok(items) = st_resp.json::<Vec<QbtSearchStatusItem>>().await {
                if items.first().map(|s| s.status == "Stopped").unwrap_or(false) {
                    break;
                }
            }
        }
    }

    let res_resp = client
        .get(format!("{}/api/v2/search/results", base))
        .query(&[("id", search_id.as_str()), ("limit", "100")])
        .send()
        .await
        .map_err(|e| format!("qBittorrent search results failed: {}", e))?;

    let results: Vec<QbtRawSearchResult> = if res_resp.status().is_success() {
        res_resp
            .json::<QbtSearchResultsResp>()
            .await
            .map(|r| r.results)
            .unwrap_or_default()
    } else {
        vec![]
    };

    let _ = client
        .post(format!("{}/api/v2/search/delete", base))
        .form(&[("id", search_id.as_str())])
        .send()
        .await;

    let out = results
        .into_iter()
        .filter(|r| !r.file_url.trim().is_empty())
        .map(|r| {
            let (quality, ttype) = detect_quality_and_type(&r.file_name);
            let parsed = parser::parse_media_path(
                Path::new(&format!("{}.mkv", r.file_name)),
                Path::new(""),
                "tv",
            );
            let hash = extract_magnet_hash(&r.file_url).unwrap_or_default();
            UnifiedTorrentOption {
                title: r.file_name,
                quality,
                torrent_type: ttype,
                size: format_bytes(r.file_size),
                seeds: r.nb_seeders,
                peers: r.nb_leechers,
                magnet: r.file_url,
                torrent_url: None,
                hash,
                season: parsed.season,
                episode: parsed.episode,
                source: "qbt".to_string(),
            }
        })
        .collect();

    Ok(out)
}

fn extract_magnet_hash(magnet: &str) -> Option<String> {
    let lc = magnet.to_lowercase();
    let idx = lc.find("urn:btih:")?;
    let rest = &magnet[idx + 9..];
    let end = rest.find('&').unwrap_or(rest.len());
    let h = rest[..end].trim();
    if h.is_empty() {
        None
    } else {
        Some(h.to_string())
    }
}
