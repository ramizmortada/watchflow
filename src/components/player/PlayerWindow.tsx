import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type PointerEvent as ReactPointerEvent,
} from "react";
import {
  Copy,
  ExternalLink,
  FileVideo,
  FolderOpen,
  Loader2,
  Minus,
  Minimize2,
  Square,
  X,
} from "lucide-react";
import { open as openDialog } from "@tauri-apps/plugin-dialog";
import { emit, listen, type UnlistenFn } from "@tauri-apps/api/event";
import { getCurrentWebview } from "@tauri-apps/api/webview";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { api } from "@/lib/api";
import type { AppSettings, SubtitleOption } from "@/types";
import {
  SUBTITLE_STYLE_DEFAULTS,
  applySubtitleStyleToSettings,
  subtitleStyleCommands,
  subtitleStyleFromSettings,
  type SubtitleStyle,
} from "@/lib/subtitles/style";
import {
  playerApi,
  playerCommands,
  type PlaybackContext,
  type PlayerSnapshot,
} from "@/lib/player/api";
import { PlaybackTracker } from "@/lib/player/progress";
import {
  nextSubtitleSid,
  subtitleChoiceLabel,
  subtitleTracks,
  type SubtitleChoice,
  type SubtitleTrack,
} from "@/lib/player/tracks";
import { Toast, useToast } from "@/components/ui/toast";
import ControlBar from "./ControlBar";
import SubtitleMenu from "./SubtitleMenu";

const VIDEO_EXTENSIONS = ["mkv", "mp4", "m4v", "mov", "avi", "webm", "ts", "m2ts", "wmv", "flv"];
const SUBTITLE_EXTENSIONS = ["srt", "ass", "ssa", "vtt", "sub"];
const CHROME_HIDE_DELAY_MS = 3000;
const SEEK_HOLD_MS = 450;
/** How long a footer notice ("Subtitles: English") stays on screen. */
const NOTICE_MS = 2500;
/** Parks the native video host off-screen (clipped by the window) while a DOM panel covers the stage. */
const HIDDEN_RECT: [number, number, number, number] = [-10, -10, 1, 1];
/** Largest subtitle delay accepted either way (matches `SUBTITLE_DELAY_MAX_MS` in Rust). */
const SUBTITLE_DELAY_LIMIT_MS = 60_000;

/** "+1.0 s" / "−0.5 s" / "0.0 s" for notices and the delay control. */
function formatDelay(ms: number): string {
  if (ms === 0) return "0.0 s";
  return `${ms > 0 ? "+" : "−"}${Math.abs(ms / 1000).toFixed(1)} s`;
}

function fileName(path: string): string {
  const parts = path.split(/[\\/]/);
  return parts[parts.length - 1] || path;
}

function dirName(path: string): string | undefined {
  const index = Math.max(path.lastIndexOf("\\"), path.lastIndexOf("/"));
  return index > 0 ? path.slice(0, index) : undefined;
}

function isSubtitleFile(path: string): boolean {
  const dot = path.lastIndexOf(".");
  if (dot < 0) return false;
  return SUBTITLE_EXTENSIONS.includes(path.slice(dot + 1).toLowerCase());
}

function isHttpUrl(path: string): boolean {
  return /^https?:\/\//i.test(path);
}

