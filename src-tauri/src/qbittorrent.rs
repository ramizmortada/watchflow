use crate::db::Database;
use crate::models::{AppSettings, TorrentItem};
use reqwest::StatusCode;
use serde::Deserialize;
use std::path::Path;
use std::sync::atomic::AtomicBool;
use std::sync::Arc;

#[derive(Debug, Deserialize)]
struct QbtRawTorrent {
    hash: String,
    name: String,
    #[serde(default)]
    size: i64,
    #[serde(default)]
    progress: f64,
    #[serde(default)]
    dlspeed: i64,
    #[serde(default)]
    upspeed: i64,
    #[serde(default)]
    eta: i64,
    #[serde(default)]
    state: String,
    #[serde(default)]
    num_seeds: i64,
    #[serde(default)]
    num_leechs: i64,
    #[serde(default)]
    save_path: String,
    #[serde(default)]
    content_path: String,
    #[serde(default)]
    added_on: i64,
    #[serde(default)]
    category: String,
    #[serde(default)]
    magnet_uri: String,
}

#[derive(Debug, Clone)]
pub struct QbtMigrationEntry {
    pub hash: String,
    pub name: String,
    pub save_path: String,
    pub content_path: String,
    pub progress: f64,
    pub state: String,
    pub magnet_uri: String,
}

pub fn build_client() -> Result<reqwest::Client, String> {
    reqwest::Client::builder()
        .cookie_store(true)
        .connect_timeout(std::time::Duration::from_secs(5))
        .timeout(std::time::Duration::from_secs(20))
        .build()
        .map_err(|e| format!("Failed to build HTTP client: {}", e))
}

fn base_url(settings: &AppSettings) -> String {
    let raw = settings.qbt_url.trim().trim_end_matches('/');
    if raw.is_empty() {
        "http://127.0.0.1:8080".to_string()
    } else {
        raw.to_string()
    }
}

fn is_local_url(url: &str) -> bool {
    let lower = url.to_lowercase();
    lower.contains("://127.0.0.1")
        || lower.contains("://localhost")
        || lower.contains("://[::1]")
}

fn is_qbittorrent_process_running() -> Option<bool> {
    #[cfg(target_os = "windows")]
    {
        use std::os::windows::process::CommandExt;
        const CREATE_NO_WINDOW: u32 = 0x0800_0000;
        let out = std::process::Command::new("tasklist")
            .args(["/FI", "IMAGENAME eq qbittorrent.exe", "/NH"])
            .creation_flags(CREATE_NO_WINDOW)
            .output()
            .ok()?;
        let stdout = String::from_utf8_lossy(&out.stdout).to_lowercase();
        Some(stdout.contains("qbittorrent.exe"))
    }
    #[cfg(not(target_os = "windows"))]
    {
        let status = std::process::Command::new("pgrep")
            .args(["-xi", "qbittorrent"])
            .stdout(std::process::Stdio::null())
            .stderr(std::process::Stdio::null())
            .status()
            .ok()?;
        Some(status.success())
    }
}

fn friendly_connect_err(url: &str, err: reqwest::Error) -> String {
    if err.is_timeout() {
        format!(
            "qBittorrent at {} timed out responding. Try again in a moment.",
            url
        )
    } else if err.is_connect() {
        if is_local_url(url) && is_qbittorrent_process_running() == Some(false) {
            format!(
                "qBittorrent is closed. Make sure qBittorrent is running, or configure qBittorrent in Settings ({}).",
                url
            )
        } else {
            format!(
                "Could not connect to qBittorrent at {}. Make sure qBittorrent is running and WebUI is enabled in Tools -> Options -> Web UI.",
                url
            )
        }
    } else {
        format!("qBittorrent request failed: {}", err)
    }
}

