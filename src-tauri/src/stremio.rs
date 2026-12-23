use crate::models::{StremioAddonConfig, UnifiedTorrentOption};
use serde::Deserialize;
use std::collections::HashMap;
use std::sync::{Mutex, OnceLock};

#[derive(Debug, Clone, Deserialize)]
pub struct StremioManifest {
    #[serde(default)]
    pub id: String,
    #[serde(default)]
    pub name: String,
    #[serde(default)]
    pub types: Vec<String>,
    #[serde(default, rename = "idPrefixes")]
    pub id_prefixes: Option<Vec<String>>,
    #[serde(default)]
    pub resources: Option<Vec<serde_json::Value>>,
}

#[derive(Debug, Deserialize)]
struct StremioStreamResponse {
    #[serde(default)]
    streams: Vec<StremioRawStream>,
}

#[derive(Debug, Deserialize)]
struct StremioRawStream {
    #[serde(default)]
    name: Option<String>,
    #[serde(default)]
    title: Option<String>,
    #[serde(default)]
    description: Option<String>,
    #[serde(default, rename = "infoHash")]
    info_hash: Option<String>,
    #[serde(default)]
    url: Option<String>,
    #[serde(default)]
    sources: Option<Vec<String>>,
    #[serde(default, rename = "behaviorHints")]
    behavior_hints: Option<StremioBehaviorHints>,
}

#[derive(Debug, Deserialize)]
struct StremioBehaviorHints {
    #[serde(default, rename = "proxyHeaders")]
    proxy_headers: Option<StremioProxyHeaders>,
    #[serde(default, rename = "videoSize")]
    video_size: Option<u64>,
}

#[derive(Debug, Deserialize)]
struct StremioProxyHeaders {
    #[serde(default)]
    request: Option<HashMap<String, String>>,
}

static MANIFEST_CACHE: OnceLock<Mutex<HashMap<String, StremioManifest>>> = OnceLock::new();

fn manifest_cache() -> &'static Mutex<HashMap<String, StremioManifest>> {
    MANIFEST_CACHE.get_or_init(|| Mutex::new(HashMap::new()))
}

pub fn normalize_manifest_url(input: &str) -> String {
    let mut trimmed = input.trim().trim_end_matches('/').to_string();
    if trimmed.is_empty() {
        return String::new();
    }
    if let Some(rest) = trimmed.strip_prefix("stremio://") {
        trimmed = format!("https://{}", rest);
    }
    if trimmed.ends_with("/manifest.json") {
        trimmed
    } else {
        format!("{}/manifest.json", trimmed)
    }
}

pub fn addon_base_url(manifest_url: &str) -> String {
    let norm = normalize_manifest_url(manifest_url);
    norm.strip_suffix("/manifest.json")
        .unwrap_or(&norm)
        .trim_end_matches('/')
        .to_string()
}

pub async fn fetch_manifest(manifest_url: &str) -> Result<StremioManifest, String> {
    let norm = normalize_manifest_url(manifest_url);
    if norm.is_empty() {
        return Err("Addon manifest URL is empty".to_string());
    }
    if let Ok(guard) = manifest_cache().lock() {
        if let Some(cached) = guard.get(&norm) {
            return Ok(cached.clone());
        }
    }

    let client = crate::shared_http_client();
    let resp = client
        .get(&norm)
        .timeout(std::time::Duration::from_secs(8))
        .send()
        .await
        .map_err(|e| format!("Failed to reach Stremio addon: {}", e))?;

    if !resp.status().is_success() {
        return Err(format!("Stremio addon returned HTTP {}", resp.status()));
    }

    let manifest: StremioManifest = resp
        .json()
        .await
        .map_err(|e| format!("Invalid Stremio manifest JSON: {}", e))?;

    if manifest.name.trim().is_empty() && manifest.id.trim().is_empty() {
        return Err("Invalid Stremio manifest: missing id and name".to_string());
    }

    if let Ok(mut guard) = manifest_cache().lock() {
        guard.insert(norm, manifest.clone());
    }

    Ok(manifest)
}

fn detect_quality(text: &str) -> String {
    let lc = text.to_lowercase();
    if lc.contains("2160p") || lc.contains("4k") || lc.contains("uhd") {
        "2160p".to_string()
    } else if lc.contains("1080p") || lc.contains("fhd") {
        "1080p".to_string()
    } else if lc.contains("720p") || lc.contains("hd") {
        "720p".to_string()
    } else if lc.contains("480p") || lc.contains("sd") {
        "480p".to_string()
    } else if lc.contains("360p") {
        "360p".to_string()
    } else {
        String::new()
    }
}