/** Normalizes a file path for "same file" checks (Windows is case-insensitive, either slash). */
function normalizePath(path: string): string {
  return path.trim().replace(/\//g, "\\").replace(/\\+$/, "").toLowerCase();
}

function errorText(err: unknown): string {
  if (typeof err === "string") return err;
  if (err instanceof Error) return err.message;
  return String(err);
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
  const [subMenuOpen, setSubMenuOpen] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  // A file drag can be over the webview (header/footer/panels) or over the
  // native video area (the host's OLE drop target, reported by Rust); track
  // both so neither channel's leave event hides the hint while the other
  // still holds the drag.
  const [dragSources, setDragSources] = useState({ webview: false, catcher: false });
  const dragOver = dragSources.webview || dragSources.catcher;
  const noticeTimerRef = useRef<number | null>(null);
  const seekHoldRef = useRef<{ until: number; posMs: number } | null>(null);
  const { toast, showToast } = useToast(8000);
  const snapRef = useRef<PlayerSnapshot | null>(null);
  snapRef.current = snap;
  const currentPathRef = useRef<string | null>(null);
  currentPathRef.current = currentPath;
  const closingRef = useRef(false);
  const trackerRef = useRef<PlaybackTracker | null>(null);
  /** Path of the file whose subtitles were already added to the current mpv session. */
  const subsAddedForRef = useRef<string | null>(null);
  /** Bumped on every unload so an in-flight subtitle lookup cannot add to a newer load. */
  const subsGenRef = useRef(0);
  /** Subtitle delay of the loaded file in milliseconds (C4); mirrored on the native side via `sub-delay`. */
  const [subDelayMs, setSubDelayMs] = useState(0);
  const subDelayRef = useRef(0);
  subDelayRef.current = subDelayMs;
  /** Path whose saved delay was already restored into mpv. */
  const delayRestoredForRef = useRef<string | null>(null);
  /** Bumped on every unload so a stale delay lookup cannot apply to a newer load. */
  const delayGenRef = useRef(0);
  /** Global subtitle style (C5), editable from the subtitle panel too. */
  const [subtitleStyle, setSubtitleStyle] = useState<SubtitleStyle | null>(null);
  const subtitleStyleRef = useRef<SubtitleStyle | null>(null);
  subtitleStyleRef.current = subtitleStyle;
  /** Latest full AppSettings with the style fields kept up to date. */
  const subSettingsRef = useRef<AppSettings | null>(null);
  const [subLanguageSetting, setSubLanguageSetting] = useState("Arabic,English");
  /** Pending debounced save of a style change made in the player panel. */
  const styleSaveTimerRef = useRef<number | null>(null);
  const appWindow = useMemo(() => getCurrentWindow(), []);

  /**
   * Loads the global settings that carry the subtitle style. Skipped while a
   * style change from this panel is still waiting to be saved, so an incoming
   * "settings-changed" event cannot undo the user's newest adjustments.
   */
  const refreshSubtitleStyle = useCallback(async () => {
    try {
      const settings = await api.getSettings();
      if (styleSaveTimerRef.current !== null) return;
      subSettingsRef.current = settings;
      setSubLanguageSetting(settings.subtitle_language || "Arabic,English");
      setSubtitleStyle(subtitleStyleFromSettings(settings));
    } catch {
      // Keep whatever style we already have (the panel shows a loading note).
    }
  }, []);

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
  const subtitleTracksList = useMemo(() => subtitleTracks(snap?.trackList), [snap?.trackList]);
  const subtitleTracksRef = useRef<SubtitleTrack[]>(subtitleTracksList);
  subtitleTracksRef.current = subtitleTracksList;
  // Layout B: DOM panels cannot draw over the native host, so the host is
  // parked off-screen whenever the stage shows DOM content instead (empty
  // state, error panel) or does not exist yet. The subtitle menu is a side
  // panel: the stage shrinks beside it so the video stays visible while
  // subtitles are changed.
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
  }, [status, stageVisible, hideHost, showChrome, subMenuOpen, reportRect]);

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

  // ----- Subtitles: add the resolved files once per load (C2) ---------------
  // The preferred-language file is added with `select` (so it becomes the
  // active subtitle); every other cached file is added with `auto` so it only
  // shows up in the track menu. Embedded tracks are already in mpv's track-list.
  useEffect(() => {
    if (status !== "ready") return;
    if (!snap?.loaded || !snap.path) {
      // The file unloaded / ended / failed: the next load starts over.
      if (!snap?.loaded) {
        subsAddedForRef.current = null;
        subsGenRef.current += 1;
        setSubMenuOpen(false);
      }
      return;
    }
    const path = snap.path;
    if (subsAddedForRef.current === path) return;
    subsAddedForRef.current = path;
    const gen = ++subsGenRef.current;
    const playback = snap.playback;
    void (async () => {
      try {
        const files = await playerApi.subtitlesFor(path, playback);
        for (let i = 0; i < files.length; i++) {
          const current = snapRef.current;
          // A newer load (or nothing) took over by now: drop the stale adds.
          if (subsGenRef.current !== gen) return;
          if (!current || current.path !== path || !current.loaded) return;
          const fileName = files[i].split(/[\\/]/).pop() || files[i];
          await playerApi.command(
            playerCommands.addSubtitle(files[i], i === 0 ? "select" : "auto", fileName),
          );
        }
      } catch {
        // Subtitles are best-effort: a failed lookup never blocks playback.
      }
    })();
  }, [status, snap?.loaded, snap?.path]);

  // ----- Subtitles: restore the saved delay once per load (C4) --------------
  // mpv starts every file with no delay; the per-playable value saved by the
  // delay controls is applied again here (the lookup is keyed like C1).
  useEffect(() => {
    if (status !== "ready") return;
    if (!snap?.loaded || !snap.path) {
      if (!snap?.loaded) {
        delayRestoredForRef.current = null;
        delayGenRef.current += 1;
        setSubDelayMs(0);
      }
      return;
    }
    const path = snap.path;
    if (delayRestoredForRef.current === path) return;
    delayRestoredForRef.current = path;
    const gen = ++delayGenRef.current;
    const playback = snap.playback;
    void (async () => {
      try {
        const saved = await playerApi.subtitleDelayGet(path, playback);
        if (delayGenRef.current !== gen) return;
        const current = snapRef.current;
        if (!current || current.path !== path || !current.loaded) return;
        const clamped = Math.max(
          -SUBTITLE_DELAY_LIMIT_MS,
          Math.min(SUBTITLE_DELAY_LIMIT_MS, Math.round(saved)),
        );
        if (!Number.isFinite(clamped) || clamped === 0) return;
        setSubDelayMs(clamped);
        await playerApi.command(playerCommands.setSubDelay(clamped / 1000));
      } catch {
        // Best effort: a failed lookup just keeps the delay at 0.
      }
    })();
  }, [status, snap?.loaded, snap?.path]);

  // ----- Subtitle style (C5) ------------------------------------------------
  // Loaded once the player is ready, and refreshed when the main window saves
  // settings (Rust emits "settings-changed").
  useEffect(() => {
    if (status !== "ready") return;
    void refreshSubtitleStyle();
  }, [status, refreshSubtitleStyle]);

  useEffect(() => {
    if (status !== "ready") return;
    let disposed = false;
    let unlisten: UnlistenFn | null = null;
    listen("settings-changed", () => {
      if (!disposed) void refreshSubtitleStyle();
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
  }, [status, refreshSubtitleStyle]);

  // Flush a pending style save when the player window goes away.
  useEffect(
    () => () => {
      if (styleSaveTimerRef.current !== null) {
        window.clearTimeout(styleSaveTimerRef.current);
        styleSaveTimerRef.current = null;
        const latest = subSettingsRef.current;
        if (latest) void api.saveSettings(latest).catch(() => {});
      }
    },
    [],
  );

  // Close the subtitle menu when the stage it covers is needed again.
  useEffect(() => {
    if (subMenuOpen && (status !== "ready" || !!errorMessage || !hasFile || isEnded)) {
      setSubMenuOpen(false);
    }
  }, [subMenuOpen, status, errorMessage, hasFile, isEnded]);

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
  // The chrome only auto-hides in fullscreen. In a windowed player (normal or
  // maximized) the header and footer stay visible for the whole session.
  const canAutoHide =
    isFullscreen &&
    status === "ready" &&
    !errorMessage &&
    !!snap &&
    snap.loaded &&
    !snap.paused &&
    !snap.error &&
    !snap.buffering &&
    !loadingFile &&
    !dragging &&
    !dragOver &&
    !subMenuOpen &&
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

  /** Sends a command whose failure should not replace the stage with the error panel. */
  const runCommandQuiet = useCallback(async (command: unknown[]) => {
    try {
      await playerApi.command(command);
    } catch {
      // Best effort; the next state poll shows what mpv actually did.
    }
  }, []);

  const loadPath = useCallback(
    async (
      path: string,
      title?: string | null,
      playback?: PlaybackContext | null,
      startPaused = false,
    ) => {
      setLoadingFile(true);
      setUiError(null);
      setCurrentPath(path);
      setSubMenuOpen(false);
      subsAddedForRef.current = null;
      subsGenRef.current += 1;
      delayRestoredForRef.current = null;
      delayGenRef.current += 1;
      setSubDelayMs(0);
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
        if (startPaused) {
          // Stop after a finished file: park at the beginning instead of
          // auto-playing the freshly loaded source.
          await playerApi.command(playerCommands.setPaused(true));
          setSnap((prev) => (prev ? { ...prev, paused: true, positionMs: 0 } : prev));
        }
      } catch (err) {
        setUiError(String(err));
      } finally {
        setLoadingFile(false);
      }
    },
    [],
  );

  const reloadCurrent = useCallback(
    (startPaused = false) => {
      const current = snapRef.current;
      const path = current?.path ?? currentPathRef.current;
      if (!path) return;
      void loadPath(path, current?.title ?? null, current?.playback ?? null, startPaused);
    },
    [loadPath],
  );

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

  /** Stop while the file is still loaded: back to 0 and pause (does not auto-play). */
  const stopAtZero = useCallback(() => {
    seekHoldRef.current = null;
    setSnap((prev) =>
      prev ? { ...prev, positionMs: 0, paused: true, eofReached: false } : prev,
    );
    void runCommand(playerCommands.setPaused(true));
    void runCommand(playerCommands.seekTo(0));
  }, [runCommand]);

  // ----- Subtitles (C2) -----------------------------------------------------
  /** Shows a short notice in the footer strip and keeps the chrome awake for it. */
  const showNotice = useCallback(
    (text: string) => {
      setNotice(text);
      if (noticeTimerRef.current !== null) window.clearTimeout(noticeTimerRef.current);
      noticeTimerRef.current = window.setTimeout(() => {
        noticeTimerRef.current = null;
        setNotice(null);
      }, NOTICE_MS);
      wake();
    },
    [wake],
  );
  useEffect(
    () => () => {
      if (noticeTimerRef.current !== null) window.clearTimeout(noticeTimerRef.current);
    },
    [],
  );

  /** Switches the active subtitle (or turns them off) and reflects it immediately. */
  const applySubtitleChoice = useCallback(
    (choice: SubtitleChoice, tracks: SubtitleTrack[]) => {
      setSnap((prev) => (prev ? { ...prev, sid: choice === "no" ? null : choice } : prev));
      void runCommandQuiet(playerCommands.selectSubtitle(choice));
      showNotice(subtitleChoiceLabel(tracks, choice));
    },
    [runCommandQuiet, showNotice],
  );

  // The menu is a side panel (the video stays visible), so choosing a track
  // keeps it open — try several tracks and close with Esc / CC / X when done.
  const handleSelectSubtitle = useCallback(
    (choice: SubtitleChoice) => {
      applySubtitleChoice(choice, subtitleTracksRef.current);
    },
    [applySubtitleChoice],
  );

  /** `C`: cycles embedded + external subtitle tracks, then Off. */
  const cycleSubtitles = useCallback(() => {
    const tracks = subtitleTracksRef.current;
    const current = snapRef.current?.sid ?? null;
    if (tracks.length === 0) {
      showNotice("No subtitles");
      return;
    }
    applySubtitleChoice(nextSubtitleSid(tracks, current), tracks);
  }, [applySubtitleChoice, showNotice]);

  // ----- Subtitles: delay (C4) ----------------------------------------------
  /** Sets the subtitle delay (milliseconds, clamped to ±60 s), applies it in mpv and saves it. */
  const applySubDelay = useCallback(
    (next: number) => {
      const current = snapRef.current;
      if (!current || !current.loaded || current.error) return;
      const clamped = Math.max(
        -SUBTITLE_DELAY_LIMIT_MS,
        Math.min(SUBTITLE_DELAY_LIMIT_MS, Math.round(next)),
      );
      if (clamped === subDelayRef.current) return;
      // A manual change wins over a still-pending restore lookup.
      delayGenRef.current += 1;
      subDelayRef.current = clamped;
      setSubDelayMs(clamped);
      // mpv takes seconds; failures are harmless (the next poll shows mpv's value).
      void runCommandQuiet(playerCommands.setSubDelay(clamped / 1000));
      showNotice(`Subtitle delay: ${formatDelay(clamped)}`);
      // Saved per playable (local video path, or the torrent's file / stream hash).
      void playerApi.subtitleDelaySet(current.path, current.playback, clamped).catch(() => {});
    },
    [runCommandQuiet, showNotice],
  );

  /** Shifts the subtitle delay by `deltaMs` (the buttons send ±100 / ±1000). */
  const handleDelayChange = useCallback(
    (deltaMs: number) => applySubDelay(subDelayRef.current + deltaMs),
    [applySubDelay],
  );

  const handleDelayReset = useCallback(() => applySubDelay(0), [applySubDelay]);

  // ----- Subtitles: style (C5) ----------------------------------------------
  // Changes made in the side panel apply to mpv immediately and are saved
  // globally (the same settings the Settings page edits), debounced while a
  // slider or the colour picker is being dragged.
  const handleStyleChange = useCallback(
    (patch: Partial<SubtitleStyle>) => {
      const currentStyle = subtitleStyleRef.current;
      if (!currentStyle) return;
      const nextStyle: SubtitleStyle = { ...currentStyle, ...patch };
      subtitleStyleRef.current = nextStyle;
      setSubtitleStyle(nextStyle);
      for (const command of subtitleStyleCommands(nextStyle)) {
        void runCommandQuiet(command);
      }
      const base = subSettingsRef.current;
      if (!base) return;
      const nextSettings = applySubtitleStyleToSettings(base, nextStyle);
      subSettingsRef.current = nextSettings;
      if (styleSaveTimerRef.current !== null) {
        window.clearTimeout(styleSaveTimerRef.current);
      }
      styleSaveTimerRef.current = window.setTimeout(() => {
        styleSaveTimerRef.current = null;
        const latest = subSettingsRef.current;
        if (latest) void api.saveSettings(latest).catch(() => {});
      }, 350);
    },
    [runCommandQuiet],
  );

  const handleStyleReset = useCallback(
    () => handleStyleChange(SUBTITLE_STYLE_DEFAULTS),
    [handleStyleChange],
  );

  // ----- Subtitles: add / find (C3) -----------------------------------------
  /** Local video file used for SubDL search + download (streams carry the torrent's file in playback.filePath). */
  const playableSearchPath = useMemo(() => {
    const playbackFile = snap?.playback?.filePath ?? null;
    if (playbackFile) return playbackFile;
    const local = snap?.path ?? currentPath;
    if (local && !isHttpUrl(local)) return local;
    return null;
  }, [snap?.playback?.filePath, snap?.path, currentPath]);
  const searchDisabledReason = playableSearchPath
    ? null
    : "Subtitle search is not available for this stream.";

  /**
   * `sub-add`s a subtitle file into the running mpv (`select` switches to it
   * now). A file that is already loaded as an external track is not added
   * again — it is simply selected (when `select`) and reported as success.
   */
  const addSubtitleFile = useCallback(async (filePath: string, select: boolean): Promise<boolean> => {
    const current = snapRef.current;
    if (!current || !current.loaded || current.error) return false;
    const wanted = normalizePath(filePath);
    const existing = current.trackList.find(
      (track) =>
        track.type === "sub" &&
        track.external === true &&
        typeof track["external-filename"] === "string" &&
        normalizePath(track["external-filename"]) === wanted,
    );
    try {
      if (existing) {
        if (select) {
          setSnap((prev) => (prev ? { ...prev, sid: existing.id } : prev));
          await playerApi.command(playerCommands.selectSubtitle(existing.id));
        }
        return true;
      }
      await playerApi.command(
        playerCommands.addSubtitle(filePath, select ? "select" : "auto", fileName(filePath)),
      );
      return true;
    } catch {
      return false;
    }
  }, []);

  const handlePickSubtitleFile = useCallback(async () => {
    const local = playableSearchPath;
    try {
      const selected = await openDialog({
        multiple: false,
        directory: false,
        title: "Add subtitle file",
        defaultPath: local ? dirName(local) : undefined,
        filters: [{ name: "Subtitles", extensions: SUBTITLE_EXTENSIONS }],
      });
      if (typeof selected !== "string") return;
      const added = await addSubtitleFile(selected, true);
      showNotice(added ? `Subtitles: ${fileName(selected)}` : "Could not add the subtitle file");
    } catch (err) {
      showToast(errorText(err));
    }
  }, [addSubtitleFile, playableSearchPath, showNotice, showToast]);

  const handleSearchSubtitles = useCallback(
    async (forceRefresh: boolean): Promise<SubtitleOption[]> => {
      if (!playableSearchPath) throw new Error("Subtitle search is not available for this stream.");
      const playback = snapRef.current?.playback ?? null;
      return api.searchSubtitles({
        mediaId: playback?.mediaItemId ?? null,
        filePath: playableSearchPath,
        season: playback?.season || null,
        episode: playback?.episode || null,
        forceRefresh,
      });
    },
    [playableSearchPath],
  );

  const handleDownloadSubtitle = useCallback(
    async (option: SubtitleOption): Promise<void> => {
      if (!playableSearchPath) throw new Error("Subtitle search is not available for this stream.");
      const playback = snapRef.current?.playback ?? null;
      const saved = await api.downloadSubtitle({
        mediaId: playback?.mediaItemId ?? null,
        filePath: playableSearchPath,
        downloadUrl: option.download_url,
        language: option.language,
        season: playback?.season || null,
        episode: playback?.episode || null,
      });
      const added = await addSubtitleFile(saved, true);
      showNotice(added ? `Subtitles: ${fileName(saved)}` : "Could not add the subtitle file");
      void emit("player://library-changed").catch(() => {});
    },
    [addSubtitleFile, playableSearchPath, showNotice],
  );

  // ----- File drops (C3) ------------------------------------------------------
  const setDragSource = useCallback(
    (source: "webview" | "catcher", active: boolean) => {
      setDragSources((prev) => (prev[source] === active ? prev : { ...prev, [source]: active }));
      if (active) wake();
    },
    [wake],
  );

  /** Handles files dropped anywhere on the player: subtitle files are added (first selected). */
  const handleDroppedPaths = useCallback(
    (paths: string[]) => {
      setDragSources({ webview: false, catcher: false });
      const subs = paths.filter(isSubtitleFile);
      if (subs.length === 0) {
        showNotice("Drop a subtitle file (.srt, .ass, .vtt)");
        return;
      }
      const current = snapRef.current;
      if (!current || !current.loaded || current.error) {
        showNotice("Open a video before adding subtitles");
        return;
      }
      // A file dropped twice in one gesture is one file.
      const seen = new Set<string>();
      const unique = subs.filter((path) => {
        const key = normalizePath(path);
        if (seen.has(key)) return false;
        seen.add(key);
        return true;
      });
      void (async () => {
        let added = 0;
        for (let i = 0; i < unique.length; i++) {
          if (await addSubtitleFile(unique[i], i === 0)) added += 1;
        }
        if (added > 0) showNotice(`Subtitles: ${fileName(unique[0])}`);
        else showNotice("Could not add the subtitle file");
      })();
    },
    [addSubtitleFile, showNotice],
  );

  // The video area is the native host, whose drop target reports through
  // player://files-dropped / player://files-drag; the header, footer and
  // panels are the webview itself (onDragDropEvent). Both forward here.
  useEffect(() => {
    let disposed = false;
    const unlisteners: UnlistenFn[] = [];
    const track = (promise: Promise<UnlistenFn>) => {
      promise
        .then((fn) => {
          if (disposed) fn();
          else unlisteners.push(fn);
        })
        .catch(() => {});
    };
    track(
      listen<string[]>("player://files-dropped", (event) => {
        setDragSource("catcher", false);
        handleDroppedPaths(Array.isArray(event.payload) ? event.payload : []);
      }),
    );
    track(
      listen<{ active: boolean }>("player://files-drag", (event) => {
        setDragSource("catcher", !!event.payload?.active);
      }),
    );
    track(
      getCurrentWebview().onDragDropEvent((event) => {
        const payload = event.payload;
        if (payload.type === "enter" || payload.type === "over") {
          setDragSource("webview", true);
        } else if (payload.type === "leave") {
          setDragSource("webview", false);
        } else if (payload.type === "drop") {
          setDragSource("webview", false);
          handleDroppedPaths(payload.paths ?? []);
        }
      }),
    );
    return () => {
      disposed = true;
      for (const fn of unlisteners) fn();
    };
  }, [handleDroppedPaths, setDragSource]);

  // Keyboard: C cycles subtitles, Esc closes the subtitle menu. Ignored while
  // typing in a field and when a modifier is held (so shortcuts / menus keep working).
  useEffect(() => {
    if (status !== "ready") return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.defaultPrevented) return;
      const target = event.target as HTMLElement | null;
      if (target) {
        const tag = target.tagName;
        if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT" || target.isContentEditable) {
          return;
        }
      }
      if (event.key === "Escape") {
        if (subMenuOpen) {
          event.preventDefault();
          setSubMenuOpen(false);
        }
        return;
      }
      if (event.ctrlKey || event.metaKey || event.altKey) return;
      // Physical key, so the shortcut also works on non-Latin keyboard layouts.
      if (event.code !== "KeyC" || event.repeat) return;
      const current = snapRef.current;
      if (!current || current.error || !current.loaded) return;
      event.preventDefault();
      cycleSubtitles();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [status, subMenuOpen, cycleSubtitles]);

  if (!trackerRef.current) {
    trackerRef.current = new PlaybackTracker({
      seekTo: (ms) => performSeek(ms, false),
      reload: () => reloadCurrent(true),
      restart: () => stopAtZero(),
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

  /**
   * Press-and-drag on any non-interactive part of the window moves the player
   * (header, footer, empty/error panels, side-panel background). Buttons,
   * fields, sliders, menus and the docked side panel keep their own pointer
   * behaviour. Dragging from the native video area is handled in Rust by the
   * player pointer watcher (WM_NCLBUTTONDOWN + HTCAPTION).
   */
  const handleRootPointerDown = useCallback(
    (event: ReactPointerEvent<HTMLDivElement>) => {
      if (event.button !== 0 || event.defaultPrevented) return;
      const target = event.target as HTMLElement | null;
      if (!target) return;
      if (
        target.closest(
          "button, input, select, textarea, a, [role='slider'], [role='dialog'], [role='listbox'], [role='tab'], [data-no-drag], [data-picker-bounds]",
        )
      ) {
        return;
      }
      event.preventDefault();
      appWindow.startDragging().catch(() => {});
    },
    [appWindow],
  );

  return (
    <div
      className="relative h-screen w-screen select-none overflow-hidden bg-[#0b0b0c] text-zinc-100"
      onPointerMove={wake}
      onPointerDown={(event) => {
        wake();
        handleRootPointerDown(event);
      }}
    >
      {/* Header — hidden together with the footer only while the chrome auto-hides in fullscreen */}
      {status === "ready" && showChrome && (
        <header
          data-tauri-drag-region
          className="absolute inset-x-0 top-0 z-10 flex h-12 items-center justify-between gap-3 border-b border-white/5 bg-[#0b0b0c] pl-4 pr-1.5"
        >
          <div data-tauri-drag-region className="flex min-w-0 items-center gap-2.5">
            <img
              src="/icon.svg"
              alt=""
              draggable={false}
              data-tauri-drag-region
              className="h-6 w-6 shrink-0"
            />
            <span
              data-tauri-drag-region
              className="truncate text-[13px] font-medium tracking-tight text-zinc-200"
            >
              {title}
            </span>
          </div>
          <div className="flex shrink-0 items-center gap-1">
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
            subMenuOpen && showChrome
              ? "pointer-events-none absolute bottom-[4.5rem] left-0 right-[22rem] top-12"
              : showChrome
                ? "pointer-events-none absolute inset-x-0 bottom-[4.5rem] top-12"
                : "pointer-events-none absolute inset-0"
          }
        />
      )}

      {/* Subtitle menu (tracks + delay + add/find): docked to the right of the
          stage so the video stays visible and shrinks beside it while open. */}
      {status === "ready" && !errorMessage && hasFile && snap && subMenuOpen && (
        <SubtitleMenu
          tracks={subtitleTracksList}
          selectedSid={snap.sid}
          onSelect={handleSelectSubtitle}
          onClose={() => setSubMenuOpen(false)}
          onAddFile={() => void handlePickSubtitleFile()}
          onSearch={handleSearchSubtitles}
          onDownload={handleDownloadSubtitle}
          searchDisabledReason={searchDisabledReason}
          delayMs={subDelayMs}
          onDelayChange={handleDelayChange}
          onDelayReset={handleDelayReset}
          style={subtitleStyle}
          onStyleChange={handleStyleChange}
          onStyleReset={handleStyleReset}
          languageSetting={subLanguageSetting}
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
          notice={dragOver ? "Drop subtitle file to add it" : notice}
          subtitlesOpen={subMenuOpen}
          showStop={showStartOver}
          onStop={() => void trackerRef.current?.startOver()}
          isFullscreen={isFullscreen}
          onSeek={handleSeek}
          onTogglePlay={handleTogglePlay}
          onSeekBy={handleSeekBy}
          onToggleSubtitles={() => setSubMenuOpen((open) => !open)}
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
