import { useRef, useState } from "react";
import {
  BookMarked,
  Captions,
  CloudOff,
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
import { chapterAt } from "@/lib/player/chapters";
import { Tooltip } from "@/components/ui/tooltip";
import type { StreamBufferStatus } from "@/types";
import SeekBar, { type SeekHoverInfo } from "./SeekBar";
import { useSeekPreview } from "./useSeekPreview";
import type { ChromeActionName, ChromeFooterState } from "./playerChrome";

interface ControlBarProps {
  state: ChromeFooterState;
  dragging: boolean;
  onDraggingChange: (dragging: boolean) => void;
  onAction: (name: ChromeActionName, value?: unknown) => void;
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

// The tooltip bubble is clamped to the footer bar strip (the native video host
// covers the stage above it). Disabled buttons ignore pointer events so the
// wrapper span still receives hover and shows the tooltip.
const tooltipClass = "shrink-0 [&>button:disabled]:pointer-events-none";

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
  state,
  dragging,
  onDraggingChange,
  onAction,
}: ControlBarProps) {
  const {
    snap,
    positionMs,
    durationMs,
    bufferedMs,
    chapters = [],
    busyLabel,
    notice,
    loadingFile,
    subtitlesOpen,
    playbackOpen,
    playlistOpen,
    showPlaylist,
    chaptersOpen,
    shortcutsOpen,
    showStop,
    streamStatus,
    streamBusy = false,
  } = state;
  const [hoverMs, setHoverMs] = useState<number | null>(null);
  const [hoverInfo, setHoverInfo] = useState<SeekHoverInfo | null>(null);
  const footerRef = useRef<HTMLElement>(null);
  const streamPhase = streamStatus ? streamPhaseOf(streamStatus) : null;

  // Until mpv reports the file as loaded, only replaying an ended file is
  // allowed; an error disables playback controls entirely.
  const ended = snap.eofReached && !snap.loaded && !snap.error;
  const ready = snap.loaded || ended;
  const controlsDisabled = !ready || !!snap.error;

  const shownMs = dragging && hoverMs !== null ? hoverMs : positionMs;
  const shownBuffered = Math.max(bufferedMs, shownMs);
  const duration = Math.max(0, durationMs || snap.durationMs || 0);
  const seekDisabled = !snap.loaded || !!snap.error || duration <= 0;

  useSeekPreview({
    hoverInfo,
    sourcePath: snap.path,
    durationMs: duration,
    chapters,
    enabled: !seekDisabled,
  });
  const volume = Math.min(100, Math.max(0, Math.round(snap.volume)));
  const muted = snap.muted || volume === 0;
  const VolumeIcon = muted ? VolumeX : volume < 50 ? Volume1 : Volume2;
  const hoverChapter =
    hoverMs !== null && chapters.length > 0 ? chapterAt(chapters, hoverMs) : null;

  return (
    <footer
      ref={footerRef}
      className="absolute inset-x-0 bottom-0 z-10 flex h-[4.5rem] flex-col border-t border-white/5 bg-[#0b0b0c]"
    >
      <div className="px-4 pt-1">
        <SeekBar
          positionMs={shownMs}
          durationMs={duration}
          bufferedMs={shownBuffered}
          chapters={chapters}
          disabled={seekDisabled}
          onSeek={(ms) => onAction("seek", ms)}
          onDraggingChange={(next) => {
            if (!next) {
              setHoverMs(null);
              setHoverInfo(null);
            }
            onDraggingChange(next);
          }}
          onHoverChange={(ms, info) => {
            setHoverMs(ms);
            setHoverInfo(info ?? null);
          }}
        />
      </div>

      {/* 72 px footer = 4 px top + 20 px seek bar + 36 px buttons + 12 px below. */}
      <div className="flex min-h-0 flex-1 items-center gap-0.5 px-2 pb-3">
        <button
          type="button"
          onClick={() => onAction("toggle-play")}
          disabled={controlsDisabled}
          aria-label={snap.paused || ended ? "Play" : "Pause"}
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
            onClick={() => onAction("stop")}
            aria-label="Start over"
            className={`${iconButton} relative`}
          >
            <Square className="h-3.5 w-3.5 fill-current" strokeWidth={1.75} />
          </button>
        )}

        <button
          type="button"
          onClick={() => onAction("seek-by", -10)}
          disabled={controlsDisabled}
          aria-label="Back 10 seconds"
          className={`${iconButton} relative`}
        >
          <RotateCcw className="h-[18px] w-[18px]" strokeWidth={1.75} />
          <span className="pointer-events-none absolute text-[8px] font-bold leading-none">10</span>
        </button>

        <button
          type="button"
          onClick={() => onAction("seek-by", 10)}
          disabled={controlsDisabled}
          aria-label="Forward 10 seconds"
          className={`${iconButton} relative`}
        >
          <RotateCw className="h-[18px] w-[18px]" strokeWidth={1.75} />
          <span className="pointer-events-none absolute text-[8px] font-bold leading-none">10</span>
        </button>

        <button
          type="button"
          onClick={() => onAction("open-file")}
          disabled={loadingFile}
          aria-label="Open file"
          className={iconButton}
        >
          {loadingFile ? (
            <Loader2 className="h-[18px] w-[18px] animate-spin" strokeWidth={1.75} />
          ) : (
            <FolderOpen className="h-[18px] w-[18px]" strokeWidth={1.75} />
          )}
        </button>

        <div className="ml-2 flex shrink-0 items-baseline gap-1 text-[12px] tabular-nums text-zinc-300">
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

        {snap.playback?.remoteOnly && (
          <span
            role="status"
            title="This stream plays directly from the source and is not saved to your library or Downloads."
            className="mr-1 inline-flex shrink-0 items-center gap-1.5 rounded-full border border-amber-400/25 bg-amber-400/10 px-2 py-0.5 text-[11px] font-medium text-amber-200"
          >
            <CloudOff className="h-3 w-3 shrink-0" strokeWidth={2} />
            Remote stream — not saved
          </span>
        )}

        {streamStatus && streamPhase && (
          <div className="mr-1 flex shrink-0 items-center gap-1.5">
            <span
              role="status"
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
              streamPhase !== "done" && (
                <button
                  type="button"
                  onClick={() => onAction("toggle-stream")}
                  disabled={streamBusy}
                  aria-label={
                    streamPhase === "paused" ? "Resume stream" : "Pause stream"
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

        {/* Volume group — separated from the panel-tab group by a divider and
            a little extra room so the slider never touches Subtitles. */}
        <div className="flex shrink-0 items-center gap-0.5">
          <button
            type="button"
            onClick={() => onAction("toggle-mute")}
            disabled={controlsDisabled}
            aria-label={snap.muted ? "Unmute" : "Mute"}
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
            onChange={(event) => onAction("volume", Number(event.target.value))}
            className="ml-1 h-1 w-16 cursor-pointer accent-zinc-100 disabled:cursor-default disabled:opacity-35"
          />
        </div>

        <span className="mx-1.5 h-5 w-px shrink-0 bg-white/10" aria-hidden="true" />

        {/* D7: buttons mirror the side-panel tabs in order and icon. */}
        <div className="flex shrink-0 items-center gap-0.5">
          <Tooltip
            content={
              snap.sid != null
                ? "Subtitles on - track menu (C cycles)"
                : "Subtitles off - track menu (C cycles)"
            }
            side="top"
            boundaryRef={footerRef}
            compact
            className={tooltipClass}
          >
            <button
              type="button"
              onClick={() => onAction("toggle-subtitles")}
              disabled={controlsDisabled}
              aria-label="Subtitles"
              aria-haspopup="listbox"
              aria-expanded={subtitlesOpen}
              aria-pressed={snap.sid != null}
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
          </Tooltip>
          <Tooltip
            content="Playback panel - audio, speed, seek, screenshots (V)"
            side="top"
            boundaryRef={footerRef}
            compact
            className={tooltipClass}
          >
            <button
              type="button"
              onClick={() => onAction("toggle-playback")}
              disabled={controlsDisabled}
              aria-label="Playback panel"
              aria-haspopup="dialog"
              aria-expanded={playbackOpen}
              className={`${iconButton} ${playbackOpen ? "bg-white/10 text-white" : ""}`}
            >
              <SlidersHorizontal className="h-[18px] w-[18px]" strokeWidth={1.75} />
            </button>
          </Tooltip>
          {showPlaylist && (
            <Tooltip
              content="Playlist - episodes"
              side="top"
              boundaryRef={footerRef}
              compact
              className={tooltipClass}
            >
              <button
                type="button"
                onClick={() => onAction("toggle-playlist")}
                disabled={controlsDisabled}
                aria-label="Playlist"
                aria-haspopup="dialog"
                aria-expanded={playlistOpen}
                className={`${iconButton} ${playlistOpen ? "bg-white/10 text-white" : ""}`}
              >
                <ListVideo className="h-[18px] w-[18px]" strokeWidth={1.75} />
              </button>
            </Tooltip>
          )}
          {chapters.length > 0 && (
            <Tooltip
              content="Chapters"
              side="top"
              boundaryRef={footerRef}
              compact
              className={tooltipClass}
            >
              <button
                type="button"
                onClick={() => onAction("toggle-chapters")}
                disabled={controlsDisabled}
                aria-label="Chapters"
                aria-haspopup="listbox"
                aria-expanded={chaptersOpen}
                className={`${iconButton} ${chaptersOpen ? "bg-white/10 text-white" : ""}`}
              >
                <BookMarked className="h-[18px] w-[18px]" strokeWidth={1.75} />
              </button>
            </Tooltip>
          )}
          <Tooltip
            content="Shortcuts (F1 or ?)"
            side="top"
            boundaryRef={footerRef}
            compact
            className={tooltipClass}
          >
            <button
              type="button"
              onClick={() => onAction("toggle-shortcuts")}
              aria-label="Shortcuts"
              aria-haspopup="dialog"
              aria-expanded={shortcutsOpen}
              className={`${iconButton} ${shortcutsOpen ? "bg-white/10 text-white" : ""}`}
            >
              <Keyboard className="h-[18px] w-[18px]" strokeWidth={1.75} />
            </button>
          </Tooltip>
        </div>
      </div>
    </footer>
  );
}
