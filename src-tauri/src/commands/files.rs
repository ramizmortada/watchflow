use crate::AppState;
use tauri::State;
use std::process::Command;

#[tauri::command]
pub(crate) fn open_in_explorer(file_path: String) -> Result<(), String> {
    #[cfg(target_os = "windows")]
    {
        let normalized = file_path.trim().replace('/', "\\");
        let p = std::path::Path::new(&normalized);
        if p.is_file() {
            Command::new("explorer")
                .args(["/select,", &normalized])
                .spawn()
                .map_err(|e| format!("Failed to open Explorer: {}", e))?;
        } else if p.is_dir() {
            Command::new("explorer")
                .arg(&normalized)
                .spawn()
                .map_err(|e| format!("Failed to open Explorer: {}", e))?;
        } else {
            // Walk up to the closest existing parent so Explorer never drops back to Documents
            let mut cur = p.parent();
            while let Some(dir) = cur {
                if dir.exists() {
                    Command::new("explorer")
                        .arg(dir.to_string_lossy().to_string())
                        .spawn()
                        .map_err(|e| format!("Failed to open Explorer: {}", e))?;
                    return Ok(());
                }
                cur = dir.parent();
            }
            return Err(format!("Path does not exist: {}", normalized));
        }
    }
    Ok(())
}

#[tauri::command]
pub(crate) async fn get_file_thumbnail(
    state: State<'_, AppState>,
    file_id: i64,
    file_path: String,
) -> Result<Option<String>, String> {
    let thumbs_dir = state.cache_dir.join("thumbs");
    let dest = thumbs_dir.join(format!("{}.jpg", file_id));
    if dest.exists() {
        return Ok(Some(dest.to_string_lossy().to_string()));
    }

    tokio::task::spawn_blocking(move || {
        std::fs::create_dir_all(&thumbs_dir).map_err(|e| e.to_string())?;
        let dest_str = dest.to_string_lossy().to_string();

        for seek in ["00:01:30", "00:00:03"] {
            let mut cmd = Command::new("ffmpeg");
            cmd.args([
                "-hide_banner",
                "-loglevel",
                "error",
                "-ss",
                seek,
                "-i",
                &file_path,
                "-an",
                "-sn",
                "-dn",
                "-frames:v",
                "1",
                "-vf",
                "scale=320:-1,format=yuvj420p",
                "-strict",
                "unofficial",
                "-q:v",
                "5",
                "-y",
                &dest_str,
            ]);
            cmd.stdout(std::process::Stdio::null())
                .stderr(std::process::Stdio::null());
            #[cfg(target_os = "windows")]
            {
                use std::os::windows::process::CommandExt;
                cmd.creation_flags(0x08000000); // CREATE_NO_WINDOW
            }
            if let Ok(status) = cmd.status() {
                if status.success() && dest.exists() {
                    if let Ok(meta) = std::fs::metadata(&dest) {
                        if meta.len() > 0 {
                            return Ok(Some(dest_str));
                        }
                    }
                }
            }
        }
        Ok(None)
    })
    .await
    .map_err(|e| e.to_string())?
}

fn base64_encode(bytes: &[u8]) -> String {
    const TABLE: &[u8; 64] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
    let mut out = String::with_capacity(bytes.len().div_ceil(3) * 4);
    for chunk in bytes.chunks(3) {
        let b0 = chunk[0] as u32;
        let b1 = *chunk.get(1).unwrap_or(&0) as u32;
        let b2 = *chunk.get(2).unwrap_or(&0) as u32;
        let n = (b0 << 16) | (b1 << 8) | b2;
        out.push(TABLE[((n >> 18) & 63) as usize] as char);
        out.push(TABLE[((n >> 12) & 63) as usize] as char);
        out.push(if chunk.len() > 1 {
            TABLE[((n >> 6) & 63) as usize] as char
        } else {
            '='
        });
        out.push(if chunk.len() > 2 {
            TABLE[(n & 63) as usize] as char
        } else {
            '='
        });
    }
    out
}

/// Reads a local image (cached poster) as a data URL so the webview can draw it
/// into a canvas without cross-origin tainting.
#[tauri::command]
pub(crate) fn read_image_data_url(path: String) -> Result<String, String> {
    let p = std::path::Path::new(&path);
    let mime = match p
        .extension()
        .and_then(|e| e.to_str())
        .map(|e| e.to_ascii_lowercase())
        .as_deref()
    {
        Some("png") => "image/png",
        Some("webp") => "image/webp",
        Some("gif") => "image/gif",
        Some("bmp") => "image/bmp",
        _ => "image/jpeg",
    };
    let bytes = std::fs::read(p).map_err(|e| format!("Failed to read image: {}", e))?;
    Ok(format!("data:{};base64,{}", mime, base64_encode(&bytes)))
}

#[cfg(test)]
mod tests {
    use super::base64_encode;

    #[test]
    fn base64_encodes_with_padding() {
        assert_eq!(base64_encode(b""), "");
        assert_eq!(base64_encode(b"f"), "Zg==");
        assert_eq!(base64_encode(b"fo"), "Zm8=");
        assert_eq!(base64_encode(b"foo"), "Zm9v");
        assert_eq!(base64_encode(b"foobar"), "Zm9vYmFy");
        assert_eq!(base64_encode(&[0xff, 0x00, 0x80]), "/wCA");
    }
}