fn detect_size(text: &str) -> String {
    let tokens: Vec<&str> = text.split_whitespace().collect();
    for i in 0..tokens.len() {
        let tok = tokens[i].trim_matches(|c: char| !c.is_ascii_alphanumeric() && c != '.');
        if let Some(next) = tokens.get(i + 1) {
            let unit = next
                .trim_matches(|c: char| !c.is_ascii_alphabetic())
                .to_uppercase();
            if (unit == "GB" || unit == "MB" || unit == "TB") && tok.parse::<f64>().is_ok() {
                return format!("{} {}", tok, unit);
            }
        }
    }
    String::new()
}

fn detect_seeds(text: &str) -> i64 {
    // Common Stremio addon patterns: "👤 42" or "S: 42" or "Seeds: 42"
    let chars: Vec<char> = text.chars().collect();
    for (idx, ch) in chars.iter().enumerate() {
        if *ch == '👤' {
            let after: String = chars[idx + 1..]
                .iter()
                .skip_while(|c| c.is_whitespace())
                .take_while(|c| c.is_ascii_digit())
                .collect();
            if let Ok(n) = after.parse::<i64>() {
                return n;
            }
        }
    }
    0
}

fn percent_encode(input: &str) -> String {
    let mut out = String::with_capacity(input.len());
    for byte in input.as_bytes() {
        match *byte {
            b'A'..=b'Z' | b'a'..=b'z' | b'0'..=b'9' | b'-' | b'_' | b'.' | b'~' => {
                out.push(*byte as char);
            }
            _ => {
                out.push_str(&format!("%{:02X}", byte));
            }
        }
    }
    out
}

fn build_magnet_from_hash(info_hash: &str, name: &str, sources: &Option<Vec<String>>) -> String {
    let mut magnet = format!("magnet:?xt=urn:btih:{}", info_hash.trim());
    if !name.trim().is_empty() {
        magnet.push_str("&dn=");
        magnet.push_str(&percent_encode(name.trim()));
    }
    if let Some(srcs) = sources {
        for src in srcs {
            if let Some(tr) = src.strip_prefix("tracker:") {
                if !tr.trim().is_empty() {
                    magnet.push_str("&tr=");
                    magnet.push_str(&percent_encode(tr.trim()));
                }
            }
        }
    }
    magnet
}

fn parse_stream_item(
    addon_name: &str,
    raw: StremioRawStream,
    season: Option<i32>,
    episode: Option<i32>,
) -> Option<UnifiedTorrentOption> {
    let name_part = raw.name.unwrap_or_default().trim().to_string();
    let title_part = raw
        .title
        .or(raw.description)
        .unwrap_or_default()
        .trim()
        .to_string();

    let combined = if !title_part.is_empty() && !name_part.is_empty() {
        format!("{} — {}", name_part, title_part.replace('\n', " "))
    } else if !title_part.is_empty() {
        title_part.replace('\n', " ")
    } else if !name_part.is_empty() {
        name_part.clone()
    } else {
        addon_name.to_string()
    };

    let quality = detect_quality(&combined);
    let mut size = detect_size(&combined);
    if size.is_empty() {
        if let Some(bytes) = raw.behavior_hints.as_ref().and_then(|bh| bh.video_size) {
            if bytes >= 1024 * 1024 * 1024 {
                size = format!("{:.2} GB", bytes as f64 / (1024.0 * 1024.0 * 1024.0));
            } else if bytes >= 1024 * 1024 {
                size = format!("{:.0} MB", bytes as f64 / (1024.0 * 1024.0));
            }
        }
    }
    let seeds = detect_seeds(&combined);
    let source_id = format!("stremio:{}", addon_name.trim());

    if let Some(info_hash) = raw
        .info_hash
        .map(|h| h.trim().to_lowercase())
        .filter(|h| !h.is_empty())
    {
        let magnet = build_magnet_from_hash(&info_hash, &combined, &raw.sources);
        return Some(UnifiedTorrentOption {
            title: combined,
            quality,
            torrent_type: "Torrent".to_string(),
            size,
            seeds,
            peers: 0,
            magnet,
            torrent_url: None,
            hash: info_hash,
            season,
            episode,
            source: source_id,
            direct_url: None,
            headers: None,
        });
    }

    if let Some(url) = raw.url.map(|u| u.trim().to_string()).filter(|u| !u.is_empty()) {
        if url.starts_with("magnet:?") {
            return Some(UnifiedTorrentOption {
                title: combined,
                quality,
                torrent_type: "Torrent".to_string(),
                size,
                seeds,
                peers: 0,
                magnet: url,
                torrent_url: None,
                hash: String::new(),
                season,
                episode,
                source: source_id,
                direct_url: None,
                headers: None,
            });
        }

        let is_hls = url.to_lowercase().contains(".m3u8");
        let headers = raw
            .behavior_hints
            .and_then(|bh| bh.proxy_headers)
            .and_then(|ph| ph.request)
            .filter(|m| !m.is_empty());

        return Some(UnifiedTorrentOption {
            title: combined,
            quality,
            torrent_type: if is_hls { "HLS" } else { "Direct" }.to_string(),
            size,
            seeds: 0,
            peers: 0,
            magnet: String::new(),
            torrent_url: None,
            hash: String::new(),
            season,
            episode,
            source: source_id,
            direct_url: Some(url),
            headers,
        });
    }

    None
}

