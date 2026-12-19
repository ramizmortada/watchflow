use crate::models::{AppSettings, UnifiedTorrentOption};
use std::time::Duration;

fn build_client() -> Result<reqwest::Client, String> {
    reqwest::Client::builder()
        .connect_timeout(Duration::from_secs(6))
        .timeout(Duration::from_secs(20))
        .build()
        .map_err(|e| format!("Failed to build HTTP client: {}", e))
}

fn decode_xml_entities(input: &str) -> String {
    input
        .replace("&amp;", "&")
        .replace("&lt;", "<")
        .replace("&gt;", ">")
        .replace("&quot;", "\"")
        .replace("&apos;", "'")
        .replace("&#39;", "'")
}

fn strip_cdata(input: &str) -> &str {
    let trimmed = input.trim();
    if let Some(rest) = trimmed.strip_prefix("<![CDATA[") {
        if let Some(inner) = rest.strip_suffix("]]>") {
            return inner;
        }
    }
    trimmed
}

fn extract_tag_value(block: &str, tag: &str) -> Option<String> {
    let open_prefix = format!("<{}", tag);
    let close_tag = format!("</{}>", tag);
    let start = block.find(&open_prefix)?;
    let after_prefix = &block[start + open_prefix.len()..];
    // Ensure tag name boundary (space, '>' or '/')
    let first = after_prefix.chars().next()?;
    if first != '>' && !first.is_whitespace() {
        return None;
    }
    let gt_rel = after_prefix.find('>')?;
    let content_start = start + open_prefix.len() + gt_rel + 1;
    let end_rel = block[content_start..].find(&close_tag)?;
    let raw = strip_cdata(&block[content_start..content_start + end_rel]);
    let decoded = decode_xml_entities(raw).trim().to_string();
    if decoded.is_empty() {
        None
    } else {
        Some(decoded)
    }
}

fn extract_attr(tag_str: &str, attr_name: &str) -> Option<String> {
    for quote in ['"', '\''] {
        let needle = format!("{}={}", attr_name, quote);
        if let Some(idx) = tag_str.find(&needle) {
            let val_start = idx + needle.len();
            if let Some(end_rel) = tag_str[val_start..].find(quote) {
                return Some(decode_xml_entities(&tag_str[val_start..val_start + end_rel]));
            }
        }
    }
    None
}

fn extract_torznab_attrs(block: &str) -> Vec<(String, String)> {
    let mut attrs = Vec::new();
    let mut pos = 0;
    while let Some(rel) = block[pos..].find("<torznab:attr") {
        let start = pos + rel;
        let Some(end_rel) = block[start..].find('>') else {
            break;
        };
        let tag_slice = &block[start..start + end_rel + 1];
        if let (Some(name), Some(val)) = (extract_attr(tag_slice, "name"), extract_attr(tag_slice, "value")) {
            attrs.push((name.to_lowercase(), val));
        }
        pos = start + end_rel + 1;
    }
    attrs
}

