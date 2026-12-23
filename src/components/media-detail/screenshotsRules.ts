import type { Screenshot } from "@/types";

/**
 * Pure screenshots-section rules for MediaDetailView (S3).
 * No React, no DOM, no aliased runtime imports: loaded directly by the
 * `node --experimental-strip-types` check harness.
 */

/** How the title page's screenshot grid is ordered (D7). */
export type ScreenshotSort = "taken" | "position";

/** Right-click menu anchor for a screenshot card or preview. */
export interface ScreenshotMenuState {
  x: number;
  y: number;
  shot: Screenshot;
}

/** What an Escape keypress in the section should do. */
export type ScreenshotEscapeAction =
  | "ignore"
  | "menu"
  | "lightbox"
  | "selection"
  | "none";

/** Playback position of a screenshot card (`H:MM:SS` or `MM:SS`). */
export function formatScreenshotPosition(ms: number): string {
  const total = Math.max(0, Math.floor((Number.isFinite(ms) ? ms : 0) / 1000));
  const hours = Math.floor(total / 3600);
  const minutes = Math.floor((total % 3600) / 60);
  const seconds = total % 60;
  const mm = hours > 0 ? String(minutes).padStart(2, "0") : String(minutes);
  const ss = String(seconds).padStart(2, "0");
  return hours > 0 ? `${hours}:${mm}:${ss}` : `${mm}:${ss}`;
}

/** Short local date + time label for a captured screenshot. */
export function formatScreenshotDate(createdAt: string): string {
  const date = new Date(createdAt);
  if (Number.isNaN(date.getTime())) return "";
  return date.toLocaleString(undefined, {
    month: "short",
    day: "numeric",
    year: "numeric",
    hour: "numeric",
    minute: "2-digit",
  });
}

/** Sorted copy of a title's screenshots: newest capture first, or by video time. */
export function sortScreenshots(shots: readonly Screenshot[], sort: ScreenshotSort): Screenshot[] {
  const copy = [...shots];
  if (sort === "position") {
    copy.sort(
      (a, b) =>
        a.positionMs - b.positionMs ||
        b.createdAt.localeCompare(a.createdAt) ||
        b.id - a.id,
    );
  } else {
    copy.sort((a, b) => b.createdAt.localeCompare(a.createdAt) || b.id - a.id);
  }
  return copy;
}

/** Whether a screenshot carries a usable playback timestamp. */
export function screenshotHasTimestamp(positionMs: number): boolean {
  return Number.isFinite(positionMs) && positionMs >= 0;
}

/** Whether the context menu can offer "Open in player at <time>" (D8). */
export function screenshotCanPlay(
  shot: Screenshot,
  canResolveSource: (shot: Screenshot) => boolean,
): boolean {
  return screenshotHasTimestamp(shot.positionMs) && canResolveSource(shot);
}

/**
 * Ids a context-menu action targets: every selected card when the clicked
 * card is part of the selection, otherwise just the clicked card.
 */
export function screenshotTargetIds(
  selected: ReadonlySet<number>,
  shotId: number,
): number[] {
  return selected.has(shotId) && selected.size > 0
    ? Array.from(selected)
    : [shotId];
}

/**
 * Drops ids that no longer exist (e.g. after a delete or a new capture).
 * Returns the same set reference when nothing changed so React can bail out.
 */
export function pruneScreenshotSelection(
  selected: Set<number>,
  shots: readonly Screenshot[],
): Set<number> {
  if (selected.size === 0) return selected;
  const alive = new Set(shots.map((shot) => shot.id));
  const next = new Set<number>();
  selected.forEach((id) => {
    if (alive.has(id)) next.add(id);
  });
  return next.size === selected.size ? selected : next;
}

/** Adds or removes one screenshot id from the selection. */
export function toggleScreenshotSelectedId(
  selected: ReadonlySet<number>,
  id: number,
): Set<number> {
  const next = new Set(selected);
  if (next.has(id)) next.delete(id);
  else next.add(id);
  return next;
}

/** Whether every visible screenshot card is currently selected. */
export function allScreenshotsSelected(
  sorted: readonly Screenshot[],
  selected: ReadonlySet<number>,
): boolean {
  return sorted.length > 0 && sorted.every((shot) => selected.has(shot.id));
}

/** Whether a screenshot survives a delete (i.e. is not among the deleted ids). */
export function screenshotSurvivesDelete(
  shotId: number,
  deletedIds: readonly number[],
): boolean {
  return !deletedIds.includes(shotId);
}

/**
 * Selection state after a successful delete: the remaining selected ids and
 * whether select mode should exit because nothing is left selected.
 */
export function screenshotDeleteFollowup(
  selected: ReadonlySet<number>,
  deletedIds: readonly number[],
): { remainingSelection: Set<number>; exitSelectMode: boolean } {
  const remainingSelection = new Set<number>();
  selected.forEach((id) => {
    if (screenshotSurvivesDelete(id, deletedIds)) remainingSelection.add(id);
  });
  return {
    remainingSelection,
    exitSelectMode: remainingSelection.size === 0,
  };
}

/**
 * Escape precedence inside the screenshots section: the delete confirmation
 * dialog handles its own Esc, then the context menu closes first, then the
 * large preview, then selection mode.
 */
export function screenshotEscapeAction(input: {
  deleteOpen: boolean;
  hasMenu: boolean;
  hasLightbox: boolean;
  selecting: boolean;
}): ScreenshotEscapeAction {
  if (input.deleteOpen) return "ignore";
  if (input.hasMenu) return "menu";
  if (input.hasLightbox) return "lightbox";
  if (input.selecting) return "selection";
  return "none";
}

/** Toast message for the result of deleting one or more screenshots. */
export function screenshotDeleteResultMessage(result: {
  deleted: number;
  failed: number;
}): string {
  if (result.failed > 0) {
    return result.deleted > 0
      ? `Deleted ${result.deleted} screenshot${result.deleted === 1 ? "" : "s"}; ${result.failed} could not be removed.`
      : `Could not delete ${result.failed} screenshot${result.failed === 1 ? "" : "s"}.`;
  }
  return `Deleted ${result.deleted} screenshot${result.deleted === 1 ? "" : "s"}`;
}
