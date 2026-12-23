import { useState } from "react";
import {
  BookMarked,
  Captions,
  Download,
  FolderOpen,
  Keyboard,
  ListVideo,
  Loader2,
  Pause,
  Play,
  RotateCcw,
  RotateCw,
  SlidersHorizontal,
  Square,
  Volume1,
  Volume2,
  VolumeX,
} from "lucide-react";
import type { PlayerSnapshot } from "@/lib/player/api";
import { chapterAt, type Chapter } from "@/lib/player/chapters";
import type { StreamBufferStatus } from "@/types";
import SeekBar from "./SeekBar";

interface ControlBarProps {
  snap: PlayerSnapshot;
  /** Live position from mpv in ms (already adjusted by the parent's seek hold). */
  positionMs: number;
  durationMs: number;
  /** Buffered position in ms (>= positionMs), or equal to positionMs when unknown. */
  bufferedMs: number;
  /** Chapters of the loaded file (ticks on the seek bar + hovered chapter name). */
  chapters?: readonly Chapter[];
  dragging: boolean;
  onDraggingChange: (dragging: boolean) => void;
  busyLabel: string | null;
  /** Short-lived footer notice (e.g. "Subtitles: English") replacing "Finished" while shown. */
  notice: string | null;
  /** Opens the native file picker (footer button, after the ±10 s seeks). */
  onOpenFile: () => void;
  /** True while the file picker is resolving a chosen path. */
  loadingFile: boolean;
  /** True while the Subtitles docked panel is open. */
  subtitlesOpen: boolean;
  /** True while the Playback docked panel (audio, speed, seek, screenshots) is open. */
  playbackOpen: boolean;
  /** True while the Playlist docked panel is open. */
  playlistOpen: boolean;
  /** Shows the Playlist button (tracked TV episodes only, E4). */
  showPlaylist: boolean;
  /** True while the Chapters docked panel is open. */
  chaptersOpen: boolean;
  /** True while the Shortcuts panel is open. */
  shortcutsOpen: boolean;
  onTogglePlayback: () => void;
  onTogglePlaylist: () => void;
  onToggleChapters: () => void;
  onToggleShortcuts: () => void;
  /** Shows the stop/start-over button (a source with a backtracked media item is loaded). */
  showStop: boolean;
  /** Clears the bookmark and plays from the beginning. */
  onStop: () => void;
  onSeek: (ms: number) => void;
  onTogglePlay: () => void;
  onSeekBy: (seconds: number) => void;
  onToggleSubtitles: () => void;
  onVolumeChange: (volume: number) => void;
  onToggleMute: () => void;
  /** Live status of the download backing the stream, when streaming. */
  streamStatus?: StreamBufferStatus | null;
  /** True while a stream pause / resume request is in flight. */
  streamBusy?: boolean;
  /** Pauses or resumes the stream's download and playback together. */
  onToggleStream?: () => void;
}

type StreamPhase = "active" | "paused" | "done" | "terminal";

function streamPhaseOf(status: StreamBufferStatus): StreamPhase {
  const state = status.state.toLowerCase();
  if (state === "missing" || state === "error") return "terminal";
  if (state === "pausedup" || state === "uploading") return "done";
  if (state === "pauseddl" || state === "stoppeddl") return "paused";
  return "active";
}

function streamStatusLabel(status: StreamBufferStatus): string {
  const phase = streamPhaseOf(status);
  const state = status.state.toLowerCase();
  if (state === "missing") {
    return status.error_message || "Download removed";
  }
  if (state === "error") {
    return status.error_message || "Download failed";
  }
  if (phase === "done") return "Download complete";
  if (phase === "paused") return "Stream paused";
  if (state === "checkingdl") return "Checking download…";
  if (state === "connecting") return "Connecting…";
  const pct = Math.round(
    Math.min(100, Math.max(0, status.download_pct ?? status.progress_pct)),
  );
  return `Downloading ${pct}%`;
}

const iconButton =
  "inline-flex h-9 w-9 shrink-0 cursor-pointer items-center justify-center rounded-md text-zinc-200 transition-colors hover:bg-white/10 hover:text-white focus-visible:outline-none disabled:cursor-default disabled:opacity-35 disabled:hover:bg-transparent";

