use crate::models::UnifiedTorrentOption;
use regex::Regex;
use std::collections::{HashMap, HashSet};
use std::sync::{LazyLock, Mutex, OnceLock};
use std::time::{Duration, Instant};

const AKWAM_UA: &str = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";

/// Built-in mirrors tried after any user-configured `akwam_base_url`.
const DEFAULT_AKWAM_MIRRORS: &[&str] = &["https://akwam.ss"];

const MAX_TITLE_CANDIDATES: usize = 2;
const MAX_WATCH_PAGES: usize = 3;

/// How long a mirror that just failed is moved to the back of the queue.
const MIRROR_COOLDOWN: Duration = Duration::from_secs(10 * 60);

static MIRROR_FAILURES: OnceLock<Mutex<HashMap<String, Instant>>> = OnceLock::new();

fn mirror_failures() -> &'static Mutex<HashMap<String, Instant>> {
    MIRROR_FAILURES.get_or_init(|| Mutex::new(HashMap::new()))
}

fn mirror_key(mirror: &str) -> String {
    mirror.trim().trim_end_matches('/').to_ascii_lowercase()
}

/// True when this mirror failed recently and should be tried only after the
/// healthy mirrors.
fn mirror_cooling(mirror: &str) -> bool {
    let Ok(map) = mirror_failures().lock() else {
        return false;
    };
    match map.get(&mirror_key(mirror)) {
        Some(at) => at.elapsed() < MIRROR_COOLDOWN,
        None => false,
    }
}

fn mark_mirror_failed(mirror: &str) {
    if let Ok(mut map) = mirror_failures().lock() {
        map.insert(mirror_key(mirror), Instant::now());
    }
}

fn mark_mirror_ok(mirror: &str) {
    if let Ok(mut map) = mirror_failures().lock() {
        map.remove(&mirror_key(mirror));
    }
}

static SEARCH_CARD_RE: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(
        r#"(?i)<h3[^>]*class="[^"]*entry-title[^"]*"[^>]*>\s*<a[^>]*href="([^"]+)"[^>]*>([^<]+)</a>"#,
    )
    .expect("valid search card regex")
});
static PAGE_TITLE_RE: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(r#"(?i)<h1[^>]*class="[^"]*entry-title[^"]*"[^>]*>([^<]+)</h1>"#)
        .expect("valid page title regex")
});
static PAGE_YEAR_RE: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r#"(?i)href="[^"]*/year/(\d{4})"#).expect("valid year regex"));
static PAGE_YEAR_TEXT_RE: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(
        r"(?:السنة|سنة\s+الإنتاج|سنة\s+الانتاج|سنة\s+العرض)\s*(?:</?[^>]+>\s*)*[:：]?\s*(\d{4})",
    )
    .expect("valid page year text regex")
});
static WATCH_LINK_RE: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r#"(?i)href="([^"]*/watch/[^"]+)""#).expect("valid watch regex"));
static SEASON_LINK_RE: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(r#"(?i)<a[^>]*href="([^"]*/series/[^"]+)"[^>]*>([^<]+)</a>"#)
        .expect("valid season regex")
});
static EPISODE_LINK_RE: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(r#"(?i)<a[^>]*href="([^"]*/episode/[^"]+)"[^>]*>([\s\S]*?)</a>"#)
        .expect("valid episode regex")
});
static SOURCE_TAG_RE: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(r#"(?i)<(?:source|video)[^>]*src="([^"]+)"[^>]*>"#)
        .expect("valid source regex")
});
static QUALITY_ATTR_RE: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r#"(?i)(?:size|label)="([^"]+)""#).expect("valid quality regex"));
static TAG_RE: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r#"(?is)<[^>]+>"#).expect("valid tag regex"));
static ENTITY_RE: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(r"&(#x?[0-9a-fA-F]+|[a-zA-Z]+);").expect("valid entity regex")
});
static DIGITS_RE: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"\d+").expect("valid digits regex"));
static SERIES_ID_RE: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r"/series/(\d+)(?:/|$)").expect("valid series id regex"));

const SEASON_WORDS: &[(&str, i32)] = &[
    ("الاول", 1),
    ("الثاني", 2),
    ("الثالث", 3),
    ("الرابع", 4),
    ("الخامس", 5),
    ("السادس", 6),
    ("السابع", 7),
    ("الثامن", 8),
    ("التاسع", 9),
    ("العاشر", 10),
];

#[derive(Debug, Clone, PartialEq, Eq)]
struct SearchCard {
    title: String,
    href: String,
    is_series: bool,
}

fn decode_html_entities(input: &str) -> String {
    ENTITY_RE
        .replace_all(input, |caps: &regex::Captures| {
            let ent = &caps[1];
            let lower = ent.to_ascii_lowercase();
            match lower.as_str() {
                "amp" => "&".to_string(),
                "lt" => "<".to_string(),
                "gt" => ">".to_string(),
                "quot" => "\"".to_string(),
                "apos" => "'".to_string(),
                "nbsp" => " ".to_string(),
                _ => {
                    let code = if let Some(hex) = lower.strip_prefix("#x") {
                        u32::from_str_radix(hex, 16).ok()
                    } else if let Some(dec) = lower.strip_prefix('#') {
                        dec.parse::<u32>().ok()
                    } else {
                        None
                    };
                    code.and_then(char::from_u32)
                        .map(|c| c.to_string())
                        .unwrap_or_else(|| caps[0].to_string())
                }
            }
        })
        .into_owned()
}

