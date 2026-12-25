use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex, OnceLock};
use tokio::io::{AsyncReadExt, AsyncSeekExt, AsyncWriteExt};
use tokio::net::{TcpListener, TcpStream};

#[derive(Clone)]
struct DirectProxyTarget {
    url: String,
    headers: HashMap<String, String>,
}

static DIRECT_PROXY_TARGETS: OnceLock<Mutex<HashMap<String, DirectProxyTarget>>> = OnceLock::new();
static DIRECT_PROXY_COUNTER: AtomicU64 = AtomicU64::new(1);

fn proxy_targets() -> &'static Mutex<HashMap<String, DirectProxyTarget>> {
    DIRECT_PROXY_TARGETS.get_or_init(|| Mutex::new(HashMap::new()))
}

pub fn register_direct_proxy(url: String, headers: Option<HashMap<String, String>>) -> String {
    let id = DIRECT_PROXY_COUNTER.fetch_add(1, Ordering::Relaxed);
    let token = format!("d{}", id);
    if let Ok(mut guard) = proxy_targets().lock() {
        if guard.len() > 200 {
            guard.clear();
        }
        guard.insert(
            token.clone(),
            DirectProxyTarget {
                url,
                headers: headers.unwrap_or_default(),
            },
        );
    }
    token
}

use crate::builtin_torrent::BuiltinTorrentEngine;
use crate::db::Database;
use crate::direct_download::{DirectDownloadManager, HlsPlaylist, HlsServeError};
use crate::torrent_engine;

#[derive(Clone)]
pub struct StreamServer {
    pub port: u16,
}

#[derive(Debug, Clone)]
pub struct ResolvedStreamFile {
    pub file_path: PathBuf,
    pub file_size: u64,
    pub file_offset: u64,
    pub piece_size: u64,
    pub content_type: &'static str,
    pub file_progress: f64,
}

fn is_video_ext(name: &str) -> bool {
    let lower = name.to_lowercase();
    [".mkv", ".mp4", ".avi", ".mov", ".m4v", ".webm", ".ts", ".wmv"]
        .iter()
        .any(|ext| lower.ends_with(ext))
}

fn content_type_for_name(name: &str) -> &'static str {
    let lower = name.to_lowercase();
    if lower.ends_with(".mp4") || lower.ends_with(".m4v") {
        "video/mp4"
    } else if lower.ends_with(".webm") {
        "video/webm"
    } else if lower.ends_with(".avi") {
        "video/x-msvideo"
    } else if lower.ends_with(".mov") {
        "video/quicktime"
    } else {
        "video/x-matroska"
    }
}

pub fn resolve_disk_path(base_save_path: &str, rel_name: &str) -> PathBuf {
    let p = Path::new(base_save_path).join(rel_name);
    if p.exists() {
        return p;
    }
    let qb_ext = PathBuf::from(format!("{}.!qB", p.to_string_lossy()));
    if qb_ext.exists() {
        return qb_ext;
    }
    p
}

pub async fn resolve_main_video_file(
    client: &reqwest::Client,
    builtin: Option<&BuiltinTorrentEngine>,
    db: &Database,
    hash: &str,
) -> Result<ResolvedStreamFile, String> {
    let settings = db.get_settings()?;
    let props = torrent_engine::get_torrent_properties(client, builtin, &settings, hash).await?;
    let files = torrent_engine::get_torrent_files(client, builtin, &settings, hash).await?;
    if files.is_empty() {
        return Err("Waiting for torrent metadata...".to_string());
    }

    let mut chosen_idx = None;
    let mut best_size = 0u64;
    for (idx, f) in files.iter().enumerate() {
        if is_video_ext(&f.name) && f.size >= best_size {
            best_size = f.size;
            chosen_idx = Some(idx);
        }
    }
    let chosen_idx = chosen_idx.unwrap_or_else(|| {
        files
            .iter()
            .enumerate()
            .max_by_key(|(_, f)| f.size)
            .map(|(i, _)| i)
            .unwrap_or(0)
    });

    let mut file_offset = 0u64;
    for f in files.iter().take(chosen_idx) {
        file_offset = file_offset.saturating_add(f.size);
    }

    let chosen = &files[chosen_idx];
    let file_path = resolve_disk_path(&props.save_path, &chosen.name);

    Ok(ResolvedStreamFile {
        file_path,
        file_size: chosen.size,
        file_offset,
        piece_size: props.piece_size.max(1),
        content_type: content_type_for_name(&chosen.name),
        file_progress: chosen.progress,
    })
}

