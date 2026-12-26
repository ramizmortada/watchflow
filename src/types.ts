export interface StremioAddonConfig {
  id: string;
  name: string;
  manifest_url: string;
  enabled: boolean;
}

export interface AppSettings {
  tmdb_api_key: string;
  use_custom_tmdb_key: boolean;
  player_path: string;
  /** "builtin" = Watchflow's own player window; "external" = player_path / detected player / system default. */
  player_mode: "builtin" | "external";
  auto_apply_folder_posters: boolean;
  gemini_api_key: string;
  gemini_model: string;
  torrent_engine: "builtin" | "qbittorrent";
  default_download_dir: string;
  dl_speed_limit_kbps: number;
  ul_speed_limit_kbps: number;
  speed_profile: "low" | "medium" | "high";
  speed_low_dl_kbps: number;
  speed_low_ul_kbps: number;
  speed_medium_dl_kbps: number;
  speed_medium_ul_kbps: number;
  speed_high_dl_kbps: number;
  speed_high_ul_kbps: number;
  close_to_tray: boolean;
  torznab_url: string;
  torznab_api_key: string;
  qbt_url: string;
  qbt_username: string;
  qbt_password: string;
  subtitle_language: string;
  auto_download_subtitles: boolean;
  subtitle_download_mode: "both" | "fallback";
  /** Built-in player subtitle style (C5). Colours are `#rrggbb`. */
  subtitle_font: string;
  subtitle_font_size: number;
  subtitle_color: string;
  subtitle_outline_size: number;
  subtitle_outline_color: string;
  subtitle_background_color: string;
  /** Background box opacity, 0–100 %. */
  subtitle_background_opacity: number;
  /** mpv `sub-pos`: 0 = top, 100 = bottom. */
  subtitle_position: number;
  subtitle_bold: boolean;
  subtitle_italic: boolean;
  /** mpv `sub-ass-override` for ASS/SSA tracks. */
  subtitle_ass_override: "no" | "scale" | "force" | "strip";
  subdl_api_key: string;
  notification_quality: "any" | "720p+" | "1080p+" | "1080p" | "2160p" | "720p";
  show_mood_filter?: boolean;
  auto_notify_up_next?: boolean;
  stremio_addons?: StremioAddonConfig[];
  /** Built-in player shortcut overrides (D1): action id → binding, e.g. { "cycle-subtitles": "KeyX" }. */
  player_shortcuts?: Record<string, string>;
  /** Built-in player mouse & wheel bindings (E1): gesture id → action id, e.g. { "left": "play-pause" }. */
  player_mouse_buttons?: Record<string, string>;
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

export type TrackStatus =
  | "none"
  | "in_progress"
  | "planned"
  | "completed"
  | "on_hold"
  | "dropped";

export type PlannedPriority = "up_next" | "high" | "normal";

export type Tier = "favorite" | "loved" | "liked" | "mixed" | "disliked";

export interface WatchedEpisode {
  id: number;
  media_item_id: number;
  season_number: number;
  episode_number: number;
  episode_title: string | null;
  runtime: number | null;
  watched_at: string;
}

/** An episode ticked by a status change (removed again by Undo). */
export interface AddedEpisode {
  season_number: number;
  episode_number: number;
}

/** Result of a status change: what changed and whether Undo is offered. */
export interface TrackStatusOutcome {
  previous_status: TrackStatus;
  status: TrackStatus;
  added_episodes: AddedEpisode[];
  can_undo: boolean;
}

export interface SaveEntryResult {
  entry_id: number;
  outcome: TrackStatusOutcome;
}

/** Result of the player completing a playable (only newly ticked items undo). */
export interface PlaybackCompletionOutcome {
  newly_watched: boolean;
  can_undo: boolean;
  /** `"movie"` or `"tv"`. */
  media_type: string;
  /** True when this newly ticked TV episode finished the last unwatched episode. */
  series_complete: boolean;
}

/** Resume point and watch time of one playable (movie = season 0 / episode 0). */
export interface PlaybackProgress {
  media_item_id: number;
  season_number: number;
  episode_number: number;
  position_ms: number;
  duration_ms: number | null;
  watch_seconds: number;
  finished_at: string | null;
  updated_at: string;
}

/** Stored resume point plus the position the player should start at. */
export interface PlaybackState {
  progress: PlaybackProgress | null;
  resume_position_ms: number;
}

/** One video screenshot captured in the built-in player (D6). */
export interface Screenshot {
  id: number;
  /** Library title the capture belongs to; null for untracked files / streams. */
  mediaItemId: number | null;
  filePath: string;
  /** Playback position when the screenshot was taken, in milliseconds. */
  positionMs: number;
  createdAt: string;
  /**
   * Local video file the capture came from (D8); null when unknown, taken from
   * a stream, or the file is no longer on disk.
   */
  sourcePath: string | null;
  /** Playable context when the capture was taken (D8); lets the title page
   *  reopen the video at `positionMs`. Null on older rows. */
  season: number | null;
  episode: number | null;
  fileId: number | null;
  episodeTitle: string | null;
  runtime: number | null;
}

/** Outcome of deleting screenshots from the title page's Screenshots tab (D8). */
export interface DeleteScreenshotsResult {
  /** Rows removed (their PNG files were deleted or already gone). */
  deleted: number;
  /** PNGs that could not be deleted (e.g. locked); those stay listed. */
  failed: number;
}

/** Newest resumable paused bookmark of a title, with the file it resumes. */
export interface PausedPlayable {
  season_number: number;
  episode_number: number;
  position_ms: number;
  duration_ms: number | null;
  file_path: string | null;
}

/** A paused bookmark card on the home shelf (Continue Watching / Rewatching). */
export interface ShelfCard {
  media_item_id: number;
  media_type: "movie" | "tv";
  title: string;
  year: number | null;
  poster_local_path: string | null;
  backdrop_local_path: string | null;
  season_number: number;
  episode_number: number;
  episode_title: string | null;
  position_ms: number;
  duration_ms: number | null;
  updated_at: string;
  file_id: number | null;
  file_path: string | null;
}

/** A Next Episode card on the home shelf (one Active show, no paused card). */
export interface NextEpisodeCard {
  media_item_id: number;
  media_type: "movie" | "tv";
  title: string;
  year: number | null;
  poster_local_path: string | null;
  backdrop_local_path: string | null;
  season_number: number;
  episode_number: number;
  episode_title: string | null;
  runtime: number | null;
  file_id: number | null;
  file_path: string | null;
}

/** Home shelf: paused cards split by title status plus Next Episode cards. */
export interface HomeShelf {
  continue_watching: ShelfCard[];
  next_episode: NextEpisodeCard[];
  continue_rewatching: ShelfCard[];
}

export type ListMode = "standard" | "ranked";
export type ListType = "media" | "person";
export type ListViewMode = "minimal" | "detailed" | "mini" | "notes";
export type ListGroupBy = "none" | "curator_tier" | "status" | "media_type" | "decade" | "department";

export interface TagSummary {
  name: string;
  count: number;
}

export interface CustomList {
  id: number;
  name: string;
  slug: string;
  description: string | null;
  tags: string[];
  list_mode: ListMode;
  list_type: ListType;
  default_view_mode: ListViewMode;
  default_group_by: ListGroupBy;
  created_at: string;
  updated_at: string;
}

export interface CustomListSummary extends CustomList {
  item_count: number;
  preview_posters: Array<string | null>;
}

export interface CustomListItem {
  id: number;
  list_id: number;
  media_item_id: number;
  notes: string | null;
  tier: Tier | null;
  sort_order: number;
  added_at: string;
}

export interface CustomListItemView extends CustomListItem {
  media: MediaItem;
}

export interface CustomListPersonView {
  id: number;
  list_id: number;
  tmdb_person_id: number | null;
  name: string;
  department: string | null;
  known_for: string | null;
  profile_url: string | null;
  notes: string | null;
  tier: Tier | null;
  sort_order: number;
  added_at: string;
}

export interface CustomListDetail {
  list: CustomListSummary;
  items: CustomListItemView[];
  people: CustomListPersonView[];
}

export interface ListMembershipInfo {
  list_id: number;
  name: string;
  list_mode: ListMode;
  list_type: ListType;
  item_count: number;
  included_count: number;
}

export interface ListMediaInput {
  media_item_id?: number | null;
  tmdb_id?: number | null;
  media_type?: "movie" | "tv" | null;
  title?: string | null;
  year?: number | null;
  overview?: string | null;
  notes?: string | null;
  tier?: Tier | null;
  sort_order?: number | null;
}

export interface ListPersonInput {
  tmdb_person_id?: number | null;
  name: string;
  department?: string | null;
  known_for?: string | null;
  profile_url?: string | null;
  notes?: string | null;
  tier?: Tier | null;
  sort_order?: number | null;
}

export interface StatCountItem {
  label: string;
  count: number;
}

/** Ranked genre/director row plus the top-rated title behind it. */
export interface StatTopItem extends StatCountItem {
  top_media_id: number | null;
  top_title: string | null;
  top_year: number | null;
  top_tier: Tier | null;
  top_poster_local_path: string | null;
  top_backdrop_local_path: string | null;
}

/** A title rendered as a mini poster card (Top titles on Stats). */
export interface StatTitleItem {
  media_id: number;
  title: string;
  year: number | null;
  tier: Tier | null;
  poster_local_path: string | null;
  backdrop_local_path: string | null;
}

export interface StatsActivityBucket {
  period: string;
  count: number;
}

export interface LibraryStats {
  total_tracked: number;
  movies_count: number;
  tv_count: number;
  on_disk_count: number;
  off_disk_count: number;
  completed_count: number;
  in_progress_count: number;
  planned_count: number;
  planned_up_next: number;
  planned_high: number;
  planned_normal: number;
  on_hold_count: number;
  dropped_count: number;
  total_watch_minutes: number;
  episodes_watched: number;
  entries_count: number;
  reviews_count: number;
  rewatches_count: number;
  tier_favorite: number;
  tier_loved: number;
  tier_liked: number;
  tier_mixed: number;
  tier_disliked: number;
  tier_unrated: number;
  top_genres: StatTopItem[];
  top_directors: StatTopItem[];
  decades: StatTopItem[];
  top_titles: StatTitleItem[];
  activity: StatsActivityBucket[];
  available_years: number[];
}

export type EntryKind = "log" | "note" | "review";
export type DatePrecision = "day" | "month" | "year";

export interface Entry {
  id: number;
  media_item_id: number;
  status: TrackStatus | null;
  logged_date: string | null;
  date_precision: DatePrecision | null;
  is_rewatch: boolean;
  tier: Tier | null;
  body: string | null;
  is_review: boolean;
  has_spoilers: boolean;
  tags: string[];
  entry_kind: EntryKind;
  created_at: string;
  updated_at: string;
  sync_dirty: boolean;
}

export interface IgnoredPathItem {
  file_path: string;
  file_name: string;
  title: string | null;
  created_at: string;
}

export interface DeleteMediaFilesResult {
  deleted_files: number;
  failed: string[];
}

export interface DiaryEntryItem {
  id: number;
  media_item_id: number;
  /** False when the title was removed from the library; snapshot fields remain. */
  media_exists: boolean;
  media_type: "movie" | "tv";
  title: string;
  year: number | null;
  poster_local_path: string | null;
  status: TrackStatus | null;
  logged_date: string | null;
  date_precision: DatePrecision | null;
  is_rewatch: boolean;
  tier: Tier | null;
  body: string | null;
  is_review: boolean;
  has_spoilers: boolean;
  tags: string[];
  entry_kind: EntryKind;
  created_at: string;
  updated_at: string;
}

/** Lightweight diary row for time-based activity (no body/poster payload). */
export interface DiaryActivityRow {
  media_item_id: number;
  logged_date: string | null;
  created_at: string;
}

export interface SaveEntryInput {
  entry_id?: number | null;
  media_item_id: number;
  status?: TrackStatus | null;
  logged_date?: string | null;
  date_precision?: DatePrecision | null;
  is_rewatch?: boolean;
  tier?: Tier | null;
  body?: string | null;
  is_review?: boolean;
  has_spoilers?: boolean;
  tags?: string[];
}

/** Text CSVs returned by `read_letterboxd_export` (keys like `watched.csv`, `lists/2015.csv`). */
export interface LetterboxdExportFiles {
  source_name: string;
  files: Record<string, string>;
  ignored: string[];
}

export interface ImportDiaryEntryInput {
  media_item_id: number;
  logged_date?: string | null;
  date_precision?: DatePrecision | null;
  is_rewatch?: boolean;
  tier?: Tier | null;
  body?: string | null;
  is_review?: boolean;
  has_spoilers?: boolean;
  tags?: string[];
}

export interface ImportDiaryEntriesResult {
  inserted: number;
  updated: number;
  skipped: number;
}

export interface RewatchInfo {
  is_rewatch: boolean;
  previous_count: number;
  suggested_watch_number: number;
}

export interface DiaryQuery {
  media_type?: "all" | "movie" | "tv";
  entry_type?: "all" | "logs_only" | "reviews_only";
  tier?: "all" | Tier | "unrated";
  year?: number;
  month?: string;
  rewatches_only?: boolean;
  search?: string;
}

export interface DiaryMonthOption {
  key: string;
  label: string;
  count: number;
}

export interface DiaryResponse {
  items: DiaryEntryItem[];
  available_years: number[];
  available_months: DiaryMonthOption[];
  total_logs: number;
  total_reviews: number;
  total_rewatches: number;
}

export interface EntriesQuery {
  media_type?: "all" | "movie" | "tv";
  entry_type?: "all" | "reviews_only" | "logs_only";
  status?: string;
  tier?: "all" | Tier | "unrated";
  sort_by?: "newest" | "oldest";
  search?: string;
}

export interface MetaCandidate {
  imdb_id: string | null;
  tmdb_id: number | null;
  media_type: "movie" | "tv";
  title: string;
  year: number | null;
  overview: string | null;
  poster_url: string | null;
  genres: string[];
  rating: number | null;
  source: string;
}

export interface MetaEpisodeInfo {
  season_number: number;
  episode_number: number;
  name: string;
  overview: string | null;
  air_date: string | null;
  still_url: string | null;
  runtime: number | null;
}

export interface MetaSeasonInfo {
  season_number: number;
  name: string;
  episode_count: number;
  episodes: MetaEpisodeInfo[];
}

export interface MetaTitleDetail {
  imdb_id: string | null;
  tmdb_id: number | null;
  media_type: "movie" | "tv";
  title: string;
  original_title: string | null;
  year: number | null;
  overview: string | null;
  director: string | null;
  genres: string[];
  cast_members: string[];
  rating: number | null;
  runtime: number | null;
  poster_url: string | null;
  backdrop_url: string | null;
  total_seasons: number | null;
  total_episodes: number | null;
  seasons: MetaSeasonInfo[];
  source: string;
}

export interface MediaItem {
  id: number;
  tmdb_id: number | null;
  imdb_id?: string | null;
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
  external_id?: string | null;
  track_status?: TrackStatus;
  want_to_watch?: boolean;
  planned_priority?: PlannedPriority | null;
  is_favorite?: boolean;
  tier?: Tier | null;
  total_seasons?: number | null;
  total_episodes_meta?: number | null;
  last_watched_season?: number | null;
  last_watched_episode?: number | null;
  completed_at?: string | null;
  updated_at?: string | null;
  sync_dirty?: boolean;
  synced_at?: string | null;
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
  original_language?: string | null;
  origin_country?: string[];
  /** Newest resumable paused bookmark of this title, if any. */
  paused?: PausedPlayable | null;
  /** "auto" (metadata from providers) or "manual" (user-edited / custom title). */
  metadata_source?: "auto" | "manual";
  /** "Where to watch" link (often the page the details were fetched from). */
  watch_url?: string | null;
  /** Letterboxd film page link from the import (separate from "Where to watch"). */
  letterboxd_url?: string | null;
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
  credits?: MediaCredit[];
}

export interface Person {
  id: number;
  uid?: string;
  name: string;
  tmdb_person_id: number | null;
  biography: string | null;
  photo_local_path: string | null;
  origin?: string;
  created_at: string;
  updated_at: string;
}

/** A local director/creator with no TMDB link, offered after import. */
export interface UnlinkedDirector {
  person_id: number;
  name: string;
  film_count: number;
}

export interface PersonSummary {
  id: number;
  uid?: string;
  name: string;
  tmdb_person_id: number | null;
  photo_local_path: string | null;
  origin?: string;
  title_count?: number;
}

export interface MediaCredit {
  id: number;
  media_id: number;
  person_id: number;
  person_name: string;
  tmdb_person_id: number | null;
  photo_local_path: string | null;
  credit_type: "cast" | "crew";
  department: string;
  job: string;
  character: string | null;
  position: number;
}

export interface CreditInput {
  person_id?: number | null;
  tmdb_person_id?: number | null;
  /** Clear the person's TMDB link on save (applies with person_id). */
  unlink_tmdb?: boolean;
  name?: string | null;
  credit_type: "cast" | "crew";
  department?: string;
  job: string;
  character?: string | null;
  position?: number | null;
}

export interface CreateCustomTitleInput {
  title: string;
  media_type: "movie" | "tv";
  year?: number | null;
  overview?: string | null;
  runtime?: number | null;
  genres?: string[];
  credits?: CreditInput[];
  watch_url?: string | null;
  /** Letterboxd film page link (kept separate from "Where to watch"). */
  letterboxd_url?: string | null;
}

/** A non-TMDB import saved as a local custom title (watch link stays empty). */
export interface ImportCustomTitleInput {
  title: string;
  media_type: "movie" | "tv";
  year?: number | null;
  overview?: string | null;
  runtime?: number | null;
  genres?: string[];
  credits?: CreditInput[];
  /** External id used by older imports (e.g. `letterboxd:...`) to upgrade in place. */
  legacy_external_id?: string | null;
  /** Letterboxd film page link from the export (never used as where-to-watch). */
  letterboxd_url?: string | null;
}

export interface ImportCustomTitleOutcome {
  media_id: number;
  /** False when an existing custom title was kept as-is. */
  applied: boolean;
}

export interface UpdateMediaDetailsInput {
  title: string;
  original_title?: string | null;
  year?: number | null;
  overview?: string | null;
  runtime?: number | null;
  genres?: string[];
  credits?: CreditInput[];
  watch_url?: string | null;
  /** Letterboxd film page link (kept separate from "Where to watch"). */
  letterboxd_url?: string | null;
}

export interface DuplicateTitleMatch {
  id: number;
  title: string;
  media_type: "movie" | "tv";
  year: number | null;
  metadata_source: "auto" | "manual";
}

/** Metadata preview read from a public web page; never persisted. */
export interface UrlMetadata {
  title: string | null;
  description: string | null;
  poster_url: string | null;
  release_date: string | null;
  runtime: number | null;
  author_name: string | null;
  directors: string[];
  cast: string[];
  genres: string[];
  /** TMDB movie id linked from the page (Letterboxd film pages carry one). */
  tmdb_id?: number | null;
  source: string;
}

export interface PersonLibraryTitle {
  media_id: number;
  credit_type: "cast" | "crew";
  department: string;
  job: string;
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
  library_presence?: "all" | "in_library" | "not_in_library" | "untracked";
  /** "revisit" is a derived status (completed + want_to_watch). */
  track_status?: "all" | TrackStatus | "revisit";
  want_to_watch?: boolean;
  planned_priority?: "all" | PlannedPriority;
  is_favorite?: boolean;
  tier?: "all" | Tier | "unrated";
  sort_by?: string;
  language?: string;
  country?: string;
  /** Include untracked reference rows (diary/list-only titles). */
  include_untracked?: boolean;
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
  original_title?: string | null;
  year: number | null;
  overview: string | null;
  poster_url: string | null;
}

export interface TmdbPosterOption {
  file_path: string;
  preview_url: string;
  language: string | null;
}

export interface TorrentItem {
  hash: string;
  name: string;
  size: number;
  progress: number;
  dlspeed: number;
  upspeed: number;
  eta: number;
  state: string;
  num_seeds: number;
  num_leechs: number;
  save_path: string;
  content_path: string;
  added_on: number;
  category: string;
  title: string;
  year: number | null;
  director: string | null;
  genres: string[];
  media_type: "movie" | "tv" | "game" | "program" | "other";
  tmdb_id: number | null;
  poster_local_path: string | null;
  rating: number | null;
  runtime: number | null;
  resolution: string | null;
  is_media: boolean;
  media_item_id: number | null;
  /** Source URL for direct downloads (`direct-…` hashes); absent for torrents. */
  url?: string | null;
}

export interface TorrentFilePreview {
  path: string;
  size: number;
}

export interface TorrentMetadataPreview {
  name: string;
  total_size: number;
  files: TorrentFilePreview[];
}

export interface WantToDownloadItem {
  id: number;
  tmdb_id: number | null;
  imdb_id?: string | null;
  external_key?: string | null;
  media_type: "movie" | "tv";
  title: string;
  year: number | null;
  director: string | null;
  genres: string[];
  runtime: number | null;
  poster_local_path: string | null;
  overview: string | null;
  preferred_quality: string | null;
  added_at: string;
  is_available: boolean;
  available_at: string | null;
  notified_read: boolean;
  notified_cleared: boolean;
  last_seen_season: number | null;
  last_seen_episode: number | null;
  latest_release_label: string | null;
  original_language?: string | null;
  origin_country?: string[];
}

export interface DiscoverItem {
  tmdb_id: number;
  media_type: "movie" | "tv";
  title: string;
  year: number | null;
  director: string | null;
  genres: string[];
  runtime: number | null;
  overview: string | null;
  poster_url: string | null;
  imdb_id: string | null;
  in_library_id: number | null;
  on_disk?: boolean;
  track_status?: TrackStatus | null;
  want_to_watch?: boolean;
  planned_priority?: PlannedPriority | null;
  tier?: Tier | null;
  in_wishlist: boolean;
  poster_local_path?: string | null;
}

export interface DiscoverResponse {
  items: DiscoverItem[];
  page: number;
  total_pages: number;
  total_results: number;
}

export interface TmdbPersonSearchItem {
  tmdb_id: number;
  name: string;
  department: string | null;
  profile_url: string | null;
  known_for: string[];
}

export interface TmdbPeopleResponse {
  items: TmdbPersonSearchItem[];
  page: number;
  total_pages: number;
  total_results: number;
}

export interface UnifiedTorrentOption {
  title: string;
  quality: string;
  torrent_type: string;
  size: string;
  seeds: number;
  peers: number;
  magnet: string;
  torrent_url: string | null;
  hash: string;
  season: number | null;
  episode: number | null;
  source: string;
  direct_url?: string | null;
  headers?: Record<string, string> | null;
}

export interface TmdbTvSeason {
  season_number: number;
  name: string;
  episode_count: number;
  air_date: string | null;
  poster_url: string | null;
}

export interface TmdbTvEpisode {
  season_number: number;
  episode_number: number;
  name: string;
  overview: string | null;
  air_date: string | null;
  runtime: number | null;
  still_url: string | null;
}

export interface SubtitleOption {
  id: string;
  source: "subdl";
  language: string;
  release_name: string;
  rating: number;
  download_url: string;
  is_hi: boolean;
  match_score: number;
}

export interface TmdbPersonProfile {
  id: number;
  person_id?: number | null;
  tmdb_person_id?: number | null;
  photo_local_path?: string | null;
  name: string;
  department: string | null;
  biography: string | null;
  birthday: string | null;
  place_of_birth: string | null;
  profile_url: string | null;
  filmography: DiscoverItem[];
  directed_keys: string[];
  acted_keys: string[];
}

export interface DiscoverDetailTarget {
  tmdbId: number;
  imdbId?: string | null;
  mediaType: "movie" | "tv";
  title: string;
  year: number | null;
  posterSrc: string | null;
  overview: string | null;
  director?: string | null;
  genres?: string[];
  runtime?: number | null;
  inLibraryId?: number | null;
}

export interface StreamSession {
  hash: string;
  stream_url: string;
}

export interface StreamBufferStatus {
  ready: boolean;
  state: string;
  /** Buffer fill toward the amount needed to start streaming (caps at 100). */
  progress_pct: number;
  /** Overall progress of the download itself (0–100). */
  download_pct?: number;
  downloaded_bytes: number;
  target_buffer_bytes: number;
  download_speed: number;
  file_path: string | null;
  error_message?: string | null;
}

export interface TmdbTitleDetail {
  title: string;
  original_title?: string | null;
  year: number | null;
  overview: string | null;
  rating: number | null;
  runtime: number | null;
  director: string | null;
  genres: string[];
  cast_members: string[];
  poster_url: string | null;
  backdrop_url: string | null;
}

/** Best embeddable YouTube trailer picked from TMDB's videos list. */
export interface TitleTrailer {
  youtube_id: string;
  name: string;
}

export interface ProfileInfo {
  id: string;
  name: string;
  created_at: string;
}

export interface ProfilesManifest {
  active_profile_id: string;
  profiles: ProfileInfo[];
}
