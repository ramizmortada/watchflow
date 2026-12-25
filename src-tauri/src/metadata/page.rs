//! Read basic metadata from a public web page for the custom-title dialog.
//!
//! Preview only: this module never writes to the database and never downloads
//! images. It supports YouTube links (oEmbed + page regex) and generic pages
//! (`og:*` / `<meta name="description">` / `<title>` / JSON-LD).

use crate::models::UrlMetadata;
use regex::Regex;
use serde::Deserialize;
use std::collections::HashMap;
use std::sync::LazyLock;
use std::time::Duration;

const MAX_BYTES: usize = 2 * 1024 * 1024;
const TIMEOUT_SECS: u64 = 10;
const MAX_REDIRECTS: usize = 4;
const MIN_RELEASE_YEAR: i32 = 1870;
const MAX_RELEASE_YEAR: i32 = 2200;
const BROWSER_UA: &str = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0 Safari/537.36";

static PAGE_CLIENT: LazyLock<reqwest::Client> = LazyLock::new(|| {
    reqwest::Client::builder()
        .connect_timeout(Duration::from_secs(5))
        .timeout(Duration::from_secs(TIMEOUT_SECS))
        .redirect(reqwest::redirect::Policy::limited(MAX_REDIRECTS))
        .build()
        .expect("failed to build page metadata client")
});

/// Same client without automatic redirects, used for Letterboxd links so each
/// hop can be rewritten to the public film page (see `canonical_letterboxd_film_url`).
static PAGE_CLIENT_NO_REDIRECT: LazyLock<reqwest::Client> = LazyLock::new(|| {
    reqwest::Client::builder()
        .connect_timeout(Duration::from_secs(5))
        .timeout(Duration::from_secs(TIMEOUT_SECS))
        .redirect(reqwest::redirect::Policy::none())
        .build()
        .expect("failed to build page metadata client")
});

/// Fetch metadata for a public http(s) URL. Returns only what was found.
pub async fn fetch_url_metadata(raw_url: &str) -> Result<UrlMetadata, String> {
    let url = parse_http_url(raw_url)?;
    let host = normalized_host(&url);
    if is_youtube_host(&host) {
        fetch_youtube(&url).await
    } else {
        fetch_generic(&url, &host).await
    }
}

// ----- URL helpers ---------------------------------------------------------

fn parse_http_url(raw: &str) -> Result<reqwest::Url, String> {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return Err("Paste a link first.".to_string());
    }
    let url = reqwest::Url::parse(trimmed)
        .map_err(|_| "That doesn't look like a valid link.".to_string())?;
    match url.scheme() {
        "http" | "https" => {}
        _ => return Err("Only http and https links are supported.".to_string()),
    }
    if url.host_str().map(|h| h.trim().is_empty()).unwrap_or(true) {
        return Err("That link is missing a host.".to_string());
    }
    Ok(url)
}

fn normalized_host(url: &reqwest::Url) -> String {
    url.host_str()
        .unwrap_or("")
        .trim()
        .trim_end_matches('.')
        .to_ascii_lowercase()
}

fn is_youtube_host(host: &str) -> bool {
    matches!(
        host,
        "youtube.com" | "www.youtube.com" | "m.youtube.com" | "youtu.be"
    )
}

fn is_letterboxd_host(host: &str) -> bool {
    matches!(
        host,
        "letterboxd.com" | "www.letterboxd.com" | "boxd.it" | "www.boxd.it"
    )
}

/// Public film page for a Letterboxd film page, member diary/review entry
/// (`/<member>/film/<slug>/...`) or other film sub-page link. Diary and
/// review links often hit a login/Cloudflare check, while the film page
/// carries the poster, director and description.
fn canonical_letterboxd_film_url(url: &reqwest::Url) -> Option<reqwest::Url> {
    let host = normalized_host(url);
    if host != "letterboxd.com" && host != "www.letterboxd.com" {
        return None;
    }
    let segments: Vec<&str> = url
        .path()
        .split('/')
        .filter(|s| !s.is_empty())
        .collect();
    let slug = match segments.as_slice() {
        ["film", slug, ..] => *slug,
        [_, "film", slug, ..] => *slug,
        _ => return None,
    };
    if slug.is_empty() {
        return None;
    }
    reqwest::Url::parse(&format!("https://letterboxd.com/film/{}/", slug)).ok()
}

fn display_host(host: &str) -> String {
    let trimmed = host.trim().trim_start_matches("www.");
    if trimmed.is_empty() {
        "web".to_string()
    } else {
        trimmed.to_string()
    }
}

/// Resolve a possibly-relative URL against the page and keep only http(s).
fn absolute_http_url(raw: &str, base: &reqwest::Url) -> Option<String> {
    let clean = raw.trim();
    if clean.is_empty() {
        return None;
    }
    let joined = base.join(clean).ok()?;
    match joined.scheme() {
        "http" | "https" => Some(joined.to_string()),
        _ => None,
    }
}

fn youtube_video_id(url: &reqwest::Url) -> Option<String> {
    let host = normalized_host(url);
    if host == "youtu.be" {
        let id = url.path().trim_matches('/').split('/').next().unwrap_or("");
        return valid_video_id(id);
    }
    if let Some((_, v)) = url.query_pairs().find(|(k, _)| k == "v") {
        return valid_video_id(v.trim());
    }
    let segments: Vec<&str> = url
        .path()
        .split('/')
        .filter(|s| !s.is_empty())
        .collect();
    match segments.as_slice() {
        [kind, id, ..] if matches!(*kind, "shorts" | "embed" | "live" | "v") => {
            valid_video_id(id)
        }
        _ => None,
    }
}

fn valid_video_id(raw: &str) -> Option<String> {
    let clean = raw.trim();
    if clean.is_empty()
        || clean.len() > 32
        || !clean
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_')
    {
        return None;
    }
    Some(clean.to_string())
}

// ----- HTTP -----------------------------------------------------------------

async fn read_limited_text(mut resp: reqwest::Response) -> Result<String, String> {
    let mut buf: Vec<u8> = Vec::new();
    while let Some(chunk) = resp
        .chunk()
        .await
        .map_err(|e| format!("Couldn't read that page: {}", e))?
    {
        if buf.len() + chunk.len() > MAX_BYTES {
            return Err("That page is too large to read (over 2 MB).".to_string());
        }
        buf.extend_from_slice(&chunk);
    }
    Ok(String::from_utf8_lossy(&buf).into_owned())
}

async fn send_page(
    client: &reqwest::Client,
    url: &reqwest::Url,
) -> Result<reqwest::Response, String> {
    client
        .get(url.clone())
        .header(reqwest::header::USER_AGENT, BROWSER_UA)
        .header(
            reqwest::header::ACCEPT,
            "text/html,application/xhtml+xml;q=0.9,*/*;q=0.5",
        )
        .header(reqwest::header::ACCEPT_LANGUAGE, "en-US,en;q=0.8")
        .send()
        .await
        .map_err(|e| {
            if e.is_timeout() {
                "That link took too long to respond.".to_string()
            } else {
                format!("Couldn't open that link: {}", e)
            }
        })
}

async fn read_html_response(resp: reqwest::Response) -> Result<String, String> {
    let status = resp.status();
    if !status.is_success() {
        return Err(format!("That link returned HTTP {}.", status.as_u16()));
    }
    if let Some(ct) = resp
        .headers()
        .get(reqwest::header::CONTENT_TYPE)
        .and_then(|v| v.to_str().ok())
    {
        let mime = ct
            .split(';')
            .next()
            .unwrap_or("")
            .trim()
            .to_ascii_lowercase();
        if !mime.is_empty() && mime != "text/html" && mime != "application/xhtml+xml" {
            return Err("That link isn't an HTML page.".to_string());
        }
    }
    if let Some(len) = resp.content_length() {
        if len as usize > MAX_BYTES {
            return Err("That page is too large to read (over 2 MB).".to_string());
        }
    }
    read_limited_text(resp).await
}

async fn fetch_html(url: &reqwest::Url) -> Result<String, String> {
    let resp = send_page(&PAGE_CLIENT, url).await?;
    read_html_response(resp).await
}

