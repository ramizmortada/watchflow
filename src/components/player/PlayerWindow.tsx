import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  Copy,
  ExternalLink,
  FileVideo,
  FolderOpen,
  Loader2,
  Minus,
  Minimize2,
  RotateCcw,
  Square,
  X,
} from "lucide-react";
import { open as openDialog } from "@tauri-apps/plugin-dialog";
import { emit, listen, type UnlistenFn } from "@tauri-apps/api/event";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { api } from "@/lib/api";
import {
  playerApi,
  playerCommands,
  type PlaybackContext,
  type PlayerSnapshot,
} from "@/lib/player/api";
import { PlaybackTracker } from "@/lib/player/progress";
import { Toast, useToast } from "@/components/ui/toast";
import ControlBar from "./ControlBar";

const VIDEO_EXTENSIONS = ["mkv", "mp4", "m4v", "mov", "avi", "webm", "ts", "m2ts", "wmv", "flv"];
const CHROME_HIDE_DELAY_MS = 3000;
const SEEK_HOLD_MS = 450;
/** Parks the native video host off-screen (clipped by the window) while a DOM panel covers the stage. */
const HIDDEN_RECT: [number, number, number, number] = [-10, -10, 1, 1];

function fileName(path: string): string {
  const parts = path.split(/[\\/]/);
  return parts[parts.length - 1] || path;
}

function readStageRect(stage: HTMLDivElement | null): [number, number, number, number] | null {
  if (!stage) return null;
  const rect = stage.getBoundingClientRect();
  const dpr = window.devicePixelRatio || 1;
  return [
    Math.round(rect.left * dpr),
    Math.round(rect.top * dpr),
    Math.round(rect.width * dpr),
    Math.round(rect.height * dpr),
  ];
}

const primaryButton =
  "inline-flex h-9 cursor-pointer items-center gap-2 rounded-md bg-zinc-100 px-3.5 text-[13px] font-medium text-zinc-900 transition-colors hover:bg-white focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white/40";
const secondaryButton =
  "inline-flex h-9 cursor-pointer items-center gap-2 rounded-md border border-white/15 px-3.5 text-[13px] font-medium text-zinc-200 transition-colors hover:bg-white/10 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white/40";
const iconButton =
  "inline-flex h-8 w-9 shrink-0 cursor-pointer items-center justify-center rounded text-zinc-300 transition-colors hover:bg-white/10 hover:text-white focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white/40 disabled:cursor-default disabled:opacity-40";

/**
 * Dedicated `player` window (A5 shell + A6 controls). Layout B: the window is
 * opaque, the native mpv video host is layered ABOVE the webview inside the
 * stage rectangle, and all React chrome (header, control bar, error panels)
 * lives OUTSIDE that rectangle, so nothing in the DOM can overlap the video.
 * Auto-hiding the chrome therefore means collapsing header/footer and letting
 * the stage fill the window; `player://pointer-active` (Rust watches the
 * cursor) brings the chrome back while the host covers the webview.
 */
