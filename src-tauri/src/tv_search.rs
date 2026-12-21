use crate::models::UnifiedTorrentOption;
use crate::parser;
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

const DEFAULT_EZTV_MIRRORS: &[&str] = &[
    "https://eztvx.to",
    "https://eztv.re",
    "https://eztv.wf",
    "https://eztv.tf",
];

pub async fn search_eztv(
    base_url: &str,
    imdb_id: &str,
) -> Result<Vec<UnifiedTorrentOption>, String> {
    let numeric_id = imdb_id.trim().trim_start_matches("tt");
    if numeric_id.is_empty() || !numeric_id.chars().all(|c| c.is_ascii_digit()) {
        return Ok(vec![]);
    }

    let mirrors = crate::build_mirror_candidates(base_url, DEFAULT_EZTV_MIRRORS);
    let mut last_err = String::new();

    for mirror in &mirrors {
        match search_eztv_on_mirror(mirror, numeric_id).await {
            Ok(results) => return Ok(results),
            Err(err) => last_err = err,
        }
    }

    Err(if last_err.is_empty() {
        "EZTV search failed across all mirrors".to_string()
    } else {
        last_err
    })
}

async fn search_eztv_on_mirror(
    base: &str,
    numeric_id: &str,
) -> Result<Vec<UnifiedTorrentOption>, String> {
    let client = crate::shared_http_client();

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
                direct_url: None,
                headers: None,
            }
        })
        .collect();

    Ok(out)
}
