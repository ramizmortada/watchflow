use serde::{Deserialize, Serialize};
use std::collections::BTreeMap;

/// Built-in player actions that can be rebound (D1). Kept in sync with
/// `PLAYER_ACTIONS` in `src/lib/player/shortcuts.ts`.
pub const PLAYER_SHORTCUT_ACTIONS: &[&str] = &[
    "play-pause",
    "seek-back-5",
    "seek-forward-5",
    "seek-back-10",
    "seek-forward-10",
    "volume-up",
    "volume-down",
    "toggle-mute",
    "toggle-fullscreen",
    "cycle-subtitles",
    "toggle-audio-menu",
    "show-shortcuts",
    "next-episode",
    "prev-episode",
    "stop",
];

/// Actions a mouse / wheel gesture can be bound to (E1). Kept in sync with
/// `PLAYER_MOUSE_ACTIONS` in `src/lib/player/mouse.ts`.
pub const PLAYER_MOUSE_ACTIONS: &[&str] = &[
    "nothing",
    "play-pause",
    "toggle-fullscreen",
    "volume-up",
    "volume-down",
    "toggle-mute",
    "cycle-subtitles",
    "stop",
    "subtitles-panel",
    "playback-panel",
    "chapters-panel",
    "playlist-panel",
    "show-shortcuts",
    "next-episode",
    "prev-episode",
    "seek-back-5",
    "seek-forward-5",
    "seek-back-10",
    "seek-forward-10",
];

