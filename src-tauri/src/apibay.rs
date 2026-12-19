use crate::models::UnifiedTorrentOption;
use serde::Deserialize;
use std::time::Duration;

const TRACKERS: &[&str] = &[
    "udp://tracker.opentrackr.org:1337/announce",
    "udp://open.demonii.com:1337/announce",
    "udp://tracker.openbittorrent.com:80/announce",
    "udp://open.stealth.si:80/announce",
    "udp://tracker.torrent.eu.org:451/announce",
    "udp://exodus.desync.com:6969/announce",
    "udp://p4p.arenabg.com:1337/announce",
];

#[derive(Debug, Deserialize)]
struct ApiBayItem {
    #[serde(default)]
    id: String,
    #[serde(default)]
    name: String,
    #[serde(default)]
    info_hash: String,
    #[serde(default)]
    leechers: String,
    #[serde(default)]
    seeders: String,
    #[serde(default)]
    size: String,
}

fn encode_uri_component(s: &str) -> String {
    let mut out = String::with_capacity(s.len() * 2);
    for b in s.as_bytes() {
        match b {
            b'A'..=b'Z' | b'a'..=b'z' | b'0'..=b'9' | b'-' | b'_' | b'.' | b'~' => {
                out.push(*b as char);
            }
            _ => out.push_str(&format!("%{:02X}", b)),
        }
    }
    out
}

fn build_magnet(hash: &str, name: &str) -> String {
    let mut magnet = format!(
        "magnet:?xt=urn:btih:{}&dn={}",
        hash.to_lowercase(),
        encode_uri_component(name)
    );
    for tr in TRACKERS {
        magnet.push_str("&tr=");
        magnet.push_str(&encode_uri_component(tr));
    }
    magnet
}

fn format_size_bytes(bytes: u64) -> String {
    if bytes == 0 {
        return String::new();
    }
    const GB: f64 = 1024.0 * 1024.0 * 1024.0;
    const MB: f64 = 1024.0 * 1024.0;
    if bytes as f64 >= GB {
        format!("{:.2} GB", bytes as f64 / GB)
    } else {
        format!("{:.1} MB", bytes as f64 / MB)
    }
}

fn detect_quality(title: &str) -> String {
    let lc = title.to_lowercase();
    if lc.contains("2160p") || lc.contains("4k") {
        "2160p".to_string()
    } else if lc.contains("1080p") {
        "1080p".to_string()
    } else if lc.contains("720p") {
        "720p".to_string()
    } else if lc.contains("480p") {
        "480p".to_string()
    } else {
        String::new()
    }
}

fn detect_torrent_type(title: &str) -> String {
    let lc = title.to_lowercase();
    if lc.contains("bluray") || lc.contains("blu-ray") || lc.contains("bdrip") {
        "BluRay".to_string()
    } else if lc.contains("web-dl") || lc.contains("webdl") {
        "WEB-DL".to_string()
    } else if lc.contains("webrip") {
        "WEBRip".to_string()
    } else if lc.contains("hdtv") {
        "HDTV".to_string()
    } else {
        String::new()
    }
}

fn detect_season_episode(title: &str) -> (Option<i32>, Option<i32>) {
    static RE_SE: std::sync::OnceLock<regex::Regex> = std::sync::OnceLock::new();
    static RE_S: std::sync::OnceLock<regex::Regex> = std::sync::OnceLock::new();
    let re_se = RE_SE.get_or_init(|| regex::Regex::new(r"(?i)\bs(\d{1,2})e(\d{1,3})\b").unwrap());
    if let Some(caps) = re_se.captures(title) {
        let s = caps.get(1).and_then(|m| m.as_str().parse::<i32>().ok());
        let e = caps.get(2).and_then(|m| m.as_str().parse::<i32>().ok());
        return (s, e);
    }
    let re_s = RE_S.get_or_init(|| {
        regex::Regex::new(r"(?i)\b(?:s(\d{1,2})|season[\s._-]*(\d{1,2}))\b").unwrap()
    });
    if let Some(caps) = re_s.captures(title) {
        let s = caps
            .get(1)
            .or_else(|| caps.get(2))
            .and_then(|m| m.as_str().parse::<i32>().ok());
        return (s, None);
    }
    (None, None)
}

pub async fn search(query: &str, media_type: &str) -> Result<Vec<UnifiedTorrentOption>, String> {
    let q = query.trim();
    if q.is_empty() {
        return Ok(Vec::new());
    }
    let client = reqwest::Client::builder()
        .connect_timeout(Duration::from_secs(5))
        .timeout(Duration::from_secs(12))
        .build()
        .map_err(|e| format!("Failed to build HTTP client: {}", e))?;

    // 200 = All Video (covers both HD/4K and standard movies/TV)
    let cat = if media_type == "tv" { "200" } else { "200" };
    let resp = client
        .get("https://apibay.org/q.php")
        .query(&[("q", q), ("cat", cat)])
        .send()
        .await
        .map_err(|e| format!("APIBay request failed: {}", e))?;

    if !resp.status().is_success() {
        return Err(format!("APIBay returned HTTP {}", resp.status()));
    }

    let items: Vec<ApiBayItem> = resp
        .json()
        .await
        .map_err(|e| format!("Failed to parse APIBay response: {}", e))?;

    let mut out = Vec::new();
    for item in items {
        if item.id == "0" || item.info_hash.trim().is_empty() {
            continue;
        }
        let hash = item.info_hash.trim().to_lowercase();
        let seeds = item.seeders.trim().parse::<i64>().unwrap_or(0);
        let peers = item.leechers.trim().parse::<i64>().unwrap_or(0);
        let bytes = item.size.trim().parse::<u64>().unwrap_or(0);
        let (season, episode) = if media_type == "tv" {
            detect_season_episode(&item.name)
        } else {
            (None, None)
        };
        let magnet = build_magnet(&hash, &item.name);

        out.push(UnifiedTorrentOption {
            quality: detect_quality(&item.name),
            torrent_type: detect_torrent_type(&item.name),
            size: format_size_bytes(bytes),
            title: item.name,
            seeds,
            peers,
            magnet,
            torrent_url: None,
            hash,
            season,
            episode,
            source: "apibay".to_string(),
        });
    }

    Ok(out)
}