pub async fn start_server(
    db: Arc<Database>,
    qbt_client: reqwest::Client,
    builtin: Arc<BuiltinTorrentEngine>,
    direct: Arc<DirectDownloadManager>,
) -> Result<StreamServer, String> {
    let listener = TcpListener::bind("127.0.0.1:0")
        .await
        .map_err(|e| format!("Failed to bind stream server: {}", e))?;
    let port = listener
        .local_addr()
        .map_err(|e| format!("Failed to read stream server port: {}", e))?
        .port();

    tauri::async_runtime::spawn(async move {
        loop {
            let Ok((socket, _)) = listener.accept().await else {
                continue;
            };
            let db_c = db.clone();
            let client_c = qbt_client.clone();
            let builtin_c = builtin.clone();
            let direct_c = direct.clone();
            tauri::async_runtime::spawn(async move {
                let _ = handle_connection(socket, db_c, client_c, builtin_c, direct_c).await;
            });
        }
    });

    Ok(StreamServer { port })
}

fn parse_range_header(header_val: &str, total_size: u64) -> Option<(u64, u64)> {
    let spec = header_val.trim().strip_prefix("bytes=")?;
    let first_range = spec.split(',').next()?.trim();
    let (start_s, end_s) = first_range.split_once('-')?;
    if total_size == 0 {
        return None;
    }
    if start_s.is_empty() {
        let suffix: u64 = end_s.trim().parse().ok()?;
        let start = total_size.saturating_sub(suffix);
        return Some((start, total_size - 1));
    }
    let start: u64 = start_s.trim().parse().ok()?;
    let end: u64 = if end_s.trim().is_empty() {
        total_size - 1
    } else {
        end_s.trim().parse::<u64>().ok()?.min(total_size - 1)
    };
    if start > end || start >= total_size {
        return None;
    }
    Some((start, end))
}

