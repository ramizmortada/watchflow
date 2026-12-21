use crate::models::{TorrentFilePreview, TorrentMetadataPreview, YtsMovie, YtsTorrentVariant};
use serde::Deserialize;
use std::collections::BTreeMap;

const TRACKERS: &[&str] = &[
    "udp://open.demonii.com:1337/announce",
    "udp://tracker.openbittorrent.com:80",
    "udp://tracker.coppersurfer.tk:6969",
    "udp://glotorrents.pw:6969/announce",
    "udp://tracker.opentrackr.org:1337/announce",
    "udp://torrent.gresille.org:80/announce",
    "udp://p4p.arenabg.com:1337",
    "udp://tracker.leechers-paradise.org:6969",
];

#[derive(Deserialize)]
struct YtsListResponse {
    status: String,
    #[serde(default)]
    status_message: String,
    data: Option<YtsListData>,
}

#[derive(Deserialize)]
struct YtsListData {
    #[serde(default)]
    movies: Vec<YtsRawMovie>,
}

#[derive(Deserialize)]
struct YtsRawMovie {
    id: i64,
    #[serde(default)]
    imdb_code: String,
    #[serde(default)]
    title: String,
    #[serde(default)]
    year: i32,
    #[serde(default)]
    rating: f64,
    #[serde(default)]
    runtime: i32,
    #[serde(default)]
    genres: Vec<String>,
    #[serde(default)]
    summary: String,
    #[serde(default)]
    medium_cover_image: String,
    #[serde(default)]
    torrents: Vec<YtsRawTorrent>,
}

#[derive(Deserialize)]
struct YtsRawTorrent {
    hash: String,
    #[serde(default)]
    url: String,
    #[serde(default)]
    quality: String,
    #[serde(rename = "type", default)]
    torrent_type: String,
    #[serde(default)]
    size: String,
    #[serde(default)]
    video_codec: String,
    #[serde(default)]
    bit_depth: String,
    #[serde(default)]
    audio_channels: String,
    #[serde(default)]
    seeds: i64,
    #[serde(default)]
    peers: i64,
}

fn encode_uri_component(s: &str) -> String {
    let mut out = String::with_capacity(s.len());
    for b in s.bytes() {
        match b {
            b'A'..=b'Z' | b'a'..=b'z' | b'0'..=b'9' | b'-' | b'_' | b'.' | b'~' => {
                out.push(b as char);
            }
            b' ' => out.push_str("%20"),
            _ => out.push_str(&format!("%{:02X}", b)),
        }
    }
    out
}

fn build_magnet(
    hash: &str,
    title: &str,
    year: i32,
    quality: &str,
    torrent_type: &str,
    video_codec: &str,
    bit_depth: &str,
    audio_channels: &str,
) -> String {
    let mut name = format!("{} ({})", title, year);
    for tag in [quality, torrent_type, video_codec] {
        let trimmed = tag.trim();
        if !trimmed.is_empty() {
            name.push_str(&format!(" [{}]", trimmed));
        }
    }
    let bd = bit_depth.trim();
    if !bd.is_empty() && bd != "0" {
        let label = if bd.to_lowercase().ends_with("bit") {
            bd.to_string()
        } else {
            format!("{}bit", bd)
        };
        name.push_str(&format!(" [{}]", label));
    }
    let ac = audio_channels.trim();
    if !ac.is_empty() {
        name.push_str(&format!(" [{}]", ac));
    }
    let dn = encode_uri_component(&name);
    let mut magnet = format!("magnet:?xt=urn:btih:{}&dn={}", hash, dn);
    for tr in TRACKERS {
        magnet.push_str("&tr=");
        magnet.push_str(&encode_uri_component(tr));
    }
    magnet
}

fn is_imdb_id(q: &str) -> bool {
    let q = q.trim();
    q.len() > 2 && q.starts_with("tt") && q[2..].bytes().all(|b| b.is_ascii_digit())
}

fn relevance_score(title: &str, query: &str, max_seeds: i64) -> (i32, i64) {
    let t = title.to_lowercase();
    let q = query.trim().to_lowercase();
    if q.is_empty() {
        return (0, max_seeds);
    }
    let tier = if t == q {
        4
    } else if t.starts_with(&q) {
        3
    } else {
        let words: Vec<&str> = q.split_whitespace().collect();
        if !words.is_empty() && words.iter().all(|w| t.contains(w)) {
            2
        } else if t.contains(&q) {
            1
        } else {
            0
        }
    };
    (tier, max_seeds)
}

const DEFAULT_YTS_MIRRORS: &[&str] = &[
    "https://yts.pw",
    "https://yts.mx",
    "https://yts.lt",
    "https://yts.am",
];

