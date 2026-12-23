use std::path::PathBuf;
use std::sync::atomic::Ordering;
use std::sync::Arc;

use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::sync::{watch, Semaphore};

use super::entry::{DirectEntry, HlsPlan};
use super::hls::{
    error_has_rejected_status, fetch_bytes_to_file, refresh_hls_plan,
    resolve_playlist_with_refresh,
};
use super::manager::DirectDownloadManager;
use super::orchestration::RunOutcome;
use super::util::{init_seg_path, seg_path, segments_dir_for};
use super::worker::is_cancelled;
use super::{CANCELLED_ERR, HLS_SEGMENT_CONCURRENCY};

pub(super) async fn run_hls(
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

