//! Direct HTTP / HLS download manager.
//!
//! Replaces the old single-connection downloader in `lib.rs`. Supports:
//! - parallel ranged chunk downloads with per-chunk retry/stall timeout,
//! - `.part` + `.part.json` resume, pause / resume / delete,
//! - global connection cap and Low/Med/High speed limit token bucket,
//! - a shared chunk-availability map the local stream proxy reads from,
//! - native HLS segment downloads (no ffmpeg required; optional remux),
//! - SQLite persistence so paused/completed downloads survive restarts.

use crate::db::Database;
use crate::models::{StreamBufferStatus, TorrentItem};
use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, AtomicU64, AtomicUsize, Ordering};
use std::sync::{Arc, Mutex, OnceLock};
use std::time::{Duration, Instant};
use tokio::io::{AsyncReadExt, AsyncSeekExt, AsyncWriteExt};
use tokio::sync::{watch, Semaphore};

const DEFAULT_WORKERS: usize = 8;
const LARGE_FILE_WORKERS: usize = 12;
const LARGE_FILE_BYTES: u64 = 2 * 1024 * 1024 * 1024;
const GLOBAL_CONCURRENCY: usize = 24;
/// While a stream client is connected (or about to be), only the first few
/// incomplete chunks (in order) are downloaded so playback starts quickly.
const STREAM_WORKERS: usize = 6;
/// How long a buffer-status poll / stream connect keeps streaming priority on.
const STREAM_DEMAND_SECS: u64 = 4;
const MIN_CHUNKED_TOTAL: u64 = 2 * 1024 * 1024;
const MIN_CHUNK: u64 = 512 * 1024;
const MAX_CHUNK: u64 = 4 * 1024 * 1024;
const MAX_RETRIES: u32 = 5;
const STALL_TIMEOUT: Duration = Duration::from_secs(20);
/// Time allowed for the server to send response headers.
const HEADER_TIMEOUT: Duration = Duration::from_secs(20);
/// Sentinel error meaning "the user paused/deleted; stop quietly".
const CANCELLED_ERR: &str = "__cancelled__";
/// Upper bound for waiting on a download task to wind down after cancel.
const STOP_GRACE: Duration = Duration::from_secs(8);
const HLS_SEGMENT_CONCURRENCY: usize = 4;
const BUFFER_TARGET_BYTES: u64 = 2 * 1024 * 1024;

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
fn split_file_name(name: &str) -> (&str, &str) {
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
fn original_file_name(raw_url: &str) -> Option<String> {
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

fn same_path(a: &Path, b: &Path) -> bool {
    let norm = |p: &Path| {
        p.to_string_lossy()
            .replace('/', "\\")
            .trim_end_matches('\\')
            .to_ascii_lowercase()
    };
    norm(a) == norm(b)
}

fn now_unix_ms() -> u64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0)
}

fn now_unix() -> i64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_secs() as i64)
        .unwrap_or(0)
}

fn part_path_for(out: &Path) -> PathBuf {
    let mut s = out.as_os_str().to_os_string();
    s.push(".part");
    PathBuf::from(s)
}

fn state_path_for(out: &Path) -> PathBuf {
    let mut s = out.as_os_str().to_os_string();
    s.push(".part.json");
    PathBuf::from(s)
}

fn segments_dir_for(out: &Path) -> PathBuf {
    let mut s = out.as_os_str().to_os_string();
    s.push(".part.segs");
    PathBuf::from(s)
}

// ---------------------------------------------------------------------------
// Shared stream state (read by the local stream proxy in stream.rs)
// ---------------------------------------------------------------------------

pub struct ChunkProgress {
    pub start: u64,
    pub len: u64,
    pub written: AtomicU64,
    pub done: AtomicBool,
}

pub struct StreamShared {
    total_size: AtomicU64,
    chunks: Mutex<Vec<ChunkProgress>>,
    part_path: Mutex<PathBuf>,
    final_path: Mutex<PathBuf>,
    using_final: AtomicBool,
    done: AtomicBool,
    stopped: AtomicBool,
    failed: AtomicBool,
    error: Mutex<Option<String>>,
    /// Number of HTTP clients currently reading from the local stream proxy.
    stream_clients: AtomicUsize,
    /// Unix-ms deadline until which streaming priority stays active.
    stream_demand_until_ms: AtomicU64,
}

/// Keeps streaming priority on for as long as a stream client is connected.
pub struct StreamClientGuard {
    shared: Arc<StreamShared>,
}

impl Drop for StreamClientGuard {
    fn drop(&mut self) {
        self.shared.stream_clients.fetch_sub(1, Ordering::AcqRel);
        // Keep priority briefly after disconnect so a player reconnecting
        // (range requests, seeks) doesn't drop back to full fan-out.
        self.shared.note_stream_demand();
    }
}

impl StreamShared {
    fn new(part_path: PathBuf, final_path: PathBuf) -> Self {
        Self {
            total_size: AtomicU64::new(0),
            chunks: Mutex::new(Vec::new()),
            part_path: Mutex::new(part_path),
            final_path: Mutex::new(final_path),
            using_final: AtomicBool::new(false),
            done: AtomicBool::new(false),
            stopped: AtomicBool::new(false),
            failed: AtomicBool::new(false),
            error: Mutex::new(None),
            stream_clients: AtomicUsize::new(0),
            stream_demand_until_ms: AtomicU64::new(0),
        }
    }

    pub fn total_size(&self) -> u64 {
        self.total_size.load(Ordering::Acquire)
    }

    fn set_total_size(&self, total: u64) {
        self.total_size.store(total, Ordering::Release);
    }

    fn set_layout(&self, layout: &[(u64, u64)], completed: &[bool]) {
        self.set_layout_with_written(layout, completed, &[]);
    }

    /// Like `set_layout`, but also restores how many bytes of each incomplete
    /// chunk are already on disk so resume continues mid-chunk instead of
    /// throwing away partial progress.
    fn set_layout_with_written(&self, layout: &[(u64, u64)], completed: &[bool], written: &[u64]) {
        let mut chunks = match self.chunks.lock() {
            Ok(g) => g,
            Err(p) => p.into_inner(),
        };
        chunks.clear();
        for (i, (start, len)) in layout.iter().enumerate() {
            let is_done = completed.get(i).copied().unwrap_or(false);
            let have = if is_done {
                *len
            } else {
                let w = written.get(i).copied().unwrap_or(0);
                if *len == 0 { 0 } else { w.min(*len) }
            };
            chunks.push(ChunkProgress {
                start: *start,
                len: *len,
                written: AtomicU64::new(have),
                done: AtomicBool::new(is_done),
            });
        }
    }

    fn written_of(&self, idx: usize) -> u64 {
        let chunks = match self.chunks.lock() {
            Ok(g) => g,
            Err(p) => p.into_inner(),
        };
        chunks
            .get(idx)
            .map(|c| {
                let w = c.written.load(Ordering::Acquire);
                if c.len == 0 { w } else { w.min(c.len) }
            })
            .unwrap_or(0)
    }

    fn written_snapshot(&self) -> Vec<u64> {
        let chunks = match self.chunks.lock() {
            Ok(g) => g,
            Err(p) => p.into_inner(),
        };
        chunks
            .iter()
            .map(|c| {
                let w = c.written.load(Ordering::Acquire);
                if c.len == 0 { w } else { w.min(c.len) }
            })
            .collect()
    }

    pub fn note_stream_demand(&self) {
        let until = now_unix_ms().saturating_add(STREAM_DEMAND_SECS * 1000);
        self.stream_demand_until_ms.fetch_max(until, Ordering::AcqRel);
    }

    /// True while a stream client is reading or one is about to connect.
    pub fn streaming_now(&self) -> bool {
        if self.stream_clients.load(Ordering::Acquire) > 0 {
            return true;
        }
        let until = self.stream_demand_until_ms.load(Ordering::Acquire);
        until > 0 && until > now_unix_ms()
    }

    pub fn client_guard(self: &Arc<Self>) -> StreamClientGuard {
        self.stream_clients.fetch_add(1, Ordering::AcqRel);
        self.note_stream_demand();
        StreamClientGuard {
            shared: self.clone(),
        }
    }

    /// True if `idx` is one of the lowest `k` incomplete chunks — the ones
    /// that extend the contiguous playable region from the start.
    fn is_stream_head(&self, idx: usize, k: usize) -> bool {
        let chunks = match self.chunks.lock() {
            Ok(g) => g,
            Err(p) => p.into_inner(),
        };
        let mut rank = 0usize;
        for (i, c) in chunks.iter().enumerate() {
            if c.done.load(Ordering::Acquire) {
                continue;
            }
            if i == idx {
                return rank < k;
            }
            rank += 1;
            if rank >= k {
                return false;
            }
        }
        false
    }

    fn layout_snapshot(&self) -> Vec<(u64, u64, bool)> {
        let chunks = match self.chunks.lock() {
            Ok(g) => g,
            Err(p) => p.into_inner(),
        };
        chunks
            .iter()
            .map(|c| (c.start, c.len, c.done.load(Ordering::Acquire)))
            .collect()
    }

    fn has_chunks(&self) -> bool {
        self.chunks
            .lock()
            .map(|g| !g.is_empty())
            .unwrap_or(false)
    }

    fn completed_flags(&self) -> Vec<bool> {
        let chunks = match self.chunks.lock() {
            Ok(g) => g,
            Err(p) => p.into_inner(),
        };
        chunks
            .iter()
            .map(|c| c.done.load(Ordering::Acquire))
            .collect()
    }

    fn reset_chunk(&self, idx: usize) {
        let chunks = match self.chunks.lock() {
            Ok(g) => g,
            Err(p) => p.into_inner(),
        };
        if let Some(c) = chunks.get(idx) {
            c.written.store(0, Ordering::Release);
            c.done.store(false, Ordering::Release);
        }
    }

    fn add_written(&self, idx: usize, n: u64) {
        let chunks = match self.chunks.lock() {
            Ok(g) => g,
            Err(p) => p.into_inner(),
        };
        if let Some(c) = chunks.get(idx) {
            c.written.fetch_add(n, Ordering::AcqRel);
        }
    }

    fn mark_chunk_done(&self, idx: usize, written: u64) {
        let mut set_total: Option<u64> = None;
        {
            let chunks = match self.chunks.lock() {
                Ok(g) => g,
                Err(p) => p.into_inner(),
            };
            if let Some(c) = chunks.get(idx) {
                c.written.store(written, Ordering::Release);
                c.done.store(true, Ordering::Release);
                if chunks.len() == 1 && chunks[0].len == 0 {
                    // Single-stream unknown length: the total is what we wrote.
                    set_total = Some(written);
                }
            }
        }
        if let Some(t) = set_total {
            if self.total_size.load(Ordering::Acquire) == 0 {
                self.total_size.store(t, Ordering::Release);
            }
        }
    }

    pub fn downloaded_bytes(&self) -> u64 {
        let chunks = match self.chunks.lock() {
            Ok(g) => g,
            Err(p) => p.into_inner(),
        };
        chunks
            .iter()
            .map(|c| {
                let w = c.written.load(Ordering::Acquire);
                if c.len == 0 {
                    w
                } else {
                    w.min(c.len)
                }
            })
            .sum()
    }

    pub fn mark_done(&self) {
        self.done.store(true, Ordering::Release);
        self.using_final.store(true, Ordering::Release);
        self.stopped.store(false, Ordering::Release);
        self.failed.store(false, Ordering::Release);
        if let Ok(mut e) = self.error.lock() {
            *e = None;
        }
    }

    fn switch_to_final(&self) {
        self.mark_done();
    }

    fn mark_failed(&self, msg: &str) {
        self.failed.store(true, Ordering::Release);
        self.stopped.store(true, Ordering::Release);
        if let Ok(mut e) = self.error.lock() {
            *e = Some(msg.to_string());
        }
    }

    fn clear_stopped(&self) {
        self.stopped.store(false, Ordering::Release);
        self.failed.store(false, Ordering::Release);
        if let Ok(mut e) = self.error.lock() {
            *e = None;
        }
    }

    fn set_paused_flag(&self, paused: bool) {
        if paused {
            self.stopped.store(true, Ordering::Release);
        }
    }

    pub fn is_stopped(&self) -> bool {
        self.stopped.load(Ordering::Acquire)
            || self.failed.load(Ordering::Acquire)
            || self.using_final.load(Ordering::Acquire)
    }

    pub fn is_final(&self) -> bool {
        self.using_final.load(Ordering::Acquire)
    }

    pub fn error_message(&self) -> Option<String> {
        self.error.lock().ok().and_then(|g| g.clone())
    }

    pub fn set_final_path(&self, path: PathBuf) {
        if let Ok(mut g) = self.final_path.lock() {
            *g = path;
        }
    }

    fn set_part_path(&self, path: PathBuf) {
        if let Ok(mut g) = self.part_path.lock() {
            *g = path;
        }
    }

    pub fn current_path(&self) -> PathBuf {
        if self.using_final.load(Ordering::Acquire) {
            self.final_path
                .lock()
                .map(|g| g.clone())
                .unwrap_or_default()
        } else {
            self.part_path
                .lock()
                .map(|g| g.clone())
                .unwrap_or_default()
        }
    }

    /// Bytes available contiguously starting at `offset`: the end of the chunk
    /// containing `offset`, extended through any following chunks that are
    /// fully written (or partially written at the last one).
    pub fn available_end(&self, offset: u64) -> u64 {
        if self.using_final.load(Ordering::Acquire) {
            return self.total_size.load(Ordering::Acquire);
        }
        let chunks = match self.chunks.lock() {
            Ok(g) => g,
            Err(p) => p.into_inner(),
        };
        if chunks.is_empty() {
            return 0;
        }
        let total = self.total_size.load(Ordering::Acquire);
        let idx = chunks.partition_point(|c| c.len > 0 && c.start.saturating_add(c.len) <= offset);
        if idx >= chunks.len() {
            return total;
        }
        let mut end = offset;
        for (n, c) in chunks.iter().enumerate().skip(idx) {
            if n > idx && c.start > end {
                // Gap between chunks (should not happen with contiguous layouts).
                return end;
            }
            let w = c.written.load(Ordering::Acquire);
            let have = if c.len == 0 { w } else { w.min(c.len) };
            end = c.start.saturating_add(have);
            if c.len == 0 || have < c.len {
                return end;
            }
        }
        end
    }
}

static STREAM_SHARED: OnceLock<Mutex<HashMap<String, Arc<StreamShared>>>> = OnceLock::new();

fn stream_map() -> &'static Mutex<HashMap<String, Arc<StreamShared>>> {
    STREAM_SHARED.get_or_init(|| Mutex::new(HashMap::new()))
}

pub fn get_stream_shared(hash: &str) -> Option<Arc<StreamShared>> {
    let key = hash.trim().to_ascii_lowercase();
    stream_map().lock().ok()?.get(&key).cloned()
}

fn register_stream(hash: &str, shared: Arc<StreamShared>) {
    if let Ok(mut g) = stream_map().lock() {
        g.insert(hash.trim().to_ascii_lowercase(), shared);
    }
}

fn unregister_stream(hash: &str) {
    if let Ok(mut g) = stream_map().lock() {
        g.remove(&hash.trim().to_ascii_lowercase());
    }
}

// ---------------------------------------------------------------------------
// Rate limiter
// ---------------------------------------------------------------------------

struct RateState {
    /// Allowed burst, in bytes. May go negative: that is the pending debt for
    /// bytes already read but not yet "paid for" by the rate limit.
    tokens: f64,
    last: Instant,
}

struct RateLimiter {
    limit_bps: AtomicU64,
    state: Mutex<RateState>,
}

impl RateLimiter {
    fn new() -> Self {
        Self {
            limit_bps: AtomicU64::new(0),
            state: Mutex::new(RateState {
                tokens: 0.0,
                last: Instant::now(),
            }),
        }
    }

    fn set_kbps(&self, kbps: u32) {
        let bps = kbps as u64 * 1024;
        self.limit_bps.store(bps, Ordering::Relaxed);
        if let Ok(mut s) = self.state.lock() {
            s.last = Instant::now();
            s.tokens = 0.0;
        }
    }