async fn handle_connection(
    mut stream: TcpStream,
    db: Arc<Database>,
    client: reqwest::Client,
    builtin: Arc<BuiltinTorrentEngine>,
    direct: Arc<DirectDownloadManager>,
) -> Result<(), String> {
    let mut buf = vec![0u8; 8192];
    let n = stream.read(&mut buf).await.map_err(|e| e.to_string())?;
    if n == 0 {
        return Ok(());
    }
    let req_text = String::from_utf8_lossy(&buf[..n]);
    let mut lines = req_text.lines();
    let request_line = lines.next().unwrap_or("");
    let mut parts = request_line.split_whitespace();
    let method = parts.next().unwrap_or("GET");
    let raw_path = parts.next().unwrap_or("/");
    let path = raw_path.split('?').next().unwrap_or("/");

    let mut range_hdr: Option<String> = None;
    for line in lines {
        if let Some((k, v)) = line.split_once(':') {
            if k.trim().eq_ignore_ascii_case("range") {
                range_hdr = Some(v.trim().to_string());
                break;
            }
        }
    }

    if let Some(raw_token) = path.strip_prefix("/proxy/").map(|s| s.trim()) {
        let token = raw_token.split('.').next().unwrap_or(raw_token).to_string();
        return handle_direct_proxy(stream, client, method, &token, range_hdr).await;
    }

    if let Some(rest) = path.strip_prefix("/hls/") {
        return handle_direct_hls(stream, direct, method, rest, range_hdr).await;
    }

    let Some(hash) = path.strip_prefix("/stream/").map(|s| s.trim().to_lowercase()) else {
        let _ = stream
            .write_all(b"HTTP/1.1 404 Not Found\r\nContent-Length: 0\r\nConnection: close\r\n\r\n")
            .await;
        return Ok(());
    };

    if hash.starts_with("direct-") {
        return handle_direct_file_stream(stream, method, &hash, range_hdr).await;
    }

    let settings_check = db.get_settings()?;
    if torrent_engine::use_builtin(&settings_check) {
        let Ok((mut file_stream, file_size, file_name)) =
            builtin.open_main_video_stream(&hash).await
        else {
            let _ = stream
                .write_all(b"HTTP/1.1 404 Not Found\r\nContent-Length: 0\r\nConnection: close\r\n\r\n")
                .await;
            return Ok(());
        };
        if file_size == 0 {
            let _ = stream
                .write_all(
                    b"HTTP/1.1 503 Service Unavailable\r\nContent-Length: 0\r\nConnection: close\r\n\r\n",
                )
                .await;
            return Ok(());
        }
        let content_type = content_type_for_name(&file_name);
        let (status_line, start, end) = match range_hdr {
            Some(ref r) => match parse_range_header(r, file_size) {
                Some((s, e)) => ("HTTP/1.1 206 Partial Content", s, e),
                None => {
                    let msg = format!(
                        "HTTP/1.1 416 Range Not Satisfiable\r\nContent-Range: bytes */{}\r\nContent-Length: 0\r\nConnection: close\r\n\r\n",
                        file_size
                    );
                    let _ = stream.write_all(msg.as_bytes()).await;
                    return Ok(());
                }
            },
            None => ("HTTP/1.1 200 OK", 0, file_size - 1),
        };
        let content_len = end - start + 1;
        let headers = if status_line.contains("206") {
            format!(
                "{}\r\nContent-Type: {}\r\nAccept-Ranges: bytes\r\nContent-Range: bytes {}-{}/{}\r\nContent-Length: {}\r\nConnection: close\r\n\r\n",
                status_line, content_type, start, end, file_size, content_len
            )
        } else {
            format!(
                "{}\r\nContent-Type: {}\r\nAccept-Ranges: bytes\r\nContent-Length: {}\r\nConnection: close\r\n\r\n",
                status_line, content_type, content_len
            )
        };
        stream
            .write_all(headers.as_bytes())
            .await
            .map_err(|e| e.to_string())?;
        if method.eq_ignore_ascii_case("HEAD") {
            return Ok(());
        }
        if start > 0 {
            file_stream
                .seek(std::io::SeekFrom::Start(start))
                .await
                .map_err(|e| e.to_string())?;
        }
        let mut pos = start;
        let mut chunk_buf = vec![0u8; 256 * 1024];
        while pos <= end {
            let to_read = ((end - pos + 1) as usize).min(chunk_buf.len());
            let read_n = file_stream
                .read(&mut chunk_buf[..to_read])
                .await
                .map_err(|e| e.to_string())?;
            if read_n == 0 {
                break;
            }
            if stream.write_all(&chunk_buf[..read_n]).await.is_err() {
                break;
            }
            pos += read_n as u64;
        }
        return Ok(());
    }

    let resolved = match resolve_main_video_file(&client, Some(&builtin), &db, &hash).await {
        Ok(r) => r,
        Err(_) => {
            let _ = stream
                .write_all(b"HTTP/1.1 404 Not Found\r\nContent-Length: 0\r\nConnection: close\r\n\r\n")
                .await;
            return Ok(());
        }
    };

    if resolved.file_size == 0 {
        let _ = stream
            .write_all(b"HTTP/1.1 503 Service Unavailable\r\nContent-Length: 0\r\nConnection: close\r\n\r\n")
            .await;
        return Ok(());
    }

    let (status_line, start, end) = match range_hdr {
        Some(ref r) => match parse_range_header(r, resolved.file_size) {
            Some((s, e)) => ("HTTP/1.1 206 Partial Content", s, e),
            None => {
                let msg = format!(
                    "HTTP/1.1 416 Range Not Satisfiable\r\nContent-Range: bytes */{}\r\nContent-Length: 0\r\nConnection: close\r\n\r\n",
                    resolved.file_size
                );
                let _ = stream.write_all(msg.as_bytes()).await;
                return Ok(());
            }
        },
        None => ("HTTP/1.1 200 OK", 0, resolved.file_size - 1),
    };

    let content_len = end - start + 1;
    let headers = if status_line.contains("206") {
        format!(
            "{}\r\nContent-Type: {}\r\nAccept-Ranges: bytes\r\nContent-Range: bytes {}-{}/{}\r\nContent-Length: {}\r\nConnection: close\r\n\r\n",
            status_line, resolved.content_type, start, end, resolved.file_size, content_len
        )
    } else {
        format!(
            "{}\r\nContent-Type: {}\r\nAccept-Ranges: bytes\r\nContent-Length: {}\r\nConnection: close\r\n\r\n",
            status_line, resolved.content_type, content_len
        )
    };

    stream
        .write_all(headers.as_bytes())
        .await
        .map_err(|e| e.to_string())?;

    if method.eq_ignore_ascii_case("HEAD") {
        return Ok(());
    }

    // Wait briefly for the file to appear on disk if qBittorrent hasn't allocated it yet
    let mut disk_path = resolved.file_path.clone();
    for _ in 0..30 {
        if disk_path.exists() {
            break;
        }
        if let Ok(latest) = resolve_main_video_file(&client, Some(&builtin), &db, &hash).await {
            disk_path = latest.file_path;
            if disk_path.exists() {
                break;
            }
        }
        tokio::time::sleep(std::time::Duration::from_millis(300)).await;
    }

    let mut file = tokio::fs::File::open(&disk_path)
        .await
        .map_err(|e| e.to_string())?;

    let settings = db.get_settings()?;
    let mut piece_states: Vec<i32> = Vec::new();
    let mut last_piece_poll = std::time::Instant::now() - std::time::Duration::from_secs(5);
    let mut pos = start;
    let mut chunk_buf = vec![0u8; 256 * 1024];

    while pos <= end {
        let to_read = ((end - pos + 1) as usize).min(chunk_buf.len());
        let first_piece = ((resolved.file_offset + pos) / resolved.piece_size) as usize;
        let last_piece =
            ((resolved.file_offset + pos + to_read as u64 - 1) / resolved.piece_size) as usize;

        // Ensure all pieces in this chunk are downloaded (piece state == 2) before reading
        if resolved.file_progress < 0.999 {
            let mut wait_attempts = 0;
            loop {
                if last_piece_poll.elapsed() >= std::time::Duration::from_millis(250)
                    || piece_states.is_empty()
                {
                    if let Ok(states) =
                        torrent_engine::get_torrent_piece_states(&client, Some(builtin.as_ref()), &settings, &hash).await
                    {
                        piece_states = states;
                        last_piece_poll = std::time::Instant::now();
                    }
                }

                let ready = if piece_states.is_empty() {
                    true
                } else {
                    (first_piece..=last_piece)
                        .all(|idx| piece_states.get(idx).copied().unwrap_or(2) == 2)
                };

                if ready || wait_attempts >= 180 {
                    break;
                }
                wait_attempts += 1;
                tokio::time::sleep(std::time::Duration::from_millis(300)).await;
            }
        }

        // Re-open if qBittorrent renamed .!qB -> final filename mid-stream
        if let Err(_) = file.seek(std::io::SeekFrom::Start(pos)).await {
            if let Ok(latest) = resolve_main_video_file(&client, Some(&builtin), &db, &hash).await {
                if let Ok(reopened) = tokio::fs::File::open(&latest.file_path).await {
                    file = reopened;
                    file.seek(std::io::SeekFrom::Start(pos))
                        .await
                        .map_err(|e| e.to_string())?;
                }
            }
        }

        let read_n = file
            .read(&mut chunk_buf[..to_read])
            .await
            .map_err(|e| e.to_string())?;
        if read_n == 0 {
            // File may still be growing or renamed from .!qB
            if let Ok(latest) = resolve_main_video_file(&client, Some(&builtin), &db, &hash).await {
                if latest.file_path != disk_path && latest.file_path.exists() {
                    disk_path = latest.file_path;
                    file = tokio::fs::File::open(&disk_path)
                        .await
                        .map_err(|e| e.to_string())?;
                    continue;
                }
            }
            tokio::time::sleep(std::time::Duration::from_millis(250)).await;
            continue;
        }

        if stream.write_all(&chunk_buf[..read_n]).await.is_err() {
            // Player closed connection or seeked
            break;
        }
        pos += read_n as u64;
    }

    Ok(())
}