async fn search_single_addon(
    addon: StremioAddonConfig,
    media_type: &str,
    imdb_id: Option<&str>,
    tmdb_id: i64,
    season: Option<i32>,
    episode: Option<i32>,
) -> Vec<UnifiedTorrentOption> {
    let base = addon_base_url(&addon.manifest_url);
    if base.is_empty() {
        return vec![];
    }

    let stremio_type = if media_type == "tv" { "series" } else { "movie" };
    let manifest = fetch_manifest(&addon.manifest_url).await.ok();

    if let Some(ref m) = manifest {
        if !m.types.is_empty() && !m.types.iter().any(|t| t == stremio_type) {
            return vec![];
        }
    }

    let mut effective_prefixes: Vec<String> = manifest
        .as_ref()
        .and_then(|m| m.id_prefixes.clone())
        .unwrap_or_default();
    if let Some(ref m) = manifest {
        if let Some(ref res_list) = m.resources {
            for r in res_list {
                if let Some(obj) = r.as_object() {
                    if obj.get("name").and_then(|v| v.as_str()) == Some("stream") {
                        if let Some(arr) = obj.get("idPrefixes").and_then(|v| v.as_array()) {
                            for p in arr {
                                if let Some(s) = p.as_str() {
                                    effective_prefixes.push(s.to_string());
                                }
                            }
                        }
                    }
                }
            }
        }
    }

    let supports_imdb = effective_prefixes.is_empty()
        || effective_prefixes.iter().any(|pref| pref == "tt");
    let supports_tmdb = effective_prefixes.is_empty()
        || effective_prefixes
            .iter()
            .any(|pref| pref == "tmdb:" || pref == "tmdb");

    let base_id = if supports_imdb {
        if let Some(imdb) = imdb_id.filter(|s| !s.trim().is_empty()) {
            imdb.trim().to_string()
        } else if supports_tmdb && tmdb_id > 0 {
            format!("tmdb:{}", tmdb_id)
        } else {
            return vec![];
        }
    } else if supports_tmdb && tmdb_id > 0 {
        format!("tmdb:{}", tmdb_id)
    } else {
        return vec![];
    };

    let stream_id = if stremio_type == "series" {
        match (season, episode) {
            (Some(s), Some(e)) => format!("{}:{}:{}", base_id, s, e),
            _ => return vec![],
        }
    } else {
        base_id
    };

    let url = format!("{}/stream/{}/{}.json", base, stremio_type, stream_id);
    let client = crate::shared_http_client();
    let resp = match client
        .get(&url)
        .header("Accept", "application/json")
        .header(
            "User-Agent",
            "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36",
        )
        .timeout(std::time::Duration::from_secs(25))
        .send()
        .await
    {
        Ok(r) => r,
        Err(e) => {
            eprintln!("[stremio] request failed for {}: {}", url, e);
            return vec![];
        }
    };
    if !resp.status().is_success() {
        eprintln!("[stremio] HTTP {} for {}", resp.status(), url);
        return vec![];
    }
    let parsed: StremioStreamResponse = match resp.json().await {
        Ok(p) => p,
        Err(e) => {
            eprintln!("[stremio] JSON parse error for {}: {}", url, e);
            return vec![];
        }
    };
    eprintln!(
        "[stremio] {} returned {} raw streams",
        url,
        parsed.streams.len()
    );

    let addon_label = if !addon.name.trim().is_empty() {
        addon.name.as_str()
    } else {
        manifest
            .as_ref()
            .map(|m| m.name.as_str())
            .unwrap_or("Stremio")
    };

    parsed
        .streams
        .into_iter()
        .filter_map(|s| parse_stream_item(addon_label, s, season, episode))
        .collect()
}

