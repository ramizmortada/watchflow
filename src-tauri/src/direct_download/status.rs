use crate::models::StreamBufferStatus;

use super::manager::DirectDownloadManager;
use super::BUFFER_TARGET_BYTES;

impl DirectDownloadManager {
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
                    // HLS can start once the playlist is resolved, the init
                    // segment (if any) exists and the first segment is on disk;
                    // the rest keeps downloading while the player reads it.
                    entry.hls_head_ready()
                } else {
                    // Only contiguous bytes from offset 0 count: a large total
                    // spread across far-ahead chunks can't start playback.
                    let available = entry.shared.available_end(0);
                    available >= target_buffer_bytes && available > 0
                }
            }
        };
        if state == "downloading" {
            if entry.is_hls {
                // Still resolving the source playlist.
                if entry.hls_plan_snapshot().is_none() {
                    state = "connecting".to_string();
                }
            } else {
                let available = entry.shared.available_end(0);
                if !ready && available > 0 && downloaded > 0 {
                    state = "downloading".to_string();
                }
                if !ready && available == 0 && downloaded == 0 {
                    state = "connecting".to_string();
                }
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

}