    /// Waits until `bytes` may be transferred under the current limit.
    /// Returns `false` if `cancel` fires while waiting.
    ///
    /// Uses a debt model: the whole chunk is charged to the bucket up front
    /// (even if it is larger than one second's budget) and the caller sleeps
    /// until the debt is paid off. This guarantees termination for any chunk
    /// size — a fixed-size token bucket would spin forever on chunks larger
    /// than its cap.
    async fn consume(&self, bytes: u64, cancel: &watch::Receiver<bool>) -> bool {
        if bytes == 0 {
            return true;
        }
        let mut charged = false;
        loop {
            let limit = self.limit_bps.load(Ordering::Relaxed);
            if limit == 0 {
                return true;
            }
            if *cancel.borrow() {
                return false;
            }
            let wait = {
                let mut s = match self.state.lock() {
                    Ok(g) => g,
                    Err(p) => p.into_inner(),
                };
                let now = Instant::now();
                let elapsed = now.duration_since(s.last).as_secs_f64().clamp(0.0, 5.0);
                s.last = now;
                let cap = limit as f64;
                s.tokens = (s.tokens + elapsed * limit as f64).min(cap);
                if !charged {
                    s.tokens -= bytes as f64;
                    charged = true;
                }
                if s.tokens >= 0.0 {
                    None
                } else {
                    Some(Duration::from_secs_f64((-s.tokens / limit as f64).max(0.001)))
                }
            };
            match wait {
                None => return true,
                Some(d) => {
                    let mut c = cancel.clone();
                    tokio::select! {
                        _ = c.changed() => return false,
                        _ = tokio::time::sleep(d) => {}
                    }
                }
            }
        }
    }
}

// ---------------------------------------------------------------------------
// Persistence records
// ---------------------------------------------------------------------------

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
struct PartState {
    #[serde(default)]
    mode: String,
    #[serde(default)]
    url: String,
    #[serde(default)]
    total_size: u64,
    #[serde(default)]
    chunk_size: u64,
    #[serde(default)]
    chunks: Vec<(u64, u64)>,
    #[serde(default)]
    completed: Vec<bool>,
    /// Bytes already written per chunk (incomplete chunks included), so a
    /// pause/resume continues mid-chunk without losing progress.
    #[serde(default)]
    written: Vec<u64>,
    #[serde(default)]
    etag: Option<String>,
    #[serde(default)]
    last_modified: Option<String>,
    #[serde(default)]
    segment_urls: Vec<String>,
    #[serde(default)]
    init_url: Option<String>,
    #[serde(default)]
    ext: String,
    #[serde(default)]
    bytes: u64,
    #[serde(default)]
    updated_at: i64,
}

struct HlsPlan {
    segments: Vec<String>,
    init_url: Option<String>,
    ext: String,
    completed: Vec<bool>,
    bytes: u64,
}

// ---------------------------------------------------------------------------
// Entries + manager
// ---------------------------------------------------------------------------

struct Runtime {
    cancel: Option<watch::Sender<bool>>,
    handle: Option<tokio::task::JoinHandle<()>>,
}

pub struct DirectEntry {
    pub hash: String,
    /// Current source URL. Akwam's `/download/<ts>/<token>/…` links expire, so
    /// this can be replaced with a freshly resolved link (see `set_url`).
    pub url: Mutex<String>,
    pub headers: HashMap<String, String>,
    pub title: String,
    pub year: Option<i32>,
    pub media_type: String,
    pub tmdb_id: Option<i64>,
    pub save_path: String,
    pub out_path: PathBuf,
    pub part_path: PathBuf,
    pub state_path: PathBuf,
    pub is_hls: bool,
    pub added_on: i64,
    shared: Arc<StreamShared>,
    item: Mutex<TorrentItem>,
    runtime: Mutex<Runtime>,
    paused: AtomicBool,
    deleting: AtomicBool,
    chunk_size: AtomicU64,
    etag: Mutex<Option<String>>,
    last_modified: Mutex<Option<String>>,
    hls: Mutex<Option<HlsPlan>>,
}

impl DirectEntry {
    fn item_state(&self) -> String {
        self.item
            .lock()
            .map(|i| i.state.clone())
            .unwrap_or_else(|_| "error".to_string())
    }

    fn set_state(&self, state: &str, speed: i64) {
        if let Ok(mut item) = self.item.lock() {
            item.state = state.to_string();
            item.dlspeed = speed;
            if state != "downloading" {
                item.eta = 0;
            }
        }
    }

    fn url(&self) -> String {
        self.url
            .lock()
            .map(|u| u.clone())
            .unwrap_or_else(|p| p.into_inner().clone())
    }

    /// Replaces the source URL with a freshly resolved link (e.g. after the
    /// saved Akwam token expired) and keeps the listed item in sync.
    fn set_url(&self, fresh: &str) {
        let fresh = fresh.trim();
        if fresh.is_empty() {
            return;
        }
        let changed = match self.url.lock() {
            Ok(mut u) => {
                if canonical_url(&u) == canonical_url(fresh) {
                    false
                } else {
                    *u = fresh.to_string();
                    true
                }
            }
            Err(p) => {
                let mut u = p.into_inner();
                if canonical_url(&u) == canonical_url(fresh) {
                    false
                } else {
                    *u = fresh.to_string();
                    true
                }
            }
        };
        if changed {
            if let Ok(mut item) = self.item.lock() {
                item.url = Some(fresh.to_string());
            }
        }
    }

    /// Watch page the link came from (Akwam options store it as `Referer`).
    fn source_page_url(&self) -> Option<String> {
        self.headers
            .iter()
            .find(|(k, _)| k.eq_ignore_ascii_case("referer"))
            .map(|(_, v)| v.clone())
    }

    fn total_size(&self) -> u64 {
        if self.is_hls {
            0
        } else {
            self.shared.total_size()
        }
    }

    fn downloaded_bytes(&self) -> u64 {
        if self.is_hls {
            self.hls
                .lock()
                .ok()
                .and_then(|g| g.as_ref().map(|p| p.bytes))
                .unwrap_or(0)
        } else {
            self.shared.downloaded_bytes()
        }
    }

    fn part_state(&self) -> PartState {
        let now = now_unix();
        if self.is_hls {
            let plan = self.hls.lock().ok().and_then(|g| g.as_ref().map(|p| p.clone_hls()));
            let (segments, init_url, ext, completed, bytes) = match plan {
                Some(p) => (p.segments, p.init_url, p.ext, p.completed, p.bytes),
                None => (Vec::new(), None, "ts".to_string(), Vec::new(), 0),
            };
            PartState {
                mode: "hls".to_string(),
                url: self.url(),
                total_size: 0,
                chunk_size: 0,
                chunks: Vec::new(),
                completed,
                written: Vec::new(),
                etag: None,
                last_modified: None,
                segment_urls: segments,
                init_url,
                ext,
                bytes,
                updated_at: now,
            }
        } else {
            let chunks = self.shared.layout_snapshot();
            let layout: Vec<(u64, u64)> = chunks.iter().map(|(s, l, _)| (*s, *l)).collect();
            let completed: Vec<bool> = chunks.iter().map(|(_, _, d)| *d).collect();
            let written = self.shared.written_snapshot();
            PartState {
                mode: "http".to_string(),
                url: self.url(),
                total_size: self.shared.total_size(),
                chunk_size: self.chunk_size.load(Ordering::Acquire),
                chunks: layout,
                completed,
                written,
                etag: self.etag.lock().ok().and_then(|g| g.clone()),
                last_modified: self.last_modified.lock().ok().and_then(|g| g.clone()),
                segment_urls: Vec::new(),
                init_url: None,
                ext: String::new(),
                bytes: self.shared.downloaded_bytes(),
                updated_at: now,
            }
        }
    }

    fn save_part_state(&self, _db: &Database) {
        let st = self.part_state();
        if let Ok(json) = serde_json::to_string(&st) {
            let _ = std::fs::write(&self.state_path, json);
        }
    }

    fn record(&self) -> crate::db::DirectDownloadRecord {
        let (item, state, downloaded) = {
            let item = self
                .item
                .lock()
                .map(|i| i.clone())
                .unwrap_or_else(|p| (*p.into_inner()).clone());
            let state = item.state.clone();
            (item, state, self.downloaded_bytes())
        };
        let total = self.total_size().max(item.size.max(0) as u64);
        let completed_json = if self.is_hls {
            serde_json::to_string(
                &self
                    .hls
                    .lock()
                    .ok()
                    .and_then(|g| g.as_ref().map(|p| p.completed.clone()))
                    .unwrap_or_default(),
            )
            .unwrap_or_else(|_| "[]".to_string())
        } else {
            serde_json::to_string(&self.shared.completed_flags())
                .unwrap_or_else(|_| "[]".to_string())
        };
        let headers_json = serde_json::to_string(&self.headers).unwrap_or_else(|_| "{}".to_string());
        crate::db::DirectDownloadRecord {
            hash: self.hash.clone(),
            url: self.url(),
            headers_json,
            title: self.title.clone(),
            year: self.year,
            media_type: self.media_type.clone(),
            tmdb_id: self.tmdb_id,
            save_path: self.save_path.clone(),
            out_path: if state == "pausedUP" {
                item.content_path.clone()
            } else {
                self.out_path.to_string_lossy().to_string()
            },
            total_size: total as i64,
            downloaded: downloaded as i64,
            state,
            chunk_size: self.chunk_size.load(Ordering::Acquire) as i64,
            completed_json,
            etag: self.etag.lock().ok().and_then(|g| g.clone()),
            last_modified: self.last_modified.lock().ok().and_then(|g| g.clone()),
            added_on: self.added_on,
            updated_at: now_unix(),
        }
    }

    fn persist(&self, db: &Database) {
        let _ = db.upsert_direct_download(&self.record());
    }
}

impl HlsPlan {
    fn clone_hls(&self) -> HlsPlan {
        HlsPlan {
            segments: self.segments.clone(),
            init_url: self.init_url.clone(),
            ext: self.ext.clone(),
            completed: self.completed.clone(),
            bytes: self.bytes,
        }
    }
}

pub struct DirectDownloadManager {
    entries: Mutex<HashMap<String, Arc<DirectEntry>>>,
    db: Arc<Database>,
    sem: Arc<Semaphore>,
    client: reqwest::Client,
    limiter: Arc<RateLimiter>,
}

impl DirectDownloadManager {
    pub fn new(db: Arc<Database>) -> Self {
        let client = reqwest::Client::builder()
            .danger_accept_invalid_certs(true)
            .connect_timeout(Duration::from_secs(20))
            .pool_max_idle_per_host(16)
            .build()
            .unwrap_or_else(|_| reqwest::Client::new());
        let mgr = Self {
            entries: Mutex::new(HashMap::new()),
            db,
            sem: Arc::new(Semaphore::new(GLOBAL_CONCURRENCY)),
            client,
            limiter: Arc::new(RateLimiter::new()),
        };
        if let Ok(settings) = mgr.db.get_settings() {
            let (dl, _) = settings.active_speed_limits();
            mgr.limiter.set_kbps(dl);
        }
        mgr
    }

    pub fn set_speed_limit_kbps(&self, kbps: u32) {
        self.limiter.set_kbps(kbps);
    }

    pub fn list(&self) -> Vec<TorrentItem> {
        let guard = match self.entries.lock() {
            Ok(g) => g,
            Err(p) => p.into_inner(),
        };
        let mut items: Vec<TorrentItem> = guard
            .values()
            .filter_map(|e| e.item.lock().ok().map(|i| i.clone()))
            .collect();
        items.sort_by(|a, b| b.added_on.cmp(&a.added_on));
        items
    }

    pub fn get_item(&self, hash: &str) -> Option<TorrentItem> {
        let key = hash.trim().to_ascii_lowercase();
        let entry = self.entry(&key)?;
        entry.item.lock().ok().map(|i| i.clone())
    }

    pub fn has_entry(&self, hash: &str) -> bool {
        self.entry(&hash.trim().to_ascii_lowercase()).is_some()
    }

    fn entry(&self, hash: &str) -> Option<Arc<DirectEntry>> {
        let guard = match self.entries.lock() {
            Ok(g) => g,
            Err(p) => p.into_inner(),
        };
        guard.get(hash).cloned()
    }

    pub fn is_direct_hash(hash: &str) -> bool {
        hash.trim().to_ascii_lowercase().starts_with("direct-")
    }

    // -- start ---------------------------------------------------------------

    pub async fn start(
        self: &Arc<Self>,
        url: String,
        headers: Option<HashMap<String, String>>,
        save_path: Option<String>,
        title: String,
        year: Option<i32>,
        media_type: Option<String>,
        tmdb_id: Option<i64>,
    ) -> Result<(String, String), String> {
        let url = url.trim().to_string();
        if url.is_empty() {
            return Err("Direct download URL is empty".to_string());
        }
        let title = if title.trim().is_empty() {
            "Direct Stream".to_string()
        } else {
            title.trim().to_string()
        };
        let mt = media_type.unwrap_or_else(|| "movie".to_string());
        let settings = self.db.get_settings()?;
        self.limiter.set_kbps(settings.active_speed_limits().0);

        let base_dir = save_path
            .map(|s| s.trim().to_string())
            .filter(|s| !s.is_empty())
            .or_else(|| {
                let d = settings.default_download_dir.trim();
                if d.is_empty() {
                    None
                } else {
                    Some(d.to_string())
                }
            })
            .or_else(|| {
                self.db
                    .list_folders()
                    .ok()?
                    .into_iter()
                    .find(|f| f.media_hint == mt)
                    .map(|f| f.path)
            })
            .ok_or_else(|| {
                "No download folder configured. Set a default download folder or add a watched folder."
                    .to_string()
            })?;
        std::fs::create_dir_all(&base_dir).map_err(|e| e.to_string())?;

        let base_name = if let Some(y) = year {
            format!("{} ({})", sanitize_file_name(&title), y)
        } else {
            sanitize_file_name(&title)
        };
        // Direct downloads live in a folder named after the title (the same
        // shape as a torrent's folder) and keep the source file's own name
        // inside it — only fall back to the title name when the URL has none.
        let title_folder = sanitize_file_name(&title);
        let target_dir = PathBuf::from(&base_dir).join(&title_folder);
        std::fs::create_dir_all(&target_dir).map_err(|e| e.to_string())?;
        let file_name = original_file_name(&url).unwrap_or_else(|| format!("{}.mp4", base_name));
        let (file_stem, file_ext) = split_file_name(&file_name);
        let mut out_path = target_dir.join(&file_name);
        let canon = canonical_url(&url);
        let is_hls = url.to_ascii_lowercase().contains(".m3u8");

        // 1) Dedupe by canonical URL or same output path against existing non-error entries.
        let existing: Option<Arc<DirectEntry>> = {
            let guard = match self.entries.lock() {
                Ok(g) => g,
                Err(p) => p.into_inner(),
            };
            let mut by_url: Option<Arc<DirectEntry>> = None;
            let mut by_path: Option<Arc<DirectEntry>> = None;
            for e in guard.values() {
                let st = e.item_state();
                if st == "error" {
                    continue;
                }
                if canonical_url(&e.url()) == canon {
                    by_url = Some(e.clone());
                    break;
                }
                if same_path(&e.out_path, &out_path) {
                    by_path = Some(e.clone());
                }
            }
            by_url.or(by_path)
        };
        if let Some(entry) = existing {
            let st = entry.item_state();
            if st == "pausedDL" || st == "error" {
                let _ = self.resume_one(&entry).await;
            }
            return Ok((
                entry.hash.clone(),
                entry.out_path.to_string_lossy().to_string(),
            ));
        }

        // 2) Avoid clobbering an existing completed file; reuse a matching `.part`.
        let mut resume_from_disk = false;
        if out_path.exists() {
            let mut found = None;
            for n in 2..1000 {
                let cand = if file_ext.is_empty() {
                    target_dir.join(format!("{} ({})", file_stem, n))
                } else {
                    target_dir.join(format!("{} ({}).{}", file_stem, n, file_ext))
                };
                if !cand.exists() {
                    found = Some(cand);
                    break;
                }
            }
            out_path = found.ok_or_else(|| "Could not find a free filename for the download.".to_string())?;
        } else {
            let part = part_path_for(&out_path);
            if part.exists() {
                if let Ok(text) = std::fs::read_to_string(state_path_for(&out_path)) {
                    if let Ok(st) = serde_json::from_str::<PartState>(&text) {
                        if canonical_url(&st.url) == canon && st.mode == if is_hls { "hls" } else { "http" } {
                            resume_from_disk = true;
                        }
                    }
                }
            }
        }

        let hash = self.make_hash();
        let part_path = part_path_for(&out_path);
        let state_path = state_path_for(&out_path);
        let shared = Arc::new(StreamShared::new(part_path.clone(), out_path.clone()));
        let total_known = if resume_from_disk {
            std::fs::read_to_string(&state_path)
                .ok()
                .and_then(|t| serde_json::from_str::<PartState>(&t).ok())
                .map(|s| s.total_size)
                .unwrap_or(0)
        } else {
            0
        };
        let progress = if resume_from_disk && total_known > 0 {
            let st: Option<PartState> = std::fs::read_to_string(&state_path)
                .ok()
                .and_then(|t| serde_json::from_str(&t).ok());
            st.map(|s| {
                let mut done = 0u64;
                for (i, (_, len)) in s.chunks.iter().enumerate() {
                    let is_done = s.completed.get(i).copied().unwrap_or(false);
                    if is_done {
                        done += *len;
                    } else {
                        done += s.written.get(i).copied().unwrap_or(0).min(*len);
                    }
                }
                (done as f64 / total_known as f64).clamp(0.0, 1.0)
            })
            .unwrap_or(0.0)
        } else {
            0.0
        };

        let item = TorrentItem {
            hash: hash.clone(),
            name: file_name.clone(),
            size: total_known as i64,
            progress,
            dlspeed: 0,
            upspeed: 0,
            eta: 0,
            state: "downloading".to_string(),
            num_seeds: 0,
            num_leechs: 0,
            save_path: base_dir.clone(),
            content_path: out_path.to_string_lossy().to_string(),
            added_on: now_unix(),
            category: if mt == "tv" { "tv" } else { "movies" }.to_string(),
            title: title.clone(),
            year,
            director: None,
            genres: vec![],
            media_type: mt.clone(),
            tmdb_id,
            poster_local_path: None,
            rating: None,
            runtime: None,
            resolution: None,
            is_media: true,
            media_item_id: None,
            url: Some(url.clone()),
        };

        let entry = Arc::new(DirectEntry {
            hash: hash.clone(),
            url: Mutex::new(url.clone()),
            headers: headers.unwrap_or_default(),
            title,
            year,
            media_type: mt,
            tmdb_id,
            save_path: base_dir,
            out_path: out_path.clone(),
            part_path,
            state_path,
            is_hls,
            added_on: now_unix(),
            shared: shared.clone(),
            item: Mutex::new(item),
            runtime: Mutex::new(Runtime {
                cancel: None,
                handle: None,
            }),
            paused: AtomicBool::new(false),
            deleting: AtomicBool::new(false),
            chunk_size: AtomicU64::new(0),
            etag: Mutex::new(None),
            last_modified: Mutex::new(None),
            hls: Mutex::new(None),
        });

        // Load prior partial state if reusing a `.part`.
        if resume_from_disk {
            entry.load_part_state_from_disk();
        }

        {
            let mut guard = match self.entries.lock() {
                Ok(g) => g,
                Err(p) => p.into_inner(),
            };
            guard.insert(hash.clone(), entry.clone());
        }
        register_stream(&hash, shared);
        entry.persist(&self.db);
        self.launch(entry.clone());
        Ok((hash, out_path.to_string_lossy().to_string()))
    }