/// Fetch a Letterboxd link, following redirects one hop at a time and
/// rewriting short-link targets / diary entry links to the canonical public
/// film page. Returns the HTML and the page URL it was loaded from.
async fn fetch_letterboxd_html(
    url: &reqwest::Url,
) -> Result<(String, reqwest::Url), String> {
    let mut current = canonical_letterboxd_film_url(url).unwrap_or_else(|| url.clone());
    for _ in 0..=MAX_REDIRECTS {
        let resp = send_page(&PAGE_CLIENT_NO_REDIRECT, &current).await?;
        let status = resp.status();
        if status.is_redirection() {
            let location = resp
                .headers()
                .get(reqwest::header::LOCATION)
                .and_then(|v| v.to_str().ok())
                .map(str::trim)
                .filter(|v| !v.is_empty())
                .ok_or_else(|| format!("That link returned HTTP {}.", status.as_u16()))?;
            let next = current
                .join(location)
                .map_err(|_| "That link redirected to an invalid address.".to_string())?;
            if !matches!(next.scheme(), "http" | "https") {
                return Err("Only http and https links are supported.".to_string());
            }
            current = canonical_letterboxd_film_url(&next).unwrap_or(next);
            continue;
        }
        let html = read_html_response(resp).await?;
        return Ok((html, current));
    }
    Err("That link redirected too many times.".to_string())
}

// ----- YouTube --------------------------------------------------------------

async fn fetch_youtube(url: &reqwest::Url) -> Result<UrlMetadata, String> {
    let mut meta = UrlMetadata {
        source: "youtube".to_string(),
        ..Default::default()
    };
    let video_id = youtube_video_id(url);

    if let Some(video_id) = video_id.as_ref() {
        if let Ok(mut endpoint) = reqwest::Url::parse("https://www.youtube.com/oembed") {
            endpoint
                .query_pairs_mut()
                .append_pair(
                    "url",
                    &format!("https://www.youtube.com/watch?v={}", video_id),
                )
                .append_pair("format", "json");
            if let Ok(resp) = PAGE_CLIENT
                .get(endpoint)
                .header(reqwest::header::USER_AGENT, BROWSER_UA)
                .send()
                .await
            {
                if resp.status().is_success() {
                    if let Ok(text) = read_limited_text(resp).await {
                        if let Ok(json) = serde_json::from_str::<serde_json::Value>(&text) {
                            meta.title = json_string(&json, "title");
                            meta.author_name = json_string(&json, "author_name");
                            meta.poster_url = json_string(&json, "thumbnail_url")
                                .and_then(|u| absolute_http_url(&u, url));
                        }
                    }
                }
            }
        }
    }

    // Best effort: the page itself carries the player response with the exact
    // title, description, publish date and length for this video id.
    if let Ok(html) = fetch_html(url).await {
        let player = parse_youtube_player_response(&html, video_id.as_deref());
        let parsed = parse_generic_html(&html, url);
        if meta.title.is_none() {
            meta.title = player.title;
        }
        if meta.title.is_none() {
            meta.title = parsed.title;
        }
        if meta.description.is_none() {
            meta.description = player.description;
        }
        if meta.description.is_none() {
            meta.description = parsed.description;
        }
        if meta.poster_url.is_none() {
            meta.poster_url = parsed.poster_url;
        }
        if meta.author_name.is_none() {
            meta.author_name = parsed.author_name;
        }
        meta.release_date = player
            .release_date
            .or_else(|| extract_youtube_initial_data_date(&html))
            .or_else(|| extract_youtube_date(&html))
            .or(parsed.release_date);
        meta.runtime = player
            .runtime
            .or_else(|| extract_youtube_length_minutes(&html))
            .or(parsed.runtime);
    }

    if meta.is_empty() {
        return Err("Couldn't read any details from that YouTube link.".to_string());
    }
    Ok(meta)
}

impl UrlMetadata {
    fn is_empty(&self) -> bool {
        self.title.is_none()
            && self.description.is_none()
            && self.poster_url.is_none()
            && self.release_date.is_none()
            && self.runtime.is_none()
            && self.author_name.is_none()
    }
}

fn json_string(value: &serde_json::Value, key: &str) -> Option<String> {
    value
        .get(key)
        .and_then(|v| v.as_str())
        .map(|s| collapse_ws(&decode_entities(s)))
        .filter(|s| !s.is_empty())
}

static FOUR_DIGIT_RE: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r"\b(\d{4})\b").expect("valid regex"));

/// True when the text contains a 4-digit year in a plausible release range.
fn has_valid_year(text: &str) -> bool {
    FOUR_DIGIT_RE.find_iter(text).any(|m| {
        m.as_str()
            .parse::<i32>()
            .map(|y| (MIN_RELEASE_YEAR..=MAX_RELEASE_YEAR).contains(&y))
            .unwrap_or(false)
    })
}

/// Clean up a date-ish string and drop it when it has no plausible year.
fn valid_date(raw: Option<String>) -> Option<String> {
    let clean = collapse_ws(&decode_entities(raw.as_deref()?));
    if clean.is_empty() || !has_valid_year(&clean) {
        None
    } else {
        Some(clean)
    }
}

/// Extract a `ytInitialPlayerResponse = {...}` / `ytInitialData = {...}` JSON
/// object embedded in the page. Parsing stops at the end of the first value,
/// ignoring the trailing `;` and rest of the script.
fn extract_assigned_json(html: &str, marker: &str) -> Option<serde_json::Value> {
    let mut search_from = 0;
    while let Some(rel) = html[search_from..].find(marker) {
        let idx = search_from + rel + marker.len();
        search_from = idx;
        let rest = &html[idx..];
        let Some(brace) = rest.find('{') else {
            continue;
        };
        let between = &rest[..brace];
        if between.contains('=')
            && !between.contains('<')
            && !between.contains(';')
            && !between.contains('}')
        {
            let mut de = serde_json::Deserializer::from_str(&rest[brace..]);
            if let Ok(value) = serde_json::Value::deserialize(&mut de) {
                return Some(value);
            }
        }
    }
    None
}

fn json_seconds(value: Option<&serde_json::Value>) -> Option<f64> {
    match value? {
        serde_json::Value::Number(num) => num.as_f64(),
        serde_json::Value::String(raw) => raw.trim().parse::<f64>().ok(),
        _ => None,
    }
}

/// Reads the verified YouTube player response (title, description, publish
/// date, length). Returns nothing when the response belongs to another video.
fn parse_youtube_player_response(html: &str, expected_video_id: Option<&str>) -> UrlMetadata {
    let mut out = UrlMetadata::default();
    let Some(player) = extract_assigned_json(html, "ytInitialPlayerResponse") else {
        return out;
    };
    let details = player.get("videoDetails");
    if let Some(expected) = expected_video_id {
        let actual = details
            .and_then(|d| d.get("videoId"))
            .and_then(|v| v.as_str());
        if actual.is_some_and(|id| id != expected) {
            return out;
        }
    }
    if let Some(details) = details {
        out.title = json_string(details, "title");
        out.description = json_string(details, "shortDescription");
        out.runtime = json_seconds(details.get("lengthSeconds")).and_then(seconds_to_minutes);
    }
    if let Some(micro) = player
        .get("microformat")
        .and_then(|m| m.get("playerMicroformatRenderer"))
    {
        if out.release_date.is_none() {
            out.release_date = valid_date(
                json_string(micro, "publishDate").or_else(|| json_string(micro, "uploadDate")),
            );
        }
        if out.runtime.is_none() {
            out.runtime =
                json_seconds(micro.get("lengthSeconds")).and_then(seconds_to_minutes);
        }
    }
    out
}

static YT_INITIAL_DATE_SIMPLE_RE: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(r#""dateText"\s*:\s*\{\s*"simpleText"\s*:\s*"((?:[^"\\]|\\.)*)""#)
        .expect("valid regex")
});
static YT_INITIAL_DATE_RUNS_RE: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(r#"(?s)"dateText"\s*:\s*\{\s*"runs"\s*:\s*\[(.*?)\]"#).expect("valid regex")
});
static YT_TEXT_RUN_RE: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r#""text"\s*:\s*"((?:[^"\\]|\\.)*)""#).expect("valid regex"));

