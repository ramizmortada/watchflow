use super::folders::{refresh_watchers};
use crate::db::Database;
use crate::AppState;
use crate::profiles;
use tauri::State;

#[tauri::command]
pub(crate) fn list_profiles(state: State<AppState>) -> Result<profiles::ProfilesManifest, String> {
    profiles::load_profiles(&state.data_dir)
}

fn switch_profile_inner(
    app: &tauri::AppHandle,
    state: &AppState,
    profile_id: &str,
) -> Result<profiles::ProfilesManifest, String> {
    let mut manifest = profiles::load_profiles(&state.data_dir)?;
    if !manifest.profiles.iter().any(|p| p.id == profile_id) {
        return Err(format!("Profile '{}' not found", profile_id));
    }
    if manifest.active_profile_id == profile_id {
        return Ok(manifest);
    }

    if let Ok(mut guard) = state.watcher.lock() {
        *guard = None;
    }

    let target_db = profiles::profile_db_path(&state.data_dir, profile_id);
    state.db.swap_db(target_db)?;

    manifest.active_profile_id = profile_id.to_string();
    profiles::save_profiles(&state.data_dir, &manifest)?;

    if let Ok(settings) = state.db.get_settings() {
        let (dl, ul) = settings.active_speed_limits();
        state.builtin_torrent.set_speed_limits(dl, ul);
    }
    let _ = refresh_watchers(app, state);
    Ok(manifest)
}

#[tauri::command]
pub(crate) fn create_profile(
    app: tauri::AppHandle,
    state: State<AppState>,
    name: String,
    copy_current: bool,
    switch_to: bool,
) -> Result<profiles::ProfilesManifest, String> {
    let trimmed = name.trim();
    if trimmed.is_empty() {
        return Err("Profile name cannot be empty".to_string());
    }

    let mut manifest = profiles::load_profiles(&state.data_dir)?;
    let id = profiles::slugify_profile_id(trimmed, &manifest.profiles);
    let new_dir = profiles::profile_dir(&state.data_dir, &id);
    std::fs::create_dir_all(&new_dir).map_err(|e| e.to_string())?;
    let new_db = profiles::profile_db_path(&state.data_dir, &id);

    if copy_current {
        let _ = state.db.checkpoint();
        let current_db = profiles::profile_db_path(&state.data_dir, &manifest.active_profile_id);
        if current_db.exists() {
            std::fs::copy(&current_db, &new_db).map_err(|e| e.to_string())?;
        }
    } else {
        let _ = Database::init_with_shared_keys(
            new_db,
            Some(profiles::shared_keys_path(&state.data_dir)),
        )?;
    }

    manifest.profiles.push(profiles::ProfileInfo {
        id: id.clone(),
        name: trimmed.to_string(),
        created_at: chrono::Utc::now().to_rfc3339(),
    });
    profiles::save_profiles(&state.data_dir, &manifest)?;

    if switch_to {
        switch_profile_inner(&app, &state, &id)
    } else {
        Ok(manifest)
    }
}

#[tauri::command]
pub(crate) fn rename_profile(
    state: State<AppState>,
    id: String,
    name: String,
) -> Result<profiles::ProfilesManifest, String> {
    let trimmed = name.trim();
    if trimmed.is_empty() {
        return Err("Profile name cannot be empty".to_string());
    }
    let mut manifest = profiles::load_profiles(&state.data_dir)?;
    let found = manifest
        .profiles
        .iter_mut()
        .find(|p| p.id == id)
        .ok_or_else(|| format!("Profile '{}' not found", id))?;
    found.name = trimmed.to_string();
    profiles::save_profiles(&state.data_dir, &manifest)?;
    Ok(manifest)
}

#[tauri::command]
pub(crate) fn switch_profile(
    app: tauri::AppHandle,
    state: State<AppState>,
    id: String,
) -> Result<profiles::ProfilesManifest, String> {
    switch_profile_inner(&app, &state, &id)
}

#[tauri::command]
pub(crate) fn delete_profile(
    app: tauri::AppHandle,
    state: State<AppState>,
    id: String,
) -> Result<profiles::ProfilesManifest, String> {
    let mut manifest = profiles::load_profiles(&state.data_dir)?;
    if manifest.profiles.len() <= 1 {
        return Err("Cannot delete the last remaining profile".to_string());
    }
    if !manifest.profiles.iter().any(|p| p.id == id) {
        return Err(format!("Profile '{}' not found", id));
    }

    if manifest.active_profile_id == id {
        let fallback_id = manifest
            .profiles
            .iter()
            .find(|p| p.id != id)
            .map(|p| p.id.clone())
            .ok_or_else(|| "No fallback profile available".to_string())?;
        manifest = switch_profile_inner(&app, &state, &fallback_id)?;
    }

    manifest.profiles.retain(|p| p.id != id);
    profiles::save_profiles(&state.data_dir, &manifest)?;
    let dir = profiles::profile_dir(&state.data_dir, &id);
    if dir.exists() {
        let _ = std::fs::remove_dir_all(&dir);
    }
    Ok(manifest)
}
