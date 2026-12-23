use serde::Serialize;
use std::path::{Path, PathBuf};
use std::process::Command;

#[cfg(windows)]
pub(super) const MPV_FILE_NAME: &str = "mpv.exe";
#[cfg(not(windows))]
pub(super) const MPV_FILE_NAME: &str = "mpv";

#[cfg(windows)]
const SIDECAR_TRIPLE: &str = "x86_64-pc-windows-msvc";

#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct PlayerProbe {
    pub path: Option<String>,
    pub version: Option<String>,
    /// "bundled", "dev", "installed" or "none"
    pub source: String,
    pub error: Option<String>,
}

/// Where an mpv binary was found.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum MpvSource {
    /// Next to the Watchflow executable (how Tauri bundles sidecars).
    Bundled,
    /// `src-tauri/binaries/mpv-<target-triple>.exe` during development.
    Dev,
    /// An mpv installation already on the machine.
    Installed,
}

impl MpvSource {
    pub fn as_str(self) -> &'static str {
        match self {
            MpvSource::Bundled => "bundled",
            MpvSource::Dev => "dev",
            MpvSource::Installed => "installed",
        }
    }
}

/// Returns the sidecar file name Tauri produces for the bundled mpv.
pub fn sidecar_file_name() -> String {
    format!("mpv-{}.exe", SIDECAR_TRIPLE)
}

fn is_mpv_file(path: &Path) -> bool {
    path.file_name()
        .and_then(|n| n.to_str())
        .map(|name| name.eq_ignore_ascii_case(MPV_FILE_NAME))
        .unwrap_or(false)
}

/// Picks the first existing mpv among the bundled, dev and installed candidates.
///
/// `bundled_dir` is the directory containing the running executable,
/// `dev_binary` is the sidecar path under `src-tauri/binaries`, and
/// `installed` is the list of player paths already detected on the machine.
pub fn resolve_mpv(
    bundled_dir: Option<&Path>,
    dev_binary: Option<&Path>,
    installed: &[PathBuf],
) -> Option<(PathBuf, MpvSource)> {
    if let Some(dir) = bundled_dir {
        let candidate = dir.join(MPV_FILE_NAME);
        if candidate.is_file() {
            return Some((candidate, MpvSource::Bundled));
        }
    }
    if let Some(candidate) = dev_binary {
        if candidate.is_file() {
            return Some((candidate.to_path_buf(), MpvSource::Dev));
        }
    }
    for candidate in installed {
        if is_mpv_file(candidate) && candidate.is_file() {
            return Some((candidate.clone(), MpvSource::Installed));
        }
    }
    None
}

pub fn dev_mpv_path() -> PathBuf {
    Path::new(env!("CARGO_MANIFEST_DIR"))
        .join("binaries")
        .join(sidecar_file_name())
}

/// Returns the first line of `mpv --version`, e.g. "mpv v0.42.0-...".
pub fn mpv_version(path: &Path) -> Result<String, String> {
    let output = Command::new(path)
        .arg("--version")
        .output()
        .map_err(|e| format!("Failed to run '{}': {}", path.display(), e))?;
    if !output.status.success() {
        return Err(format!(
            "'{} --version' exited with {}: {}",
            path.display(),
            output.status,
            String::from_utf8_lossy(&output.stderr).trim()
        ));
    }
    let stdout = String::from_utf8_lossy(&output.stdout);
    stdout
        .lines()
        .next()
        .map(|line| line.trim().to_string())
        .filter(|line| !line.is_empty())
        .ok_or_else(|| "mpv --version produced no output".to_string())
}

/// Builds the initial mpv arguments for the embedded player (tuned in A5).
///
/// `wid` is the host child window handle to render into and `pipe_name` is
/// the IPC pipe name (without the `\\.\pipe\` prefix).
#[allow(dead_code)] // wired up when the player window embeds video (A5)
pub fn build_spawn_args(wid: u64, pipe_name: &str, volume: u8) -> Vec<String> {
    let pipe_path = format!(r"\\.\pipe\{}", pipe_name);
    let wid_arg = if cfg!(windows) {
        format!("--wid={}", wid)
    } else {
        "--no-video".to_string()
    };
    vec![
        "--no-config".to_string(),
        "--no-terminal".to_string(),
        "--idle=yes".to_string(),
        "--force-window=no".to_string(),
        "--keep-open=no".to_string(),
        wid_arg,
        "--hwdec=auto-safe".to_string(),
        "--vo=gpu".to_string(),
        "--gpu-api=d3d11".to_string(),
        format!("--input-ipc-server={}", pipe_path),
        "--no-osc".to_string(),
        "--osd-level=0".to_string(),
        // External osd-overlay toasts draw a compact box behind the text (D3).
        "--osd-border-style=opaque-box".to_string(),
        "--input-default-bindings=no".to_string(),
        "--input-vo-keyboard=no".to_string(),
        "--resume-playback=no".to_string(),
        "--save-position-on-quit=no".to_string(),
        "--sub-auto=no".to_string(),
        format!("--volume={}", volume.min(100)),
    ]
}

pub fn probe(
    bundled_dir: Option<&Path>,
    dev_binary: Option<&Path>,
    installed: &[PathBuf],
) -> PlayerProbe {
    let Some((path, source)) = resolve_mpv(bundled_dir, dev_binary, installed) else {
        return PlayerProbe {
            path: None,
            version: None,
            source: "none".to_string(),
            error: Some(
                "mpv was not found. Run `npm run player:fetch-mpv` to install the bundled player."
                    .to_string(),
            ),
        };
    };
    match mpv_version(&path) {
        Ok(version) => PlayerProbe {
            path: Some(path.to_string_lossy().to_string()),
            version: Some(version),
            source: source.as_str().to_string(),
            error: None,
        },
        Err(error) => PlayerProbe {
            path: Some(path.to_string_lossy().to_string()),
            version: None,
            source: source.as_str().to_string(),
            error: Some(error),
        },
    }
}
