use crate::db::Database;
use crate::torrent_engine::{RawTorrent, TorrentFileEntry, TorrentProperties};
use librqbit::api::TorrentIdOrHash;
use librqbit::limits::LimitsConfig;
use librqbit::{
    AddTorrent, AddTorrentOptions, AddTorrentResponse, ManagedTorrent, Session, SessionOptions,
    SessionPersistenceConfig, TorrentStatsState,
};
use std::borrow::Cow;
use std::collections::HashMap;
use std::num::NonZeroU32;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};
use tokio::sync::OnceCell;

fn kbps_to_nonzero_bps(kbps: u32) -> Option<NonZeroU32> {
    if kbps == 0 {
        None
    } else {
        NonZeroU32::new(kbps.saturating_mul(1024))
    }
}

pub struct BuiltinTorrentEngine {
    default_output_folder: PathBuf,
    persistence_folder: PathBuf,
    session: OnceCell<Arc<Session>>,
    added_on: Mutex<HashMap<String, i64>>,
    db: Arc<Database>,
    initial_limits: Mutex<LimitsConfig>,
}

impl BuiltinTorrentEngine {
    pub fn new(default_output_folder: PathBuf, data_dir: &Path, db: Arc<Database>) -> Self {
        Self {
            default_output_folder,
            persistence_folder: data_dir.join("rqbit_session"),
            session: OnceCell::new(),
            added_on: Mutex::new(HashMap::new()),
            db,
            initial_limits: Mutex::new(LimitsConfig::default()),
        }
    }

    pub async fn warmup(&self) {
        let _ = self.get_session().await;
    }

    pub fn set_speed_limits(&self, dl_kbps: u32, ul_kbps: u32) {
        let dl_bps = kbps_to_nonzero_bps(dl_kbps);
        let ul_bps = kbps_to_nonzero_bps(ul_kbps);
        if let Ok(mut lim) = self.initial_limits.lock() {
            lim.download_bps = dl_bps;
            lim.upload_bps = ul_bps;
        }
        if let Some(session) = self.session.get() {
            session.ratelimits.set_download_bps(dl_bps);
            session.ratelimits.set_upload_bps(ul_bps);
        }
    }

    pub fn default_output_folder(&self) -> &Path {
        &self.default_output_folder
    }

    async fn get_session(&self) -> Result<Arc<Session>, String> {
        let out_dir = self.default_output_folder.clone();
        let persist_dir = self.persistence_folder.clone();
        let ratelimits = self
            .initial_limits
            .lock()
            .map(|l| *l)
            .unwrap_or_default();
        self.session
            .get_or_try_init(|| async move {
                let _ = std::fs::create_dir_all(&out_dir);
                let _ = std::fs::create_dir_all(&persist_dir);
                let opts = SessionOptions {
                    fastresume: true,
                    ratelimits,
                    persistence: Some(SessionPersistenceConfig::Json {
                        folder: Some(persist_dir),
                    }),
                    ..Default::default()
                };
                Session::new_with_opts(out_dir, opts)
                    .await
                    .map_err(|e| format!("Failed to start built-in torrent engine: {}", e))
            })
            .await
            .cloned()
    }

    fn record_added_time(&self, hash: &str) -> i64 {
        let key = hash.to_lowercase();
        if let Ok(map) = self.added_on.lock() {
            if let Some(ts) = map.get(&key) {
                return *ts;
            }
        }
        // Recover the original add time after a restart; only stamp "now"
        // (and persist it) the first time a torrent is ever seen.
        let ts = match self.db.get_torrent_added_on(&key).ok().flatten() {
            Some(ts) => ts,
            None => {
                let now = chrono::Utc::now().timestamp();
                let _ = self.db.set_torrent_added_on(&key, now);
                now
            }
        };
        if let Ok(mut map) = self.added_on.lock() {
            map.insert(key, ts);
        }
        ts
    }

    fn find_handle_by_hash(session: &Session, hash: &str) -> Option<Arc<ManagedTorrent>> {
        let target = hash.trim().to_lowercase();
        session.with_torrents(|iter| {
            for (_, handle) in iter {
                let h = handle.info_hash().as_string().to_lowercase();
                if h == target {
                    return Some(handle.clone());
                }
            }
            None
        })
    }

