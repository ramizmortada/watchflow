use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Arc, Mutex};
use std::time::Duration;

use tokio::sync::{watch, Semaphore};

use crate::db::Database;
use crate::models::TorrentItem;

use super::entry::{DirectEntry, PartState, Runtime};
use super::orchestration::run_download;
use super::rate_limit::RateLimiter;
use super::stream::{register_stream, unregister_stream, StreamShared};
use super::util::{
    canonical_url, now_unix, original_file_name, part_path_for, same_path, sanitize_file_name,
    seg_path, segments_dir_for, split_file_name, state_path_for,
};
use super::{GLOBAL_CONCURRENCY, STOP_GRACE};

pub struct DirectDownloadManager {
    pub(super) entries: Mutex<HashMap<String, Arc<DirectEntry>>>,
    pub(super) db: Arc<Database>,
    pub(super) sem: Arc<Semaphore>,
    pub(super) client: reqwest::Client,
    pub(super) limiter: Arc<RateLimiter>,
}

impl DirectDownloadManager {
    pub fn new(db: Arc<Database>) -> Self {
        let client = reqwest::Client::builder()
            .danger_accept_invalid_certs(true)
            .connect_timeout(Duration::from_secs(20))
            .pool_max_idle_per_host(16)
            .build()
            .unwrap_or_else(|_| reqwest::Client::new());
        let mgr = Self {
            entries: Mutex::new(HashMap::new()),
            db,
            sem: Arc::new(Semaphore::new(GLOBAL_CONCURRENCY)),
            client,
            limiter: Arc::new(RateLimiter::new()),
        };
        if let Ok(settings) = mgr.db.get_settings() {
            let (dl, _) = settings.active_speed_limits();
            mgr.limiter.set_kbps(dl);
        }
        mgr
    }

    pub fn set_speed_limit_kbps(&self, kbps: u32) {
        self.limiter.set_kbps(kbps);
    }

    pub fn list(&self) -> Vec<TorrentItem> {
        let guard = match self.entries.lock() {
            Ok(g) => g,
            Err(p) => p.into_inner(),
        };
        let mut items: Vec<TorrentItem> = guard
            .values()
            .filter_map(|e| e.item.lock().ok().map(|i| i.clone()))
            .collect();
        items.sort_by(|a, b| {
            let a_title = if a.title.is_empty() { &a.name } else { &a.title };
            let b_title = if b.title.is_empty() { &b.name } else { &b.title };
            crate::torrent_engine::cmp_added_desc(
                a.added_on, a_title, &a.hash, b.added_on, b_title, &b.hash,
            )
        });
        items
    }

    pub fn get_item(&self, hash: &str) -> Option<TorrentItem> {
        let key = hash.trim().to_ascii_lowercase();
        let entry = self.entry(&key)?;
        entry.item.lock().ok().map(|i| i.clone())
    }

    pub fn has_entry(&self, hash: &str) -> bool {
        self.entry(&hash.trim().to_ascii_lowercase()).is_some()
    }

    pub(super) fn entry(&self, hash: &str) -> Option<Arc<DirectEntry>> {
        let guard = match self.entries.lock() {
            Ok(g) => g,
            Err(p) => p.into_inner(),
        };
        guard.get(hash).cloned()
    }

    pub fn is_direct_hash(hash: &str) -> bool {
        hash.trim().to_ascii_lowercase().starts_with("direct-")
    }

    // -- start ---------------------------------------------------------------

