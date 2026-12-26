use crate::AppState;
use crate::models;
use crate::player;
use tauri::{Manager, State};
use std::path::{PathBuf, Path};

/// Replaces characters Windows forbids in file names with spaces and caps the
/// length, so a video name can become a safe screenshot file stem (D6).
fn sanitize_screenshot_stem(raw: &str) -> String {
    let cleaned: String = raw
        .chars()
        .map(|c| {
            if c.is_control()
                || matches!(c, '<' | '>' | ':' | '"' | '/' | '\\' | '|' | '?' | '*')
            {
                ' '
            } else {
                c
            }
        })
        .collect();
    let collapsed = cleaned.split_whitespace().collect::<Vec<_>>().join(" ");
    let trimmed = collapsed.trim_matches(|c: char| c == '.' || c == ' ');
    let capped: String = trimmed.chars().take(80).collect();
    let capped = capped.trim_end_matches(|c: char| c == '.' || c == ' ');
    if capped.is_empty() {
        "Screenshot".to_string()
    } else {
        capped.to_string()
    }
}

/// Name of the per-title screenshot folder (D8): `<Title> Screenshots`.
fn screenshot_folder_name(title: &str) -> String {
    let clean = sanitize_screenshot_stem(title);
    if clean == "Screenshot" && title.trim().is_empty() {
        "Screenshots".to_string()
    } else {
        format!("{} Screenshots", clean)
    }
}

/// First free path for `<stem> - <stamp>.png` (then ` (2)`, ` (3)`, ...) so
/// rapid captures never overwrite an earlier screenshot (D6).
fn next_screenshot_path(dir: &Path, stem: &str, stamp: &str) -> PathBuf {
    let base = format!("{} - {}", stem, stamp);
    let first = dir.join(format!("{}.png", base));
    if !first.exists() {
        return first;
    }
    for n in 2..=9999u32 {
        let candidate = dir.join(format!("{} ({}).png", base, n));
        if !candidate.exists() {
            return candidate;
        }
    }
    dir.join(format!("{}.png", base))
}

/// Base folder where the built-in player saves screenshots (D6): the chosen
/// folder, or the video's folder when empty. Each title gets its own
/// `<Title> Screenshots` subfolder inside it (D8).
#[tauri::command]
pub(crate) fn player_screenshot_dir_get(state: State<AppState>) -> Result<String, String> {
    state.db.get_screenshot_dir()
}

/// Saves the screenshot folder; blank resets it to the title folder beside the video.
#[tauri::command]
pub(crate) fn player_screenshot_dir_set(state: State<AppState>, dir: String) -> Result<String, String> {
    state.db.set_screenshot_dir(&dir)
}

/// Resolves where a screenshot file lives now (D8 follow-up). Returns the
/// recorded path when it still exists; otherwise looks for the same file name
/// in the `<Title> Screenshots` folder next to the recorded path, next to the
/// source video, and under the chosen base folder. Also checks any sibling
/// folder whose name ends with "Screenshots", so a capture whose title (and so
/// folder name) later changed is still found. `None` when the file is gone.
fn locate_screenshot_file(
    recorded: &Path,
    title: &str,
    custom_dir: Option<&Path>,
    source_path: Option<&Path>,
) -> Option<PathBuf> {
    if recorded.is_file() {
        return Some(recorded.to_path_buf());
    }
    let file_name = recorded.file_name()?;
    let title_folder = screenshot_folder_name(title);
    let mut bases: Vec<PathBuf> = Vec::new();
    let mut push_base = |dir: &Path| {
        if !dir.as_os_str().is_empty() && !bases.iter().any(|b| b == dir) {
            bases.push(dir.to_path_buf());
        }
    };
    if let Some(parent) = recorded.parent() {
        push_base(parent);
    }
    if let Some(dir) = custom_dir {
        push_base(dir);
    }
    if let Some(parent) = source_path.and_then(Path::parent) {
        push_base(parent);
    }
    // Moved back out of a `... Screenshots` folder into its parent folder.
    if let Some(parent) = recorded.parent() {
        let parent_name = parent
            .file_name()
            .map(|n| n.to_string_lossy().to_lowercase())
            .unwrap_or_default();
        if parent_name.trim_end().ends_with("screenshots") {
            if let Some(grand) = parent.parent() {
                let candidate = grand.join(file_name);
                if candidate.is_file() {
                    return Some(candidate);
                }
            }
        }
    }
    for base in &bases {
        let direct = base.join(&title_folder).join(file_name);
        if direct.is_file() {
            return Some(direct);
        }
    }
    for base in &bases {
        let Ok(entries) = std::fs::read_dir(base) else {
            continue;
        };
        for entry in entries.flatten() {
            let is_dir = entry.file_type().map(|t| t.is_dir()).unwrap_or(false);
            if !is_dir {
                continue;
            }
            let folder = entry.file_name();
            let folder = folder.to_string_lossy();
            if !folder.trim_end().to_lowercase().ends_with("screenshots") {
                continue;
            }
            let candidate = entry.path().join(file_name);
            if candidate.is_file() {
                return Some(candidate);
            }
        }
    }
    None
}

