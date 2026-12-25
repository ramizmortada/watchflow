use std::collections::{HashMap, HashSet};
use std::path::{Path, PathBuf};
use std::sync::atomic::Ordering;
use std::sync::Arc;
use std::time::Duration;

use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::sync::watch;
use tokio::task::JoinSet;

use super::entry::{DirectEntry, HlsPlan};
use super::hls::{
    error_has_rejected_status, fetch_bytes_to_file, refresh_hls_durations, refresh_hls_plan,
    resolve_playlist_with_refresh,
};
use super::manager::DirectDownloadManager;
use super::orchestration::RunOutcome;
use super::rate_limit::RateLimiter;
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
        // Ensure we have a plan (fresh or resumed). A resumed plan that was
        // saved without segment durations gets them from the source playlist
        // once so the local playlist shows the real timeline.
        let existing = entry
            .hls_plan_snapshot()
            .filter(|p| !p.segments.is_empty());
        if existing.is_some() && refresh_hls_durations(entry, mgr, &cancel_rx).await {
            entry.hls_wake.notify_waiters();
        }
        let existing = entry
            .hls_plan_snapshot()
            .filter(|p| !p.segments.is_empty());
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
                    durations: playlist.durations,
                    target_duration: playlist.target_duration,
                    init_url: playlist.init_url,
                    ext: playlist.ext,
                    completed: vec![false; count],
                    bytes: 0,
                };
                entry
                    .hls
                    .lock()
                    .map(|mut g| *g = Some(new_plan.clone_hls()))
                    .ok();
                entry.save_part_state(&mgr.db);
                entry.hls_wake.notify_waiters();
                new_plan
            }
        };

        let segs_dir = segments_dir_for(&entry.out_path);
        if let Err(e) = std::fs::create_dir_all(&segs_dir) {
            return RunOutcome::Failed(format!("Cannot create segment directory: {}", e));
        }
        // Temp files from an interrupted run are never valid segments.
        cleanup_tmp_files(&segs_dir);

        let seg_count = plan.segments.len();
        let ext = plan.ext.clone();
        let init_url = plan.init_url.clone();

        // Only an intact segment file counts as done: a leftover partial file
        // for an unfinished segment is removed and fetched again (segments are
        // written to `<dest>.tmp` and renamed into place once complete).
        let mut completed: Vec<bool> = Vec::with_capacity(seg_count);
        for idx in 0..seg_count {
            let done = plan.completed.get(idx).copied().unwrap_or(false)
                && seg_path(&entry.out_path, idx).exists();
            if !done {
                let _ = std::fs::remove_file(seg_path(&entry.out_path, idx));
            }
            completed.push(done);
        }
        let mut total_bytes: u64 = (0..seg_count)
            .filter(|i| completed[*i])
            .filter_map(|i| std::fs::metadata(seg_path(&entry.out_path, i)).ok())
            .map(|m| m.len())
            .sum();
        if let Ok(mut g) = entry.hls.lock() {
            if let Some(p) = g.as_mut() {
                p.completed = completed.clone();
                p.bytes = total_bytes;
            }
        }
        if let Ok(mut g) = entry.hls_priority.lock() {
            // Keep pending seeks from a streaming client, minus finished indices.
            g.retain(|i| *i < seg_count && !completed[*i]);
        }

        if is_cancelled(&cancel_rx) || entry.paused.load(Ordering::SeqCst) {
            return RunOutcome::Paused;
        }

        // Init segment (fMP4) must exist before the first media segment can
        // play, so it is fetched before the scheduler starts handing out
        // segments. Writing to a temp file + rename means `init` existing is
        // always a complete init segment (the stream server relies on this).
        let init_dest = init_seg_path(&entry.out_path);
        if let Some(ref iu) = init_url {
            if !init_dest.exists() {
                match fetch_segment_atomic(
                    &mgr.client,
                    iu,
                    &entry.headers,
                    &init_dest,
                    &mgr.limiter,
                    &cancel_rx,
                )
                .await
                {
                    Ok(_) => entry.hls_wake.notify_waiters(),
                    Err(e) if e == CANCELLED_ERR => return RunOutcome::Paused,
                    Err(e) => {
                        if entry.paused.load(Ordering::SeqCst) || is_cancelled(&cancel_rx) {
                            return RunOutcome::Paused;
                        }
                        let err = format!("Failed to download HLS init segment: {}", e);
                        if error_has_rejected_status(&err)
                            && try_refresh_hls(entry, mgr, &mut refresh_used, &mut cancel_rx).await
                        {
                            continue;
                        }
                        return RunOutcome::Failed(err);
                    }
                }
            }
        }

        let mut tasks: JoinSet<(usize, Result<u64, String>)> = JoinSet::new();
        let mut in_flight: HashSet<usize> = HashSet::new();
        let mut first_error: Option<String> = None;
        let mut cancelled = false;
        let mut cancel_watch = cancel_rx.clone();
        let mut frontier = 0usize;

        let mut poll = tokio::time::interval(Duration::from_millis(150));
        poll.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Skip);
        poll.tick().await; // consume the immediate first tick

        loop {
            // Pull in a cancellation that arrived before/while scheduling.
            if is_cancelled(&cancel_watch) || entry.paused.load(Ordering::SeqCst) {
                cancelled = true;
                tasks.abort_all();
                break;
            }

            // Fill free slots: streaming seeks first, then the sequential
            // frontier so normal playback stays ahead of the player.
            while in_flight.len() < HLS_SEGMENT_CONCURRENCY {
                let next = take_priority_index(entry, &completed, &in_flight).or_else(|| {
                    while frontier < seg_count
                        && (completed[frontier] || in_flight.contains(&frontier))
                    {
                        frontier += 1;
                    }
                    if frontier < seg_count {
                        let idx = frontier;
                        frontier += 1;
                        Some(idx)
                    } else {
                        None
                    }
                });
                let Some(idx) = next else { break };
                spawn_segment(
                    &mut tasks,
                    &mut in_flight,
                    entry,
                    mgr,
                    plan.segments[idx].clone(),
                    &cancel_rx,
                    idx,
                );
            }

            if in_flight.is_empty() {
                // Either everything is complete, or nothing is schedulable.
                break;
            }

            tokio::select! {
                biased;
                _ = cancel_watch.changed() => {
                    cancelled = true;
                    tasks.abort_all();
                    break;
                }
                joined = tasks.join_next() => {
                    match joined {
                        Some(Ok((idx, Ok(n)))) => {
                            in_flight.remove(&idx);
                            if let Some(slot) = completed.get_mut(idx) {
                                *slot = true;
                            }
                            total_bytes += n;
                            let done_count = completed.iter().filter(|d| **d).count();
                            if let Ok(mut g) = entry.hls.lock() {
                                if let Some(p) = g.as_mut() {
                                    if let Some(slot) = p.completed.get_mut(idx) {
                                        *slot = true;
                                    }
                                    p.bytes = total_bytes;
                                }
                            }
                            if let Ok(mut item) = entry.item.lock() {
                                if item.state == "downloading" {
                                    item.progress = ((done_count as f64 / seg_count.max(1) as f64) * 0.99).min(0.99);
                                    item.size = total_bytes as i64;
                                }
                            }
                            entry.save_part_state(&mgr.db);
                            // Wake streaming handlers waiting on this segment.
                            entry.hls_wake.notify_waiters();
                        }
                        Some(Ok((idx, Err(e)))) => {
                            in_flight.remove(&idx);
                            if e == CANCELLED_ERR {
                                cancelled = true;
                                tasks.abort_all();
                                break;
                            }
                            if first_error.is_none() {
                                first_error = Some(e);
                                cancelled = true;
                                tasks.abort_all();
                                break;
                            }
                        }
                        Some(Err(_)) => {
                            // Task panicked or was aborted elsewhere.
                            if first_error.is_none() {
                                first_error = Some("Segment task failed".to_string());
                            }
                            cancelled = true;
                            tasks.abort_all();
                            break;
                        }
                        None => break,
                    }
                }
                _ = entry.hls_wake.notified() => {
                    // A stream client asked for specific segments; re-fill slots.
                }
                _ = poll.tick() => {}
            }
        }
        drop(tasks);

        // Update progress by completed segment count.
        let completed_count = completed.iter().filter(|d| **d).count();
        if let Ok(mut item) = entry.item.lock() {
            if item.state == "downloading" {
                item.progress = ((completed_count as f64 / seg_count.max(1) as f64) * 0.99).min(0.99);
                item.size = total_bytes as i64;
            }
        }
        {
            if let Ok(mut g) = entry.hls.lock() {
                if let Some(p) = g.as_mut() {
                    p.bytes = total_bytes;
                }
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

/// Pops the first pending priority index that still needs downloading.
fn take_priority_index(
    entry: &DirectEntry,
    completed: &[bool],
    in_flight: &HashSet<usize>,
) -> Option<usize> {
    let mut g = entry.hls_priority.lock().ok()?;
    while let Some(&idx) = g.first() {
        g.remove(0);
        if idx >= completed.len() || completed[idx] || in_flight.contains(&idx) {
            continue;
        }
        return Some(idx);
    }
    None
}

fn spawn_segment(
    tasks: &mut JoinSet<(usize, Result<u64, String>)>,
    in_flight: &mut HashSet<usize>,
    entry: &Arc<DirectEntry>,
    mgr: &Arc<DirectDownloadManager>,
    seg_url: String,
    cancel: &watch::Receiver<bool>,
    idx: usize,
) {
    let entry_c = entry.clone();
    let mgr_c = mgr.clone();
    let cancel = cancel.clone();
    let dest = seg_path(&entry.out_path, idx);
    in_flight.insert(idx);
    tasks.spawn(async move {
        let res = fetch_segment_atomic(
            &mgr_c.client,
            &seg_url,
            &entry_c.headers,
            &dest,
            &mgr_c.limiter,
            &cancel,
        )
        .await;
        (idx, res)
    });
}

fn tmp_path_for(dest: &Path) -> PathBuf {
    let mut s = dest.as_os_str().to_os_string();
    s.push(".tmp");
    PathBuf::from(s)
}

fn cleanup_tmp_files(dir: &Path) {
    let Ok(entries) = std::fs::read_dir(dir) else {
        return;
    };
    for entry in entries.flatten() {
        let path = entry.path();
        let is_tmp = path
            .file_name()
            .and_then(|n| n.to_str())
            .is_some_and(|n| n.ends_with(".tmp"));
        if is_tmp {
            let _ = std::fs::remove_file(path);
        }
    }
}

/// Downloads a segment into `<dest>.tmp` and renames it into place only after
/// the download completed, so `dest` existing always means "whole segment".
async fn fetch_segment_atomic(
    client: &reqwest::Client,
    url: &str,
    headers: &HashMap<String, String>,
    dest: &Path,
    limiter: &RateLimiter,
    cancel: &watch::Receiver<bool>,
) -> Result<u64, String> {
    let tmp = tmp_path_for(dest);
    let _ = tokio::fs::remove_file(&tmp).await;
    match fetch_bytes_to_file(client, url, headers, &tmp, limiter, cancel).await {
        Ok(n) => match tokio::fs::rename(&tmp, dest).await {
            Ok(()) => Ok(n),
            Err(first) => {
                // Windows can refuse a rename over an existing file.
                let _ = tokio::fs::remove_file(dest).await;
                match tokio::fs::rename(&tmp, dest).await {
                    Ok(()) => Ok(n),
                    Err(e) => {
                        let _ = tokio::fs::remove_file(&tmp).await;
                        Err(format!("Cannot finalize segment: {} (retry: {})", first, e))
                    }
                }
            }
        },
        Err(e) => {
            let _ = tokio::fs::remove_file(&tmp).await;
            Err(e)
        }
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
