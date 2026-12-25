use crate::builtin_torrent::BuiltinTorrentEngine;
use crate::db::Database;
use crate::models::{AppSettings, TorrentItem};
use crate::torrent_enrichment;
use std::cmp::Ordering;
use std::path::Path;
use std::sync::atomic::AtomicBool;
use std::sync::Arc;

/// Stable "Last Added" ordering: newest first, with ties broken by title and
/// hash so the list keeps the same order across restarts even when several
/// torrents share the same second-resolution timestamp.
pub fn cmp_added_desc(
    a_added: i64,
    a_title: &str,
    a_hash: &str,
    b_added: i64,
    b_title: &str,
    b_hash: &str,
) -> Ordering {
    b_added
        .cmp(&a_added)
        .then_with(|| a_title.to_lowercase().cmp(&b_title.to_lowercase()))
        .then_with(|| a_hash.cmp(b_hash))
}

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

pub fn use_builtin(_settings: &AppSettings) -> bool {
    true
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
    let raw_list = match builtin.as_deref() {
        Some(engine) => engine.list_torrents().await?,
        None => Vec::new(),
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
    _qbt_client: &reqwest::Client,
    builtin: Option<&BuiltinTorrentEngine>,
    _settings: &AppSettings,
    hashes: &[String],
) -> Result<(), String> {
    let engine = builtin.ok_or_else(|| "Built-in torrent engine is not ready.".to_string())?;
    engine.pause_torrents(hashes).await
}

pub async fn resume_torrents(
    _qbt_client: &reqwest::Client,
    builtin: Option<&BuiltinTorrentEngine>,
    _settings: &AppSettings,
    hashes: &[String],
) -> Result<(), String> {
    let engine = builtin.ok_or_else(|| "Built-in torrent engine is not ready.".to_string())?;
    engine.resume_torrents(hashes).await
}

pub async fn delete_torrents(
    _qbt_client: &reqwest::Client,
    builtin: Option<&BuiltinTorrentEngine>,
    _settings: &AppSettings,
    hashes: &[String],
    delete_files: bool,
) -> Result<(), String> {
    let engine = builtin.ok_or_else(|| "Built-in torrent engine is not ready.".to_string())?;
    engine.delete_torrents(hashes, delete_files).await
}

pub async fn recheck_torrents(
    _qbt_client: &reqwest::Client,
    builtin: Option<&BuiltinTorrentEngine>,
    _settings: &AppSettings,
    hashes: &[String],
) -> Result<(), String> {
    let engine = builtin.ok_or_else(|| "Built-in torrent engine is not ready.".to_string())?;
    engine.recheck_torrents(hashes).await
}

pub async fn set_torrent_location(
    _qbt_client: &reqwest::Client,
    builtin: Option<&BuiltinTorrentEngine>,
    _settings: &AppSettings,
    hash: &str,
    location: &str,
    move_files: bool,
) -> Result<(), String> {
    let engine = builtin.ok_or_else(|| "Built-in torrent engine is not ready.".to_string())?;
    engine
        .set_torrent_location(hash, location, move_files)
        .await
}

pub async fn add_magnet(
    _qbt_client: &reqwest::Client,
    builtin: Option<&BuiltinTorrentEngine>,
    _settings: &AppSettings,
    magnet: &str,
    save_path: Option<&str>,
    paused: bool,
    _category: Option<&str>,
    sequential: bool,
) -> Result<(), String> {
    let engine = builtin.ok_or_else(|| "Built-in torrent engine is not ready.".to_string())?;
    engine
        .add_magnet(magnet, save_path, paused, sequential, None)
        .await
}

pub async fn add_torrent_bytes_with_files(
    _qbt_client: &reqwest::Client,
    builtin: Option<&BuiltinTorrentEngine>,
    _settings: &AppSettings,
    bytes: Vec<u8>,
    _filename: &str,
    save_path: Option<&str>,
    paused: bool,
    sequential: bool,
    only_files: Option<Vec<usize>>,
) -> Result<(), String> {
    let engine = builtin.ok_or_else(|| "Built-in torrent engine is not ready.".to_string())?;
    engine
        .add_torrent_bytes(bytes, save_path, paused, sequential, only_files)
        .await
}

pub async fn get_torrent_files(
    _qbt_client: &reqwest::Client,
    builtin: Option<&BuiltinTorrentEngine>,
    _settings: &AppSettings,
    hash: &str,
) -> Result<Vec<TorrentFileEntry>, String> {
    let engine = builtin.ok_or_else(|| "Built-in torrent engine is not ready.".to_string())?;
    engine.get_torrent_files(hash).await
}

pub async fn get_torrent_properties(
    _qbt_client: &reqwest::Client,
    builtin: Option<&BuiltinTorrentEngine>,
    _settings: &AppSettings,
    hash: &str,
) -> Result<TorrentProperties, String> {
    let engine = builtin.ok_or_else(|| "Built-in torrent engine is not ready.".to_string())?;
    engine.get_torrent_properties(hash).await
}

pub async fn get_torrent_piece_states(
    _qbt_client: &reqwest::Client,
    builtin: Option<&BuiltinTorrentEngine>,
    _settings: &AppSettings,
    hash: &str,
) -> Result<Vec<i32>, String> {
    let _ = (builtin, hash);
    Ok(Vec::new())
}

pub async fn get_torrent_basic_state(
    _qbt_client: &reqwest::Client,
    builtin: Option<&BuiltinTorrentEngine>,
    _settings: &AppSettings,
    hash: &str,
) -> Result<(String, u64), String> {
    let engine = builtin.ok_or_else(|| "Built-in torrent engine is not ready.".to_string())?;
    engine.get_torrent_basic_state(hash).await
}

pub async fn ensure_sequential_download(
    _qbt_client: &reqwest::Client,
    _builtin: Option<&BuiltinTorrentEngine>,
    _settings: &AppSettings,
    _hash: &str,
) -> Result<(), String> {
    Ok(())
}

pub async fn get_incomplete_torrent_paths(
    _qbt_client: &reqwest::Client,
    builtin: Option<&BuiltinTorrentEngine>,
    _settings: &AppSettings,
) -> Vec<String> {
    match builtin {
        Some(engine) => engine.get_incomplete_torrent_paths().await,
        None => Vec::new(),
    }
}