    pub async fn list_torrents(&self) -> Result<Vec<RawTorrent>, String> {
        let session = self.get_session().await?;
        let mut items: Vec<RawTorrent> = session.with_torrents(|iter| {
            iter.map(|(_, handle)| {
                let hash = handle.info_hash().as_string().to_lowercase();
                let stats = handle.stats();
                let name = handle
                    .name()
                    .unwrap_or_else(|| format!("Torrent {}", &hash[..hash.len().min(8)]));
                let total = stats.total_bytes;
                let progress = if total > 0 {
                    (stats.progress_bytes as f64 / total as f64).clamp(0.0, 1.0)
                } else if stats.finished {
                    1.0
                } else {
                    0.0
                };

                let (dlspeed, upspeed, eta, num_seeds, num_leechs) = match stats.live.as_ref() {
                    Some(live) => {
                        let dl = live.download_speed.as_bytes() as i64;
                        let ul = live.upload_speed.as_bytes() as i64;
                        let eta_secs = live
                            .time_remaining
                            .as_ref()
                            .map(|_| {
                                if dl > 0 && total > stats.progress_bytes {
                                    ((total - stats.progress_bytes) / dl as u64) as i64
                                } else {
                                    8_640_000
                                }
                            })
                            .unwrap_or(8_640_000);
                        let peers = live.snapshot.peer_stats.live as i64;
                        (dl, ul, eta_secs, peers, 0)
                    }
                    None => (0, 0, 8_640_000, 0, 0),
                };

                let state = match stats.state {
                    TorrentStatsState::Initializing { .. } => "checkingDL",
                    TorrentStatsState::Paused => {
                        if stats.finished {
                            "pausedUP"
                        } else {
                            "pausedDL"
                        }
                    }
                    TorrentStatsState::Error => "error",
                    TorrentStatsState::Live => {
                        if stats.finished {
                            if upspeed > 0 {
                                "uploading"
                            } else {
                                "stalledUP"
                            }
                        } else if dlspeed > 0 {
                            "downloading"
                        } else {
                            "stalledDL"
                        }
                    }
                }
                .to_string();

                let save_path = handle.output_folder().to_string_lossy().to_string();
                let content_path = handle
                    .with_metadata(|meta| {
                        let base = handle.output_folder();
                        if meta.file_infos.len() == 1 {
                            base.join(&meta.file_infos[0].relative_filename)
                                .to_string_lossy()
                                .to_string()
                        } else {
                            // In librqbit, output_folder IS the root directory containing file_infos
                            base.to_string_lossy().to_string()
                        }
                    })
                    .unwrap_or_else(|_| save_path.clone());

                let added_on = self.record_added_time(&hash);

                RawTorrent {
                    hash,
                    name,
                    size: total as i64,
                    progress,
                    dlspeed,
                    upspeed,
                    eta,
                    state,
                    num_seeds,
                    num_leechs,
                    save_path,
                    content_path,
                    added_on,
                    category: String::new(),
                }
            })
            .collect()
        });

        items.sort_by(|a, b| {
            crate::torrent_engine::cmp_added_desc(
                a.added_on, &a.name, &a.hash, b.added_on, &b.name, &b.hash,
            )
        });
        Ok(items)
    }

    pub async fn add_magnet(
        &self,
        magnet: &str,
        save_path: Option<&str>,
        paused: bool,
        _sequential: bool,
        only_files: Option<Vec<usize>>,
    ) -> Result<(), String> {
        let session = self.get_session().await?;
        let output_folder = save_path
            .map(|s| s.trim())
            .filter(|s| !s.is_empty())
            .map(|s| s.to_string());
        let opts = AddTorrentOptions {
            paused,
            overwrite: true,
            output_folder,
            only_files,
            ..Default::default()
        };
        let resp = session
            .add_torrent(AddTorrent::Url(Cow::Owned(magnet.to_string())), Some(opts))
            .await
            .map_err(|e| format!("Failed to add magnet to built-in engine: {}", e))?;
        if let AddTorrentResponse::Added(_, handle) | AddTorrentResponse::AlreadyManaged(_, handle) =
            resp
        {
            self.record_added_time(&handle.info_hash().as_string());
        }
        Ok(())
    }