pub async fn search_movies(
    base_url: &str,
    query: &str,
    genre: Option<&str>,
    sort_by: Option<&str>,
    limit: Option<u32>,
) -> Result<Vec<YtsMovie>, String> {
    let mirrors = crate::build_mirror_candidates(base_url, DEFAULT_YTS_MIRRORS);
    let mut last_err = String::new();

    for mirror in &mirrors {
        match search_movies_on_mirror(mirror, query, genre, sort_by, limit).await {
            Ok(movies) => return Ok(movies),
            Err(err) => last_err = err,
        }
    }

    Err(if last_err.is_empty() {
        "YTS search failed across all mirrors".to_string()
    } else {
        last_err
    })
}

async fn search_movies_on_mirror(
    base: &str,
    query: &str,
    genre: Option<&str>,
    sort_by: Option<&str>,
    limit: Option<u32>,
) -> Result<Vec<YtsMovie>, String> {
    let client = crate::shared_http_client();

    let limit_str = limit.unwrap_or(30).min(50).to_string();
    let endpoint = format!("{}/api/v2/list_movies.json", base);

    let q = query.trim();
    let sort_param = match sort_by.unwrap_or("relevance") {
        "seeds" => "seeds",
        "year" => "year",
        "rating" => "rating",
        "date_added" => "date_added",
        // For relevance: ask YTS for download_count so popular exact matches appear in the top 50, then re-rank by title match
        _ => {
            if q.is_empty() {
                "seeds"
            } else {
                "download_count"
            }
        }
    };

    let mut req = client
        .get(&endpoint)
        .query(&[("limit", limit_str.as_str()), ("sort_by", sort_param)]);

    if !q.is_empty() {
        req = req.query(&[("query_term", q)]);
    }
    if let Some(g) = genre {
        let gt = g.trim();
        if !gt.is_empty() && gt != "all" {
            req = req.query(&[("genre", gt)]);
        }
    }

    let resp = req
        .send()
        .await
        .map_err(|e| format!("YTS request failed ({}): {}", base, e))?;

    if !resp.status().is_success() {
        return Err(format!("YTS returned status {}", resp.status()));
    }

    let parsed: YtsListResponse = resp
        .json()
        .await
        .map_err(|e| format!("Failed to parse YTS response: {}", e))?;

    if parsed.status != "ok" {
        return Err(format!("YTS error: {}", parsed.status_message));
    }

    let mut movies: Vec<YtsMovie> = parsed
        .data
        .map(|d| d.movies)
        .unwrap_or_default()
        .into_iter()
        .map(|m| {
            let torrents = m
                .torrents
                .into_iter()
                .map(|t| YtsTorrentVariant {
                    magnet: build_magnet(
                        &t.hash,
                        &m.title,
                        m.year,
                        &t.quality,
                        &t.torrent_type,
                        &t.video_codec,
                        &t.bit_depth,
                        &t.audio_channels,
                    ),
                    torrent_url: t.url,
                    hash: t.hash,
                    quality: t.quality,
                    torrent_type: t.torrent_type,
                    size: t.size,
                    seeds: t.seeds,
                    peers: t.peers,
                })
                .collect();

            YtsMovie {
                id: m.id,
                imdb_code: m.imdb_code,
                title: m.title,
                year: m.year,
                rating: m.rating,
                runtime: m.runtime,
                genres: m.genres,
                summary: m.summary,
                poster_url: m.medium_cover_image,
                torrents,
            }
        })
        .collect();

    if !q.is_empty() && !is_imdb_id(q) && sort_by.unwrap_or("relevance") == "relevance" {
        movies.sort_by(|a, b| {
            let a_seeds = a.torrents.iter().map(|t| t.seeds).max().unwrap_or(0);
            let b_seeds = b.torrents.iter().map(|t| t.seeds).max().unwrap_or(0);
            relevance_score(&b.title, q, b_seeds).cmp(&relevance_score(&a.title, q, a_seeds))
        });
    }

    Ok(movies)
}

