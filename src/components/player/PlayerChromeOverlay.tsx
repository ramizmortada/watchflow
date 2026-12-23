import { useCallback, useEffect, useState } from "react";
import { emit, listen, type UnlistenFn } from "@tauri-apps/api/event";
import { Copy, Minus, Minimize2, PictureInPicture2, Square, X } from "lucide-react";
import type { PlayerSnapshot } from "@/lib/player/api";
import type { Chapter } from "@/lib/player/chapters";
import type { StreamBufferStatus } from "@/types";
import ControlBar from "./ControlBar";

/**
 * Round 5: fullscreen chrome overlay windows.
 *
 * Layout B puts the native mpv host above the player webview, so DOM chrome
 * cannot overlap the video. In fullscreen the header and footer are therefore
 * rendered by two owned transparent top-level windows
 * (`player-chrome-header` / `player-chrome-footer`) that sit above the player
 * and are shown one at a time from the hover zones. They render only the bar
 * itself and forward every action to the player window over
 * `player://chrome-action`; the player window sends their state back over
 * `player://chrome-header` / `player://chrome-footer`.
 */

export type ChromeRole = "header" | "footer";

export interface ChromeHeaderState {
  title: string;
  canOpenTitle: boolean;
  /** Windowed maximize state (drives the Restore/Maximize button). */
  isMaximized: boolean;
}

export interface ChromeFooterState {
  snap: PlayerSnapshot;
  positionMs: number;
  durationMs: number;
  bufferedMs: number;
  chapters: Chapter[];
  busyLabel: string | null;
  notice: string | null;
  loadingFile: boolean;
  subtitlesOpen: boolean;
  playbackOpen: boolean;
  playlistOpen: boolean;
  chaptersOpen: boolean;
  shortcutsOpen: boolean;
  showPlaylist: boolean;
  showStop: boolean;
  streamStatus: StreamBufferStatus | null;
  streamBusy: boolean;
}

export type ChromeActionName =
  | "toggle-play"
  | "toggle-stream"
  | "seek"
  | "seek-by"
  | "volume"
  | "toggle-mute"
  | "open-file"
  | "toggle-subtitles"
  | "toggle-playback"
  | "toggle-playlist"
  | "toggle-shortcuts"
  | "toggle-chapters"
  | "stop"
  | "toggle-fullscreen"
  | "mini"
  | "minimize"
  | "toggle-maximize"
  | "close"
  | "open-title"
  | "dragging";

export interface ChromeActionPayload {
  name: ChromeActionName;
  value?: unknown;
}

const iconButton =
  "inline-flex h-9 w-9 shrink-0 cursor-pointer items-center justify-center rounded-md text-zinc-300 transition-colors hover:bg-white/10 hover:text-white focus-visible:outline-none";

function send(name: ChromeActionName, value?: unknown) {
  const payload: ChromeActionPayload = value === undefined ? { name } : { name, value };
  void emit("player://chrome-action", payload).catch(() => {});
}