    fn make_hash(&self) -> String {
        let mut n = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .map(|d| d.as_millis() as u64)
            .unwrap_or(0);
        loop {
            let h = format!("direct-{}", n);
            let taken = {
                let guard = match self.entries.lock() {
                    Ok(g) => g,
                    Err(p) => p.into_inner(),
                };
                guard.contains_key(&h)
            };
            if !taken {
                return h;
            }
            n += 1;
        }
    }

    fn launch(self: &Arc<Self>, entry: Arc<DirectEntry>) {
        entry.paused.store(false, Ordering::SeqCst);
        entry.deleting.store(false, Ordering::SeqCst);
        entry.shared.clear_stopped();
        let (cancel_tx, cancel_rx) = watch::channel(false);
        {
            let mut rt = match entry.runtime.lock() {
                Ok(g) => g,
                Err(p) => p.into_inner(),
            };
            if let Some(old) = rt.handle.take() {
                old.abort();
            }
            rt.cancel = Some(cancel_tx.clone());
        }
        let mgr = self.clone();
        let entry_c = entry.clone();
        let handle = tokio::spawn(async move {
            run_download(entry_c, mgr, cancel_tx, cancel_rx).await;
        });
        {
            let mut rt = match entry.runtime.lock() {
                Ok(g) => g,
                Err(p) => p.into_inner(),
            };
            rt.handle = Some(handle);
        }
    }

    // -- pause / resume / delete ---------------------------------------------

    pub async fn pause(&self, hashes: &[String]) -> Result<(), String> {
        for h in hashes {
            if !Self::is_direct_hash(h) {
                continue;
            }
            let Some(entry) = self.entry(&h.trim().to_ascii_lowercase()) else {
                continue;
            };
            let st = entry.item_state();
            if st != "downloading" && st != "queuedDL" && st != "pausedDL" {
                continue;
            }
            entry.paused.store(true, Ordering::SeqCst);
            entry.shared.set_paused_flag(true);
            self.stop_task(&entry, true).await;
            if st == "downloading" || st == "queuedDL" {
                entry.set_state("pausedDL", 0);
                entry.save_part_state(&self.db);
                entry.persist(&self.db);
            }
        }
        Ok(())
    }

    pub async fn resume(self: &Arc<Self>, hashes: &[String]) -> Result<(), String> {
        let mut restarted = Vec::new();
        for h in hashes {
            if !Self::is_direct_hash(h) {
                continue;
            }
            let Some(entry) = self.entry(&h.trim().to_ascii_lowercase()) else {
                continue;
            };
            let st = entry.item_state();
            if st != "pausedDL" && st != "error" && st != "pausedUP" {
                continue;
            }
            if st == "pausedUP" {
                // Completed file deleted from disk? Restart from scratch if missing.
                let cp = entry.item.lock().map(|i| i.content_path.clone()).unwrap_or_default();
                if !cp.is_empty() && Path::new(&cp).exists() {
                    continue;
                }
                entry.shared.clear_stopped();
                entry.shared.mark_done_from_scratch();
            }
            if st == "error" {
                // Retry failed chunks (or restart if layout was never built).
                if entry.is_hls {
                    if let Ok(mut g) = entry.hls.lock() {
                        if let Some(p) = g.as_mut() {
                            for (i, d) in p.completed.iter_mut().enumerate() {
                                if !*d && seg_path(&entry.out_path, i).exists() {
                                    *d = true;
                                }
                            }
                        }
                    }
                }
            }
            let _ = self.resume_one(&entry).await;
            restarted.push(entry);
        }
        let settings = self.db.get_settings()?;
        self.limiter.set_kbps(settings.active_speed_limits().0);
        let _ = restarted;
        Ok(())
    }

    async fn resume_one(self: &Arc<Self>, entry: &Arc<DirectEntry>) -> Result<(), String> {
        // Make sure a previous task has fully exited before spawning a new one.
        self.stop_task(entry, false).await;
        entry.paused.store(false, Ordering::SeqCst);
        entry.deleting.store(false, Ordering::SeqCst);
        entry.shared.clear_stopped();
        entry.shared.set_paused_flag(false);
        entry.set_state("downloading", 0);
        entry.persist(&self.db);
        self.launch(entry.clone());
        Ok(())
    }

    async fn stop_task(&self, entry: &Arc<DirectEntry>, send_cancel: bool) {
        let (tx, handle) = {
            let mut rt = match entry.runtime.lock() {
                Ok(g) => g,
                Err(p) => p.into_inner(),
            };
            let tx = rt.cancel.clone();
            let handle = rt.handle.take();
            if send_cancel {
                if let Some(ref tx) = tx {
                    let _ = tx.send(true);
                }
            }
            (tx, handle)
        };
        if send_cancel {
            if let Some(tx) = tx {
                let _ = tx.send(true);
            }
        }
        if let Some(mut h) = handle {
            // Workers are cancel-aware, so this normally returns in a few ms.
            // If something still refuses to unwind, force-abort instead of
            // leaving the UI stuck on "Pausing...".
            if tokio::time::timeout(STOP_GRACE, &mut h).await.is_err() {
                eprintln!("[direct-dl] {} task did not stop within grace period; aborting", entry.hash);
                h.abort();
                let _ = h.await;
            }
        }
    }

    pub async fn delete(&self, hashes: &[String], delete_files: bool) -> Result<(), String> {
        for h in hashes {
            if !Self::is_direct_hash(h) {
                continue;
            }
            let key = h.trim().to_ascii_lowercase();
            let Some(entry) = self.entry(&key) else {
                continue;
            };
            entry.deleting.store(true, Ordering::SeqCst);
            entry.paused.store(true, Ordering::SeqCst);
            self.stop_task(&entry, true).await;
            {
                let mut guard = match self.entries.lock() {
                    Ok(g) => g,
                    Err(p) => p.into_inner(),
                };
                guard.remove(&key);
            }
            unregister_stream(&key);
            let _ = self.db.delete_direct_download(&key);
            let _ = std::fs::remove_file(&entry.state_path);
            let _ = std::fs::remove_dir_all(segments_dir_for(&entry.out_path));
            if delete_files {
                let _ = std::fs::remove_file(&entry.part_path);
                let _ = std::fs::remove_file(&entry.out_path);
                // HLS `.ts` fallback output
                let ts = entry.out_path.with_extension("ts");
                if ts != entry.out_path {
                    let _ = std::fs::remove_file(ts);
                }
                // Final content path recorded for completed downloads
                let cp = entry
                    .item
                    .lock()
                    .map(|i| i.content_path.clone())
                    .unwrap_or_default();
                if !cp.is_empty() && Path::new(&cp) != entry.out_path {
                    let _ = std::fs::remove_file(cp);
                }
                // Remove the per-title folder we created if it is now empty.
                if let Some(parent) = entry.out_path.parent() {
                    let is_title_folder = parent
                        .file_name()
                        .map(|n| n.to_string_lossy() == sanitize_file_name(&entry.title))
                        .unwrap_or(false);
                    if is_title_folder {
                        let _ = std::fs::remove_dir(parent);
                    }
                }
            }
        }
        Ok(())
    }

    pub async fn pause_hash(&self, hash: &str) -> Result<(), String> {
        self.pause(&[hash.to_string()]).await
    }

    // -- stream status -------------------------------------------------------

    /// Tell the downloader that this entry is about to be streamed so workers
    /// prioritize the head chunks.
    pub fn request_stream(&self, hash: &str) {
        let key = hash.trim().to_ascii_lowercase();
        if let Some(entry) = self.entry(&key) {
            entry.shared.note_stream_demand();
        }
    }

    pub fn buffer_status(&self, hash: &str) -> StreamBufferStatus {
        let key = hash.trim().to_ascii_lowercase();
        let Some(entry) = self.entry(&key) else {
            return StreamBufferStatus {
                ready: false,
                state: "missing".to_string(),
                progress_pct: 0.0,
                download_pct: 0.0,
                downloaded_bytes: 0,
                target_buffer_bytes: BUFFER_TARGET_BYTES,
                download_speed: 0,
                file_path: None,
                error_message: Some("Download entry no longer exists".to_string()),
            };
        };
        // The UI polls this while waiting to launch the player; treat it as
        // streaming demand so the head chunks get priority.
        entry.shared.note_stream_demand();
        let item = match entry.item.lock() {
            Ok(i) => i.clone(),
            Err(p) => (*p.into_inner()).clone(),
        };
        let downloaded = entry.downloaded_bytes();
        let total = entry.total_size().max(item.size.max(0) as u64);
        let target_buffer_bytes = if total > 0 && !entry.is_hls {
            BUFFER_TARGET_BYTES.min(total)
        } else {
            BUFFER_TARGET_BYTES
        };
        let st = item.state.clone();
        let mut state = st.clone();
        let mut error_message = entry.shared.error_message();
        let ready = match st.as_str() {
            "pausedUP" => true,
            "error" => false,
            "pausedDL" => false,
            _ => {
                if entry.is_hls {
                    false
                } else {
                    // Only contiguous bytes from offset 0 count: a large total
                    // spread across far-ahead chunks can't start playback.
                    let available = entry.shared.available_end(0);
                    available >= target_buffer_bytes && available > 0
                }
            }
        };
        if state == "downloading" && !entry.is_hls {
            let available = entry.shared.available_end(0);
            if !ready && available > 0 && downloaded > 0 {
                state = "downloading".to_string();
            }
            if !ready && available == 0 && downloaded == 0 {
                state = "connecting".to_string();
            }
        }
        if (st == "pausedDL") && error_message.is_none() {
            error_message = Some("Download is paused".to_string());
        }
        if st == "error" && error_message.is_none() {
            error_message = Some("Download failed".to_string());
        }
        let file_path = if st == "pausedUP" {
            Some(item.content_path.clone())
        } else if !entry.is_hls {
            Some(entry.part_path.to_string_lossy().to_string())
        } else {
            None
        };
        let download_pct = (item.progress * 100.0).clamp(0.0, 100.0);
        StreamBufferStatus {
            ready,
            state,
            progress_pct: download_pct,
            download_pct,
            downloaded_bytes: downloaded,
            target_buffer_bytes,
            download_speed: item.dlspeed.max(0) as u64,
            file_path,
            error_message,
        }
    }

    // -- restore -------------------------------------------------------------

    pub fn restore(self: &Arc<Self>) {
        let Ok(records) = self.db.list_direct_downloads() else {
            return;
        };
        for rec in records {
            let key = rec.hash.to_ascii_lowercase();
            let out_path = PathBuf::from(&rec.out_path);
            let exists_done = rec.state == "pausedUP" && out_path.exists();
            if !exists_done {
                // Incomplete: only keep if the `.part` or segment dir still exists.
                let part = part_path_for(&out_path);
                let segs = segments_dir_for(&out_path);
                if !part.exists() && !segs.exists() {
                    let _ = self.db.delete_direct_download(&key);
                    continue;
                }
            }
            let headers: HashMap<String, String> =
                serde_json::from_str(&rec.headers_json).unwrap_or_default();
            let is_hls = rec.url.to_ascii_lowercase().contains(".m3u8");
            let part_path = part_path_for(&out_path);
            let state_path = state_path_for(&out_path);
            let shared = Arc::new(StreamShared::new(part_path.clone(), out_path.clone()));
            let disk_state: Option<PartState> = std::fs::read_to_string(&state_path)
                .ok()
                .and_then(|t| serde_json::from_str::<PartState>(&t).ok());
            let title = rec.title.clone();
            let base_name = if let Some(y) = rec.year {
                format!("{} ({})", title, y)
            } else {
                title.clone()
            };

            let progress = if exists_done {
                1.0
            } else if !is_hls && rec.total_size > 0 {
                (rec.downloaded as f64 / rec.total_size as f64).clamp(0.0, 1.0)
            } else {
                0.0
            };
            let final_item_path = if exists_done {
                rec.out_path.clone()
            } else {
                out_path.to_string_lossy().to_string()
            };
            if exists_done {
                shared.mark_done();
                if rec.total_size > 0 {
                    shared.set_total_size(rec.total_size as u64);
                }
            }
            let item = TorrentItem {
                hash: key.clone(),
                name: base_name,
                size: rec.total_size,
                progress,
                dlspeed: 0,
                upspeed: 0,
                eta: 0,
                state: if exists_done {
                    "pausedUP".to_string()
                } else {
                    "pausedDL".to_string()
                },
                num_seeds: 0,
                num_leechs: 0,
                save_path: rec.save_path.clone(),
                content_path: final_item_path,
                added_on: rec.added_on,
                category: if rec.media_type == "tv" { "tv" } else { "movies" }.to_string(),
                title,
                year: rec.year,
                director: None,
                genres: vec![],
                media_type: rec.media_type.clone(),
                tmdb_id: rec.tmdb_id,
                poster_local_path: None,
                rating: None,
                runtime: None,
                resolution: None,
                is_media: true,
                media_item_id: None,
                url: Some(rec.url.clone()),
            };
            let entry = Arc::new(DirectEntry {
                hash: key.clone(),
                url: Mutex::new(rec.url.clone()),
                headers,
                title: rec.title.clone(),
                year: rec.year,
                media_type: rec.media_type.clone(),
                tmdb_id: rec.tmdb_id,
                save_path: rec.save_path.clone(),
                out_path: out_path.clone(),
                part_path,
                state_path,
                is_hls,
                added_on: rec.added_on,
                shared: shared.clone(),
                item: Mutex::new(item),
                runtime: Mutex::new(Runtime {
                    cancel: None,
                    handle: None,
                }),
                paused: AtomicBool::new(true),
                deleting: AtomicBool::new(false),
                chunk_size: AtomicU64::new(rec.chunk_size.max(0) as u64),
                etag: Mutex::new(rec.etag.clone()),
                last_modified: Mutex::new(rec.last_modified.clone()),
                hls: Mutex::new(None),
            });

            if !exists_done {
                if is_hls {
                    if let Some(st) = disk_state {
                        if st.mode == "hls" && !st.segment_urls.is_empty() {
                            let combined = st.init_url.is_some();
                            let completed: Vec<bool> = (0..st.segment_urls.len())
                                .map(|i| seg_path(&out_path, i).exists())
                                .collect();
                            if let Ok(mut g) = entry.hls.lock() {
                                *g = Some(HlsPlan {
                                    segments: st.segment_urls,
                                    init_url: st.init_url,
                                    ext: if combined {
                                        "mp4".to_string()
                                    } else if st.ext.is_empty() {
                                        "ts".to_string()
                                    } else {
                                        st.ext
                                    },
                                    completed,
                                    bytes: 0,
                                });
                            }
                        }
                    }
                } else if let Some(st) = disk_state {
                    if st.mode == "http" && !st.chunks.is_empty() && st.total_size > 0 {
                        shared.set_total_size(st.total_size);
                        shared.set_layout_with_written(&st.chunks, &st.completed, &st.written);
                    } else {
                        Self::seed_layout_from_record(&entry, &rec);
                    }
                } else {
                    Self::seed_layout_from_record(&entry, &rec);
                }
            }

            {
                let mut guard = match self.entries.lock() {
                    Ok(g) => g,
                    Err(p) => p.into_inner(),
                };
                guard.insert(key.clone(), entry);
            }
            register_stream(&key, shared);
        }
    }