/// Every gesture and its default action (E1). Kept in sync with
/// `PLAYER_MOUSE_GESTURES` / `PLAYER_MOUSE_DEFAULTS` in `src/lib/player/mouse.ts`.
pub const PLAYER_MOUSE_DEFAULTS: &[(&str, &str)] = &[
    ("left", "play-pause"),
    ("double", "toggle-fullscreen"),
    ("right", "playback-panel"),
    ("middle", "nothing"),
    ("back", "nothing"),
    ("forward", "nothing"),
    ("wheel-up", "volume-up"),
    ("wheel-down", "volume-down"),
];

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct StremioAddonConfig {
    pub id: String,
    pub name: String,
    pub manifest_url: String,
    #[serde(default = "default_close_to_tray")]
    pub enabled: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct AppSettings {
    pub tmdb_api_key: String,
    #[serde(default)]
    pub use_custom_tmdb_key: bool,
    pub player_path: String,
    /// "builtin" opens Watchflow's own player window; "external" uses `player_path`,
    /// a detected media player, or the system default.
    #[serde(default = "default_player_mode")]
    pub player_mode: String,
    #[serde(default)]
    pub auto_apply_folder_posters: bool,
    #[serde(default)]
    pub gemini_api_key: String,
    #[serde(default = "default_gemini_model")]
    pub gemini_model: String,
    #[serde(default = "default_torrent_engine")]
    pub torrent_engine: String, // "builtin" | "qbittorrent"
    #[serde(default)]
    pub default_download_dir: String,
    #[serde(default)]
    pub dl_speed_limit_kbps: u32,
    #[serde(default)]
    pub ul_speed_limit_kbps: u32,
    #[serde(default = "default_speed_profile")]
    pub speed_profile: String, // "low" | "medium" | "high"
    #[serde(default = "default_speed_low_kbps")]
    pub speed_low_dl_kbps: u32,
    #[serde(default = "default_speed_low_kbps")]
    pub speed_low_ul_kbps: u32,
    #[serde(default = "default_speed_medium_kbps")]
    pub speed_medium_dl_kbps: u32,
    #[serde(default = "default_speed_medium_kbps")]
    pub speed_medium_ul_kbps: u32,
    #[serde(default)]
    pub speed_high_dl_kbps: u32,
    #[serde(default)]
    pub speed_high_ul_kbps: u32,
    #[serde(default = "default_close_to_tray")]
    pub close_to_tray: bool,
    #[serde(default)]
    pub torznab_url: String,
    #[serde(default)]
    pub torznab_api_key: String,
    #[serde(default = "default_qbt_url")]
    pub qbt_url: String,
    #[serde(default)]
    pub qbt_username: String,
    #[serde(default)]
    pub qbt_password: String,
    #[serde(default = "default_subtitle_language")]
    pub subtitle_language: String,
    #[serde(default)]
    pub auto_download_subtitles: bool,
    #[serde(default = "default_subtitle_download_mode")]
    pub subtitle_download_mode: String, // "both" | "fallback"
    /// Built-in player subtitle style (C5): font family name (`""` = mpv's
    /// default, `sans-serif`).
    #[serde(default)]
    pub subtitle_font: String,
    /// mpv's `sub-font-size` (default 38).
    #[serde(default = "default_subtitle_font_size")]
    pub subtitle_font_size: u32,
    /// Subtitle text colour as `#rrggbb`.
    #[serde(default = "default_subtitle_color")]
    pub subtitle_color: String,
    /// mpv's `sub-border-size` (outline width; 0 = no outline).
    #[serde(default = "default_subtitle_outline_size")]
    pub subtitle_outline_size: f64,
    /// Outline colour as `#rrggbb`.
    #[serde(default = "default_subtitle_outline_color")]
    pub subtitle_outline_color: String,
    /// Background box colour as `#rrggbb`.
    #[serde(default = "default_subtitle_background_color")]
    pub subtitle_background_color: String,
    /// Background box opacity, 0–100 % (0 = transparent, no box).
    #[serde(default = "default_subtitle_background_opacity")]
    pub subtitle_background_opacity: u32,
    /// mpv's `sub-pos` (0 = top, 100 = bottom).
    #[serde(default = "default_subtitle_position")]
    pub subtitle_position: u32,
    /// mpv's `sub-bold` (font weight: regular or bold).
    #[serde(default)]
    pub subtitle_bold: bool,
    /// mpv's `sub-italic`.
    #[serde(default)]
    pub subtitle_italic: bool,
    /// mpv's `sub-ass-override`: "no" | "scale" | "force" | "strip".
    #[serde(default = "default_subtitle_ass_override")]
    pub subtitle_ass_override: String,
    #[serde(default)]
    pub subdl_api_key: String,
    #[serde(default = "default_notification_quality")]
    pub notification_quality: String, // "any" | "720p+" | "1080p+" | "1080p" | "2160p" | "720p"
    #[serde(default)]
    pub show_mood_filter: bool,
    #[serde(default)]
    pub auto_notify_up_next: bool,
    #[serde(default)]
    pub stremio_addons: Vec<StremioAddonConfig>,
    /// Built-in player shortcut overrides (D1): action id → binding string
    /// (e.g. `"cycle-subtitles"` → `"KeyX"`). Only user overrides are stored;
    /// missing actions keep their defaults from `shortcuts.ts`.
    #[serde(default)]
    pub player_shortcuts: BTreeMap<String, String>,
    /// Built-in player mouse & wheel bindings (E1): gesture id → action id.
    /// Always stored as the full mapping (all 8 gestures); missing or invalid
    /// entries fall back to the defaults from `mouse.ts`.
    #[serde(default)]
    pub player_mouse_buttons: BTreeMap<String, String>,
}

fn default_notification_quality() -> String {
    "any".to_string()
}

fn default_gemini_model() -> String {
    "gemini-3.5-flash-lite".to_string()
}

fn default_torrent_engine() -> String {
    "builtin".to_string()
}

fn default_player_mode() -> String {
    "external".to_string()
}

fn default_close_to_tray() -> bool {
    true
}

fn default_speed_profile() -> String {
    "high".to_string()
}

fn default_speed_low_kbps() -> u32 {
    256
}

fn default_speed_medium_kbps() -> u32 {
    2048
}

impl AppSettings {
    /// Clamps / normalises the subtitle style fields (C5) so bad values from
    /// the UI or an old database can never reach mpv.
    pub fn sanitize_subtitle_style(&mut self) {
        // Font family: trim, drop control characters, cap the length (an empty
        // string means the default `sans-serif`).
        self.subtitle_font = self
            .subtitle_font
            .chars()
            .filter(|c| !c.is_control())
            .take(100)
            .collect::<String>()
            .trim()
            .to_string();
        self.subtitle_font_size = self.subtitle_font_size.clamp(12, 120);
        self.subtitle_outline_size = if self.subtitle_outline_size.is_finite() {
            self.subtitle_outline_size.clamp(0.0, 12.0)
        } else {
            default_subtitle_outline_size()
        };
        self.subtitle_color = normalize_hex_color(&self.subtitle_color, "#ffffff");
        self.subtitle_outline_color = normalize_hex_color(&self.subtitle_outline_color, "#000000");
        self.subtitle_background_color =
            normalize_hex_color(&self.subtitle_background_color, "#000000");
        self.subtitle_background_opacity = self.subtitle_background_opacity.min(100);
        self.subtitle_position = self.subtitle_position.min(100);
        self.subtitle_ass_override = match self.subtitle_ass_override.trim().to_ascii_lowercase().as_str() {
            "no" => "no".to_string(),
            "scale" => "scale".to_string(),
            "strip" => "strip".to_string(),
            _ => "force".to_string(),
        };
    }

    /// Normalises the player shortcut overrides (D1): unknown actions, empty
    /// or control-filled bindings are dropped, bindings are trimmed and capped,
    /// and no two actions keep the same binding (first action id wins).
    pub fn sanitize_player_shortcuts(&mut self) {
        let mut clean: BTreeMap<String, String> = BTreeMap::new();
        let mut used: Vec<String> = Vec::new();
        for (action, raw) in &self.player_shortcuts {
            if !PLAYER_SHORTCUT_ACTIONS.contains(&action.as_str()) {
                continue;
            }
            let binding: String = raw
                .chars()
                .filter(|c| !c.is_control())
                .take(48)
                .collect::<String>()
                .trim()
                .to_string();
            if binding.is_empty() || used.iter().any(|b| b.eq_ignore_ascii_case(&binding)) {
                continue;
            }
            used.push(binding.clone());
            clean.insert(action.clone(), binding);
        }
        self.player_shortcuts = clean;
    }

    /// Normalises the mouse & wheel mapping (E1): unknown gestures are
    /// dropped, unknown / blank actions fall back to that gesture's default,
    /// and every gesture is present in the result (full mapping).
    pub fn sanitize_player_mouse_buttons(&mut self) {
        let mut clean: BTreeMap<String, String> = BTreeMap::new();
        for (gesture, default_action) in PLAYER_MOUSE_DEFAULTS {
            let action = self
                .player_mouse_buttons
                .get(*gesture)
                .map(|raw| raw.trim())
                .filter(|raw| PLAYER_MOUSE_ACTIONS.contains(raw))
                .unwrap_or(default_action);
            clean.insert((*gesture).to_string(), (*action).to_string());
        }
        self.player_mouse_buttons = clean;
    }

    pub fn effective_tmdb_api_key(&self) -> &str {
        if self.use_custom_tmdb_key {
            self.tmdb_api_key.trim()
        } else {
            ""
        }
    }

    pub fn active_speed_limits(&self) -> (u32, u32) {
        match self.speed_profile.trim() {
            "low" => (self.speed_low_dl_kbps, self.speed_low_ul_kbps),
            "medium" => (self.speed_medium_dl_kbps, self.speed_medium_ul_kbps),
            _ => (0, 0),
        }
    }
}

/// Built-in player preferences remembered across sessions (D4): last volume,
/// playback speed and whether the player window should reopen fullscreen.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct PlayerPrefs {
    /// 0–100.
    pub volume: u8,
    /// Playback speed multiplier (0.25–4.0).
    pub speed: f64,
    /// Reopen the player window in fullscreen.
    pub fullscreen: bool,
}