/// Visible "uploaded on" date from `ytInitialData` (e.g. "Apr 5, 2023").
fn extract_youtube_initial_data_date(html: &str) -> Option<String> {
    if !html.contains("ytInitialData") {
        return None;
    }
    for cap in YT_INITIAL_DATE_SIMPLE_RE.captures_iter(html) {
        let raw = cap.get(1).map(|m| m.as_str()).unwrap_or("");
        if let Some(date) = valid_date(Some(raw.to_string())) {
            return Some(date);
        }
    }
    for cap in YT_INITIAL_DATE_RUNS_RE.captures_iter(html) {
        let block = cap.get(1).map(|m| m.as_str()).unwrap_or("");
        let joined = YT_TEXT_RUN_RE
            .captures_iter(block)
            .filter_map(|c| c.get(1).map(|m| m.as_str()))
            .collect::<Vec<_>>()
            .join(" ");
        if let Some(date) = valid_date(Some(joined)) {
            return Some(date);
        }
    }
    None
}

static YT_DATE_PATTERNS: LazyLock<Vec<Regex>> = LazyLock::new(|| {
    vec![
        Regex::new(r#""datePublished"\s*:\s*"([^"]+)""#).expect("valid regex"),
        Regex::new(r#""publishDate"\s*:\s*"([^"]+)""#).expect("valid regex"),
        Regex::new(r#"(?i)itemprop\s*=\s*"datePublished"[^>]*content\s*=\s*"([^"]+)""#)
            .expect("valid regex"),
        Regex::new(r#"(?i)content\s*=\s*"([^"]+)"[^>]*itemprop\s*=\s*"datePublished""#)
            .expect("valid regex"),
        Regex::new(r#"(?i)<meta[^>]+property\s*=\s*"article:published_time"[^>]*content\s*=\s*"([^"]+)""#)
            .expect("valid regex"),
    ]
});

fn extract_youtube_date(html: &str) -> Option<String> {
    for re in YT_DATE_PATTERNS.iter() {
        if let Some(cap) = re.captures(html) {
            let raw = cap.get(1).map(|m| m.as_str()).unwrap_or("");
            if let Some(date) = valid_date(Some(raw.to_string())) {
                return Some(date);
            }
        }
    }
    None
}

static YT_LENGTH_RE: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r#""lengthSeconds"\s*:\s*"?(\d+)"?"#).expect("valid regex"));

fn extract_youtube_length_minutes(html: &str) -> Option<i32> {
    let cap = YT_LENGTH_RE.captures(html)?;
    let secs: i64 = cap.get(1)?.as_str().parse().ok()?;
    if secs <= 0 {
        return None;
    }
    Some(((secs + 30) / 60).max(1) as i32)
}

// ----- Generic HTML ---------------------------------------------------------

async fn fetch_generic(url: &reqwest::Url, host: &str) -> Result<UrlMetadata, String> {
    let (html, effective_url) = if is_letterboxd_host(host) {
        fetch_letterboxd_html(url).await?
    } else {
        (fetch_html(url).await?, url.clone())
    };
    let mut parsed = parse_generic_html(&html, &effective_url);
    if parsed.title.is_none()
        && parsed.description.is_none()
        && parsed.poster_url.is_none()
        && parsed.release_date.is_none()
        && parsed.runtime.is_none()
        && parsed.author_name.is_none()
    {
        return Err("No title or details were found on that page.".to_string());
    }
    parsed.source = display_host(&normalized_host(&effective_url));
    Ok(parsed)
}

static META_TAG_RE: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r"(?is)<meta\b[^>]*>").expect("valid regex"));
static ATTR_RE: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(r#"(?is)([a-zA-Z_:][-a-zA-Z0-9_:.]*)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'>]+))"#)
        .expect("valid regex")
});
static TITLE_TAG_RE: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r"(?is)<title\b[^>]*>(.*?)</title>").expect("valid regex"));
static INNER_TAG_RE: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r"(?is)<[^>]+>").expect("valid regex"));
static JSON_LD_RE: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(r#"(?is)<script\b[^>]*type\s*=\s*["']?application/ld\+json["']?[^>]*>(.*?)</script>"#)
        .expect("valid regex")
});
static ENTITY_RE: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(r"&(#[xX]?[0-9a-fA-F]+|[a-zA-Z]+);").expect("valid regex")
});
static ISO_DURATION_RE: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(r"(?i)^P(?:(\d+(?:\.\d+)?)W)?(?:(\d+(?:\.\d+)?)D)?(?:T(?:(\d+(?:\.\d+)?)H)?(?:(\d+(?:\.\d+)?)M)?(?:(\d+(?:\.\d+)?)S)?)?$")
        .expect("valid regex")
});

fn collapse_ws(raw: &str) -> String {
    raw.split_whitespace().collect::<Vec<_>>().join(" ")
}

fn decode_entities(raw: &str) -> String {
    ENTITY_RE
        .replace_all(raw, |caps: &regex::Captures| {
            let entity = &caps[1];
            if let Some(rest) = entity.strip_prefix('#') {
                let code = if let Some(hex) = rest.strip_prefix('x').or_else(|| rest.strip_prefix('X')) {
                    u32::from_str_radix(hex, 16).ok()
                } else {
                    rest.parse::<u32>().ok()
                };
                return code
                    .and_then(char::from_u32)
                    .map(|c| c.to_string())
                    .unwrap_or_default();
            }
            match entity.to_ascii_lowercase().as_str() {
                "amp" => "&".to_string(),
                "lt" => "<".to_string(),
                "gt" => ">".to_string(),
                "quot" => "\"".to_string(),
                "apos" => "'".to_string(),
                "nbsp" => " ".to_string(),
                _ => caps[0].to_string(),
            }
        })
        .into_owned()
}

fn meta_tags(html: &str) -> Vec<HashMap<String, String>> {
    META_TAG_RE
        .find_iter(html)
        .map(|m| {
            let mut map = HashMap::new();
            for cap in ATTR_RE.captures_iter(m.as_str()) {
                let key = cap
                    .get(1)
                    .map(|x| x.as_str().to_ascii_lowercase())
                    .unwrap_or_default();
                let value = cap
                    .get(2)
                    .or_else(|| cap.get(3))
                    .or_else(|| cap.get(4))
                    .map(|x| x.as_str().to_string())
                    .unwrap_or_default();
                if !key.is_empty() {
                    map.insert(key, decode_entities(&value));
                }
            }
            map
        })
        .collect()
}

fn tag_attr(tag_html: &str, name: &str) -> Option<String> {
    for cap in ATTR_RE.captures_iter(tag_html) {
        let key = cap.get(1).map(|x| x.as_str()).unwrap_or("");
        if !key.eq_ignore_ascii_case(name) {
            continue;
        }
        let value = cap
            .get(2)
            .or_else(|| cap.get(3))
            .or_else(|| cap.get(4))
            .map(|x| x.as_str())
            .unwrap_or("");
        let clean = collapse_ws(&decode_entities(value));
        if !clean.is_empty() {
            return Some(clean);
        }
    }
    None
}

/// Content of a `<meta itemprop="...">` (or microdata tag) with that itemprop.
fn meta_itemprop(tags: &[HashMap<String, String>], itemprop: &str) -> Option<String> {
    for tag in tags {
        let matches = tag
            .get("itemprop")
            .map(|v| v.eq_ignore_ascii_case(itemprop))
            .unwrap_or(false);
        if !matches {
            continue;
        }
        if let Some(clean) = tag.get("content").map(|v| collapse_ws(v)) {
            if !clean.is_empty() {
                return Some(clean);
            }
        }
        if let Some(clean) = tag.get("datetime").map(|v| collapse_ws(v)) {
            if !clean.is_empty() {
                return Some(clean);
            }
        }
    }
    None
}

fn meta_content(tags: &[HashMap<String, String>], keys: &[&str]) -> Option<String> {
    for key in keys {
        for tag in tags {
            let matches_key = tag
                .get("property")
                .map(|v| v.eq_ignore_ascii_case(key))
                .unwrap_or(false)
                || tag
                    .get("name")
                    .map(|v| v.eq_ignore_ascii_case(key))
                    .unwrap_or(false);
            if !matches_key {
                continue;
            }
            if let Some(content) = tag.get("content") {
                let clean = collapse_ws(content);
                if !clean.is_empty() {
                    return Some(clean);
                }
            }
        }
    }
    None
}