    fn seed_layout_from_record(entry: &Arc<DirectEntry>, rec: &crate::db::DirectDownloadRecord) {
        if entry.is_hls || rec.total_size <= 0 {
            return;
        }
        let total = rec.total_size as u64;
        let workers = if total >= LARGE_FILE_BYTES {
            LARGE_FILE_WORKERS
        } else {
            DEFAULT_WORKERS
        };
        let chunk_size = rec.chunk_size.max(0) as u64;
        let (cs, layout) = if chunk_size > 0 {
            let mut layout = Vec::new();
            let mut start = 0u64;
            while start < total {
                let len = chunk_size.min(total - start);
                layout.push((start, len));
                start += len;
            }
            (chunk_size, layout)
        } else {
            plan_chunks(total, false, workers)
        };
        let completed: Vec<bool> = serde_json::from_str(&rec.completed_json).unwrap_or_default();
        let completed: Vec<bool> = (0..layout.len())
            .map(|i| completed.get(i).copied().unwrap_or(false))
            .collect();
        entry.chunk_size.store(cs, Ordering::Release);
        entry.shared.set_total_size(total);
        entry.shared.set_layout(&layout, &completed);
    }
}

impl DirectEntry {
    fn load_part_state_from_disk(&self) {
        let Ok(text) = std::fs::read_to_string(&self.state_path) else {
            return;
        };
        let Ok(st) = serde_json::from_str::<PartState>(&text) else {
            return;
        };
        if self.is_hls {
            if st.mode == "hls" && !st.segment_urls.is_empty() {
                let completed: Vec<bool> = (0..st.segment_urls.len())
                    .map(|i| seg_path(&self.out_path, i).exists())
                    .collect();
                if let Ok(mut g) = self.hls.lock() {
                    *g = Some(HlsPlan {
                        segments: st.segment_urls,
                        init_url: st.init_url,
                        ext: if st.ext.is_empty() {
                            "ts".to_string()
                        } else {
                            st.ext
                        },
                        completed,
                        bytes: st.bytes,
                    });
                }
            }
            return;
        }
        if st.mode == "http" && !st.chunks.is_empty() && st.total_size > 0 && self.part_path.exists() {
            self.chunk_size.store(st.chunk_size, Ordering::Release);
            self.shared.set_total_size(st.total_size);
            self.shared
                .set_layout_with_written(&st.chunks, &st.completed, &st.written);
            if let Ok(mut e) = self.etag.lock() {
                *e = st.etag.clone();
            }
            if let Ok(mut l) = self.last_modified.lock() {
                *l = st.last_modified.clone();
            }
        }
    }
}

impl StreamShared {
    fn mark_done_from_scratch(&self) {
        self.done.store(false, Ordering::Release);
        self.using_final.store(false, Ordering::Release);
        self.stopped.store(false, Ordering::Release);
    }
}

// ---------------------------------------------------------------------------
// Orchestration
// ---------------------------------------------------------------------------

enum RunOutcome {
    Complete,
    Paused,
    Failed(String),
}

async fn run_download(
    entry: Arc<DirectEntry>,
    mgr: Arc<DirectDownloadManager>,
    cancel_tx: watch::Sender<bool>,
    cancel_rx: watch::Receiver<bool>,
) {
    entry.set_state("downloading", 0);
    let ticker_entry = entry.clone();
    let ticker_mgr = mgr.clone();
    let ticker_rx = cancel_rx.clone();
    let ticker = tokio::spawn(async move {
        progress_ticker(ticker_entry, ticker_mgr, ticker_rx).await;
    });

    let outcome = if entry.is_hls {
        run_hls(&entry, &mgr, cancel_rx.clone()).await
    } else {
        run_http(&entry, &mgr, cancel_rx.clone()).await
    };

    let _ = cancel_tx.send(true);
    let _ = ticker.await;

    if entry.deleting.load(Ordering::SeqCst) {
        return;
    }

    match outcome {
        RunOutcome::Complete => finalize_complete(&entry, &mgr).await,
        RunOutcome::Paused => {
            entry.shared.set_paused_flag(true);
            entry.set_state("pausedDL", 0);
            // Freeze progress at the saved amount.
            let downloaded = entry.downloaded_bytes();
            let total = entry.total_size();
            if let Ok(mut item) = entry.item.lock() {
                if total > 0 {
                    item.progress = (downloaded as f64 / total as f64).clamp(0.0, 0.99);
                }
                item.dlspeed = 0;
                item.eta = 0;
            }
            entry.save_part_state(&mgr.db);
            entry.persist(&mgr.db);
        }
        RunOutcome::Failed(msg) => {
            entry.shared.mark_failed(&msg);
            entry.set_state("error", 0);
            if !entry.is_hls {
                entry.save_part_state(&mgr.db);
            }
            entry.persist(&mgr.db);
            eprintln!("[direct-dl] {} failed: {}", entry.hash, msg);
        }
    }
}

async fn progress_ticker(
    entry: Arc<DirectEntry>,
    mgr: Arc<DirectDownloadManager>,
    mut cancel: watch::Receiver<bool>,
) {
    let mut last_bytes = entry.downloaded_bytes();
    let mut last_tick = Instant::now();
    let mut last_persist = Instant::now();
    let mut tick = tokio::time::interval(Duration::from_millis(400));
    tick.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Skip);
    loop {
        tokio::select! {
            _ = cancel.changed() => break,
            _ = tick.tick() => {
                let downloaded = entry.downloaded_bytes();
                let total = entry.total_size();
                let now = Instant::now();
                let elapsed = now.duration_since(last_tick).as_secs_f64().max(0.001);
                let speed = ((downloaded.saturating_sub(last_bytes)) as f64 / elapsed) as i64;
                last_bytes = downloaded;
                last_tick = now;
                if let Ok(mut item) = entry.item.lock() {
                    if item.state == "downloading" {
                        if total > 0 {
                            item.size = total as i64;
                            item.progress = (downloaded as f64 / total as f64).min(0.995);
                            item.eta = if speed > 0 {
                                ((total.saturating_sub(downloaded)) as i64) / speed.max(1)
                            } else {
                                0
                            };
                        } else if entry.is_hls {
                            item.size = downloaded as i64;
                        }
                        item.dlspeed = speed;
                    }
                }
                if last_persist.elapsed() >= Duration::from_secs(5) {
                    last_persist = Instant::now();
                    if !entry.is_hls {
                        entry.save_part_state(&mgr.db);
                    }
                    entry.persist(&mgr.db);
                }
            }
        }
    }
}

async fn finalize_complete(entry: &Arc<DirectEntry>, mgr: &Arc<DirectDownloadManager>) {
    let _ = &mgr;
    let mut final_path = entry.out_path.clone();
    if entry.is_hls {
        final_path = match entry.hls.lock().ok().and_then(|g| g.as_ref().map(|p| p.ext.clone())) {
            Some(ext) if !ext.is_empty() && ext != "mp4" => entry.out_path.with_extension(&ext),
            _ => entry.out_path.clone(),
        };
        // Optionally remux MPEG-TS to MP4 when ffmpeg is available.
        if final_path.extension().and_then(|e| e.to_str()) == Some("ts") {
            let part = entry.part_path.clone();
            let mp4 = entry.out_path.clone();
            let remux = tokio::task::spawn_blocking(move || try_ffmpeg_remux(&part, &mp4))
                .await
                .unwrap_or(None);
            if let Some(mp4_path) = remux {
                final_path = mp4_path;
            }
        }
    }
    // Move the finished `.part` into place. `rename` is atomic on the same
    // volume (part and final live in the same folder); fall back to copy.
    if entry.part_path != final_path && entry.part_path.exists() {
        match move_into_place(&entry.part_path, &final_path) {
            Ok(()) => {
                if entry.is_hls {
                    entry.shared.set_part_path(final_path.clone());
                }
            }
            Err(e) => {
                let msg = format!("Could not finalize file: {}", e);
                entry.shared.mark_failed(&msg);
                entry.set_state("error", 0);
                entry.persist(&mgr.db);
                eprintln!("[direct-dl] {} failed: {}", entry.hash, msg);
                return;
            }
        }
        if entry.is_hls {
            entry.shared.set_final_path(final_path.clone());
        }
    }
    if !entry.is_hls {
        entry.shared.switch_to_final();
        let total = entry.shared.total_size();
        if let Ok(mut item) = entry.item.lock() {
            item.progress = 1.0;
            item.state = "pausedUP".to_string();
            item.dlspeed = 0;
            item.eta = 0;
            if total > 0 {
                item.size = total as i64;
            }
            item.content_path = final_path.to_string_lossy().to_string();
        }
    } else {
        let size = std::fs::metadata(&final_path).map(|m| m.len()).unwrap_or(0) as i64;
        entry.shared.set_final_path(final_path.clone());
        // The stream proxy only serves once it knows the size (or the final
        // file is marked done); set both before flipping `done`.
        if size > 0 {
            entry.shared.set_total_size(size as u64);
        }
        entry.shared.mark_done();
        if let Ok(mut item) = entry.item.lock() {
            item.progress = 1.0;
            item.state = "pausedUP".to_string();
            item.dlspeed = 0;
            item.eta = 0;
            item.size = size;
            item.content_path = final_path.to_string_lossy().to_string();
        }
        if let Ok(mut g) = entry.hls.lock() {
            *g = None;
        }
    }
    let _ = std::fs::remove_file(&entry.state_path);
    let _ = std::fs::remove_dir_all(segments_dir_for(&entry.out_path));
    entry.persist(&mgr.db);
}

fn move_into_place(from: &Path, to: &Path) -> std::io::Result<()> {
    if to.exists() {
        let _ = std::fs::remove_file(to);
    }
    match std::fs::rename(from, to) {
        Ok(()) => Ok(()),
        Err(_) => {
            std::fs::copy(from, to)?;
            let _ = std::fs::remove_file(from);
            Ok(())
        }
    }
}

fn try_ffmpeg_remux(part: &Path, mp4: &Path) -> Option<PathBuf> {
    let mut cmd = std::process::Command::new("ffmpeg");
    #[cfg(target_os = "windows")]
    {
        use std::os::windows::process::CommandExt;
        cmd.creation_flags(0x08000000);
    }
    let status = cmd
        .args([
            "-y",
            "-hide_banner",
            "-loglevel",
            "error",
            "-i",
            &part.to_string_lossy(),
            "-c",
            "copy",
            "-bsf:a",
            "aac_adtstoasc",
            &mp4.to_string_lossy(),
        ])
        .status()
        .ok()?;
    if status.success() && mp4.exists() {
        let _ = std::fs::remove_file(part);
        Some(mp4.to_path_buf())
    } else {
        let _ = std::fs::remove_file(mp4);
        None
    }
}

// ---------------------------------------------------------------------------
// HTTP chunked download
// ---------------------------------------------------------------------------

struct Probe {
    resp: reqwest::Response,
    total: u64,
    ranged: bool,
    etag: Option<String>,
    last_modified: Option<String>,
}

fn header_string(headers: &reqwest::header::HeaderMap, name: &str) -> Option<String> {
    headers
        .get(name)
        .and_then(|v| v.to_str().ok())
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty())
}

fn parse_content_range(value: Option<&str>) -> Option<(u64, u64, u64)> {
    let v = value?.trim();
    let rest = v.strip_prefix("bytes")?.trim();
    let (range, total_s) = rest.split_once('/')?;
    let total: u64 = total_s.trim().parse().ok()?;
    let (start_s, end_s) = range.trim().split_once('-')?;
    let start: u64 = start_s.trim().parse().ok()?;
    let end: u64 = end_s.trim().parse().ok()?;
    if end < start || total == 0 {
        return None;
    }
    Some((start, end, total))
}

async fn send_request(
    client: &reqwest::Client,
    url: &str,
    headers: &HashMap<String, String>,
    range: Option<String>,
    cancel: Option<&watch::Receiver<bool>>,
) -> Result<reqwest::Response, String> {
    let build = |u: &str| {
        let mut r = client.get(u);
        for (k, v) in headers {
            r = r.header(k.as_str(), v.as_str());
        }
        if let Some(ref rg) = range {
            r = r.header(reqwest::header::RANGE, rg.as_str());
        }
        r
    };
    // Cancellable, time-bounded send: a CDN that accepts the connection but
    // never sends headers must not make pause/resume wait forever.
    let send = async |u: &str| -> Result<reqwest::Response, String> {
        let req = build(u).send();
        match cancel {
            Some(rx) => {
                if *rx.borrow() {
                    return Err(CANCELLED_ERR.to_string());
                }
                let mut c = rx.clone();
                tokio::select! {
                    _ = c.changed() => Err(CANCELLED_ERR.to_string()),
                    r = tokio::time::timeout(HEADER_TIMEOUT, req) => match r {
                        Ok(inner) => inner.map_err(|e| format!("Request failed: {}", e)),
                        Err(_) => Err("Request timed out waiting for response".to_string()),
                    },
                }
            }
            None => match tokio::time::timeout(HEADER_TIMEOUT, req).await {
                Ok(inner) => inner.map_err(|e| format!("Request failed: {}", e)),
                Err(_) => Err("Request timed out waiting for response".to_string()),
            },
        }
    };

    match send(url).await {
        Ok(r) => Ok(r),
        Err(e) => {
            if e == CANCELLED_ERR {
                return Err(e);
            }
            if let Some(http_url) = url
                .strip_prefix("https://")
                .map(|rest| format!("http://{}", rest))
            {
                eprintln!("[direct-dl] HTTPS failed ({}), retrying HTTP: {}", e, http_url);
                send(&http_url)
                    .await
                    .map_err(|e2| format!("{} (fallback: {})", e, e2))
            } else {
                Err(e)
            }
        }
    }
}

