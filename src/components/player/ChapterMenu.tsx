import { BookMarked, Check } from "lucide-react";
import { cn } from "@/lib/utils";
import { Tooltip } from "@/components/ui/tooltip";
import { currentChapterIndex, type Chapter } from "@/lib/player/chapters";
import { formatTime } from "./ControlBar";
import PlayerDockedPanel from "./PlayerDockedPanel";

interface ChapterMenuProps {
  chapters: readonly Chapter[];
  /** Current playback position in ms (highlights the chapter being played). */
  positionMs: number;
  /** Jumps to a chapter start time in ms. */
  onSelect: (timeMs: number) => void;
  onClose: () => void;
}

/**
 * Chapter list panel (D3). Docked right like the subtitle / audio panels so
 * the video stays visible while skipping between chapters. The current
 * chapter is highlighted from the live playback position.
 */
export default function ChapterMenu({
  chapters,
  positionMs,
  onSelect,
  onClose,
}: ChapterMenuProps) {
  const current = currentChapterIndex(chapters, positionMs);

  return (
    <PlayerDockedPanel
      onClose={onClose}
      closeLabel="Close chapter list"
      bodyRole="dialog"
      bodyLabel="Chapters"
      header={
        <h2 className="flex min-w-0 items-center gap-2 px-1.5 text-[13px] font-medium text-zinc-100">
          <BookMarked className="h-4 w-4 shrink-0 text-zinc-400" strokeWidth={1.75} />
          <span className="truncate">Chapters</span>
        </h2>
      }
    >
      {chapters.length === 0 ? (
        <p className="rounded-lg border border-white/5 bg-white/[0.03] px-3 py-3 text-xs text-zinc-400">
          This video has no chapters.
        </p>
      ) : (
        <div
          role="listbox"
          aria-label="Chapters"
          aria-activedescendant={current >= 0 ? `chapter-${current}` : undefined}
          className="flex flex-col gap-1"
        >
          {chapters.map((chapter) => {
            const active = chapter.index === current;
            return (
              <Tooltip
                key={`${chapter.index}-${chapter.timeMs}`}
                content={`Jump to ${formatTime(chapter.timeMs)} — ${chapter.title}`}
                side="left"
                className="w-full"
                multiline
              >
                <button
                  id={`chapter-${chapter.index}`}
                  type="button"
                  role="option"
                  aria-selected={active}
                  onClick={() => onSelect(chapter.timeMs)}
                  className={cn(
                    "flex w-full cursor-pointer items-center gap-3 rounded-lg border px-3 py-2 text-left transition-colors focus-visible:outline-none",
                    active
                      ? "border-emerald-500/40 bg-emerald-500/10"
                      : "border-white/5 bg-white/[0.03] hover:border-white/10 hover:bg-white/[0.06]",
                  )}
                >
                <span
                  className={cn(
                    "w-14 shrink-0 text-right text-[11px] tabular-nums",
                    active ? "text-emerald-300" : "text-zinc-500",
                  )}
                >
                  {formatTime(chapter.timeMs)}
                </span>
                <span
                  className={cn(
                    "min-w-0 flex-1 truncate text-[13px] font-medium",
                    active ? "text-emerald-200" : "text-zinc-100",
                  )}
                >
                  {chapter.title}
                </span>
                {active && (
                  <Check className="h-4 w-4 shrink-0 text-emerald-400" strokeWidth={2} />
                )}
                </button>
              </Tooltip>
            );
          })}
        </div>
      )}

      <p className="mt-auto pt-4 text-[11px] text-zinc-500">
        Click a chapter to jump there · Esc to close
      </p>
    </PlayerDockedPanel>
  );
}
