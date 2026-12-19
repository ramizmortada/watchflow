use crate::builtin_torrent::BuiltinTorrentEngine;
use crate::db::Database;
use crate::models::{AppSettings, TorrentItem};
use crate::qbittorrent;
use crate::torrent_enrichment;
use std::path::Path;
use std::sync::atomic::AtomicBool;
use std::sync::Arc;

#[derive(Debug, Clone)]
pub struct RawTorrent {
    pub hash: String,
    pub name: String,
    pub size: i64,
    pub progress: f64,
    pub dlspeed: i64,
    pub upspeed: i64,
    pub eta: i64,
    pub state: String,
    pub num_seeds: i64,
    pub num_leechs: i64,
    pub save_path: String,
    pub content_path: String,
    pub added_on: i64,
    pub category: String,
}

#[derive(Debug, Clone)]
pub struct TorrentFileEntry {
    pub name: String,
    pub size: u64,
    pub progress: f64,
}

#[derive(Debug, Clone)]
pub struct TorrentProperties {
    pub save_path: String,
    pub piece_size: u64,
}

pub fn use_builtin(settings: &AppSettings) -> bool {
    settings.torrent_engine.trim() != "qbittorrent"
}

pub async fn list_torrents_enriched(
    app: &tauri::AppHandle,
    qbt_client: &reqwest::Client,
    builtin: Option<Arc<BuiltinTorrentEngine>>,
    db: &Arc<Database>,
    cache_dir: &Path,
    settings: &AppSettings,
    matching_flag: &Arc<AtomicBool>,
) -> Result<Vec<TorrentItem>, String> {
    let raw_list = if use_builtin(settings) {
        match builtin.as_deref() {
            Some(engine) => engine.list_torrents().await?,
            None => Vec::new(),
        }
    } else {
        qbittorrent::get_raw_torrents_shared(qbt_client, settings).await?
    };

    torrent_enrichment::enrich_torrents(
        app,
        qbt_client,
        builtin,
        db,
        cache_dir,
        settings,
        raw_list,
        matching_flag,
    )
    .await
}

pub async fn pause_torrents(
    qbt_client: &reqwest::Client,
    builtin: Option<&BuiltinTorrentEngine>,
    settings: &AppSettings,
    hashes: &[String],
) -> Result<(), String> {
    if use_builtin(settings) {
        let engine = builtin.ok_or_else(|| "Built-in torrent engine is not ready.".to_string())?;
        engine.pause_torrents(hashes).await
    } else {
        qbittorrent::pause_torrents(qbt_client, settings, hashes).await
    }
}

pub async fn resume_torrents(
    qbt_client: &reqwest::Client,
    builtin: Option<&BuiltinTorrentEngine>,
    settings: &AppSettings,
    hashes: &[String],
) -> Result<(), String> {
    if use_builtin(settings) {
        let engine = builtin.ok_or_else(|| "Built-in torrent engine is not ready.".to_string())?;
        engine.resume_torrents(hashes).await
    } else {
        qbittorrent::resume_torrents(qbt_client, settings, hashes).await
    }
}

pub async fn delete_torrents(
    qbt_client: &reqwest::Client,
    builtin: Option<&BuiltinTorrentEngine>,
    settings: &AppSettings,
    hashes: &[String],
    delete_files: bool,
) -> Result<(), String> {
    if use_builtin(settings) {
        let engine = builtin.ok_or_else(|| "Built-in torrent engine is not ready.".to_string())?;
        engine.delete_torrents(hashes, delete_files).await
    } else {
        qbittorrent::delete_torrents(qbt_client, settings, hashes, delete_files).await
    }
}

pub async fn recheck_torrents(
    qbt_client: &reqwest::Client,
    builtin: Option<&BuiltinTorrentEngine>,
    settings: &AppSettings,
    hashes: &[String],
) -> Result<(), String> {
    if use_builtin(settings) {
        let engine = builtin.ok_or_else(|| "Built-in torrent engine is not ready.".to_string())?;
        engine.recheck_torrents(hashes).await
    } else {
        qbittorrent::recheck_torrents(qbt_client, settings, hashes).await
    }
}

pub async fn set_torrent_location(
    qbt_client: &reqwest::Client,
    builtin: Option<&BuiltinTorrentEngine>,
    settings: &AppSettings,
    hash: &str,
    location: &str,
    move_files: bool,
) -> Result<(), String> {
    if use_builtin(settings) {
        let engine = builtin.ok_or_else(|| "Built-in torrent engine is not ready.".to_string())?;
        engine
            .set_torrent_location(hash, location, move_files)
            .await
    } else {
        qbittorrent::set_torrent_location(qbt_client, settings, &[hash.to_string()], location).await
    }
}

