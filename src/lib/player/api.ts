import { invoke } from "@tauri-apps/api/core";
import type { Screenshot } from "@/types";

/**
 * Library context for the loaded source (see `PlaybackMeta` in
 * `src-tauri/src/models.rs`). Carried in the snapshot so the player window
 * knows which playable it is tracking; `null` for untracked files / streams.
 */
export interface PlaybackContext {
  mediaItemId: number | null;
  season: number | null;
  episode: number | null;
  fileId: number | null;
  episodeTitle: string | null;
  runtime: number | null;
  /** Local video file behind a torrent stream (subtitle lookup / download). */
  filePath: string | null;
  /** Download hash behind the stream (torrent hash or `direct-…`); null for local files. */
  streamHash?: string | null;
  /** TMDB context for streams without a library item (SubDL subtitle search). */
  tmdbId: number | null;
  mediaType: string | null;
  /** Stream plays from the remote source and is not saved locally. */
  remoteOnly?: boolean;
}

/**
 * One entry of mpv's `track-list` property (raw JSON keys as mpv reports them;
 * optional fields are only present on some tracks).
 */
export interface MpvTrack {
  id: number;
  /** "video" | "audio" | "sub" */
  type: string;
  title?: string | null;
  lang?: string | null;
  /** True for tracks added from a file on disk (`sub-add`). */
  external?: boolean;
  "external-filename"?: string | null;
  codec?: string | null;
  /** mpv's channel layout for audio tracks, e.g. "stereo" or "5.1". */
  "demux-channels"?: string | null;
  selected?: boolean;
}

/** Built-in player preferences remembered across sessions (D4). */
export interface PlayerPrefs {
  /** 0–100. */
  volume: number;
  /** Playback speed multiplier (0.25–4.0). */
  speed: number;
  /** Reopen the player window in fullscreen. */
  fullscreen: boolean;
}

/** Partial update sent to `player_prefs_set` (omitted fields keep their value). */
export interface PlayerPrefsPatch {
  volume?: number;
  speed?: number;
  fullscreen?: boolean;
}

/** Last-used audio / subtitle tracks of one playable (D4). */
export interface TrackPrefs {
  audioTrack: string | null;
  subTrack: string | null;
}

/**
 * Screen rectangle (physical pixels) of a fullscreen chrome overlay window
 * (`player-chrome-header` / `player-chrome-footer`), Round 5.
 */
export interface ChromeRect {
  x: number;
  y: number;
  width: number;
  height: number;
}

/** State mirrored from mpv (see `PlayerSnapshot` in `src-tauri/src/player.rs`). */
export interface PlayerSnapshot {
  paused: boolean;
  volume: number;
  muted: boolean;
  speed: number;
  positionMs: number;
  durationMs: number | null;
  buffering: boolean;
  /** Seconds buffered ahead of the play position, in milliseconds (null when unknown). */
  cacheTimeMs: number | null;
  path: string | null;
  eofReached: boolean;
  /** True between mpv's `file-loaded` and `end-file` events. */
  loaded: boolean;
  /** Set when mpv could not play the file; cleared on the next load. */
  error: string | null;
  /** Header title for the loaded source (given by the caller or derived from the path / URL). */
  title: string | null;
  /** Library context of the loaded source; survives EOF and crashes like `title`. */
  playback: PlaybackContext | null;
  trackList: MpvTrack[];
  chapterList: unknown[];
  /** Selected subtitle track id (`null` = subtitles off). */
  sid: number | null;
  /** Selected audio track id (`null` = no audio track / no file). */
  aid: number | null;
  /** Subtitle delay in milliseconds from mpv's `sub-delay` (positive = subtitles later). */
  subDelayMs: number;
}

/**
 * Typed wrappers around the Rust built-in player commands
 * (see `src-tauri/src/lib.rs` and `src-tauri/src/player.rs`).
 */