enum BVal<'a> {
    Int(i64),
    Bytes(&'a [u8]),
    List(Vec<BVal<'a>>),
    Dict(BTreeMap<&'a [u8], BVal<'a>>),
}

fn parse_bencode<'a>(data: &'a [u8], pos: &mut usize) -> Result<BVal<'a>, String> {
    if *pos >= data.len() {
        return Err("Unexpected end of torrent data".to_string());
    }
    match data[*pos] {
        b'i' => {
            *pos += 1;
            let end = data[*pos..]
                .iter()
                .position(|&b| b == b'e')
                .ok_or_else(|| "Invalid bencode integer".to_string())?;
            let s = std::str::from_utf8(&data[*pos..*pos + end])
                .map_err(|_| "Invalid UTF-8 in integer".to_string())?;
            let n = s
                .parse::<i64>()
                .map_err(|_| "Invalid integer value".to_string())?;
            *pos += end + 1;
            Ok(BVal::Int(n))
        }
        b'l' => {
            *pos += 1;
            let mut list = Vec::new();
            while *pos < data.len() && data[*pos] != b'e' {
                list.push(parse_bencode(data, pos)?);
            }
            if *pos >= data.len() {
                return Err("Unterminated bencode list".to_string());
            }
            *pos += 1;
            Ok(BVal::List(list))
        }
        b'd' => {
            *pos += 1;
            let mut dict = BTreeMap::new();
            while *pos < data.len() && data[*pos] != b'e' {
                let k = match parse_bencode(data, pos)? {
                    BVal::Bytes(b) => b,
                    _ => return Err("Dictionary key must be bytes".to_string()),
                };
                let v = parse_bencode(data, pos)?;
                dict.insert(k, v);
            }
            if *pos >= data.len() {
                return Err("Unterminated bencode dict".to_string());
            }
            *pos += 1;
            Ok(BVal::Dict(dict))
        }
        b'0'..=b'9' => {
            let colon = data[*pos..]
                .iter()
                .position(|&b| b == b':')
                .ok_or_else(|| "Invalid bencode string length".to_string())?;
            let len_str = std::str::from_utf8(&data[*pos..*pos + colon])
                .map_err(|_| "Invalid string length".to_string())?;
            let len = len_str
                .parse::<usize>()
                .map_err(|_| "Invalid string length number".to_string())?;
            *pos += colon + 1;
            if *pos + len > data.len() {
                return Err("Bencode string out of bounds".to_string());
            }
            let slice = &data[*pos..*pos + len];
            *pos += len;
            Ok(BVal::Bytes(slice))
        }
        other => Err(format!("Unexpected bencode byte: {}", other)),
    }
}

pub async fn download_torrent_bytes(torrent_url: &str) -> Result<Vec<u8>, String> {
    let url = torrent_url.trim();
    if url.is_empty() {
        return Err("Empty torrent URL".to_string());
    }
    let client = crate::shared_http_client();

    let resp = client
        .get(url)
        .send()
        .await
        .map_err(|e| format!("Failed to fetch .torrent file: {}", e))?;

    if !resp.status().is_success() {
        return Err(format!(".torrent download returned status {}", resp.status()));
    }

    let bytes = resp
        .bytes()
        .await
        .map_err(|e| format!("Failed to read .torrent bytes: {}", e))?;
    Ok(bytes.to_vec())
}

pub async fn preview_torrent(torrent_url: &str) -> Result<TorrentMetadataPreview, String> {
    let bytes = if torrent_url.starts_with("http://") || torrent_url.starts_with("https://") {
        download_torrent_bytes(torrent_url).await?
    } else {
        std::fs::read(torrent_url)
            .map_err(|e| format!("Failed to read .torrent file: {}", e))?
    };
    let mut pos = 0;
    let root = match parse_bencode(&bytes, &mut pos)? {
        BVal::Dict(d) => d,
        _ => return Err("Invalid .torrent root structure".to_string()),
    };

    let info = match root.get(b"info".as_slice()) {
        Some(BVal::Dict(d)) => d,
        _ => return Err("Missing info dictionary in .torrent".to_string()),
    };

    let name = match info.get(b"name".as_slice()) {
        Some(BVal::Bytes(b)) => String::from_utf8_lossy(b).to_string(),
        _ => "Unknown".to_string(),
    };

    let mut files = Vec::new();
    let mut total_size: i64 = 0;

    if let Some(BVal::List(file_list)) = info.get(b"files".as_slice()) {
        for entry in file_list {
            if let BVal::Dict(fd) = entry {
                let size = match fd.get(b"length".as_slice()) {
                    Some(BVal::Int(n)) => *n,
                    _ => 0,
                };
                let path = match fd.get(b"path".as_slice()) {
                    Some(BVal::List(parts)) => parts
                        .iter()
                        .filter_map(|p| match p {
                            BVal::Bytes(b) => Some(String::from_utf8_lossy(b).to_string()),
                            _ => None,
                        })
                        .collect::<Vec<_>>()
                        .join("/"),
                    _ => String::new(),
                };
                if !path.is_empty() {
                    total_size += size;
                    files.push(TorrentFilePreview { path, size });
                }
            }
        }
    } else if let Some(BVal::Int(len)) = info.get(b"length".as_slice()) {
        total_size = *len;
        files.push(TorrentFilePreview {
            path: name.clone(),
            size: *len,
        });
    }

    Ok(TorrentMetadataPreview {
        name,
        total_size,
        files,
    })
}