pub async fn login(client: &reqwest::Client, settings: &AppSettings) -> Result<(), String> {
    let url = base_url(settings);
    let resp = client
        .post(format!("{}/api/v2/auth/login", url))
        .form(&[
            ("username", settings.qbt_username.as_str()),
            ("password", settings.qbt_password.as_str()),
        ])
        .send()
        .await
        .map_err(|e| friendly_connect_err(&url, e))?;

    if !resp.status().is_success() {
        return Err(format!("qBittorrent login failed with status {}", resp.status()));
    }
    let body = resp.text().await.unwrap_or_default();
    if body.trim() == "Ok." || body.trim().is_empty() {
        Ok(())
    } else {
        Err(format!("qBittorrent authentication rejected: {}", body.trim()))
    }
}

pub async fn test_connection(client: &reqwest::Client, settings: &AppSettings) -> Result<String, String> {
    let url = base_url(settings);
    let resp = client
        .get(format!("{}/api/v2/app/version", url))
        .send()
        .await
        .map_err(|e| friendly_connect_err(&url, e))?;

    if resp.status() == StatusCode::FORBIDDEN {
        login(client, settings).await?;
        let retry = client
            .get(format!("{}/api/v2/app/version", url))
            .send()
            .await
            .map_err(|e| friendly_connect_err(&url, e))?;
        if !retry.status().is_success() {
            return Err(format!("qBittorrent returned status {}", retry.status()));
        }
        let ver = retry.text().await.unwrap_or_else(|_| "unknown".to_string());
        return Ok(ver.trim().to_string());
    }

    if !resp.status().is_success() {
        return Err(format!("qBittorrent returned status {}", resp.status()));
    }

    let ver = resp.text().await.unwrap_or_else(|_| "unknown".to_string());
    Ok(ver.trim().to_string())
}

async fn get_raw_torrents(
    client: &reqwest::Client,
    settings: &AppSettings,
) -> Result<Vec<QbtRawTorrent>, String> {
    let url = base_url(settings);
    let endpoint = format!("{}/api/v2/torrents/info?sort=added_on&reverse=true", url);
    let mut resp = client
        .get(&endpoint)
        .send()
        .await
        .map_err(|e| friendly_connect_err(&url, e))?;

    if resp.status() == StatusCode::FORBIDDEN {
        login(client, settings).await?;
        resp = client
            .get(&endpoint)
            .send()
            .await
            .map_err(|e| friendly_connect_err(&url, e))?;
    }

    if !resp.status().is_success() {
        return Err(format!("qBittorrent returned status {}", resp.status()));
    }

    resp.json::<Vec<QbtRawTorrent>>()
        .await
        .map_err(|e| format!("Failed to parse qBittorrent response: {}", e))
}

pub async fn get_raw_torrents_shared(
    client: &reqwest::Client,
    settings: &AppSettings,
) -> Result<Vec<crate::torrent_engine::RawTorrent>, String> {
    let raw = get_raw_torrents(client, settings).await?;
    Ok(raw
        .into_iter()
        .map(|t| crate::torrent_engine::RawTorrent {
            hash: t.hash,
            name: t.name,
            size: t.size,
            progress: t.progress,
            dlspeed: t.dlspeed,
            upspeed: t.upspeed,
            eta: t.eta,
            state: t.state,
            num_seeds: t.num_seeds,
            num_leechs: t.num_leechs,
            save_path: t.save_path,
            content_path: t.content_path,
            added_on: t.added_on,
            category: t.category,
        })
        .collect())
}

pub async fn get_torrents_for_migration(
    client: &reqwest::Client,
    settings: &AppSettings,
) -> Result<Vec<QbtMigrationEntry>, String> {
    let raw = get_raw_torrents(client, settings).await?;
    Ok(raw
        .into_iter()
        .map(|t| QbtMigrationEntry {
            hash: t.hash,
            name: t.name,
            save_path: t.save_path,
            content_path: t.content_path,
            progress: t.progress,
            state: t.state,
            magnet_uri: t.magnet_uri,
        })
        .collect())
}