fn fix_url(base: &str, raw: &str) -> String {
    let clean = decode_html_entities(raw.trim());
    if clean.is_empty() {
        return String::new();
    }
    let lower = clean.to_ascii_lowercase();
    if lower.starts_with("http://") || lower.starts_with("https://") {
        clean
    } else if let Some(rest) = clean.strip_prefix("//") {
        format!("https://{}", rest)
    } else {
        format!(
            "{}/{}",
            base.trim_end_matches('/'),
            clean.trim_start_matches('/')
        )
    }
}

/// Percent-encodes non-ASCII characters (Arabic slugs, spaces, etc.) so the URL
/// is safe both as a request target and as a `Referer` header value.
fn encoded_url(url: &str) -> String {
    reqwest::Url::parse(url)
        .map(|parsed| parsed.to_string())
        .unwrap_or_else(|_| url.replace(' ', "%20"))
}

fn strip_tags(html: &str) -> String {
    decode_html_entities(TAG_RE.replace_all(html, " ").trim())
        .split_whitespace()
        .collect::<Vec<_>>()
        .join(" ")
}

fn last_number(text: &str) -> Option<i32> {
    DIGITS_RE
        .find_iter(text)
        .filter_map(|m| m.as_str().parse::<i32>().ok())
        .last()
}

fn extract_season_num(text: &str) -> Option<i32> {
    let norm = crate::normalize_match_str(text);
    for (word, num) in SEASON_WORDS {
        if norm.contains(word) {
            return Some(*num);
        }
    }
    last_number(text)
}

fn extract_episode_num(text: &str) -> Option<i32> {
    last_number(text)
}

fn series_id_from_url(url: &str) -> Option<String> {
    SERIES_ID_RE
        .captures(url)
        .map(|caps| caps[1].to_string())
}

fn parse_search_cards(html: &str, base: &str) -> Vec<SearchCard> {
    let mut cards: Vec<SearchCard> = Vec::new();
    let mut seen: HashSet<String> = HashSet::new();
    for caps in SEARCH_CARD_RE.captures_iter(html) {
        let href = fix_url(base, &caps[1]);
        let title = decode_html_entities(caps[2].trim());
        if href.is_empty() || title.is_empty() || !seen.insert(href.clone()) {
            continue;
        }
        let is_series = href.contains("/series/") || href.contains("/shows/");
        cards.push(SearchCard {
            title,
            href,
            is_series,
        });
    }
    cards
}

/// Ranks search cards that match one of the target titles, best first.
/// Cards whose title carries an explicit year that conflicts with the
/// requested year are dropped so an older same-name film cannot win.
fn rank_cards(
    cards: &[SearchCard],
    target_titles: &[String],
    want_series: bool,
    season: Option<i32>,
    year: Option<i32>,
) -> Vec<SearchCard> {
    let norms: Vec<String> = target_titles
        .iter()
        .map(|t| crate::normalize_match_str(t))
        .filter(|n| !n.is_empty())
        .collect();
    let mut scored: Vec<(SearchCard, i32)> = Vec::new();

    for card in cards {
        if card.is_series != want_series {
            continue;
        }
        let card_norm = crate::normalize_match_str(&card.title);
        if card_norm.is_empty() {
            continue;
        }

        let mut score = 0;
        for target_norm in &norms {
            if card_norm == *target_norm {
                score = score.max(100);
            } else if card_norm.contains(target_norm.as_str())
                || target_norm.contains(card_norm.as_str())
            {
                score = score.max(70);
            }
        }
        if score == 0 {
            continue;
        }

        let card_years = crate::extract_release_years(&card.title);
        if let Some(y) = year {
            if !card_years.is_empty() && !card_years.iter().any(|cy| (cy - y).abs() <= 1) {
                continue;
            }
        }

        if let Some(s) = season {
            if extract_season_num(&card.title) == Some(s) {
                score += 15;
            }
        }
        if let Some(y) = year {
            if card_years.iter().any(|cy| (cy - y).abs() <= 1) {
                score += 10;
            }
        }

        scored.push((card.clone(), score));
    }

    // Stable sort keeps the site's own result order for ties.
    scored.sort_by(|a, b| b.1.cmp(&a.1));
    scored.into_iter().map(|(card, _)| card).collect()
}

fn pick_best_card(
    cards: &[SearchCard],
    target_titles: &[String],
    want_series: bool,
    season: Option<i32>,
    year: Option<i32>,
) -> Option<SearchCard> {
    rank_cards(cards, target_titles, want_series, season, year)
        .into_iter()
        .next()
}

/// Movies accept a ±1 year difference (festival vs release year). When either
/// side has no year we cannot reject the page.
fn year_compatible(expected: Option<i32>, discovered: Option<i32>) -> bool {
    match (expected, discovered) {
        (Some(expected), Some(found)) => (expected - found).abs() <= 1,
        _ => true,
    }
}

fn page_title(html: &str) -> Option<String> {
    PAGE_TITLE_RE
        .captures(html)
        .map(|caps| {
            decode_html_entities(&caps[1])
                .split_whitespace()
                .collect::<Vec<_>>()
                .join(" ")
        })
        .filter(|t| !t.is_empty())
}

fn page_year(html: &str) -> Option<i32> {
    PAGE_YEAR_RE
        .captures(html)
        .or_else(|| PAGE_YEAR_TEXT_RE.captures(html))
        .and_then(|caps| caps[1].parse::<i32>().ok())
}