    pub async fn start(
        self: &Arc<Self>,
        url: String,
        headers: Option<HashMap<String, String>>,
        save_path: Option<String>,
        title: String,
        year: Option<i32>,
        media_type: Option<String>,
        tmdb_id: Option<i64>,
    ) -> Result<(String, String), String> {
        let url = url.trim().to_string();
        if url.is_empty() {
            return Err("Direct download URL is empty".to_string());
        }
        let title = if title.trim().is_empty() {
            "Direct Stream".to_string()
        } else {
            title.trim().to_string()
        };
        let mt = media_type.unwrap_or_else(|| "movie".to_string());
        let settings = self.db.get_settings()?;
        self.limiter.set_kbps(settings.active_speed_limits().0);

        let base_dir = save_path
            .map(|s| s.trim().to_string())
            .filter(|s| !s.is_empty())
            .or_else(|| {
                let d = settings.default_download_dir.trim();
                if d.is_empty() {
                    None
                } else {
                    Some(d.to_string())
                }
            })
            .or_else(|| {
                self.db
                    .list_folders()
                    .ok()?
                    .into_iter()
                    .find(|f| f.media_hint == mt)
                    .map(|f| f.path)
            })
            .ok_or_else(|| {
                "No download folder configured. Set a default download folder or add a watched folder."
                    .to_string()
            })?;
        std::fs::create_dir_all(&base_dir).map_err(|e| e.to_string())?;

        let base_name = if let Some(y) = year {
            format!("{} ({})", sanitize_file_name(&title), y)
        } else {
            sanitize_file_name(&title)
        };
        // Direct downloads live in a folder named after the title (the same
        // shape as a torrent's folder) and keep the source file's own name
        // inside it — only fall back to the title name when the URL has none.
        let title_folder = sanitize_file_name(&title);
        let target_dir = PathBuf::from(&base_dir).join(&title_folder);
        std::fs::create_dir_all(&target_dir).map_err(|e| e.to_string())?;
        let file_name = original_file_name(&url).unwrap_or_else(|| format!("{}.mp4", base_name));
        let (file_stem, file_ext) = split_file_name(&file_name);
        let mut out_path = target_dir.join(&file_name);
        let canon = canonical_url(&url);
        let is_hls = super::util::looks_like_hls_url(&url);

        // 1) Dedupe by canonical URL or same output path against existing non-error entries.
        let existing: Option<Arc<DirectEntry>> = {
            let guard = match self.entries.lock() {
                Ok(g) => g,
                Err(p) => p.into_inner(),
            };
            let mut by_url: Option<Arc<DirectEntry>> = None;
            let mut by_path: Option<Arc<DirectEntry>> = None;
            for e in guard.values() {
                let st = e.item_state();
                if st == "error" {
                    continue;
                }
                if canonical_url(&e.url()) == canon {
                    by_url = Some(e.clone());
                    break;
                }
                if same_path(&e.out_path, &out_path) {
                    by_path = Some(e.clone());
                }
            }
            by_url.or(by_path)
        };
        if let Some(entry) = existing {
            let st = entry.item_state();
            if st == "pausedDL" || st == "error" {
                let _ = self.resume_one(&entry).await;
            }
            return Ok((
                entry.hash.clone(),
                entry.out_path.to_string_lossy().to_string(),
            ));
        }

        // 2) Avoid clobbering an existing completed file; reuse a matching `.part`.
        let mut resume_from_disk = false;
        if out_path.exists() {
            let mut found = None;
            for n in 2..1000 {
                let cand = if file_ext.is_empty() {
                    target_dir.join(format!("{} ({})", file_stem, n))
                } else {
                    target_dir.join(format!("{} ({}).{}", file_stem, n, file_ext))
                };
                if !cand.exists() {
                    found = Some(cand);
                    break;
                }
            }
            out_path = found.ok_or_else(|| "Could not find a free filename for the download.".to_string())?;
        } else {
            let part = part_path_for(&out_path);
            if part.exists() {
                if let Ok(text) = std::fs::read_to_string(state_path_for(&out_path)) {
                    if let Ok(st) = serde_json::from_str::<PartState>(&text) {
                        if canonical_url(&st.url) == canon && st.mode == if is_hls { "hls" } else { "http" } {
                            resume_from_disk = true;
                        }
                    }
                }
            }
        }

        let hash = self.make_hash();
        let part_path = part_path_for(&out_path);
        let state_path = state_path_for(&out_path);
        let shared = Arc::new(StreamShared::new(part_path.clone(), out_path.clone()));
        let total_known = if resume_from_disk {
            std::fs::read_to_string(&state_path)
                .ok()
                .and_then(|t| serde_json::from_str::<PartState>(&t).ok())
                .map(|s| s.total_size)
                .unwrap_or(0)
        } else {
            0
        };
        let progress = if resume_from_disk && total_known > 0 {
            let st: Option<PartState> = std::fs::read_to_string(&state_path)
                .ok()
                .and_then(|t| serde_json::from_str(&t).ok());
            st.map(|s| {
                let mut done = 0u64;
                for (i, (_, len)) in s.chunks.iter().enumerate() {
                    let is_done = s.completed.get(i).copied().unwrap_or(false);
                    if is_done {
                        done += *len;
                    } else {
                        done += s.written.get(i).copied().unwrap_or(0).min(*len);
                    }
                }
                (done as f64 / total_known as f64).clamp(0.0, 1.0)
            })
            .unwrap_or(0.0)
        } else {
            0.0
        };

        let item = TorrentItem {
            hash: hash.clone(),
            name: file_name.clone(),
            size: total_known as i64,
            progress,
            dlspeed: 0,
            upspeed: 0,
            eta: 0,
            state: "downloading".to_string(),
            num_seeds: 0,
            num_leechs: 0,
            save_path: base_dir.clone(),
            content_path: out_path.to_string_lossy().to_string(),
            added_on: now_unix(),
            category: if mt == "tv" { "tv" } else { "movies" }.to_string(),
            title: title.clone(),
            year,
            director: None,
            genres: vec![],
            media_type: mt.clone(),
            tmdb_id,
            poster_local_path: None,
            rating: None,
            runtime: None,
            resolution: None,
            is_media: true,
            media_item_id: None,
            url: Some(url.clone()),
        };

        let entry = Arc::new(DirectEntry {
            hash: hash.clone(),
            url: Mutex::new(url.clone()),
            headers: headers.unwrap_or_default(),
            title,
            year,
            media_type: mt,
            tmdb_id,
            save_path: base_dir,
            out_path: out_path.clone(),
            part_path,
            state_path,
            is_hls,
            added_on: now_unix(),
            shared: shared.clone(),
            item: Mutex::new(item),
            runtime: Mutex::new(Runtime {
                cancel: None,
                handle: None,
            }),
            paused: AtomicBool::new(false),
            deleting: AtomicBool::new(false),
            chunk_size: AtomicU64::new(0),
            etag: Mutex::new(None),
            last_modified: Mutex::new(None),
            hls: Mutex::new(None),
            hls_priority: Mutex::new(Vec::new()),
            hls_wake: tokio::sync::Notify::new(),
        });

        // Load prior partial state if reusing a `.part`.
        if resume_from_disk {
            entry.load_part_state_from_disk();
        }

        {
            let mut guard = match self.entries.lock() {
                Ok(g) => g,
                Err(p) => p.into_inner(),
            };
            guard.insert(hash.clone(), entry.clone());
        }
        register_stream(&hash, shared);
        entry.persist(&self.db);
        self.launch(entry.clone());
        Ok((hash, out_path.to_string_lossy().to_string()))
    }

