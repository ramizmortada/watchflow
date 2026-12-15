use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct AppSettings {
    pub tmdb_api_key: String,
    pub player_path: String,
    #[serde(default)]
    pub auto_apply_folder_posters: bool,
    #[serde(default)]
    pub gemini_api_key: String,
    #[serde(default = "default_gemini_model")]
    pub gemini_model: String,
}

fn default_gemini_model() -> String {
    "gemini-3.5-flash-lite".to_string()
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct AiChatMessage {
    pub role: String, // "user" | "model"
    pub text: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct AiChatResponse {
    pub reply: String,
    pub recommended_ids: Vec<i64>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct WatchedFolder {
    pub id: i64,
    pub path: String,
    pub media_hint: String, // "auto" | "movie" | "tv"
    pub created_at: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct MediaItem {
    pub id: i64,
    pub tmdb_id: Option<i64>,
    pub media_type: String, // "movie" | "tv"
    pub title: String,
    pub original_title: Option<String>,
    pub year: Option<i32>,
    pub overview: Option<String>,
    pub director: Option<String>,
    pub genres: Vec<String>,
    pub keywords: Vec<String>,
    pub cast_members: Vec<String>,
    pub rating: Option<f64>,
    pub runtime: Option<i32>,
    pub poster_local_path: Option<String>,
    pub backdrop_local_path: Option<String>,
    pub watch_status: String, // "untracked" | "to_watch" | "watching" | "watched" | "rewatch"
    pub mood: String,         // "uncategorized" | "light" | "heavy" | "intense" | "curious"
    pub mood_locked: bool,
    pub last_watched_at: Option<String>,
    pub added_at: String,
    pub resolution: Option<String>,
    pub has_subtitles: bool,
    pub file_count: i64,
    pub watched_episodes: i64,
    pub total_episodes: i64,
    pub next_episode_label: Option<String>,
    pub next_episode_file_path: Option<String>,
    pub next_episode_id: Option<i64>,
    pub primary_file_path: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct MediaFile {
    pub id: i64,
    pub media_item_id: i64,
    pub folder_id: Option<i64>,
    pub file_path: String,
    pub file_name: String,
    pub file_size: i64,
    pub season: Option<i32>,
    pub episode: Option<i32>,
    pub episode_title: Option<String>,
    pub resolution: Option<String>,
    pub duration_secs: Option<i64>,
    pub has_subtitles: bool,
    pub watched: bool,
    pub last_watched_at: Option<String>,
    pub added_at: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct MediaDetail {
    pub item: MediaItem,
    pub files: Vec<MediaFile>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct FilterOptions {
    pub genres: Vec<String>,
    pub directors: Vec<String>,
    pub years: Vec<i32>,
    pub resolutions: Vec<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct MediaQuery {
    pub media_type: Option<String>,
    pub search: Option<String>,
    pub genre: Option<String>,
    pub genres: Option<Vec<String>>,
    pub director: Option<String>,
    pub year: Option<i32>,
    pub decade: Option<i32>,
    pub watch_status: Option<String>,
    pub mood: Option<String>,
    pub resolution: Option<String>,
    pub folder_id: Option<i64>,
    pub sort_by: Option<String>, // "added_desc" | "year_desc" | "rating_desc" | "title_asc" | "last_watched_desc"
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ScanResult {
    pub files_found: usize,
    pub new_files: usize,
    pub removed_files: usize,
    pub tmdb_matched: usize,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct AutoCategorizeResult {
    pub categorized: usize,
    pub remaining: usize,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct AiMoodSuggestion {
    pub id: i64,
    pub title: String,
    pub year: Option<i32>,
    pub poster_local_path: Option<String>,
    pub current_mood: String,
    pub suggested_mood: String,
    pub reason: String,
    pub source: String, // "knowledge" | "metadata"
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct MoodUpdateItem {
    pub media_id: i64,
    pub mood: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ScanProgress {
    pub stage: String, // "scanning" | "matching" | "done" | "error"
    pub message: String,
    pub current: usize,
    pub total: usize,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct TmdbSearchCandidate {
    pub tmdb_id: i64,
    pub media_type: String,
    pub title: String,
    pub year: Option<i32>,
    pub overview: Option<String>,
    pub poster_url: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct TmdbPosterOption {
    pub file_path: String,
    pub preview_url: String,
    pub language: Option<String>,
}
