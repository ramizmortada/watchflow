use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Arc, Mutex};

use tokio::sync::watch;

use crate::db::Database;
use crate::models::TorrentItem;

use super::stream::StreamShared;
use super::util::{now_unix, seg_path};

// ---------------------------------------------------------------------------
// Persistence records
// ---------------------------------------------------------------------------

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
pub(super) struct PartState {
    #[serde(default)]
    pub(super) mode: String,
    #[serde(default)]
    pub(super) url: String,
    #[serde(default)]
    pub(super) total_size: u64,
    #[serde(default)]
    pub(super) chunk_size: u64,
    #[serde(default)]
    pub(super) chunks: Vec<(u64, u64)>,
    #[serde(default)]
    pub(super) completed: Vec<bool>,
    /// Bytes already written per chunk (incomplete chunks included), so a
    /// pause/resume continues mid-chunk without losing progress.
    #[serde(default)]
    pub(super) written: Vec<u64>,
    #[serde(default)]
    pub(super) etag: Option<String>,
    #[serde(default)]
    pub(super) last_modified: Option<String>,
    #[serde(default)]
    pub(super) segment_urls: Vec<String>,
    #[serde(default)]
    pub(super) segment_durations: Vec<f64>,
    #[serde(default)]
    pub(super) target_duration: f64,
    #[serde(default)]
    pub(super) init_url: Option<String>,
    #[serde(default)]
    pub(super) ext: String,
    #[serde(default)]
    pub(super) bytes: u64,
    #[serde(default)]
    pub(super) updated_at: i64,
}

pub(super) struct HlsPlan {
    pub(super) segments: Vec<String>,
    /// Per-segment `EXTINF` durations (0.0 when the source omitted them), kept
    /// so the local playlist served while streaming has a full seekable timeline.
    pub(super) durations: Vec<f64>,
    pub(super) target_duration: f64,
    pub(super) init_url: Option<String>,
    pub(super) ext: String,
    pub(super) completed: Vec<bool>,
    pub(super) bytes: u64,
}

// ---------------------------------------------------------------------------
// Entries + manager
// ---------------------------------------------------------------------------

pub(super) struct Runtime {
    pub(super) cancel: Option<watch::Sender<bool>>,
    pub(super) handle: Option<tokio::task::JoinHandle<()>>,
}

pub struct DirectEntry {
    pub hash: String,
    /// Current source URL (Akwam's `/download/<ts>/<token>/…` links expire).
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
    pub(super) shared: Arc<StreamShared>,
    pub(super) item: Mutex<TorrentItem>,
    pub(super) runtime: Mutex<Runtime>,
    pub(super) paused: AtomicBool,
    pub(super) deleting: AtomicBool,
    pub(super) chunk_size: AtomicU64,
    pub(super) etag: Mutex<Option<String>>,
    pub(super) last_modified: Mutex<Option<String>>,
    pub(super) hls: Mutex<Option<HlsPlan>>,
    /// Segment indices the local stream client needs next, in priority order
    /// (front = fetch first). The HLS scheduler drains this before the
    /// sequential frontier so a seek past the download frontier fetches the
    /// target segment (and its neighbours) next.
    pub(super) hls_priority: Mutex<Vec<usize>>,
    /// Wakes the HLS scheduler when the priority list changes and streaming
    /// handlers when a segment completes.
    pub(super) hls_wake: tokio::sync::Notify,
}

impl DirectEntry {
    pub(super) fn item_state(&self) -> String {
        self.item
            .lock()
            .map(|i| i.state.clone())
            .unwrap_or_else(|_| "error".to_string())
    }

    pub(super) fn set_state(&self, state: &str, speed: i64) {
        if let Ok(mut item) = self.item.lock() {
            item.state = state.to_string();
            item.dlspeed = speed;
            if state != "downloading" {
                item.eta = 0;
            }
        }
    }

    pub(super) fn url(&self) -> String {
        self.url
            .lock()
            .map(|u| u.clone())
            .unwrap_or_else(|p| p.into_inner().clone())
    }

    pub(super) fn total_size(&self) -> u64 {
        if self.is_hls {
            0
        } else {
            self.shared.total_size()
        }
    }