fn rewrite_m3u8_playlist(
    body: &str,
    base_url: &str,
    headers: &HashMap<String, String>,
) -> String {
    let Ok(base) = reqwest::Url::parse(base_url) else {
        return body.to_string();
    };
    let mut out = String::with_capacity(body.len());
    for line in body.lines() {
        let trimmed = line.trim();
        if trimmed.is_empty() {
            out.push('\n');
            continue;
        }
        if trimmed.starts_with('#') {
            if let Some(uri_idx) = trimmed.find("URI=\"") {
                let start = uri_idx + 5;
                if let Some(end_rel) = trimmed[start..].find('"') {
                    let raw_uri = &trimmed[start..start + end_rel];
                    if let Ok(resolved) = base.join(raw_uri) {
                        let tok = register_direct_proxy(resolved.to_string(), Some(headers.clone()));
                        out.push_str(&trimmed[..start]);
                        out.push_str(&format!("/proxy/{}", tok));
                        out.push_str(&trimmed[start + end_rel..]);
                        out.push('\n');
                        continue;
                    }
                }
            }
            out.push_str(line);
            out.push('\n');
            continue;
        }
        if let Ok(resolved) = base.join(trimmed) {
            let tok = register_direct_proxy(resolved.to_string(), Some(headers.clone()));
            out.push_str(&format!("/proxy/{}\n", tok));
        } else {
            out.push_str(line);
            out.push('\n');
        }
    }
    out
}

