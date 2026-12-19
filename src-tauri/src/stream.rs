use std::path::{Path, PathBuf};
use std::sync::Arc;
use tokio::io::{AsyncReadExt, AsyncSeekExt, AsyncWriteExt};
use tokio::net::{TcpListener, TcpStream};

use crate::builtin_torrent::BuiltinTorrentEngine;
use crate::db::Database;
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
            tauri::async_runtime::spawn(async move {
                let _ = handle_connection(socket, db_c, client_c, builtin_c).await;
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

    let Some(hash) = path.strip_prefix("/stream/").map(|s| s.trim().to_lowercase()) else {
        let _ = stream
            .write_all(b"HTTP/1.1 404 Not Found\r\nContent-Length: 0\r\nConnection: close\r\n\r\n")
            .await;
        return Ok(());
    };

    let mut range_hdr: Option<String> = None;
    for line in lines {
        if let Some((k, v)) = line.split_once(':') {
            if k.trim().eq_ignore_ascii_case("range") {
                range_hdr = Some(v.trim().to_string());
                break;
            }
        }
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