function HeaderOverlay() {
  const [state, setState] = useState<ChromeHeaderState | null>(null);

  useEffect(() => {
    let disposed = false;
    let unlisten: UnlistenFn | undefined;
    listen<ChromeHeaderState>("player://chrome-header", (event) => {
      if (event.payload) setState(event.payload);
    })
      .then((fn) => {
        if (disposed) fn();
        else unlisten = fn;
      })
      .catch(() => {});
    void emit("player://chrome-ready", { role: "header" }).catch(() => {});
    return () => {
      disposed = true;
      unlisten?.();
    };
  }, []);

  return (
    <div className="flex h-screen w-screen items-center justify-between gap-3 border-b border-white/5 bg-[#0b0b0c] pl-4 pr-1.5 text-zinc-100">
      <div className="flex min-w-0 flex-1 items-center gap-2.5">
        <img src="/icon.svg" alt="" draggable={false} className="h-6 w-6 shrink-0" />
        <div className="relative flex min-w-0 flex-1 items-center">
          {state?.canOpenTitle ? (
            <button
              type="button"
              onClick={() => send("open-title")}
              title="Open title page"
              className="min-w-0 cursor-pointer truncate rounded text-left text-[13px] font-medium tracking-tight text-zinc-200 transition-colors hover:text-white hover:underline hover:underline-offset-2 focus-visible:outline-none"
            >
              {state.title}
            </button>
          ) : (
            <span className="truncate text-[13px] font-medium tracking-tight text-zinc-200">
              {state?.title ?? ""}
            </span>
          )}
        </div>
      </div>
      <div className="flex shrink-0 items-center gap-1">
        <button
          type="button"
          onClick={() => send("mini")}
          aria-label="Mini player"
          title="Mini player - small always-on-top window"
          className={iconButton}
        >
          <PictureInPicture2 className="h-4 w-4" strokeWidth={1.75} />
        </button>
        <button
          type="button"
          onClick={() => send("toggle-fullscreen")}
          aria-label="Exit fullscreen"
          title="Exit fullscreen"
          className={iconButton}
        >
          <Minimize2 className="h-4 w-4" strokeWidth={1.75} />
        </button>
        <div className="mx-1 h-5 w-px bg-white/10" />
        <button
          type="button"
          onClick={() => send("minimize")}
          aria-label="Minimize"
          title="Minimize"
          className={iconButton}
        >
          <Minus className="h-4 w-4" strokeWidth={1.75} />
        </button>
        <button
          type="button"
          onClick={() => send("toggle-maximize")}
          aria-label={state?.isMaximized ? "Restore" : "Maximize"}
          title={state?.isMaximized ? "Restore" : "Maximize"}
          className={iconButton}
        >
          {state?.isMaximized ? (
            <Copy className="h-3.5 w-3.5 -scale-x-100" strokeWidth={1.75} />
          ) : (
            <Square className="h-3.5 w-3.5" strokeWidth={1.75} />
          )}
        </button>
        <button
          type="button"
          onClick={() => send("close")}
          aria-label="Close player"
          title="Close player"
          className="inline-flex h-9 w-9 shrink-0 cursor-pointer items-center justify-center rounded-md text-zinc-400 transition-colors hover:bg-red-500/90 hover:text-white focus-visible:outline-none"
        >
          <X className="h-4 w-4" strokeWidth={1.75} />
        </button>
      </div>
    </div>
  );
}

function FooterOverlay() {
  const [state, setState] = useState<ChromeFooterState | null>(null);
  const [dragging, setDragging] = useState(false);

  useEffect(() => {
    let disposed = false;
    let unlisten: UnlistenFn | undefined;
    listen<ChromeFooterState>("player://chrome-footer", (event) => {
      if (event.payload) setState(event.payload);
    })
      .then((fn) => {
        if (disposed) fn();
        else unlisten = fn;
      })
      .catch(() => {});
    void emit("player://chrome-ready", { role: "footer" }).catch(() => {});
    return () => {
      disposed = true;
      unlisten?.();
    };
  }, []);

  const onDraggingChange = useCallback((next: boolean) => {
    setDragging(next);
    send("dragging", next);
  }, []);

  if (!state) {
    return <div className="h-screen w-screen bg-[#0b0b0c]" />;
  }

  return (
    <div className="relative h-screen w-screen overflow-hidden bg-[#0b0b0c] text-zinc-100">
      <ControlBar
        snap={state.snap}
        positionMs={state.positionMs}
        durationMs={state.durationMs}
        bufferedMs={state.bufferedMs}
        chapters={state.chapters}
        dragging={dragging}
        onDraggingChange={onDraggingChange}
        busyLabel={state.busyLabel}
        notice={state.notice}
        subtitlesOpen={state.subtitlesOpen}
        playbackOpen={state.playbackOpen}
        playlistOpen={state.playlistOpen}
        shortcutsOpen={state.shortcutsOpen}
        chaptersOpen={state.chaptersOpen}
        showPlaylist={state.showPlaylist}
        loadingFile={state.loadingFile}
        onOpenFile={() => send("open-file")}
        onToggleSubtitles={() => send("toggle-subtitles")}
        onTogglePlayback={() => send("toggle-playback")}
        onTogglePlaylist={() => send("toggle-playlist")}
        onToggleShortcuts={() => send("toggle-shortcuts")}
        onToggleChapters={() => send("toggle-chapters")}
        showStop={state.showStop}
        onStop={() => send("stop")}
        streamStatus={state.streamStatus}
        streamBusy={state.streamBusy}
        onToggleStream={() => send("toggle-stream")}
        onSeek={(ms) => send("seek", ms)}
        onTogglePlay={() => send("toggle-play")}
        onSeekBy={(seconds) => send("seek-by", seconds)}
        onVolumeChange={(volume) => send("volume", volume)}
        onToggleMute={() => send("toggle-mute")}
      />
    </div>
  );
}

export default function PlayerChromeOverlay({ role }: { role: ChromeRole }) {
  return role === "header" ? <HeaderOverlay /> : <FooterOverlay />;
}
