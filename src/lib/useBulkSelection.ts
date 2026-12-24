import { useState } from "react";
import {
  isAllSelected,
  pruneSelection,
  toggleSelection,
} from "@/lib/bulkSelection";

/**
 * Shared multi-select state for Diary, Entries, and Lists. Entering or exiting
 * selection mode clears the current selection and anchor index.
 */
export function useBulkSelection() {
  const [selectionMode, setSelectionMode] = useState(false);
  const [selectedIds, setSelectedIds] = useState<Set<number>>(() => new Set());
  const [lastIdx, setLastIdx] = useState<number | null>(null);

  function enterSelection() {
    setSelectionMode(true);
    setSelectedIds(new Set());
    setLastIdx(null);
  }

  function exitSelection() {
    setSelectionMode(false);
    setSelectedIds(new Set());
    setLastIdx(null);
  }

  function toggle(id: number, idx: number, shiftKey: boolean, order: number[]) {
    setSelectedIds((prev) =>
      toggleSelection(prev, id, idx, order, lastIdx, shiftKey),
    );
    setLastIdx(idx);
  }

  function selectAll(ids: number[]) {
    setSelectedIds(new Set(ids));
    setLastIdx(null);
  }

  function clearSelection() {
    setSelectedIds(new Set());
    setLastIdx(null);
  }

  function prune(validIds: Iterable<number>) {
    setSelectedIds((prev) => {
      const next = pruneSelection(prev, validIds);
      return next.size === prev.size ? prev : next;
    });
  }

  return {
    selectionMode,
    selectedIds,
    enterSelection,
    exitSelection,
    toggle,
    selectAll,
    clearSelection,
    prune,
    allSelected: (ids: number[]) => isAllSelected(selectedIds, ids),
  };
}
