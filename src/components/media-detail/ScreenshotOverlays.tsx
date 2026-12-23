import type { Dispatch, SetStateAction } from "react";
import { X } from "lucide-react";
import { localImageUrl } from "@/lib/api";
import { DeleteConfirmDialog } from "@/components/DeleteConfirmDialog";
import { Tooltip } from "@/components/ui/tooltip";
import type { Screenshot } from "@/types";
import { ScreenshotContextMenu } from "./ScreenshotContextMenu";
import { formatScreenshotDate, formatScreenshotPosition } from "./helpers";

export interface ScreenshotOverlaysProps {
  canResolveSource: (shot: Screenshot) => boolean;
  confirmDeleteScreenshots: () => Promise<void>;
  deletingScreenshots: boolean;
  lightboxScreenshot: Screenshot | null;
  openScreenshotAt: (shot: Screenshot) => void;
  openScreenshotLocation: (shot: Screenshot) => void;
  requestDeleteScreenshots: (ids: number[]) => void;
  screenshotDeleteIds: number[] | null;
  screenshotMenu: { x: number; y: number; shot: Screenshot } | null;
  screenshotTargetIds: (shot: Screenshot) => number[];
  setLightboxScreenshot: Dispatch<SetStateAction<Screenshot | null>>;
  setScreenshotDeleteIds: Dispatch<SetStateAction<number[] | null>>;
  setScreenshotMenu: Dispatch<SetStateAction<{ x: number; y: number; shot: Screenshot } | null>>;
}

export function ScreenshotOverlays({
  canResolveSource,
  confirmDeleteScreenshots,
  deletingScreenshots,
  lightboxScreenshot,
  openScreenshotAt,
  openScreenshotLocation,
  requestDeleteScreenshots,
  screenshotDeleteIds,
  screenshotMenu,
  screenshotTargetIds,
  setLightboxScreenshot,
  setScreenshotDeleteIds,
  setScreenshotMenu,
}: ScreenshotOverlaysProps) {
  return (
    <>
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
              onClick={() => {
                setLightboxScreenshot(null);
                setScreenshotMenu(null);
              }}
              onContextMenu={(event) => event.preventDefault()}
            >
              {/* D7: a compact preview card (not a near-fullscreen image). */}
              <div
                className="relative flex w-fit max-w-[min(760px,92vw)] flex-col rounded-2xl border border-white/10 bg-[#111113] p-3 shadow-2xl"
                onClick={(event) => event.stopPropagation()}
                onContextMenu={(event) => {
                  event.preventDefault();
                  event.stopPropagation();
                  setScreenshotMenu({
                    x: event.clientX,
                    y: event.clientY,
                    shot: lightboxScreenshot,
                  });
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
                      onClick={() => setLightboxScreenshot(null)}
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
          const hasTimestamp = Number.isFinite(shot.positionMs) && shot.positionMs >= 0;
          const canPlayAt = hasTimestamp && canResolveSource(shot);
          const deleteIds = screenshotTargetIds(shot);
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
              onClose={() => setScreenshotMenu(null)}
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
        onOpenChange={(open) => {
          if (!open && !deletingScreenshots) setScreenshotDeleteIds(null);
        }}
        onDeleteFiles={() => void confirmDeleteScreenshots()}
      />
    </>
  );
}