async fn handle_direct_proxy(
    mut stream: TcpStream,
    _client: reqwest::Client,
    method: &str,
    token: &str,
    range_hdr: Option<String>,
) -> Result<(), String> {
    let target = proxy_targets()
        .lock()
        .ok()
        .and_then(|g| g.get(token).cloned());
    let Some(target) = target else {
        let _ = stream
            .write_all(b"HTTP/1.1 404 Not Found\r\nContent-Length: 0\r\nConnection: close\r\n\r\n")
            .await;
        return Ok(());
    };

    static STREAM_HTTP: OnceLock<reqwest::Client> = OnceLock::new();
    let http = STREAM_HTTP.get_or_init(|| {
        reqwest::Client::builder()
            .danger_accept_invalid_certs(true)
            .connect_timeout(std::time::Duration::from_secs(15))
            .build()
            .unwrap_or_else(|_| reqwest::Client::new())
    });

    let req_method = if method.eq_ignore_ascii_case("HEAD") {
        reqwest::Method::HEAD
    } else {
        reqwest::Method::GET
    };
    let send_proxy_req = |target_url: &str| {
        let mut req = http.request(req_method.clone(), target_url);
        for (k, v) in &target.headers {
            req = req.header(k.as_str(), v.as_str());
        }
        if let Some(ref r) = range_hdr {
            req = req.header("Range", r.as_str());
        }
        req.send()
    };

    let mut resp = match send_proxy_req(&target.url).await {
        Ok(r) => r,
        Err(e) => {
            if let Some(http_url) = target.url.strip_prefix("https://").map(|rest| format!("http://{}", rest)) {
                match send_proxy_req(&http_url).await {
                    Ok(r) => r,
                    Err(e2) => {
                        eprintln!("[proxy] upstream request failed for {} ({}): {} / {}", target.url, http_url, e, e2);
                        let _ = stream
                            .write_all(b"HTTP/1.1 502 Bad Gateway\r\nContent-Length: 0\r\nConnection: close\r\n\r\n")
                            .await;
                        return Ok(());
                    }
                }
            } else {
                eprintln!("[proxy] upstream request failed for {}: {}", target.url, e);
                let _ = stream
                    .write_all(b"HTTP/1.1 502 Bad Gateway\r\nContent-Length: 0\r\nConnection: close\r\n\r\n")
                    .await;
                return Ok(());
            }
        }
    };

    let status = resp.status();
    if !status.is_success() {
        eprintln!("[proxy] upstream HTTP {} for {}", status, target.url);
    }
    let reason = status.canonical_reason().unwrap_or("OK");
    let content_type = resp
        .headers()
        .get("content-type")
        .and_then(|v| v.to_str().ok())
        .unwrap_or("")
        .to_lowercase();
    let is_m3u8 = target.url.to_lowercase().contains(".m3u8")
        || content_type.contains("mpegurl");

    if is_m3u8 && !method.eq_ignore_ascii_case("HEAD") && status.is_success() {
        let final_url = resp.url().to_string();
        if let Ok(text) = resp.text().await {
            let rewritten = rewrite_m3u8_playlist(&text, &final_url, &target.headers);
            let bytes = rewritten.as_bytes();
            let header_block = format!(
                "HTTP/1.1 200 OK\r\nContent-Type: application/vnd.apple.mpegurl\r\nContent-Length: {}\r\nConnection: close\r\n\r\n",
                bytes.len()
            );
            let _ = stream.write_all(header_block.as_bytes()).await;
            let _ = stream.write_all(bytes).await;
            return Ok(());
        }
        return Ok(());
    }

    let is_mpd = target.url.to_lowercase().contains(".mpd")
        || resp.url().as_str().to_lowercase().contains(".mpd")
        || content_type.contains("dash+xml");
    let mut header_block = format!("HTTP/1.1 {} {}\r\n", status.as_u16(), reason);
    let mut saw_ct = false;
    for hdr_name in [
        "content-type",
        "content-length",
        "content-range",
        "accept-ranges",
    ] {
        if let Some(val) = resp.headers().get(hdr_name).and_then(|v| v.to_str().ok()) {
            if hdr_name == "content-type" {
                saw_ct = true;
                if val.eq_ignore_ascii_case("application/octet-stream") && !is_mpd {
                    header_block.push_str("content-type: video/mp4\r\n");
                    continue;
                }
            }
            header_block.push_str(&format!("{}: {}\r\n", hdr_name, val));
        }
    }
    if !saw_ct {
        header_block.push_str(if is_mpd {
            "content-type: application/dash+xml\r\n"
        } else {
            "content-type: video/mp4\r\n"
        });
    }
    if resp.headers().get("accept-ranges").is_none() {
        header_block.push_str("accept-ranges: bytes\r\n");
    }
    header_block.push_str("Connection: close\r\n\r\n");

    if stream.write_all(header_block.as_bytes()).await.is_err() {
        return Ok(());
    }
    if method.eq_ignore_ascii_case("HEAD") {
        return Ok(());
    }

    while let Ok(Some(chunk)) = resp.chunk().await {
        if stream.write_all(&chunk).await.is_err() {
            break;
        }
    }

    Ok(())
}