async fn probe_http(
    client: &reqwest::Client,
    entry: &DirectEntry,
    cancel: &watch::Receiver<bool>,
) -> Result<Probe, String> {
    let mut last_err = String::from("Request failed");
    for attempt in 0..3u32 {
        if *cancel.borrow() {
            return Err(CANCELLED_ERR.to_string());
        }
        if attempt > 0 {
            let mut c = cancel.clone();
            tokio::select! {
                _ = c.changed() => return Err(CANCELLED_ERR.to_string()),
                _ = tokio::time::sleep(Duration::from_millis(600 * attempt as u64)) => {}
            }
        }
        let entry_url = entry.url();
        match send_request(
            client,
            &entry_url,
            &entry.headers,
            Some("bytes=0-".to_string()),
            Some(cancel),
        )
        .await
        {
            Err(e) if e == CANCELLED_ERR => return Err(e),
            Ok(resp) => {
                let status = resp.status();
                if status.as_u16() == 429 || status.as_u16() == 503 {
                    last_err = format!("Server busy (HTTP {})", status.as_u16());
                    continue;
                }
                if !status.is_success() {
                    last_err = format!("HTTP {}", status);
                    if status.is_client_error() {
                        break;
                    }
                    continue;
                }
                let etag = header_string(resp.headers(), "etag");
                let last_modified = header_string(resp.headers(), "last-modified");
                if status.as_u16() == 206 {
                    let cr = header_string(resp.headers(), "content-range");
                    if let Some((_start, end, total)) = parse_content_range(cr.as_deref()) {
                        if total > 0 && end + 1 <= total {
                            return Ok(Probe {
                                resp,
                                total,
                                ranged: true,
                                etag,
                                last_modified,
                            });
                        }
                    }
                    let total = resp.content_length().unwrap_or(0);
                    return Ok(Probe {
                        resp,
                        total,
                        ranged: total > 0,
                        etag,
                        last_modified,
                    });
                }
                let total = resp.content_length().unwrap_or(0);
                return Ok(Probe {
                    resp,
                    total,
                    ranged: false,
                    etag,
                    last_modified,
                });
            }
            Err(e) => last_err = e,
        }
    }
    Err(last_err)
}

enum ChunkOutcome {
    Done,
    Cancelled,
    /// The worker stepped aside so streaming-priority head chunks can use the
    /// connection slots; its partial progress is kept and it is re-queued.
    Deferred,
    Failed(String),
}

struct WorkerParams {
    entry: Arc<DirectEntry>,
    mgr: Arc<DirectDownloadManager>,
    idx: usize,
    start: u64,
    len: u64,
    ranged: bool,
    first: Option<reqwest::Response>,
    cancel: watch::Receiver<bool>,
}

fn is_cancelled(rx: &watch::Receiver<bool>) -> bool {
    *rx.borrow()
}

/// True when this worker should step aside because streaming is active and its
/// chunk is not one of the prioritized head chunks.
fn should_yield_for_stream(p: &WorkerParams, shared: &StreamShared) -> bool {
    p.ranged && shared.streaming_now() && !shared.is_stream_head(p.idx, STREAM_WORKERS)
}

async fn run_worker(mut p: WorkerParams) -> ChunkOutcome {
    let shared = p.entry.shared.clone();
    // Global connection cap (cancel-aware, and yields to streaming priority).
    let _permit = loop {
        if should_yield_for_stream(&p, &shared) {
            return ChunkOutcome::Deferred;
        }
        let mut cancel = p.cancel.clone();
        tokio::select! {
            biased;
            _ = cancel.changed() => return ChunkOutcome::Cancelled,
            permit = p.mgr.sem.acquire() => match permit {
                Ok(pm) => break pm,
                Err(_) => return ChunkOutcome::Failed("Download queue closed".to_string()),
            },
            _ = tokio::time::sleep(Duration::from_millis(200)) => continue,
        }
    };
    let mut file = match tokio::fs::OpenOptions::new()
        .write(true)
        .create(true)
        .truncate(false)
        .open(&p.entry.part_path)
        .await
    {
        Ok(f) => f,
        Err(e) => return ChunkOutcome::Failed(format!("Cannot open part file: {}", e)),
    };
    let mut last_err = String::from("Download failed");
    for attempt in 0..=MAX_RETRIES {
        if is_cancelled(&p.cancel) {
            return ChunkOutcome::Cancelled;
        }
        if should_yield_for_stream(&p, &shared) {
            return ChunkOutcome::Deferred;
        }
        if attempt > 0 {
            let base_ms = 400u64.saturating_mul(1u64 << (attempt - 1).min(5));
            let jitter = (std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .map(|d| d.subsec_millis() as u64)
                .unwrap_or(0)
                % 250)
                + 50;
            let mut cancel = p.cancel.clone();
            tokio::select! {
                _ = cancel.changed() => return ChunkOutcome::Cancelled,
                _ = tokio::time::sleep(Duration::from_millis(base_ms + jitter)) => {}
            }
            if is_cancelled(&p.cancel) {
                return ChunkOutcome::Cancelled;
            }
        }
        if !p.ranged {
            // Single-stream fallback: the server doesn't honour ranges, so the
            // only option is to restart the chunk from `p.start`.
            shared.reset_chunk(p.idx);
        }
        // Resume mid-chunk from whatever is already on disk. This keeps both
        // pause/resume and retries from throwing away partial progress.
        let have = if p.ranged {
            let w = shared.written_of(p.idx);
            if p.len > 0 && w >= p.len {
                if let Err(e) = file.flush().await {
                    return ChunkOutcome::Failed(format!("Flush failed: {}", e));
                }
                shared.mark_chunk_done(p.idx, p.len);
                return ChunkOutcome::Done;
            }
            w
        } else {
            0
        };
        let mut written = have;
        let from = p.start.saturating_add(have);
        if let Err(e) = file.seek(std::io::SeekFrom::Start(from)).await {
            return ChunkOutcome::Failed(format!("Seek failed: {}", e));
        }
        let range = if p.ranged {
            Some(format!("bytes={}-{}", from, p.start + p.len - 1))
        } else if p.start > 0 {
            Some(format!("bytes={}-", p.start))
        } else {
            None
        };
        let use_first = attempt == 0 && have == 0;
        // Read the URL per attempt: a refreshed Akwam link replaces the
        // expired one in place, and retries pick it up.
        let entry_url = p.entry.url();
        let resp_res: Result<reqwest::Response, String> = if use_first {
            if let Some(r) = p.first.take() {
                Ok(r)
            } else {
                send_request(&p.mgr.client, &entry_url, &p.entry.headers, range, Some(&p.cancel))
                    .await
            }
        } else {
            send_request(&p.mgr.client, &entry_url, &p.entry.headers, range, Some(&p.cancel))
                .await
        };
        let mut resp = match resp_res {
            Ok(r) => r,
            Err(e) if e == CANCELLED_ERR => return ChunkOutcome::Cancelled,
            Err(e) => {
                last_err = e;
                continue;
            }
        };
        let status = resp.status();
        if status.as_u16() == 429 || status.as_u16() == 503 {
            last_err = format!("Server busy (HTTP {})", status.as_u16());
            continue;
        }
        if status.as_u16() == 416 && p.ranged && have > 0 {
            // Saved progress no longer matches the remote file; restart chunk.
            shared.reset_chunk(p.idx);
            last_err = "Range not satisfiable; restarting chunk".to_string();
            continue;
        }
        if !status.is_success() {
            last_err = format!("HTTP {}", status);
            if status.is_client_error() {
                break;
            }
            continue;
        }
        if from > 0 && status.as_u16() == 200 {
            // Server ignored Range: can't place these bytes at the chunk offset.
            return ChunkOutcome::Failed("Server ignored Range request".to_string());
        }
        let unknown_len = p.len == 0;
        let mut attempt_ok = false;
        let mut last_data = Instant::now();
        loop {
            if is_cancelled(&p.cancel) {
                return ChunkOutcome::Cancelled;
            }
            if should_yield_for_stream(&p, &shared) {
                return ChunkOutcome::Deferred;
            }
            let mut cancel = p.cancel.clone();
            let next = tokio::select! {
                biased;
                _ = cancel.changed() => return ChunkOutcome::Cancelled,
                r = resp.chunk() => Some(r),
                _ = tokio::time::sleep(Duration::from_millis(300)) => None,
            };
            let next = match next {
                None => {
                    if last_data.elapsed() >= STALL_TIMEOUT {
                        last_err = "Connection stalled".to_string();
                        break;
                    }
                    continue;
                }
                Some(r) => r,
            };
            last_data = Instant::now();
            match next {
                Err(e) => {
                    last_err = format!("Network error: {}", e);
                    break;
                }
                Ok(None) => {
                    if unknown_len || written >= p.len {
                        attempt_ok = true;
                    } else {
                        last_err = format!("Connection closed early ({} of {} bytes)", written, p.len);
                    }
                    break;
                }
                Ok(Some(bytes)) => {
                    if bytes.is_empty() {
                        continue;
                    }
                    let remaining = if unknown_len {
                        bytes.len() as u64
                    } else {
                        p.len.saturating_sub(written)
                    };
                    let take = (bytes.len() as u64).min(remaining) as usize;
                    if take == 0 {
                        attempt_ok = true;
                        break;
                    }
                    let slice = &bytes[..take];
                    if let Err(e) = file.write_all(slice).await {
                        return ChunkOutcome::Failed(format!("Write failed: {}", e));
                    }
                    if !p.mgr.limiter.consume(slice.len() as u64, &p.cancel).await {
                        return ChunkOutcome::Cancelled;
                    }
                    written += take as u64;
                    shared.add_written(p.idx, take as u64);
                    if !unknown_len && written >= p.len {
                        attempt_ok = true;
                        break;
                    }
                    if is_cancelled(&p.cancel) {
                        return ChunkOutcome::Cancelled;
                    }
                }
            }
        }
        if attempt_ok {
            if let Err(e) = file.flush().await {
                return ChunkOutcome::Failed(format!("Flush failed: {}", e));
            }
            shared.mark_chunk_done(p.idx, written);
            return ChunkOutcome::Done;
        }
    }
    ChunkOutcome::Failed(last_err)
}

enum ResumeValidation {
    Unchanged,
    /// The remote file (size, validators, range support) changed → restart from 0.
    Changed,
    Cancelled,
    /// Transient failure (network, 5xx, 429): keep the saved state and try.
    Unknown(String),
    /// Permanent remote rejection (403/404/410): fail the resume right away.
    Rejected(String),
}

/// Compares saved progress metadata against what the server reports now.
/// Any mismatch means old and new bytes must not be mixed.
fn resume_mismatch(
    stored_total: u64,
    stored_chunked: bool,
    stored_etag: Option<&str>,
    stored_last_modified: Option<&str>,
    remote_total: u64,
    remote_ranged: bool,
    remote_etag: Option<&str>,
    remote_last_modified: Option<&str>,
) -> bool {
    if stored_total > 0 && remote_total > 0 && stored_total != remote_total {
        return true;
    }
    if stored_chunked && !remote_ranged {
        return true;
    }
    if let (Some(a), Some(b)) = (stored_etag, remote_etag) {
        if a != b {
            return true;
        }
    }
    if let (Some(a), Some(b)) = (stored_last_modified, remote_last_modified) {
        if a != b {
            return true;
        }
    }
    false
}

/// Before resuming, ask the server for one byte (headers only) and check the
/// saved layout is still valid for the remote file.
async fn validate_remote(
    client: &reqwest::Client,
    entry: &DirectEntry,
    cancel: &watch::Receiver<bool>,
) -> ResumeValidation {
    let entry_url = entry.url();
    let resp = match send_request(
        client,
        &entry_url,
        &entry.headers,
        Some("bytes=0-0".to_string()),
        Some(cancel),
    )
    .await
    {
        Ok(r) => r,
        Err(e) if e == CANCELLED_ERR => return ResumeValidation::Cancelled,
        Err(e) => return ResumeValidation::Unknown(e),
    };
    let status = resp.status();
    if status.as_u16() == 429 || status.as_u16() == 503 {
        return ResumeValidation::Unknown(format!("Server busy (HTTP {})", status.as_u16()));
    }
    if !status.is_success() {
        let msg = format!("HTTP {}", status);
        return if status.is_client_error() {
            ResumeValidation::Rejected(msg)
        } else {
            ResumeValidation::Unknown(msg)
        };
    }
    let (remote_total, remote_ranged) = if status.as_u16() == 206 {
        match parse_content_range(header_string(resp.headers(), "content-range").as_deref()) {
            Some((_, _, total)) if total > 0 => (total, true),
            _ => (resp.content_length().unwrap_or(0), true),
        }
    } else {
        (resp.content_length().unwrap_or(0), false)
    };
    let remote_etag = header_string(resp.headers(), "etag");
    let remote_lm = header_string(resp.headers(), "last-modified");
    let stored_etag = entry.etag.lock().ok().and_then(|g| g.clone());
    let stored_lm = entry.last_modified.lock().ok().and_then(|g| g.clone());
    let changed = resume_mismatch(
        entry.shared.total_size(),
        entry.chunk_size.load(Ordering::Acquire) > 0,
        stored_etag.as_deref(),
        stored_lm.as_deref(),
        remote_total,
        remote_ranged,
        remote_etag.as_deref(),
        remote_lm.as_deref(),
    );
    if changed {
        return ResumeValidation::Changed;
    }
    // Remember validators the saved state didn't have so a later resume can
    // still detect a changed file.
    if stored_etag.is_none() && remote_etag.is_some() {
        if let Ok(mut e) = entry.etag.lock() {
            *e = remote_etag;
        }
    }
    if stored_lm.is_none() && remote_lm.is_some() {
        if let Ok(mut l) = entry.last_modified.lock() {
            *l = remote_lm;
        }
    }
    ResumeValidation::Unchanged
}

/// Akwam `/download/<ts>/<token>/…` links expire. Re-fetch the watch page saved
/// as the download's `Referer` and, when it lists a fresh link for the same
/// file, adopt it on the entry. Returns the new URL when refreshed.
async fn refresh_expired_url(client: &reqwest::Client, entry: &DirectEntry) -> Option<String> {
    let referer = entry.source_page_url()?;
    let old = entry.url();
    let fresh = crate::akwam::refresh_expired_source_url(client, &referer, &old).await?;
    if canonical_url(&fresh) == canonical_url(&old) {
        return None;
    }
    entry.set_url(&fresh);
    Some(fresh)
}

enum ValidationAction {
    Proceed { start_fresh: bool },
    Stop(RunOutcome),
}

fn interpret_validation(entry: &DirectEntry, validation: ResumeValidation) -> ValidationAction {
    match validation {
        ResumeValidation::Unchanged => ValidationAction::Proceed { start_fresh: false },
        ResumeValidation::Changed => {
            eprintln!(
                "[direct-dl] {} remote file changed since it was saved; restarting from 0",
                entry.hash
            );
            ValidationAction::Proceed { start_fresh: true }
        }
        ResumeValidation::Cancelled => ValidationAction::Stop(RunOutcome::Paused),
        ResumeValidation::Rejected(e) => ValidationAction::Stop(RunOutcome::Failed(e)),
        ResumeValidation::Unknown(e) => {
            eprintln!(
                "[direct-dl] {} could not verify saved progress ({}); continuing with saved state",
                entry.hash, e
            );
            ValidationAction::Proceed { start_fresh: false }
        }
    }
}

fn is_rejected_status(err: &str) -> bool {
    err.starts_with("HTTP 4") && !err.starts_with("HTTP 429")
}

/// Probes the URL for a fresh start; if the server rejects it (expired token),
/// tries a refreshed link from the source page once before giving up.
async fn probe_with_refresh(
    entry: &Arc<DirectEntry>,
    mgr: &Arc<DirectDownloadManager>,
    cancel: &watch::Receiver<bool>,
) -> Result<Probe, String> {
    match probe_http(&mgr.client, entry, cancel).await {
        Ok(p) => Ok(p),
        Err(e) if e == CANCELLED_ERR => Err(e),
        Err(e) if is_rejected_status(&e) && refresh_expired_url(&mgr.client, entry).await.is_some() => {
            eprintln!(
                "[direct-dl] {} source link rejected ({}); refreshed it from the source page",
                entry.hash, e
            );
            entry.save_part_state(&mgr.db);
            entry.persist(&mgr.db);
            probe_http(&mgr.client, entry, cancel).await
        }
        Err(e) => Err(e),
    }
}

