import { Play, X } from "lucide-react";
import type { EpisodeTarget } from "@/lib/player/playlist";
import { cn } from "@/lib/utils";

interface NextEpisodeCardProps {
  /** Seconds left before the next episode starts. */
  remaining: number;
  target: EpisodeTarget;
  /** Plays the next episode immediately. */
  onPlayNow: () => void;
  /** Opens the title's download options for a missing episode. */
  onFindDownload: () => void;
  /** Cancels auto-advance for this playback session. */
  onCancel: () => void;
  /** Compact variant for the mini player's hover bar. */
  mini?: boolean;
}

export function episodeCode(season: number, episode: number): string {
  return `S${String(season).padStart(2, "0")}E${String(episode).padStart(2, "0")}`;
}

/**
 * End-of-episode countdown (E5). The normal player draws the countdown as an
 * mpv overlay card over the bottom-right of the video (`overlayCards.ts`,
 * Round 4); this component is the compact DOM variant used in the mini
 * player's hover bar, which sits below the video host. Offers Play now /
 * Cancel; when the next episode is not on disk it offers Find download
 * instead of auto-advancing.
 */
export default function NextEpisodeCard({
  remaining,
  target,
  onPlayNow,
  onFindDownload,
  onCancel,
  mini = false,
}: NextEpisodeCardProps) {
  const code = episodeCode(target.season, target.episode);
  const missing = !target.filePath;
  return (
    <div
      role="status"
      className={cn(
        "pointer-events-auto flex items-center gap-2 text-xs text-zinc-200",
        mini
          ? "min-w-0 flex-1"
          : "rounded-xl border border-white/10 bg-[#141416] px-3 py-2 shadow-[0_12px_32px_rgba(0,0,0,0.5)]",
      )}
    >
      <span className="min-w-0 flex-1 truncate">
        {missing ? (
          <>
            <span className="text-zinc-300">Not downloaded</span>
            <span className="ml-1.5 text-zinc-500">· {code}</span>
          </>
        ) : mini ? (
          <>
            Next in <span className="tabular-nums">{Math.max(0, remaining)}</span>
            <span className="ml-1 text-zinc-500">· {code}</span>
          </>
        ) : (
          <>
            Next episode in <span className="tabular-nums">{Math.max(0, remaining)}</span>
          </>
        )}
      </span>
      {!mini && !missing && (
        <span className="min-w-0 max-w-[12rem] truncate text-[11px] text-zinc-500">
          {code} · {target.name}
        </span>
      )}
      {missing ? (
        <button
          type="button"
          onClick={onFindDownload}
          className="shrink-0 cursor-pointer rounded-md border border-emerald-400/40 bg-emerald-500/10 px-2 py-1 text-[11px] font-semibold text-emerald-200 transition-colors hover:bg-emerald-500/20 focus-visible:outline-none"
        >
          Find download
        </button>
      ) : (
        <button
          type="button"
          onClick={onPlayNow}
          aria-label="Play next episode now"
          className="inline-flex shrink-0 cursor-pointer items-center gap-1 rounded-md border border-emerald-400/40 bg-emerald-500/10 px-2 py-1 text-[11px] font-semibold text-emerald-200 transition-colors hover:bg-emerald-500/20 focus-visible:outline-none"
        >
          {mini ? (
            <Play className="h-3 w-3 fill-current" strokeWidth={2} />
          ) : (
            "Play now"
          )}
        </button>
      )}
      <button
        type="button"
        onClick={onCancel}
        aria-label="Cancel auto-advance"
        title="Cancel (Esc)"
        className="inline-flex shrink-0 cursor-pointer items-center gap-1 rounded-md px-1.5 py-1 text-[11px] font-medium text-zinc-400 transition-colors hover:bg-white/10 hover:text-white focus-visible:outline-none"
      >
        {mini ? <X className="h-3.5 w-3.5" strokeWidth={1.75} /> : "Cancel"}
      </button>
    </div>
  );
}