fn parse_watch_links(html: &str, base: &str) -> Vec<String> {
    let mut links: Vec<String> = Vec::new();
    for caps in WATCH_LINK_RE.captures_iter(html) {
        let url = fix_url(base, &caps[1]);
        if !url.is_empty() && !links.contains(&url) {
            links.push(url);
        }
    }
    links
}

fn parse_season_links(html: &str, base: &str) -> Vec<(String, String)> {
    SEASON_LINK_RE
        .captures_iter(html)
        .filter_map(|caps| {
            let href = fix_url(base, &caps[1]);
            let text = strip_tags(&caps[2]);
            (!href.is_empty() && !text.is_empty()).then_some((href, text))
        })
        .collect()
}

fn parse_episode_links(html: &str, base: &str) -> Vec<(String, String)> {
    EPISODE_LINK_RE
        .captures_iter(html)
        .filter_map(|caps| {
            let href = fix_url(base, &caps[1]);
            let text = strip_tags(&caps[2]);
            (!href.is_empty()).then_some((href, text))
        })
        .collect()
}

/// Extracts `(media_url, quality_attribute)` pairs from `<source>` / `<video>` tags.
fn parse_source_entries(html: &str) -> Vec<(String, String)> {
    let mut out: Vec<(String, String)> = Vec::new();
    for caps in SOURCE_TAG_RE.captures_iter(html) {
        let tag = caps.get(0).map(|m| m.as_str()).unwrap_or("");
        let raw_url = caps[1].trim().to_string();
        if raw_url.is_empty() {
            continue;
        }
        let quality = QUALITY_ATTR_RE
            .captures(tag)
            .map(|c| decode_html_entities(c[1].trim()))
            .unwrap_or_default();
        out.push((raw_url, quality));
    }
    out
}

fn detect_quality_from_text(text: &str) -> String {
    let lower = text.to_lowercase();
    for (needle, label) in [
        ("2160p", "2160p"),
        ("4k", "2160p"),
        ("uhd", "2160p"),
        ("1080p", "1080p"),
        ("720p", "720p"),
        ("480p", "480p"),
        ("360p", "360p"),
    ] {
        if lower.contains(needle) {
            return label.to_string();
        }
    }
    String::new()
}

fn normalize_quality(label: &str, media_url: &str) -> String {
    let trimmed = label.trim();
    if !trimmed.is_empty() {
        if trimmed.chars().all(|c| c.is_ascii_digit()) {
            return format!("{}p", trimmed);
        }
        return trimmed.to_string();
    }
    detect_quality_from_text(media_url)
}

fn push_unique_title(titles: &mut Vec<String>, candidate: &str) {
    let trimmed = candidate.trim();
    if trimmed.is_empty() {
        return;
    }
    let norm = crate::normalize_match_str(trimmed);
    if norm.is_empty() {
        return;
    }
    if titles
        .iter()
        .any(|t| crate::normalize_match_str(t) == norm)
    {
        return;
    }
    titles.push(trimmed.to_string());
}

async fn fetch_page(
    client: &reqwest::Client,
    referer: &str,
    url: &str,
) -> Result<String, String> {
    let resp = client
        .get(encoded_url(url))
        .header("User-Agent", AKWAM_UA)
        .header("Referer", encoded_url(referer))
        .timeout(Duration::from_secs(15))
        .send()
        .await
        .map_err(|e| format!("Akwam request failed: {}", e))?;
    if !resp.status().is_success() {
        return Err(format!("Akwam returned HTTP {}", resp.status()));
    }
    resp.text().await.map_err(|e| e.to_string())
}

async fn fetch_search_cards(
    client: &reqwest::Client,
    base: &str,
    query: &str,
) -> Result<Vec<SearchCard>, String> {
    let url = format!("{}/search", base.trim_end_matches('/'));
    let resp = client
        .get(&url)
        .query(&[("q", query)])
        .header("User-Agent", AKWAM_UA)
        .header("Referer", base)
        .timeout(Duration::from_secs(15))
        .send()
        .await
        .map_err(|e| format!("Akwam search request failed: {}", e))?;
    if !resp.status().is_success() {
        return Err(format!("Akwam search returned HTTP {}", resp.status()));
    }
    let html = resp.text().await.map_err(|e| e.to_string())?;
    Ok(parse_search_cards(&html, base))
}

/// Akwam's media CDN uses a certificate chain rustls doesn't trust (the
/// streaming proxy bypasses it the same way), so size lookups need their own
/// client with certificate verification disabled.
static AKWAM_CDN_CLIENT: LazyLock<reqwest::Client> = LazyLock::new(|| {
    reqwest::Client::builder()
        .danger_accept_invalid_certs(true)
        .connect_timeout(Duration::from_secs(5))
        .timeout(Duration::from_secs(6))
        .build()
        .unwrap_or_else(|_| reqwest::Client::new())
});

async fn fetch_content_length(media_url: &str, referer: &str) -> Option<u64> {
    let resp = AKWAM_CDN_CLIENT
        .head(encoded_url(media_url))
        .header("User-Agent", AKWAM_UA)
        .header("Referer", encoded_url(referer))
        .send()
        .await
        .ok()?;
    if !resp.status().is_success() {
        return None;
    }
    resp.headers()
        .get("content-length")?
        .to_str()
        .ok()?
        .trim()
        .parse::<u64>()
        .ok()
}

