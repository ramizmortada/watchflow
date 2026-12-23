import type { TorrentItem } from "@/types";

/**
 * Torrent row-state vocabulary shared by downloads views and pure selectors.
 *
 * No value imports on purpose: `scripts/check-downloads-selector.mjs` loads
 * this file directly with `node --experimental-strip-types`.
 */

export function isTorrentPaused(state: string): boolean {
  const s = state.toLowerCase();
  return s === "pauseddl" || s === "pausedup" || s === "stoppeddl" || s === "stoppedup";
}

export const isPausedState = isTorrentPaused;

export function isDownloadingState(state: string): boolean {
  return (
    state === "downloading" ||
    state === "metaDL" ||
    state === "forcedDL" ||
    state === "stalledDL" ||
    state === "queuedDL" ||
    state === "checkingDL" ||
    state === "allocating"
  );
}

export function isNotStarted(item: TorrentItem): boolean {
  return item.progress === 0 && isPausedState(item.state);
}

export function isResumablePaused(item: TorrentItem): boolean {
  return item.progress > 0 && item.progress < 1 && isPausedState(item.state);
}

export function isCheckingState(state: string): boolean {
  return (
    state === "checkingDL" ||
    state === "checkingUP" ||
    state === "checkingResumeData"
  );
}

/** Sort rank for the status column / status sort: active, paused, queued, done, other. */
export function statusOrder(item: TorrentItem): number {
  if (item.progress < 1 && isDownloadingState(item.state)) return 0;
  if (isResumablePaused(item)) return 1;
  if (isNotStarted(item)) return 2;
  if (item.progress >= 1) return 3;
  return 4;
}

/** Sort rank for the type column: movie, tv, game, other. */
export function typeOrder(item: TorrentItem): number {
  if (item.is_media && item.media_type !== "tv") return 0;
  if (item.is_media && item.media_type === "tv") return 1;
  if (!item.is_media && item.media_type === "game") return 2;
  return 3;
}
