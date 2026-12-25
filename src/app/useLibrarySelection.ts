import { useEffect, useRef, useState } from "react";
import type { Dispatch, SetStateAction } from "react";
import type { QueryClient } from "@tanstack/react-query";

import { api } from "@/lib/api";
import { showAppToast } from "@/components/ui/toast";
import { TIER_CONFIG } from "@/lib/tiers";
import type { MediaItem, Tier, TrackStatus } from "@/types";
import type { NavTab } from "./appHelpers";
import type { NoticeInput } from "./noticeChannel";
import { BULK_NOTICE_MS } from "./noticeChannel";
import {
  planPruneSelection,
  planSelectAll,
  planToggleSelection,
} from "./librarySelection";

export type ScanTarget = "movie" | "tv" | "all" | null;

export interface DiskDeleteTarget {
  ids: number[];
  title: string;
  description: string;
  fileNames: string[];
  kind?: "disk" | "custom-title" | "remove-library";
}

export interface LibrarySelectionParams {
  tab: NavTab;
  paginatedItems: MediaItem[];
  scanning: boolean;
  setScanTarget: Dispatch<SetStateAction<ScanTarget>>;
  showNotice: (input: NoticeInput) => void;
  queryClient: QueryClient;
}

/**
 * Owns library selection state and bulk actions for `App.tsx`: selection mode,
 * selected ids, the shift-range anchor, bulk busy, the disk-delete dialog
 * target and every mutation/side effect behind the bulk action bar, row
 * selection and context menu.
 */