fn format_size(bytes: u64) -> String {
    if bytes == 0 {
        return String::new();
    }
    const GB: f64 = 1024.0 * 1024.0 * 1024.0;
    const MB: f64 = 1024.0 * 1024.0;
    if bytes as f64 >= GB {
        format!("{:.2} GB", bytes as f64 / GB)
    } else if bytes as f64 >= MB {
        format!("{:.1} MB", bytes as f64 / MB)
    } else {
        format!("{:.0} KB", bytes as f64 / 1024.0)
    }
}

async fn resolve_episode_url(
    client: &reqwest::Client,
    base: &str,
    series_url: &str,
    season: i32,
    episode: i32,
) -> Result<Option<String>, String> {
    let mut html = fetch_page(client, base, series_url).await?;

    // Some series pages are overview pages that link to per-season pages.
    // Only follow links that belong to the same series ID; pages also contain
    // "related series" links whose titles mention seasons of other shows.
    let wanted_series_id = series_id_from_url(series_url);
    for (href, text) in parse_season_links(&html, base) {
        let same_series = match (&wanted_series_id, series_id_from_url(&href)) {
            (Some(wanted), Some(found)) => *wanted == found,
            _ => false,
        };
        if same_series && href != series_url && extract_season_num(&text) == Some(season) {
            if let Ok(season_html) = fetch_page(client, base, &href).await {
                html = season_html;
            }
            break;
        }
    }

    for (href, text) in parse_episode_links(&html, base) {
        let matched = extract_episode_num(&text) == Some(episode) || {
            let slug = href.rsplit('/').next().unwrap_or("");
            extract_episode_num(slug) == Some(episode)
        };
        if matched {
            return Ok(Some(href));
        }
    }
    Ok(None)
}