impl Default for PlayerPrefs {
    fn default() -> Self {
        Self {
            volume: 80,
            speed: 1.0,
            fullscreen: false,
        }
    }
}

impl PlayerPrefs {
    /// Clamps values read from the database or sent by the UI.
    pub fn sanitize(&mut self) {
        self.volume = self.volume.min(100);
        self.speed = if self.speed.is_finite() {
            (self.speed.clamp(0.25, 4.0) * 100.0).round() / 100.0
        } else {
            1.0
        };
    }
}

/// Last-used audio / subtitle track of one playable (D4), stored in
/// `subtitle_prefs.audio_track` / `sub_track` next to its subtitle delay.
#[derive(Debug, Clone, Default, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct TrackPrefs {
    pub audio_track: Option<String>,
    pub sub_track: Option<String>,
}

fn default_qbt_url() -> String {
    "http://127.0.0.1:8080".to_string()
}

fn default_subtitle_language() -> String {
    "Arabic,English".to_string()
}

fn default_subtitle_download_mode() -> String {
    "both".to_string()
}

fn default_subtitle_font_size() -> u32 {
    38
}

fn default_subtitle_color() -> String {
    "#ffffff".to_string()
}

fn default_subtitle_outline_size() -> f64 {
    1.65
}

fn default_subtitle_outline_color() -> String {
    "#000000".to_string()
}

fn default_subtitle_background_color() -> String {
    "#000000".to_string()
}

/// Matches mpv's default `sub-back-color` (#AF000000): 69 % black.
fn default_subtitle_background_opacity() -> u32 {
    69
}

fn default_subtitle_position() -> u32 {
    100
}

/// Apply the Settings subtitle style to ASS/SSA tracks too (positions kept),
/// so embedded and external ASS subtitles look like SRT ones out of the box.
fn default_subtitle_ass_override() -> String {
    "force".to_string()
}