async fn run_http(
    entry: &Arc<DirectEntry>,
    mgr: &Arc<DirectDownloadManager>,
    cancel_rx: watch::Receiver<bool>,
) -> RunOutcome {
    let shared = &entry.shared;
    let resuming = shared.has_chunks() && entry.part_path.exists() && !shared.is_final();
    let mut ranged;
    let mut probe_resp: Option<reqwest::Response> = None;
    let mut start_fresh = !resuming;

    if resuming {
        let first = validate_remote(&mgr.client, entry, &cancel_rx).await;
        let first = match first {
            // Expired Akwam token: ask the watch page for a fresh link to the
            // same file, then validate again against the new URL.
            ResumeValidation::Rejected(e)
                if refresh_expired_url(&mgr.client, entry).await.is_some() =>
            {
                eprintln!(
                    "[direct-dl] {} source link rejected ({}); refreshed it from the source page",
                    entry.hash, e
                );
                entry.save_part_state(&mgr.db);
                entry.persist(&mgr.db);
                validate_remote(&mgr.client, entry, &cancel_rx).await
            }
            other => other,
        };
        match interpret_validation(entry, first) {
            ValidationAction::Proceed { start_fresh: fresh } => start_fresh = fresh,
            ValidationAction::Stop(outcome) => return outcome,
        }
        if entry.paused.load(Ordering::SeqCst) || is_cancelled(&cancel_rx) {
            return RunOutcome::Paused;
        }
    }

    if start_fresh {
        let probe = match probe_with_refresh(entry, mgr, &cancel_rx).await {
            Ok(p) => p,
            Err(e) if e == CANCELLED_ERR => return RunOutcome::Paused,
            Err(e) => {
                if entry.paused.load(Ordering::SeqCst) || is_cancelled(&cancel_rx) {
                    return RunOutcome::Paused;
                }
                return RunOutcome::Failed(e);
            }
        };
        if entry.paused.load(Ordering::SeqCst) || is_cancelled(&cancel_rx) {
            return RunOutcome::Paused;
        }
        // Fresh start: truncate (and preallocate when the size is known).
        match tokio::fs::File::create(&entry.part_path).await {
            Ok(f) => {
                if probe.total > 0 {
                    let _ = f.set_len(probe.total).await;
                }
            }
            Err(e) => return RunOutcome::Failed(format!("Cannot create part file: {}", e)),
        }
        if let Ok(mut e) = entry.etag.lock() {
            *e = probe.etag.clone();
        }
        if let Ok(mut l) = entry.last_modified.lock() {
            *l = probe.last_modified.clone();
        }
        ranged = probe.ranged;
        if ranged && probe.total >= MIN_CHUNKED_TOTAL {
            let workers = if probe.total >= LARGE_FILE_BYTES {
                LARGE_FILE_WORKERS
            } else {
                DEFAULT_WORKERS
            };
            let (chunk_size, layout) = plan_chunks(probe.total, true, workers);
            entry.chunk_size.store(chunk_size, Ordering::Release);
            shared.set_total_size(probe.total);
            shared.set_layout(&layout, &[]);
            if let Ok(mut item) = entry.item.lock() {
                item.size = probe.total as i64;
            }
            probe_resp = Some(probe.resp);
        } else {
            // Single-stream fallback (server ignored Range or the file is tiny):
            // the probe response body becomes chunk 0.
            let len = probe.total;
            entry.chunk_size.store(0, Ordering::Release);
            shared.set_total_size(probe.total);
            shared.set_layout(&[(0, len)], &[]);
            if probe.total > 0 {
                if let Ok(mut item) = entry.item.lock() {
                    item.size = probe.total as i64;
                }
            }
            probe_resp = Some(probe.resp);
        }
        entry.save_part_state(&mgr.db);
    } else {
        ranged = entry.chunk_size.load(Ordering::Acquire) > 0;
        // Partial chunk progress is kept in `shared`; workers resume from it.
        let total = shared.total_size();
        if total > 0 {
            if let Ok(f) = tokio::fs::OpenOptions::new()
                .write(true)
                .open(&entry.part_path)
                .await
            {
                let _ = f.set_len(total).await;
            }
        }
    }
    let _ = &mut ranged;

    let layout = shared.layout_snapshot();
    let mut pending: Vec<usize> = layout
        .iter()
        .enumerate()
        .filter(|(_, (_, _, done))| !*done)
        .map(|(i, _)| i)
        .collect();
    let mut in_flight: std::collections::HashSet<usize> = std::collections::HashSet::new();
    let mut set: tokio::task::JoinSet<(usize, ChunkOutcome)> = tokio::task::JoinSet::new();
    let mut first = probe_resp.take();

    let signal_cancel = || {
        if let Ok(rt) = entry.runtime.lock() {
            if let Some(tx) = rt.cancel.as_ref() {
                let _ = tx.send(true);
            }
        }
    };

    let mut first_error: Option<String> = None;
    let mut cancelled = is_cancelled(&cancel_rx) || entry.paused.load(Ordering::SeqCst);
    if cancelled {
        set.abort_all();
    }
    let mut cancel_watch = cancel_rx.clone();
    let mut tick = tokio::time::interval(Duration::from_millis(250));
    tick.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Skip);
    loop {
        if !cancelled {
            // Spawn what may run right now: everything normally, or only the
            // lowest incomplete chunks while a stream client needs data.
            let streaming = shared.streaming_now();
            let mut still = Vec::new();
            for idx in pending.drain(..) {
                if in_flight.contains(&idx) {
                    continue;
                }
                if streaming
                    && (!shared.is_stream_head(idx, STREAM_WORKERS)
                        || in_flight.len() >= STREAM_WORKERS)
                {
                    still.push(idx);
                    continue;
                }
                let (start, len, _) = layout[idx];
                let first_resp = if idx == 0 { first.take() } else { None };
                in_flight.insert(idx);
                let params = WorkerParams {
                    entry: entry.clone(),
                    mgr: mgr.clone(),
                    idx,
                    start,
                    len,
                    ranged,
                    first: first_resp,
                    cancel: cancel_rx.clone(),
                };
                set.spawn(async move { (idx, run_worker(params).await) });
            }
            pending = still;
        }
        if set.is_empty() && (pending.is_empty() || cancelled) {
            break;
        }
        tokio::select! {
            biased;
            _ = cancel_watch.changed(), if !cancelled => {
                // Pause/delete (or a fatal worker error above): stop waiting on
                // network I/O immediately instead of letting workers finish
                // their in-flight chunks.
                cancelled = true;
                pending.clear();
                set.abort_all();
            }
            _ = tick.tick() => {
                // Re-evaluate streaming priority / deferred chunks.
            }
            joined = set.join_next(), if !set.is_empty() => {
                match joined {
                    Some(Ok((idx, ChunkOutcome::Done))) => {
                        in_flight.remove(&idx);
                    }
                    Some(Ok((idx, ChunkOutcome::Deferred))) => {
                        in_flight.remove(&idx);
                        pending.push(idx);
                        pending.sort_unstable();
                    }
                    Some(Ok((_, ChunkOutcome::Cancelled))) => {
                        cancelled = true;
                        pending.clear();
                        set.abort_all();
                    }
                    Some(Ok((_, ChunkOutcome::Failed(e)))) => {
                        if first_error.is_none() {
                            first_error = Some(e);
                        }
                        if !entry.paused.load(Ordering::SeqCst) {
                            signal_cancel();
                            cancelled = true;
                            pending.clear();
                            set.abort_all();
                        }
                    }
                    Some(Err(e)) => {
                        if !cancelled
                            && !entry.paused.load(Ordering::SeqCst)
                            && first_error.is_none()
                        {
                            first_error = Some(format!("Worker task failed: {}", e));
                            signal_cancel();
                            cancelled = true;
                            pending.clear();
                            set.abort_all();
                        }
                    }
                    None => {}
                }
            }
        }
    }

    if let Some(err) = first_error {
        if entry.paused.load(Ordering::SeqCst) {
            return RunOutcome::Paused;
        }
        return RunOutcome::Failed(err);
    }
    if entry.paused.load(Ordering::SeqCst) || cancelled {
        return RunOutcome::Paused;
    }
    let flags = shared.completed_flags();
    let all_done = !flags.is_empty() && flags.iter().all(|d| *d);
    if !all_done {
        return RunOutcome::Failed("Download stopped before all chunks completed".to_string());
    }
    let total = shared.total_size();
    let downloaded = shared.downloaded_bytes();
    if total > 0 && downloaded < total {
        return RunOutcome::Failed(format!(
            "Download incomplete ({} of {} bytes)",
            downloaded, total
        ));
    }
    RunOutcome::Complete
}

// ---------------------------------------------------------------------------
// Native HLS download
// ---------------------------------------------------------------------------

fn seg_path(out: &Path, idx: usize) -> PathBuf {
    segments_dir_for(out).join(format!("seg-{}", idx))
}

fn init_seg_path(out: &Path) -> PathBuf {
    segments_dir_for(out).join("init")
}

fn resolve_url(base: &str, raw: &str) -> Option<String> {
    let raw = raw.trim();
    if raw.is_empty() {
        return None;
    }
    match reqwest::Url::parse(raw) {
        Ok(u) => Some(u.to_string()),
        Err(_) => reqwest::Url::parse(base)
            .ok()
            .and_then(|b| b.join(raw).ok())
            .map(|u| u.to_string()),
    }
}

fn attr_value(line: &str, key: &str) -> Option<String> {
    let needle = format!("{}=", key);
    let mut search_from = 0usize;
    while let Some(rel) = line[search_from..].find(&needle) {
        let idx = search_from + rel;
        let boundary_ok = idx == 0
            || matches!(line.as_bytes()[idx - 1], b',' | b':' | b' ');
        if boundary_ok {
            let rest = &line[idx + needle.len()..];
            if let Some(stripped) = rest.strip_prefix('"') {
                let end = stripped.find('"')?;
                return Some(stripped[..end].to_string());
            }
            let end = rest.find(',').unwrap_or(rest.len());
            return Some(rest[..end].trim().to_string());
        }
        search_from = idx + needle.len();
    }
    None
}

fn parse_master_playlist(text: &str) -> Option<(u64, String)> {
    let mut best: Option<(u64, String)> = None;
    let mut pending_bw: Option<u64> = None;
    for line in text.lines() {
        let t = line.trim();
        if t.is_empty() {
            continue;
        }
        if let Some(rest) = t.strip_prefix("#EXT-X-STREAM-INF:") {
            pending_bw = attr_value(rest, "BANDWIDTH")
                .and_then(|v| v.parse::<u64>().ok())
                .or_else(|| attr_value(rest, "AVERAGE-BANDWIDTH").and_then(|v| v.parse::<u64>().ok()));
            continue;
        }
        if t.starts_with('#') {
            continue;
        }
        if let Some(bw) = pending_bw.take() {
            let better = match &best {
                Some((b, _)) => bw > *b,
                None => true,
            };
            if better {
                best = Some((bw, t.to_string()));
            }
        }
    }
    best
}

struct MediaPlaylist {
    segments: Vec<String>,
    init_url: Option<String>,
    ext: String,
    encrypted: bool,
}

fn parse_media_playlist(text: &str, base_url: &str) -> MediaPlaylist {
    let mut segments = Vec::new();
    let mut init_url = None;
    let mut encrypted = false;
    let mut seg_ext_hint = String::new();
    for line in text.lines() {
        let t = line.trim();
        if t.is_empty() {
            continue;
        }
        if t.starts_with("#EXT-X-KEY:") {
            if let Some(method) = attr_value(t, "METHOD") {
                if !method.eq_ignore_ascii_case("NONE") {
                    encrypted = true;
                }
            }
            continue;
        }
        if t.starts_with("#EXT-X-MAP:") {
            if let Some(uri) = attr_value(t, "URI") {
                init_url = resolve_url(base_url, &uri);
            }
            continue;
        }
        if t.starts_with('#') {
            continue;
        }
        if let Some(u) = resolve_url(base_url, t) {
            if seg_ext_hint.is_empty() {
                if let Some(path) = reqwest::Url::parse(&u).ok().map(|x| x.path().to_string()) {
                    let lower = path.to_ascii_lowercase();
                    if lower.ends_with(".m4s") || lower.ends_with(".mp4") {
                        seg_ext_hint = "mp4".to_string();
                    } else if lower.ends_with(".ts") {
                        seg_ext_hint = "ts".to_string();
                    }
                }
            }
            segments.push(u);
        }
    }
    let ext = if init_url.is_some() || seg_ext_hint == "mp4" {
        "mp4".to_string()
    } else {
        "ts".to_string()
    };
    MediaPlaylist {
        segments,
        init_url,
        ext,
        encrypted,
    }
}

async fn fetch_text(
    client: &reqwest::Client,
    url: &str,
    headers: &HashMap<String, String>,
    cancel: &watch::Receiver<bool>,
) -> Result<(String, String), String> {
    let mut last_err = String::from("Request failed");
    for attempt in 0..3u32 {
        if is_cancelled(cancel) {
            return Err(CANCELLED_ERR.to_string());
        }
        if attempt > 0 {
            let mut c = cancel.clone();
            tokio::select! {
                _ = c.changed() => return Err(CANCELLED_ERR.to_string()),
                _ = tokio::time::sleep(Duration::from_millis(500 * attempt as u64)) => {}
            }
        }
        match send_request(client, url, headers, None, Some(cancel)).await {
            Err(e) if e == CANCELLED_ERR => return Err(e),
            Ok(resp) => {
                let status = resp.status();
                if !status.is_success() {
                    last_err = format!("HTTP {} for playlist", status);
                    if status.is_client_error() {
                        break;
                    }
                    continue;
                }
                let final_url = resp.url().to_string();
                let mut c = cancel.clone();
                let body = tokio::select! {
                    _ = c.changed() => return Err(CANCELLED_ERR.to_string()),
                    r = tokio::time::timeout(HEADER_TIMEOUT, resp.text()) => match r {
                        Ok(Ok(text)) => Ok(text),
                        Ok(Err(e)) => Err(format!("Failed to read playlist: {}", e)),
                        Err(_) => Err("Timed out reading playlist".to_string()),
                    },
                };
                match body {
                    Ok(text) => return Ok((text, final_url)),
                    Err(e) => last_err = e,
                }
            }
            Err(e) => last_err = e,
        }
    }
    Err(last_err)
}

async fn resolve_media_playlist(
    client: &reqwest::Client,
    entry: &DirectEntry,
    cancel: &watch::Receiver<bool>,
) -> Result<MediaPlaylist, String> {
    let entry_url = entry.url();
    let (mut text, mut base) = fetch_text(client, &entry_url, &entry.headers, cancel).await?;
    for _ in 0..3 {
        if is_cancelled(cancel) {
            return Err(CANCELLED_ERR.to_string());
        }
        if text.contains("#EXT-X-STREAM-INF") {
            let Some((_bw, variant)) = parse_master_playlist(&text) else {
                return Err("HLS master playlist has no playable variant".to_string());
            };
            let Some(variant_url) = resolve_url(&base, &variant) else {
                return Err("Could not resolve HLS variant URL".to_string());
            };
            let (next_text, next_base) =
                fetch_text(client, &variant_url, &entry.headers, cancel).await?;
            text = next_text;
            base = next_base;
        } else {
            break;
        }
    }
    let playlist = parse_media_playlist(&text, &base);
    if playlist.encrypted {
        return Err("This HLS stream is encrypted (AES-128) and cannot be downloaded natively.".to_string());
    }
    if playlist.segments.is_empty() {
        return Err("HLS playlist contains no segments".to_string());
    }
    Ok(playlist)
}