async fn write_plain_status(stream: &mut TcpStream, status: &str) {
    let msg = format!(
        "HTTP/1.1 {}\r\nContent-Length: 0\r\nCache-Control: no-store\r\nConnection: close\r\n\r\n",
        status
    );
    let _ = stream.write_all(msg.as_bytes()).await;
}

async fn write_hls_error(stream: &mut TcpStream, err: HlsServeError) {
    let status = match err {
        HlsServeError::NotFound => "404 Not Found",
        HlsServeError::Failed => "502 Bad Gateway",
        HlsServeError::Timeout => "503 Service Unavailable",
    };
    write_plain_status(stream, status).await;
}

async fn serve_local_hls_file(
    stream: &mut TcpStream,
    method: &str,
    path: &Path,
    content_type: &str,
    range_hdr: Option<String>,
) -> Result<(), String> {
    let mut file = match tokio::fs::File::open(path).await {
        Ok(f) => f,
        Err(_) => {
            write_plain_status(stream, "404 Not Found").await;
            return Ok(());
        }
    };
    let file_size = match file.metadata().await {
        Ok(m) => m.len(),
        Err(_) => {
            write_plain_status(stream, "404 Not Found").await;
            return Ok(());
        }
    };
    if file_size == 0 {
        write_plain_status(stream, "404 Not Found").await;
        return Ok(());
    }

    let (status_line, start, end) = match range_hdr {
        Some(ref r) => match parse_range_header(r, file_size) {
            Some((s, e)) => ("HTTP/1.1 206 Partial Content", s, e),
            None => {
                let msg = format!(
                    "HTTP/1.1 416 Range Not Satisfiable\r\nContent-Range: bytes */{}\r\nContent-Length: 0\r\nCache-Control: no-store\r\nConnection: close\r\n\r\n",
                    file_size
                );
                let _ = stream.write_all(msg.as_bytes()).await;
                return Ok(());
            }
        },
        None => ("HTTP/1.1 200 OK", 0, file_size - 1),
    };
    let content_len = end - start + 1;
    let headers = if status_line.contains("206") {
        format!(
            "{}\r\nContent-Type: {}\r\nAccept-Ranges: bytes\r\nContent-Range: bytes {}-{}/{}\r\nContent-Length: {}\r\nCache-Control: no-store\r\nConnection: close\r\n\r\n",
            status_line, content_type, start, end, file_size, content_len
        )
    } else {
        format!(
            "{}\r\nContent-Type: {}\r\nAccept-Ranges: bytes\r\nContent-Length: {}\r\nCache-Control: no-store\r\nConnection: close\r\n\r\n",
            status_line, content_type, content_len
        )
    };
    if stream.write_all(headers.as_bytes()).await.is_err() {
        return Ok(());
    }
    if method.eq_ignore_ascii_case("HEAD") {
        return Ok(());
    }
    if start > 0 {
        if file.seek(std::io::SeekFrom::Start(start)).await.is_err() {
            return Ok(());
        }
    }
    let mut pos = start;
    let mut buf = vec![0u8; 256 * 1024];
    while pos <= end {
        let to_read = ((end - pos + 1) as usize).min(buf.len());
        let read_n = match file.read(&mut buf[..to_read]).await {
            Ok(0) => break,
            Ok(n) => n,
            Err(_) => break,
        };
        if stream.write_all(&buf[..read_n]).await.is_err() {
            break;
        }
        pos += read_n as u64;
    }
    Ok(())
}

