import { useEffect, useMemo, useState } from "react";
import type { ToastContent } from "@/components/ui/toast";
import { useQueryClient } from "@tanstack/react-query";
import { api } from "@/lib/api";
import type { Screenshot } from "@/types";
import { sortScreenshots, type ScreenshotSort } from "./helpers";

export interface ScreenshotsStateProps {
  active: boolean;
  onPlayAt: (shot: Screenshot) => boolean;
  mediaId: number | null;
  screenshots: Screenshot[];
  showToast: (input: ToastContent) => void;
}

export function useScreenshotsState({
  active,
  mediaId,
  onPlayAt,
  screenshots,
  showToast,
}: ScreenshotsStateProps) {
  const queryClient = useQueryClient();
  const [screenshotSort, setScreenshotSort] = useState<ScreenshotSort>("taken");
  const sortedScreenshots = useMemo(
    () => sortScreenshots(screenshots, screenshotSort),
    [screenshots, screenshotSort],
  );
  const [lightboxScreenshot, setLightboxScreenshot] = useState<Screenshot | null>(null);
  const [screenshotMenu, setScreenshotMenu] = useState<{
    x: number;
    y: number;
    shot: Screenshot;
  } | null>(null);
  // D8: multi-select + delete for screenshots.
  const [selectedScreenshots, setSelectedScreenshots] = useState<Set<number>>(
    () => new Set(),
  );
  const [screenshotSelectMode, setScreenshotSelectMode] = useState(false);
  const [screenshotDeleteIds, setScreenshotDeleteIds] = useState<number[] | null>(null);
  const [deletingScreenshots, setDeletingScreenshots] = useState(false);
  /** Checkboxes show once select mode is on or at least one card is selected. */
  const selectingScreenshots = screenshotSelectMode || selectedScreenshots.size > 0;
  useEffect(() => {
    setLightboxScreenshot(null);
    setScreenshotMenu(null);
    setSelectedScreenshots(new Set());
    setScreenshotSelectMode(false);
    setScreenshotDeleteIds(null);
  }, [mediaId]);
  // Drop ids that no longer exist (e.g. after a delete or a new capture).
  useEffect(() => {
    setSelectedScreenshots((prev) => {
      if (prev.size === 0) return prev;
      const alive = new Set(screenshots.map((shot) => shot.id));
      const next = new Set<number>();
      prev.forEach((id) => {
        if (alive.has(id)) next.add(id);
      });
      return next.size === prev.size ? prev : next;
    });
  }, [screenshots]);
  useEffect(() => {
    if (!lightboxScreenshot && !screenshotMenu && !selectingScreenshots) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      // The delete confirmation dialog handles its own Esc.
      if (screenshotDeleteIds !== null) return;
      event.stopPropagation();
      // Esc closes the context menu first, then the large preview, then
      // leaves screenshot selection.
      if (screenshotMenu) {
        setScreenshotMenu(null);
      } else if (lightboxScreenshot) {
        setLightboxScreenshot(null);
      } else {
        setScreenshotSelectMode(false);
        setSelectedScreenshots(new Set());
      }
    };
    window.addEventListener("keydown", onKeyDown, true);
    return () => window.removeEventListener("keydown", onKeyDown, true);
  }, [
    lightboxScreenshot,
    screenshotMenu,
    selectingScreenshots,
    screenshotDeleteIds,
  ]);
  /** Shows a screenshot's PNG in File Explorer (D7 context menu). */
  const openScreenshotLocation = (shot: Screenshot) => {
    void api.openInExplorer(shot.filePath).catch((err) => {
      showToast(err instanceof Error ? err.message : String(err));
    });
  };
  const clearScreenshotSelection = () => {
    setScreenshotSelectMode(false);
    setSelectedScreenshots(new Set());
  };
  const toggleScreenshotSelected = (id: number) => {
    setSelectedScreenshots((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };
  /**
   * Ids a context-menu action targets: every selected card when the clicked
   * card is part of the selection, otherwise just the clicked card.
   */
  const screenshotTargetIds = (shot: Screenshot): number[] =>
    selectedScreenshots.has(shot.id) && selectedScreenshots.size > 0
      ? Array.from(selectedScreenshots)
      : [shot.id];
  /** Opens the confirm dialog for deleting the given screenshots. */
  const requestDeleteScreenshots = (ids: number[]) => {
    if (ids.length === 0) return;
    setScreenshotMenu(null);
    setLightboxScreenshot(null);
    setScreenshotDeleteIds(ids);
  };
  const confirmDeleteScreenshots = async () => {
    const ids = screenshotDeleteIds ?? [];
    if (ids.length === 0) return;
    setDeletingScreenshots(true);
    try {
      const result = await api.deleteScreenshots(ids);
      setScreenshotDeleteIds(null);
      setLightboxScreenshot((prev) =>
        prev && ids.includes(prev.id) ? null : prev,
      );
      const remainingSelection = Array.from(selectedScreenshots).filter(
        (id) => !ids.includes(id),
      );
      setSelectedScreenshots(new Set(remainingSelection));
      if (remainingSelection.length === 0) setScreenshotSelectMode(false);
      await queryClient.invalidateQueries({
        queryKey: ["screenshots", mediaId],
      });
      if (result.failed > 0) {
        showToast(
          result.deleted > 0
            ? `Deleted ${result.deleted} screenshot${result.deleted === 1 ? "" : "s"}; ${result.failed} could not be removed.`
            : `Could not delete ${result.failed} screenshot${result.failed === 1 ? "" : "s"}.`,
        );
      } else {
        showToast(
          `Deleted ${result.deleted} screenshot${result.deleted === 1 ? "" : "s"}`,
        );
      }
    } catch (err) {
      showToast(err instanceof Error ? err.message : String(err));
    } finally {
      setDeletingScreenshots(false);
    }
  };

  const allScreenshotsSelected =
    sortedScreenshots.length > 0 &&
    sortedScreenshots.every((shot) => selectedScreenshots.has(shot.id));

  // Leaving the Screenshots tab drops any active screenshot selection.
  useEffect(() => {
    if (active) return;
    setSelectedScreenshots((prev) => (prev.size === 0 ? prev : new Set()));
    setScreenshotSelectMode(false);
  }, [active]);

  /** D8: reopens a screenshot's video in the built-in player at its timestamp. */
  const openScreenshotAt = (shot: Screenshot) => {
    if (!Number.isFinite(shot.positionMs) || shot.positionMs < 0) return;
    if (!onPlayAt(shot)) return;
    setScreenshotMenu(null);
    setLightboxScreenshot(null);
  };

  return {
    allScreenshotsSelected,
    clearScreenshotSelection,
    confirmDeleteScreenshots,
    deletingScreenshots,
    lightboxScreenshot,
    openScreenshotAt,
    openScreenshotLocation,
    requestDeleteScreenshots,
    screenshotDeleteIds,
    screenshotMenu,
    screenshotSort,
    screenshotTargetIds,
    screenshots,
    selectedScreenshots,
    selectingScreenshots,
    setLightboxScreenshot,
    setScreenshotDeleteIds,
    setScreenshotMenu,
    setScreenshotSelectMode,
    setScreenshotSort,
    setSelectedScreenshots,
    sortedScreenshots,
    toggleScreenshotSelected,
  };
}