async fn fetch_bytes_to_file(
    client: &reqwest::Client,
    url: &str,
    headers: &HashMap<String, String>,
    dest: &Path,
    limiter: &RateLimiter,
    cancel: &watch::Receiver<bool>,
) -> Result<u64, String> {
    let mut last_err = String::from("Segment download failed");
    for attempt in 0..=MAX_RETRIES {
        if is_cancelled(cancel) {
            return Err(CANCELLED_ERR.to_string());
        }
        if attempt > 0 {
            let mut c = cancel.clone();
            tokio::select! {
                _ = c.changed() => return Err(CANCELLED_ERR.to_string()),
                _ = tokio::time::sleep(Duration::from_millis(400 * (1u64 << (attempt - 1).min(4)) + 100)) => {}
            }
        }
        let mut resp = match send_request(client, url, headers, None, Some(cancel)).await {
            Ok(r) => r,
            Err(e) if e == CANCELLED_ERR => return Err(e),
            Err(e) => {
                last_err = e;
                continue;
            }
        };
        let status = resp.status();
        if status.as_u16() == 429 || status.as_u16() == 503 {
            last_err = format!("Server busy (HTTP {})", status.as_u16());
            continue;
        }
        if !status.is_success() {
            last_err = format!("HTTP {}", status);
            if status.is_client_error() {
                break;
            }
            continue;
        }
        let mut file = match tokio::fs::File::create(dest).await {
            Ok(f) => f,
            Err(e) => return Err(format!("Cannot create segment file: {}", e)),
        };
        let mut written = 0u64;
        let mut ok = false;
        loop {
            if is_cancelled(cancel) {
                let _ = tokio::fs::remove_file(dest).await;
                return Err(CANCELLED_ERR.to_string());
            }
            let mut c = cancel.clone();
            let next = tokio::select! {
                _ = c.changed() => {
                    let _ = tokio::fs::remove_file(dest).await;
                    return Err(CANCELLED_ERR.to_string());
                }
                r = tokio::time::timeout(STALL_TIMEOUT, resp.chunk()) => r,
            };
            match next {
                Err(_) => {
                    last_err = "Segment connection stalled".to_string();
                    break;
                }
                Ok(Err(e)) => {
                    last_err = format!("Network error: {}", e);
                    break;
                }
                Ok(Ok(None)) => {
                    ok = written > 0;
                    if !ok {
                        last_err = "Empty segment response".to_string();
                    }
                    break;
                }
                Ok(Ok(Some(bytes))) => {
                    if bytes.is_empty() {
                        continue;
                    }
                    if let Err(e) = file.write_all(&bytes).await {
                        return Err(format!("Write failed: {}", e));
                    }
                    if !limiter.consume(bytes.len() as u64, cancel).await {
                        let _ = tokio::fs::remove_file(dest).await;
                        return Err(CANCELLED_ERR.to_string());
                    }
                    written += bytes.len() as u64;
                }
            }
        }
        if ok {
            if let Err(e) = file.flush().await {
                return Err(format!("Flush failed: {}", e));
            }
            return Ok(written);
        }
        let _ = tokio::fs::remove_file(dest).await;
    }
    Err(last_err)
}

/// Resolves the media playlist; if the server rejects the URL (expired
/// token), refreshes the entry URL from the source page once and retries.
async fn resolve_playlist_with_refresh(
    entry: &Arc<DirectEntry>,
    mgr: &Arc<DirectDownloadManager>,
    cancel: &watch::Receiver<bool>,
) -> Result<MediaPlaylist, String> {
    match resolve_media_playlist(&mgr.client, entry, cancel).await {
        Ok(p) => Ok(p),
        Err(e) if e == CANCELLED_ERR => Err(e),
        Err(e) if is_rejected_status(&e) && refresh_expired_url(&mgr.client, entry).await.is_some() => {
            eprintln!(
                "[direct-dl] {} playlist link rejected ({}); refreshed it from the source page",
                entry.hash, e
            );
            entry.save_part_state(&mgr.db);
            entry.persist(&mgr.db);
            resolve_media_playlist(&mgr.client, entry, cancel).await
        }
        Err(e) => Err(e),
    }
}

/// Merges a freshly resolved playlist into a saved HLS plan. Same segment
/// count keeps the completed flags (only the URLs changed); a different
/// count means the playlist itself changed, so the plan restarts (second
/// return value `true` — caller deletes the stale segment files).
fn hls_media_name(raw: &str) -> String {
    if let Ok(u) = reqwest::Url::parse(raw) {
        if let Some(seg) = u.path_segments().and_then(|mut s| s.next_back()) {
            return seg.to_ascii_lowercase();
        }
    }
    raw.split(['?', '#'])
        .next()
        .unwrap_or("")
        .rsplit('/')
        .next()
        .unwrap_or("")
        .to_ascii_lowercase()
}

fn reconcile_hls_plan(old: &HlsPlan, fresh: &MediaPlaylist) -> (HlsPlan, bool) {
    let same_count = old.segments.len() == fresh.segments.len();
    // A rotated token (path prefix or query) keeps the segment file names;
    // a regenerated playlist usually renames them, so treat that as a
    // different layout rather than mixing old and new media.
    let same_layout = same_count
        && fresh.segments.first().is_some_and(|first| {
            hls_media_name(&old.segments[0]) == hls_media_name(first)
                && old
                    .segments
                    .last()
                    .zip(fresh.segments.last())
                    .map(|(a, b)| hls_media_name(a) == hls_media_name(b))
                    .unwrap_or(true)
        });
    let reset = !same_layout;
    let mut completed = if reset {
        Vec::new()
    } else {
        old.completed.clone()
    };
    completed.resize(fresh.segments.len(), false);
    (
        HlsPlan {
            segments: fresh.segments.clone(),
            init_url: fresh.init_url.clone(),
            ext: fresh.ext.clone(),
            completed,
            bytes: if reset { 0 } else { old.bytes },
        },
        reset,
    )
}

/// Re-fetches the playlist (refreshing the entry URL first if it was
/// rejected) and reconciles it with the saved plan. Returns `true` when the
/// plan actually changed and the missing segments should be retried.
async fn refresh_hls_plan(
    entry: &Arc<DirectEntry>,
    mgr: &Arc<DirectDownloadManager>,
    cancel: &watch::Receiver<bool>,
) -> bool {
    let playlist = match resolve_playlist_with_refresh(entry, mgr, cancel).await {
        Ok(p) => p,
        Err(_) => return false,
    };
    let old = match entry
        .hls
        .lock()
        .ok()
        .and_then(|g| g.as_ref().map(|p| p.clone_hls()))
    {
        Some(p) => p,
        None => return false,
    };
    let (new_plan, reset) = reconcile_hls_plan(&old, &playlist);
    let init_changed = match (&old.init_url, &new_plan.init_url) {
        (Some(a), Some(b)) => canonical_url(a) != canonical_url(b),
        (None, None) => false,
        _ => true,
    };
    if !reset && !init_changed && new_plan.segments == old.segments {
        return false;
    }
    let segs_dir = segments_dir_for(&entry.out_path);
    let _ = std::fs::create_dir_all(&segs_dir);
    if reset {
        for i in 0..old.segments.len() {
            let _ = std::fs::remove_file(seg_path(&entry.out_path, i));
        }
        let _ = std::fs::remove_file(init_seg_path(&entry.out_path));
    } else if init_changed {
        let _ = std::fs::remove_file(init_seg_path(&entry.out_path));
    }
    if let Ok(mut g) = entry.hls.lock() {
        *g = Some(new_plan);
    }
    entry.save_part_state(&mgr.db);
    entry.persist(&mgr.db);
    true
}

fn error_has_rejected_status(err: &str) -> bool {
    let tail = err.rsplit(": ").next().unwrap_or(err);
    is_rejected_status(tail)
}

async fn run_hls(
    entry: &Arc<DirectEntry>,
    mgr: &Arc<DirectDownloadManager>,
    mut cancel_rx: watch::Receiver<bool>,
) -> RunOutcome {
    // One refresh attempt per run; a second rejection means the source is
    // genuinely unavailable, so fail visibly rather than loop.
    let mut refresh_used = false;
    loop {
    // Ensure we have a plan (fresh or resumed).
    let existing = entry.hls.lock().ok().and_then(|g| g.as_ref().map(|p| p.clone_hls()));
    let plan = match existing {
        Some(p) if !p.segments.is_empty() => p,
        _ => {
            let playlist = match resolve_playlist_with_refresh(entry, mgr, &cancel_rx).await {
                Ok(p) => p,
                Err(e) => {
                    if e == CANCELLED_ERR
                        || entry.paused.load(Ordering::SeqCst)
                        || is_cancelled(&cancel_rx)
                    {
                        return RunOutcome::Paused;
                    }
                    return RunOutcome::Failed(e);
                }
            };
            let segs_dir = segments_dir_for(&entry.out_path);
            if let Err(e) = std::fs::create_dir_all(&segs_dir) {
                return RunOutcome::Failed(format!("Cannot create segment directory: {}", e));
            }
            let count = playlist.segments.len();
            let new_plan = HlsPlan {
                segments: playlist.segments,
                init_url: playlist.init_url,
                ext: playlist.ext,
                completed: vec![false; count],
                bytes: 0,
            };
            entry.hls.lock().map(|mut g| *g = Some(new_plan.clone_hls())).ok();
            entry.save_part_state(&mgr.db);
            new_plan
        }
    };

    let seg_count = plan.segments.len();
    let ext = plan.ext.clone();
    let init_url = plan.init_url.clone();
    let sem = Arc::new(Semaphore::new(HLS_SEGMENT_CONCURRENCY));
    let mut tasks: tokio::task::JoinSet<(usize, Result<(), String>, u64)> =
        tokio::task::JoinSet::new();

    let mut total_bytes: u64 = (0..seg_count)
        .filter(|i| plan.completed[*i])
        .filter_map(|i| std::fs::metadata(seg_path(&entry.out_path, i)).ok())
        .map(|m| m.len())
        .sum();
    {
        if let Ok(mut g) = entry.hls.lock() {
            if let Some(p) = g.as_mut() {
                p.bytes = total_bytes;
            }
        }
    }

    for idx in 0..seg_count {
        if plan.completed[idx] {
            continue;
        }
        let entry_c = entry.clone();
        let mgr_c = mgr.clone();
        let seg_url = plan.segments[idx].clone();
        let cancel = cancel_rx.clone();
        let sem_c = sem.clone();
        let dest = seg_path(&entry.out_path, idx);
        tasks.spawn(async move {
            let _permit = {
                let mut c = cancel.clone();
                tokio::select! {
                    _ = c.changed() => return (idx, Err(CANCELLED_ERR.to_string()), 0u64),
                    p = sem_c.acquire() => match p {
                        Ok(p) => p,
                        Err(_) => return (idx, Err("Segment queue closed".to_string()), 0u64),
                    },
                }
            };
            let res = fetch_bytes_to_file(
                &mgr_c.client,
                &seg_url,
                &entry_c.headers,
                &dest,
                &mgr_c.limiter,
                &cancel,
            )
            .await;
            match res {
                Ok(n) => (idx, Ok(()), n),
                Err(e) => (idx, Err(e), 0),
            }
        });
    }

    // Init segment (fMP4) downloaded first, best-effort alongside segments.
    let init_dest = init_seg_path(&entry.out_path);
    let mut init_error: Option<String> = None;
    if let Some(ref iu) = init_url {
        if !init_dest.exists() {
            let dest = init_dest.clone();
            let client = mgr.client.clone();
            let headers = entry.headers.clone();
            let limiter = mgr.limiter.clone();
            let cancel = cancel_rx.clone();
            match fetch_bytes_to_file(&client, iu, &headers, &dest, &limiter, &cancel).await {
                Ok(_) => {}
                Err(e) if e == CANCELLED_ERR => return RunOutcome::Paused,
                Err(e) => {
                    init_error = Some(format!("Failed to download HLS init segment: {}", e));
                }
            }
        }
    }
    if let Some(err) = init_error {
        tasks.abort_all();
        if !entry.paused.load(Ordering::SeqCst)
            && error_has_rejected_status(&err)
            && try_refresh_hls(entry, mgr, &mut refresh_used, &mut cancel_rx).await
        {
            continue;
        }
        return RunOutcome::Failed(err);
    }

    let mut first_error: Option<String> = None;
    let mut cancelled = is_cancelled(&cancel_rx) || entry.paused.load(Ordering::SeqCst);
    if cancelled {
        tasks.abort_all();
    }
    let mut cancel_watch = cancel_rx.clone();
    while !tasks.is_empty() {
        tokio::select! {
            biased;
            _ = cancel_watch.changed(), if !cancelled => {
                cancelled = true;
                tasks.abort_all();
            }
            joined = tasks.join_next() => {
                match joined {
                    Some(Ok((idx, Ok(()), n))) => {
                        total_bytes += n;
                        if let Ok(mut g) = entry.hls.lock() {
                            if let Some(p) = g.as_mut() {
                                if let Some(slot) = p.completed.get_mut(idx) {
                                    *slot = true;
                                }
                                p.bytes = total_bytes;
                            }
                        }
                        let done_count = entry
                            .hls
                            .lock()
                            .ok()
                            .and_then(|g| g.as_ref().map(|p| p.completed.iter().filter(|d| **d).count()))
                            .unwrap_or(0);
                        if let Ok(mut item) = entry.item.lock() {
                            if item.state == "downloading" {
                                item.progress = ((done_count as f64 / seg_count.max(1) as f64) * 0.99).min(0.99);
                                item.size = total_bytes as i64;
                            }
                        }
                        entry.save_part_state(&mgr.db);
                    }
                    Some(Ok((_idx, Err(e), _))) => {
                        if e == CANCELLED_ERR {
                            cancelled = true;
                            tasks.abort_all();
                        } else if first_error.is_none() {
                            first_error = Some(e);
                            if let Ok(rt) = entry.runtime.lock() {
                                if let Some(tx) = rt.cancel.as_ref() {
                                    let _ = tx.send(true);
                                }
                            }
                            cancelled = true;
                            tasks.abort_all();
                        }
                    }
                    Some(Err(e)) => {
                        if !cancelled && !entry.paused.load(Ordering::SeqCst) && first_error.is_none() {
                            first_error = Some(format!("Segment task failed: {}", e));
                        }
                        if !cancelled {
                            cancelled = true;
                            tasks.abort_all();
                        }
                    }
                    None => break,
                }
            }
        }
    }
    // Update progress by completed segment count.
    let completed_count = entry
        .hls
        .lock()
        .ok()
        .and_then(|g| g.as_ref().map(|p| p.completed.iter().filter(|d| **d).count()))
        .unwrap_or(0);
    if let Ok(mut item) = entry.item.lock() {
        if item.state == "downloading" {
            item.progress = ((completed_count as f64 / seg_count.max(1) as f64) * 0.99).min(0.99);
            item.size = total_bytes as i64;
        }
    }

    if let Some(err) = first_error {
        if entry.paused.load(Ordering::SeqCst) {
            return RunOutcome::Paused;
        }
        // Expired segment/playlist links: re-resolve the playlist once and
        // retry the missing segments (saved segments are kept when the
        // playlist layout is unchanged).
        if error_has_rejected_status(&err)
            && try_refresh_hls(entry, mgr, &mut refresh_used, &mut cancel_rx).await
        {
            continue;
        }
        return RunOutcome::Failed(err);
    }
    if entry.paused.load(Ordering::SeqCst) || cancelled {
        return RunOutcome::Paused;
    }

    // Concatenate init + segments in order into `.part`.
    let _ = tokio::fs::File::create(&entry.part_path).await;
    let mut out = match tokio::fs::OpenOptions::new()
        .write(true)
        .create(true)
        .truncate(true)
        .open(&entry.part_path)
        .await
    {
        Ok(f) => f,
        Err(e) => return RunOutcome::Failed(format!("Cannot create output file: {}", e)),
    };
    let mut sources: Vec<PathBuf> = Vec::new();
    if init_url.is_some() {
        sources.push(init_dest);
    }
    for i in 0..seg_count {
        sources.push(seg_path(&entry.out_path, i));
    }
    let mut buf = vec![0u8; 256 * 1024];
    for src in sources {
        let mut f = match tokio::fs::File::open(&src).await {
            Ok(f) => f,
            Err(e) => return RunOutcome::Failed(format!("Missing HLS segment {}: {}", src.display(), e)),
        };
        loop {
            if entry.paused.load(Ordering::SeqCst) {
                return RunOutcome::Paused;
            }
            match f.read(&mut buf).await {
                Ok(0) => break,
                Ok(n) => {
                    if let Err(e) = out.write_all(&buf[..n]).await {
                        return RunOutcome::Failed(format!("Failed writing output: {}", e));
                    }
                }
                Err(e) => return RunOutcome::Failed(format!("Failed reading segment: {}", e)),
            }
        }
    }
    if let Err(e) = out.flush().await {
        return RunOutcome::Failed(format!("Failed flushing output: {}", e));
    }
    drop(out);
    // Remember the container kind for finalization.
    if let Ok(mut g) = entry.hls.lock() {
        if let Some(p) = g.as_mut() {
            p.ext = ext;
        }
    }
    let _ = entry.save_part_state(&mgr.db);
    return RunOutcome::Complete;
    }
}

