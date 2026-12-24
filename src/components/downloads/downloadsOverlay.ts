import type { TorrentItem } from "@/types";

/**
 * Pure selection and overlay intents for DownloadsView (S5).
 *
 * Alias-free at runtime (the `@/types` import is type-only) so the
 * `node --experimental-strip-types` check harness can load it directly.
 */

// ----- selection surfaces and pointer guard -------------------------------

/** Shared marker stamped on download cards, the selection bar and menus. */
export const DOWNLOAD_SELECTION_SURFACE_ATTRS = {
  "data-download-selection-surface": "",
} as const;

/**
 * One contract for clicks that must not clear the selection. Download
 * surfaces opt in with the marker above; generic UI popups are covered by
 * their primitive roles here instead of naming each child attribute in the
 * parent effect.
 */
export const SELECTION_POINTER_GUARD_SELECTOR =
  "[data-selection-surface], [data-download-selection-surface], [role='dialog'], [role='menu'], [role='tooltip'], [role='listbox'], [data-radix-popper-content-wrapper]";

export interface ClosestElement {
  closest(selector: string): unknown;
}

export interface SelectionPointerGuardInput {
  selectionMode: boolean;
  overlayOpen: boolean;
  target: ClosestElement | null;
}

export function shouldClearSelectionOnPointerDown(
  input: SelectionPointerGuardInput,
): boolean {
  if (!input.selectionMode || input.overlayOpen) return false;
  const target = input.target;
  if (!target || typeof target.closest !== "function") return false;
  return !target.closest(SELECTION_POINTER_GUARD_SELECTOR);
}

// ----- selection ----------------------------------------------------------

export function toggleSelectedHash(
  selected: ReadonlySet<string>,
  hash: string,
): Set<string> {
  const next = new Set(selected);
  if (next.has(hash)) next.delete(hash);
  else next.add(hash);
  return next;
}

export function selectedTorrents(
  torrents: TorrentItem[],
  selectedHashes: ReadonlySet<string>,
): TorrentItem[] {
  return torrents.filter((torrent) => selectedHashes.has(torrent.hash));
}

export function allVisibleSelected(
  visibleTorrents: TorrentItem[],
  selectedHashes: ReadonlySet<string>,
): boolean {
  return (
    visibleTorrents.length > 0 &&
    visibleTorrents.every((torrent) => selectedHashes.has(torrent.hash))
  );
}

export function nextVisibleSelection(
  visibleTorrents: TorrentItem[],
  selectedHashes: ReadonlySet<string>,
): Set<string> {
  return allVisibleSelected(visibleTorrents, selectedHashes)
    ? new Set()
    : new Set(visibleTorrents.map((torrent) => torrent.hash));
}

// ----- delete intent ------------------------------------------------------

export interface DeleteFlags {
  removeFromQbt: boolean;
  removeFromLibrary: boolean;
  deleteFiles: boolean;
}

export const DEFAULT_DELETE_FLAGS: Readonly<DeleteFlags> = {
  removeFromQbt: true,
  removeFromLibrary: false,
  deleteFiles: false,
};

export interface DeleteIntent {
  target: TorrentItem | null;
  bulk: boolean;
  flags: DeleteFlags;
}

/**
 * Opens the delete dialog for the given targets. Bulk intents stay bulk even
 * when only one download is selected; an empty target list is ignored.
 */
export function removeIntent(
  targets: TorrentItem[],
  bulk: boolean,
): DeleteIntent | null {
  if (targets.length === 0) return null;
  return {
    target: bulk ? null : targets[0],
    bulk,
    flags: { ...DEFAULT_DELETE_FLAGS },
  };
}

export function updateDeleteFlags(
  flags: DeleteFlags,
  patch: Partial<DeleteFlags>,
): DeleteFlags {
  const next = { ...flags, ...patch };
  if (!next.removeFromQbt) next.deleteFiles = false;
  return next;
}

export function selectAllDeleteFlags(
  current: DeleteFlags,
  anyDeleteInLibrary: boolean,
): DeleteFlags {
  return {
    removeFromQbt: true,
    removeFromLibrary: anyDeleteInLibrary
      ? true
      : current.removeFromLibrary,
    deleteFiles: true,
  };
}

export function activeDeleteTargets(
  intent: DeleteIntent | null,
  torrents: TorrentItem[],
  selectedHashes: ReadonlySet<string>,
): TorrentItem[] {
  if (!intent) return [];
  if (intent.bulk) return selectedTorrents(torrents, selectedHashes);
  return intent.target ? [intent.target] : [];
}

export function removedDownloadsMessage(count: number): string {
  return `Removed ${count} ${count === 1 ? "download" : "downloads"}`;
}

// ----- relocate intent ----------------------------------------------------

export interface LocationIntent {
  targets: TorrentItem[];
  input: string;
  moveFiles: boolean;
}

export function relocateIntent(targets: TorrentItem[]): LocationIntent | null {
  if (targets.length === 0) return null;
  return {
    targets: [...targets],
    input: targets[0].save_path || targets[0].content_path || "",
    moveFiles: true,
  };
}

export function updateLocationInput(
  intent: LocationIntent,
  input: string,
): LocationIntent {
  return { ...intent, input };
}

export function updateLocationMoveFiles(
  intent: LocationIntent,
  moveFiles: boolean,
): LocationIntent {
  return { ...intent, moveFiles };
}

export function locationMovedMessage(count: number): string {
  return `Moved ${count} ${count === 1 ? "download" : "downloads"}`;
}

// ----- overlay suppression and Escape -------------------------------------

export interface SelectionOverlaySignals {
  deleteIntent: unknown | null;
  locationIntent: unknown | null;
  fixTargetOpen: boolean;
  streamOpen: boolean;
}

export function selectionOverlayOpen(
  signals: SelectionOverlaySignals,
): boolean {
  return Boolean(
    signals.deleteIntent ||
      signals.locationIntent ||
      signals.fixTargetOpen ||
      signals.streamOpen,
  );
}

export interface SelectionEscapeInput {
  selectionMode: boolean;
  deleteIntent: unknown | null;
}

export function selectionEscapeClears(input: SelectionEscapeInput): boolean {
  return input.selectionMode && !input.deleteIntent;
}