async fn handle_direct_hls(
    mut stream: TcpStream,
    direct: Arc<DirectDownloadManager>,
    method: &str,
    rest: &str,
    range_hdr: Option<String>,
) -> Result<(), String> {
    let Some((hash_raw, file)) = rest.split_once('/') else {
        write_plain_status(&mut stream, "404 Not Found").await;
        return Ok(());
    };
    let hash = hash_raw.trim().to_ascii_lowercase();
    if !DirectDownloadManager::is_direct_hash(&hash) {
        write_plain_status(&mut stream, "404 Not Found").await;
        return Ok(());
    }

    if file == "index.m3u8" || file == "playlist.m3u8" {
        return match direct.hls_playlist(&hash).await {
            Ok(HlsPlaylist::Playlist(body)) => {
                let bytes = body.as_bytes();
                let header = format!(
                    "HTTP/1.1 200 OK\r\nContent-Type: application/vnd.apple.mpegurl\r\nContent-Length: {}\r\nCache-Control: no-store\r\nConnection: close\r\n\r\n",
                    bytes.len()
                );
                if stream.write_all(header.as_bytes()).await.is_ok()
                    && !method.eq_ignore_ascii_case("HEAD")
                {
                    let _ = stream.write_all(bytes).await;
                }
                Ok(())
            }
            Ok(HlsPlaylist::Redirect(target)) => {
                let header = format!(
                    "HTTP/1.1 302 Found\r\nLocation: {}\r\nContent-Length: 0\r\nCache-Control: no-store\r\nConnection: close\r\n\r\n",
                    target
                );
                let _ = stream.write_all(header.as_bytes()).await;
                Ok(())
            }
            Err(err) => {
                write_hls_error(&mut stream, err).await;
                Ok(())
            }
        };
    }

    if file == "init" {
        return match direct.hls_init_segment(&hash).await {
            Ok(path) => {
                serve_local_hls_file(&mut stream, method, &path, "video/mp4", range_hdr).await
            }
            Err(err) => {
                write_hls_error(&mut stream, err).await;
                Ok(())
            }
        };
    }

    let Some(idx_raw) = file.strip_prefix("seg-") else {
        write_plain_status(&mut stream, "404 Not Found").await;
        return Ok(());
    };
    let idx_str = idx_raw.split('.').next().unwrap_or(idx_raw);
    let Ok(idx) = idx_str.parse::<usize>() else {
        write_plain_status(&mut stream, "404 Not Found").await;
        return Ok(());
    };
    match direct.hls_segment(&hash, idx).await {
        Ok(seg) => serve_local_hls_file(&mut stream, method, &seg.path, seg.content_type, range_hdr).await,
        Err(err) => {
            write_hls_error(&mut stream, err).await;
            Ok(())
        }
    }
}

