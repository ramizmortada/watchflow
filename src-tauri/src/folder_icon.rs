use crate::db::Database;
use image::codecs::png::PngEncoder;
use image::imageops::FilterType;
use image::{ColorType, GenericImageView, ImageEncoder, Rgba, RgbaImage};
use regex::Regex;
use rusqlite::params;
use std::path::{Path, PathBuf};
use std::sync::OnceLock;

fn season_dir_re() -> &'static Regex {
    static RE: OnceLock<Regex> = OnceLock::new();
    RE.get_or_init(|| {
        Regex::new(r"(?i)^(?:season|s|series|specials|extras|ova)[\s._-]*(\d{1,2})?$").unwrap()
    })
}

/// Resolves the dedicated Windows folder for a movie or TV show (never returning a root watched folder).
pub fn resolve_item_folder(db: &Database, item_id: i64) -> Option<PathBuf> {
    let conn = db.conn.lock().ok()?;
    let (media_type, file_path, root_path): (String, String, Option<String>) = conn
        .query_row(
            "SELECT m.media_type, mf.file_path, wf.path
             FROM media_items m
             JOIN media_files mf ON mf.media_item_id = m.id
             LEFT JOIN watched_folders wf ON wf.id = mf.folder_id
             WHERE m.id = ?1
             LIMIT 1",
            params![item_id],
            |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
        )
        .ok()?;

    let fpath = Path::new(&file_path);
    let root = root_path.as_deref().map(Path::new);
    let mut dir = fpath.parent()?;

    if media_type == "tv" {
        while let Some(name) = dir.file_name().and_then(|n| n.to_str()) {
            if let Some(r) = root {
                if dir == r {
                    return None;
                }
            }
            if !season_dir_re().is_match(name) {
                return Some(dir.to_path_buf());
            }
            dir = dir.parent()?;
        }
        return None;
    }

    if let Some(r) = root {
        if dir == r {
            return None;
        }
    }
    Some(dir.to_path_buf())
}

pub fn apply_item_folder_poster(db: &Database, item_id: i64, poster_local_path: &str) -> Result<(), String> {
    let Some(folder) = resolve_item_folder(db, item_id) else {
        return Err("No dedicated folder found for this item.".to_string());
    };
    apply_folder_poster(&folder, Path::new(poster_local_path))
}

pub fn reset_item_folder_poster(db: &Database, item_id: i64) -> Result<(), String> {
    let Some(folder) = resolve_item_folder(db, item_id) else {
        return Err("No dedicated folder found for this item.".to_string());
    };
    reset_folder_poster(&folder)
}