fn extract_enclosure(block: &str) -> (Option<String>, Option<u64>) {
    let Some(start) = block.find("<enclosure") else {
        return (None, None);
    };
    let Some(end_rel) = block[start..].find('>') else {
        return (None, None);
    };
    let tag = &block[start..start + end_rel + 1];
    let url = extract_attr(tag, "url");
    let length = extract_attr(tag, "length").and_then(|s| s.parse::<u64>().ok());
    (url, length)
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

fn extract_magnet_btih(magnet: &str) -> Option<String> {
    let lower = magnet.to_lowercase();
    let idx = lower.find("xt=urn:btih:")?;
    let rest = &lower[idx + "xt=urn:btih:".len()..];
    let hash: String = rest.chars().take_while(|c| *c != '&').collect();
    if hash.len() >= 32 {
        Some(hash)
    } else {
        None
    }
}

pub async fn test_connection(settings: &AppSettings) -> Result<String, String> {
    let base = settings.torznab_url.trim().trim_end_matches('/');
    if base.is_empty() {
        return Err("Torznab URL is empty.".to_string());
    }
    let client = build_client()?;
    let resp = client
        .get(base)
        .query(&[("t", "caps"), ("apikey", settings.torznab_api_key.trim())])
        .send()
        .await
        .map_err(|e| format!("Torznab request failed: {}", e))?;

    if !resp.status().is_success() {
        return Err(format!("Torznab returned HTTP {}", resp.status()));
    }
    let text = resp.text().await.unwrap_or_default();
    if text.contains("<error") {
        return Err("Torznab rejected the request (check your API key).".to_string());
    }
    if text.contains("<caps") || text.contains("<searching") {
        Ok("Connected to Torznab indexer".to_string())
    } else {
        Err("Endpoint responded, but did not return valid Torznab capabilities XML.".to_string())
    }
}

pub async fn search(
    settings: &AppSettings,
    query: &str,
    media_type: &str,
) -> Result<Vec<UnifiedTorrentOption>, String> {
    let base = settings.torznab_url.trim().trim_end_matches('/');
    if base.is_empty() {
        return Ok(Vec::new());
    }
    let client = build_client()?;
    let t_mode = if media_type == "tv" { "tvsearch" } else { "movie" };
    let resp = client
        .get(base)
        .query(&[
            ("t", t_mode),
            ("q", query),
            ("apikey", settings.torznab_api_key.trim()),
        ])
        .send()
        .await
        .map_err(|e| format!("Torznab search failed: {}", e))?;

    if !resp.status().is_success() {
        return Err(format!("Torznab returned HTTP {}", resp.status()));
    }
    let xml = resp.text().await.map_err(|e| e.to_string())?;
    let mut out = Vec::new();
    let mut pos = 0;

    while let Some(rel) = xml[pos..].find("<item>") {
        let start = pos + rel;
        let Some(end_rel) = xml[start..].find("</item>") else {
            break;
        };
        let item_block = &xml[start..start + end_rel + "</item>".len()];
        pos = start + end_rel + "</item>".len();

        let Some(title) = extract_tag_value(item_block, "title") else {
            continue;
        };
        let (enc_url, enc_len) = extract_enclosure(item_block);
        let link = extract_tag_value(item_block, "link");
        let size_tag = extract_tag_value(item_block, "size").and_then(|s| s.parse::<u64>().ok());

        let attrs = extract_torznab_attrs(item_block);
        let mut magnet = String::new();
        let mut infohash = String::new();
        let mut seeds: i64 = 0;
        let mut peers: i64 = 0;
        let mut attr_size: Option<u64> = None;

        for (k, v) in attrs {
            match k.as_str() {
                "magneturl" if magnet.is_empty() => magnet = v,
                "infohash" if infohash.is_empty() => infohash = v.to_lowercase(),
                "seeders" => seeds = v.parse::<i64>().unwrap_or(seeds),
                "peers" => peers = v.parse::<i64>().unwrap_or(peers),
                "size" => attr_size = v.parse::<u64>().ok().or(attr_size),
                _ => {}
            }
        }

        let mut torrent_url: Option<String> = None;
        for candidate in [enc_url, link].into_iter().flatten() {
            if candidate.to_lowercase().starts_with("magnet:?") {
                if magnet.is_empty() {
                    magnet = candidate;
                }
            } else if torrent_url.is_none() && candidate.starts_with("http") {
                torrent_url = Some(candidate);
            }
        }

        if infohash.is_empty() && !magnet.is_empty() {
            infohash = extract_magnet_btih(&magnet).unwrap_or_default();
        }
        if magnet.is_empty() && !infohash.is_empty() {
            magnet = format!("magnet:?xt=urn:btih:{}", infohash);
        }
        if magnet.is_empty() && torrent_url.is_none() {
            continue;
        }

        let total_bytes = attr_size.or(size_tag).or(enc_len).unwrap_or(0);
        out.push(UnifiedTorrentOption {
            quality: detect_quality(&title),
            torrent_type: detect_torrent_type(&title),
            size: format_size_bytes(total_bytes),
            title,
            seeds,
            peers,
            magnet,
            torrent_url,
            hash: infohash,
            season: None,
            episode: None,
            source: "torznab".to_string(),
        });
    }

    Ok(out)
}
