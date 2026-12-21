use chrono::Utc;
use serde::{Deserialize, Serialize};
use std::path::{Path, PathBuf};

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
pub struct SharedApiKeys {
    #[serde(default)]
    pub tmdb_api_key: String,
    #[serde(default)]
    pub use_custom_tmdb_key: Option<bool>,
    #[serde(default)]
    pub gemini_api_key: String,
    #[serde(default)]
    pub subdl_api_key: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ProfileInfo {
    pub id: String,
    pub name: String,
    pub created_at: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ProfilesManifest {
    pub active_profile_id: String,
    pub profiles: Vec<ProfileInfo>,
}

pub fn shared_keys_path(data_dir: &Path) -> PathBuf {
    data_dir.join("shared_keys.json")
}

pub fn read_shared_keys(path: &Path) -> Option<SharedApiKeys> {
    let raw = std::fs::read_to_string(path).ok()?;
    serde_json::from_str::<SharedApiKeys>(&raw).ok()
}

pub fn write_shared_keys(path: &Path, keys: &SharedApiKeys) -> Result<(), String> {
    if let Some(parent) = path.parent() {
        std::fs::create_dir_all(parent).map_err(|e| e.to_string())?;
    }
    let json = serde_json::to_string_pretty(keys).map_err(|e| e.to_string())?;
    std::fs::write(path, json).map_err(|e| e.to_string())
}

pub fn profiles_manifest_path(data_dir: &Path) -> PathBuf {
    data_dir.join("profiles.json")
}

pub fn profile_dir(data_dir: &Path, profile_id: &str) -> PathBuf {
    data_dir.join("profiles").join(profile_id)
}

pub fn profile_db_path(data_dir: &Path, profile_id: &str) -> PathBuf {
    profile_dir(data_dir, profile_id).join("watchflow.db")
}

pub fn load_profiles(data_dir: &Path) -> Result<ProfilesManifest, String> {
    let path = profiles_manifest_path(data_dir);
    let raw = std::fs::read_to_string(&path).map_err(|e| e.to_string())?;
    let mut manifest: ProfilesManifest = serde_json::from_str(&raw).map_err(|e| e.to_string())?;
    if manifest.profiles.is_empty() {
        return Err("profiles.json contains no profiles".to_string());
    }
    if !manifest
        .profiles
        .iter()
        .any(|p| p.id == manifest.active_profile_id)
    {
        manifest.active_profile_id = manifest.profiles[0].id.clone();
    }
    Ok(manifest)
}

pub fn save_profiles(data_dir: &Path, manifest: &ProfilesManifest) -> Result<(), String> {
    let path = profiles_manifest_path(data_dir);
    let json = serde_json::to_string_pretty(manifest).map_err(|e| e.to_string())?;
    std::fs::write(&path, json).map_err(|e| e.to_string())
}

pub fn ensure_profiles_initialized(data_dir: &Path) -> Result<(ProfilesManifest, PathBuf), String> {
    let manifest_path = profiles_manifest_path(data_dir);
    if manifest_path.exists() {
        let manifest = load_profiles(data_dir)?;
        let db_path = profile_db_path(data_dir, &manifest.active_profile_id);
        return Ok((manifest, db_path));
    }

    let default_id = "default".to_string();
    let default_dir = profile_dir(data_dir, &default_id);
    std::fs::create_dir_all(&default_dir).map_err(|e| e.to_string())?;

    let legacy_db = data_dir.join("watchflow.db");
    let target_db = profile_db_path(data_dir, &default_id);
    if legacy_db.exists() && !target_db.exists() {
        if std::fs::rename(&legacy_db, &target_db).is_err() {
            std::fs::copy(&legacy_db, &target_db).map_err(|e| e.to_string())?;
            let _ = std::fs::remove_file(&legacy_db);
        }
        let legacy_bak = data_dir.join("watchflow.db.bak");
        let target_bak = default_dir.join("watchflow.db.bak");
        if legacy_bak.exists() && !target_bak.exists() {
            if std::fs::rename(&legacy_bak, &target_bak).is_err() {
                let _ = std::fs::copy(&legacy_bak, &target_bak);
                let _ = std::fs::remove_file(&legacy_bak);
            }
        }
    }

    let manifest = ProfilesManifest {
        active_profile_id: default_id,
        profiles: vec![ProfileInfo {
            id: "default".to_string(),
            name: "Default".to_string(),
            created_at: Utc::now().to_rfc3339(),
        }],
    };
    save_profiles(data_dir, &manifest)?;
    Ok((manifest, target_db))
}

pub fn slugify_profile_id(name: &str, existing: &[ProfileInfo]) -> String {
    let mut base = String::new();
    let mut last_dash = false;
    for ch in name.trim().to_lowercase().chars() {
        if ch.is_ascii_alphanumeric() {
            base.push(ch);
            last_dash = false;
        } else if !last_dash && !base.is_empty() {
            base.push('-');
            last_dash = true;
        }
    }
    let base = base.trim_matches('-').to_string();
    let base = if base.is_empty() {
        "profile".to_string()
    } else {
        base
    };

    if !existing.iter().any(|p| p.id == base) {
        return base;
    }
    let mut idx = 2usize;
    loop {
        let candidate = format!("{base}-{idx}");
        if !existing.iter().any(|p| p.id == candidate) {
            return candidate;
        }
        idx += 1;
    }
}
