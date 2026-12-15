export interface AppSettings {
  tmdb_api_key: string;
  player_path: string;
  auto_apply_folder_posters: boolean;
  gemini_api_key: string;
  gemini_model: string;
}

export interface AiChatMessage {
  role: "user" | "model";
  text: string;
}

export interface AiChatResponse {
  reply: string;
  recommended_ids: number[];
}

export interface WatchedFolder {
  id: number;
  path: string;
  media_hint: "auto" | "movie" | "tv";
  created_at: string;
}

export type Mood = "uncategorized" | "light" | "heavy" | "intense" | "curious";

export interface MediaItem {
  id: number;
  tmdb_id: number | null;
  media_type: "movie" | "tv";
  title: string;
  original_title: string | null;
  year: number | null;
  overview: string | null;
  director: string | null;
  genres: string[];
  keywords: string[];
  cast_members: string[];
  rating: number | null;
  runtime: number | null;
  poster_local_path: string | null;
  backdrop_local_path: string | null;
  watch_status: "untracked" | "to_watch" | "watching" | "watched" | "rewatch";
  mood: Mood;
  mood_locked: boolean;
  last_watched_at: string | null;
  added_at: string;
  resolution: string | null;
  has_subtitles: boolean;
  file_count: number;
  watched_episodes: number;
  total_episodes: number;
  next_episode_label: string | null;
  next_episode_file_path: string | null;
  next_episode_id: number | null;
  primary_file_path: string | null;
}

export interface MediaFile {
  id: number;
  media_item_id: number;
  folder_id: number | null;
  file_path: string;
  file_name: string;
  file_size: number;
  season: number | null;
  episode: number | null;
  episode_title: string | null;
  resolution: string | null;
  duration_secs: number | null;
  has_subtitles: boolean;
  watched: boolean;
  last_watched_at: string | null;
  added_at: string;
}

export interface MediaDetail {
  item: MediaItem;
  files: MediaFile[];
}

export interface FilterOptions {
  genres: string[];
  directors: string[];
  years: number[];
  resolutions: string[];
}

export interface MediaQuery {
  media_type?: string;
  search?: string;
  genre?: string;
  genres?: string[];
  director?: string;
  year?: number;
  decade?: number;
  watch_status?: string;
  mood?: string;
  resolution?: string;
  folder_id?: number;
  sort_by?: string;
}

export interface ScanResult {
  files_found: number;
  new_files: number;
  removed_files: number;
  tmdb_matched: number;
}

export interface AutoCategorizeResult {
  categorized: number;
  remaining: number;
}

export interface AiMoodSuggestion {
  id: number;
  title: string;
  year: number | null;
  poster_local_path: string | null;
  current_mood: Mood;
  suggested_mood: Mood;
  reason: string;
  source: "knowledge" | "metadata";
}

export interface MoodUpdateItem {
  media_id: number;
  mood: Mood;
}

export interface DetectedPlayer {
  name: string;
  path: string;
}

export interface ScanProgress {
  stage: "scanning" | "matching" | "applying_posters" | "done" | "error";
  message: string;
  current: number;
  total: number;
}

export interface TmdbSearchCandidate {
  tmdb_id: number;
  media_type: "movie" | "tv";
  title: string;
  year: number | null;
  overview: string | null;
  poster_url: string | null;
}

export interface TmdbPosterOption {
  file_path: string;
  preview_url: string;
  language: string | null;
}
