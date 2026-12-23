use crate::models::*;
use crate::AppState;
use crate::models;
use crate::player;
use crate::stremio;
use crate::torznab;
use tauri::State;
use tauri::Emitter;

#[tauri::command]
pub(crate) fn get_settings(state: State<AppState>) -> Result<AppSettings, String> {
    state.db.get_settings()
}

#[tauri::command]
pub(crate) fn save_settings(
    app: tauri::AppHandle,
    state: State<AppState>,
    settings: AppSettings,
) -> Result<(), String> {
    state.db.save_settings(&settings)?;
    let (dl, ul) = settings.active_speed_limits();
    state.builtin_torrent.set_speed_limits(dl, ul);
    // C5: subtitle style changes apply live to an open player window.
    player::apply_subtitle_style(&settings);
    // Let the player window pick up changes made in the main window's Settings.
    let _ = app.emit("settings-changed", ());
    Ok(())
}

/// Installed font family names for the subtitle font picker (C5).
#[tauri::command]
pub(crate) fn list_system_fonts() -> Result<Vec<String>, String> {
    player::list_system_fonts()
}

#[tauri::command]
pub(crate) fn set_speed_profile(state: State<AppState>, profile: String) -> Result<AppSettings, String> {
    let mut settings = state.db.get_settings()?;
    settings.speed_profile = match profile.trim() {
        "low" => "low".to_string(),
        "medium" => "medium".to_string(),
        _ => "high".to_string(),
    };
    state.db.save_settings(&settings)?;
    let (dl, ul) = settings.active_speed_limits();
    state.builtin_torrent.set_speed_limits(dl, ul);
    Ok(settings)
}

#[tauri::command]
pub(crate) async fn test_torznab_connection(state: State<'_, AppState>) -> Result<String, String> {
    let settings = state.db.get_settings()?;
    torznab::test_connection(&settings).await
}

#[tauri::command]
pub(crate) async fn test_stremio_addon(manifest_url: String) -> Result<models::StremioAddonConfig, String> {
    let norm = stremio::normalize_manifest_url(&manifest_url);
    let manifest = stremio::fetch_manifest(&norm).await?;
    Ok(models::StremioAddonConfig {
        id: if manifest.id.trim().is_empty() {
            norm.clone()
        } else {
            manifest.id
        },
        name: if manifest.name.trim().is_empty() {
            "Stremio Addon".to_string()
        } else {
            manifest.name
        },
        manifest_url: norm,
        enabled: true,
    })
}
