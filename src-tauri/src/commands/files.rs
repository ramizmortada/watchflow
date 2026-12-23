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
