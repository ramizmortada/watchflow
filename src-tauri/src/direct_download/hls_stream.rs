//! Serving an in-progress HLS download to the local stream proxy.
//!
//! The player reads a static VOD playlist (`/hls/<hash>/index.m3u8`) whose
//! segments point at `/hls/<hash>/seg-<i>` (and `/hls/<hash>/init` for fMP4).
//! Each request waits briefly for the HLS scheduler to produce the file;
//! segment requests also push that index (plus a small look-ahead window) into
//! the entry's priority queue so seeks past the download frontier fetch the
//! requested segment first.

use std::collections::HashMap;
use std::path::PathBuf;
use std::time::{Duration, Instant};

use super::entry::DirectEntry;
use super::hls::build_local_playlist;
use super::manager::DirectDownloadManager;
use super::util::{init_seg_path, seg_path};
use super::HLS_SEGMENT_LOOKAHEAD;

/// How long a playlist request waits for the entry's first playlist resolve.
const PLAYLIST_WAIT: Duration = Duration::from_secs(30);
/// How long an init/segment request waits for the file to be downloaded.
const SEGMENT_WAIT: Duration = Duration::from_secs(45);
/// Poll interval used while waiting (the entry's `hls_wake` notify cuts this
/// short whenever a segment completes or a plan is installed).
const POLL_INTERVAL: Duration = Duration::from_millis(50);

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum HlsServeError {
    /// The entry or segment does not exist (or the stream finished and its
    /// per-segment files were cleaned up).
    NotFound,
    /// The download failed, was paused, or the source playlist is unusable.
    Failed,
    /// Timed out waiting for the playlist/segment to be produced.
    Timeout,
}

pub enum HlsPlaylist {
    /// A ready-to-serve local VOD playlist.
    Playlist(String),
    /// The download finished; the client should be redirected to this path.
    Redirect(String),
}

pub struct HlsSegmentFile {
    pub path: PathBuf,
    pub content_type: &'static str,
}

fn state_of(entry: &DirectEntry) -> String {
    entry.item_state()
}

impl DirectDownloadManager {
    /// True when `hash` is a direct download that is (or was) an HLS stream.
    pub fn is_hls(&self, hash: &str) -> bool {
        let key = hash.trim().to_ascii_lowercase();
        self.entry(&key).map(|e| e.is_hls).unwrap_or(false)
    }

    /// Fetches and validates a source playlist without creating a download
    /// entry. Used by Stream to decide between a tracked local download and a
    /// remote-playback fallback.
    pub async fn probe_hls(
        &self,
        url: &str,
        headers: &HashMap<String, String>,
    ) -> Result<(), String> {
        super::hls::probe_hls_playlist(&self.client, url, headers).await
    }

    /// Returns the local VOD playlist for an HLS download, waiting for the
    /// source playlist to be resolved. Completed downloads redirect to the
    /// final file stream.
    pub async fn hls_playlist(&self, hash: &str) -> Result<HlsPlaylist, HlsServeError> {
        let key = hash.trim().to_ascii_lowercase();
        let deadline = Instant::now() + PLAYLIST_WAIT;
        loop {
            let Some(entry) = self.entry(&key) else {
                return Err(HlsServeError::NotFound);
            };
            if !entry.is_hls {
                return Err(HlsServeError::NotFound);
            }
            entry.shared.note_stream_demand();
            let st = state_of(&entry);
            if st == "pausedUP" {
                return Ok(HlsPlaylist::Redirect(format!("/stream/{}", key)));
            }
            if let Some(plan) = entry.hls_plan_snapshot() {
                if !plan.segments.is_empty() {
                    return Ok(HlsPlaylist::Playlist(build_local_playlist(&key, &plan)));
                }
            }
            match st.as_str() {
                "error" => return Err(HlsServeError::Failed),
                "pausedDL" => return Err(HlsServeError::Failed),
                _ => {}
            }
            let remaining = deadline.saturating_duration_since(Instant::now());
            if remaining.is_zero() {
                return Err(HlsServeError::Timeout);
            }
            let notified = entry.hls_wake.notified();
            let _ = tokio::time::timeout(remaining.min(POLL_INTERVAL), notified).await;
        }
    }

