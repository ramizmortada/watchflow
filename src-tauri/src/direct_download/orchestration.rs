use std::path::{Path, PathBuf};
use std::sync::atomic::Ordering;
use std::sync::Arc;
use std::time::{Duration, Instant};

use tokio::sync::watch;

use super::entry::DirectEntry;
use super::hls_download::run_hls;
use super::http::run_http;
use super::manager::DirectDownloadManager;
use super::util::segments_dir_for;

// ---------------------------------------------------------------------------
// Orchestration
// ---------------------------------------------------------------------------

pub(super) enum RunOutcome {
    Complete,
    Paused,
    Failed(String),
}

pub(super) async fn run_download(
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
        // Keep the HlsPlan (and the per-segment files for a short grace
        // period) so a player that is already reading the local playlist can
        // finish the tail of the stream while the final file is served to new
        // requests via `/stream/<hash>`.
        let cleanup_entry = entry.clone();
        let cleanup_mgr = mgr.clone();
        tokio::spawn(async move {
            tokio::time::sleep(super::HLS_SEGMENT_GRACE).await;
            let key = cleanup_entry.hash.clone();
            let same_entry = cleanup_mgr
                .entry(&key)
                .map(|e| Arc::ptr_eq(&e, &cleanup_entry))
                .unwrap_or(false);
            if same_entry
                && cleanup_entry.item_state() == "pausedUP"
                && !cleanup_entry.deleting.load(Ordering::SeqCst)
            {
                let _ = std::fs::remove_dir_all(segments_dir_for(&cleanup_entry.out_path));
            }
        });
    }
    let _ = std::fs::remove_file(&entry.state_path);
    if !entry.is_hls {
        let _ = std::fs::remove_dir_all(segments_dir_for(&entry.out_path));
    }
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