/// Screenshots of one title (D6), newest first. Each listed file is allowed
/// through the asset protocol so the UI can show it. A screenshot the user
/// moved into (or out of) the title's `Screenshots` folder is found again and
/// its stored path is repaired, so moving PNGs never hides them (D8 follow-up).
/// Files that cannot be found anywhere are skipped. A source path that no
/// longer exists is cleared so the menu only offers "Open in player at ..."
/// when the video is actually available (D8).
#[tauri::command]
pub(crate) fn list_screenshots(
    app: tauri::AppHandle,
    state: State<AppState>,
    media_item_id: i64,
) -> Result<Vec<models::ScreenshotRecord>, String> {
    let scope = app.asset_protocol_scope();
    let title = state.db.get_media_title(media_item_id)?.unwrap_or_default();
    let custom = state.db.get_screenshot_dir()?;
    let custom_dir = if custom.is_empty() {
        None
    } else {
        Some(PathBuf::from(custom))
    };
    let rows = state.db.list_screenshots(media_item_id)?;
    Ok(rows
        .into_iter()
        .filter_map(|mut row| {
            let recorded = Path::new(&row.file_path);
            let source = row
                .source_path
                .as_deref()
                .map(Path::new)
                .filter(|p| p.is_file());
            let path = locate_screenshot_file(recorded, &title, custom_dir.as_deref(), source)?;
            if path != recorded {
                let resolved = path.to_string_lossy().to_string();
                let _ = state.db.update_screenshot_path(row.id, &resolved);
                row.file_path = resolved;
            }
            let _ = scope.allow_file(&path);
            if let Some(source) = row.source_path.as_deref() {
                if !Path::new(source).is_file() {
                    row.source_path = None;
                }
            }
            Some(row)
        })
        .collect())
}

/// Outcome of deleting screenshots from the title page's Screenshots tab (D8).
#[derive(serde::Serialize, serde::Deserialize, Clone, Debug, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub(crate) struct DeleteScreenshotsResult {
    /// Rows removed (their PNG files were deleted or already gone).
    deleted: usize,
    /// Screenshots whose PNG could not be removed (e.g. locked by another app);
    /// those rows are kept so the screenshot stays listed.
    failed: usize,
}

/// Deletes screenshots (D8): removes each PNG from disk, drops its database
/// row, and withdraws it from the asset scope so the title page stops listing
/// it. A missing PNG still has its row removed; a PNG that cannot be deleted
/// keeps its row and counts as failed.
#[tauri::command]
pub(crate) fn delete_screenshots(
    app: tauri::AppHandle,
    state: State<AppState>,
    ids: Vec<i64>,
) -> Result<DeleteScreenshotsResult, String> {
    if ids.is_empty() {
        return Ok(DeleteScreenshotsResult {
            deleted: 0,
            failed: 0,
        });
    }
    let rows = state.db.get_screenshots_by_ids(&ids)?;
    let scope = app.asset_protocol_scope();
    let mut removable: Vec<i64> = Vec::new();
    let mut failed = 0usize;
    for row in &rows {
        let path = Path::new(&row.file_path);
        match std::fs::remove_file(path) {
            Ok(()) => {
                let _ = scope.forbid_file(path);
                removable.push(row.id);
            }
            Err(err) if err.kind() == std::io::ErrorKind::NotFound => {
                removable.push(row.id);
            }
            Err(_) => failed += 1,
        }
    }
    let deleted = state.db.delete_screenshot_rows(&removable)?;
    Ok(DeleteScreenshotsResult { deleted, failed })
}

/// mpv `screenshot-to-file` flag for a capture: `subtitles` burns the active
/// subtitle track into the PNG (as mpv renders it), `video` saves the picture
/// alone. Absent subtitles simply produce a clean frame either way.
fn screenshot_flag(include_subtitles: bool) -> &'static str {
    if include_subtitles {
        "subtitles"
    } else {
        "video"
    }
}