pub async fn export_torrent_bytes(
    client: &reqwest::Client,
    settings: &AppSettings,
    hash: &str,
) -> Result<Vec<u8>, String> {
    let url = base_url(settings);
    let endpoint = format!("{}/api/v2/torrents/export", url);
    let mut resp = client
        .get(&endpoint)
        .query(&[("hash", hash)])
        .send()
        .await
        .map_err(|e| friendly_connect_err(&url, e))?;
    if resp.status() == StatusCode::FORBIDDEN {
        login(client, settings).await?;
        resp = client
            .get(&endpoint)
            .query(&[("hash", hash)])
            .send()
            .await
            .map_err(|e| friendly_connect_err(&url, e))?;
    }
    if !resp.status().is_success() {
        return Err(format!("Export failed with status {}", resp.status()));
    }
    resp.bytes()
        .await
        .map(|b| b.to_vec())
        .map_err(|e| format!("Failed to read exported .torrent: {}", e))
}

#[allow(dead_code)]
pub async fn list_torrents_enriched(
    app: &tauri::AppHandle,
    client: &reqwest::Client,
    db: &Arc<Database>,
    cache_dir: &Path,
    settings: &AppSettings,
    matching_flag: &Arc<AtomicBool>,
) -> Result<Vec<TorrentItem>, String> {
    let raw_list = get_raw_torrents_shared(client, settings).await?;
    crate::torrent_enrichment::enrich_torrents(
        app,
        client,
        None,
        db,
        cache_dir,
        settings,
        raw_list,
        matching_flag,
    )
    .await
}

async fn post_torrent_action(
    client: &reqwest::Client,
    settings: &AppSettings,
    path: &str,
    params: &[(&str, &str)],
) -> Result<(), String> {
    let url = base_url(settings);
    let endpoint = format!("{}/api/v2/torrents/{}", url, path);
    let mut resp = client
        .post(&endpoint)
        .form(params)
        .send()
        .await
        .map_err(|e| friendly_connect_err(&url, e))?;

    if resp.status() == StatusCode::FORBIDDEN {
        login(client, settings).await?;
        resp = client
            .post(&endpoint)
            .form(params)
            .send()
            .await
            .map_err(|e| friendly_connect_err(&url, e))?;
    }

    if !resp.status().is_success() {
        return Err(format!("qBittorrent action '{}' failed ({})", path, resp.status()));
    }
    Ok(())
}

pub async fn pause_torrents(
    client: &reqwest::Client,
    settings: &AppSettings,
    hashes: &[String],
) -> Result<(), String> {
    if hashes.is_empty() {
        return Ok(());
    }
    let joined = hashes.join("|");
    let res = post_torrent_action(client, settings, "pause", &[("hashes", joined.as_str())]).await;
    if let Err(ref e) = res {
        if e.contains("404") {
            return post_torrent_action(client, settings, "stop", &[("hashes", joined.as_str())])
                .await;
        }
    }
    res
}

pub async fn resume_torrents(
    client: &reqwest::Client,
    settings: &AppSettings,
    hashes: &[String],
) -> Result<(), String> {
    if hashes.is_empty() {
        return Ok(());
    }
    let joined = hashes.join("|");
    let res =
        post_torrent_action(client, settings, "resume", &[("hashes", joined.as_str())]).await;
    if let Err(ref e) = res {
        if e.contains("404") {
            return post_torrent_action(client, settings, "start", &[("hashes", joined.as_str())])
                .await;
        }
    }
    res
}

pub async fn delete_torrents(
    client: &reqwest::Client,
    settings: &AppSettings,
    hashes: &[String],
    delete_files: bool,
) -> Result<(), String> {
    if hashes.is_empty() {
        return Ok(());
    }
    let joined = hashes.join("|");
    let del = if delete_files { "true" } else { "false" };
    post_torrent_action(
        client,
        settings,
        "delete",
        &[("hashes", joined.as_str()), ("deleteFiles", del)],
    )
    .await
}

pub async fn recheck_torrents(
    client: &reqwest::Client,
    settings: &AppSettings,
    hashes: &[String],
) -> Result<(), String> {
    if hashes.is_empty() {
        return Ok(());
    }
    let joined = hashes.join("|");
    post_torrent_action(client, settings, "recheck", &[("hashes", joined.as_str())]).await
}