async fn search_on_mirror(
    base: &str,
    titles: &[String],
    year: Option<i32>,
    want_series: bool,
    season: Option<i32>,
    episode: Option<i32>,
) -> Result<Vec<UnifiedTorrentOption>, String> {
    let client = crate::shared_http_client();

    // (page_url, html, fallback card title)
    let mut found_page: Option<(String, String, String)> = None;
    let mut last_page_error: Option<String> = None;

    'queries: for query in titles.iter().take(MAX_TITLE_CANDIDATES) {
        let cards = fetch_search_cards(client, base, query).await?;
        if cards.is_empty() {
            continue;
        }
        for card in rank_cards(&cards, titles, want_series, season, year) {
            let target_page_url = if want_series {
                let (Some(s), Some(e)) = (season, episode) else {
                    return Ok(vec![]);
                };
                match resolve_episode_url(client, base, &card.href, s, e).await? {
                    Some(url) => url,
                    None => continue,
                }
            } else {
                card.href.clone()
            };

            let html = match fetch_page(client, base, &target_page_url).await {
                Ok(html) => html,
                Err(err) => {
                    last_page_error = Some(err);
                    continue;
                }
            };

            // Series pages can show the latest season's year, so only movies
            // are verified against the requested release year.
            let expected_year = if want_series { None } else { year };
            if !year_compatible(expected_year, page_year(&html)) {
                continue;
            }

            found_page = Some((target_page_url, html, card.title));
            break 'queries;
        }
    }

    let Some((target_page_url, html, card_title)) = found_page else {
        return match last_page_error {
            Some(err) => Err(err),
            None => Ok(vec![]),
        };
    };

    let discovered_title = page_title(&html).unwrap_or(card_title);
    let discovered_year = page_year(&html);
    let title_label = match discovered_year {
        Some(y) => format!("{} ({})", discovered_title, y),
        None => discovered_title,
    };

    let mut options: Vec<UnifiedTorrentOption> = Vec::new();
    let mut seen_urls: HashSet<String> = HashSet::new();
    let mut size_handles: Vec<(usize, tokio::task::JoinHandle<Option<u64>>)> = Vec::new();
    let mut scanned_pages = 0usize;

    for watch_url in parse_watch_links(&html, base)
        .into_iter()
        .take(MAX_WATCH_PAGES)
    {
        let Ok(watch_html) = fetch_page(client, &target_page_url, &watch_url).await else {
            continue;
        };
        scanned_pages += 1;
        let mut new_on_page = 0usize;
        for (raw_url, quality_attr) in parse_source_entries(&watch_html) {
            let decoded_url = decode_html_entities(raw_url.trim());
            if decoded_url.is_empty() {
                continue;
            }
            let media_url = encoded_url(&decoded_url);
            let lower = media_url.to_ascii_lowercase();
            if !(lower.starts_with("http://") || lower.starts_with("https://")) {
                continue;
            }
            if !seen_urls.insert(crate::direct_download::canonical_url(&media_url)) {
                continue;
            }
            new_on_page += 1;

            let quality = normalize_quality(&quality_attr, &media_url);
            // Akwam pages don't list file sizes; the CDN's Content-Length is the
            // only source. Look sizes up concurrently so slow CDN responses
            // never delay each other and can't stall the search for long.
            let is_hls = lower.contains(".m3u8");
            let referer_header = encoded_url(&watch_url);

            let title = if quality.is_empty() {
                title_label.clone()
            } else {
                format!("{} • {}", title_label, quality)
            };

            let mut headers = HashMap::new();
            headers.insert("Referer".to_string(), referer_header.clone());
            headers.insert("User-Agent".to_string(), AKWAM_UA.to_string());

            let option_index = options.len();
            options.push(UnifiedTorrentOption {
                title,
                quality,
                torrent_type: if is_hls { "HLS" } else { "Direct" }.to_string(),
                size: String::new(),
                seeds: 0,
                peers: 0,
                magnet: String::new(),
                torrent_url: None,
                hash: String::new(),
                season,
                episode,
                source: "akwam".to_string(),
                direct_url: Some(media_url.clone()),
                headers: Some(headers),
            });

            // An HLS playlist's Content-Length is just the playlist size, not
            // the video's, so only direct files get a size lookup.
            if !is_hls {
                let handle = tokio::spawn(async move {
                    fetch_content_length(&media_url, &referer_header).await
                });
                size_handles.push((option_index, handle));
            }
        }
        // A mirror watch page that only repeats files we already collected
        // adds nothing; don't keep scanning further pages.
        if scanned_pages > 1 && new_on_page == 0 && !options.is_empty() {
            break;
        }
    }

    let option_count = options.len();
    let mut size_bytes: Vec<Option<u64>> = vec![None; option_count];
    for (index, handle) in size_handles {
        if let Ok(Some(bytes)) = handle.await {
            if let Some(slot) = size_bytes.get_mut(index) {
                *slot = Some(bytes);
            }
            if let Some(option) = options.get_mut(index) {
                option.size = format_size(bytes);
            }
        }
    }

    // Collapse copies of the same file/quality that came from different
    // servers or watch pages. Direct files are matched by content length when
    // known (same encode = same size); otherwise by normalized path, with a
    // same-type + same-quality safety net.
    let mut kept_keys: HashSet<String> = HashSet::new();
    let mut kept_by_quality: HashMap<(bool, String), Vec<Option<u64>>> = HashMap::new();
    let mut deduped: Vec<UnifiedTorrentOption> = Vec::new();
    for (index, opt) in options.into_iter().enumerate() {
        let is_hls = opt.torrent_type != "Direct";
        let q = opt.quality.trim().to_lowercase();
        let bytes = size_bytes.get(index).copied().flatten();
        let norm_path = normalized_url_path(opt.direct_url.as_deref().unwrap_or(""));
        let key = if q.is_empty() {
            format!(
                "{}|q:|t:{}|p:{}",
                is_hls,
                opt.title.to_lowercase(),
                norm_path
            )
        } else if let Some(b) = bytes {
            format!("{}|q:{}|s:{}", is_hls, q, b)
        } else {
            format!("{}|q:{}|p:{}", is_hls, q, norm_path)
        };
        if kept_keys.contains(&key) {
            continue;
        }
        if !q.is_empty() {
            let qkey = (is_hls, q.clone());
            if let Some(existing) = kept_by_quality.get(&qkey) {
                let duplicate = existing.iter().any(|existing_size| match (existing_size, bytes) {
                    (Some(a), Some(b)) => *a == b,
                    // One side has no size (HEAD failed): treat same quality
                    // and type as the same encode rather than showing a dupe.
                    _ => true,
                });
                if duplicate {
                    continue;
                }
            }
        }
        kept_keys.insert(key);
        if !q.is_empty() {
            kept_by_quality
                .entry((is_hls, q))
                .or_default()
                .push(bytes);
        }
        deduped.push(opt);
    }

    // Present the best options first: direct files before HLS, then higher
    // resolution, then larger size (often higher bitrate), then title.
    deduped.sort_by(|a, b| {
        let type_rank = |opt: &UnifiedTorrentOption| {
            if opt.torrent_type == "Direct" { 0u8 } else { 1u8 }
        };
        type_rank(a)
            .cmp(&type_rank(b))
            .then_with(|| quality_rank(&b.quality).cmp(&quality_rank(&a.quality)))
            .then_with(|| {
                parse_size_label(&b.size)
                    .unwrap_or(0)
                    .cmp(&parse_size_label(&a.size).unwrap_or(0))
            })
            .then_with(|| a.title.cmp(&b.title))
    });

    Ok(deduped)
}

/// Rough resolution rank for sorting options (`0` when unknown).
fn quality_rank(quality: &str) -> u32 {
    let lower = quality.trim().to_lowercase();
    if lower.is_empty() {
        return 0;
    }
    let digits: String = lower
        .chars()
        .skip_while(|c| !c.is_ascii_digit())
        .take_while(|c| c.is_ascii_digit())
        .collect();
    if let Ok(n) = digits.parse::<u32>() {
        return n;
    }
    if lower.contains("4k") || lower.contains("uhd") {
        2160
    } else if lower.contains("fhd") || lower.contains("full hd") || lower.contains("fullhd") {
        1080
    } else if lower.contains("hd") {
        720
    } else {
        0
    }
}

/// Parses labels produced by `format_size` (e.g. `"1.42 GB"`) back to bytes.
fn parse_size_label(label: &str) -> Option<u64> {
    let mut parts = label.split_whitespace();
    let value = parts.next()?.parse::<f64>().ok()?;
    let unit = parts.next()?.to_ascii_uppercase();
    let mult: f64 = match unit.as_str() {
        "B" => 1.0,
        "KB" => 1024.0,
        "MB" => 1024.0 * 1024.0,
        "GB" => 1024.0 * 1024.0 * 1024.0,
        "TB" => 1024.0 * 1024.0 * 1024.0 * 1024.0,
        _ => return None,
    };
    Some((value * mult) as u64)
}