/// Normalises a `#rgb` / `#rrggbb` colour to lowercase `#rrggbb`; anything
/// else falls back to `fallback` (already in that format).
fn normalize_hex_color(value: &str, fallback: &str) -> String {
    let trimmed = value.trim().trim_start_matches('#');
    let expanded = match trimmed.len() {
        3 => trimmed.chars().flat_map(|c| [c, c]).collect::<String>(),
        6 => trimmed.to_string(),
        _ => return fallback.to_string(),
    };
    if !expanded.chars().all(|c| c.is_ascii_hexdigit()) {
        return fallback.to_string();
    }
    format!("#{}", expanded.to_ascii_lowercase())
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

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub struct MediaIdentity {
    #[serde(default)]
    pub imdb_id: Option<String>,
    #[serde(default)]
    pub tmdb_id: Option<i64>,
    #[serde(default)]
    pub external_id: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct MediaItem {
    pub id: i64,
    pub tmdb_id: Option<i64>,
    #[serde(default)]
    pub imdb_id: Option<String>,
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
    pub watch_status: String, // Legacy: "untracked" | "to_watch" | "watching" | "watched" | "rewatch"
    #[serde(default)]
    pub external_id: Option<String>,
    #[serde(default = "default_track_status")]
    pub track_status: String, // "none" | "in_progress" | "planned" | "completed" | "on_hold" | "dropped"
    #[serde(default)]
    pub want_to_watch: bool,
    #[serde(default)]
    pub planned_priority: Option<String>, // "up_next" | "high" | "normal"
    #[serde(default)]
    pub is_favorite: bool,
    #[serde(default)]
    pub tier: Option<String>, // "favorite" | "loved" | "liked" | "mixed" | "disliked"
    #[serde(default)]
    pub total_seasons: Option<i32>,
    #[serde(default)]
    pub total_episodes_meta: Option<i32>,
    #[serde(default)]
    pub last_watched_season: Option<i32>,
    #[serde(default)]
    pub last_watched_episode: Option<i32>,
    #[serde(default)]
    pub completed_at: Option<String>,
    #[serde(default)]
    pub updated_at: Option<String>,
    #[serde(default)]
    pub sync_dirty: bool,
    #[serde(default)]
    pub synced_at: Option<String>,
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
    #[serde(default)]
    pub original_language: Option<String>,
    #[serde(default)]
    pub origin_country: Vec<String>,
    /// Resumable paused bookmark of this title (newest activity), if any.
    #[serde(default)]
    pub paused: Option<PausedPlayable>,
    /// "auto" (metadata from providers) or "manual" (user-edited / custom title).
    #[serde(default = "default_metadata_source")]
    pub metadata_source: String,
    /// External "where to watch" link (often the page the details were fetched from).
    #[serde(default)]
    pub watch_url: Option<String>,
    /// Letterboxd film page link from the import (kept apart from `watch_url`).
    #[serde(default)]
    pub letterboxd_url: Option<String>,
}

fn default_metadata_source() -> String {
    "auto".to_string()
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
    #[serde(default)]
    pub credits: Vec<MediaCredit>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Person {
    pub id: i64,
    #[serde(default)]
    pub uid: String,
    pub name: String,
    pub tmdb_person_id: Option<i64>,
    pub biography: Option<String>,
    pub photo_local_path: Option<String>,
    #[serde(default = "default_person_origin")]
    pub origin: String,
    pub created_at: String,
    pub updated_at: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct PersonSummary {
    pub id: i64,
    #[serde(default)]
    pub uid: String,
    pub name: String,
    pub tmdb_person_id: Option<i64>,
    pub photo_local_path: Option<String>,
    #[serde(default = "default_person_origin")]
    pub origin: String,
    #[serde(default)]
    pub title_count: i64,
}

/// A local director/creator with no TMDB link, offered for linking after import.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct UnlinkedDirector {
    pub person_id: i64,
    pub name: String,
    /// Number of the imported titles this person is credited on.
    pub film_count: i64,
}

fn default_person_origin() -> String {
    "local".to_string()
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct MediaCredit {
    pub id: i64,
    pub media_id: i64,
    pub person_id: i64,
    pub person_name: String,
    pub tmdb_person_id: Option<i64>,
    pub photo_local_path: Option<String>,
    pub credit_type: String, // "cast" | "crew"
    pub department: String,
    pub job: String,
    pub character: Option<String>,
    pub position: i32,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct CreditInput {
    #[serde(default)]
    pub person_id: Option<i64>,
    #[serde(default)]
    pub tmdb_person_id: Option<i64>,
    #[serde(default)]
    pub name: Option<String>,
    pub credit_type: String, // "cast" | "crew"
    #[serde(default)]
    pub department: String,
    #[serde(default)]
    pub job: String,
    #[serde(default)]
    pub character: Option<String>,
    #[serde(default)]
    pub position: Option<i32>,
    /// Clear the person's TMDB link on save (applies to `person_id` rows).
    #[serde(default)]
    pub unlink_tmdb: bool,
}

/// Input for creating a local custom title (no TMDB identity).
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct CreateCustomTitleInput {
    pub title: String,
    pub media_type: String,
    #[serde(default)]
    pub year: Option<i32>,
    #[serde(default)]
    pub overview: Option<String>,
    #[serde(default)]
    pub runtime: Option<i32>,
    #[serde(default)]
    pub genres: Vec<String>,
    #[serde(default)]
    pub credits: Vec<CreditInput>,
    #[serde(default)]
    pub watch_url: Option<String>,
    /// Letterboxd film page link, kept separate from the where-to-watch link.
    #[serde(default)]
    pub letterboxd_url: Option<String>,
}

/// Input for saving a non-TMDB import (e.g. a Letterboxd film) as a local
/// custom title. `legacy_external_id` identifies rows created by older imports
/// (e.g. `letterboxd:...`) so they can be upgraded in place. The where-to-watch
/// link is never set from an import; the Letterboxd link is stored separately.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ImportCustomTitleInput {
    pub title: String,
    pub media_type: String,
    #[serde(default)]
    pub year: Option<i32>,
    #[serde(default)]
    pub overview: Option<String>,
    #[serde(default)]
    pub runtime: Option<i32>,
    #[serde(default)]
    pub genres: Vec<String>,
    #[serde(default)]
    pub credits: Vec<CreditInput>,
    #[serde(default)]
    pub legacy_external_id: Option<String>,
    /// Letterboxd film page link from the export (never used as where-to-watch).
    #[serde(default)]
    pub letterboxd_url: Option<String>,
}

/// Result of `import_custom_title`: the media item id and whether the imported
/// details were written (`false` when an existing custom title was kept as-is).
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ImportCustomTitleOutcome {
    pub media_id: i64,
    pub applied: bool,
}

/// Input for editing a title's details (media type and poster are separate).
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct UpdateMediaDetailsInput {
    pub title: String,
    #[serde(default)]
    pub original_title: Option<String>,
    #[serde(default)]
    pub year: Option<i32>,
    #[serde(default)]
    pub overview: Option<String>,
    #[serde(default)]
    pub runtime: Option<i32>,
    #[serde(default)]
    pub genres: Vec<String>,
    #[serde(default)]
    pub credits: Vec<CreditInput>,
    #[serde(default)]
    pub watch_url: Option<String>,
    /// Letterboxd film page link, kept separate from the where-to-watch link.
    #[serde(default)]
    pub letterboxd_url: Option<String>,
}

/// An existing title matching the duplicate check (lower title + type + year).
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct DuplicateTitleMatch {
    pub id: i64,
    pub title: String,
    pub media_type: String,
    pub year: Option<i32>,
    #[serde(default = "default_metadata_source")]
    pub metadata_source: String,
}

/// Metadata preview read from a public web page (never persisted).
#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub struct UrlMetadata {
    #[serde(default)]
    pub title: Option<String>,
    #[serde(default)]
    pub description: Option<String>,
    #[serde(default)]
    pub poster_url: Option<String>,
    #[serde(default)]
    pub release_date: Option<String>,
    #[serde(default)]
    pub runtime: Option<i32>,
    #[serde(default)]
    pub author_name: Option<String>,
    /// Individual director names in page order (empty when unknown).
    #[serde(default)]
    pub directors: Vec<String>,
    /// Principal cast names in billing order (empty when unknown).
    #[serde(default)]
    pub cast: Vec<String>,
    /// Genre labels as written on the page (empty when unknown).
    #[serde(default)]
    pub genres: Vec<String>,
    /// TMDB movie id linked from the page (Letterboxd film pages carry one).
    #[serde(default)]
    pub tmdb_id: Option<i64>,
    #[serde(default)]
    pub source: String,
}

/// A library title credited to a person, with the role of that credit.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct PersonLibraryTitle {
    pub media_id: i64,
    pub credit_type: String,
    pub department: String,
    pub job: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct FilterOptions {
    pub genres: Vec<String>,
    pub directors: Vec<String>,
    pub years: Vec<i32>,
    pub resolutions: Vec<String>,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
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
    pub library_presence: Option<String>, // "all" | "in_library" | "not_in_library" | "untracked"
    pub track_status: Option<String>, // "all" | "none" | "in_progress" | "planned" | "completed" | "on_hold" | "dropped"
    pub want_to_watch: Option<bool>,
    pub planned_priority: Option<String>, // "all" | "up_next" | "high" | "normal"
    pub is_favorite: Option<bool>,
    pub tier: Option<String>, // "all" | "favorite" | "loved" | "liked" | "mixed" | "disliked" | "unrated"
    pub sort_by: Option<String>, // "added_desc" | "year_desc" | "rating_desc" | "title_asc" | "last_watched_desc"
    pub language: Option<String>, // ISO 639-1 original language, or "all"
    pub country: Option<String>,  // ISO 3166-1 origin/production country, or "all"
    /// Include untracked reference rows (diary/list-only titles). The Library
    /// leaves these out unless a caller explicitly opts in, or asks for the
    /// "untracked" presence (file-backed rows only).
    pub include_untracked: Option<bool>,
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
    /// Original-language title, used to recognise re-titled films on import.
    #[serde(default)]
    pub original_title: Option<String>,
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

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct TorrentMatch {
    pub hash: String,
    pub tmdb_id: Option<i64>,
    #[serde(default)]
    pub imdb_id: Option<String>,
    pub media_type: String,
    pub title: String,
    pub year: Option<i32>,
    pub director: Option<String>,
    pub genres: Vec<String>,
    pub poster_local_path: Option<String>,
    pub rating: Option<f64>,
    pub runtime: Option<i32>,
    pub resolution: Option<String>,
    #[serde(default = "default_true")]
    pub is_media: bool,
    #[serde(default)]
    pub media_item_id: Option<i64>,
    #[serde(default)]
    pub files_checked: bool,
}

fn default_true() -> bool {
    true
}

fn default_track_status() -> String {
    "none".to_string()
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct WatchedEpisode {
    pub id: i64,
    pub media_item_id: i64,
    pub season_number: i32,
    pub episode_number: i32,
    pub episode_title: Option<String>,
    pub runtime: Option<i32>,
    pub watched_at: String,
}

/// Resume point and watch time of one playable (movie = season 0 / episode 0).
/// See docs/builtin-player-plan.md §1.8.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct PlaybackProgress {
    pub media_item_id: i64,
    pub season_number: i32,
    pub episode_number: i32,
    pub position_ms: i64,
    pub duration_ms: Option<i64>,
    pub watch_seconds: i64,
    pub finished_at: Option<String>,
    pub updated_at: String,
}

/// Library context for a playback source (from `openInPlayer` meta), carried
/// in the player snapshot so the player window knows which playable it is
/// tracking. `None` (or no `media_item_id`) means the source is not tracked.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Default)]
#[serde(rename_all = "camelCase")]
pub struct PlaybackMeta {
    pub media_item_id: Option<i64>,
    pub season: Option<i32>,
    pub episode: Option<i32>,
    pub file_id: Option<i64>,
    pub episode_title: Option<String>,
    pub runtime: Option<i32>,
    /// Local video file behind the playable when it differs from the loaded
    /// source (torrent streams): used for subtitle lookup and downloads.
    pub file_path: Option<String>,
    /// Download hash backing a stream (torrent hash or `direct-…`): lets the
    /// player show stream status and pause / resume the download.
    pub stream_hash: Option<String>,
    /// TMDB id / media type for streams without a library item (torrent /
    /// direct / discover streams): lets SubDL search run while streaming.
    pub tmdb_id: Option<i64>,
    pub media_type: Option<String>,
    /// Stream plays directly from the remote source and is not saved to the
    /// library / Downloads (e.g. encrypted HLS that cannot be downloaded
    /// natively). The player labels it "Remote stream — not saved".
    #[serde(default)]
    pub remote_only: bool,
}

/// One video screenshot taken in the built-in player (D6). `media_item_id`
/// links it to the title page's Screenshots tab; `None` when the loaded source
/// is not a tracked library title (the file is still saved on disk).
/// The `source_path` and playable fields (D8) let the Screenshots tab reopen
/// the exact video at `position_ms`; older rows have them empty / null.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ScreenshotRecord {
    pub id: i64,
    pub media_item_id: Option<i64>,
    pub file_path: String,
    /// Playback position when the screenshot was taken, in milliseconds.
    pub position_ms: i64,
    pub created_at: String,
    /// Local video file the capture came from; `None` when unknown, taken from
    /// a stream, or no longer on disk.
    pub source_path: Option<String>,
    pub season: Option<i32>,
    pub episode: Option<i32>,
    pub file_id: Option<i64>,
    pub episode_title: Option<String>,
    pub runtime: Option<i32>,
}

/// What the player needs before starting a playable: the stored row (if any)
/// and the position the session should start at (0 = start from the beginning).
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct PlaybackState {
    pub progress: Option<PlaybackProgress>,
    pub resume_position_ms: i64,
}

/// One episode of a show's TMDB episode list, used when a user-initiated
/// Completed ticks the episodes that are still missing.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct EpisodeSeed {
    pub season_number: i32,
    pub episode_number: i32,
    pub episode_title: Option<String>,
    pub runtime: Option<i32>,
}

/// An episode that a status change ticked watched (and that Undo removes).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct AddedEpisode {
    pub season_number: i32,
    pub episode_number: i32,
}

/// Result of a status change: what the title was before, what it is now and
/// which episodes (if any) the change ticked. `can_undo` is true only when a
/// user-initiated Completed actually added episode ticks.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct TrackStatusOutcome {
    pub previous_status: String,
    pub status: String,
    pub added_episodes: Vec<AddedEpisode>,
    pub can_undo: bool,
}

