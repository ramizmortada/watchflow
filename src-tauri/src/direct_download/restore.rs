use std::collections::HashMap;
use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Arc, Mutex};

use crate::models::TorrentItem;

use super::entry::{DirectEntry, HlsPlan, PartState, Runtime};
use super::manager::DirectDownloadManager;
use super::stream::{register_stream, StreamShared};
use super::util::{part_path_for, plan_chunks, seg_path, segments_dir_for, state_path_for};
use super::{DEFAULT_WORKERS, LARGE_FILE_BYTES, LARGE_FILE_WORKERS};

impl DirectDownloadManager {
    // -- restore -------------------------------------------------------------

    pub fn restore(self: &Arc<Self>) {
        let Ok(records) = self.db.list_direct_downloads() else {
            return;
        };
        for rec in records {
            let key = rec.hash.to_ascii_lowercase();
            let out_path = PathBuf::from(&rec.out_path);
            let exists_done = rec.state == "pausedUP" && out_path.exists();
            if !exists_done {
                // Incomplete: only keep if the `.part` or segment dir still exists.
                let part = part_path_for(&out_path);
                let segs = segments_dir_for(&out_path);
                if !part.exists() && !segs.exists() {
                    let _ = self.db.delete_direct_download(&key);
                    continue;
                }
            }
            let headers: HashMap<String, String> =
                serde_json::from_str(&rec.headers_json).unwrap_or_default();
            let is_hls = super::util::looks_like_hls_url(&rec.url);
            let part_path = part_path_for(&out_path);
            let state_path = state_path_for(&out_path);
            let shared = Arc::new(StreamShared::new(part_path.clone(), out_path.clone()));
            let disk_state: Option<PartState> = std::fs::read_to_string(&state_path)
                .ok()
                .and_then(|t| serde_json::from_str::<PartState>(&t).ok());
            let title = rec.title.clone();
            let base_name = if let Some(y) = rec.year {
                format!("{} ({})", title, y)
            } else {
                title.clone()
            };

            let hls_disk_progress = disk_state
                .as_ref()
                .filter(|st| is_hls && st.mode == "hls" && !st.segment_urls.is_empty())
                .map(|st| {
                    let done = (0..st.segment_urls.len())
                        .filter(|i| seg_path(&out_path, *i).exists())
                        .count();
                    done as f64 / st.segment_urls.len() as f64
                });
            let progress = if exists_done {
                1.0
            } else if let Some(p) = hls_disk_progress {
                p.clamp(0.0, 0.99)
            } else if !is_hls && rec.total_size > 0 {
                (rec.downloaded as f64 / rec.total_size as f64).clamp(0.0, 1.0)
            } else {
                0.0
            };
            let final_item_path = if exists_done {
                rec.out_path.clone()
            } else {
                out_path.to_string_lossy().to_string()
            };
            if exists_done {
                shared.mark_done();
                if rec.total_size > 0 {
                    shared.set_total_size(rec.total_size as u64);
                }
            }
            let item = TorrentItem {
                hash: key.clone(),
                name: base_name,
                size: rec.total_size,
                progress,
                dlspeed: 0,
                upspeed: 0,
                eta: 0,
                state: if exists_done {
                    "pausedUP".to_string()
                } else {
                    "pausedDL".to_string()
                },
                num_seeds: 0,
                num_leechs: 0,
                save_path: rec.save_path.clone(),
                content_path: final_item_path,
                added_on: rec.added_on,
                category: if rec.media_type == "tv" { "tv" } else { "movies" }.to_string(),
                title,
                year: rec.year,
                director: None,
                genres: vec![],
                media_type: rec.media_type.clone(),
                tmdb_id: rec.tmdb_id,
                poster_local_path: None,
                rating: None,
                runtime: None,
                resolution: None,
                is_media: true,
                media_item_id: None,
                url: Some(rec.url.clone()),
            };
            let entry = Arc::new(DirectEntry {
                hash: key.clone(),
                url: Mutex::new(rec.url.clone()),
                headers,
                title: rec.title.clone(),
                year: rec.year,
                media_type: rec.media_type.clone(),
                tmdb_id: rec.tmdb_id,
                save_path: rec.save_path.clone(),
                out_path: out_path.clone(),
                part_path,
                state_path,
                is_hls,
                added_on: rec.added_on,
                shared: shared.clone(),
                item: Mutex::new(item),
                runtime: Mutex::new(Runtime {
                    cancel: None,
                    handle: None,
                }),
                paused: AtomicBool::new(true),
                deleting: AtomicBool::new(false),
                chunk_size: AtomicU64::new(rec.chunk_size.max(0) as u64),
                etag: Mutex::new(rec.etag.clone()),
                last_modified: Mutex::new(rec.last_modified.clone()),
                hls: Mutex::new(None),
                hls_priority: Mutex::new(Vec::new()),
                hls_wake: tokio::sync::Notify::new(),
            });

            if exists_done {
                // A finished HLS download no longer needs its per-segment files
                // (any left over from a shutdown during the cleanup grace period).
                if is_hls {
                    let _ = std::fs::remove_dir_all(segments_dir_for(&out_path));
                }
            } else if is_hls {
                if let Some(st) = disk_state {
                    if st.mode == "hls" && !st.segment_urls.is_empty() {
                        let combined = st.init_url.is_some();
                        let completed: Vec<bool> = (0..st.segment_urls.len())
                            .map(|i| seg_path(&out_path, i).exists())
                            .collect();
                        if let Ok(mut g) = entry.hls.lock() {
                            *g = Some(HlsPlan {
                                segments: st.segment_urls,
                                durations: st.segment_durations,
                                target_duration: st.target_duration,
                                init_url: st.init_url,
                                ext: if combined {
                                    "mp4".to_string()
                                } else if st.ext.is_empty() {
                                    "ts".to_string()
                                } else {
                                    st.ext
                                },
                                completed,
                                bytes: 0,
                            });
                        }
                    }
                }
            } else if let Some(st) = disk_state {
                if st.mode == "http" && !st.chunks.is_empty() && st.total_size > 0 {
                    shared.set_total_size(st.total_size);
                    shared.set_layout_with_written(&st.chunks, &st.completed, &st.written);
                } else {
                    Self::seed_layout_from_record(&entry, &rec);
                }
            } else {
                Self::seed_layout_from_record(&entry, &rec);
            }

            {
                let mut guard = match self.entries.lock() {
                    Ok(g) => g,
                    Err(p) => p.into_inner(),
                };
                guard.insert(key.clone(), entry);
            }
            register_stream(&key, shared);
        }
    }

    fn seed_layout_from_record(entry: &Arc<DirectEntry>, rec: &crate::db::DirectDownloadRecord) {
        if entry.is_hls || rec.total_size <= 0 {
            return;
        }
        let total = rec.total_size as u64;
        let workers = if total >= LARGE_FILE_BYTES {
            LARGE_FILE_WORKERS
        } else {
            DEFAULT_WORKERS
        };
        let chunk_size = rec.chunk_size.max(0) as u64;
        let (cs, layout) = if chunk_size > 0 {
            let mut layout = Vec::new();
            let mut start = 0u64;
            while start < total {
                let len = chunk_size.min(total - start);
                layout.push((start, len));
                start += len;
            }
            (chunk_size, layout)
        } else {
            plan_chunks(total, false, workers)
        };
        let completed: Vec<bool> = serde_json::from_str(&rec.completed_json).unwrap_or_default();
        let completed: Vec<bool> = (0..layout.len())
            .map(|i| completed.get(i).copied().unwrap_or(false))
            .collect();
        entry.chunk_size.store(cs, Ordering::Release);
        entry.shared.set_total_size(total);
        entry.shared.set_layout(&layout, &completed);
    }
}