fn title_tag(html: &str) -> Option<String> {
    let cap = TITLE_TAG_RE.captures(html)?;
    let raw = cap.get(1).map(|m| m.as_str()).unwrap_or("");
    let no_tags = INNER_TAG_RE.replace_all(raw, " ");
    let clean = collapse_ws(&decode_entities(&no_tags));
    if clean.is_empty() {
        None
    } else {
        Some(clean)
    }
}

fn parse_generic_html(html: &str, base: &reqwest::Url) -> UrlMetadata {
    let tags = meta_tags(html);
    let mut out = UrlMetadata::default();
    // Titles like "The Substance (2024)" carry the release year; show the name
    // without the suffix and reuse the year when the page has no date.
    let mut title_year: Option<String> = None;
    if let Some(raw) = meta_content(&tags, &["og:title", "twitter:title"]) {
        match split_title_year(&raw) {
            Some((name, year)) => {
                out.title = Some(name);
                title_year = Some(year.to_string());
            }
            None => out.title = Some(raw),
        }
    }
    if out.title.is_none() {
        out.title = title_tag(html);
    }
    out.description = meta_content(
        &tags,
        &["og:description", "twitter:description", "description"],
    );
    out.poster_url = meta_content(
        &tags,
        &["og:image", "og:image:url", "og:image:secure_url", "twitter:image"],
    )
    .and_then(|u| absolute_http_url(&u, base));
    out.release_date = meta_content(&tags, &["og:video:release_date", "video:release_date"])
        .and_then(|v| valid_date(Some(v)))
        .or_else(|| meta_itemprop(&tags, "datePublished").and_then(|v| valid_date(Some(v))))
        .or_else(|| microdata_attr(html, "datePublished", &["content", "datetime"]))
        .and_then(|v| valid_date(Some(v)));
    out.runtime = meta_itemprop(&tags, "duration")
        .or_else(|| meta_content(&tags, &["og:video:duration", "video:duration"]))
        .and_then(|v| parse_duration_minutes(&v));
    out.author_name = twitter_author(&tags);

    for node in json_ld_nodes(html) {
        merge_json_ld_node(&node, base, &mut out);
    }
    if out.release_date.is_none() {
        out.release_date = title_year.and_then(|y| valid_date(Some(y)));
    }
    if out.release_date.is_none() {
        out.release_date = meta_content(&tags, &["article:published_time", "date"])
            .and_then(|v| valid_date(Some(v)));
    }
    if out.genres.is_empty() {
        out.genres = extract_genre_links(html);
    }
    out.tmdb_id = extract_tmdb_movie_id(html);
    out
}

static TITLE_YEAR_RE: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r"^(.*\S)\s*\((\d{4})\)$").expect("valid regex"));
static TMDB_MOVIE_LINK_RE: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(r#"(?i)themoviedb\.org/movie/(\d+)"#).expect("valid regex")
});

/// TMDB movie id linked from a page (Letterboxd film pages link their TMDB
/// entry). Callers must still verify the linked title before trusting it.
fn extract_tmdb_movie_id(html: &str) -> Option<i64> {
    TMDB_MOVIE_LINK_RE
        .captures(html)
        .and_then(|c| c.get(1))
        .and_then(|m| m.as_str().parse::<i64>().ok())
}
static GENRE_LINK_RE: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(r#"(?is)<a\b[^>]*href\s*=\s*["'][^"']*/films/genre/[^"']*["'][^>]*>(.*?)</a>"#)
        .expect("valid regex")
});

/// Splits a trailing " (YYYY)" suffix off a page title. Returns the cleaned
/// name and the year only when the name stays non-empty and the year is
/// plausible.
fn split_title_year(raw: &str) -> Option<(String, i32)> {
    let clean = collapse_ws(&decode_entities(raw));
    let cap = TITLE_YEAR_RE.captures(&clean)?;
    let name = cap.get(1)?.as_str().trim();
    let year: i32 = cap.get(2)?.as_str().parse().ok()?;
    if name.is_empty() || !(MIN_RELEASE_YEAR..=MAX_RELEASE_YEAR).contains(&year) {
        return None;
    }
    Some((name.to_string(), year))
}

/// `twitter:label1` / `twitter:data1` style director note ("Directed by").
fn twitter_author(tags: &[HashMap<String, String>]) -> Option<String> {
    for tag in tags {
        let name = tag.get("name").map(|v| v.to_ascii_lowercase());
        let Some(name) = name else { continue };
        let Some(index) = name.strip_prefix("twitter:label") else {
            continue;
        };
        let label = tag.get("content").map(|v| v.trim().to_ascii_lowercase());
        let Some(label) = label else { continue };
        if !(label.starts_with("directed by") || label.starts_with("created by")) {
            continue;
        }
        let data_key = format!("twitter:data{}", index);
        if let Some(value) = meta_content(tags, &[data_key.as_str()]) {
            return Some(value);
        }
    }
    None
}

/// Genre names linked as `/films/genre/<slug>/` (Letterboxd fallback when the
/// JSON-LD block has no `genre` field).
fn extract_genre_links(html: &str) -> Vec<String> {
    let mut out: Vec<String> = Vec::new();
    for cap in GENRE_LINK_RE.captures_iter(html) {
        let raw = cap.get(1).map(|m| m.as_str()).unwrap_or("");
        let no_tags = INNER_TAG_RE.replace_all(raw, " ");
        let name = collapse_ws(&decode_entities(&no_tags));
        push_unique_name(&mut out, name, 8);
    }
    out
}

static ITEMPROP_TAG_RE: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(r#"(?is)<[a-z][a-z0-9]*\b[^>]*\bitemprop\s*=\s*["'][^"']+["'][^>]*>"#)
        .expect("valid regex")
});

/// Reads an attribute (in preference order) from the first microdata tag
/// carrying `itemprop="<itemprop>"`, e.g. `<time itemprop="datePublished" datetime="...">`.
fn microdata_attr(html: &str, itemprop: &str, attrs: &[&str]) -> Option<String> {
    for m in ITEMPROP_TAG_RE.find_iter(html) {
        let tag = m.as_str();
        let Some(prop) = tag_attr(tag, "itemprop") else {
            continue;
        };
        if !prop.eq_ignore_ascii_case(itemprop) {
            continue;
        }
        for attr in attrs {
            if let Some(value) = tag_attr(tag, attr) {
                return Some(value);
            }
        }
    }
    None
}

fn json_ld_nodes(html: &str) -> Vec<serde_json::Value> {
    let mut nodes = Vec::new();
    for cap in JSON_LD_RE.captures_iter(html) {
        let raw = cap.get(1).map(|m| m.as_str()).unwrap_or("");
        let Some(value) = parse_json_ld_value(raw) else {
            continue;
        };
        collect_ld_nodes(&value, &mut nodes, 0);
    }
    nodes
}

/// Parses the content of a JSON-LD script, tolerating the CDATA / comment
/// wrapper some sites (e.g. Letterboxd's `/* <![CDATA[ */ ... /* ]]> */`) put
/// around the JSON.
fn parse_json_ld_value(raw: &str) -> Option<serde_json::Value> {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return None;
    }
    if let Ok(value) = serde_json::from_str::<serde_json::Value>(trimmed) {
        return Some(value);
    }
    let mut clean = trimmed;
    for prefix in ["/* <![CDATA[ */", "/*<![CDATA[*/", "//<![CDATA[", "<!--", "/*"] {
        if let Some(rest) = clean.strip_prefix(prefix) {
            clean = rest.trim_start();
            break;
        }
    }
    for suffix in ["/* ]]> */", "/*]]>*/", "//]]>", "-->", "*/"] {
        if let Some(rest) = clean.strip_suffix(suffix) {
            clean = rest.trim_end();
            break;
        }
    }
    if let Ok(value) = serde_json::from_str::<serde_json::Value>(clean) {
        return Some(value);
    }
    // Last resort: slice from the first opening brace/bracket to the last
    // closing one, dropping any remaining leading/trailing script noise.
    let start = clean.find(['{', '['])?;
    let end = clean.rfind(['}', ']'])?;
    if end <= start {
        return None;
    }
    serde_json::from_str::<serde_json::Value>(&clean[start..=end]).ok()
}