/// `save_entry` result: the saved entry id plus the title status outcome so
/// the composer can offer Undo after a Completed entry ticked episodes.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SaveEntryResult {
    pub entry_id: i64,
    pub outcome: TrackStatusOutcome,
}

/// Result of the player completing a playable. `newly_watched` is true only
/// when the tick/watch flag was added by this call; only then can it be undone.
/// `media_type` is `"movie"` or `"tv"`; `series_complete` is true when this
/// newly ticked TV episode finished the last unwatched episode of the show
/// (so the completion toast can offer "Log entry" for the title itself).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct PlaybackCompletionOutcome {
    pub newly_watched: bool,
    pub can_undo: bool,
    pub media_type: String,
    pub series_complete: bool,
}

/// A resumable paused bookmark on a title (newest activity wins), used by
/// cards and play buttons (plan 1.6 / 1.9).
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
pub struct PausedPlayable {
    pub season_number: i32,
    pub episode_number: i32,
    pub position_ms: i64,
    pub duration_ms: Option<i64>,
    pub file_path: Option<String>,
}

/// A paused bookmark card on the home shelf (Continue Watching or Continue
/// Rewatching). `season_number`/`episode_number` are 0/0 for a movie.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct ShelfCard {
    pub media_item_id: i64,
    pub media_type: String,
    pub title: String,
    pub year: Option<i32>,
    pub poster_local_path: Option<String>,
    pub backdrop_local_path: Option<String>,
    pub season_number: i32,
    pub episode_number: i32,
    pub episode_title: Option<String>,
    pub position_ms: i64,
    pub duration_ms: Option<i64>,
    pub updated_at: String,
    pub file_id: Option<i64>,
    pub file_path: Option<String>,
}

