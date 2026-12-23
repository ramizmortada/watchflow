import type { Dispatch, SetStateAction } from "react";
import type { QueryClient } from "@tanstack/react-query";

import { api } from "@/lib/api";
import { showAppToast } from "@/components/ui/toast";
import { TIER_CONFIG } from "@/lib/tiers";
import type { MediaItem, ScanProgress, Tier, TrackStatus } from "@/types";
import type { NavTab } from "./appHelpers";

export interface DiskDeleteTarget {
  ids: number[];
  title: string;
  description: string;
  fileNames: string[];
}

type ScanTarget = "movie" | "tv" | "all" | null;

export interface LibraryBulkActionsParams {
  tab: NavTab;
  paginatedItems: MediaItem[];
  selectedIds: Set<number>;
  setSelectedIds: Dispatch<SetStateAction<Set<number>>>;
  setSelectionMode: Dispatch<SetStateAction<boolean>>;
  lastSelectedIdRef: { current: number | null };
  scanning: boolean;
  bulkBusy: boolean;
  setBulkBusy: Dispatch<SetStateAction<boolean>>;
  setScanTarget: Dispatch<SetStateAction<ScanTarget>>;
  setScanProgress: Dispatch<SetStateAction<ScanProgress | null>>;
  setDiskDeleteTarget: Dispatch<SetStateAction<DiskDeleteTarget | null>>;
  queryClient: QueryClient;
}

export interface LibraryBulkActionsResult {
  toggleSelectId: (id: number, shiftKey?: boolean) => void;
  clearSelection: () => void;
  refreshAllLists: () => Promise<void>;
  handleRematchItems: (ids: number[]) => Promise<void>;
  handleRemoveFromLibrary: (ids: number[]) => Promise<void>;
  openDiskDeleteConfirm: (targets: { id: number; title: string }[]) => Promise<void>;
  handleDeleteFromDisk: (ids: number[]) => Promise<void>;
  handleBulkClearTracking: (ids: number[]) => Promise<void>;
  handleBulkTrackStatus: (status: TrackStatus | "revisit") => Promise<void>;
  handleBulkPlannedPriority: (
    priority: "up_next" | "high" | "normal" | "remove",
  ) => Promise<void>;
  handleBulkTier: (tier: Tier | "clear") => Promise<void>;
}

/**
 * Selection and bulk library actions for `App.tsx`. Calls no React hooks; the
 * caller owns the selection, scan-progress and disk-delete state.
 */
export function useLibraryBulkActions(
  params: LibraryBulkActionsParams,
): LibraryBulkActionsResult {
  const {
    tab,
    paginatedItems,
    selectedIds,
    setSelectedIds,
    setSelectionMode,
    lastSelectedIdRef,
    scanning,
    bulkBusy,
    setBulkBusy,
    setScanTarget,
    setScanProgress,
    setDiskDeleteTarget,
    queryClient,
  } = params;

  function toggleSelectId(id: number, shiftKey?: boolean) {
    const prevAnchor = lastSelectedIdRef.current;
    if (shiftKey && prevAnchor !== null && tab === "library") {
      const startIdx = paginatedItems.findIndex((i) => i.id === prevAnchor);
      const endIdx = paginatedItems.findIndex((i) => i.id === id);
      if (startIdx !== -1 && endIdx !== -1) {
        const [lo, hi] = startIdx <= endIdx ? [startIdx, endIdx] : [endIdx, startIdx];
        const rangeIds = paginatedItems.slice(lo, hi + 1).map((i) => i.id);
        setSelectedIds((prev) => {
          const next = new Set(prev);
          for (const rid of rangeIds) next.add(rid);
          if (next.size > 0) setSelectionMode(true);
          return next;
        });
        lastSelectedIdRef.current = id;
        return;
      }
    }
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) {
        next.delete(id);
      } else {
        next.add(id);
      }
      if (next.size > 0) setSelectionMode(true);
      return next;
    });
    lastSelectedIdRef.current = id;
  }

  function clearSelection() {
    setSelectedIds(new Set());
    setSelectionMode(false);
    lastSelectedIdRef.current = null;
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
    setScanProgress({
      stage: isError ? "error" : "done",
      message,
      current: total,
      total,
    });
    if (!isError) {
      setTimeout(() => setScanProgress(null), 3000);
    }
  }

  async function handleRematchItems(ids: number[]) {
    if (scanning || ids.length === 0) return;
    setScanTarget("all");
    setScanProgress({
      stage: "matching",
      message: `Re-matching ${ids.length} item(s)...`,
      current: 0,
      total: ids.length,
    });
    try {
      await api.rematchItems(ids);
      await refreshAllLists();
    } catch (err) {
      setScanProgress({
        stage: "error",
        message: String(err),
        current: 0,
        total: 0,
      });
    } finally {
      setScanTarget(null);
    }
  }

  async function handleRemoveFromLibrary(ids: number[]) {
    if (bulkBusy || ids.length === 0) return;
    setBulkBusy(true);
    try {
      await api.removeMediaItems(ids, true);
      setSelectedIds((prev) => {
        const next = new Set(prev);
        for (const id of ids) next.delete(id);
        if (next.size === 0) setSelectionMode(false);
        return next;
      });
      await refreshAllLists();
      await queryClient.invalidateQueries({ queryKey: ["ignored-paths"] });
      showBulkFeedback(
        `Hidden ${ids.length} title(s) from library (files kept)`,
        ids.length,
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
    });
  }

  async function handleDeleteFromDisk(ids: number[]) {
    if (bulkBusy || ids.length === 0) return;
    setBulkBusy(true);
    try {
      const result = await api.deleteMediaFromDisk(ids);
      setSelectedIds((prev) => {
        const next = new Set(prev);
        for (const id of ids) next.delete(id);
        if (next.size === 0) setSelectionMode(false);
        return next;
      });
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
      setSelectedIds((prev) => {
        const next = new Set(prev);
        for (const id of ids) next.delete(id);
        if (next.size === 0) setSelectionMode(false);
        return next;
      });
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
    toggleSelectId,
    clearSelection,
    refreshAllLists,
    handleRematchItems,
    handleRemoveFromLibrary,
    openDiskDeleteConfirm,
    handleDeleteFromDisk,
    handleBulkClearTracking,
    handleBulkTrackStatus,
    handleBulkPlannedPriority,
    handleBulkTier,
  };
}
