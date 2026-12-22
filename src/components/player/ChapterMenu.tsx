import { Check, ListVideo, X } from "lucide-react";
import { cn } from "@/lib/utils";
import { currentChapterIndex, type Chapter } from "@/lib/player/chapters";
import { formatTime } from "./ControlBar";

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
    <div
      data-picker-bounds
      className="absolute bottom-[4.5rem] right-0 top-12 z-20 w-[22rem] overflow-y-auto border-l border-white/5 bg-[#0b0b0c] shadow-[-16px_0_32px_rgba(0,0,0,0.35)]"
    >
      <div className="flex min-h-full w-full flex-col px-4 py-4">
        <div className="mb-3 flex items-center justify-between gap-3">
          <h2 className="flex items-center gap-2 text-[13px] font-medium text-zinc-100">
            <ListVideo className="h-4 w-4 text-zinc-400" strokeWidth={1.75} />
            Chapters
          </h2>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close chapter list"
            title="Close (Esc)"
            className="inline-flex h-8 w-8 shrink-0 cursor-pointer items-center justify-center rounded-md text-zinc-300 transition-colors hover:bg-white/10 hover:text-white focus-visible:outline-none"
          >
            <X className="h-4 w-4" strokeWidth={1.75} />
          </button>
        </div>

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
                <button
                  key={`${chapter.index}-${chapter.timeMs}`}
                  id={`chapter-${chapter.index}`}
                  type="button"
                  role="option"
                  aria-selected={active}
                  onClick={() => onSelect(chapter.timeMs)}
                  title={`Jump to ${formatTime(chapter.timeMs)} — ${chapter.title}`}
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
              );
            })}
          </div>
        )}

        <p className="mt-auto pt-4 text-[11px] text-zinc-500">
          Click a chapter to jump there · Esc to close
        </p>
      </div>
    </div>
  );
}
