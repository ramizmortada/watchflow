/**
 * Pure library selection rules (A2): id set operations, shift-range expansion,
 * anchor tracking and the mode/prune flags the selection hook applies. No
 * React, DOM or aliased runtime imports: loaded directly by the
 * `node --experimental-strip-types` check harness.
 */

export interface ToggleSelectionOptions {
  shiftKey?: boolean;
  anchorId: number | null;
  /** Ordered current-page ids when shift-range is allowed, null otherwise. */
  rangeIds: readonly number[] | null;
}

export interface ToggleSelectionResult {
  selectedIds: Set<number>;
  anchorId: number;
  activateMode: boolean;
}

export interface SelectAllResult {
  selectedIds: Set<number>;
  activateMode: boolean;
}

export interface PruneSelectionResult {
  selectedIds: Set<number>;
  deactivateMode: boolean;
}

export function rangeSelectionIds(
  rangeIds: readonly number[],
  anchorId: number | null,
  targetId: number,
): number[] | null {
  if (anchorId === null) return null;
  const startIdx = rangeIds.indexOf(anchorId);
  const endIdx = rangeIds.indexOf(targetId);
  if (startIdx === -1 || endIdx === -1) return null;
  const [lo, hi] = startIdx <= endIdx ? [startIdx, endIdx] : [endIdx, startIdx];
  return rangeIds.slice(lo, hi + 1);
}

export function toggleSelectedId(
  selectedIds: ReadonlySet<number>,
  id: number,
): Set<number> {
  const next = new Set(selectedIds);
  if (next.has(id)) {
    next.delete(id);
  } else {
    next.add(id);
  }
  return next;
}

export function addSelectedIds(
  selectedIds: ReadonlySet<number>,
  ids: readonly number[],
): Set<number> {
  const next = new Set(selectedIds);
  for (const id of ids) next.add(id);
  return next;
}

export function removeSelectedIds(
  selectedIds: ReadonlySet<number>,
  ids: readonly number[],
): Set<number> {
  const next = new Set(selectedIds);
  for (const id of ids) next.delete(id);
  return next;
}

export function selectAllIds(ids: readonly number[]): Set<number> {
  return new Set(ids);
}

export function planToggleSelection(
  selectedIds: ReadonlySet<number>,
  id: number,
  options: ToggleSelectionOptions,
): ToggleSelectionResult {
  const range =
    options.shiftKey && options.anchorId !== null && options.rangeIds !== null
      ? rangeSelectionIds(options.rangeIds, options.anchorId, id)
      : null;
  const next =
    range !== null
      ? addSelectedIds(selectedIds, range)
      : toggleSelectedId(selectedIds, id);
  return {
    selectedIds: next,
    anchorId: id,
    activateMode: next.size > 0,
  };
}

export function planSelectAll(ids: readonly number[]): SelectAllResult {
  return {
    selectedIds: selectAllIds(ids),
    activateMode: ids.length > 0,
  };
}

export function planPruneSelection(
  selectedIds: ReadonlySet<number>,
  ids: readonly number[],
): PruneSelectionResult {
  const next = removeSelectedIds(selectedIds, ids);
  return {
    selectedIds: next,
    deactivateMode: next.size === 0,
  };
}
