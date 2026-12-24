/**
 * Pure selection helpers behind multi-select on Diary, Entries, and Lists.
 * Ids are entity ids (entry ids or custom list ids). Shift-click selects the
 * visible range between the last clicked index and the current index.
 */
export function toggleSelection(
  selected: Set<number>,
  id: number,
  idx: number,
  order: number[],
  lastIdx: number | null,
  shiftKey: boolean,
): Set<number> {
  const next = new Set(selected);
  if (shiftKey && lastIdx !== null) {
    const [start, end] = lastIdx < idx ? [lastIdx, idx] : [idx, lastIdx];
    for (let i = start; i <= end; i++) {
      const target = order[i];
      if (target !== undefined) next.add(target);
    }
    return next;
  }
  if (next.has(id)) next.delete(id);
  else next.add(id);
  return next;
}

/** Drop selected ids that are no longer visible (after filtering/searching). */
export function pruneSelection(
  selected: Set<number>,
  validIds: Iterable<number>,
): Set<number> {
  const valid = new Set(validIds);
  const next = new Set<number>();
  for (const id of selected) {
    if (valid.has(id)) next.add(id);
  }
  return next;
}

/** True when there is at least one visible item and every one is selected. */
export function isAllSelected(
  selected: Set<number>,
  ids: number[],
): boolean {
  return ids.length > 0 && ids.every((id) => selected.has(id));
}