pub async fn set_torrent_location(
    client: &reqwest::Client,
    settings: &AppSettings,
    hashes: &[String],
    location: &str,
) -> Result<(), String> {
    if hashes.is_empty() {
        return Ok(());
    }
    let joined = hashes.join("|");
    post_torrent_action(
        client,
        settings,
        "setLocation",
        &[("hashes", joined.as_str()), ("location", location)],
    )
    .await
}

pub async fn add_magnet_ext(
    client: &reqwest::Client,
    settings: &AppSettings,
    magnet: &str,
    save_path: Option<&str>,
    paused: bool,
    category: Option<&str>,
    sequential: bool,
) -> Result<(), String> {
    let url = base_url(settings);
    let endpoint = format!("{}/api/v2/torrents/add", url);
    let paused_str = if paused { "true" } else { "false" };

    let send_once = || {
        let mut form = reqwest::multipart::Form::new()
            .text("urls", magnet.to_string())
            .text("paused", paused_str.to_string())
            .text("stopped", paused_str.to_string());
        if sequential {
            form = form
                .text("sequentialDownload", "true".to_string())
                .text("firstLastPiecePrio", "true".to_string());
        }
        if let Some(sp) = save_path {
            if !sp.trim().is_empty() {
                form = form.text("savepath", sp.trim().to_string());
            }
        }
        if let Some(cat) = category {
            if !cat.trim().is_empty() {
                form = form.text("category", cat.trim().to_string());
            }
        }
        client.post(&endpoint).multipart(form).send()
    };

    let mut resp = send_once()
        .await
        .map_err(|e| friendly_connect_err(&url, e))?;

    if resp.status() == StatusCode::FORBIDDEN {
        login(client, settings).await?;
        resp = send_once()
            .await
            .map_err(|e| friendly_connect_err(&url, e))?;
    }

    if !resp.status().is_success() {
        return Err(format!("Failed to add torrent ({})", resp.status()));
    }
    Ok(())
}

pub async fn add_torrent_bytes_ext(
    client: &reqwest::Client,
    settings: &AppSettings,
    torrent_bytes: Vec<u8>,
    filename: &str,
    save_path: Option<&str>,
    paused: bool,
    sequential: bool,
) -> Result<(), String> {
    let url = base_url(settings);
    let endpoint = format!("{}/api/v2/torrents/add", url);
    let paused_str = if paused { "true" } else { "false" };

    let send_once = || {
        let part = reqwest::multipart::Part::bytes(torrent_bytes.clone())
            .file_name(filename.to_string())
            .mime_str("application/x-bittorrent")
            .unwrap_or_else(|_| reqwest::multipart::Part::bytes(torrent_bytes.clone()));
        let mut form = reqwest::multipart::Form::new()
            .part("torrents", part)
            .text("paused", paused_str.to_string())
            .text("stopped", paused_str.to_string());
        if sequential {
            form = form
                .text("sequentialDownload", "true".to_string())
                .text("firstLastPiecePrio", "true".to_string());
        }
        if let Some(sp) = save_path {
            if !sp.trim().is_empty() {
                form = form.text("savepath", sp.trim().to_string());
            }
        }
        client.post(&endpoint).multipart(form).send()
    };

    let mut resp = send_once()
        .await
        .map_err(|e| friendly_connect_err(&url, e))?;

    if resp.status() == StatusCode::FORBIDDEN {
        login(client, settings).await?;
        resp = send_once()
            .await
            .map_err(|e| friendly_connect_err(&url, e))?;
    }

    if !resp.status().is_success() {
        return Err(format!("Failed to add .torrent file ({})", resp.status()));
    }
    Ok(())
}

#[derive(Debug, Clone, Deserialize)]
pub struct QbtStreamFile {
    #[serde(default)]
    pub name: String,
    #[serde(default)]
    pub size: u64,
    #[serde(default)]
    pub progress: f64,
}

#[derive(Debug, Clone, Deserialize)]
pub struct QbtTorrentProperties {
    #[serde(default)]
    pub save_path: String,
    #[serde(default)]
    pub piece_size: u64,
}