export function formatTime(ms: number): string {
  if (!Number.isFinite(ms) || ms < 0) ms = 0;
  const total = Math.floor(ms / 1000);
  const hours = Math.floor(total / 3600);
  const minutes = Math.floor((total % 3600) / 60);
  const seconds = total % 60;
  const mm = hours > 0 ? String(minutes).padStart(2, "0") : String(minutes);
  const ss = String(seconds).padStart(2, "0");
  return hours > 0 ? `${hours}:${mm}:${ss}` : `${mm}:${ss}`;
}

/**
 * Bottom control bar (A6). Layout B: this bar lives *below* the native video
 * host, never over it, so every control is plain DOM in the reserved 64 px.
 * E6: fullscreen moved to the header, Open file moved here (after the ±10 s
 * seeks), Playlist (TV) added and Chapters uses the BookMarked icon.
 */
export default function ControlBar({
  snap,
  positionMs,
  durationMs,
  bufferedMs,
  chapters = [],
  dragging,
  onDraggingChange,
  busyLabel,
  notice,
  onOpenFile,
  loadingFile,
  subtitlesOpen,
  playbackOpen,
  playlistOpen,
  showPlaylist,
  chaptersOpen,
  shortcutsOpen,
  onTogglePlayback,
  onTogglePlaylist,
  onToggleChapters,
  onToggleShortcuts,
  showStop,
  onStop,
  onSeek,
  onTogglePlay,
  onSeekBy,
  onToggleSubtitles,
  onVolumeChange,
  onToggleMute,
  streamStatus,
  streamBusy = false,
  onToggleStream,
}: ControlBarProps) {
  const [hoverMs, setHoverMs] = useState<number | null>(null);
  const streamPhase = streamStatus ? streamPhaseOf(streamStatus) : null;

  // Until mpv reports the file as loaded, only replaying an ended file is
  // allowed; an error disables playback controls entirely.
  const ended = snap.eofReached && !snap.loaded && !snap.error;
  const ready = snap.loaded || ended;
  const controlsDisabled = !ready || !!snap.error;

  const shownMs = dragging && hoverMs !== null ? hoverMs : positionMs;
  const shownBuffered = Math.max(bufferedMs, shownMs);
  const duration = Math.max(0, durationMs || snap.durationMs || 0);
  const volume = Math.min(100, Math.max(0, Math.round(snap.volume)));
  const muted = snap.muted || volume === 0;
  const VolumeIcon = muted ? VolumeX : volume < 50 ? Volume1 : Volume2;
  const hoverChapter =
    hoverMs !== null && chapters.length > 0 ? chapterAt(chapters, hoverMs) : null;

  return (
    <footer className="absolute inset-x-0 bottom-0 z-10 flex h-[4.5rem] flex-col border-t border-white/5 bg-[#0b0b0c]">
      <div className="px-4 pt-1">
        <SeekBar
          positionMs={shownMs}
          durationMs={duration}
          bufferedMs={shownBuffered}
          chapters={chapters}
          disabled={!snap.loaded || !!snap.error || duration <= 0}
          onSeek={onSeek}
          onDraggingChange={(next) => {
            if (!next) setHoverMs(null);
            onDraggingChange(next);
          }}
          onHoverChange={setHoverMs}
        />
      </div>

      {/* 72 px footer = 4 px top + 20 px seek bar + 36 px buttons + 12 px below. */}
      <div className="flex min-h-0 flex-1 items-center gap-0.5 px-2 pb-3">
        <button
          type="button"
          onClick={onTogglePlay}
          disabled={controlsDisabled}
          aria-label={snap.paused || ended ? "Play" : "Pause"}
          title={snap.paused || ended ? "Play" : "Pause"}
          className={`${iconButton} text-white`}
        >
          {snap.paused || ended ? (
            <Play className="h-[18px] w-[18px] fill-current" strokeWidth={1.5} />
          ) : (
            <Pause className="h-[18px] w-[18px] fill-current" strokeWidth={1.5} />
          )}
        </button>

        {showStop && (
          <button
            type="button"
            onClick={onStop}
            aria-label="Start over"
            title="Start over — clear the bookmark and play from the beginning"
            className={`${iconButton} relative`}
          >
            <Square className="h-3.5 w-3.5 fill-current" strokeWidth={1.75} />
          </button>
        )}

        <button
          type="button"
          onClick={() => onSeekBy(-10)}
          disabled={controlsDisabled}
          aria-label="Back 10 seconds"
          title="Back 10 seconds"
          className={`${iconButton} relative`}
        >
          <RotateCcw className="h-[18px] w-[18px]" strokeWidth={1.75} />
          <span className="pointer-events-none absolute text-[8px] font-bold leading-none">10</span>
        </button>

        <button
          type="button"
          onClick={() => onSeekBy(10)}
          disabled={controlsDisabled}
          aria-label="Forward 10 seconds"
          title="Forward 10 seconds"
          className={`${iconButton} relative`}
        >
          <RotateCw className="h-[18px] w-[18px]" strokeWidth={1.75} />
          <span className="pointer-events-none absolute text-[8px] font-bold leading-none">10</span>
        </button>

        <button
          type="button"
          onClick={onOpenFile}
          disabled={loadingFile}
          aria-label="Open file"
          title="Open file"
          className={iconButton}
        >
          {loadingFile ? (
            <Loader2 className="h-[18px] w-[18px] animate-spin" strokeWidth={1.75} />
          ) : (
            <FolderOpen className="h-[18px] w-[18px]" strokeWidth={1.75} />
          )}
        </button>

        <div
          className="ml-2 flex shrink-0 items-baseline gap-1 text-[12px] tabular-nums text-zinc-300"
          title="Position / duration"
        >
          <span className={hoverMs !== null ? "text-white" : undefined}>{formatTime(shownMs)}</span>
          <span className="text-zinc-600">/</span>
          <span className="text-zinc-400">{formatTime(duration)}</span>
          {hoverChapter && (
            <span className="ml-1.5 max-w-[11rem] truncate text-[11px] text-zinc-500">
              {hoverChapter.title}
            </span>
          )}
        </div>

        {busyLabel && (
          <span className="ml-3 inline-flex shrink-0 items-center gap-1.5 text-xs text-zinc-400">
            <Loader2 className="h-3.5 w-3.5 animate-spin" strokeWidth={1.75} />
            {busyLabel}
          </span>
        )}
        {notice && !busyLabel && (
          <span className="ml-3 min-w-0 shrink truncate text-xs text-zinc-400" role="status">
            {notice}
          </span>
        )}
        {ended && !busyLabel && !notice && (
          <span className="ml-3 shrink-0 text-xs text-zinc-500">Finished</span>
        )}

        <div className="min-w-2 flex-1" />

        {streamStatus && streamPhase && (
          <div className="mr-1 flex shrink-0 items-center gap-1.5">
            <span
              role="status"
              title={
                streamStatus.error_message ??
                "Status of the download behind this stream"
              }
              className={`inline-flex max-w-[13rem] items-center gap-1.5 rounded-full border px-2 py-0.5 text-[11px] font-medium ${
                streamPhase === "paused"
                  ? "border-amber-400/25 bg-amber-400/10 text-amber-300"
                  : streamPhase === "terminal"
                    ? "border-red-500/30 bg-red-500/10 text-red-300"
                    : streamPhase === "done"
                      ? "border-emerald-400/25 bg-emerald-400/10 text-emerald-300"
                      : "border-white/10 bg-white/[0.06] text-zinc-300"
              }`}
            >
              {streamPhase === "active" &&
                (streamStatus.state.toLowerCase() === "connecting" ||
                streamStatus.state.toLowerCase() === "checkingdl" ? (
                  <Loader2 className="h-3 w-3 shrink-0 animate-spin" strokeWidth={2} />
                ) : (
                  <Download className="h-3 w-3 shrink-0" strokeWidth={2} />
                ))}
              {streamPhase === "paused" && (
                <Pause className="h-3 w-3 shrink-0 fill-current" strokeWidth={2} />
              )}
              {streamPhase === "done" && (
                <Download className="h-3 w-3 shrink-0" strokeWidth={2} />
              )}
              <span className="truncate">{streamStatusLabel(streamStatus)}</span>
            </span>
            {streamPhase !== "terminal" &&
              streamPhase !== "done" &&
              onToggleStream && (
                <button
                  type="button"
                  onClick={onToggleStream}
                  disabled={streamBusy}
                  aria-label={
                    streamPhase === "paused" ? "Resume stream" : "Pause stream"
                  }
                  title={
                    streamPhase === "paused"
                      ? "Resume stream - continue playing and downloading"
                      : "Pause stream - pause playback and download"
                  }
                  className={`${iconButton} ${
                    streamPhase === "paused" ? "text-amber-300 hover:text-amber-200" : ""
                  }`}
                >
                  {streamBusy ? (
                    <Loader2 className="h-[18px] w-[18px] animate-spin" strokeWidth={1.75} />
                  ) : streamPhase === "paused" ? (
                    <Play className="h-[18px] w-[18px] fill-current" strokeWidth={1.5} />
                  ) : (
                    <Pause className="h-[18px] w-[18px] fill-current" strokeWidth={1.5} />
                  )}
                </button>
              )}
            <span className="mx-0.5 h-5 w-px bg-white/10" aria-hidden="true" />
          </div>
        )}

        <div className="flex shrink-0 items-center gap-0.5">
          <button
            type="button"
            onClick={onToggleMute}
            disabled={controlsDisabled}
            aria-label={snap.muted ? "Unmute" : "Mute"}
            title={snap.muted ? "Unmute" : "Mute"}
            className={iconButton}
          >
            <VolumeIcon className="h-[18px] w-[18px]" strokeWidth={1.75} />
          </button>
          <input
            type="range"
            min={0}
            max={100}
            step={1}
            value={volume}
            disabled={controlsDisabled}
            aria-label="Volume"
            title={`Volume ${volume}%`}
            onChange={(event) => onVolumeChange(Number(event.target.value))}
            className="h-1 w-16 cursor-pointer accent-zinc-100 disabled:cursor-default disabled:opacity-35"
          />

          {/* D7: buttons mirror the side-panel tabs in order and icon. */}
          <button
            type="button"
            onClick={onToggleSubtitles}
            disabled={controlsDisabled}
            aria-label="Subtitles"
            aria-haspopup="listbox"
            aria-expanded={subtitlesOpen}
            aria-pressed={snap.sid != null}
            title={
              snap.sid != null
                ? "Subtitles on - track menu (C cycles)"
                : "Subtitles off - track menu (C cycles)"
            }
            className={`${iconButton} ${
              subtitlesOpen
                ? "bg-white/10 text-white"
                : snap.sid != null
                  ? "text-emerald-400 hover:text-emerald-300"
                  : ""
            }`}
          >
            <Captions className="h-[18px] w-[18px]" strokeWidth={1.75} />
          </button>
          <button
            type="button"
            onClick={onTogglePlayback}
            disabled={controlsDisabled}
            aria-label="Playback panel"
            aria-haspopup="dialog"
            aria-expanded={playbackOpen}
            title="Playback panel - audio, speed, seek, screenshots (V)"
            className={`${iconButton} ${playbackOpen ? "bg-white/10 text-white" : ""}`}
          >
            <SlidersHorizontal className="h-[18px] w-[18px]" strokeWidth={1.75} />
          </button>
          {showPlaylist && (
            <button
              type="button"
              onClick={onTogglePlaylist}
              disabled={controlsDisabled}
              aria-label="Playlist"
              aria-haspopup="dialog"
              aria-expanded={playlistOpen}
              title="Playlist - episodes"
              className={`${iconButton} ${playlistOpen ? "bg-white/10 text-white" : ""}`}
            >
              <ListVideo className="h-[18px] w-[18px]" strokeWidth={1.75} />
            </button>
          )}
          {chapters.length > 0 && (
            <button
              type="button"
              onClick={onToggleChapters}
              disabled={controlsDisabled}
              aria-label="Chapters"
              aria-haspopup="listbox"
              aria-expanded={chaptersOpen}
              title="Chapters"
              className={`${iconButton} ${chaptersOpen ? "bg-white/10 text-white" : ""}`}
            >
              <BookMarked className="h-[18px] w-[18px]" strokeWidth={1.75} />
            </button>
          )}
          <button
            type="button"
            onClick={onToggleShortcuts}
            aria-label="Shortcuts"
            aria-haspopup="dialog"
            aria-expanded={shortcutsOpen}
            title="Shortcuts (F1 or ?)"
            className={`${iconButton} ${shortcutsOpen ? "bg-white/10 text-white" : ""}`}
          >
            <Keyboard className="h-[18px] w-[18px]" strokeWidth={1.75} />
          </button>
        </div>
      </div>
    </footer>
  );
}