    pub async fn add_torrent_bytes(
        &self,
        bytes: Vec<u8>,
        save_path: Option<&str>,
        paused: bool,
        _sequential: bool,
        only_files: Option<Vec<usize>>,
    ) -> Result<(), String> {
        let session = self.get_session().await?;
        let output_folder = save_path
            .map(|s| s.trim())
            .filter(|s| !s.is_empty())
            .map(|s| s.to_string());
        let opts = AddTorrentOptions {
            paused,
            overwrite: true,
            output_folder,
            only_files,
            ..Default::default()
        };
        let resp = session
            .add_torrent(AddTorrent::TorrentFileBytes(bytes.into()), Some(opts))
            .await
            .map_err(|e| format!("Failed to add .torrent to built-in engine: {}", e))?;
        if let AddTorrentResponse::Added(_, handle) | AddTorrentResponse::AlreadyManaged(_, handle) =
            resp
        {
            self.record_added_time(&handle.info_hash().as_string());
        }
        Ok(())
    }

    pub async fn pause_all(&self) -> Result<(), String> {
        let Some(session) = self.session.get().cloned() else {
            return Ok(());
        };
        let handles: Vec<Arc<ManagedTorrent>> = session.with_torrents(|iter| {
            iter.filter(|(_, h)| !h.is_paused())
                .map(|(_, h)| h.clone())
                .collect()
        });
        for h in handles {
            let _ = session.pause(&h).await;
        }
        Ok(())
    }

    pub async fn resume_all(&self) -> Result<(), String> {
        let Some(session) = self.session.get().cloned() else {
            return Ok(());
        };
        let handles: Vec<Arc<ManagedTorrent>> = session.with_torrents(|iter| {
            iter.filter(|(_, h)| h.is_paused())
                .map(|(_, h)| h.clone())
                .collect()
        });
        for h in handles {
            let _ = session.unpause(&h).await;
        }
        Ok(())
    }

    pub async fn pause_torrents(&self, hashes: &[String]) -> Result<(), String> {
        let session = self.get_session().await?;
        for h in hashes {
            if let Some(handle) = Self::find_handle_by_hash(&session, h) {
                session
                    .pause(&handle)
                    .await
                    .map_err(|e| format!("Failed to pause torrent: {}", e))?;
            }
        }
        Ok(())
    }

    pub async fn resume_torrents(&self, hashes: &[String]) -> Result<(), String> {
        let session = self.get_session().await?;
        for h in hashes {
            if let Some(handle) = Self::find_handle_by_hash(&session, h) {
                session
                    .unpause(&handle)
                    .await
                    .map_err(|e| format!("Failed to resume torrent: {}", e))?;
            }
        }
        Ok(())
    }

    pub async fn remove_if_different_folder(
        &self,
        hash: &str,
        desired_folder: Option<&str>,
    ) -> Result<(), String> {
        let Some(desired) = desired_folder.map(|s| s.trim()).filter(|s| !s.is_empty()) else {
            return Ok(());
        };
        let session = self.get_session().await?;
        let Some(handle) = Self::find_handle_by_hash(&session, hash) else {
            return Ok(());
        };
        let current = handle.output_folder().to_string_lossy().to_string();
        let norm_cur = current.trim().trim_end_matches(['\\', '/']).to_lowercase();
        let norm_des = desired.trim_end_matches(['\\', '/']).to_lowercase();
        if norm_cur != norm_des {
            if let Ok(id_or_hash) = TorrentIdOrHash::parse(hash.trim()) {
                let _ = session.delete(id_or_hash, false).await;
            }
        }
        Ok(())
    }