    fn make_hash(&self) -> String {
        let mut n = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .map(|d| d.as_millis() as u64)
            .unwrap_or(0);
        loop {
            let h = format!("direct-{}", n);
            let taken = {
                let guard = match self.entries.lock() {
                    Ok(g) => g,
                    Err(p) => p.into_inner(),
                };
                guard.contains_key(&h)
            };
            if !taken {
                return h;
            }
            n += 1;
        }
    }

    fn launch(self: &Arc<Self>, entry: Arc<DirectEntry>) {
        entry.paused.store(false, Ordering::SeqCst);
        entry.deleting.store(false, Ordering::SeqCst);
        entry.shared.clear_stopped();
        let (cancel_tx, cancel_rx) = watch::channel(false);
        {
            let mut rt = match entry.runtime.lock() {
                Ok(g) => g,
                Err(p) => p.into_inner(),
            };
            if let Some(old) = rt.handle.take() {
                old.abort();
            }
            rt.cancel = Some(cancel_tx.clone());
        }
        let mgr = self.clone();
        let entry_c = entry.clone();
        let handle = tokio::spawn(async move {
            run_download(entry_c, mgr, cancel_tx, cancel_rx).await;
        });
        {
            let mut rt = match entry.runtime.lock() {
                Ok(g) => g,
                Err(p) => p.into_inner(),
            };
            rt.handle = Some(handle);
        }
    }

    // -- pause / resume / delete ---------------------------------------------

    pub async fn pause(&self, hashes: &[String]) -> Result<(), String> {
        for h in hashes {
            if !Self::is_direct_hash(h) {
                continue;
            }
            let Some(entry) = self.entry(&h.trim().to_ascii_lowercase()) else {
                continue;
            };
            let st = entry.item_state();
            if st != "downloading" && st != "queuedDL" && st != "pausedDL" {
                continue;
            }
            entry.paused.store(true, Ordering::SeqCst);
            entry.shared.set_paused_flag(true);
            self.stop_task(&entry, true).await;
            if st == "downloading" || st == "queuedDL" {
                entry.set_state("pausedDL", 0);
                entry.save_part_state(&self.db);
                entry.persist(&self.db);
            }
        }
        Ok(())
    }

