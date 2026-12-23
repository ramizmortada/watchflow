use std::collections::HashMap;
use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, AtomicU64, AtomicUsize, Ordering};
use std::sync::{Arc, Mutex, OnceLock};

use super::util::now_unix_ms;
use super::STREAM_DEMAND_SECS;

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
    pub(super) stream_clients: AtomicUsize,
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
    pub(super) fn new(part_path: PathBuf, final_path: PathBuf) -> Self {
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

    pub(super) fn set_total_size(&self, total: u64) {
        self.total_size.store(total, Ordering::Release);
    }

    pub(super) fn set_layout(&self, layout: &[(u64, u64)], completed: &[bool]) {
        self.set_layout_with_written(layout, completed, &[]);
    }

    /// Like `set_layout`, but also restores how many bytes of each incomplete
    /// chunk are already on disk so resume continues mid-chunk instead of
    /// throwing away partial progress.
    pub(super) fn set_layout_with_written(&self, layout: &[(u64, u64)], completed: &[bool], written: &[u64]) {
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

    pub(super) fn written_of(&self, idx: usize) -> u64 {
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

    pub(super) fn written_snapshot(&self) -> Vec<u64> {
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
    pub(super) fn is_stream_head(&self, idx: usize, k: usize) -> bool {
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

    pub(super) fn layout_snapshot(&self) -> Vec<(u64, u64, bool)> {
        let chunks = match self.chunks.lock() {
            Ok(g) => g,
            Err(p) => p.into_inner(),
        };
        chunks
            .iter()
            .map(|c| (c.start, c.len, c.done.load(Ordering::Acquire)))
            .collect()
    }

    pub(super) fn has_chunks(&self) -> bool {
        self.chunks
            .lock()
            .map(|g| !g.is_empty())
            .unwrap_or(false)
    }

    pub(super) fn completed_flags(&self) -> Vec<bool> {
        let chunks = match self.chunks.lock() {
            Ok(g) => g,
            Err(p) => p.into_inner(),
        };
        chunks
            .iter()
            .map(|c| c.done.load(Ordering::Acquire))
            .collect()
    }

    pub(super) fn reset_chunk(&self, idx: usize) {
        let chunks = match self.chunks.lock() {
            Ok(g) => g,
            Err(p) => p.into_inner(),
        };
        if let Some(c) = chunks.get(idx) {
            c.written.store(0, Ordering::Release);
            c.done.store(false, Ordering::Release);
        }
    }

    pub(super) fn add_written(&self, idx: usize, n: u64) {
        let chunks = match self.chunks.lock() {
            Ok(g) => g,
            Err(p) => p.into_inner(),
        };
        if let Some(c) = chunks.get(idx) {
            c.written.fetch_add(n, Ordering::AcqRel);
        }
    }

    pub(super) fn mark_chunk_done(&self, idx: usize, written: u64) {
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

    pub(super) fn switch_to_final(&self) {
        self.mark_done();
    }

    pub(super) fn mark_failed(&self, msg: &str) {
        self.failed.store(true, Ordering::Release);
        self.stopped.store(true, Ordering::Release);
        if let Ok(mut e) = self.error.lock() {
            *e = Some(msg.to_string());
        }
    }

    pub(super) fn clear_stopped(&self) {
        self.stopped.store(false, Ordering::Release);
        self.failed.store(false, Ordering::Release);
        if let Ok(mut e) = self.error.lock() {
            *e = None;
        }
    }

    pub(super) fn set_paused_flag(&self, paused: bool) {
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

    pub(super) fn set_part_path(&self, path: PathBuf) {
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

pub(super) fn register_stream(hash: &str, shared: Arc<StreamShared>) {
    if let Ok(mut g) = stream_map().lock() {
        g.insert(hash.trim().to_ascii_lowercase(), shared);
    }
}

pub(super) fn unregister_stream(hash: &str) {
    if let Ok(mut g) = stream_map().lock() {
        g.remove(&hash.trim().to_ascii_lowercase());
    }
}


impl StreamShared {
    pub(super) fn mark_done_from_scratch(&self) {
        self.done.store(false, Ordering::Release);
        self.using_final.store(false, Ordering::Release);
        self.stopped.store(false, Ordering::Release);
    }
}