async fn handle_direct_file_stream(
    mut stream: TcpStream,
    method: &str,
    hash: &str,
    range_hdr: Option<String>,
) -> Result<(), String> {
    use crate::direct_download::get_stream_shared;

    // Wait for the manager to register the entry and learn the file size (or
    // reach a terminal state: paused, failed or finished).
    let mut shared = None;
    for _ in 0..60 {
        if let Some(s) = get_stream_shared(hash) {
            if s.total_size() > 0 || s.is_final() || s.is_stopped() {
                shared = Some(s);
                break;
            }
        }
        tokio::time::sleep(std::time::Duration::from_millis(200)).await;
    }

    let Some(shared) = shared else {
        let _ = stream
            .write_all(b"HTTP/1.1 404 Not Found\r\nContent-Length: 0\r\nConnection: close\r\n\r\n")
            .await;
        return Ok(());
    };

    // Keep the downloader focused on the head chunks while this client reads.
    let _client_guard = shared.client_guard();

    let file_size = shared.total_size();
    if file_size == 0 {
        let status = if shared.is_stopped() {
            "HTTP/1.1 503 Service Unavailable\r\nContent-Length: 0\r\nConnection: close\r\n\r\n"
        } else {
            "HTTP/1.1 503 Service Unavailable\r\nContent-Length: 0\r\nConnection: close\r\n\r\n"
        };
        let _ = stream.write_all(status.as_bytes()).await;
        return Ok(());
    }

    let (status_line, start, end) = match range_hdr {
        Some(ref r) => match parse_range_header(r, file_size) {
            Some((s, e)) => ("HTTP/1.1 206 Partial Content", s, e),
            None => {
                let msg = format!(
                    "HTTP/1.1 416 Range Not Satisfiable\r\nContent-Range: bytes */{}\r\nContent-Length: 0\r\nConnection: close\r\n\r\n",
                    file_size
                );
                let _ = stream.write_all(msg.as_bytes()).await;
                return Ok(());
            }
        },
        None => ("HTTP/1.1 200 OK", 0, file_size - 1),
    };

    let content_len = end - start + 1;
    let headers = if status_line.contains("206") {
        format!(
            "{}\r\nContent-Type: video/mp4\r\nAccept-Ranges: bytes\r\nContent-Range: bytes {}-{}/{}\r\nContent-Length: {}\r\nConnection: close\r\n\r\n",
            status_line, start, end, file_size, content_len
        )
    } else {
        format!(
            "{}\r\nContent-Type: video/mp4\r\nAccept-Ranges: bytes\r\nContent-Length: {}\r\nConnection: close\r\n\r\n",
            status_line, content_len
        )
    };
    stream
        .write_all(headers.as_bytes())
        .await
        .map_err(|e| e.to_string())?;
    if method.eq_ignore_ascii_case("HEAD") {
        return Ok(());
    }

    let mut file: Option<tokio::fs::File> = None;
    let mut file_is_final = false;
    let mut pos = start;
    let mut chunk_buf = vec![0u8; 256 * 1024];
    while pos <= end && pos < file_size {
        let want_final = shared.is_final();
        if file.is_none() || want_final != file_is_final {
            let path = shared.current_path();
            match tokio::fs::File::open(&path).await {
                Ok(mut f) => {
                    if pos > 0 {
                        if f.seek(std::io::SeekFrom::Start(pos)).await.is_err() {
                            break;
                        }
                    }
                    file = Some(f);
                    file_is_final = want_final;
                }
                Err(_) => {
                    if file.is_some() {
                        // The `.part` was renamed while we hold a handle; on
                        // Windows/NTFS that handle follows the renamed file.
                        file_is_final = want_final;
                    } else if shared.is_stopped() {
                        break;
                    } else {
                        tokio::time::sleep(std::time::Duration::from_millis(100)).await;
                        continue;
                    }
                }
            }
        }

        // A preallocated `.part` has zeros beyond the downloaded region, so
        // only serve bytes the downloader has actually written.
        let avail = shared.available_end(pos);
        if avail <= pos {
            if shared.is_final() {
                // Complete: if our position is valid, keep going; otherwise stop.
                if pos >= file_size {
                    break;
                }
                file = None;
                tokio::time::sleep(std::time::Duration::from_millis(100)).await;
                continue;
            }
            if shared.is_stopped() {
                break;
            }
            tokio::time::sleep(std::time::Duration::from_millis(100)).await;
            continue;
        }

        let to_read = ((end - pos + 1).min(avail - pos) as usize).min(chunk_buf.len());
        let read_n = match file.as_mut().unwrap().read(&mut chunk_buf[..to_read]).await {
            Ok(n) => n,
            Err(_) => break,
        };
        if read_n == 0 {
            // Probably renamed underneath the handle; reopen and retry.
            file = None;
            tokio::time::sleep(std::time::Duration::from_millis(50)).await;
            continue;
        }
        if stream.write_all(&chunk_buf[..read_n]).await.is_err() {
            break;
        }
        pos += read_n as u64;
    }

    Ok(())
}
