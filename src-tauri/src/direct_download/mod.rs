//! Direct HTTP / HLS download manager.
//!
//! Replaces the old single-connection downloader in `lib.rs`. Supports:
//! - parallel ranged chunk downloads with per-chunk retry/stall timeout,
//! - `.part` + `.part.json` resume, pause / resume / delete,
//! - global connection cap and Low/Med/High speed limit token bucket,
//! - a shared chunk-availability map the local stream proxy reads from,
//! - native HLS segment downloads (no ffmpeg required; optional remux),
//! - SQLite persistence so paused/completed downloads survive restarts.


use std::time::Duration;

mod entry;
mod hls;
mod hls_download;
mod hls_stream;
mod http;
mod manager;
mod orchestration;
mod rate_limit;
mod restore;
mod status;
mod stream;
#[cfg(test)]
mod tests;
mod util;
mod worker;

pub use hls_stream::{HlsPlaylist, HlsServeError};
pub use manager::DirectDownloadManager;
pub use util::looks_like_hls_url;
pub use stream::get_stream_shared;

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
/// When a stream client asks for segment `i`, segments `i..i+LOOKAHEAD` are
/// fetched before the sequential frontier.
const HLS_SEGMENT_LOOKAHEAD: usize = 4;
/// How long per-segment files are kept after an HLS download finishes, so a
/// player that is mid-stream on the local playlist can finish its tail.
const HLS_SEGMENT_GRACE: Duration = Duration::from_secs(120);
const BUFFER_TARGET_BYTES: u64 = 2 * 1024 * 1024;