export default function PlayerWindow() {
  const stageRef = useRef<HTMLDivElement | null>(null);
  const [status, setStatus] = useState<"attaching" | "ready" | "error">("attaching");
  const [attachError, setAttachError] = useState<string | null>(null);
  const [attachAttempt, setAttachAttempt] = useState(0);
  const [snap, setSnap] = useState<PlayerSnapshot | null>(null);
  const [currentPath, setCurrentPath] = useState<string | null>(null);
  const [loadingFile, setLoadingFile] = useState(false);
  const [uiError, setUiError] = useState<string | null>(null);
  const [dragging, setDragging] = useState(false);
  const [chromeHidden, setChromeHidden] = useState(false);
  const [isFullscreen, setIsFullscreen] = useState(false);
  const [isMaximized, setIsMaximized] = useState(false);
  const seekHoldRef = useRef<{ until: number; posMs: number } | null>(null);
  const { toast, showToast } = useToast(8000);
  const snapRef = useRef<PlayerSnapshot | null>(null);
  snapRef.current = snap;
  const currentPathRef = useRef<string | null>(null);
  currentPathRef.current = currentPath;
  const closingRef = useRef(false);
  const trackerRef = useRef<PlaybackTracker | null>(null);
  const appWindow = useMemo(() => getCurrentWindow(), []);

  // ----- Derived state -----------------------------------------------------
  const hasFile = !!(currentPath || snap?.path);
  const errorMessage = uiError ?? snap?.error ?? null;
  const isEnded = !!snap?.eofReached && !snap?.loaded && !snap?.error;
  const showStartOver =
    status === "ready" &&
    !errorMessage &&
    !!snap &&
    snap.playback?.mediaItemId != null &&
    (snap.loaded || isEnded);
  const showChrome = !chromeHidden;
  // Layout B: DOM panels cannot draw over the native host, so the host is
  // parked off-screen whenever the stage shows DOM content instead (empty
  // state, error panel) or does not exist yet.
  const hideHost = status !== "ready" || !!errorMessage || !hasFile;
  const hideHostRef = useRef(hideHost);
  hideHostRef.current = hideHost;

  const reportRect = useCallback(() => {
    if (hideHostRef.current) {
      playerApi.setVideoRect(...HIDDEN_RECT).catch(() => {});
      return;
    }
    const rect = readStageRect(stageRef.current);
    if (rect) playerApi.setVideoRect(...rect).catch(() => {});
  }, []);

  // ----- Attach mpv ---------------------------------------------------------
  useEffect(() => {
    let cancelled = false;
    setStatus("attaching");
    setAttachError(null);
    playerApi
      .attach()
      .then((initial) => {
        if (cancelled) return;
        setSnap(initial);
        setStatus("ready");
      })
      .catch((err) => {
        if (cancelled) return;
        setStatus("error");
        setAttachError(String(err));
      });
    return () => {
      cancelled = true;
    };
  }, [attachAttempt]);

  // Keep the video rectangle in sync with the stage. The stage element only
  // exists while a file is loaded and there is no error panel, so it is
  // observed whenever it is (re)mounted.
  const stageVisible = status === "ready" && !errorMessage && hasFile;
  useEffect(() => {
    if (status !== "ready") return;
    reportRect();
    if (!stageVisible) return;
    let raf = 0;
    const scheduleReport = () => {
      cancelAnimationFrame(raf);
      raf = requestAnimationFrame(reportRect);
    };
    const observer = new ResizeObserver(scheduleReport);
    if (stageRef.current) observer.observe(stageRef.current);
    window.addEventListener("resize", scheduleReport);
    document.addEventListener("fullscreenchange", scheduleReport);
    return () => {
      cancelAnimationFrame(raf);
      observer.disconnect();
      window.removeEventListener("resize", scheduleReport);
      document.removeEventListener("fullscreenchange", scheduleReport);
    };
  }, [status, stageVisible, hideHost, showChrome, reportRect]);

  // ----- Poll mpv state (~5/s) ---------------------------------------------
  useEffect(() => {
    if (status !== "ready") return;
    let alive = true;
    const tick = async () => {
      try {
        const next = await playerApi.getState();
        if (alive) {
          setSnap(next);
          trackerRef.current?.observe(next);
        }
      } catch {
        // The session can be gone for a moment while closing; the next tick recovers.
      }
    };
    void tick();
    const id = window.setInterval(tick, 200);
    return () => {
      alive = false;
      window.clearInterval(id);
    };
  }, [status]);

  // Follow mpv's current file: files can also be loaded without going through
  // the dialog (A7 opens them from the main window). The last known path is
  // kept after mpv goes idle (end of file / error) for replay and fallback.
  useEffect(() => {
    if (snap?.path) setCurrentPath(snap.path);
  }, [snap?.path]);

  // ----- Window state (fullscreen / maximized) ------------------------------
  useEffect(() => {
    let disposed = false;
    const sync = () => {
      appWindow
        .isFullscreen()
        .then((value) => !disposed && setIsFullscreen(value))
        .catch(() => {});
      appWindow
        .isMaximized()
        .then((value) => !disposed && setIsMaximized(value))
        .catch(() => {});
    };
    sync();
    const unlisten = appWindow.onResized(sync);
    return () => {
      disposed = true;
      unlisten.then((u) => u()).catch(() => {});
    };
  }, [appWindow]);

  // ----- Auto-hiding chrome -------------------------------------------------
  const hideTimerRef = useRef<number | null>(null);
  const canAutoHideRef = useRef(false);
  const canAutoHide =
    status === "ready" &&
    !errorMessage &&
    !!snap &&
    snap.loaded &&
    !snap.paused &&
    !snap.error &&
    !snap.buffering &&
    !loadingFile &&
    !dragging &&
    !toast;

  const clearHideTimer = useCallback(() => {
    if (hideTimerRef.current !== null) {
      window.clearTimeout(hideTimerRef.current);
      hideTimerRef.current = null;
    }
  }, []);
  const scheduleHide = useCallback(() => {
    clearHideTimer();
    if (!canAutoHideRef.current) return;
    hideTimerRef.current = window.setTimeout(() => {
      hideTimerRef.current = null;
      setChromeHidden(true);
    }, CHROME_HIDE_DELAY_MS);
  }, [clearHideTimer]);
  /** Any pointer activity (over the chrome or over the video) shows the chrome and restarts the timer. */
  const wake = useCallback(() => {
    setChromeHidden(false);
    scheduleHide();
  }, [scheduleHide]);

  useEffect(() => {
    canAutoHideRef.current = canAutoHide;
    if (!canAutoHide) {
      clearHideTimer();
      setChromeHidden(false);
    } else if (!chromeHidden) {
      scheduleHide();
    }
  }, [canAutoHide, chromeHidden, clearHideTimer, scheduleHide]);

  useEffect(() => clearHideTimer, [clearHideTimer]);

  // Layout B: once the chrome hides, the host covers the webview and React sees
  // no mouse events over the video — Rust reports cursor movement instead.
  useEffect(() => {
    let disposed = false;
    let unlisten: UnlistenFn | undefined;
    listen("player://pointer-active", () => wake())
      .then((fn) => {
        if (disposed) fn();
        else unlisten = fn;
      })
      .catch(() => {});
    return () => {
      disposed = true;
      unlisten?.();
    };
  }, [wake]);

  // ----- Playback actions ---------------------------------------------------
  const runCommand = useCallback(async (command: unknown[]) => {
    try {
      await playerApi.command(command);
    } catch (err) {
      setUiError(String(err));
    }
  }, []);

  const loadPath = useCallback(
    async (path: string, title?: string | null, playback?: PlaybackContext | null) => {
      setLoadingFile(true);
      setUiError(null);
      setCurrentPath(path);
      seekHoldRef.current = null;
      // Match the Rust-side reset so the UI switches files in one step.
      setSnap((prev) =>
        prev
          ? {
              ...prev,
              loaded: false,
              error: null,
              paused: false,
              positionMs: 0,
              durationMs: null,
              buffering: false,
              cacheTimeMs: null,
              path: null,
              eofReached: false,
              title: title?.trim() || prev.title,
              playback: playback ?? null,
            }
          : prev,
      );
      try {
        // Without a title Rust derives one from the file name / URL segment.
        await playerApi.load(path, title, playback ?? null);
      } catch (err) {
        setUiError(String(err));
      } finally {
        setLoadingFile(false);
      }
    },
    [],
  );

  const reloadCurrent = useCallback(() => {
    const current = snapRef.current;
    const path = current?.path ?? currentPathRef.current;
    if (!path) return;
    void loadPath(path, current?.title ?? null, current?.playback ?? null);
  }, [loadPath]);

  /** User or resume seek; `userSeek` tells the tracker to save immediately. */
  const performSeek = useCallback(
    (ms: number, userSeek: boolean) => {
      const current = snapRef.current;
      if (!current) return;
      const max = current.durationMs ?? Number.POSITIVE_INFINITY;
      const target = Math.max(0, Math.min(ms, max));
      seekHoldRef.current = { until: Date.now() + SEEK_HOLD_MS, posMs: target };
      if (userSeek) trackerRef.current?.noteSeek(target);
      setSnap((prev) => (prev ? { ...prev, positionMs: target } : prev));
      void runCommand(playerCommands.seekTo(target / 1000));
    },
    [runCommand],
  );

  /** Start over while the file is still loaded: back to 0 and play. */
  const restartFromZero = useCallback(() => {
    seekHoldRef.current = null;
    setSnap((prev) =>
      prev ? { ...prev, positionMs: 0, paused: false, eofReached: false } : prev,
    );
    void runCommand(playerCommands.seekTo(0));
    void runCommand(playerCommands.setPaused(false));
  }, [runCommand]);

  if (!trackerRef.current) {
    trackerRef.current = new PlaybackTracker({
      seekTo: (ms) => performSeek(ms, false),
      reload: () => reloadCurrent(),
      restart: () => restartFromZero(),
      notify: (t) => showToast(t),
      onLibraryChanged: () => {
        void emit("player://library-changed").catch(() => {});
      },
      onLogEntry: (mediaItemId) => {
        void emit("player://log-entry", { mediaItemId }).catch(() => {});
        void api.focusMainWindow().catch(() => {});
      },
    });
  }

  const handleOpenFile = useCallback(async () => {
    if (status !== "ready") return;
    try {
      const selected = await openDialog({
        multiple: false,
        directory: false,
        title: "Open video file",
        filters: [{ name: "Video", extensions: VIDEO_EXTENSIONS }],
      });
      if (typeof selected !== "string") return;
      await loadPath(selected);
    } catch (err) {
      setUiError(String(err));
    }
  }, [status, loadPath]);

  const handleTogglePlay = useCallback(() => {
    if (!snap || snap.error) return;
    const ended = snap.eofReached && !snap.loaded;
    if (ended || (!snap.loaded && !snap.path)) {
      // mpv went idle after the end of the file: replay it from the start
      // (keeping the title, which may be a caller-supplied name for a stream,
      // and the playback context so the replay is tracked as a rewatch).
      if (currentPath) void loadPath(currentPath, snap.title, snap.playback);
      return;
    }
    const nextPaused = !snap.paused;
    setSnap((prev) => (prev ? { ...prev, paused: nextPaused } : prev));
    void runCommand(playerCommands.setPaused(nextPaused));
  }, [snap, currentPath, loadPath, runCommand]);

  const handleSeek = useCallback(
    (ms: number) => performSeek(ms, true),
    [performSeek],
  );

  const handleSeekBy = useCallback(
    (seconds: number) => {
      const current = snapRef.current;
      if (!current) return;
      performSeek(current.positionMs + seconds * 1000, true);
    },
    [performSeek],
  );

  const handleVolumeChange = useCallback(
    (volume: number) => {
      const next = Math.round(Math.min(100, Math.max(0, volume)));
      const wasMuted = !!snap?.muted;
      setSnap((prev) => (prev ? { ...prev, volume: next, muted: false } : prev));
      void runCommand(playerCommands.setVolume(next));
      if (wasMuted) void runCommand(playerCommands.setMuted(false));
    },
    [snap?.muted, runCommand],
  );

  const handleToggleMute = useCallback(() => {
    const nextMuted = !(snap?.muted ?? false);
    setSnap((prev) => (prev ? { ...prev, muted: nextMuted } : prev));
    void runCommand(playerCommands.setMuted(nextMuted));
  }, [snap?.muted, runCommand]);

  const toggleFullscreen = useCallback(async () => {
    try {
      const next = !(await appWindow.isFullscreen());
      await appWindow.setFullscreen(next);
      setIsFullscreen(next);
    } catch (err) {
      setUiError(String(err));
    }
  }, [appWindow]);

  /**
   * Saves the bookmark before closing, but never lets a stalled progress write
   * keep the window open (the tracker's queue is bounded by this timeout).
   */
  const flushForClose = useCallback(async () => {
    const flush = trackerRef.current?.flush() ?? Promise.resolve();
    try {
      await Promise.race([
        flush,
        new Promise<void>((resolve) => window.setTimeout(resolve, 1500)),
      ]);
    } catch {
      // Best effort; closing must still proceed.
    }
  }, []);

  const closePlayerWindow = useCallback(async () => {
    closingRef.current = true;
    await flushForClose();
    try {
      // Rust shuts mpv down and force-destroys the window (no close-requested
      // round-trip), so closing works even while a file is still opening.
      await playerApi.closeWindow();
    } catch {
      // The window may already be closing; allow a retry.
      closingRef.current = false;
    }
  }, [flushForClose]);

  const handleClose = useCallback(async () => {
    if (closingRef.current) return;
    await closePlayerWindow();
  }, [closePlayerWindow]);

  // Closing from the window chrome (Alt+F4, taskbar): flush the bookmark first.
  useEffect(() => {
    let disposed = false;
    let unlisten: UnlistenFn | undefined;
    appWindow
      .onCloseRequested((event) => {
        if (closingRef.current) return;
        event.preventDefault();
        void closePlayerWindow();
      })
      .then((fn) => {
        if (disposed) fn();
        else unlisten = fn;
      })
      .catch(() => {});
    return () => {
      disposed = true;
      unlisten?.();
    };
  }, [appWindow, closePlayerWindow]);

  const handleOpenExternal = useCallback(async () => {
    const path = currentPath ?? snap?.path;
    if (!path) return;
    try {
      await playerApi.openExternal(path);
    } catch (err) {
      setUiError(String(err));
    }
  }, [currentPath, snap?.path]);

  // ----- Values for the control bar -----------------------------------------
  const durationMs = snap?.durationMs ?? 0;
  const hold = seekHoldRef.current;
  const positionMs = hold && Date.now() < hold.until ? hold.posMs : (snap?.positionMs ?? 0);
  const bufferedMs = Math.min(durationMs, positionMs + (snap?.cacheTimeMs ?? 0));
  const busyLabel = !snap
    ? null
    : loadingFile || (hasFile && !snap.loaded && !snap.error && !isEnded && !uiError)
      ? "Opening…"
      : snap.buffering
        ? "Buffering…"
        : null;

  // Rust keeps the display title of the current source (caller-supplied for
  // streams, derived from the path otherwise) and it survives EOF / errors.
  const title =
    snap?.title?.trim() || (currentPath ? fileName(currentPath) : "Watchflow Player");

  return (
    <div
      className="relative h-screen w-screen select-none overflow-hidden bg-[#0b0b0c] text-zinc-100"
      onPointerMove={wake}
      onPointerDown={wake}
    >
      {/* Header — hidden together with the footer when the chrome auto-hides or in fullscreen */}
      {status === "ready" && showChrome && (
        <header
          data-tauri-drag-region
          className="absolute inset-x-0 top-0 z-10 flex h-12 items-center justify-between gap-3 border-b border-white/5 bg-[#0b0b0c] pl-4 pr-1.5"
        >
          <div data-tauri-drag-region className="flex min-w-0 items-center gap-2.5">
            <img
              src="/full-logo.svg"
              alt=""
              draggable={false}
              data-tauri-drag-region
              className="h-4 w-auto shrink-0"
            />
            <span
              data-tauri-drag-region
              className="truncate text-[13px] font-medium tracking-tight text-zinc-200"
            >
              {title}
            </span>
          </div>
          <div className="flex shrink-0 items-center gap-1">
            {showStartOver && (
              <button
                type="button"
                onClick={() => void trackerRef.current?.startOver()}
                title="Clear the bookmark and play from the beginning"
                className="inline-flex h-8 cursor-pointer items-center gap-1.5 rounded px-2.5 text-[13px] font-medium text-zinc-300 transition-colors hover:bg-white/10 hover:text-white focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white/40"
              >
                <RotateCcw className="h-4 w-4" strokeWidth={1.75} />
                Start over
              </button>
            )}
            <button
              type="button"
              onClick={handleOpenFile}
              disabled={loadingFile}
              title="Open file"
              className="inline-flex h-8 cursor-pointer items-center gap-1.5 rounded px-2.5 text-[13px] font-medium text-zinc-100 transition-colors hover:bg-white/10 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white/40 disabled:cursor-default disabled:opacity-40"
            >
              {loadingFile ? (
                <Loader2 className="h-4 w-4 animate-spin" strokeWidth={1.75} />
              ) : (
                <FolderOpen className="h-4 w-4" strokeWidth={1.75} />
              )}
              Open file
            </button>
            <div className="mx-1 h-5 w-px bg-white/10" />
            {isFullscreen ? (
              <button
                type="button"
                onClick={toggleFullscreen}
                aria-label="Exit fullscreen"
                title="Exit fullscreen"
                className={iconButton}
              >
                <Minimize2 className="h-4 w-4" strokeWidth={1.75} />
              </button>
            ) : (
              <>
                <button
                  type="button"
                  onClick={() => appWindow.minimize().catch(() => {})}
                  aria-label="Minimize"
                  title="Minimize"
                  className={iconButton}
                >
                  <Minus className="h-4 w-4" strokeWidth={1.75} />
                </button>
                <button
                  type="button"
                  onClick={() => appWindow.toggleMaximize().catch(() => {})}
                  aria-label={isMaximized ? "Restore" : "Maximize"}
                  title={isMaximized ? "Restore" : "Maximize"}
                  className={iconButton}
                >
                  {isMaximized ? (
                    <Copy className="h-3.5 w-3.5 -scale-x-100" strokeWidth={1.75} />
                  ) : (
                    <Square className="h-3.5 w-3.5" strokeWidth={1.75} />
                  )}
                </button>
                <button
                  type="button"
                  onClick={handleClose}
                  aria-label="Close player"
                  title="Close player"
                  className="inline-flex h-8 w-9 shrink-0 cursor-pointer items-center justify-center rounded text-zinc-300 transition-colors hover:bg-red-500/90 hover:text-white focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white/40"
                >
                  <X className="h-4 w-4" strokeWidth={1.75} />
                </button>
              </>
            )}
          </div>
        </header>
      )}

      {/* Stage marker only: the native mpv video host sits exactly on this
          rectangle, layered above the webview. Collapses to the full window
          when the chrome is hidden or fullscreen is active. */}
      {stageVisible && (
        <div
          ref={stageRef}
          className={
            showChrome
              ? "pointer-events-none absolute inset-x-0 bottom-16 top-12"
              : "pointer-events-none absolute inset-0"
          }
        />
      )}

      {status === "attaching" && (
        <div className="flex h-full w-full items-center justify-center">
          <span className="inline-flex items-center gap-2 text-[13px] text-zinc-400">
            <Loader2 className="h-4 w-4 animate-spin" strokeWidth={1.75} />
            Starting the player…
          </span>
        </div>
      )}

      {/* The built-in player itself could not start (mpv missing/failed). */}
      {status === "error" && (
        <div className="flex h-full w-full items-center justify-center p-8">
          <div className="max-w-md text-center">
            <p className="text-sm font-medium text-zinc-200">The built-in player could not start</p>
            <p className="mt-2 break-words text-xs text-zinc-400">{attachError}</p>
            <div className="mt-5 flex flex-wrap items-center justify-center gap-2">
              <button
                type="button"
                onClick={() => setAttachAttempt((n) => n + 1)}
                className={secondaryButton}
              >
                Try again
              </button>
              {currentPath && (
                <button type="button" onClick={handleOpenExternal} className={primaryButton}>
                  <ExternalLink className="h-4 w-4" strokeWidth={1.75} />
                  Open in external player
                </button>
              )}
            </div>
          </div>
        </div>
      )}

      {/* A file failed to load: DOM panel takes over the whole area below the
          header (the host is parked off-screen so the panel is not covered). */}
      {status === "ready" && errorMessage && showChrome && (
        <div className="absolute inset-x-0 bottom-0 top-12 z-20 flex items-center justify-center bg-[#0b0b0c] p-8">
          <div className="max-w-md text-center">
            <p className="text-sm font-medium text-zinc-200">This video could not be played</p>
            <p className="mt-2 break-words text-xs text-zinc-400">{errorMessage}</p>
            <div className="mt-5 flex flex-wrap items-center justify-center gap-2">
              <button type="button" onClick={handleOpenFile} className={primaryButton}>
                <FolderOpen className="h-4 w-4" strokeWidth={1.75} />
                Open another file
              </button>
              {(currentPath || snap?.path) && (
                <button type="button" onClick={handleOpenExternal} className={secondaryButton}>
                  <ExternalLink className="h-4 w-4" strokeWidth={1.75} />
                  Open in external player
                </button>
              )}
            </div>
          </div>
        </div>
      )}

      {/* Nothing loaded yet. */}
      {status === "ready" && !errorMessage && !hasFile && showChrome && (
        <div className="absolute inset-x-0 bottom-0 top-12 z-20 flex items-center justify-center bg-[#0b0b0c] p-8">
          <div className="max-w-sm text-center">
            <FileVideo className="mx-auto h-10 w-10 text-zinc-600" strokeWidth={1.5} />
            <p className="mt-3 text-sm font-medium text-zinc-200">Nothing playing yet</p>
            <p className="mt-1.5 text-[13px] text-zinc-500">
              Open a video file to start watching.
            </p>
            <button
              type="button"
              onClick={handleOpenFile}
              disabled={loadingFile}
              className={`${primaryButton} mt-5`}
            >
              {loadingFile ? (
                <Loader2 className="h-4 w-4 animate-spin" strokeWidth={1.75} />
              ) : (
                <FolderOpen className="h-4 w-4" strokeWidth={1.75} />
              )}
              Open file
            </button>
          </div>
        </div>
      )}

      {status === "ready" && !errorMessage && hasFile && showChrome && snap && (
        <ControlBar
          snap={snap}
          positionMs={positionMs}
          durationMs={durationMs}
          bufferedMs={bufferedMs}
          dragging={dragging}
          onDraggingChange={setDragging}
          busyLabel={busyLabel}
          isFullscreen={isFullscreen}
          onSeek={handleSeek}
          onTogglePlay={handleTogglePlay}
          onSeekBy={handleSeekBy}
          onVolumeChange={handleVolumeChange}
          onToggleMute={handleToggleMute}
          onToggleFullscreen={toggleFullscreen}
        />
      )}

      {/* Completion toast (Undo / Log entry): floats over the bottom-right of
          the control bar. It stays inside the 64 px footer, below the stage,
          because the native video host sits above the webview. */}
      {status === "ready" && showChrome && toast && (
        <div className="pointer-events-none absolute bottom-1.5 right-3 z-30">
          <Toast message={toast} inline />
        </div>
      )}
    </div>
  );
}
