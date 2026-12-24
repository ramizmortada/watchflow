use std::path::PathBuf;
use std::process::Command;

#[derive(serde::Serialize)]
pub struct DetectedPlayer {
    pub name: String,
    pub path: String,
}

#[cfg(windows)]
fn detect_registry_video_player() -> Option<DetectedPlayer> {
    use windows::core::PCWSTR;
    use windows::Win32::System::Registry::{
        RegCloseKey, RegOpenKeyExW, RegQueryValueExW, HKEY, HKEY_CLASSES_ROOT, HKEY_CURRENT_USER,
        KEY_READ, REG_SZ, REG_VALUE_TYPE,
    };

    fn read_reg_sz(root: HKEY, subkey: &str, value_name: Option<&str>) -> Option<String> {
        let sub_w: Vec<u16> = subkey.encode_utf16().chain(std::iter::once(0)).collect();
        let val_w: Vec<u16> = value_name
            .unwrap_or("")
            .encode_utf16()
            .chain(std::iter::once(0))
            .collect();
        unsafe {
            let mut hkey = HKEY::default();
            if RegOpenKeyExW(root, PCWSTR(sub_w.as_ptr()), 0, KEY_READ, &mut hkey).is_err() {
                return None;
            }
            let mut dtype = REG_VALUE_TYPE::default();
            let mut buf_bytes = vec![0u8; 1024];
            let mut cb_data = buf_bytes.len() as u32;
            let val_ptr = if value_name.is_some() {
                PCWSTR(val_w.as_ptr())
            } else {
                PCWSTR::null()
            };
            let ok = RegQueryValueExW(
                hkey,
                val_ptr,
                None,
                Some(&mut dtype),
                Some(buf_bytes.as_mut_ptr()),
                Some(&mut cb_data),
            )
            .is_ok();
            let _ = RegCloseKey(hkey);
            if !ok || dtype != REG_SZ || cb_data < 2 {
                return None;
            }
            let u16_slice = std::slice::from_raw_parts(
                buf_bytes.as_ptr() as *const u16,
                (cb_data as usize) / 2,
            );
            let s = String::from_utf16_lossy(u16_slice)
                .trim_end_matches('\0')
                .trim()
                .to_string();
            if s.is_empty() { None } else { Some(s) }
        }
    }

    for ext in [".mp4", ".mkv"] {
        let choice_key = format!(
            "Software\\Microsoft\\Windows\\CurrentVersion\\Explorer\\FileExts\\{}\\UserChoice",
            ext
        );
        let Some(prog_id) = read_reg_sz(HKEY_CURRENT_USER, &choice_key, Some("ProgId")) else {
            continue;
        };
        let cmd_key = format!("{}\\shell\\open\\command", prog_id);
        let Some(cmd) = read_reg_sz(HKEY_CLASSES_ROOT, &cmd_key, None) else {
            continue;
        };
        let exe = if let Some(rest) = cmd.strip_prefix('"') {
            rest.split('"').next().unwrap_or("").trim().to_string()
        } else {
            cmd.split_whitespace().next().unwrap_or("").trim().to_string()
        };
        if !exe.is_empty()
            && exe.to_lowercase().ends_with(".exe")
            && !exe.to_lowercase().contains("rundll32")
            && PathBuf::from(&exe).exists()
        {
            let name = PathBuf::from(&exe)
                .file_stem()
                .and_then(|s| s.to_str())
                .unwrap_or("Default Player")
                .to_string();
            return Some(DetectedPlayer { name, path: exe });
        }
    }
    None
}

pub fn detect_video_players() -> Vec<DetectedPlayer> {
    let mut found = Vec::new();
    let mut seen_paths = std::collections::HashSet::new();

    #[cfg(windows)]
    if let Some(reg_player) = detect_registry_video_player() {
        seen_paths.insert(reg_player.path.to_lowercase());
        found.push(reg_player);
    }

    let mut candidates: Vec<(&str, PathBuf)> = Vec::new();
    for drive in ["C:", "D:"] {
        candidates.push(("PotPlayer (64-bit)", PathBuf::from(format!(r"{}\Program Files\DAUM\PotPlayer\PotPlayerMini64.exe", drive))));
        candidates.push(("PotPlayer (64-bit)", PathBuf::from(format!(r"{}\Program Files\PotPlayer\PotPlayerMini64.exe", drive))));
        candidates.push(("PotPlayer (32-bit)", PathBuf::from(format!(r"{}\Program Files (x86)\DAUM\PotPlayer\PotPlayerMini.exe", drive))));
        candidates.push(("PotPlayer (32-bit)", PathBuf::from(format!(r"{}\Program Files (x86)\PotPlayer\PotPlayerMini.exe", drive))));
        candidates.push(("VLC Media Player", PathBuf::from(format!(r"{}\Program Files\VideoLAN\VLC\vlc.exe", drive))));
        candidates.push(("VLC Media Player (32-bit)", PathBuf::from(format!(r"{}\Program Files (x86)\VideoLAN\VLC\vlc.exe", drive))));
        candidates.push(("mpv", PathBuf::from(format!(r"{}\Program Files\mpv\mpv.exe", drive))));
        candidates.push(("MPC-HC", PathBuf::from(format!(r"{}\Program Files\MPC-HC\mpc-hc64.exe", drive))));
        candidates.push(("MPC-HC (K-Lite)", PathBuf::from(format!(r"{}\Program Files\K-Lite Codec Pack\MPC-HC64\mpc-hc64.exe", drive))));
        candidates.push(("MPC-BE", PathBuf::from(format!(r"{}\Program Files\MPC-BE x64\mpc-be64.exe", drive))));
    }

    if let Ok(local_app_data) = std::env::var("LOCALAPPDATA") {
        let base = PathBuf::from(local_app_data);
        candidates.push(("mpv", base.join(r"Programs\mpv\mpv.exe")));
        candidates.push(("PotPlayer", base.join(r"Programs\PotPlayer\PotPlayerMini64.exe")));
    }

    for (name, path) in candidates {
        if path.exists() {
            let p_str = path.to_string_lossy().to_string();
            if seen_paths.insert(p_str.to_lowercase()) {
                found.push(DetectedPlayer {
                    name: name.to_string(),
                    path: p_str,
                });
            }
        }
    }
    found
}

pub fn spawn_player_with_optional_sub(
    player_exe: &str,
    stream_url: &str,
    sub_path: Option<&str>,
) -> Result<(), String> {
    let mut cmd = Command::new(player_exe);
    cmd.arg(stream_url);
    if let Some(sub) = sub_path {
        let exe_lc = player_exe.to_lowercase();
        if exe_lc.contains("potplayer") {
            cmd.arg(format!("/sub={}", sub));
        } else if exe_lc.contains("mpc-") {
            cmd.arg("/sub").arg(sub);
        } else if exe_lc.contains("vlc") || exe_lc.contains("mpv") {
            cmd.arg(format!("--sub-file={}", sub));
        }
    }
    cmd.spawn()
        .map_err(|e| format!("Failed to launch player '{}': {}", player_exe, e))?;
    Ok(())
}