/// Applies a high-quality 256x256 lossless PNG-in-ICO + poster.jpg + desktop.ini to a Windows folder,
/// using the same approach as WinFlow.
pub fn apply_folder_poster(folder: &Path, poster_file: &Path) -> Result<(), String> {
    if !folder.is_dir() {
        return Err(format!("Folder does not exist: {}", folder.display()));
    }
    if !poster_file.is_file() {
        return Err(format!("Poster file not found: {}", poster_file.display()));
    }

    let img_bytes = std::fs::read(poster_file)
        .map_err(|e| format!("Failed to read poster file: {}", e))?;
    let src = image::load_from_memory(&img_bytes)
        .map_err(|e| format!("Failed to decode poster image: {}", e))?;

    // Build crisp 256x256 lossless PNG-in-ICO per Windows ICO spec
    let (sw, sh) = src.dimensions();
    let dim = 256u32;
    let scale = (dim as f32 / sw as f32).min(dim as f32 / sh as f32);
    let nw = ((sw as f32 * scale).round() as u32).clamp(1, dim);
    let nh = ((sh as f32 * scale).round() as u32).clamp(1, dim);
    let resized = src.resize_exact(nw, nh, FilterType::Lanczos3).to_rgba8();
    let sharpened = image::imageops::unsharpen(&resized, 0.85, 2);

    let mut canvas = RgbaImage::from_pixel(dim, dim, Rgba([0, 0, 0, 0]));
    let off_x = (dim - nw) / 2;
    let off_y = (dim - nh) / 2;
    image::imageops::overlay(&mut canvas, &sharpened, off_x as i64, off_y as i64);

    let mut png_buf = Vec::new();
    PngEncoder::new(&mut png_buf)
        .write_image(canvas.as_raw(), dim, dim, ColorType::Rgba8.into())
        .map_err(|e| format!("Failed to encode 256px PNG: {}", e))?;

    let ts = chrono::Local::now().timestamp_millis();
    let ico_filename = format!("poster_{}.ico", ts);
    let ico_path = folder.join(&ico_filename);
    let ini_path = folder.join("desktop.ini");

    // Clean any previous poster*.ico, poster.jpg, and desktop.ini so Explorer doesn't use a stale icon
    if let Ok(entries) = std::fs::read_dir(folder) {
        for entry in entries.flatten() {
            let name = entry.file_name().to_string_lossy().to_lowercase();
            if (name.starts_with("poster")
                && (name.ends_with(".ico")
                    || name.ends_with(".jpg")
                    || name.ends_with(".png")
                    || name.ends_with(".jpeg")))
                || name == "desktop.ini"
            {
                let p = entry.path();
                clear_file_attrs(&p);
                let _ = std::fs::remove_file(&p);
            }
        }
    }

    // Save hidden HD poster.jpg
    let hd_poster_path = folder.join("poster.jpg");
    src.to_rgb8()
        .save_with_format(&hd_poster_path, image::ImageFormat::Jpeg)
        .map_err(|e| format!("Failed to save poster.jpg: {}", e))?;
    set_hidden_system_attrs(&hd_poster_path);

    // Write 22-byte Windows ICO header + PNG payload
    {
        use std::io::Write;
        let mut ico_file = std::fs::File::create(&ico_path)
            .map_err(|e| format!("Failed to create poster.ico: {}", e))?;

        let png_len = png_buf.len() as u32;
        let mut header = [0u8; 22];
        header[2] = 1; // type = ICO
        header[4] = 1; // count = 1
        header[10] = 1; // planes = 1
        header[12] = 32; // bitcount = 32
        header[14..18].copy_from_slice(&png_len.to_le_bytes());
        header[18..22].copy_from_slice(&22u32.to_le_bytes());

        ico_file
            .write_all(&header)
            .and_then(|_| ico_file.write_all(&png_buf))
            .and_then(|_| ico_file.flush())
            .map_err(|e| format!("Failed to write poster.ico: {}", e))?;
    }

    set_hidden_system_attrs(&ico_path);

    #[cfg(windows)]
    {
        use windows::core::{PCWSTR, PWSTR};
        use windows::Win32::UI::Shell::{
            SHGetSetFolderCustomSettings, FCSM_ICONFILE, FCS_FORCEWRITE, SHFOLDERCUSTOMSETTINGS,
        };

        let mut ico_wide = to_wide(&ico_path);
        let folder_wide = to_wide(folder);
        let mut fcs = SHFOLDERCUSTOMSETTINGS {
            dwSize: std::mem::size_of::<SHFOLDERCUSTOMSETTINGS>() as u32,
            dwMask: FCSM_ICONFILE,
            pszIconFile: PWSTR(ico_wide.as_mut_ptr()),
            cchIconFile: 0,
            iIconIndex: 0,
            ..Default::default()
        };

        let hr = unsafe {
            SHGetSetFolderCustomSettings(&mut fcs, PCWSTR(folder_wide.as_ptr()), FCS_FORCEWRITE)
        };

        if hr.is_err() {
            let ini_content = format!(
                "[.ShellClassInfo]\r\nIconResource={},0\r\n",
                ico_path.to_string_lossy()
            );
            std::fs::write(&ini_path, ini_content)
                .map_err(|e| format!("Failed to write desktop.ini: {}", e))?;
            set_hidden_system_attrs(&ini_path);
            set_folder_readonly_attr(folder, true);
        }
    }

    #[cfg(not(windows))]
    {
        let _ = ini_path;
    }

    notify_shell_folder_updated(folder);
    Ok(())
}

pub fn reset_folder_poster(folder: &Path) -> Result<(), String> {
    if !folder.is_dir() {
        return Err(format!("Folder does not exist: {}", folder.display()));
    }

    if let Ok(entries) = std::fs::read_dir(folder) {
        for entry in entries.flatten() {
            let name = entry.file_name().to_string_lossy().to_lowercase();
            if (name.starts_with("poster")
                && (name.ends_with(".ico")
                    || name.ends_with(".jpg")
                    || name.ends_with(".png")
                    || name.ends_with(".jpeg")))
                || name == "desktop.ini"
            {
                let p = entry.path();
                clear_file_attrs(&p);
                let _ = std::fs::remove_file(&p);
            }
        }
    }

    set_folder_readonly_attr(folder, false);
    notify_shell_folder_updated(folder);
    Ok(())
}