/// Captures the current frame of the loaded video to a PNG (D6). Files go into
/// a `<Title> Screenshots` subfolder of the saved screenshot folder (D8), or of
/// the video's own folder by default; a stream with no local video file needs
/// a saved folder. `include_subtitles` picks whether the active subtitles are
/// burned in (default true, matching the old behaviour). The file is recorded
/// against the loaded playable's title (when tracked) with its source path and
/// playback context, and allowed through the asset protocol for the title
/// page's Screenshots tab.
#[tauri::command]
pub(crate) async fn player_take_screenshot(
    app: tauri::AppHandle,
    state: State<'_, AppState>,
    include_subtitles: Option<bool>,
) -> Result<models::ScreenshotRecord, String> {
    let include_subtitles = include_subtitles.unwrap_or(true);
    let snapshot = player::current_snapshot();
    if !snapshot.loaded {
        return Err("Open a video before taking a screenshot.".to_string());
    }
    let source = snapshot
        .path
        .as_deref()
        .map(str::trim)
        .filter(|p| !p.is_empty())
        .ok_or_else(|| "Open a video before taking a screenshot.".to_string())?;
    let video_file: Option<PathBuf> = if player::is_stream_url(source) {
        snapshot
            .playback
            .as_ref()
            .and_then(|m| m.file_path.as_deref())
            .map(str::trim)
            .filter(|p| !p.is_empty())
            .map(PathBuf::from)
    } else {
        Some(PathBuf::from(source))
    };

    let custom_dir = state.db.get_screenshot_dir()?;
    let base_dir = if !custom_dir.is_empty() {
        Some(PathBuf::from(custom_dir))
    } else {
        video_file
            .as_deref()
            .and_then(|p| p.parent())
            .filter(|parent| !parent.as_os_str().is_empty())
            .map(Path::to_path_buf)
    };
    let Some(base_dir) = base_dir else {
        return Err("Choose a screenshot folder in the Playback tab first.".to_string());
    };
    let folder_title = snapshot
        .title
        .as_deref()
        .map(str::trim)
        .filter(|t| !t.is_empty())
        .unwrap_or("");
    let target_dir = base_dir.join(screenshot_folder_name(folder_title));
    std::fs::create_dir_all(&target_dir)
        .map_err(|e| format!("Could not create the screenshot folder: {}", e))?;

    let stem_source = video_file
        .as_deref()
        .and_then(|p| p.file_stem())
        .and_then(|s| s.to_str())
        .or(snapshot.title.as_deref())
        .unwrap_or("Screenshot");
    let stem = sanitize_screenshot_stem(stem_source);
    let stamp = chrono::Local::now()
        .format("%Y-%m-%d_%H-%M-%S")
        .to_string();
    let target = next_screenshot_path(&target_dir, &stem, &stamp);
    let target_string = target.to_string_lossy().to_string();

    player::send_session_command(serde_json::json!([
        "screenshot-to-file",
        target_string.as_str(),
        screenshot_flag(include_subtitles)
    ]))
    .map_err(|e| format!("Could not take the screenshot: {}", e))?;

    // mpv writes the file on its own thread and sends no reply, so wait for the
    // PNG to appear and stay at a non-zero size before recording it.
    let mut last_size = 0u64;
    let mut stable_ticks = 0u32;
    let mut saved = false;
    for _ in 0..150 {
        tokio::time::sleep(std::time::Duration::from_millis(40)).await;
        let Ok(metadata) = std::fs::metadata(&target) else {
            continue;
        };
        if !metadata.is_file() || metadata.len() == 0 {
            continue;
        }
        if metadata.len() == last_size {
            stable_ticks += 1;
            if stable_ticks >= 3 {
                saved = true;
                break;
            }
        } else {
            last_size = metadata.len();
            stable_ticks = 0;
        }
    }
    if !saved {
        let _ = std::fs::remove_file(&target);
        return Err("The screenshot could not be saved.".to_string());
    }

    let _ = app.asset_protocol_scope().allow_file(&target);
    let position_ms = snapshot.position_ms.max(0.0).round() as i64;
    let playback = snapshot.playback.as_ref();
    let media_item_id = playback.and_then(|m| m.media_item_id);
    // Local files can be reopened straight from the Screenshots tab (D8);
    // stream URLs are session-bound, so no source path is stored for them.
    let source_path = if player::is_stream_url(source) {
        None
    } else {
        Some(source)
    };
    let record = state
        .db
        .add_screenshot(
            media_item_id,
            &target_string,
            position_ms,
            source_path,
            playback,
        )
        .or_else(|_| {
            state
                .db
                .add_screenshot(None, &target_string, position_ms, source_path, None)
        })
        .map_err(|e| {
            format!(
                "Screenshot saved, but it could not be listed under this title: {}",
                e
            )
        })?;
    Ok(record)
}

#[cfg(test)]
mod screenshot_path_tests {
    use super::*;

