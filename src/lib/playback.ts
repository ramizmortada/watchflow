import { api } from "@/lib/api";
import { playerApi, type PlaybackContext } from "@/lib/player/api";
import { resumeLabel } from "@/lib/utils";
import type { MediaItem, TrackStatus } from "@/types";

/**
 * A playable source. `local` is a file on disk; `stream` is a localhost
 * StreamServer URL (optionally with the torrent's active file path, which the
 * external-player flow uses for subtitle lookup and the default-app fallback).
 */
export type PlaybackSource =
  | { kind: "local"; path: string }
  | { kind: "stream"; url: string; filePath?: string | null };

/** Library context for a playback (forwarded to the built-in player for tracking). */
export interface PlaybackMeta {
  title?: string | null;
  mediaItemId?: number | null;
  season?: number | null;
  episode?: number | null;
  fileId?: number | null;
  episodeTitle?: string | null;
  runtime?: number | null;
}

/** Minimal library context passed by quick-play buttons (card / table / list). */
export interface QuickPlayContext {
  libraryId: number | null;
  mediaType: "movie" | "tv";
}

/**
 * Play target of a library item: the local file of its paused bookmark when
 * there is one (so Resume plays the paused episode), else the next local
 * episode for a show or the primary file for a movie.
 */
export function libraryPlayTarget(item: MediaItem): string | null {
  const pausedTarget = item.paused?.file_path ?? null;
  if (pausedTarget) return pausedTarget;
  return item.media_type === "tv"
    ? item.next_episode_file_path || item.primary_file_path
    : item.primary_file_path;
}

/** Whether the title is finished and watched (Play button reads "Play again"). */
function isFinishedAndWatched(item: MediaItem): boolean {
  const status: TrackStatus =
    item.track_status ??
    (item.watch_status === "watched"
      ? "completed"
      : item.watch_status === "watching"
        ? "in_progress"
        : "none");
  if (item.media_type === "movie") {
    return (item.watched_episodes ?? 0) >= 1 || status === "completed";
  }
  return (
    status === "completed" ||
    ((item.total_episodes ?? 0) > 0 &&
      (item.watched_episodes ?? 0) >= (item.total_episodes ?? 0))
  );
}

/**
 * Play-button label (plan 1.9): "Resume · 12:44 left" for a paused bookmark
 * that can be played locally, "Play again" once finished and watched, else
 * "Play SxEy" / "Play".
 */
export function libraryPlayLabel(item: MediaItem): string {
  const paused = item.paused;
  if (paused?.file_path) {
    return resumeLabel(paused.position_ms, paused.duration_ms);
  }
  if (isFinishedAndWatched(item)) return "Play again";
  if (item.media_type === "tv" && item.next_episode_label) {
    return `Play ${item.next_episode_label}`;
  }
  return "Play";
}

/** Builds the Rust-shaped playback context; `null` when the source is untracked. */
function toPlaybackContext(
  meta: PlaybackMeta | undefined,
  source: PlaybackSource,
): PlaybackContext | null {
  if (meta?.mediaItemId == null) return null;
  return {
    mediaItemId: meta.mediaItemId,
    season: meta.season ?? 0,
    episode: meta.episode ?? 0,
    fileId: meta.fileId ?? null,
    episodeTitle: meta.episodeTitle ?? null,
    runtime: meta.runtime ?? null,
    filePath: source.kind === "stream" ? (source.filePath ?? null) : null,
  };
}

const ATTACH_TIMEOUT_MS = 15_000;
const ATTACH_POLL_MS = 100;

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => window.setTimeout(resolve, ms));
}

/**
 * A freshly opened player window mounts its React UI, attaches the video host
 * and starts mpv asynchronously; wait until that has happened before loading.
 */
async function waitForPlayerAttachment(): Promise<void> {
  const deadline = Date.now() + ATTACH_TIMEOUT_MS;
  while (Date.now() < deadline) {
    try {
      if (await playerApi.isAttached()) return;
    } catch {
      // The window may still be loading; keep polling until the deadline.
    }
    await sleep(ATTACH_POLL_MS);
  }
  throw new Error("The player window did not become ready in time.");
}

async function runOpenInPlayer(
  source: PlaybackSource,
  meta?: PlaybackMeta,
): Promise<void> {
  const settings = await api.getSettings();
  const target = source.kind === "local" ? source.path : source.url;

  if (settings.player_mode !== "builtin") {
    if (source.kind === "local") {
      await api.playInPlayer(source.path);
    } else {
      await api.launchStreamPlayer(source.url, source.filePath ?? null);
    }
    return;
  }

  const title = meta?.title?.trim() || null;
  await playerApi.openWindow(title ?? undefined);
  await waitForPlayerAttachment();
  await playerApi.load(target, title, toPlaybackContext(meta, source));
}

/**
 * Play requests run one after another (A8): opening the window, attaching and
 * loading is a multi-step sequence, and clicking three titles quickly must end
 * on the last one instead of racing overlapping window/load calls.
 */
let playbackQueue: Promise<unknown> = Promise.resolve();

/**
 * Single entry point for every Play / Stream action (A7).
 *
 * Reads the "player_mode" setting: "builtin" opens Watchflow's own player
 * window (loading the local file or the localhost stream URL into mpv);
 * anything else keeps the existing external-player flow unchanged
 * (`play_in_player` for files, `launch_stream_player` for streams).
 */
export function openInPlayer(
  source: PlaybackSource,
  meta?: PlaybackMeta,
): Promise<void> {
  const result = playbackQueue.then(() => runOpenInPlayer(source, meta));
  // Keep the queue alive after a failed request.
  playbackQueue = result.catch(() => undefined);
  return result;
}