    pub async fn set_torrent_location(
        &self,
        hash: &str,
        new_location: &str,
        move_files: bool,
    ) -> Result<(), String> {
        let new_dir = PathBuf::from(new_location.trim());
        if new_location.trim().is_empty() {
            return Err("Location cannot be empty.".to_string());
        }
        let session = self.get_session().await?;
        let Some(handle) = Self::find_handle_by_hash(&session, hash) else {
            return Err("Torrent not found in built-in engine.".to_string());
        };
        let old_dir = handle.output_folder().to_path_buf();
        let was_paused = handle.is_paused();
        let (torrent_bytes, rel_files) = handle
            .with_metadata(|meta| {
                let rels: Vec<PathBuf> = meta
                    .file_infos
                    .iter()
                    .map(|f| f.relative_filename.clone())
                    .collect();
                (meta.torrent_bytes.clone(), rels)
            })
            .map_err(|_| "Waiting for torrent metadata before changing location.".to_string())?;

        let id_or_hash = TorrentIdOrHash::parse(hash.trim())
            .map_err(|e| format!("Invalid torrent hash: {}", e))?;
        session
            .delete(id_or_hash, false)
            .await
            .map_err(|e| format!("Failed to detach torrent: {}", e))?;

        let norm_old = old_dir
            .to_string_lossy()
            .trim()
            .trim_end_matches(['\\', '/'])
            .to_lowercase();
        let norm_new = new_dir
            .to_string_lossy()
            .trim()
            .trim_end_matches(['\\', '/'])
            .to_lowercase();

        if move_files && norm_old != norm_new {
            for rel in &rel_files {
                let src = old_dir.join(rel);
                if !src.exists() {
                    continue;
                }
                let dst = new_dir.join(rel);
                if let Some(parent) = dst.parent() {
                    std::fs::create_dir_all(parent)
                        .map_err(|e| format!("Failed to create destination folder: {}", e))?;
                }
                if std::fs::rename(&src, &dst).is_err() {
                    // Fallback across different drives/volumes
                    std::fs::copy(&src, &dst)
                        .map_err(|e| format!("Failed to copy '{}': {}", rel.display(), e))?;
                    let _ = std::fs::remove_file(&src);
                }
            }
        }

        let _ = std::fs::create_dir_all(&new_dir);
        let opts = AddTorrentOptions {
            paused: was_paused,
            overwrite: true,
            output_folder: Some(new_dir.to_string_lossy().to_string()),
            ..Default::default()
        };
        session
            .add_torrent(AddTorrent::TorrentFileBytes(torrent_bytes), Some(opts))
            .await
            .map_err(|e| format!("Failed to re-add torrent at new location: {}", e))?;
        Ok(())
    }

    pub async fn recheck_torrents(&self, hashes: &[String]) -> Result<(), String> {
        let session = self.get_session().await?;
        for h in hashes {
            let Some(handle) = Self::find_handle_by_hash(&session, h) else {
                continue;
            };
            let output_folder = handle.output_folder().to_string_lossy().to_string();
            let was_paused = handle.is_paused();
            let torrent_bytes = handle
                .with_metadata(|meta| meta.torrent_bytes.clone())
                .map_err(|_| "Waiting for torrent metadata before rechecking.".to_string())?;
            let id_or_hash = TorrentIdOrHash::parse(h.trim())
                .map_err(|e| format!("Invalid torrent hash: {}", e))?;
            session
                .delete(id_or_hash, false)
                .await
                .map_err(|e| format!("Failed to reset torrent for recheck: {}", e))?;
            let opts = AddTorrentOptions {
                paused: was_paused,
                overwrite: true,
                output_folder: Some(output_folder),
                ..Default::default()
            };
            session
                .add_torrent(AddTorrent::TorrentFileBytes(torrent_bytes), Some(opts))
                .await
                .map_err(|e| format!("Failed to re-add torrent for recheck: {}", e))?;
        }
        Ok(())
    }

    pub async fn delete_torrents(&self, hashes: &[String], delete_files: bool) -> Result<(), String> {
        let session = self.get_session().await?;
        for h in hashes {
            if let Ok(id_or_hash) = TorrentIdOrHash::parse(h.trim()) {
                session
                    .delete(id_or_hash, delete_files)
                    .await
                    .map_err(|e| format!("Failed to delete torrent: {}", e))?;
                let key = h.to_lowercase();
                if let Ok(mut map) = self.added_on.lock() {
                    map.remove(&key);
                }
                let _ = self.db.delete_torrent_added_on(&key);
            }
        }
        Ok(())
    }

    pub async fn get_torrent_files(&self, hash: &str) -> Result<Vec<TorrentFileEntry>, String> {
        let session = self.get_session().await?;
        let Some(handle) = Self::find_handle_by_hash(&session, hash) else {
            return Err("Torrent not found in built-in engine.".to_string());
        };
        let stats = handle.stats();
        handle
            .with_metadata(|meta| {
                meta.file_infos
                    .iter()
                    .enumerate()
                    .map(|(idx, f)| {
                        let done = stats.file_progress.get(idx).copied().unwrap_or(0);
                        let progress = if f.len > 0 {
                            (done as f64 / f.len as f64).clamp(0.0, 1.0)
                        } else {
                            1.0
                        };
                        TorrentFileEntry {
                            name: f.relative_filename.to_string_lossy().to_string(),
                            size: f.len,
                            progress,
                        }
                    })
                    .collect()
            })
            .map_err(|e| format!("Waiting for torrent metadata: {}", e))
    }