    pub async fn resume(self: &Arc<Self>, hashes: &[String]) -> Result<(), String> {
        let mut restarted = Vec::new();
        for h in hashes {
            if !Self::is_direct_hash(h) {
                continue;
            }
            let Some(entry) = self.entry(&h.trim().to_ascii_lowercase()) else {
                continue;
            };
            let st = entry.item_state();
            if st != "pausedDL" && st != "error" && st != "pausedUP" {
                continue;
            }
            if st == "pausedUP" {
                // Completed file deleted from disk? Restart from scratch if missing.
                let cp = entry.item.lock().map(|i| i.content_path.clone()).unwrap_or_default();
                if !cp.is_empty() && Path::new(&cp).exists() {
                    continue;
                }
                entry.shared.clear_stopped();
                entry.shared.mark_done_from_scratch();
            }
            if st == "error" {
                // Retry failed chunks (or restart if layout was never built).
                if entry.is_hls {
                    if let Ok(mut g) = entry.hls.lock() {
                        if let Some(p) = g.as_mut() {
                            for (i, d) in p.completed.iter_mut().enumerate() {
                                if !*d && seg_path(&entry.out_path, i).exists() {
                                    *d = true;
                                }
                            }
                        }
                    }
                }
            }
            let _ = self.resume_one(&entry).await;
            restarted.push(entry);
        }
        let settings = self.db.get_settings()?;
        self.limiter.set_kbps(settings.active_speed_limits().0);
        let _ = restarted;
        Ok(())
    }

    async fn resume_one(self: &Arc<Self>, entry: &Arc<DirectEntry>) -> Result<(), String> {
        // Make sure a previous task has fully exited before spawning a new one.
        self.stop_task(entry, false).await;
        entry.paused.store(false, Ordering::SeqCst);
        entry.deleting.store(false, Ordering::SeqCst);
        entry.shared.clear_stopped();
        entry.shared.set_paused_flag(false);
        entry.set_state("downloading", 0);
        entry.persist(&self.db);
        self.launch(entry.clone());
        Ok(())
    }

    async fn stop_task(&self, entry: &Arc<DirectEntry>, send_cancel: bool) {
        let (tx, handle) = {
            let mut rt = match entry.runtime.lock() {
                Ok(g) => g,
                Err(p) => p.into_inner(),
            };
            let tx = rt.cancel.clone();
            let handle = rt.handle.take();
            if send_cancel {
                if let Some(ref tx) = tx {
                    let _ = tx.send(true);
                }
            }
            (tx, handle)
        };
        if send_cancel {
            if let Some(tx) = tx {
                let _ = tx.send(true);
            }
        }
        if let Some(mut h) = handle {
            // Workers are cancel-aware, so this normally returns in a few ms.
            // If something still refuses to unwind, force-abort instead of
            // leaving the UI stuck on "Pausing...".
            if tokio::time::timeout(STOP_GRACE, &mut h).await.is_err() {
                eprintln!("[direct-dl] {} task did not stop within grace period; aborting", entry.hash);
                h.abort();
                let _ = h.await;
            }
        }
    }

    pub async fn delete(&self, hashes: &[String], delete_files: bool) -> Result<(), String> {
        for h in hashes {
            if !Self::is_direct_hash(h) {
                continue;
            }
            let key = h.trim().to_ascii_lowercase();
            let Some(entry) = self.entry(&key) else {
                continue;
            };
            entry.deleting.store(true, Ordering::SeqCst);
            entry.paused.store(true, Ordering::SeqCst);
            self.stop_task(&entry, true).await;
            {
                let mut guard = match self.entries.lock() {
                    Ok(g) => g,
                    Err(p) => p.into_inner(),
                };
                guard.remove(&key);
            }
            unregister_stream(&key);
            let _ = self.db.delete_direct_download(&key);
            let _ = std::fs::remove_file(&entry.state_path);
            let _ = std::fs::remove_dir_all(segments_dir_for(&entry.out_path));
            if delete_files {
                let _ = std::fs::remove_file(&entry.part_path);
                let _ = std::fs::remove_file(&entry.out_path);
                // HLS `.ts` fallback output
                let ts = entry.out_path.with_extension("ts");
                if ts != entry.out_path {
                    let _ = std::fs::remove_file(ts);
                }
                // Final content path recorded for completed downloads
                let cp = entry
                    .item
                    .lock()
                    .map(|i| i.content_path.clone())
                    .unwrap_or_default();
                if !cp.is_empty() && Path::new(&cp) != entry.out_path {
                    let _ = std::fs::remove_file(cp);
                }
                // Remove the per-title folder we created if it is now empty.
                if let Some(parent) = entry.out_path.parent() {
                    let is_title_folder = parent
                        .file_name()
                        .map(|n| n.to_string_lossy() == sanitize_file_name(&entry.title))
                        .unwrap_or(false);
                    if is_title_folder {
                        let _ = std::fs::remove_dir(parent);
                    }
                }
            }
        }
        Ok(())
    }

    pub async fn pause_hash(&self, hash: &str) -> Result<(), String> {
        self.pause(&[hash.to_string()]).await
    }
}