pub async fn add_magnet(
    qbt_client: &reqwest::Client,
    builtin: Option<&BuiltinTorrentEngine>,
    settings: &AppSettings,
    magnet: &str,
    save_path: Option<&str>,
    paused: bool,
    category: Option<&str>,
    sequential: bool,
) -> Result<(), String> {
    if use_builtin(settings) {
        let engine = builtin.ok_or_else(|| "Built-in torrent engine is not ready.".to_string())?;
        engine
            .add_magnet(magnet, save_path, paused, sequential, None)
            .await
    } else {
        qbittorrent::add_magnet_ext(
            qbt_client, settings, magnet, save_path, paused, category, sequential,
        )
        .await
    }
}

pub async fn add_torrent_bytes(
    qbt_client: &reqwest::Client,
    builtin: Option<&BuiltinTorrentEngine>,
    settings: &AppSettings,
    bytes: Vec<u8>,
    filename: &str,
    save_path: Option<&str>,
    paused: bool,
    sequential: bool,
) -> Result<(), String> {
    add_torrent_bytes_with_files(
        qbt_client, builtin, settings, bytes, filename, save_path, paused, sequential, None,
    )
    .await
}

pub async fn add_torrent_bytes_with_files(
    qbt_client: &reqwest::Client,
    builtin: Option<&BuiltinTorrentEngine>,
    settings: &AppSettings,
    bytes: Vec<u8>,
    filename: &str,
    save_path: Option<&str>,
    paused: bool,
    sequential: bool,
    only_files: Option<Vec<usize>>,
) -> Result<(), String> {
    if use_builtin(settings) {
        let engine = builtin.ok_or_else(|| "Built-in torrent engine is not ready.".to_string())?;
        engine
            .add_torrent_bytes(bytes, save_path, paused, sequential, only_files)
            .await
    } else {
        qbittorrent::add_torrent_bytes_ext(
            qbt_client, settings, bytes, filename, save_path, paused, sequential,
        )
        .await
    }
}

pub async fn get_torrent_files(
    qbt_client: &reqwest::Client,
    builtin: Option<&BuiltinTorrentEngine>,
    settings: &AppSettings,
    hash: &str,
) -> Result<Vec<TorrentFileEntry>, String> {
    if use_builtin(settings) {
        let engine = builtin.ok_or_else(|| "Built-in torrent engine is not ready.".to_string())?;
        engine.get_torrent_files(hash).await
    } else {
        let files = qbittorrent::get_torrent_files(qbt_client, settings, hash).await?;
        Ok(files
            .into_iter()
            .map(|f| TorrentFileEntry {
                name: f.name,
                size: f.size,
                progress: f.progress,
            })
            .collect())
    }
}

pub async fn get_torrent_properties(
    qbt_client: &reqwest::Client,
    builtin: Option<&BuiltinTorrentEngine>,
    settings: &AppSettings,
    hash: &str,
) -> Result<TorrentProperties, String> {
    if use_builtin(settings) {
        let engine = builtin.ok_or_else(|| "Built-in torrent engine is not ready.".to_string())?;
        engine.get_torrent_properties(hash).await
    } else {
        let props = qbittorrent::get_torrent_properties(qbt_client, settings, hash).await?;
        Ok(TorrentProperties {
            save_path: props.save_path,
            piece_size: props.piece_size,
        })
    }
}

pub async fn get_torrent_piece_states(
    qbt_client: &reqwest::Client,
    builtin: Option<&BuiltinTorrentEngine>,
    settings: &AppSettings,
    hash: &str,
) -> Result<Vec<i32>, String> {
    if use_builtin(settings) {
        // Built-in engine streams directly via librqbit::ManagedTorrent::stream() or disk;
        // returning empty lets callers fall back cleanly when not using qBittorrent piece polling.
        let _ = (builtin, hash);
        Ok(Vec::new())
    } else {
        qbittorrent::get_torrent_piece_states(qbt_client, settings, hash).await
    }
}

pub async fn get_torrent_basic_state(
    qbt_client: &reqwest::Client,
    builtin: Option<&BuiltinTorrentEngine>,
    settings: &AppSettings,
    hash: &str,
) -> Result<(String, u64), String> {
    if use_builtin(settings) {
        let engine = builtin.ok_or_else(|| "Built-in torrent engine is not ready.".to_string())?;
        engine.get_torrent_basic_state(hash).await
    } else {
        qbittorrent::get_torrent_basic_state(qbt_client, settings, hash).await
    }
}

pub async fn ensure_sequential_download(
    qbt_client: &reqwest::Client,
    _builtin: Option<&BuiltinTorrentEngine>,
    settings: &AppSettings,
    hash: &str,
) -> Result<(), String> {
    if use_builtin(settings) {
        // librqbit's stream API natively prioritizes sequential bytes when reading
        Ok(())
    } else {
        qbittorrent::ensure_sequential_download(qbt_client, settings, hash).await
    }
}

pub async fn get_incomplete_torrent_paths(
    qbt_client: &reqwest::Client,
    builtin: Option<&BuiltinTorrentEngine>,
    settings: &AppSettings,
) -> Vec<String> {
    if use_builtin(settings) {
        match builtin {
            Some(engine) => engine.get_incomplete_torrent_paths().await,
            None => Vec::new(),
        }
    } else {
        qbittorrent::get_incomplete_torrent_paths(qbt_client, settings).await
    }
}