/// Host-independent, lowercased URL path used to compare CDN copies.
fn normalized_url_path(raw: &str) -> String {
    let canon = crate::direct_download::canonical_url(raw);
    match reqwest::Url::parse(&canon) {
        Ok(url) => url.path().trim_matches('/').to_ascii_lowercase(),
        Err(_) => canon.to_ascii_lowercase(),
    }
}

/// Last non-empty path segment of a URL (percent-encoded, lowercased). Akwam's
/// direct links are `/download/<timestamp>/<token>/<filename>`, so the file
/// name stays stable while timestamp and token change.
fn media_file_name(raw: &str) -> Option<String> {
    let parsed = reqwest::Url::parse(raw.trim()).ok()?;
    let last = parsed.path_segments()?.filter(|s| !s.is_empty()).next_back()?;
    Some(last.to_ascii_lowercase())
}

/// Picks a fresh source URL from a re-fetched watch page for the same file as
/// `old_media_url`. Prefers a link with the same file name; refuses to guess
/// when the page lists several different files and none matches.
fn pick_refreshed_source_url(html: &str, watch_url: &str, old_media_url: &str) -> Option<String> {
    let wanted = media_file_name(old_media_url)?;
    let old_canon = crate::direct_download::canonical_url(old_media_url);
    let mut matching: Vec<String> = Vec::new();
    let mut others: Vec<String> = Vec::new();
    let mut seen: HashSet<String> = HashSet::new();
    for (raw_url, _quality) in parse_source_entries(html) {
        let decoded = decode_html_entities(raw_url.trim());
        if decoded.is_empty() {
            continue;
        }
        let absolute = fix_url(watch_url, &decoded);
        let lower = absolute.to_ascii_lowercase();
        if !(lower.starts_with("http://") || lower.starts_with("https://")) {
            continue;
        }
        let media_url = encoded_url(&absolute);
        if crate::direct_download::canonical_url(&media_url) == old_canon {
            // Unchanged link: not fresher than what we already have.
            continue;
        }
        let key = crate::direct_download::canonical_url(&media_url);
        if !seen.insert(key) {
            continue;
        }
        if media_file_name(&media_url).as_deref() == Some(wanted.as_str()) {
            matching.push(media_url);
        } else {
            others.push(media_url);
        }
    }
    if let Some(fresh) = matching.into_iter().next() {
        return Some(fresh);
    }
    if others.len() == 1 {
        return others.into_iter().next();
    }
    None
}

/// Akwam direct links expire. Re-fetches the watch page saved as the download's
/// `Referer` and returns a fresh link for the same file, if one is listed.
pub async fn refresh_expired_source_url(
    client: &reqwest::Client,
    watch_url: &str,
    old_media_url: &str,
) -> Option<String> {
    let watch = watch_url.trim();
    let lower = watch.to_ascii_lowercase();
    if !(lower.starts_with("http://") || lower.starts_with("https://"))
        || !(lower.contains("/watch/") || lower.contains("/episode/"))
    {
        return None;
    }
    let html = fetch_page(client, watch, watch).await.ok()?;
    pick_refreshed_source_url(&html, watch, old_media_url)
}

