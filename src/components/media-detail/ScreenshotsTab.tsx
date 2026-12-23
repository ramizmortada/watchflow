import type { Dispatch, SetStateAction } from "react";
import {
  CalendarClock,
  Check,
  CheckSquare,
  Clock,
  Square,
  Trash2,
  X,
} from "lucide-react";
import { localImageUrl } from "@/lib/api";
import { cn } from "@/lib/utils";
import { Button } from "@/components/ui/button";
import { SegmentedTabs } from "@/components/ui/segmented-tabs";
import { Tooltip } from "@/components/ui/tooltip";
import type { MediaItem, Screenshot } from "@/types";
import { formatScreenshotDate, formatScreenshotPosition, type ScreenshotSort } from "./helpers";

export interface ScreenshotsTabViewProps {
  active: boolean;
  allScreenshotsSelected: boolean;
  clearScreenshotSelection: () => void;
  item: MediaItem | null;
  requestDeleteScreenshots: (ids: number[]) => void;
  screenshotSort: ScreenshotSort;
  screenshots: Screenshot[];
  selectedScreenshots: Set<number>;
  selectingScreenshots: boolean;
  setLightboxScreenshot: Dispatch<SetStateAction<Screenshot | null>>;
  setScreenshotMenu: Dispatch<SetStateAction<{ x: number; y: number; shot: Screenshot } | null>>;
  setScreenshotSelectMode: Dispatch<SetStateAction<boolean>>;
  setScreenshotSort: Dispatch<SetStateAction<ScreenshotSort>>;
  setSelectedScreenshots: Dispatch<SetStateAction<Set<number>>>;
  sortedScreenshots: Screenshot[];
  toggleScreenshotSelected: (id: number) => void;
}

export function ScreenshotsTab({
  active,
  allScreenshotsSelected,
  clearScreenshotSelection,
  item,
  requestDeleteScreenshots,
  screenshotSort,
  screenshots,
  selectedScreenshots,
  selectingScreenshots,
  setLightboxScreenshot,
  setScreenshotMenu,
  setScreenshotSelectMode,
  setScreenshotSort,
  setSelectedScreenshots,
  sortedScreenshots,
  toggleScreenshotSelected,
}: ScreenshotsTabViewProps) {
  return (
    <>
      {active && item && screenshots.length > 0 && (
        <div
          className="space-y-3"
          onContextMenu={(event) => event.preventDefault()}
        >
          <div className="flex flex-wrap items-center justify-between gap-2">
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
                onClick={() => {
                  if (selectingScreenshots) clearScreenshotSelection();
                  else setScreenshotSelectMode(true);
                }}
              >
                <CheckSquare className="h-4 w-4" />
              </Button>
            </Tooltip>
            <SegmentedTabs
              ariaLabel="Sort screenshots"
              value={screenshotSort}
              onChange={setScreenshotSort}
              items={[
                { id: "taken" as const, label: "Latest taken", Icon: CalendarClock },
                { id: "position" as const, label: "Video time", Icon: Clock },
              ]}
            />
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
                      else setLightboxScreenshot(shot);
                    }}
                    onContextMenu={(event) => {
                      event.preventDefault();
                      event.stopPropagation();
                      setScreenshotMenu({ x: event.clientX, y: event.clientY, shot });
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
                      setScreenshotSelectMode(true);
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
                  onClick={() =>
                    setSelectedScreenshots(
                      allScreenshotsSelected
                        ? new Set()
                        : new Set(sortedScreenshots.map((shot) => shot.id)),
                    )
                  }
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
    </>
  );
}