fn collect_ld_nodes(value: &serde_json::Value, out: &mut Vec<serde_json::Value>, depth: usize) {
    if depth > 4 {
        return;
    }
    match value {
        serde_json::Value::Array(items) => {
            for item in items {
                collect_ld_nodes(item, out, depth + 1);
            }
        }
        serde_json::Value::Object(map) => {
            if let Some(graph) = map.get("@graph") {
                collect_ld_nodes(graph, out, depth + 1);
            }
            out.push(value.clone());
        }
        _ => {}
    }
}

fn json_ld_type_matches(node: &serde_json::Value) -> bool {
    const TYPES: [&str; 4] = ["movie", "tvseries", "videoobject", "book"];
    let matches_type = |raw: &str| {
        let lower = raw.trim().to_ascii_lowercase();
        TYPES.iter().any(|t| lower == *t)
    };
    match node.get("@type") {
        Some(serde_json::Value::String(s)) => matches_type(s),
        Some(serde_json::Value::Array(items)) => items
            .iter()
            .filter_map(|v| v.as_str())
            .any(matches_type),
        _ => false,
    }
}

fn merge_json_ld_node(node: &serde_json::Value, base: &reqwest::Url, out: &mut UrlMetadata) {
    if !json_ld_type_matches(node) {
        return;
    }
    if out.title.is_none() {
        out.title = json_string(node, "name").or_else(|| json_string(node, "headline"));
    }
    if out.description.is_none() {
        out.description = json_string(node, "description");
    }
    if out.release_date.is_none() {
        out.release_date = valid_date(
            json_string(node, "datePublished")
                .or_else(|| json_string(node, "uploadDate"))
                .or_else(|| json_string(node, "dateCreated")),
        );
    }
    if out.runtime.is_none() {
        out.runtime = json_ld_runtime_minutes(node);
    }
    // For films the JSON-LD `image` is the poster while `og:image` is often a
    // wide still, so let it replace the og fallback.
    if let Some(image) = json_ld_image(node, base) {
        if out.poster_url.is_none() || json_ld_is_film(node) {
            out.poster_url = Some(image);
        }
    }
    if out.author_name.is_none() {
        out.author_name = json_ld_person_names(node.get("director"))
            .or_else(|| json_ld_person_names(node.get("author")));
    }
    if out.directors.is_empty() {
        out.directors = json_ld_person_list(node.get("director"), 8);
    }
    if out.cast.is_empty() {
        out.cast = json_ld_person_list(node.get("actor"), 12);
    }
    if out.genres.is_empty() {
        out.genres = json_ld_genres(node.get("genre"));
    }
}

/// True for Movie / TVSeries nodes (as opposed to VideoObject, Book, ...).
fn json_ld_is_film(node: &serde_json::Value) -> bool {
    const FILM_TYPES: [&str; 2] = ["movie", "tvseries"];
    let matches_type = |raw: &str| {
        let lower = raw.trim().to_ascii_lowercase();
        FILM_TYPES.iter().any(|t| lower == *t)
    };
    match node.get("@type") {
        Some(serde_json::Value::String(s)) => matches_type(s),
        Some(serde_json::Value::Array(items)) => items
            .iter()
            .filter_map(|v| v.as_str())
            .any(matches_type),
        _ => false,
    }
}

fn push_unique_name(out: &mut Vec<String>, name: String, limit: usize) {
    if out.len() >= limit {
        return;
    }
    let key = name.to_ascii_lowercase();
    if out.iter().any(|existing| existing.to_ascii_lowercase() == key) {
        return;
    }
    out.push(name);
}

/// Individual person names from a JSON-LD person/array field (string, object
/// with `name`, or array of either), deduped case-insensitively.
fn json_ld_person_list(value: Option<&serde_json::Value>, limit: usize) -> Vec<String> {
    fn collect(value: &serde_json::Value, out: &mut Vec<String>, limit: usize, depth: usize) {
        if depth > 3 || out.len() >= limit {
            return;
        }
        match value {
            serde_json::Value::String(raw) => {
                let clean = collapse_ws(&decode_entities(raw));
                if !clean.is_empty() {
                    push_unique_name(out, clean, limit);
                }
            }
            serde_json::Value::Array(items) => {
                for item in items {
                    collect(item, out, limit, depth + 1);
                    if out.len() >= limit {
                        break;
                    }
                }
            }
            serde_json::Value::Object(map) => {
                if let Some(name) = map.get("name").and_then(|v| v.as_str()) {
                    let clean = collapse_ws(&decode_entities(name));
                    if !clean.is_empty() {
                        push_unique_name(out, clean, limit);
                    }
                }
            }
            _ => {}
        }
    }

    let mut names = Vec::new();
    if let Some(value) = value {
        collect(value, &mut names, limit, 0);
    }
    names
}

/// Genre labels from a JSON-LD `genre` field (string, array or `{name}`).
fn json_ld_genres(value: Option<&serde_json::Value>) -> Vec<String> {
    let mut out = Vec::new();
    let Some(value) = value else {
        return out;
    };
    let candidates: Vec<&serde_json::Value> = match value {
        serde_json::Value::Array(items) => items.iter().collect(),
        other => vec![other],
    };
    for item in candidates {
        let raw = match item {
            serde_json::Value::String(s) => s.as_str(),
            serde_json::Value::Object(map) => match map.get("name").and_then(|v| v.as_str()) {
                Some(name) => name,
                None => continue,
            },
            _ => continue,
        };
        let clean = collapse_ws(&decode_entities(raw));
        if !clean.is_empty() {
            push_unique_name(&mut out, clean, 8);
        }
    }
    out
}

fn json_ld_image(node: &serde_json::Value, base: &reqwest::Url) -> Option<String> {
    let candidate = node.get("image").or_else(|| node.get("thumbnailUrl"));
    first_image_url(candidate, base)
}

fn first_image_url(value: Option<&serde_json::Value>, base: &reqwest::Url) -> Option<String> {
    match value? {
        serde_json::Value::String(raw) => absolute_http_url(raw, base),
        serde_json::Value::Array(items) => {
            for item in items {
                if let Some(url) = first_image_url(Some(item), base) {
                    return Some(url);
                }
            }
            None
        }
        serde_json::Value::Object(map) => {
            for key in ["url", "contentUrl", "@id"] {
                if let Some(url) = first_image_url(map.get(key), base) {
                    return Some(url);
                }
            }
            None
        }
        _ => None,
    }
}

fn json_ld_person_names(value: Option<&serde_json::Value>) -> Option<String> {
    fn push_names(value: &serde_json::Value, out: &mut Vec<String>, depth: usize) {
        if depth > 3 {
            return;
        }
        match value {
            serde_json::Value::String(raw) => {
                let clean = collapse_ws(&decode_entities(raw));
                if !clean.is_empty() {
                    out.push(clean);
                }
            }
            serde_json::Value::Array(items) => {
                for item in items {
                    push_names(item, out, depth + 1);
                }
            }
            serde_json::Value::Object(map) => {
                if let Some(name) = map.get("name").and_then(|v| v.as_str()) {
                    let clean = collapse_ws(&decode_entities(name));
                    if !clean.is_empty() {
                        out.push(clean);
                    }
                }
            }
            _ => {}
        }
    }

    let mut names: Vec<String> = Vec::new();
    push_names(value?, &mut names, 0);
    let mut display: Vec<String> = Vec::new();
    let mut seen_keys: Vec<String> = Vec::new();
    for name in names {
        let key = name.to_ascii_lowercase();
        if seen_keys.contains(&key) {
            continue;
        }
        seen_keys.push(key);
        display.push(name);
        if display.len() >= 4 {
            break;
        }
    }
    if display.is_empty() {
        None
    } else {
        Some(display.join(", "))
    }
}