export const playerApi = {
  /** Opens the built-in player window, or focuses it if it is already open. */
  openWindow: (title?: string) =>
    invoke<void>("player_open_window", { title: title ?? null }),
  /** Closes the built-in player window and stops mpv. */
  closeWindow: () => invoke<void>("player_close_window"),
  /**
   * Creates the hidden transparent fullscreen chrome overlay windows ahead of
   * time so their webviews are loaded before fullscreen needs them.
   */
  prepareChrome: () => invoke<void>("player_chrome_prepare"),
  /**
   * Shows / positions the fullscreen chrome bars (header and footer); pass
   * `null` for a bar to hide it.
   */
  setChrome: (header: ChromeRect | null, footer: ChromeRect | null) =>
    invoke<void>("player_chrome_set", { header, footer }),
  /** Destroys the fullscreen chrome overlay windows. */
  destroyChrome: () => invoke<void>("player_chrome_destroy"),
  /** Shows or hides the owned seek-bar thumbnail preview popup. */
  setSeekPreview: (
    placement: {
      anchorXCss: number;
      anchorYCss: number;
      widthCss: number;
      heightCss: number;
    } | null,
  ) => invoke<void>("player_seek_preview_set", { placement }),
  /** Captures (or returns from cache) a seek-preview thumbnail path for a local video. */
  seekThumbnail: (path: string, positionMs: number, durationMs: number) =>
    invoke<string | null>("player_seek_thumbnail", {
      path,
      positionMs: Math.max(0, Math.round(positionMs)),
      durationMs: Math.max(0, Math.round(durationMs)),
    }),
  /**
   * Enables / disables hiding the mouse cursor after a short idle period over
   * the video during fullscreen playback.
   */
  setCursorAutohide: (enabled: boolean) =>
    invoke<void>("player_set_cursor_autohide", { enabled }),
  /**
   * Creates the native video host inside the player window and starts mpv on it.
   * `rect` is `[x, y, width, height]` in physical pixels relative to the player
   * client area; omitted = fill the window.
   */
  attach: (rect?: [number, number, number, number]) =>
    invoke<PlayerSnapshot>("player_attach", { rect: rect ?? null }),
  /** Reports the video rectangle in physical pixels relative to the player client area. */
  setVideoRect: (x: number, y: number, width: number, height: number) =>
    invoke<void>("player_set_video_rect", { x, y, width, height }),
  /**
   * Reports clickable / blocking rectangles of the bottom-right overlay cards
   * drawn over the video (physical pixels relative to the video host).
   */
  setOverlayRegions: (
    regions: Array<{ id: string; x: number; y: number; width: number; height: number }>,
  ) => invoke<void>("player_set_overlay_regions", { regions }),
  /**
   * Loads a local video file or an http(s) stream URL into the attached mpv,
   * replacing the current one. `title` is shown in the player header and
   * `playback` is the library context used for resume points and completion.
   */
  load: (path: string, title?: string | null, playback?: PlaybackContext | null) =>
    invoke<void>("player_load", {
      path,
      title: title ?? null,
      meta: playback ?? null,
    }),
  /**
   * Subtitle files resolved for the loaded playable (best match first): the
   * preferred-language file, then other cached subtitle files next to the video.
   * `path` is the loaded source and `playback` the snapshot's library context.
   */
  subtitlesFor: (path?: string | null, playback?: PlaybackContext | null) =>
    invoke<string[]>("player_subtitles_for", {
      path: path ?? null,
      meta: playback ?? null,
    }),
  /**
   * Saved subtitle delay (milliseconds, ±60 s) for a playable; 0 when nothing
   * is stored. Keyed like `subtitlesFor`: the loaded source and library context.
   */
  subtitleDelayGet: (path?: string | null, playback?: PlaybackContext | null) =>
    invoke<number>("player_subtitle_delay_get", {
      path: path ?? null,
      meta: playback ?? null,
    }),
  /** Persists the subtitle delay (milliseconds) of a playable; 0 resets it. */
  subtitleDelaySet: (
    path: string | null | undefined,
    playback: PlaybackContext | null | undefined,
    delayMs: number,
  ) =>
    invoke<void>("player_subtitle_delay_set", {
      path: path ?? null,
      meta: playback ?? null,
      delayMs: Math.round(delayMs),
    }),
  /** Remembered player preferences (D4): volume, speed, fullscreen. */
  prefsGet: () => invoke<PlayerPrefs>("player_prefs_get"),
  /** Merges a partial update into the remembered player preferences. */
  prefsSet: (patch: PlayerPrefsPatch) =>
    invoke<void>("player_prefs_set", {
      volume: patch.volume ?? null,
      speed: patch.speed ?? null,
      fullscreen: patch.fullscreen ?? null,
    }),
  /**
   * Last-used audio / subtitle track signatures of a playable (D4). Keyed like
   * `subtitleDelayGet`: the loaded source and library context.
   */
  trackPrefsGet: (path?: string | null, playback?: PlaybackContext | null) =>
    invoke<TrackPrefs>("player_track_prefs_get", {
      path: path ?? null,
      meta: playback ?? null,
    }),
  /**
   * Remembers one track choice for a playable (D4). `value` is the track
   * signature, `"off"` for subtitles disabled, or `null` to forget it.
   */
  trackPrefSet: (
    path: string | null | undefined,
    playback: PlaybackContext | null | undefined,
    kind: "audio" | "sub",
    value: string | null,
  ) =>
    invoke<void>("player_track_pref_set", {
      path: path ?? null,
      meta: playback ?? null,
      kind,
      value,
    }),
  /** Screenshot folder (D6); empty string = same folder as the video. */
  screenshotDirGet: () => invoke<string>("player_screenshot_dir_get"),
  /** Saves the screenshot folder; empty string resets to the video's folder. */
  screenshotDirSet: (dir: string) =>
    invoke<string>("player_screenshot_dir_set", { dir }),
  /**
   * Captures the current frame of the loaded video (saved in the screenshot
   * folder). `includeSubtitles` burns the active subtitles into the PNG when
   * true; false saves the picture alone.
   */
  takeScreenshot: (includeSubtitles: boolean) =>
    invoke<Screenshot>("player_take_screenshot", { includeSubtitles }),
  /** Switches the same player window into / out of the small mini-player mode (D4). */
  setMini: (mini: boolean) => invoke<void>("player_set_mini", { mini }),
  /** True once the player window's video host and mpv are attached. */
  isAttached: () => invoke<boolean>("player_is_attached"),
  /** Opens a file in the chosen external player (or the system default); no library writes. */
  openExternal: (filePath: string) => invoke<void>("player_open_external", { filePath }),
  /** Current mpv snapshot (polled by the player UI). */
  getState: () => invoke<PlayerSnapshot>("player_get_state"),
  /** Sends a raw mpv IPC command array, e.g. `["seek", 60, "absolute"]` (seconds). */
  command: (command: unknown[]) => invoke<void>("player_command", { command }),
};