export function useLibrarySelection(params: LibrarySelectionParams) {
  const {
    tab,
    paginatedItems,
    scanning,
    setScanTarget,
    showNotice,
    queryClient,
  } = params;

  const [selectionMode, setSelectionMode] = useState(false);
  const [selectedIds, setSelectedIds] = useState<Set<number>>(new Set());
  const [bulkBusy, setBulkBusy] = useState(false);
  const lastSelectedIdRef = useRef<number | null>(null);
  const [diskDeleteTarget, setDiskDeleteTarget] = useState<DiskDeleteTarget | null>(
    null,
  );

  function toggleSelectId(id: number, shiftKey?: boolean) {
    const anchor = lastSelectedIdRef.current;
    const rangeIds =
      tab === "library" ? paginatedItems.map((i) => i.id) : null;
    setSelectedIds((prev) => {
      const move = planToggleSelection(prev, id, {
        shiftKey,
        anchorId: anchor,
        rangeIds,
      });
      if (move.activateMode) setSelectionMode(true);
      return move.selectedIds;
    });
    lastSelectedIdRef.current = id;
  }

  function clearSelection() {
    setSelectedIds(new Set());
    setSelectionMode(false);
    lastSelectedIdRef.current = null;
  }

  function deselectAll() {
    setSelectedIds(new Set());
    lastSelectedIdRef.current = null;
  }

  function selectAll(ids: number[]) {
    const move = planSelectAll(ids);
    setSelectedIds(move.selectedIds);
    if (move.activateMode) setSelectionMode(true);
  }

  function toggleSelectionMode() {
    if (selectionMode) clearSelection();
    else setSelectionMode(true);
  }

  function pruneSelected(ids: number[]) {
    setSelectedIds((prev) => {
      const move = planPruneSelection(prev, ids);
      if (move.deactivateMode) setSelectionMode(false);
      return move.selectedIds;
    });
  }

  // Selection only refers to the current page: when the page slice changes
  // (page navigation, filter or sort change) drop ids that left the page.
  useEffect(() => {
    if (!selectionMode && selectedIds.size === 0) return;
    pruneSelected(paginatedItems.map((item) => item.id));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [paginatedItems]);

  function clearDiskDeleteTarget() {
    setDiskDeleteTarget(null);
  }

  async function refreshAllLists() {
    await queryClient.invalidateQueries({ queryKey: ["media-list"] });
    await queryClient.invalidateQueries({ queryKey: ["filter-options"] });
  }

  async function runBulkInChunks<T>(
    items: T[],
    fn: (item: T) => Promise<unknown>,
    chunkSize = 8,
  ) {
    for (let i = 0; i < items.length; i += chunkSize) {
      await Promise.all(items.slice(i, i + chunkSize).map(fn));
    }
  }

  function showBulkFeedback(message: string, total: number, isError = false) {
    showNotice({
      stage: isError ? "error" : "done",
      message,
      current: total,
      total,
      ...(isError ? {} : { dismissMs: BULK_NOTICE_MS }),
    });
  }

  async function handleRematchItems(ids: number[]) {
    if (scanning || ids.length === 0) return;
    setScanTarget("all");
    showNotice({
      stage: "matching",
      message: `Re-matching ${ids.length} item(s)...`,
      current: 0,
      total: ids.length,
    });
    try {
      await api.rematchItems(ids);
      await refreshAllLists();
    } catch (err) {
      showNotice({
        stage: "error",
        message: String(err),
        current: 0,
        total: 0,
      });
    } finally {
      setScanTarget(null);
    }
  }

  function openRemoveFromLibraryConfirm(
    targets: { id: number; title: string }[],
  ) {
    if (targets.length === 0) return;
    const single = targets.length === 1;
    setDiskDeleteTarget({
      ids: targets.map((t) => t.id),
      title: single
        ? `Remove "${targets[0].title}" from your library?`
        : `Remove ${targets.length} titles from your library?`,
      description: single
        ? "The title and its tracking are removed; files stay on disk."
        : "The titles and their tracking are removed; files stay on disk.",
      // Single removals keep the compact dialog; bulk removals list the
      // titles so the user can confirm exactly what is leaving the library.
      fileNames: single ? [] : targets.map((t) => t.title),
      kind: "remove-library",
    });
  }

  async function handleRemoveFromLibrary(
    ids: number[],
    deleteEntries = false,
  ) {
    if (bulkBusy || ids.length === 0) return;
    setBulkBusy(true);
    try {
      await api.removeMediaItems(ids, true, deleteEntries);
      pruneSelected(ids);
      setDiskDeleteTarget(null);
      await refreshAllLists();
      await queryClient.invalidateQueries({ queryKey: ["media-detail"] });
      await queryClient.invalidateQueries({ queryKey: ["ignored-paths"] });
      await queryClient.invalidateQueries({ queryKey: ["person"] });
      await queryClient.invalidateQueries({ queryKey: ["local-people-search"] });
      await queryClient.invalidateQueries({ queryKey: ["director-avatars"] });
      await queryClient.invalidateQueries({ queryKey: ["diary"] });
      await queryClient.invalidateQueries({ queryKey: ["entries"] });
      await queryClient.invalidateQueries({ queryKey: ["unified-diary"] });
      await queryClient.invalidateQueries({ queryKey: ["all-entries"] });
      await queryClient.invalidateQueries({ queryKey: ["media-entries"] });
      await queryClient.invalidateQueries({ queryKey: ["custom-lists"] });
      await queryClient.invalidateQueries({ queryKey: ["custom-list-detail"] });
      await queryClient.invalidateQueries({ queryKey: ["lists-for-media"] });
      await queryClient.invalidateQueries({ queryKey: ["want-to-download"] });
      await queryClient.invalidateQueries({ queryKey: ["title-availability"] });
      await queryClient.invalidateQueries({ queryKey: ["discover-media"] });
      showAppToast(
        deleteEntries
          ? `Removed ${ids.length} title${ids.length === 1 ? "" : "s"} from library and deleted related entries`
          : `Removed ${ids.length} title${ids.length === 1 ? "" : "s"} from library (files kept)`,
      );
    } catch (err) {
      showBulkFeedback(String(err), ids.length, true);
    } finally {
      setBulkBusy(false);
    }
  }

  async function openDiskDeleteConfirm(
    targets: { id: number; title: string }[],
  ) {
    if (targets.length === 0) return;
    const names: string[] = [];
    for (const t of targets) {
      try {
        const detail = await api.getMediaDetail(t.id);
        names.push(...detail.files.map((f) => f.file_name));
      } catch {
        // Title may already be gone; the dialog still cleans up the row.
      }
    }
    const title =
      targets.length === 1
        ? `Delete "${targets[0].title}" from disk?`
        : `Delete files for ${targets.length} titles from disk?`;
    setDiskDeleteTarget({
      ids: targets.map((t) => t.id),
      title,
      description: `Permanently delete the ${names.length} ${
        names.length === 1 ? "file" : "files"
      } below. Tracking is not changed.`,
      fileNames: names,
      kind: "disk",
    });
  }

  function openCustomTitleDeleteConfirm(
    targets: { id: number; title: string }[],
  ) {
    if (targets.length === 0) return;
    const single = targets.length === 1;
    setDiskDeleteTarget({
      ids: targets.map((t) => t.id),
      title: single
        ? `Delete custom movie "${targets[0].title}"?`
        : `Delete ${targets.length} custom movies?`,
      description: single
        ? "Permanently delete this custom movie, its credits and tracking data. This cannot be undone."
        : "Permanently delete these custom movies, their credits and tracking data. This cannot be undone.",
      // Single deletes keep the compact dialog; bulk deletes list the titles
      // so the user can confirm exactly what will be removed.
      fileNames: single ? [] : targets.map((t) => t.title),
      kind: "custom-title",
    });
  }

  async function handleDeleteCustomTitle(ids: number[]) {
    if (bulkBusy || ids.length === 0) return;
    setBulkBusy(true);
    try {
      for (const id of ids) {
        await api.deleteCustomTitle(id);
      }
      pruneSelected(ids);
      setDiskDeleteTarget(null);
      await queryClient.invalidateQueries({ queryKey: ["media-list"] });
      await queryClient.invalidateQueries({ queryKey: ["filter-options"] });
      await queryClient.invalidateQueries({ queryKey: ["media-detail"] });
      await queryClient.invalidateQueries({ queryKey: ["person"] });
      await queryClient.invalidateQueries({
        queryKey: ["local-people-search"],
      });
      await queryClient.invalidateQueries({ queryKey: ["director-avatars"] });
      await queryClient.invalidateQueries({ queryKey: ["diary"] });
      await queryClient.invalidateQueries({ queryKey: ["entries"] });
      await queryClient.invalidateQueries({ queryKey: ["unified-diary"] });
      await queryClient.invalidateQueries({ queryKey: ["all-entries"] });
      showAppToast(
        `Deleted ${ids.length} custom movie${ids.length === 1 ? "" : "s"}`,
      );
    } catch (err) {
      showBulkFeedback(String(err), ids.length, true);
    } finally {
      setBulkBusy(false);
    }
  }

  async function handleDeleteFromDisk(ids: number[]) {
    if (bulkBusy || ids.length === 0) return;
    setBulkBusy(true);
    try {
      const result = await api.deleteMediaFromDisk(ids);
      pruneSelected(ids);
      setDiskDeleteTarget(null);
      await refreshAllLists();
      await queryClient.invalidateQueries({ queryKey: ["qbt-torrents"] });
      await queryClient.invalidateQueries({ queryKey: ["media-detail"] });
      await queryClient.invalidateQueries({ queryKey: ["diary"] });
      await queryClient.invalidateQueries({ queryKey: ["entries"] });
      await queryClient.invalidateQueries({ queryKey: ["unified-diary"] });
      await queryClient.invalidateQueries({ queryKey: ["all-entries"] });
      await queryClient.invalidateQueries({ queryKey: ["ignored-paths"] });
      if (result.failed.length > 0) {
        showAppToast({
          message: `Deleted files from disk, but ${result.failed.length} file(s) could not be deleted: ${result.failed[0]}`,
          variant: "error",
          durationMs: 8000,
        });
      } else {
        showAppToast(
          `Deleted ${result.deleted_files} file${
            result.deleted_files === 1 ? "" : "s"
          } from disk`,
        );
      }
    } catch (err) {
      showBulkFeedback(String(err), ids.length, true);
    } finally {
      setBulkBusy(false);
    }
  }

  async function handleBulkClearTracking(ids: number[]) {
    if (bulkBusy || ids.length === 0) return;
    setBulkBusy(true);
    try {
      await runBulkInChunks(ids, (id) => api.clearMediaTracking(id));
      pruneSelected(ids);
      await refreshAllLists();
      showBulkFeedback(`Cleared tracking for ${ids.length} title(s)`, ids.length);
    } catch (err) {
      showBulkFeedback(String(err), ids.length, true);
    } finally {
      setBulkBusy(false);
    }
  }

  async function handleBulkTrackStatus(status: TrackStatus | "revisit") {
    const ids = Array.from(selectedIds);
    if (bulkBusy || ids.length === 0) return;
    setBulkBusy(true);
    try {
      await runBulkInChunks(ids, (id) => {
        if (status === "revisit") {
          return api.setMediaStatus(id, "completed", { wantToWatch: true });
        }
        if (status === "completed") {
          return api.setMediaStatus(id, "completed", { wantToWatch: false });
        }
        return api.setMediaStatus(id, status);
      });
      await refreshAllLists();
      const label =
        status === "in_progress"
          ? "Active"
          : status === "completed"
            ? "Completed"
            : status === "revisit"
              ? "To Revisit"
              : status === "on_hold"
                ? "On Hold"
                : status === "dropped"
                  ? "Dropped"
                  : "Cleared status";
      showBulkFeedback(`${label} for ${ids.length} title(s)`, ids.length);
    } catch (err) {
      showBulkFeedback(String(err), ids.length, true);
    } finally {
      setBulkBusy(false);
    }
  }

  async function handleBulkPlannedPriority(
    priority: "up_next" | "high" | "normal" | "remove",
  ) {
    const ids = Array.from(selectedIds);
    if (bulkBusy || ids.length === 0) return;
    setBulkBusy(true);
    try {
      if (priority === "remove") {
        await runBulkInChunks(ids, (id) => api.setPlannedPriority(id, null));
        await refreshAllLists();
        showBulkFeedback(`Removed ${ids.length} title(s) from Planned`, ids.length);
      } else {
        await runBulkInChunks(ids, (id) =>
          api.setMediaStatus(id, "planned", {
            wantToWatch: true,
            plannedPriority: priority,
          }),
        );
        await refreshAllLists();
        showBulkFeedback(`Updated Planned priority for ${ids.length} title(s)`, ids.length);
      }
    } catch (err) {
      showBulkFeedback(String(err), ids.length, true);
    } finally {
      setBulkBusy(false);
    }
  }

  async function handleBulkTier(tier: Tier | "clear") {
    const ids = Array.from(selectedIds);
    if (bulkBusy || ids.length === 0) return;
    setBulkBusy(true);
    try {
      const nextTier = tier === "clear" ? null : tier;
      // Applying a tier implies Completed for every title that was not
      // already Completed, so count those for the feedback message.
      let completedCount = 0;
      await runBulkInChunks(ids, async (id) => {
        const outcome = await api.setMediaTier(id, nextTier);
        if (
          outcome.status === "completed" &&
          outcome.previous_status !== "completed"
        ) {
          completedCount += 1;
        }
      });
      await refreshAllLists();
      showBulkFeedback(
        nextTier
          ? `Set tier to ${TIER_CONFIG[nextTier].label} for ${ids.length} title(s)${
              completedCount > 0
                ? ` - ${completedCount} marked Completed`
                : ""
            }`
          : `Cleared rating for ${ids.length} title(s)`,
        ids.length,
      );
    } catch (err) {
      showBulkFeedback(String(err), ids.length, true);
    } finally {
      setBulkBusy(false);
    }
  }

  return {
    selectionMode,
    selectedIds,
    toggleSelectId,
    clearSelection,
    deselectAll,
    selectAll,
    toggleSelectionMode,
    bulkBusy,
    diskDeleteTarget,
    clearDiskDeleteTarget,
    refreshAllLists,
    handleRematchItems,
    handleRemoveFromLibrary,
    openRemoveFromLibraryConfirm,
    openDiskDeleteConfirm,
    handleDeleteFromDisk,
    openCustomTitleDeleteConfirm,
    handleDeleteCustomTitle,
    handleBulkClearTracking,
    handleBulkTrackStatus,
    handleBulkPlannedPriority,
    handleBulkTier,
  };
}