    pub async fn get_torrent_properties(&self, hash: &str) -> Result<TorrentProperties, String> {
        let session = self.get_session().await?;
        let Some(handle) = Self::find_handle_by_hash(&session, hash) else {
            return Err("Torrent not found in built-in engine.".to_string());
        };
        let save_path = handle.output_folder().to_string_lossy().to_string();
        let piece_size = handle
            .with_metadata(|meta| meta.info.lengths().default_piece_length() as u64)
            .unwrap_or(1);
        Ok(TorrentProperties {
            save_path,
            piece_size: piece_size.max(1),
        })
    }

    pub async fn get_torrent_basic_state(&self, hash: &str) -> Result<(String, u64), String> {
        let session = self.get_session().await?;
        let Some(handle) = Self::find_handle_by_hash(&session, hash) else {
            return Ok(("unknown".to_string(), 0));
        };
        let stats = handle.stats();
        let dl = stats
            .live
            .as_ref()
            .map(|l| l.download_speed.as_bytes())
            .unwrap_or(0);
        let state = match stats.state {
            TorrentStatsState::Initializing { .. } => "checkingDL",
            TorrentStatsState::Paused => "pausedDL",
            TorrentStatsState::Error => "error",
            TorrentStatsState::Live => {
                if stats.finished {
                    "uploading"
                } else if dl > 0 {
                    "downloading"
                } else {
                    "stalledDL"
                }
            }
        };
        Ok((state.to_string(), dl))
    }

    pub async fn get_incomplete_torrent_paths(&self) -> Vec<String> {
        let session = match tokio::time::timeout(
            std::time::Duration::from_secs(12),
            self.get_session(),
        )
        .await
        {
            Ok(Ok(s)) => s,
            _ => return Vec::new(),
        };
        session.with_torrents(|iter| {
            let mut out = Vec::new();
            for (_, handle) in iter {
                let stats = handle.stats();
                if stats.finished {
                    continue;
                }
                let base = handle.output_folder();
                if let Ok(paths) = handle.with_metadata(|meta| {
                    meta.file_infos
                        .iter()
                        .map(|f| {
                            base.join(&f.relative_filename)
                                .to_string_lossy()
                                .trim()
                                .trim_end_matches(['\\', '/'])
                                .to_lowercase()
                        })
                        .filter(|s| !s.is_empty())
                        .collect::<Vec<_>>()
                }) {
                    out.extend(paths);
                }
            }
            out
        })
    }

    pub async fn open_main_video_stream(
        &self,
        hash: &str,
    ) -> Result<(impl tokio::io::AsyncRead + tokio::io::AsyncSeek + Unpin + Send, u64, String), String> {
        let session = self.get_session().await?;
        let Some(handle) = Self::find_handle_by_hash(&session, hash) else {
            return Err("Torrent not found in built-in engine.".to_string());
        };
        let video_exts = [".mkv", ".mp4", ".avi", ".mov", ".m4v", ".webm", ".ts", ".wmv"];
        let (file_idx, file_size, file_name) = handle
            .with_metadata(|meta| {
                let mut best_video: Option<(usize, u64, String)> = None;
                let mut best_any: Option<(usize, u64, String)> = None;
                for (idx, f) in meta.file_infos.iter().enumerate() {
                    let name = f.relative_filename.to_string_lossy().to_string();
                    let lower = name.to_lowercase();
                    if best_any.as_ref().map(|b| f.len > b.1).unwrap_or(true) {
                        best_any = Some((idx, f.len, name.clone()));
                    }
                    if video_exts.iter().any(|ext| lower.ends_with(ext))
                        && best_video.as_ref().map(|b| f.len >= b.1).unwrap_or(true)
                    {
                        best_video = Some((idx, f.len, name));
                    }
                }
                best_video.or(best_any)
            })
            .map_err(|e| format!("Waiting for torrent metadata: {}", e))?
            .ok_or_else(|| "Torrent contains no files.".to_string())?;

        let stream = handle
            .stream(file_idx)
            .await
            .map_err(|e| format!("Failed to open built-in torrent stream: {}", e))?;
        Ok((stream, file_size, file_name))
    }
}
