use std::path::{Path, PathBuf};

use super::{MAX_CHUNK, MIN_CHUNK, MIN_CHUNKED_TOTAL};

// ---------------------------------------------------------------------------
// Chunk planning
// ---------------------------------------------------------------------------

/// Returns `(chunk_size, layout)` where layout is `(start, len)` pairs.
/// `len == 0` means "unknown length" (single-stream with no Content-Length).
pub fn plan_chunks(total: u64, ranged: bool, workers: usize) -> (u64, Vec<(u64, u64)>) {
    let workers = workers.max(1);
    if !ranged || total < MIN_CHUNKED_TOTAL {
        return (0, vec![(0, total)]);
    }
    let target_chunks = (workers * 2) as u64;
    let raw = total.div_ceil(target_chunks);
    let align = 256 * 1024u64;
    let mut chunk_size = raw.div_ceil(align) * align;
    chunk_size = chunk_size.clamp(MIN_CHUNK, MAX_CHUNK);
    let mut layout = Vec::new();
    let mut start = 0u64;
    while start < total {
        let len = chunk_size.min(total - start);
        layout.push((start, len));
        start += len;
    }
    (chunk_size, layout)
}

/// Whether a URL points at an HLS playlist (`.m3u8`), tolerating
/// percent-encoded characters such as `%2E` (`.` in a proxied target URL).
pub fn looks_like_hls_url(raw: &str) -> bool {
    let lower = raw.to_ascii_lowercase();
    if lower.contains(".m3u8") {
        return true;
    }
    lower.replace("%2e", ".").contains(".m3u8")
}

pub fn canonical_url(raw: &str) -> String {
    let trimmed = raw.trim();
    let Ok(url) = reqwest::Url::parse(trimmed) else {
        return trimmed.to_ascii_lowercase();
    };
    let scheme = url.scheme().to_ascii_lowercase();
    let host = url.host_str().unwrap_or("").to_ascii_lowercase();
    let port = match (scheme.as_str(), url.port()) {
        ("http", Some(80)) | ("https", Some(443)) | (_, None) => String::new(),
        (_, Some(p)) => format!(":{}", p),
    };
    let path = url.path().to_string();
    let mut params: Vec<(String, String)> = url
        .query_pairs()
        .filter(|(k, _)| {
            let kl = k.to_ascii_lowercase();
            !(kl.starts_with("utm_")
                || kl == "fbclid"
                || kl == "gclid"
                || kl == "ref"
                || kl == "spm")
        })
        .map(|(k, v)| (k.to_string(), v.to_string()))
        .collect();
    params.sort();
    let query = params
        .iter()
        .map(|(k, v)| format!("{}={}", k, v))
        .collect::<Vec<_>>()
        .join("&");
    format!(
        "{}://{}{}{}{}",
        scheme,
        host,
        port,
        path,
        if query.is_empty() {
            String::new()
        } else {
            format!("?{}", query)
        }
    )
}

pub fn sanitize_file_name(raw: &str) -> String {
    let cleaned: String = raw
        .chars()
        .map(|c| match c {
            '<' | '>' | ':' | '"' | '/' | '\\' | '|' | '?' | '*' => '_',
            _ => c,
        })
        .collect();
    let trimmed = cleaned.trim();
    if trimmed.is_empty() {
        "video".to_string()
    } else {
        trimmed.to_string()
    }
}

/// Decodes `%XX` escapes in a URL path segment (`+` stays literal, as it
/// should in a path).
fn percent_decode_segment(raw: &str) -> String {
    let bytes = raw.as_bytes();
    let mut out: Vec<u8> = Vec::with_capacity(bytes.len());
    let mut i = 0;
    while i < bytes.len() {
        if bytes[i] == b'%' && i + 2 < bytes.len() {
            let hi = (bytes[i + 1] as char).to_digit(16);
            let lo = (bytes[i + 2] as char).to_digit(16);
            if let (Some(h), Some(l)) = (hi, lo) {
                out.push((h * 16 + l) as u8);
                i += 3;
                continue;
            }
        }
        out.push(bytes[i]);
        i += 1;
    }
    String::from_utf8_lossy(&out).into_owned()
}

/// Splits `name.ext` into (`name`, `ext` without the dot; `ext` is empty when
/// there is no extension).
pub(super) fn split_file_name(name: &str) -> (&str, &str) {
    match name.rfind('.') {
        Some(i) if i > 0 && i + 1 < name.len() => (&name[..i], &name[i + 1..]),
        _ => (name, ""),
    }
}

/// The source file's own name from a direct URL (last path segment, percent
/// decoded and sanitized), so downloads keep the original file name instead of
/// being renamed to the title. HLS playlists get a `.mp4` name (the final
/// container may still become `.ts`). Returns `None` when the URL has no
/// usable file name, so the caller can fall back to the title.
pub(super) fn original_file_name(raw_url: &str) -> Option<String> {
    let parsed = reqwest::Url::parse(raw_url.trim()).ok()?;
    // The last segment must itself be the file name — a trailing slash means
    // a directory, not a file.
    let seg = parsed.path_segments()?.next_back()?;
    if seg.is_empty() {
        return None;
    }
    let decoded = percent_decode_segment(seg);
    let cleaned = sanitize_file_name(decoded.trim());
    if cleaned == "video" && decoded.trim().is_empty() {
        return None;
    }
    let lower = cleaned.to_ascii_lowercase();
    if lower.ends_with(".m3u8") {
        let stem = cleaned[..cleaned.len() - 5].trim_end_matches('.').trim();
        if stem.is_empty() {
            return None;
        }
        return Some(format!("{}.mp4", stem));
    }
    if !cleaned.contains('.') || cleaned.ends_with('.') {
        let stem = cleaned.trim_end_matches('.').trim();
        if stem.is_empty() {
            return None;
        }
        return Some(format!("{}.mp4", stem));
    }
    Some(cleaned)
}

pub(super) fn same_path(a: &Path, b: &Path) -> bool {
    let norm = |p: &Path| {
        p.to_string_lossy()
            .replace('/', "\\")
            .trim_end_matches('\\')
            .to_ascii_lowercase()
    };
    norm(a) == norm(b)
}

pub(super) fn now_unix_ms() -> u64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0)
}

pub(super) fn now_unix() -> i64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_secs() as i64)
        .unwrap_or(0)
}

pub(super) fn part_path_for(out: &Path) -> PathBuf {
    let mut s = out.as_os_str().to_os_string();
    s.push(".part");
    PathBuf::from(s)
}

pub(super) fn state_path_for(out: &Path) -> PathBuf {
    let mut s = out.as_os_str().to_os_string();
    s.push(".part.json");
    PathBuf::from(s)
}

pub(super) fn segments_dir_for(out: &Path) -> PathBuf {
    let mut s = out.as_os_str().to_os_string();
    s.push(".part.segs");
    PathBuf::from(s)
}


pub(super) fn seg_path(out: &Path, idx: usize) -> PathBuf {
    segments_dir_for(out).join(format!("seg-{}", idx))
}

pub(super) fn init_seg_path(out: &Path) -> PathBuf {
    segments_dir_for(out).join("init")
}
