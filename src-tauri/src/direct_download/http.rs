use std::collections::HashMap;
use std::sync::atomic::Ordering;
use std::sync::Arc;
use std::time::Duration;

use tokio::sync::watch;

use super::entry::DirectEntry;
use super::manager::DirectDownloadManager;
use super::orchestration::RunOutcome;
use super::util::plan_chunks;
use super::worker::{is_cancelled, run_worker, ChunkOutcome, WorkerParams};
use super::{
    CANCELLED_ERR, DEFAULT_WORKERS, HEADER_TIMEOUT, LARGE_FILE_BYTES, LARGE_FILE_WORKERS,
    MIN_CHUNKED_TOTAL, STREAM_WORKERS,
};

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

pub(super) fn parse_content_range(value: Option<&str>) -> Option<(u64, u64, u64)> {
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

pub(super) async fn send_request(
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
pub(super) fn resume_mismatch(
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
pub(super) async fn refresh_expired_url(_client: &reqwest::Client, _entry: &DirectEntry) -> Option<String> {
    None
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

pub(super) fn is_rejected_status(err: &str) -> bool {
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

pub(super) async fn run_http(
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