    /// Waits for the fMP4 init segment (`init`) and returns its path.
    pub async fn hls_init_segment(&self, hash: &str) -> Result<PathBuf, HlsServeError> {
        let key = hash.trim().to_ascii_lowercase();
        let deadline = Instant::now() + SEGMENT_WAIT;
        loop {
            let Some(entry) = self.entry(&key) else {
                return Err(HlsServeError::NotFound);
            };
            if !entry.is_hls {
                return Err(HlsServeError::NotFound);
            }
            entry.shared.note_stream_demand();
            let path = init_seg_path(&entry.out_path);
            if path.exists() {
                return Ok(path);
            }
            match state_of(&entry).as_str() {
                // The final concatenated file is served via `/stream/<hash>`.
                "pausedUP" => return Err(HlsServeError::NotFound),
                "error" | "pausedDL" => return Err(HlsServeError::Failed),
                _ => {}
            }
            let Some(has_init) = entry.hls_init_url_present() else {
                // Playlist not resolved yet; keep waiting below.
                let remaining = deadline.saturating_duration_since(Instant::now());
                if remaining.is_zero() {
                    return Err(HlsServeError::Timeout);
                }
                let notified = entry.hls_wake.notified();
                let _ = tokio::time::timeout(remaining.min(POLL_INTERVAL), notified).await;
                continue;
            };
            if !has_init {
                // This stream has no init segment; nothing will ever appear.
                return Err(HlsServeError::NotFound);
            }
            let remaining = deadline.saturating_duration_since(Instant::now());
            if remaining.is_zero() {
                return Err(HlsServeError::Timeout);
            }
            let notified = entry.hls_wake.notified();
            let _ = tokio::time::timeout(remaining.min(POLL_INTERVAL), notified).await;
        }
    }

    /// Waits for segment `idx` to finish downloading and returns its file path
    /// plus content type. Pushes `idx` (and a look-ahead window) onto the
    /// entry's priority queue so seeks past the download frontier are fetched
    /// ahead of the sequential frontier.
    pub async fn hls_segment(
        &self,
        hash: &str,
        idx: usize,
    ) -> Result<HlsSegmentFile, HlsServeError> {
        let key = hash.trim().to_ascii_lowercase();
        let deadline = Instant::now() + SEGMENT_WAIT;
        loop {
            let Some(entry) = self.entry(&key) else {
                return Err(HlsServeError::NotFound);
            };
            if !entry.is_hls {
                return Err(HlsServeError::NotFound);
            }
            entry.shared.note_stream_demand();
            let st = state_of(&entry);
            let plan_resolved = entry.hls_segment_count().is_some();
            let info = entry.hls_segment_info(idx);
            if plan_resolved && info.is_none() {
                return Err(HlsServeError::NotFound);
            }
            let path = seg_path(&entry.out_path, idx);
            if path.exists() {
                let content_type = if info.map(|(_, is_mp4)| is_mp4).unwrap_or(false) {
                    "video/mp4"
                } else {
                    "video/mp2t"
                };
                return Ok(HlsSegmentFile { path, content_type });
            }
            // A segment marked complete whose file vanished was removed by the
            // post-completion cleanup (or a reset); it will not come back.
            if info.map(|(completed, _)| completed).unwrap_or(false) {
                return Err(HlsServeError::NotFound);
            }
            match st.as_str() {
                "pausedUP" => return Err(HlsServeError::NotFound),
                "error" | "pausedDL" => return Err(HlsServeError::Failed),
                _ => {}
            }
            if plan_resolved {
                entry.hls_request_segment(idx, HLS_SEGMENT_LOOKAHEAD);
            }
            let remaining = deadline.saturating_duration_since(Instant::now());
            if remaining.is_zero() {
                return Err(HlsServeError::Timeout);
            }
            let notified = entry.hls_wake.notified();
            let _ = tokio::time::timeout(remaining.min(POLL_INTERVAL), notified).await;
        }
    }
}