/// Tries to refresh the HLS plan once: re-resolves the playlist with a fresh
/// (uncancelled) channel, installs that channel so pause still works on the
/// retry, and reports whether the run should retry the missing segments.
async fn try_refresh_hls(
    entry: &Arc<DirectEntry>,
    mgr: &Arc<DirectDownloadManager>,
    refresh_used: &mut bool,
    cancel_rx: &mut watch::Receiver<bool>,
) -> bool {
    if *refresh_used {
        return false;
    }
    let (tx, rx) = watch::channel(false);
    if !refresh_hls_plan(entry, mgr, &rx).await {
        return false;
    }
    if entry.paused.load(Ordering::SeqCst) {
        return false;
    }
    *refresh_used = true;
    if let Ok(mut rt) = entry.runtime.lock() {
        rt.cancel = Some(tx);
    }
    *cancel_rx = rx;
    true
}

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn plans_parallel_chunks_for_large_files() {
        let total = 700 * 1024 * 1024u64;
        let (cs, layout) = plan_chunks(total, true, 8);
        assert!(cs >= MIN_CHUNK && cs <= MAX_CHUNK);
        assert!(layout.len() >= 8);
        assert_eq!(layout.first().unwrap().0, 0);
        assert_eq!(layout.iter().map(|(_, l)| l).sum::<u64>(), total);
        let mut expected = 0;
        for (start, len) in &layout {
            assert_eq!(*start, expected);
            expected += len;
        }
    }

    #[test]
    fn small_or_non_ranged_files_use_single_chunk() {
        assert_eq!(plan_chunks(1024, true, 8), (0, vec![(0, 1024)]));
        assert_eq!(plan_chunks(50 * 1024 * 1024, false, 8), (0, vec![(0, 50 * 1024 * 1024)]));
    }

    #[test]
    fn parses_content_range() {
        assert_eq!(
            parse_content_range(Some("bytes 0-1048575/734003200")),
            Some((0, 1048575, 734003200))
        );
        assert_eq!(parse_content_range(Some("bytes */100")), None);
        assert_eq!(parse_content_range(None), None);
    }

    #[test]
    fn canonical_url_strips_fragments_tracking_and_sorts_query() {
        let a = canonical_url("HTTPS://CDN.Example.com:443/file.mp4?b=2&a=1&utm_source=x#frag");
        assert_eq!(a, "https://cdn.example.com/file.mp4?a=1&b=2");
        let b = canonical_url("https://cdn.example.com/file.mp4?a=1&b=2&fbclid=zzz");
        assert_eq!(a, b);
    }

    #[test]
    fn availability_tracks_chunk_progress() {
        let shared = StreamShared::new(PathBuf::from("a.part"), PathBuf::from("a.mp4"));
        shared.set_total_size(10_000);
        shared.set_layout(&[(0, 4_000), (4_000, 4_000), (8_000, 2_000)], &[false, false, false]);
        assert_eq!(shared.available_end(0), 0);
        shared.add_written(0, 1500);
        assert_eq!(shared.available_end(0), 1500);
        assert_eq!(shared.available_end(1500), 1500);
        // A finished later chunk is readable on its own even while chunk 0 is short.
        shared.add_written(2, 500);
        assert_eq!(shared.available_end(8_100), 8_500);
        // Partial progress survives a layout restore (pause/resume): resume
        // continues mid-chunk instead of losing what was already written.
        let snap = shared.written_snapshot();
        assert_eq!(snap, vec![1_500, 0, 500]);
        let restored = StreamShared::new(PathBuf::from("b.part"), PathBuf::from("b.mp4"));
        restored.set_total_size(10_000);
        restored.set_layout_with_written(
            &[(0, 4_000), (4_000, 4_000), (8_000, 2_000)],
            &[false, false, false],
            &snap,
        );
        assert_eq!(restored.written_of(0), 1_500);
        assert_eq!(restored.available_end(0), 1_500);
        assert_eq!(restored.downloaded_bytes(), 2_000);
        // Out-of-range written counts are clamped; completed chunks are full.
        restored.set_layout_with_written(
            &[(0, 4_000), (4_000, 2_000)],
            &[true, false],
            &[0, 99_999],
        );
        assert_eq!(restored.written_of(0), 4_000);
        assert_eq!(restored.written_of(1), 2_000);
        shared.mark_chunk_done(0, 4_000);
        assert_eq!(shared.available_end(3_999), 4_000);
        assert_eq!(shared.available_end(4_000), 4_000);
        // Availability extends across completed chunks into the next partial one.
        shared.add_written(1, 700);
        assert_eq!(shared.available_end(0), 4_700);
        assert_eq!(shared.available_end(4_100), 4_700);
        shared.mark_chunk_done(1, 4_000);
        assert_eq!(shared.available_end(0), 8_500);
    }

    #[test]
    fn stream_head_is_lowest_incomplete_chunks() {
        let shared = Arc::new(StreamShared::new(
            PathBuf::from("c.part"),
            PathBuf::from("c.mp4"),
        ));
        shared.set_total_size(6_000);
        shared.set_layout(
            &[(0, 1_000), (1_000, 1_000), (2_000, 1_000), (3_000, 1_000), (4_000, 1_000), (5_000, 1_000)],
            &[true, false, false, false, false, false],
        );
        // Chunk 0 is done, so the head window is chunks 1..=3 (k = 3).
        assert!(!shared.is_stream_head(0, 3));
        assert!(shared.is_stream_head(1, 3));
        assert!(shared.is_stream_head(3, 3));
        assert!(!shared.is_stream_head(4, 3));
        // No demand => no streaming priority.
        assert!(!shared.streaming_now());
        shared.note_stream_demand();
        assert!(shared.streaming_now());
        // Client guard ends demand on drop (after the short grace window).
        let guard = shared.client_guard();
        assert_eq!(shared.stream_clients.load(Ordering::Acquire), 1);
        drop(guard);
        assert_eq!(shared.stream_clients.load(Ordering::Acquire), 0);
    }

    #[test]
    fn parses_hls_master_variant_and_media_playlist() {
        let master = "#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=800000\nlow.m3u8\n#EXT-X-STREAM-INF:BANDWIDTH=2400000,RESOLUTION=1280x720\nhigh/index.m3u8\n";
        let (bw, uri) = parse_master_playlist(master).expect("variant");
        assert_eq!(bw, 2_400_000);
        assert_eq!(uri, "high/index.m3u8");

        let media = "#EXTM3U\n#EXT-X-MAP:URI=\"init.mp4\"\n#EXTINF:6.0,\nseg-1.m4s\n#EXTINF:6.0,\nhttps://cdn.example.com/seg-2.m4s\n#EXT-X-ENDLIST\n";
        let pl = parse_media_playlist(media, "https://cdn.example.com/path/index.m3u8");
        assert!(!pl.encrypted);
        assert_eq!(pl.ext, "mp4");
        assert_eq!(pl.init_url.as_deref(), Some("https://cdn.example.com/path/init.mp4"));
        assert_eq!(pl.segments.len(), 2);
        assert_eq!(pl.segments[0], "https://cdn.example.com/path/seg-1.m4s");
        assert_eq!(pl.segments[1], "https://cdn.example.com/seg-2.m4s");

        let enc = "#EXTM3U\n#EXT-X-KEY:METHOD=AES-128,URI=\"k\"\n#EXTINF:6,\na.ts\n";
        assert!(parse_media_playlist(enc, "https://x/y.m3u8").encrypted);
    }

    #[tokio::test]
    async fn rate_limiter_terminates_for_chunks_larger_than_budget() {
        // Regression: the old fixed-size token bucket (cap = 0.5 * limit) could
        // never satisfy a chunk larger than its cap and spun forever, stalling
        // downloads at 0 KB/s and hanging pause.
        let lim = RateLimiter::new();
        lim.set_kbps(2048); // 2 MB/s
        let (_tx, rx) = watch::channel(false);
        let t = Instant::now();
        // 2x the per-second budget: must still terminate.
        let ok = tokio::time::timeout(Duration::from_secs(10), lim.consume(4 * 1024 * 1024, &rx))
            .await
            .expect("limiter must terminate for oversized chunks");
        assert!(ok);
        assert!(
            t.elapsed() >= Duration::from_millis(900),
            "oversized chunk should be paced, took {:?}",
            t.elapsed()
        );
    }

    #[tokio::test]
    async fn rate_limiter_wait_is_cancellable() {
        let lim = Arc::new(RateLimiter::new());
        lim.set_kbps(8); // 8 KB/s → 1 MB would take ~128s
        let (tx, rx) = watch::channel(false);
        let t = Instant::now();
        tokio::spawn(async move {
            tokio::time::sleep(Duration::from_millis(50)).await;
            let _ = tx.send(true);
        });
        let ok = tokio::time::timeout(
            Duration::from_secs(2),
            lim.consume(1024 * 1024, &rx),
        )
        .await
        .expect("cancel must interrupt the limiter wait");
        assert!(!ok);
        assert!(t.elapsed() < Duration::from_secs(2));
    }

    #[tokio::test]
    async fn rate_limiter_disabled_never_blocks() {
        // No limit configured: consume must return immediately with any input.
        let lim = RateLimiter::new();
        let (_tx, rx) = watch::channel(false);
        let ok = tokio::time::timeout(Duration::from_millis(500), lim.consume(8 * 1024 * 1024, &rx))
            .await
            .expect("unlimited consume must not wait");
        assert!(ok);
    }

    #[test]
    fn resume_mismatch_detects_remote_changes() {
        // Same file → resume is safe.
        assert!(!resume_mismatch(
            1000,
            true,
            Some("\"abc\""),
            Some("Mon, 01 Jan 2026 00:00:00 GMT"),
            1000,
            true,
            Some("\"abc\""),
            Some("Mon, 01 Jan 2026 00:00:00 GMT"),
        ));
        // Total size changed → restart.
        assert!(resume_mismatch(
            1000,
            true,
            Some("\"abc\""),
            None,
            2000,
            true,
            Some("\"abc\""),
            None,
        ));
        // ETag changed (same size) → restart.
        assert!(resume_mismatch(
            1000,
            true,
            Some("\"abc\""),
            None,
            1000,
            true,
            Some("\"def\""),
            None,
        ));
        // Only Last-Modified available and it changed → restart.
        assert!(resume_mismatch(
            1000,
            true,
            None,
            Some("Mon, 01 Jan 2026 00:00:00 GMT"),
            1000,
            true,
            None,
            Some("Tue, 02 Jan 2026 00:00:00 GMT"),
        ));
        // Server stopped honoring ranges → the chunked layout is unusable.
        assert!(resume_mismatch(1000, true, None, None, 1000, false, None, None));
        // No validators on either side and same size → keep saved progress.
        assert!(!resume_mismatch(1000, true, None, None, 1000, true, None, None));
        // Missing remote info (0 / None) must not trigger a false restart.
        assert!(!resume_mismatch(
            1000,
            true,
            Some("\"abc\""),
            None,
            0,
            true,
            None,
            None,
        ));
    }

    fn hls_playlist(segments: &[&str], init_url: Option<&str>) -> MediaPlaylist {
        MediaPlaylist {
            segments: segments.iter().map(|s| s.to_string()).collect(),
            init_url: init_url.map(|s| s.to_string()),
            ext: if init_url.is_some() { "mp4" } else { "ts" }.to_string(),
            encrypted: false,
        }
    }

    #[test]
    fn reconcile_hls_plan_keeps_completed_when_layout_matches() {
        let old = HlsPlan {
            segments: vec![
                "https://c.dl365s.com/hls/1/tok1/seg-0.ts".to_string(),
                "https://c.dl365s.com/hls/1/tok1/seg-1.ts".to_string(),
                "https://c.dl365s.com/hls/1/tok1/seg-2.ts".to_string(),
            ],
            init_url: None,
            ext: "ts".to_string(),
            completed: vec![true, false, true],
            bytes: 4096,
        };
        // Same layout, only the token in the path changed → keep progress.
        let fresh = hls_playlist(
            &[
                "https://c.dl365s.com/hls/2/tok2/seg-0.ts",
                "https://c.dl365s.com/hls/2/tok2/seg-1.ts",
                "https://c.dl365s.com/hls/2/tok2/seg-2.ts",
            ],
            None,
        );
        let (merged, reset) = reconcile_hls_plan(&old, &fresh);
        assert!(!reset);
        assert_eq!(merged.completed, vec![true, false, true]);
        assert_eq!(merged.bytes, 4096);
        assert_eq!(merged.segments, fresh.segments);

        // Token moved to the query string → still the same layout.
        let query = hls_playlist(
            &[
                "https://c.dl365s.com/hls/seg-0.ts?t=2",
                "https://c.dl365s.com/hls/seg-1.ts?t=2",
                "https://c.dl365s.com/hls/seg-2.ts?t=2",
            ],
            None,
        );
        assert!(!reconcile_hls_plan(&old, &query).1);

        // Different segment count → restart from 0.
        let fewer = hls_playlist(
            &[
                "https://c.dl365s.com/hls/2/tok2/seg-0.ts",
                "https://c.dl365s.com/hls/2/tok2/seg-1.ts",
            ],
            None,
        );
        let (merged, reset) = reconcile_hls_plan(&old, &fewer);
        assert!(reset);
        assert_eq!(merged.completed, vec![false, false]);
        assert_eq!(merged.bytes, 0);

        // Same count but different files → do not mix old and new content.
        let other = hls_playlist(
            &[
                "https://c.dl365s.com/hls/2/tok2/part-a.ts",
                "https://c.dl365s.com/hls/2/tok2/part-b.ts",
                "https://c.dl365s.com/hls/2/tok2/part-c.ts",
            ],
            None,
        );
        let (merged, reset) = reconcile_hls_plan(&old, &other);
        assert!(reset);
        assert_eq!(merged.completed, vec![false, false, false]);
    }

    #[test]
    fn reconcile_hls_plan_detects_rejected_errors() {
        assert!(error_has_rejected_status("HTTP 403 Forbidden"));
        assert!(error_has_rejected_status("HTTP 410 Gone"));
        assert!(error_has_rejected_status(
            "Failed to download HLS init segment: HTTP 403 Forbidden"
        ));
        assert!(is_rejected_status("HTTP 403 Forbidden for playlist"));
        assert!(!error_has_rejected_status("HTTP 429 Too Many Requests"));
        assert!(!error_has_rejected_status("HTTP 503 Service Unavailable"));
        assert!(!error_has_rejected_status("Network error: timed out"));
    }

    #[test]
    fn original_file_name_keeps_source_name() {
        // Akwam's real link shape: `/download/<ts>/<token>/<release>.mp4`.
        assert_eq!(
            original_file_name(
                "https://s303d1.dl365s.com/download/1798074857/6b2b206944815/The.Last.of.the.Mohicans.DC.1992.720p.WEB-DL.AKWAM.mp4"
            )
            .as_deref(),
            Some("The.Last.of.the.Mohicans.DC.1992.720p.WEB-DL.AKWAM.mp4")
        );
        // Percent-encoded names (spaces, Arabic) are decoded.
        assert_eq!(
            original_file_name("https://cdn.example/a/%D9%81%D9%8A%D9%84%D9%85%20(2005).mp4")
                .as_deref(),
            Some("فيلم (2005).mp4")
        );
        // HLS playlists become `.mp4` output names.
        assert_eq!(
            original_file_name("https://cdn.example/hls/720p/master.m3u8").as_deref(),
            Some("master.mp4")
        );
        // Extension-less names get `.mp4`; trailing slash / empty path → None.
        assert_eq!(
            original_file_name("https://cdn.example/files/movie_720p").as_deref(),
            Some("movie_720p.mp4")
        );
        assert_eq!(original_file_name("https://cdn.example/download/"), None);
        assert_eq!(original_file_name("not a url"), None);
        // Illegal path characters are sanitized.
        assert_eq!(
            original_file_name("https://cdn.example/a/Film%3A%20Part%201.mp4").as_deref(),
            Some("Film_ Part 1.mp4")
        );
    }

    #[test]
    fn split_file_name_handles_missing_extensions() {
        assert_eq!(split_file_name("a.b.mp4"), ("a.b", "mp4"));
        assert_eq!(split_file_name("movie"), ("movie", ""));
        assert_eq!(split_file_name(".hidden"), (".hidden", ""));
        assert_eq!(split_file_name("trailing."), ("trailing.", ""));
    }
}