fn json_ld_runtime_minutes(node: &serde_json::Value) -> Option<i32> {
    let duration = node.get("duration")?;
    match duration {
        serde_json::Value::String(raw) => parse_duration_minutes(raw),
        serde_json::Value::Number(num) => {
            let secs = num.as_f64()?;
            seconds_to_minutes(secs)
        }
        _ => None,
    }
}

fn seconds_to_minutes(secs: f64) -> Option<i32> {
    if !secs.is_finite() || secs <= 0.0 || secs > 1_000_000.0 {
        return None;
    }
    Some(((secs / 60.0).round() as i32).max(1))
}

/// Parses an ISO 8601 duration (e.g. `PT1H32M`, `PT212S`) or plain seconds.
fn parse_duration_minutes(raw: &str) -> Option<i32> {
    let clean = raw.trim();
    if clean.is_empty() {
        return None;
    }
    if let Ok(secs) = clean.parse::<f64>() {
        return seconds_to_minutes(secs);
    }
    let cap = ISO_DURATION_RE.captures(clean)?;
    let mut matched_any = false;
    let mut secs = 0.0_f64;
    let multipliers = [7.0 * 86400.0, 86400.0, 3600.0, 60.0, 1.0];
    for (idx, mult) in multipliers.iter().enumerate() {
        if let Some(m) = cap.get(idx + 1) {
            matched_any = true;
            if let Ok(v) = m.as_str().parse::<f64>() {
                secs += v * mult;
            }
        }
    }
    if !matched_any {
        return None;
    }
    seconds_to_minutes(secs)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn url(raw: &str) -> reqwest::Url {
        reqwest::Url::parse(raw).unwrap()
    }

    #[test]
    fn parse_url_accepts_http_and_rejects_other_schemes() {
        assert!(parse_http_url("https://example.com/a").is_ok());
        assert!(parse_http_url("http://example.com").is_ok());
        assert!(parse_http_url("  ").is_err());
        assert!(parse_http_url("ftp://example.com").is_err());
        assert!(parse_http_url("file:///c:/x.html").is_err());
        assert!(parse_http_url("javascript:alert(1)").is_err());
        assert!(parse_http_url("not a url").is_err());
    }

    #[test]
    fn letterboxd_links_resolve_to_the_public_film_page() {
        assert!(is_letterboxd_host("letterboxd.com"));
        assert!(is_letterboxd_host("boxd.it"));
        assert!(!is_letterboxd_host("example.com"));

        let film = canonical_letterboxd_film_url(&url("https://letterboxd.com/film/hiccups-2024/"));
        assert_eq!(
            film.map(|u| u.to_string()),
            Some("https://letterboxd.com/film/hiccups-2024/".to_string())
        );
        // Member diary entries and sub-pages map to the film page.
        for raw in [
            "https://letterboxd.com/joelhaver/film/hiccups-2024/1/",
            "https://letterboxd.com/joelhaver/film/hiccups-2024/",
            "https://www.letterboxd.com/film/hiccups-2024/reviews/",
            "https://letterboxd.com/film/hiccups-2024/?sort=date",
        ] {
            assert_eq!(
                canonical_letterboxd_film_url(&url(raw)).map(|u| u.to_string()),
                Some("https://letterboxd.com/film/hiccups-2024/".to_string()),
                "canonical film page for {raw}"
            );
        }
        // Short links are resolved by following redirects; non-film pages stay.
        assert!(canonical_letterboxd_film_url(&url("https://boxd.it/abc")).is_none());
        assert!(canonical_letterboxd_film_url(&url("https://letterboxd.com/joelhaver/lists/")).is_none());
        assert!(canonical_letterboxd_film_url(&url("https://example.com/film/x/")).is_none());
    }

    #[test]
    fn youtube_hosts_and_ids() {
        assert!(is_youtube_host("youtube.com"));
        assert!(is_youtube_host("www.youtube.com"));
        assert!(is_youtube_host("m.youtube.com"));
        assert!(is_youtube_host("youtu.be"));
        assert!(!is_youtube_host("notyoutube.com"));
        assert!(!is_youtube_host("vimeo.com"));

        assert_eq!(
            youtube_video_id(&url("https://www.youtube.com/watch?v=dQw4w9WgXcQ")),
            Some("dQw4w9WgXcQ".to_string())
        );
        assert_eq!(
            youtube_video_id(&url("https://youtu.be/dQw4w9WgXcQ?t=12")),
            Some("dQw4w9WgXcQ".to_string())
        );
        assert_eq!(
            youtube_video_id(&url("https://www.youtube.com/shorts/abc_123-XYZ")),
            Some("abc_123-XYZ".to_string())
        );
        assert_eq!(
            youtube_video_id(&url("https://www.youtube.com/embed/abc123")),
            Some("abc123".to_string())
        );
        assert_eq!(youtube_video_id(&url("https://www.youtube.com/@channel")), None);
        assert_eq!(youtube_video_id(&url("https://youtu.be/")), None);
    }

    #[test]
    fn decode_entities_handles_common_and_numeric() {
        assert_eq!(
            decode_entities("Tom &amp; Jerry &quot;x&quot; &#39;y&#x27; &lt;z&gt;"),
            "Tom & Jerry \"x\" 'y' <z>"
        );
        assert_eq!(decode_entities("no entities"), "no entities");
        assert_eq!(decode_entities("&unknown;"), "&unknown;");
    }

    #[test]
    fn meta_tags_and_og_fields() {
        let html = r#"
            <html><head>
              <title>Fallback &amp; Title</title>
              <meta property="og:title" content="OG Title">
              <meta name="description" content="Meta description">
              <meta property="og:image" content="/img/poster.jpg">
              <meta property="og:description" content='OG "quoted" desc'>
            </head><body></body></html>
        "#;
        let base = url("https://example.com/movies/one");
        let parsed = parse_generic_html(html, &base);
        assert_eq!(parsed.title.as_deref(), Some("OG Title"));
        assert_eq!(parsed.description.as_deref(), Some("OG \"quoted\" desc"));
        assert_eq!(
            parsed.poster_url.as_deref(),
            Some("https://example.com/img/poster.jpg")
        );
        assert!(parsed.release_date.is_none());
        assert!(parsed.runtime.is_none());
        assert!(parsed.author_name.is_none());
    }

    #[test]
    fn title_and_description_fallbacks() {
        let html = r#"
            <html><head>
              <title>
                My   Page &mdash; Site
              </title>
              <meta name="description" content="Plain meta description">
              <meta name="twitter:image" content="//cdn.example.com/i.png">
            </head></html>
        "#;
        let parsed = parse_generic_html(html, &url("https://example.com/page"));
        assert_eq!(parsed.title.as_deref(), Some("My Page &mdash; Site"));
        assert_eq!(parsed.description.as_deref(), Some("Plain meta description"));
        assert_eq!(
            parsed.poster_url.as_deref(),
            Some("https://cdn.example.com/i.png")
        );
    }

    #[test]
    fn json_ld_fills_missing_fields_only() {
        let html = r#"
            <html><head>
              <meta property="og:title" content="OG Name">
              <script type="application/ld+json">
              {
                "@context": "https://schema.org",
                "@type": "Movie",
                "name": "LD Name",
                "description": "A film about things.",
                "datePublished": "2021-07-14",
                "duration": "PT1H32M",
                "image": "https://img.example.com/a.jpg",
                "director": [{"@type": "Person", "name": "Jane Doe"}]
              }
              </script>
            </head></html>
        "#;
        let parsed = parse_generic_html(html, &url("https://example.com/m"));
        assert_eq!(parsed.title.as_deref(), Some("OG Name"));
        assert_eq!(parsed.description.as_deref(), Some("A film about things."));
        assert_eq!(parsed.release_date.as_deref(), Some("2021-07-14"));
        assert_eq!(parsed.runtime, Some(92));
        assert_eq!(
            parsed.poster_url.as_deref(),
            Some("https://img.example.com/a.jpg")
        );
        assert_eq!(parsed.author_name.as_deref(), Some("Jane Doe"));
    }

    #[test]
    fn json_ld_books_and_graph_nodes() {
        let html = r#"
            <script type="application/ld+json">
            {"@graph": [
              {"@type": "WebSite", "name": "Site"},
              {"@type": ["Book"], "name": "Some Book", "author": {"name": "Sam Writer"}, "duration": "PT3H"}
            ]}
            </script>
        "#;
        let parsed = parse_generic_html(html, &url("https://books.example.com/b"));
        assert_eq!(parsed.title.as_deref(), Some("Some Book"));
        assert_eq!(parsed.author_name.as_deref(), Some("Sam Writer"));
        assert_eq!(parsed.runtime, Some(180));
    }

    #[test]
    fn youtube_regex_extracts_date_and_length() {
        let html = r#"{"lengthSeconds":"754","datePublished":"2023-04-05T12:00:00-07:00"}"#;
        assert_eq!(
            extract_youtube_date(html).as_deref(),
            Some("2023-04-05T12:00:00-07:00")
        );
        assert_eq!(extract_youtube_length_minutes(html), Some(13));
        assert_eq!(extract_youtube_length_minutes(r#"{"lengthSeconds":"0"}"#), None);
        assert_eq!(extract_youtube_date("<p>nothing</p>"), None);
    }

    #[test]
    fn duration_parser_handles_iso_and_seconds() {
        assert_eq!(parse_duration_minutes("PT1H32M"), Some(92));
        assert_eq!(parse_duration_minutes("PT212S"), Some(4));
        assert_eq!(parse_duration_minutes("P1DT2H"), Some(1560));
        assert_eq!(parse_duration_minutes("7200"), Some(120));
        assert_eq!(parse_duration_minutes("PT0S"), None);
        assert_eq!(parse_duration_minutes("garbage"), None);
        assert_eq!(parse_duration_minutes(""), None);
    }

    #[test]
    fn display_host_strips_www() {
        assert_eq!(display_host("www.example.com"), "example.com");
        assert_eq!(display_host("blog.example.com"), "blog.example.com");
        assert_eq!(display_host(""), "web");
    }

    #[test]
    fn date_validation_scans_years_and_rejects_nonsense() {
        assert!(has_valid_year("2023-04-05T12:00:00-07:00"));
        assert!(has_valid_year("Apr 5, 2023"));
        assert!(has_valid_year("1080p 2023"));
        assert!(has_valid_year("1870"));
        assert!(has_valid_year("2200"));
        assert!(!has_valid_year("1869-01-01"));
        assert!(!has_valid_year("2201"));
        assert!(!has_valid_year("no year here"));
        assert_eq!(
            valid_date(Some("  2023-04-05  ".to_string())).as_deref(),
            Some("2023-04-05")
        );
        assert_eq!(valid_date(Some("999-01-01".to_string())), None);
        assert_eq!(valid_date(None), None);
    }

    #[test]
    fn youtube_player_response_extracts_verified_fields() {
        let html = r#"
            <html><script>
            var ytInitialPlayerResponse = {"videoDetails":{"videoId":"abc123","title":"My Video","shortDescription":"Line one\nLine two","lengthSeconds":"754"},"microformat":{"playerMicroformatRenderer":{"publishDate":"2023-04-05","uploadDate":"2023-04-06","lengthSeconds":"754"}}};
            var trailing = {"ignored":true};
            </script></html>
        "#;
        let parsed = parse_youtube_player_response(html, Some("abc123"));
        assert_eq!(parsed.title.as_deref(), Some("My Video"));
        assert_eq!(parsed.description.as_deref(), Some("Line one Line two"));
        assert_eq!(parsed.release_date.as_deref(), Some("2023-04-05"));
        assert_eq!(parsed.runtime, Some(13));

        // A player response for a different video id is ignored.
        let wrong = parse_youtube_player_response(html, Some("other999"));
        assert!(wrong.title.is_none());
        assert!(wrong.release_date.is_none());
        assert!(wrong.runtime.is_none());

        // Numeric lengthSeconds and uploadDate-only fallback still work.
        let numeric = r#"ytInitialPlayerResponse = {"videoDetails":{"videoId":"abc123","title":"T","lengthSeconds":600},"microformat":{"playerMicroformatRenderer":{"uploadDate":"2019-01-02T00:00:00Z"}}};"#;
        let parsed = parse_youtube_player_response(numeric, Some("abc123"));
        assert_eq!(parsed.runtime, Some(10));
        assert_eq!(parsed.release_date.as_deref(), Some("2019-01-02T00:00:00Z"));

        // The first object that isn't an assignment is skipped.
        let unrelated = r#"{"ytInitialPlayerResponse":null} ytInitialPlayerResponse = {"videoDetails":{"videoId":"abc123","title":"Real"}};"#;
        let parsed = parse_youtube_player_response(unrelated, Some("abc123"));
        assert_eq!(parsed.title.as_deref(), Some("Real"));
    }

    #[test]
    fn youtube_initial_data_date_text_fallback() {
        let simple = r#"var ytInitialData = {"contents":{"videoPrimaryInfoRenderer":{"dateText":{"simpleText":"Apr 5, 2023"}}}};"#;
        assert_eq!(
            extract_youtube_initial_data_date(simple).as_deref(),
            Some("Apr 5, 2023")
        );
        let runs = r#"ytInitialData = {"a":{"dateText":{"runs":[{"text":"Premiered "},{"text":"Oct 2, 2020"}]}}};"#;
        assert_eq!(
            extract_youtube_initial_data_date(runs).as_deref(),
            Some("Premiered Oct 2, 2020")
        );
        let missing = r#"ytInitialData = {"a":{"dateText":{"simpleText":"not a date"}}};"#;
        assert_eq!(extract_youtube_initial_data_date(missing), None);
        assert_eq!(extract_youtube_initial_data_date("<p>dateText</p>"), None);
    }

    #[test]
    fn generic_meta_microdata_and_duration_are_precise() {
        let html = r#"
            <html><head>
              <title>Movie</title>
              <meta property="og:video:release_date" content="2021-07-14">
              <meta property="og:video:duration" content="5520">
              <meta property="article:published_time" content="2010-01-01">
            </head></html>
        "#;
        let parsed = parse_generic_html(html, &url("https://example.com/m"));
        assert_eq!(parsed.release_date.as_deref(), Some("2021-07-14"));
        assert_eq!(parsed.runtime, Some(92));

        let micro = r#"
            <html><head>
              <meta property="article:published_time" content="2010-01-01">
              <meta itemprop="duration" content="PT1H30M">
              <meta name="description" content="Desc">
            </head><body>
              <time itemprop="datePublished" datetime="2019-05-01">May 1, 2019</time>
            </body></html>
        "#;
        let parsed = parse_generic_html(micro, &url("https://example.com/m"));
        assert_eq!(parsed.release_date.as_deref(), Some("2019-05-01"));
        assert_eq!(parsed.runtime, Some(90));

        // Invalid years fall through to the article date; JSON-LD beats article date.
        let fallback = r#"
            <html><head>
              <meta property="og:video:release_date" content="1080">
              <meta name="date" content="1869-01-01">
              <meta property="article:published_time" content="2015-03-04">
            </head></html>
        "#;
        let parsed = parse_generic_html(fallback, &url("https://example.com/m"));
        assert_eq!(parsed.release_date.as_deref(), Some("2015-03-04"));

        let ld_wins = r#"
            <html><head>
              <meta property="article:published_time" content="2015-03-04">
              <script type="application/ld+json">
              {"@type":"Movie","name":"LD","datePublished":"2022-11-09","duration":"PT2H"}
              </script>
            </head></html>
        "#;
        let parsed = parse_generic_html(ld_wins, &url("https://example.com/m"));
        assert_eq!(parsed.release_date.as_deref(), Some("2022-11-09"));
        assert_eq!(parsed.runtime, Some(120));
    }

    #[test]
    fn json_ld_parser_strips_cdata_and_comment_wrappers() {
        let plain = parse_json_ld_value(r#"{"@type":"Movie","name":"Plain"}"#).unwrap();
        assert_eq!(plain["name"], "Plain");

        let wrapped = "/* <![CDATA[ */\n{\"@type\":\"Movie\",\"name\":\"Wrapped\"}\n/* ]]> */";
        let value = parse_json_ld_value(wrapped).unwrap();
        assert_eq!(value["name"], "Wrapped");

        let commented = "<!-- {\"@type\":\"Movie\",\"name\":\"Commented\"} -->";
        assert_eq!(parse_json_ld_value(commented).unwrap()["name"], "Commented");

        let noisy = "/* <![CDATA[ */ var x; {\"@type\":\"Movie\",\"name\":\"Noisy\"} /* ]]> */";
        assert_eq!(parse_json_ld_value(noisy).unwrap()["name"], "Noisy");

        assert!(parse_json_ld_value("   ").is_none());
        assert!(parse_json_ld_value("/* <![CDATA[ */ not json /* ]]> */").is_none());
    }

    #[test]
    fn letterboxd_film_page_reads_all_fields() {
        let html = r#"
            <html><head>
              <meta property="og:title" content="The Substance (2024)">
              <meta property="og:description" content="A fading celebrity decides to use a drug.">
              <meta property="og:image" content="https://a.ltrbxd.com/resized/sm/upload/wide-1200-675.jpg">
              <meta name="twitter:label1" content="Directed by">
              <meta name="twitter:data1" content="Coralie Fargeat">
              <script type="application/ld+json">
              /* <![CDATA[ */
              {"@context":"https://schema.org","@type":"Movie","name":"The Substance","url":"https://letterboxd.com/film/the-substance/",
               "image":"https://a.ltrbxd.com/resized/film-poster/838140-the-substance-0-600-0-900-crop.jpg",
               "description":"A fading celebrity decides to use a drug.",
               "duration":"PT2H22M","dateCreated":"2024-05-19",
               "director":[{"@type":"Person","name":"Coralie Fargeat"}],
               "actor":[{"@type":"Person","name":"Demi Moore"},{"@type":"Person","name":"Margaret Qualley"},
                        {"@type":"Person","name":"Dennis Quaid"},{"@type":"Person","name":"demi moore"}],
               "genre":["Horror","Science Fiction"]}
              /* ]]> */
              </script>
            </head><body>
              <a href="https://www.themoviedb.org/movie/933260-the-substance">TMDB</a>
            </body></html>
        "#;
        let parsed = parse_generic_html(html, &url("https://letterboxd.com/film/the-substance/"));
        assert_eq!(parsed.title.as_deref(), Some("The Substance"));
        assert_eq!(parsed.tmdb_id, Some(933260));
        assert_eq!(parsed.release_date.as_deref(), Some("2024-05-19"));
        assert_eq!(parsed.runtime, Some(142));
        assert_eq!(
            parsed.poster_url.as_deref(),
            Some("https://a.ltrbxd.com/resized/film-poster/838140-the-substance-0-600-0-900-crop.jpg")
        );
        assert_eq!(parsed.description.as_deref(), Some("A fading celebrity decides to use a drug."));
        assert_eq!(parsed.author_name.as_deref(), Some("Coralie Fargeat"));
        assert_eq!(parsed.directors, vec!["Coralie Fargeat".to_string()]);
        assert_eq!(
            parsed.cast,
            vec!["Demi Moore".to_string(), "Margaret Qualley".to_string(), "Dennis Quaid".to_string()]
        );
        assert_eq!(parsed.genres, vec!["Horror".to_string(), "Science Fiction".to_string()]);
    }

    #[test]
    fn letterboxd_film_without_tmdb_link_has_no_tmdb_id() {
        let html = r#"<meta property="og:title" content="Some Film (2025)">"#;
        let parsed = parse_generic_html(html, &url("https://letterboxd.com/film/some-film/"));
        assert_eq!(parsed.tmdb_id, None);
    }

    #[test]
    fn film_pages_use_json_ld_poster_but_other_types_keep_og_image() {
        let film = r#"
            <meta property="og:image" content="https://example.com/wide.jpg">
            <script type="application/ld+json">
            {"@type":"Movie","name":"Film","image":"https://example.com/poster.jpg"}
            </script>
        "#;
        let parsed = parse_generic_html(film, &url("https://example.com/film"));
        assert_eq!(parsed.poster_url.as_deref(), Some("https://example.com/poster.jpg"));

        let video = r#"
            <meta property="og:image" content="https://example.com/wide.jpg">
            <script type="application/ld+json">
            {"@type":"VideoObject","name":"Clip","image":"https://example.com/still.jpg"}
            </script>
        "#;
        let parsed = parse_generic_html(video, &url("https://example.com/clip"));
        assert_eq!(parsed.poster_url.as_deref(), Some("https://example.com/wide.jpg"));
    }

    #[test]
    fn title_year_suffix_feeds_year_and_cleans_title() {
        let html = r#"
            <html><head>
              <meta property="og:title" content="The Substance (2024)">
              <meta property="article:published_time" content="2010-01-01">
            </head></html>
        "#;
        let parsed = parse_generic_html(html, &url("https://example.com/film"));
        assert_eq!(parsed.title.as_deref(), Some("The Substance"));
        assert_eq!(parsed.release_date.as_deref(), Some("2024"));

        assert_eq!(
            split_title_year("The Substance (2024)"),
            Some(("The Substance".to_string(), 2024))
        );
        assert_eq!(
            split_title_year("  Blade   Runner 2049 (2017) "),
            Some(("Blade Runner 2049".to_string(), 2017))
        );
        assert_eq!(split_title_year("(2024)"), None);
        assert_eq!(split_title_year("Movie (1080p)"), None);
        assert_eq!(split_title_year("Movie (1500)"), None);
        assert_eq!(split_title_year("Plain Title"), None);

        // A year suffix must not override an explicit date.
        let explicit = r#"
            <meta property="og:title" content="Film (2024)">
            <meta property="og:video:release_date" content="2023-11-02">
        "#;
        let parsed = parse_generic_html(explicit, &url("https://example.com/f"));
        assert_eq!(parsed.release_date.as_deref(), Some("2023-11-02"));
    }

    #[test]
    fn letterboxd_fallbacks_for_genres_and_director_meta() {
        let html = r#"
            <html><head>
              <meta property="og:title" content="The Substance (2024)">
              <meta name="twitter:label1" content="Directed by">
              <meta name="twitter:data1" content="Coralie Fargeat">
              <meta name="twitter:label2" content="Viewed">
              <meta name="twitter:data2" content="26,900">
            </head><body>
              <a href="/films/genre/horror/" class="text-slug">Horror</a>
              <a href="/films/genre/science-fiction/" class="text-slug">Science Fiction</a>
              <a href="/films/genre/horror/" class="text-slug">Horror</a>
              <a href="/films/year/2024/">2024</a>
            </body></html>
        "#;
        let parsed = parse_generic_html(html, &url("https://letterboxd.com/film/the-substance/"));
        assert_eq!(parsed.title.as_deref(), Some("The Substance"));
        assert_eq!(parsed.release_date.as_deref(), Some("2024"));
        assert_eq!(parsed.author_name.as_deref(), Some("Coralie Fargeat"));
        assert!(parsed.directors.is_empty());
        assert_eq!(parsed.genres, vec!["Horror".to_string(), "Science Fiction".to_string()]);
    }

    #[test]
    fn json_ld_people_and_genres_are_capped_and_deduped() {
        let actors: Vec<String> = (1..=20)
            .map(|i| format!(r#"{{"@type":"Person","name":"Actor {}"}}"#, i))
            .collect();
        let html = format!(
            r#"
            <script type="application/ld+json">
            {{"@type":"Movie","name":"Big Cast",
              "director":[{{"name":"Dir One"}},{{"name":"Dir Two"}},{{"name":"dir one"}}],
              "actor":[{}],
              "genre":["Drama","drama",{{"name":"Thriller"}}]}}
            </script>
            "#,
            actors.join(",")
        );
        let parsed = parse_generic_html(&html, &url("https://example.com/m"));
        assert_eq!(parsed.directors, vec!["Dir One".to_string(), "Dir Two".to_string()]);
        assert_eq!(parsed.author_name.as_deref(), Some("Dir One, Dir Two"));
        assert_eq!(parsed.cast.len(), 12);
        assert_eq!(parsed.cast[0], "Actor 1");
        assert_eq!(parsed.cast[11], "Actor 12");
        assert_eq!(parsed.genres, vec!["Drama".to_string(), "Thriller".to_string()]);
    }
}