/// Searches Akwam for a movie or a specific series episode and returns direct
/// HTTP / HLS options that carry the `Referer` + `User-Agent` needed to stream them.
pub async fn search(
    api_key: &str,
    base_url: &str,
    media_type: &str,
    tmdb_id: i64,
    title: &str,
    original_title: Option<&str>,
    year: Option<i32>,
    season: Option<i32>,
    episode: Option<i32>,
) -> Result<Vec<UnifiedTorrentOption>, String> {
    let want_series = media_type == "tv";
    if want_series && (season.is_none() || episode.is_none()) {
        return Ok(vec![]);
    }

    let mut titles: Vec<String> = Vec::new();
    if tmdb_id > 0 {
        if let Some(arabic_title) =
            crate::tmdb::get_arabic_title(api_key, tmdb_id, media_type).await
        {
            push_unique_title(&mut titles, &arabic_title);
        }
    }
    if let Some(original) = original_title {
        push_unique_title(&mut titles, original);
    }
    push_unique_title(&mut titles, title);
    if titles.is_empty() {
        return Ok(vec![]);
    }

    let mirrors = crate::build_mirror_candidates(base_url, DEFAULT_AKWAM_MIRRORS);
    // Mirrors that failed within the cooldown window go last so a dead mirror
    // never stalls every search.
    let (mut fresh, cooling): (Vec<String>, Vec<String>) = mirrors
        .into_iter()
        .partition(|mirror| !mirror_cooling(mirror));
    fresh.extend(cooling);

    let mut last_err: Option<String> = None;
    for mirror in &fresh {
        match search_on_mirror(mirror, &titles, year, want_series, season, episode).await {
            Ok(options) => {
                mark_mirror_ok(mirror);
                return Ok(options);
            }
            Err(err) => {
                mark_mirror_failed(mirror);
                last_err = Some(err);
            }
        }
    }

    match last_err {
        Some(err) => Err(err),
        None => Ok(vec![]),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_search_cards_and_filters_series() {
        let html = r#"
            <h3 class="entry-title font-size-28"><a href="https://akwam.ss/movie/10739/the-last-of-the-mohicans">The Last of the Mohicans</a></h3>
            <h3 class="entry-title"><a href="/series/5322/%D8%A7%D9%84%D9%87%D9%8A%D8%A8%D8%A9">الهيبة: رأس الجبل</a></h3>
            <h3 class="entry-title"><a href="/movie/1/foo?a=1&amp;b=2">A &amp; B</a></h3>
        "#;
        let cards = parse_search_cards(html, "https://akwam.ss");
        assert_eq!(cards.len(), 3);
        assert_eq!(cards[0].title, "The Last of the Mohicans");
        assert!(!cards[0].is_series);
        assert_eq!(cards[1].href, "https://akwam.ss/series/5322/%D8%A7%D9%84%D9%87%D9%8A%D8%A8%D8%A9");
        assert!(cards[1].is_series);
        assert_eq!(cards[2].title, "A & B");
        assert_eq!(cards[2].href, "https://akwam.ss/movie/1/foo?a=1&b=2");
    }

    #[test]
    fn season_helpers_understand_arabic_ordinals() {
        assert_eq!(extract_season_num("الهيبة جبل الموسم الخامس-1"), Some(5));
        assert_eq!(extract_season_num("Daredevil الموسم الثالث"), Some(3));
        assert_eq!(extract_season_num("الموسم 2"), Some(2));
        assert_eq!(extract_season_num("الهيبة: رأس الجبل"), None);
        assert_eq!(extract_episode_num("حلقة 30 : مسلسل الهيبة: رأس الجبل 30"), Some(30));
        assert_eq!(extract_episode_num("الحلقة-07"), Some(7));
    }

    #[test]
    fn extracts_series_id_and_ignores_other_series() {
        assert_eq!(
            series_id_from_url("https://akwam.ss/series/5322/الهيبة-رأس-الجبل").as_deref(),
            Some("5322")
        );
        assert_eq!(
            series_id_from_url("https://akwam.ss/series/5322/الهيبة").as_deref(),
            Some("5322")
        );
        assert_eq!(series_id_from_url("https://akwam.ss/movie/5322/x"), None);
        assert_eq!(
            series_id_from_url("https://akwam.ss/series/53221/x").as_deref(),
            Some("53221")
        );
    }

    #[test]
    fn picks_matching_card_and_prefers_requested_season() {
        let cards = vec![
            SearchCard {
                title: "الهيبة: رأس الجبل".to_string(),
                href: "https://akwam.ss/series/5322/a".to_string(),
                is_series: true,
            },
            SearchCard {
                title: "الهيبة جبل الموسم الخامس".to_string(),
                href: "https://akwam.ss/series/2166/b".to_string(),
                is_series: true,
            },
            SearchCard {
                title: "فيلم الهيبة".to_string(),
                href: "https://akwam.ss/movie/7922/c".to_string(),
                is_series: false,
            },
        ];
        let targets = vec!["الهيبة".to_string()];

        let s5 = pick_best_card(&cards, &targets, true, Some(5), None).expect("match");
        assert_eq!(s5.href, "https://akwam.ss/series/2166/b");

        let s1 = pick_best_card(&cards, &targets, true, Some(1), None).expect("match");
        assert_eq!(s1.href, "https://akwam.ss/series/5322/a");

        let movie = pick_best_card(&cards, &targets, false, None, None).expect("match");
        assert_eq!(movie.href, "https://akwam.ss/movie/7922/c");
    }

    #[test]
    fn formats_file_sizes() {
        assert_eq!(format_size(0), "");
        assert_eq!(format_size(512 * 1024), "512 KB");
        assert_eq!(format_size(361_949_577), "345.2 MB");
        assert_eq!(format_size(2 * 1024 * 1024 * 1024), "2.00 GB");
    }

    #[test]
    fn parses_source_tags_with_quality_and_entities() {
        let html = r#"
          <video controls id="player" poster="https://img.example/p.webp">
            <source
              src="https://cdn.example/The.Last.of.the.Mohicans.720p.WEB-DL.mp4"
              type="video/mp4"
              size="720"
            />
          </video>
          <source src="https://cdn.example/other.m3u8?x=1&amp;y=2" label="1080p" />
          <video src="https://cdn.example/clip.mp4"></video>
        "#;
        let entries = parse_source_entries(html);
        assert_eq!(entries.len(), 3);
        assert_eq!(entries[0].1, "720");
        assert_eq!(entries[1].1, "1080p");
        assert_eq!(decode_html_entities(&entries[1].0), "https://cdn.example/other.m3u8?x=1&y=2");
        assert_eq!(entries[2].1, "");
        assert_eq!(normalize_quality("720", "https://cdn/x.mp4"), "720p");
        assert_eq!(normalize_quality("", "https://cdn/x.1080p.mp4"), "1080p");
    }

    #[test]
    fn extracts_watch_links_and_page_metadata() {
        let html = r#"
            <h1 class="entry-title font-size-28">The Last of the Mohicans</h1>
            <a href="/year/1992">1992</a>
            <a href="https://akwam.ss/watch/170498/10739/the-last-of-the-mohicans">Watch</a>
            <a href="https://akwam.ss/watch/170498/10739/the-last-of-the-mohicans">Duplicate</a>
            <a href="https://akwam.ss/watch/170499/10739/other">Watch 2</a>
        "#;
        assert_eq!(page_title(html).as_deref(), Some("The Last of the Mohicans"));
        assert_eq!(page_year(html), Some(1992));
        let watches = parse_watch_links(html, "https://akwam.ss");
        assert_eq!(watches.len(), 2);
        assert_eq!(
            watches[0],
            "https://akwam.ss/watch/170498/10739/the-last-of-the-mohicans"
        );
        assert_eq!(watches[1], "https://akwam.ss/watch/170499/10739/other");
    }

    #[test]
    fn parses_year_from_page_metadata_and_rejects_old_film() {
        let html = r#"
            <h1 class="entry-title">حدوتة مصرية</h1>
            <div class="font-size-16 text-white mt-2"><span> السنة :  1982</span></div>
        "#;
        assert_eq!(page_year(html), Some(1982));
        assert!(!year_compatible(Some(2026), page_year(html)));
        assert!(year_compatible(Some(1982), page_year(html)));
        assert!(year_compatible(Some(2026), None));

        let with_link = r#"<a href="/year/1992">1992</a><span> السنة : 1980</span>"#;
        assert_eq!(page_year(with_link), Some(1992));
    }

    #[test]
    fn rank_cards_skips_wrong_year_and_prefers_exact_title() {
        let cards = vec![
            SearchCard {
                title: "حدوتة مصرية".to_string(),
                href: "https://akwam.ss/movie/4800/old".to_string(),
                is_series: false,
            },
            SearchCard {
                title: "حدوتة 1982".to_string(),
                href: "https://akwam.ss/movie/4801/old-year".to_string(),
                is_series: false,
            },
            SearchCard {
                title: "حدوتة".to_string(),
                href: "https://akwam.ss/movie/9999/new".to_string(),
                is_series: false,
            },
        ];
        let targets = vec!["حدوتة".to_string()];

        let ranked = rank_cards(&cards, &targets, false, None, Some(2026));
        assert_eq!(ranked[0].href, "https://akwam.ss/movie/9999/new");
        assert!(!ranked
            .iter()
            .any(|c| c.href == "https://akwam.ss/movie/4801/old-year"));

        // Without a 2026 card, the old film stays as a candidate but its page
        // year (1982) makes year_compatible reject it.
        let only_old: Vec<SearchCard> = cards
            .iter()
            .filter(|c| c.href != "https://akwam.ss/movie/9999/new")
            .cloned()
            .collect();
        let ranked_old = rank_cards(&only_old, &targets, false, None, Some(2026));
        assert_eq!(ranked_old.len(), 1);
        assert_eq!(ranked_old[0].href, "https://akwam.ss/movie/4800/old");
    }

    #[test]
    fn ranks_quality_and_parses_size_labels() {
        assert!(quality_rank("2160p") > quality_rank("1080p"));
        assert!(quality_rank("1080p") > quality_rank("720p"));
        assert!(quality_rank("FHD") > quality_rank("HD"));
        assert_eq!(quality_rank(""), 0);
        assert!(parse_size_label("1.50 GB").unwrap() > parse_size_label("900.0 MB").unwrap());
        assert_eq!(parse_size_label(""), None);
    }

    #[test]
    fn refresh_picks_fresh_source_with_same_file_name() {
        let watch = "https://akwam.ss/watch/170498/10739/film";
        let old = "https://s303d1.dl365s.com/download/1798074857/6b2b206944815/The.Film.1992.720p.AKWAM.mp4";
        let html = r#"
            <source src="https://s101.dl365s.com/download/1800000000/aaaa/The.Film.1992.720p.AKWAM.mp4" size="720" />
            <source src="https://s202.dl365s.com/download/1800000000/bbbb/The.Film.1992.1080p.AKWAM.mp4" size="1080" />
        "#;
        let picked = pick_refreshed_source_url(html, watch, old).expect("fresh link");
        assert!(picked.contains("/aaaa/The.Film.1992.720p.AKWAM.mp4"));

        // The same token is not a fresh link.
        let unchanged = r#"<source src="https://s303d1.dl365s.com/download/1798074857/6b2b206944815/The.Film.1992.720p.AKWAM.mp4" />"#;
        assert_eq!(pick_refreshed_source_url(unchanged, watch, old), None);

        // Ambiguous page (several different files, none matches) → refuse to guess.
        let ambiguous = r#"
            <source src="https://a.dl365s.com/download/1/x/Other.720p.mp4" />
            <source src="https://b.dl365s.com/download/1/y/Other.1080p.mp4" />
        "#;
        assert_eq!(pick_refreshed_source_url(ambiguous, watch, old), None);

        // A single renamed source is unambiguous.
        let renamed = r#"<source src="https://a.dl365s.com/download/1/x/Renamed.mp4" />"#;
        assert_eq!(
            pick_refreshed_source_url(renamed, watch, old).as_deref(),
            Some("https://a.dl365s.com/download/1/x/Renamed.mp4")
        );
    }

    #[test]
    fn parses_episode_links_with_nested_markup() {
        let html = r#"
            <a href="/episode/98039/x/الحلقة-30">حلقة 30 : مسلسل الهيبة: رأس الجبل 30</a>
            <a href="/episode/97971/x/الحلقة-29"><span>الحلقة 29</span></a>
        "#;
        let eps = parse_episode_links(html, "https://akwam.ss");
        assert_eq!(eps.len(), 2);
        assert_eq!(extract_episode_num(&eps[0].1), Some(30));
        assert_eq!(extract_episode_num(&eps[1].1), Some(29));
        assert_eq!(eps[1].0, "https://akwam.ss/episode/97971/x/الحلقة-29");
    }


}
