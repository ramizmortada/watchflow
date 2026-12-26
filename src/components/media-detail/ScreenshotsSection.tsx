import { useEffect, useMemo, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import {
  CalendarClock,
  Check,
  CheckSquare,
  Clock,
  Square,
  Trash2,
  X,
} from "lucide-react";
import { api, localImageUrl } from "@/lib/api";
import { cn } from "@/lib/utils";
import { Button } from "@/components/ui/button";
import { SegmentedTabs } from "@/components/ui/segmented-tabs";
import { Tooltip } from "@/components/ui/tooltip";
import type { ToastContent } from "@/components/ui/toast";
import { DeleteConfirmDialog } from "@/components/DeleteConfirmDialog";
import type { MediaItem, Screenshot } from "@/types";
import { ScreenshotContextMenu } from "./ScreenshotContextMenu";
import {
  allScreenshotsSelected,
  formatScreenshotDate,
  formatScreenshotPosition,
  pruneScreenshotSelection,
  screenshotCanPlay,
  screenshotDeleteFollowup,
  screenshotDeleteResultMessage,
  screenshotEscapeAction,
  screenshotHasTimestamp,
  screenshotSurvivesDelete,
  screenshotTargetIds,
  sortScreenshots,
  toggleScreenshotSelectedId,
  type ScreenshotMenuState,
  type ScreenshotSort,
} from "./screenshotsRules";

export interface ScreenshotsSectionProps {
  active: boolean;
  canResolveSource: (shot: Screenshot) => boolean;
  item: MediaItem | null;
  mediaId: number | null;
  onPlayAt: (shot: Screenshot) => boolean;
  screenshots: Screenshot[];
  showToast: (input: ToastContent) => void;
}

type ScreenshotsSectionState = Pick<
  ScreenshotsSectionProps,
  "active" | "mediaId" | "onPlayAt" | "screenshots" | "showToast"
>;

/**
 * Owns the screenshots section's interaction state (D6/D7/D8): sort, preview,
 * context menu, multi-select, Escape precedence and deletion. Visual regions
 * are rendered by `ScreenshotsSection` from the returned view model.
 */
function useScreenshotsSection({
  active,
  mediaId,
  onPlayAt,
  screenshots,
  showToast,
}: ScreenshotsSectionState) {
  const queryClient = useQueryClient();
  const [screenshotSort, setScreenshotSort] = useState<ScreenshotSort>("taken");
  const sortedScreenshots = useMemo(
    () => sortScreenshots(screenshots, screenshotSort),
    [screenshots, screenshotSort],
  );
  const [lightboxScreenshot, setLightboxScreenshot] = useState<Screenshot | null>(null);
  const [screenshotMenu, setScreenshotMenu] = useState<ScreenshotMenuState | null>(null);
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
    setSelectedScreenshots((prev) => pruneScreenshotSelection(prev, screenshots));
  }, [screenshots]);
  useEffect(() => {
    if (!lightboxScreenshot && !screenshotMenu && !selectingScreenshots) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      const action = screenshotEscapeAction({
        deleteOpen: screenshotDeleteIds !== null,
        hasMenu: Boolean(screenshotMenu),
        hasLightbox: Boolean(lightboxScreenshot),
        selecting: selectingScreenshots,
      });
      // The delete confirmation dialog handles its own Esc.
      if (action === "ignore" || action === "none") return;
      event.stopPropagation();
      // Esc closes the context menu first, then the large preview, then
      // leaves screenshot selection.
      if (action === "menu") {
        setScreenshotMenu(null);
      } else if (action === "lightbox") {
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
  const openScreenshotPreview = (shot: Screenshot) => setLightboxScreenshot(shot);
  const closeScreenshotPreview = () => setLightboxScreenshot(null);
  const closePreviewAndMenu = () => {
    setLightboxScreenshot(null);
    setScreenshotMenu(null);
  };
  const openScreenshotMenu = (x: number, y: number, shot: Screenshot) =>
    setScreenshotMenu({ x, y, shot });
  const closeScreenshotMenu = () => setScreenshotMenu(null);
  const changeScreenshotSort = (next: ScreenshotSort) => setScreenshotSort(next);
  const clearScreenshotSelection = () => {
    setScreenshotSelectMode(false);
    setSelectedScreenshots(new Set());
  };
  const toggleScreenshotSelectionMode = () => {
    if (selectingScreenshots) clearScreenshotSelection();
    else setScreenshotSelectMode(true);
  };
  const enterScreenshotSelectMode = () => setScreenshotSelectMode(true);
  const toggleScreenshotSelected = (id: number) => {
    setSelectedScreenshots((prev) => toggleScreenshotSelectedId(prev, id));
  };
  const toggleSelectAllScreenshots = () => {
    setSelectedScreenshots(
      allScreenshotsSelected(sortedScreenshots, selectedScreenshots)
        ? new Set()
        : new Set(sortedScreenshots.map((shot) => shot.id)),
    );
  };
  const getScreenshotTargetIds = (shot: Screenshot): number[] =>
    screenshotTargetIds(selectedScreenshots, shot.id);
  /** Opens the confirm dialog for deleting the given screenshots. */
  const requestDeleteScreenshots = (ids: number[]) => {
    if (ids.length === 0) return;
    setScreenshotMenu(null);
    setLightboxScreenshot(null);
    setScreenshotDeleteIds(ids);
  };
  const handleScreenshotDeleteDialogOpenChange = (open: boolean) => {
    if (!open && !deletingScreenshots) setScreenshotDeleteIds(null);
  };
  const confirmDeleteScreenshots = async () => {
    const ids = screenshotDeleteIds ?? [];
    if (ids.length === 0) return;
    setDeletingScreenshots(true);
    try {
      const result = await api.deleteScreenshots(ids);
      setScreenshotDeleteIds(null);
      setLightboxScreenshot((prev) =>
        prev && !screenshotSurvivesDelete(prev.id, ids) ? null : prev,
      );
      const { remainingSelection, exitSelectMode } = screenshotDeleteFollowup(
        selectedScreenshots,
        ids,
      );
      setSelectedScreenshots(remainingSelection);
      if (exitSelectMode) setScreenshotSelectMode(false);
      await queryClient.invalidateQueries({
        queryKey: ["screenshots", mediaId],
      });
      showToast(screenshotDeleteResultMessage(result));
    } catch (err) {
      showToast(err instanceof Error ? err.message : String(err));
    } finally {
      setDeletingScreenshots(false);
    }
  };

  const allSelected = allScreenshotsSelected(sortedScreenshots, selectedScreenshots);

  // Leaving the Screenshots tab drops any active screenshot selection.
  useEffect(() => {
    if (active) return;
    setSelectedScreenshots((prev) => (prev.size === 0 ? prev : new Set()));
    setScreenshotSelectMode(false);
  }, [active]);

  /** D8: reopens a screenshot's video in the built-in player at its timestamp. */
  const openScreenshotAt = (shot: Screenshot) => {
    if (!screenshotHasTimestamp(shot.positionMs)) return;
    if (!onPlayAt(shot)) return;
    setScreenshotMenu(null);
    setLightboxScreenshot(null);
  };

  return {
    allScreenshotsSelected: allSelected,
    changeScreenshotSort,
    clearScreenshotSelection,
    closePreviewAndMenu,
    closeScreenshotMenu,
    closeScreenshotPreview,
    confirmDeleteScreenshots,
    deletingScreenshots,
    enterScreenshotSelectMode,
    getScreenshotTargetIds,
    handleScreenshotDeleteDialogOpenChange,
    lightboxScreenshot,
    openScreenshotAt,
    openScreenshotLocation,
    openScreenshotMenu,
    openScreenshotPreview,
    requestDeleteScreenshots,
    screenshotDeleteIds,
    screenshotMenu,
    screenshotSort,
    selectedScreenshots,
    selectingScreenshots,
    sortedScreenshots,
    toggleSelectAllScreenshots,
    toggleScreenshotSelected,
    toggleScreenshotSelectionMode,
  };
}

export function ScreenshotsSection({
  active,
  canResolveSource,
  item,
  screenshots,
  ...sectionState
}: ScreenshotsSectionProps) {
  const {
    allScreenshotsSelected,
    changeScreenshotSort,
    clearScreenshotSelection,
    closePreviewAndMenu,
    closeScreenshotMenu,
    closeScreenshotPreview,
    confirmDeleteScreenshots,
    deletingScreenshots,
    enterScreenshotSelectMode,
    getScreenshotTargetIds,
    handleScreenshotDeleteDialogOpenChange,
    lightboxScreenshot,
    openScreenshotAt,
    openScreenshotLocation,
    openScreenshotMenu,
    openScreenshotPreview,
    requestDeleteScreenshots,
    screenshotDeleteIds,
    screenshotMenu,
    screenshotSort,
    selectedScreenshots,
    selectingScreenshots,
    sortedScreenshots,
    toggleSelectAllScreenshots,
    toggleScreenshotSelected,
    toggleScreenshotSelectionMode,
  } = useScreenshotsSection({ active, screenshots, ...sectionState });

  return (
    <>
      {active && item && screenshots.length > 0 && (
        <div
          className="space-y-3"
          onContextMenu={(event) => event.preventDefault()}
        >
          {/* Sort filter on the left, with the select toggle right beside it. */}
          <div className="flex flex-wrap items-center gap-2">
            <SegmentedTabs
              ariaLabel="Sort screenshots"
              value={screenshotSort}
              onChange={changeScreenshotSort}
              items={[
                { id: "taken" as const, label: "Latest taken", Icon: CalendarClock },
                { id: "position" as const, label: "Video time", Icon: Clock },
              ]}
            />
            <Tooltip
              content={selectingScreenshots ? "Done selecting" : "Select screenshots"}
              side="top"
            >
              <Button
                type="button"
                size="icon"
                variant={selectingScreenshots ? "secondary" : "outline"}
                className={cn(
                  "h-8 w-8",
                  selectingScreenshots && "border-emerald-400/60 text-emerald-300",
                )}
                aria-label={
                  selectingScreenshots
                    ? "Done selecting screenshots"
                    : "Select screenshots"
                }
                aria-pressed={selectingScreenshots}
                onClick={toggleScreenshotSelectionMode}
              >
                <CheckSquare className="h-4 w-4" />
              </Button>
            </Tooltip>
          </div>
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4">
            {sortedScreenshots.map((shot) => {
              const src = localImageUrl(shot.filePath);
              if (!src) return null;
              const timeLabel = formatScreenshotPosition(shot.positionMs);
              const selected = selectedScreenshots.has(shot.id);
              return (
                <Tooltip
                  key={shot.id}
                  content={
                    selectingScreenshots
                      ? selected
                        ? "Deselect screenshot"
                        : "Select screenshot"
                      : `View screenshot at ${timeLabel}`
                  }
                  side="top"
                  className="flex w-full"
                >
                  <div className="group relative w-full">
                  <button
                    type="button"
                    onClick={() => {
                      if (selectingScreenshots) toggleScreenshotSelected(shot.id);
                      else openScreenshotPreview(shot);
                    }}
                    onContextMenu={(event) => {
                      event.preventDefault();
                      event.stopPropagation();
                      openScreenshotMenu(event.clientX, event.clientY, shot);
                    }}
                    aria-pressed={selectingScreenshots ? selected : undefined}
                    className={cn(
                      "w-full cursor-pointer overflow-hidden rounded-xl border bg-[hsl(var(--card))] text-left transition-colors focus-visible:outline-none",
                      selected
                        ? "border-emerald-400/70"
                        : "border-[hsl(var(--border))] hover:border-white/20",
                    )}
                  >
                  <div className="relative aspect-video overflow-hidden bg-black">
                    <img
                      src={src}
                      alt={`Screenshot at ${timeLabel}`}
                      loading="lazy"
                      draggable={false}
                      className="h-full w-full object-cover transition-transform duration-300 group-hover:scale-[1.03]"
                    />
                  </div>
                  <div className="flex items-center justify-between gap-2 px-3 py-2">
                    <span className="inline-flex shrink-0 items-center gap-1.5 text-xs font-medium tabular-nums text-[hsl(var(--foreground))]">
                      <Clock className="h-3.5 w-3.5 text-[hsl(var(--muted-foreground))]" />
                      {timeLabel}
                    </span>
                    <span className="truncate text-[11px] text-[hsl(var(--muted-foreground))]">
                      {formatScreenshotDate(shot.createdAt)}
                    </span>
                  </div>
                  </button>
                  <button
                    type="button"
                    onClick={(event) => {
                      event.stopPropagation();
                      enterScreenshotSelectMode();
                      toggleScreenshotSelected(shot.id);
                    }}
                    aria-label={
                      selected
                        ? `Deselect screenshot at ${timeLabel}`
                        : `Select screenshot at ${timeLabel}`
                    }
                    aria-pressed={selected}
                    className={cn(
                      "absolute left-2 top-2 z-10 inline-flex h-6 w-6 cursor-pointer items-center justify-center rounded-md border transition-all focus-visible:outline-none",
                      selected
                        ? "border-emerald-400 bg-emerald-500 text-zinc-950"
                        : "border-white/40 bg-black/60 text-transparent hover:border-white/80 hover:text-white/70",
                      selectingScreenshots
                        ? "opacity-100"
                        : "opacity-0 group-hover:opacity-100 focus-visible:opacity-100",
                    )}
                  >
                    <Check className="h-3.5 w-3.5" strokeWidth={2.5} />
                  </button>
                  </div>
                </Tooltip>
              );
            })}
          </div>

          {/* Floating selection bar (same pattern as the library / downloads bars) */}
          {selectingScreenshots && (
            <div
              data-selection-bar
              onClick={(event) => event.stopPropagation()}
              className="fixed bottom-5 left-1/2 z-40 flex max-w-[95vw] -translate-x-1/2 flex-nowrap items-center gap-1.5 overflow-visible whitespace-nowrap rounded-2xl border border-[hsl(var(--border))] bg-[hsl(var(--card))] px-2.5 py-1.5 shadow-[0_12px_32px_rgba(0,0,0,0.5)]"
            >
              <span className="inline-flex h-7 min-w-7 items-center justify-center gap-1 rounded-full bg-[hsl(var(--primary))]/15 px-2 font-mono text-xs font-semibold text-[hsl(var(--primary))] tabular-nums">
                {selectedScreenshots.size}
              </span>
              <Tooltip
                content={allScreenshotsSelected ? "Deselect All" : "Select All"}
                side="top"
              >
                <Button
                  type="button"
                  size="icon"
                  variant="outline"
                  className="h-8 w-8"
                  aria-label={
                    allScreenshotsSelected
                      ? "Deselect all screenshots"
                      : "Select all screenshots"
                  }
                  onClick={toggleSelectAllScreenshots}
                >
                  {allScreenshotsSelected ? (
                    <CheckSquare className="h-3.5 w-3.5 text-emerald-400" />
                  ) : (
                    <Square className="h-3.5 w-3.5" />
                  )}
                </Button>
              </Tooltip>
              <Tooltip
                content={
                  selectedScreenshots.size > 1
                    ? `Delete ${selectedScreenshots.size} screenshots`
                    : "Delete screenshot"
                }
                side="top"
              >
                <Button
                  type="button"
                  size="icon"
                  variant="destructive"
                  className="h-8 w-8"
                  aria-label="Delete selected screenshots"
                  disabled={selectedScreenshots.size === 0}
                  onClick={() =>
                    requestDeleteScreenshots(Array.from(selectedScreenshots))
                  }
                >
                  <Trash2 className="h-3.5 w-3.5" />
                </Button>
              </Tooltip>
              <Tooltip content="Exit Selection" side="top">
                <Button
                  type="button"
                  size="icon"
                  variant="ghost"
                  className="h-8 w-8"
                  aria-label="Exit selection"
                  onClick={clearScreenshotSelection}
                >
                  <X className="h-3.5 w-3.5" />
                </Button>
              </Tooltip>
            </div>
          )}
        </div>
      )}

      {lightboxScreenshot &&
        (() => {
          const src = localImageUrl(lightboxScreenshot.filePath);
          const timeLabel = formatScreenshotPosition(lightboxScreenshot.positionMs);
          return (
            <div
              role="dialog"
              aria-modal="true"
              aria-label="Screenshot preview"
              className="fixed inset-0 z-[100] flex items-center justify-center bg-black/70 p-6 backdrop-blur-sm"
              onClick={closePreviewAndMenu}
              onContextMenu={(event) => event.preventDefault()}
            >
              {/* D7: a compact preview card (not a near-fullscreen image). */}
              <div
                className="relative flex w-fit max-w-[min(760px,92vw)] flex-col rounded-2xl border border-white/10 bg-[#111113] p-3 shadow-2xl"
                onClick={(event) => event.stopPropagation()}
                onContextMenu={(event) => {
                  event.preventDefault();
                  event.stopPropagation();
                  openScreenshotMenu(event.clientX, event.clientY, lightboxScreenshot);
                }}
              >
                {src ? (
                  <img
                    src={src}
                    alt={`Screenshot at ${timeLabel}`}
                    draggable={false}
                    className="max-h-[min(62vh,520px)] max-w-full rounded-xl object-contain"
                  />
                ) : null}
                <div className="flex items-center justify-between gap-3 px-1 pt-2.5">
                  <p className="truncate text-xs tabular-nums text-zinc-300">
                    {timeLabel} - {formatScreenshotDate(lightboxScreenshot.createdAt)}
                  </p>
                  <Tooltip content="Close (Esc)" side="top">
                    <button
                      type="button"
                      onClick={closeScreenshotPreview}
                      aria-label="Close screenshot"
                      className="inline-flex h-7 w-7 shrink-0 cursor-pointer items-center justify-center rounded-md text-zinc-300 transition-colors hover:bg-white/10 hover:text-white focus-visible:outline-none"
                    >
                      <X className="h-4 w-4" strokeWidth={1.75} />
                    </button>
                  </Tooltip>
                </div>
              </div>
            </div>
          );
        })()}

      {screenshotMenu &&
        (() => {
          const shot = screenshotMenu.shot;
          const canPlayAt = screenshotCanPlay(shot, canResolveSource);
          const deleteIds = getScreenshotTargetIds(shot);
          return (
            <ScreenshotContextMenu
              x={screenshotMenu.x}
              y={screenshotMenu.y}
              onPlayAt={canPlayAt ? () => openScreenshotAt(shot) : null}
              playAtLabel={
                canPlayAt
                  ? `Open in player at ${formatScreenshotPosition(shot.positionMs)}`
                  : null
              }
              onOpenLocation={() => openScreenshotLocation(shot)}
              onDelete={() => requestDeleteScreenshots(deleteIds)}
              deleteLabel={
                deleteIds.length > 1
                  ? `Delete ${deleteIds.length} screenshots`
                  : "Delete screenshot"
              }
              onClose={closeScreenshotMenu}
            />
          );
        })()}

      <DeleteConfirmDialog
        open={screenshotDeleteIds !== null}
        busy={deletingScreenshots}
        title={
          (screenshotDeleteIds?.length ?? 0) > 1
            ? `Delete ${screenshotDeleteIds?.length} screenshots`
            : "Delete screenshot"
        }
        description="This permanently removes the PNG file from disk and from this title's Screenshots tab."
        deleteFilesLabel={
          (screenshotDeleteIds?.length ?? 0) > 1
            ? `Delete ${screenshotDeleteIds?.length} Screenshots`
            : "Delete Screenshot"
        }
        onOpenChange={handleScreenshotDeleteDialogOpenChange}
        onDeleteFiles={() => void confirmDeleteScreenshots()}
      />
    </>
  );
}