pub async fn search_streams(
    addons: &[StremioAddonConfig],
    media_type: &str,
    imdb_id: Option<&str>,
    tmdb_id: i64,
    season: Option<i32>,
    episode: Option<i32>,
) -> Vec<UnifiedTorrentOption> {
    let enabled: Vec<StremioAddonConfig> = addons
        .iter()
        .filter(|a| a.enabled && !a.manifest_url.trim().is_empty())
        .cloned()
        .collect();
    if enabled.is_empty() {
        return vec![];
    }

    let mut set = tokio::task::JoinSet::new();
    let mt = media_type.to_string();
    let imdb_owned = imdb_id.map(|s| s.to_string());
    for addon in enabled {
        let mt_c = mt.clone();
        let imdb_c = imdb_owned.clone();
        set.spawn(async move {
            search_single_addon(addon, &mt_c, imdb_c.as_deref(), tmdb_id, season, episode).await
        });
    }

    let mut out = Vec::new();
    while let Some(res) = set.join_next().await {
        if let Ok(mut items) = res {
            out.append(&mut items);
        }
    }
    out
}

/// Probes all enabled Stremio add-ons concurrently and returns `true` as soon
/// as the first add-on yields at least one stream passing `predicate`,
/// aborting slower add-ons immediately.
pub async fn has_any_matching_stream<F>(
    addons: &[StremioAddonConfig],
    media_type: &str,
    imdb_id: Option<&str>,
    tmdb_id: i64,
    season: Option<i32>,
    episode: Option<i32>,
    predicate: F,
) -> bool
where
    F: Fn(&UnifiedTorrentOption) -> bool,
{
    let enabled: Vec<StremioAddonConfig> = addons
        .iter()
        .filter(|a| a.enabled && !a.manifest_url.trim().is_empty())
        .cloned()
        .collect();
    if enabled.is_empty() {
        return false;
    }

    let mut set = tokio::task::JoinSet::new();
    let mt = media_type.to_string();
    let imdb_owned = imdb_id.map(|s| s.to_string());
    for addon in enabled {
        let mt_c = mt.clone();
        let imdb_c = imdb_owned.clone();
        set.spawn(async move {
            search_single_addon(addon, &mt_c, imdb_c.as_deref(), tmdb_id, season, episode).await
        });
    }

    while let Some(res) = set.join_next().await {
        if let Ok(items) = res {
            if items.iter().any(&predicate) {
                set.abort_all();
                return true;
            }
        }
    }
    false
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_torrent_and_direct_streams() {
        let json = r#"{
            "streams": [
                {
                    "name": "Torrentio\n1080p",
                    "title": "Al.Asleyeen.2017.1080p.WEB-DL\n👤 24 💾 1.85 GB",
                    "infoHash": "ABCDEF1234567890ABCDEF1234567890ABCDEF12",
                    "sources": ["tracker:udp://tracker.opentrackr.org:1337/announce"]
                },
                {
                    "name": "ArabAddon 720p",
                    "title": "الأصليين (2017) - Server 1",
                    "url": "https://cdn.example.com/video/master.m3u8",
                    "behaviorHints": {
                        "proxyHeaders": {
                            "request": {
                                "Referer": "https://arab.example.com/"
                            }
                        }
                    }
                }
            ]
        }"#;
        let parsed: StremioStreamResponse = serde_json::from_str(json).unwrap();
        let items: Vec<UnifiedTorrentOption> = parsed
            .streams
            .into_iter()
            .filter_map(|s| parse_stream_item("TestAddon", s, None, None))
            .collect();
        assert_eq!(items.len(), 2);

        assert_eq!(items[0].source, "stremio:TestAddon");
        assert_eq!(items[0].quality, "1080p");
        assert_eq!(items[0].size, "1.85 GB");
        assert_eq!(items[0].seeds, 24);
        assert!(items[0].magnet.starts_with("magnet:?xt=urn:btih:abcdef"));
        assert!(items[0].direct_url.is_none());

        assert_eq!(items[1].source, "stremio:TestAddon");
        assert_eq!(items[1].quality, "720p");
        assert_eq!(items[1].torrent_type, "HLS");
        assert_eq!(
            items[1].direct_url.as_deref(),
            Some("https://cdn.example.com/video/master.m3u8")
        );
        assert_eq!(
            items[1]
                .headers
                .as_ref()
                .and_then(|h| h.get("Referer"))
                .map(|s| s.as_str()),
            Some("https://arab.example.com/")
        );
    }
}