    pub(super) fn downloaded_bytes(&self) -> u64 {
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

    pub(super) fn part_state(&self) -> PartState {
        let now = now_unix();
        if self.is_hls {
            let plan = self.hls.lock().ok().and_then(|g| g.as_ref().map(|p| p.clone_hls()));
            let (segments, durations, target_duration, init_url, ext, completed, bytes) = match plan {
                Some(p) => (
                    p.segments,
                    p.durations,
                    p.target_duration,
                    p.init_url,
                    p.ext,
                    p.completed,
                    p.bytes,
                ),
                None => (Vec::new(), Vec::new(), 0.0, None, "ts".to_string(), Vec::new(), 0),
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
                segment_durations: durations,
                target_duration,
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
                segment_durations: Vec::new(),
                target_duration: 0.0,
                init_url: None,
                ext: String::new(),
                bytes: self.shared.downloaded_bytes(),
                updated_at: now,
            }
        }
    }

    pub(super) fn save_part_state(&self, _db: &Database) {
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

    pub(super) fn persist(&self, db: &Database) {
        let _ = db.upsert_direct_download(&self.record());
    }
}

impl HlsPlan {
    pub(super) fn clone_hls(&self) -> HlsPlan {
        HlsPlan {
            segments: self.segments.clone(),
            durations: self.durations.clone(),
            target_duration: self.target_duration,
            init_url: self.init_url.clone(),
            ext: self.ext.clone(),
            completed: self.completed.clone(),
            bytes: self.bytes,
        }
    }
}

impl DirectEntry {
    pub(super) fn hls_plan_snapshot(&self) -> Option<HlsPlan> {
        self.hls
            .lock()
            .ok()
            .and_then(|g| g.as_ref().map(|p| p.clone_hls()))
    }

    /// Number of segments in the resolved playlist (`None` before it resolves).
    pub(super) fn hls_segment_count(&self) -> Option<usize> {
        self.hls
            .lock()
            .ok()
            .and_then(|g| g.as_ref().map(|p| p.segments.len()))
    }

    /// `(completed, is_fmp4)` for segment `idx`; `None` when the playlist is
    /// unresolved or the index is out of range.
    pub(super) fn hls_segment_info(&self, idx: usize) -> Option<(bool, bool)> {
        let g = self.hls.lock().ok()?;
        let p = g.as_ref()?;
        if idx >= p.segments.len() {
            return None;
        }
        Some((
            p.completed.get(idx).copied().unwrap_or(false),
            p.ext == "mp4",
        ))
    }

    /// `Some(true/false)` once the playlist is resolved, telling whether it
    /// carries an `EXT-X-MAP` init segment; `None` before then.
    pub(super) fn hls_init_url_present(&self) -> Option<bool> {
        self.hls
            .lock()
            .ok()
            .and_then(|g| g.as_ref().map(|p| p.init_url.is_some()))
    }

    /// Marks `idx` and the next `ahead` segments as the next to fetch, then
    /// wakes the scheduler. No-op for non-HLS entries.
    pub(super) fn hls_request_segment(&self, idx: usize, ahead: usize) {
        if !self.is_hls {
            return;
        }
        let Some(count) = self.hls_segment_count() else {
            return;
        };
        if idx >= count {
            return;
        }
        let end = (idx + ahead.max(1)).min(count);
        if let Ok(mut g) = self.hls_priority.lock() {
            let mut next: Vec<usize> = (idx..end).collect();
            for old in g.iter() {
                if !next.contains(old) {
                    next.push(*old);
                }
            }
            *g = next;
        }
        self.hls_wake.notify_waiters();
    }

    /// True when enough of the HLS stream is on disk to start playback while
    /// the rest keeps downloading: the playlist is resolved, the init segment
    /// (for fMP4 streams) is present and the first media segment is complete.
    pub(super) fn hls_head_ready(&self) -> bool {
        let Some(plan) = self.hls_plan_snapshot() else {
            return false;
        };
        if !plan.completed.first().copied().unwrap_or(false) {
            return false;
        }
        if !seg_path(&self.out_path, 0).exists() {
            return false;
        }
        if plan.init_url.is_some() && !super::util::init_seg_path(&self.out_path).exists() {
            return false;
        }
        true
    }
}


impl DirectEntry {
    pub(super) fn load_part_state_from_disk(&self) {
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
                        durations: st.segment_durations,
                        target_duration: st.target_duration,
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