/// A Next Episode card on the home shelf: one Active show with no paused
/// bookmark (plan 1.4 / 1.6). `file_path` is None when the episode is not local.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct NextEpisodeCard {
    pub media_item_id: i64,
    pub media_type: String,
    pub title: String,
    pub year: Option<i32>,
    pub poster_local_path: Option<String>,
    pub backdrop_local_path: Option<String>,
    pub season_number: i32,
    pub episode_number: i32,
    pub episode_title: Option<String>,
    pub runtime: Option<i32>,
    pub file_id: Option<i64>,
    pub file_path: Option<String>,
}

/// Home shelf (plan 1.6): three computed sections, newest activity first,
/// at most 12 cards per section.
#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub struct HomeShelf {
    pub continue_watching: Vec<ShelfCard>,
    pub next_episode: Vec<NextEpisodeCard>,
    pub continue_rewatching: Vec<ShelfCard>,
}

/// An Active show that may get a Next Episode card once its TMDB episode
/// list has been resolved.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct ShelfShow {
    pub media_item_id: i64,
    pub tmdb_id: i64,
    pub title: String,
    pub year: Option<i32>,
    pub poster_local_path: Option<String>,
    pub backdrop_local_path: Option<String>,
    pub activity_at: String,
}

#[allow(dead_code)]
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct CustomList {
    pub id: i64,
    pub name: String,
    pub slug: String,
    pub description: Option<String>,
    pub list_mode: String, // "standard" | "ranked" | "tiered"
    pub default_view_mode: String, // "minimal" | "detailed" | "mini" | "notes"
    pub default_group_by: String, // "none" | "curator_tier" | "status" | "media_type" | "decade"
    pub created_at: String,
    pub updated_at: String,
}