#[derive(Debug, Clone, Deserialize)]
struct QbtTorrentInfoFlags {
    #[serde(default)]
    seq_dl: bool,
    #[serde(default)]
    f_l_piece_prio: bool,
    #[serde(default)]
    dlspeed: u64,
    #[serde(default)]
    state: String,
}

async fn get_authed_json<T: serde::de::DeserializeOwned>(
    client: &reqwest::Client,
    settings: &AppSettings,
    endpoint: &str,
    query: &[(&str, &str)],
) -> Result<T, String> {
    let url = base_url(settings);
    let full = format!("{}{}", url, endpoint);
    let mut resp = client
        .get(&full)
        .query(query)
        .send()
        .await
        .map_err(|e| friendly_connect_err(&url, e))?;
    if resp.status() == StatusCode::FORBIDDEN {
        login(client, settings).await?;
        resp = client
            .get(&full)
            .query(query)
            .send()
            .await
            .map_err(|e| friendly_connect_err(&url, e))?;
    }
    if !resp.status().is_success() {
        return Err(format!("qBittorrent API {} returned {}", endpoint, resp.status()));
    }
    resp.json::<T>().await.map_err(|e| e.to_string())
}

pub async fn get_incomplete_torrent_paths(
    client: &reqwest::Client,
    settings: &AppSettings,
) -> Vec<String> {
    let Ok(list) = get_raw_torrents(client, settings).await else {
        return Vec::new();
    };
    list.into_iter()
        .filter(|t| t.progress < 1.0)
        .filter_map(|t| {
            let p = if !t.content_path.trim().is_empty() {
                t.content_path
            } else {
                t.save_path
            };
            let trimmed = p.trim().trim_end_matches(['\\', '/']).to_lowercase();
            if trimmed.is_empty() { None } else { Some(trimmed) }
        })
        .collect()
}

pub async fn get_torrent_files(
    client: &reqwest::Client,
    settings: &AppSettings,
    hash: &str,
) -> Result<Vec<QbtStreamFile>, String> {
    get_authed_json(client, settings, "/api/v2/torrents/files", &[("hash", hash)]).await
}

pub async fn get_torrent_properties(
    client: &reqwest::Client,
    settings: &AppSettings,
    hash: &str,
) -> Result<QbtTorrentProperties, String> {
    get_authed_json(
        client,
        settings,
        "/api/v2/torrents/properties",
        &[("hash", hash)],
    )
    .await
}

pub async fn get_torrent_piece_states(
    client: &reqwest::Client,
    settings: &AppSettings,
    hash: &str,
) -> Result<Vec<i32>, String> {
    get_authed_json(
        client,
        settings,
        "/api/v2/torrents/pieceStates",
        &[("hash", hash)],
    )
    .await
}

pub async fn get_torrent_basic_state(
    client: &reqwest::Client,
    settings: &AppSettings,
    hash: &str,
) -> Result<(String, u64), String> {
    let list: Vec<QbtTorrentInfoFlags> = get_authed_json(
        client,
        settings,
        "/api/v2/torrents/info",
        &[("hashes", hash)],
    )
    .await?;
    Ok(list
        .into_iter()
        .next()
        .map(|i| (i.state, i.dlspeed))
        .unwrap_or_else(|| ("unknown".to_string(), 0)))
}

pub async fn ensure_sequential_download(
    client: &reqwest::Client,
    settings: &AppSettings,
    hash: &str,
) -> Result<(), String> {
    let list: Vec<QbtTorrentInfoFlags> = get_authed_json(
        client,
        settings,
        "/api/v2/torrents/info",
        &[("hashes", hash)],
    )
    .await?;
    let Some(info) = list.into_iter().next() else {
        return Ok(());
    };
    let url = base_url(settings);
    if !info.seq_dl {
        let _ = client
            .post(format!("{}/api/v2/torrents/toggleSequentialDownload", url))
            .form(&[("hashes", hash)])
            .send()
            .await;
    }
    if !info.f_l_piece_prio {
        let _ = client
            .post(format!("{}/api/v2/torrents/toggleFirstLastPiecePrio", url))
            .form(&[("hashes", hash)])
            .send()
            .await;
    }
    Ok(())
}