/**
 * mpv commands used by the player controls. `seek` values are in **seconds**.
 */
export const playerCommands = {
  setPaused: (paused: boolean) => ["set_property", "pause", paused],
  seekTo: (seconds: number) => ["seek", Math.max(0, seconds), "absolute"],
  seekBy: (seconds: number) => ["seek", seconds, "relative"],
  setVolume: (volume: number) =>
    ["set_property", "volume", Math.round(Math.min(100, Math.max(0, volume)))],
  setMuted: (muted: boolean) => ["set_property", "mute", muted],
  /** Playback speed multiplier (0.25–4.0). */
  setSpeed: (speed: number) => ["set_property", "speed", speed],
  /** Steps one frame forward (`1`) or back (`-1`); mpv pauses after the step. */
  frameStep: (direction: 1 | -1) => [direction > 0 ? "frame-step" : "frame-back-step"],
  /** Selects a subtitle track by id, or `"no"` to turn subtitles off. */
  selectSubtitle: (id: number | "no") => ["set_property", "sid", id],
  /** Selects an audio track by id (`aid`). */
  selectAudio: (id: number) => ["set_property", "aid", id],
  /** Subtitle delay in **seconds** (positive = subtitles shown later). */
  setSubDelay: (seconds: number) => ["set_property", "sub-delay", seconds],
  /**
   * Draws an ASS-events overlay on top of the video (D3). Positional arguments
   * are required by mpv's JSON IPC: id, format, data, res_x, res_y.
   */
  osdOverlay: (id: number, data: string, resX: number, resY: number) =>
    ["osd-overlay", id, "ass-events", data, resX, resY],
  /** Removes the overlay with this id (`format: none`). */
  clearOsdOverlay: (id: number, resX: number, resY: number) =>
    ["osd-overlay", id, "none", "", resX, resY],
  /**
   * Loads a subtitle file into the running mpv. `select` switches to it now;
   * `auto` only adds it to the track list.
   */
  addSubtitle: (
    path: string,
    flag: "select" | "auto" | "cached",
    title?: string | null,
  ) =>
    title && title.trim()
      ? ["sub-add", path, flag, title.trim()]
      : ["sub-add", path, flag],
};
