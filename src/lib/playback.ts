import { api } from "@/lib/api";
import { playerApi } from "@/lib/player/api";

/**
 * A playable source. `local` is a file on disk; `stream` is a localhost
 * StreamServer URL (optionally with the torrent's active file path, which the
 * external-player flow uses for subtitle lookup and the default-app fallback).
 */
export type PlaybackSource =
  | { kind: "local"; path: string }
  | { kind: "stream"; url: string; filePath?: string | null };

/** Library context for a playback (forwarded to the built-in player; used by tracking in Phase B). */
export interface PlaybackMeta {
  title?: string | null;
  mediaItemId?: number | null;
  season?: number | null;
  episode?: number | null;
  fileId?: number | null;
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
  await playerApi.load(target, title);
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
