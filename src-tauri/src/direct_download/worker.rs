use std::sync::Arc;
use std::time::{Duration, Instant};

use tokio::io::{AsyncSeekExt, AsyncWriteExt};
use tokio::sync::watch;

use super::entry::DirectEntry;
use super::http::send_request;
use super::manager::DirectDownloadManager;
use super::stream::StreamShared;
use super::{CANCELLED_ERR, MAX_RETRIES, STALL_TIMEOUT, STREAM_WORKERS};

pub(super) enum ChunkOutcome {
    Done,
    Cancelled,
    /// The worker stepped aside so streaming-priority head chunks can use the
    /// connection slots; its partial progress is kept and it is re-queued.
    Deferred,
    Failed(String),
}

pub(super) struct WorkerParams {
    pub(super) entry: Arc<DirectEntry>,
    pub(super) mgr: Arc<DirectDownloadManager>,
    pub(super) idx: usize,
    pub(super) start: u64,
    pub(super) len: u64,
    pub(super) ranged: bool,
    pub(super) first: Option<reqwest::Response>,
    pub(super) cancel: watch::Receiver<bool>,
}

pub(super) fn is_cancelled(rx: &watch::Receiver<bool>) -> bool {
    *rx.borrow()
}

/// True when this worker should step aside because streaming is active and its
/// chunk is not one of the prioritized head chunks.
fn should_yield_for_stream(p: &WorkerParams, shared: &StreamShared) -> bool {
    p.ranged && shared.streaming_now() && !shared.is_stream_head(p.idx, STREAM_WORKERS)
}

pub(super) async fn run_worker(mut p: WorkerParams) -> ChunkOutcome {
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

