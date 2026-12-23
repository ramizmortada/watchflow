import { Maximize2, Pause, Play, X } from "lucide-react";

import type { PlayerSnapshot } from "@/lib/player/api";
import type { EpisodeTarget } from "@/lib/player/playlist";
import NextEpisodeCard from "./NextEpisodeCard";

export interface PlayerWindowMiniBarProps {
  mini: boolean;
  showChrome: boolean;
  miniBarShown: boolean;
  countdown: { key: string; target: EpisodeTarget; remaining: number } | null;
  headerTitle: string;
  handlePlayNextNow: () => void;
  handleFindEpisodeDownload: (season: number, episode: number) => void;
  handleCancelCountdown: () => void;
  handleTogglePlay: () => void;
  snap: PlayerSnapshot | null;
  setMiniMode: (next: boolean) => Promise<void>;
  handleClose: () => Promise<void>;
}

export default function PlayerWindowMiniBar(props: PlayerWindowMiniBarProps) {
  const {
    mini,
    showChrome,
    miniBarShown,
    countdown,
    headerTitle,
    handlePlayNextNow,
    handleFindEpisodeDownload,
    handleCancelCountdown,
    handleTogglePlay,
    snap,
    setMiniMode,
    handleClose,
  } = props;
  return (
    <>
      {/* Mini player hover bar (D4): 36 px strip along the bottom. It hides
          while playback continues so the video fills the whole small window,
          and comes back on pointer activity or whenever paused. */}
      {mini && showChrome && miniBarShown && (
        <div
          data-tauri-drag-region
          className="absolute inset-x-0 bottom-0 z-10 flex h-9 items-center gap-1 border-t border-white/10 bg-[#0b0b0c] pl-3 pr-1"
        >
          {countdown ? (
            <NextEpisodeCard
              mini
              remaining={countdown.remaining}
              target={countdown.target}
              onPlayNow={handlePlayNextNow}
              onFindDownload={() =>
                handleFindEpisodeDownload(
                  countdown.target.season,
                  countdown.target.episode,
                )
              }
              onCancel={handleCancelCountdown}
            />
          ) : (
            <span
              data-tauri-drag-region
              className="min-w-0 flex-1 truncate text-[11px] font-medium text-zinc-300"
            >
              {headerTitle}
            </span>
          )}
          <button
            type="button"
            onClick={handleTogglePlay}
            aria-label={snap?.paused ? "Play" : "Pause"}
            title={snap?.paused ? "Play" : "Pause"}
            className="inline-flex h-7 w-8 shrink-0 cursor-pointer items-center justify-center rounded text-zinc-200 transition-colors hover:bg-white/10 hover:text-white focus-visible:outline-none"
          >
            {snap?.paused ? (
              <Play className="h-3.5 w-3.5" strokeWidth={2} />
            ) : (
              <Pause className="h-3.5 w-3.5" strokeWidth={2} />
            )}
          </button>
          <button
            type="button"
            onClick={() => void setMiniMode(false)}
            aria-label="Restore player"
            title="Restore player"
            className="inline-flex h-7 w-8 shrink-0 cursor-pointer items-center justify-center rounded text-zinc-200 transition-colors hover:bg-white/10 hover:text-white focus-visible:outline-none"
          >
            <Maximize2 className="h-3.5 w-3.5" strokeWidth={1.75} />
          </button>
          <button
            type="button"
            onClick={handleClose}
            aria-label="Close player"
            title="Close player"
            className="inline-flex h-7 w-8 shrink-0 cursor-pointer items-center justify-center rounded text-zinc-200 transition-colors hover:bg-red-500/90 hover:text-white focus-visible:outline-none"
          >
            <X className="h-3.5 w-3.5" strokeWidth={1.75} />
          </button>
        </div>
      )}
    </>
  );
}
