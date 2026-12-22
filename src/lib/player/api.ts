import { invoke } from "@tauri-apps/api/core";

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
  trackList: unknown[];
  chapterList: unknown[];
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
};