    #[test]
    fn sanitize_screenshot_stem_replaces_forbidden_characters() {
        assert_eq!(
            sanitize_screenshot_stem("Movie: Part 1/2?"),
            "Movie Part 1 2"
        );
        assert_eq!(sanitize_screenshot_stem("  ...  "), "Screenshot");
        assert_eq!(
            sanitize_screenshot_stem("  Name.2020.1080p.  "),
            "Name.2020.1080p"
        );
        assert_eq!(sanitize_screenshot_stem("a\u{0007}b"), "a b");
    }

    #[test]
    fn screenshot_folder_name_uses_title_and_screenshots_suffix() {
        assert_eq!(screenshot_folder_name("Movie"), "Movie Screenshots");
        assert_eq!(
            screenshot_folder_name("Movie: Part 1/2?"),
            "Movie Part 1 2 Screenshots"
        );
        assert_eq!(screenshot_folder_name(""), "Screenshots");
        assert_eq!(screenshot_folder_name("   "), "Screenshots");
    }

    #[test]
    fn screenshot_flag_picks_subtitles_or_video() {
        assert_eq!(screenshot_flag(true), "subtitles");
        assert_eq!(screenshot_flag(false), "video");
    }

    #[test]
    fn next_screenshot_path_avoids_collisions() {
        let dir = std::env::temp_dir().join(format!(
            "watchflow-shot-test-{}-{}",
            std::process::id(),
            chrono::Utc::now().timestamp_nanos_opt().unwrap_or(0)
        ));
        std::fs::create_dir_all(&dir).unwrap();
        let first = next_screenshot_path(&dir, "Movie", "2026-01-01_10-00-00");
        assert_eq!(
            first.file_name().unwrap().to_string_lossy(),
            "Movie - 2026-01-01_10-00-00.png"
        );
        std::fs::write(&first, b"x").unwrap();
        let second = next_screenshot_path(&dir, "Movie", "2026-01-01_10-00-00");
        assert_eq!(
            second.file_name().unwrap().to_string_lossy(),
            "Movie - 2026-01-01_10-00-00 (2).png"
        );
        std::fs::write(&second, b"x").unwrap();
        let third = next_screenshot_path(&dir, "Movie", "2026-01-01_10-00-00");
        assert_eq!(
            third.file_name().unwrap().to_string_lossy(),
            "Movie - 2026-01-01_10-00-00 (3).png"
        );
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn locate_screenshot_file_finds_moved_capture() {
        let root = std::env::temp_dir().join(format!(
            "watchflow-shot-move-test-{}-{}",
            std::process::id(),
            chrono::Utc::now().timestamp_nanos_opt().unwrap_or(0)
        ));
        let video_dir = root.join("video");
        let title_dir = video_dir.join("Movie Screenshots");
        std::fs::create_dir_all(&title_dir).unwrap();

        // Moved from beside the video into the title's Screenshots folder.
        let moved = title_dir.join("Movie - 2026-01-01_10-00-00.png");
        std::fs::write(&moved, b"x").unwrap();
        let recorded = video_dir.join("Movie - 2026-01-01_10-00-00.png");
        assert_eq!(
            locate_screenshot_file(&recorded, "Movie", None, None),
            Some(moved.clone())
        );

        // Existing file is returned untouched.
        assert_eq!(
            locate_screenshot_file(&moved, "Movie", None, None),
            Some(moved.clone())
        );

        // A renamed title folder still counts when it ends with "Screenshots".
        let renamed_dir = root.join("custom").join("Old Name Screenshots");
        std::fs::create_dir_all(&renamed_dir).unwrap();
        let renamed = renamed_dir.join("Movie - 2026-01-01_13-00-00.png");
        std::fs::write(&renamed, b"x").unwrap();
        let custom = root.join("custom");
        let recorded_custom = video_dir.join("Movie - 2026-01-01_13-00-00.png");
        assert_eq!(
            locate_screenshot_file(&recorded_custom, "Movie", Some(&custom), None),
            Some(renamed.clone())
        );

        // Moving back out of the folder into the video's folder is found too.
        let back_rec = title_dir.join("Movie - 2026-01-01_11-00-00.png");
        let back_file = video_dir.join("Movie - 2026-01-01_11-00-00.png");
        std::fs::write(&back_file, b"x").unwrap();
        assert_eq!(
            locate_screenshot_file(&back_rec, "Movie", None, None),
            Some(back_file.clone())
        );

        // A file that exists nowhere is not listed.
        let gone = video_dir.join("Missing - 2026-01-01_12-00-00.png");
        assert_eq!(locate_screenshot_file(&gone, "Movie", None, None), None);

        let _ = std::fs::remove_dir_all(&root);
    }
}