#[allow(dead_code)]
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct CustomListItem {
    pub id: i64,
    pub list_id: i64,
    pub media_item_id: i64,
    pub notes: Option<String>,
    pub tier: Option<String>,
    pub sort_order: i32,
    pub added_at: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct EpisodeRefInput {
    pub episode_number: i32,
    pub episode_title: Option<String>,
    pub runtime: Option<i32>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Entry {
    pub id: i64,
    pub media_item_id: i64,
    pub status: Option<String>,
    pub logged_date: Option<String>,
    pub date_precision: Option<String>,
    pub is_rewatch: bool,
    pub tier: Option<String>,
    pub body: Option<String>,
    pub is_review: bool,
    pub has_spoilers: bool,
    pub tags: Vec<String>,
    pub entry_kind: String, // "log" | "note" | "review"
    pub created_at: String,
    pub updated_at: String,
    pub sync_dirty: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct IgnoredPathItem {
    pub file_path: String,
    pub file_name: String,
    pub title: Option<String>,
    pub created_at: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct DeleteMediaFilesResult {
    pub deleted_files: usize,
    pub failed: Vec<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct DiaryEntryItem {
    pub id: i64,
    pub media_item_id: i64,
    /// False when the title row has been removed from the library; the entry
    /// keeps its snapshot fields (title, type, year, poster) instead.
    pub media_exists: bool,
    pub media_type: String,
    pub title: String,
    pub year: Option<i32>,
    pub poster_local_path: Option<String>,
    pub status: Option<String>,
    pub logged_date: Option<String>,
    pub date_precision: Option<String>,
    pub is_rewatch: bool,
    pub tier: Option<String>,
    pub body: Option<String>,
    pub is_review: bool,
    pub has_spoilers: bool,
    pub tags: Vec<String>,
    pub entry_kind: String,
    pub created_at: String,
    pub updated_at: String,
}

/// Lightweight diary row used for time-based activity (Directors watched-year
/// filter, stats). Carries no body/poster payload.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct DiaryActivityRow {
    pub media_item_id: i64,
    pub logged_date: Option<String>,
    pub created_at: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SaveEntryInput {
    pub entry_id: Option<i64>,
    pub media_item_id: i64,
    pub status: Option<String>,
    pub logged_date: Option<String>,
    pub date_precision: Option<String>,
    pub is_rewatch: Option<bool>,
    pub tier: Option<String>,
    pub body: Option<String>,
    pub is_review: Option<bool>,
    pub has_spoilers: Option<bool>,
    pub tags: Option<Vec<String>>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct RewatchInfo {
    pub is_rewatch: bool,
    pub previous_count: i64,
    pub suggested_watch_number: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct DiaryQuery {
    pub media_type: Option<String>,
    pub entry_type: Option<String>, // "all" | "logs_only" | "reviews_only"
    pub tier: Option<String>,
    pub year: Option<i32>,
    pub month: Option<String>, // "YYYY-MM"
    pub rewatches_only: Option<bool>,
    pub search: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct DiaryMonthOption {
    pub key: String,   // "YYYY-MM"
    pub label: String, // "December 2026"
    pub count: usize,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct DiaryResponse {
    pub items: Vec<DiaryEntryItem>,
    pub available_years: Vec<i32>,
    pub available_months: Vec<DiaryMonthOption>,
    pub total_logs: usize,
    pub total_reviews: usize,
    pub total_rewatches: usize,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct EntriesQuery {
    pub media_type: Option<String>,
    pub entry_type: Option<String>, // "all" | "reviews_only" | "logs_only"
    pub status: Option<String>,
    pub tier: Option<String>,
    pub sort_by: Option<String>, // "newest" | "oldest"
    pub search: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ImportEpisodeInput {
    pub season_number: i32,
    pub episode_number: i32,
    pub episode_title: Option<String>,
    pub watched_at: Option<String>,
}

/// Text CSVs read from a Letterboxd export (zip, unpacked folder, or a single
/// CSV file). Keys are forward-slash relative paths such as `watched.csv` or
/// `lists/2015.csv`.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct LetterboxdExportFiles {
    pub source_name: String,
    pub files: BTreeMap<String, String>,
    pub ignored: Vec<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ImportDiaryEntryInput {
    pub media_item_id: i64,
    pub logged_date: Option<String>,
    pub date_precision: Option<String>,
    pub is_rewatch: Option<bool>,
    pub tier: Option<String>,
    pub body: Option<String>,
    pub is_review: Option<bool>,
    pub has_spoilers: Option<bool>,
    #[serde(default)]
    pub tags: Option<Vec<String>>,
}

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct ImportDiaryEntriesResult {
    pub inserted: usize,
    pub updated: usize,
    pub skipped: usize,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct TorrentItem {
    pub hash: String,
    pub name: String,
    pub size: i64,
    pub progress: f64,
    pub dlspeed: i64,
    pub upspeed: i64,
    pub eta: i64,
    pub state: String,
    pub num_seeds: i64,
    pub num_leechs: i64,
    pub save_path: String,
    pub content_path: String,
    pub added_on: i64,
    pub category: String,
    // Enriched TMDB/parsed fields
    pub title: String,
    pub year: Option<i32>,
    pub director: Option<String>,
    pub genres: Vec<String>,
    pub media_type: String,
    pub tmdb_id: Option<i64>,
    pub poster_local_path: Option<String>,
    pub rating: Option<f64>,
    pub runtime: Option<i32>,
    pub resolution: Option<String>,
    pub is_media: bool,
    pub media_item_id: Option<i64>,
    /// Source URL for direct downloads (`direct-…` hashes); `None` for torrents.
    /// Lets the UI match Akwam direct option rows to an active download.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub url: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct WantToDownloadItem {
    pub id: i64,
    pub tmdb_id: Option<i64>,
    #[serde(default)]
    pub imdb_id: Option<String>,
    #[serde(default)]
    pub external_key: Option<String>,
    pub media_type: String, // "movie" | "tv"
    pub title: String,
    pub year: Option<i32>,
    pub director: Option<String>,
    pub genres: Vec<String>,
    pub runtime: Option<i32>,
    pub poster_local_path: Option<String>,
    pub overview: Option<String>,
    pub preferred_quality: Option<String>,
    pub added_at: String,
    #[serde(default)]
    pub is_available: bool,
    #[serde(default)]
    pub available_at: Option<String>,
    #[serde(default)]
    pub notified_read: bool,
    #[serde(default)]
    pub notified_cleared: bool,
    #[serde(default)]
    pub last_seen_season: Option<i32>,
    #[serde(default)]
    pub last_seen_episode: Option<i32>,
    #[serde(default)]
    pub latest_release_label: Option<String>,
    #[serde(default)]
    pub original_language: Option<String>,
    #[serde(default)]
    pub origin_country: Vec<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct DiscoverItem {
    pub tmdb_id: i64,
    pub media_type: String, // "movie" | "tv"
    pub title: String,
    pub year: Option<i32>,
    pub director: Option<String>,
    pub genres: Vec<String>,
    pub runtime: Option<i32>,
    pub overview: Option<String>,
    pub poster_url: Option<String>,
    pub imdb_id: Option<String>,
    pub in_library_id: Option<i64>,
    pub on_disk: bool,
    pub track_status: Option<String>,
    pub want_to_watch: bool,
    pub planned_priority: Option<String>,
    pub tier: Option<String>,
    pub in_wishlist: bool,
    #[serde(default)]
    pub poster_local_path: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct DiscoverResponse {
    pub items: Vec<DiscoverItem>,
    pub page: u32,
    pub total_pages: u32,
    pub total_results: u32,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct TmdbPersonSearchItem {
    pub tmdb_id: i64,
    pub name: String,
    pub department: Option<String>,
    pub profile_url: Option<String>,
    pub known_for: Vec<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct TmdbPeopleResponse {
    pub items: Vec<TmdbPersonSearchItem>,
    pub page: u32,
    pub total_pages: u32,
    pub total_results: u32,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct UnifiedTorrentOption {
    pub title: String,
    pub quality: String,
    pub torrent_type: String,
    pub size: String,
    pub seeds: i64,
    pub peers: i64,
    pub magnet: String,
    pub torrent_url: Option<String>,
    pub hash: String,
    pub season: Option<i32>,
    pub episode: Option<i32>,
    pub source: String, // "yts" | "eztv" | "qbt" | "torznab" | "apibay" | "stremio"
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub direct_url: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub headers: Option<std::collections::HashMap<String, String>>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct TmdbTvSeason {
    pub season_number: i32,
    pub name: String,
    pub episode_count: i32,
    pub air_date: Option<String>,
    pub poster_url: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct TmdbTvEpisode {
    pub season_number: i32,
    pub episode_number: i32,
    pub name: String,
    pub overview: Option<String>,
    pub air_date: Option<String>,
    pub runtime: Option<i32>,
    pub still_url: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SubtitleOption {
    pub id: String,
    pub source: String, // "subdl"
    pub language: String,
    pub release_name: String,
    pub rating: i32,
    pub download_url: String,
    pub is_hi: bool,
    pub match_score: i32,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct TmdbPersonProfile {
    /// TMDB person id when TMDB data was fetched, otherwise 0.
    pub id: i64,
    #[serde(default)]
    pub person_id: Option<i64>,
    #[serde(default)]
    pub tmdb_person_id: Option<i64>,
    #[serde(default)]
    pub photo_local_path: Option<String>,
    pub name: String,
    pub department: Option<String>,
    pub biography: Option<String>,
    pub birthday: Option<String>,
    pub place_of_birth: Option<String>,
    pub profile_url: Option<String>,
    pub filmography: Vec<DiscoverItem>,
    pub directed_keys: Vec<String>,
    pub acted_keys: Vec<String>,
}

/// A local library title credited to a person, used to merge local titles into
/// a TMDB filmography (M2). Internal only; not serialized.
#[derive(Debug, Clone)]
pub struct PersonLocalTitle {
    pub key: String,
    pub item: DiscoverItem,
    pub directed: bool,
    pub acted: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct StreamSession {
    pub hash: String,
    pub stream_url: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct StreamBufferStatus {
    pub ready: bool,
    pub state: String,
    /// Buffer fill toward the amount needed to start streaming (caps at 100).
    pub progress_pct: f64,
    /// Overall progress of the download itself (0–100), independent of the buffer target.
    #[serde(default)]
    pub download_pct: f64,
    pub downloaded_bytes: u64,
    pub target_buffer_bytes: u64,
    pub download_speed: u64,
    pub file_path: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub error_message: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct TmdbTitleDetail {
    pub title: String,
    #[serde(default)]
    pub original_title: Option<String>,
    pub year: Option<i32>,
    pub overview: Option<String>,
    pub rating: Option<f64>,
    pub runtime: Option<i32>,
    pub director: Option<String>,
    pub genres: Vec<String>,
    pub cast_members: Vec<String>,
    pub poster_url: Option<String>,
    pub backdrop_url: Option<String>,
}

/// Best embeddable YouTube trailer picked from TMDB's videos list.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct TitleTrailer {
    pub youtube_id: String,
    pub name: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct TagSummary {
    pub name: String,
    pub count: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct CustomListSummary {
    pub id: i64,
    pub name: String,
    pub slug: String,
    pub description: Option<String>,
    pub tags: Vec<String>,
    pub list_mode: String, // "standard" | "ranked"
    pub list_type: String, // "media" | "person"
    pub default_view_mode: String,
    pub default_group_by: String,
    pub item_count: i64,
    pub preview_posters: Vec<Option<String>>,
    pub created_at: String,
    pub updated_at: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct CustomListItemView {
    pub id: i64,
    pub list_id: i64,
    pub media_item_id: i64,
    pub notes: Option<String>,
    pub tier: Option<String>,
    pub sort_order: i64,
    pub added_at: String,
    pub media: MediaItem,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct CustomListPersonView {
    pub id: i64,
    pub list_id: i64,
    pub tmdb_person_id: Option<i64>,
    pub name: String,
    pub department: Option<String>,
    pub known_for: Option<String>,
    pub profile_url: Option<String>,
    pub notes: Option<String>,
    pub tier: Option<String>,
    pub sort_order: i64,
    pub added_at: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct CustomListDetail {
    pub list: CustomListSummary,
    pub items: Vec<CustomListItemView>,
    pub people: Vec<CustomListPersonView>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ListMembershipInfo {
    pub list_id: i64,
    pub name: String,
    pub list_mode: String,
    pub list_type: String,
    pub item_count: i64,
    pub included_count: usize,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ListPersonInput {
    pub tmdb_person_id: Option<i64>,
    pub name: String,
    pub department: Option<String>,
    pub known_for: Option<String>,
    pub profile_url: Option<String>,
    pub notes: Option<String>,
    pub tier: Option<String>,
    pub sort_order: Option<i64>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct StatCountItem {
    pub label: String,
    pub count: i64,
}

/// A ranked genre/director row plus the top-rated title behind it, used for
/// highlight cards (cover, year, rating). `top_*` fields are `None` when no
/// title in the current scope qualifies.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct StatTopItem {
    pub label: String,
    pub count: i64,
    pub top_media_id: Option<i64>,
    pub top_title: Option<String>,
    pub top_year: Option<i32>,
    pub top_tier: Option<String>,
    pub top_poster_local_path: Option<String>,
    pub top_backdrop_local_path: Option<String>,
}

/// A title rendered as a mini poster card (Top titles on the Stats page).
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct StatTitleItem {
    pub media_id: i64,
    pub title: String,
    pub year: Option<i32>,
    pub tier: Option<String>,
    pub poster_local_path: Option<String>,
    pub backdrop_local_path: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct StatsActivityBucket {
    pub period: String,
    pub count: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct LibraryStats {
    pub total_tracked: i64,
    pub movies_count: i64,
    pub tv_count: i64,
    pub on_disk_count: i64,
    pub off_disk_count: i64,
    pub completed_count: i64,
    pub in_progress_count: i64,
    pub planned_count: i64,
    pub planned_up_next: i64,
    pub planned_high: i64,
    pub planned_normal: i64,
    pub on_hold_count: i64,
    pub dropped_count: i64,
    pub total_watch_minutes: i64,
    pub episodes_watched: i64,
    pub entries_count: i64,
    pub reviews_count: i64,
    pub rewatches_count: i64,
    pub tier_favorite: i64,
    pub tier_loved: i64,
    pub tier_liked: i64,
    pub tier_mixed: i64,
    pub tier_disliked: i64,
    pub tier_unrated: i64,
    pub top_genres: Vec<StatTopItem>,
    pub top_directors: Vec<StatTopItem>,
    pub decades: Vec<StatTopItem>,
    pub top_titles: Vec<StatTitleItem>,
    pub activity: Vec<StatsActivityBucket>,
    pub available_years: Vec<i32>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ListMediaInput {
    pub media_item_id: Option<i64>,
    pub tmdb_id: Option<i64>,
    pub media_type: Option<String>,
    pub title: Option<String>,
    pub year: Option<i32>,
    pub overview: Option<String>,
    pub notes: Option<String>,
    pub tier: Option<String>,
    pub sort_order: Option<i64>,
}