#[cfg(windows)]
fn to_wide(path: &Path) -> Vec<u16> {
    use std::os::windows::ffi::OsStrExt;
    path.as_os_str()
        .encode_wide()
        .chain(std::iter::once(0))
        .collect()
}

#[cfg(windows)]
fn clear_file_attrs(path: &Path) {
    use windows::core::PCWSTR;
    use windows::Win32::Storage::FileSystem::{SetFileAttributesW, FILE_ATTRIBUTE_NORMAL};
    let w = to_wide(path);
    unsafe {
        let _ = SetFileAttributesW(PCWSTR(w.as_ptr()), FILE_ATTRIBUTE_NORMAL);
    }
}

#[cfg(windows)]
fn set_hidden_system_attrs(path: &Path) {
    use windows::core::PCWSTR;
    use windows::Win32::Storage::FileSystem::{
        SetFileAttributesW, FILE_ATTRIBUTE_HIDDEN, FILE_ATTRIBUTE_SYSTEM,
    };
    let w = to_wide(path);
    unsafe {
        let _ = SetFileAttributesW(
            PCWSTR(w.as_ptr()),
            FILE_ATTRIBUTE_HIDDEN | FILE_ATTRIBUTE_SYSTEM,
        );
    }
}

#[cfg(windows)]
fn set_folder_readonly_attr(folder: &Path, readonly: bool) {
    use windows::core::PCWSTR;
    use windows::Win32::Storage::FileSystem::{
        GetFileAttributesW, SetFileAttributesW, FILE_ATTRIBUTE_READONLY, INVALID_FILE_ATTRIBUTES,
        FILE_FLAGS_AND_ATTRIBUTES,
    };
    let w = to_wide(folder);
    unsafe {
        let attrs = GetFileAttributesW(PCWSTR(w.as_ptr()));
        if attrs != INVALID_FILE_ATTRIBUTES {
            let next = if readonly {
                attrs | FILE_ATTRIBUTE_READONLY.0
            } else {
                attrs & !FILE_ATTRIBUTE_READONLY.0
            };
            let _ = SetFileAttributesW(PCWSTR(w.as_ptr()), FILE_FLAGS_AND_ATTRIBUTES(next));
        }
    }
}

#[cfg(windows)]
fn notify_shell_folder_updated(folder: &Path) {
    use windows::Win32::UI::Shell::{
        SHChangeNotify, SHCNE_ASSOCCHANGED, SHCNE_ATTRIBUTES, SHCNE_UPDATEDIR, SHCNE_UPDATEITEM,
        SHCNF_FLUSH, SHCNF_IDLIST, SHCNF_PATHW,
    };
    let w = to_wide(folder);
    unsafe {
        SHChangeNotify(
            SHCNE_ATTRIBUTES,
            SHCNF_PATHW | SHCNF_FLUSH,
            Some(w.as_ptr() as *const _),
            None,
        );
        SHChangeNotify(
            SHCNE_UPDATEITEM,
            SHCNF_PATHW | SHCNF_FLUSH,
            Some(w.as_ptr() as *const _),
            None,
        );
        if let Some(parent) = folder.parent() {
            let pw = to_wide(parent);
            SHChangeNotify(
                SHCNE_UPDATEDIR,
                SHCNF_PATHW | SHCNF_FLUSH,
                Some(pw.as_ptr() as *const _),
                None,
            );
        }
        SHChangeNotify(SHCNE_ASSOCCHANGED, SHCNF_IDLIST | SHCNF_FLUSH, None, None);
    }
}

#[cfg(not(windows))]
fn clear_file_attrs(_path: &Path) {}
#[cfg(not(windows))]
fn set_hidden_system_attrs(_path: &Path) {}
#[cfg(not(windows))]
fn set_folder_readonly_attr(_folder: &Path, _readonly: bool) {}
#[cfg(not(windows))]
fn notify_shell_folder_updated(_folder: &Path) {}
