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
  Maximize2,
  Minus,
  Minimize2,
  Pause,
  PictureInPicture2,
  Play,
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
  type MpvTrack,
  type PlaybackContext,
  type PlayerPrefsPatch,
  type PlayerSnapshot,
  type TrackPrefs,
} from "@/lib/player/api";
import {
  SUB_TRACK_OFF,
  findTrackIdBySignature,
  formatSpeed,
  normalizeSpeed,
  screenshotFolderName,
  trackSignature,
} from "@/lib/player/prefs";
import { PlaybackTracker } from "@/lib/player/progress";
import {
  PLAYER_ACTIONS,
  actionForEvent,
  isTypingTarget,
  resolveKeymap,
  type PlayerActionId,
  type ShortcutOverrides,
} from "@/lib/player/shortcuts";
import { hasOpenPicker } from "@/lib/ui/pickers";
import {
  audioTracks,
  nextSubtitleSid,
  subtitleChoiceLabel,
  subtitleTracks,
  type AudioTrack,
  type SubtitleChoice,
  type SubtitleTrack,
} from "@/lib/player/tracks";
import { parseChapters } from "@/lib/player/chapters";
import { Toast, useToast } from "@/components/ui/toast";
import ChapterMenu from "./ChapterMenu";
import ControlBar from "./ControlBar";
import PlaybackPanel from "./PlaybackPanel";
import PlayerSidePanel from "./PlayerSidePanel";
import ShortcutSheet from "./ShortcutSheet";
import SubtitleMenu from "./SubtitleMenu";

/** The docked side panels / full-stage panels (D3, D5) share one open slot. */
type PlayerPanel = "subtitles" | "playback" | "chapters" | "shortcuts" | null;

const VIDEO_EXTENSIONS = ["mkv", "mp4", "m4v", "mov", "avi", "webm", "ts", "m2ts", "wmv", "flv"];
const SUBTITLE_EXTENSIONS = ["srt", "ass", "ssa", "vtt", "sub"];
const CHROME_HIDE_DELAY_MS = 3000;
const SEEK_HOLD_MS = 450;
/** How long a footer notice ("Subtitles: English") stays on screen. */
const NOTICE_MS = 2500;
/** How long an OSD toast (volume / speed / delay / seek jump) stays on screen. */
const OSD_MS = 1800;
/** Mini player (D4): how long the hover bar stays up after pointer activity. */
const MINI_BAR_HIDE_MS = 2500;
/** Debounce for saving the volume preference (speed / fullscreen save at once). */
const PREFS_SAVE_DELAY_MS = 400;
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

/** Whether two playback paths are the same source (HTTP URLs exact, local files normalized). */
function sameSourcePath(a: string, b: string): boolean {
  if (isHttpUrl(a) || isHttpUrl(b)) return a.trim() === b.trim();
  return normalizePath(a) === normalizePath(b);
}

function errorText(err: unknown): string {
  if (typeof err === "string") return err;
  if (err instanceof Error) return err.message;
  return String(err);
}

/** D4: signature of the raw mpv track with this id and type (null when absent). */
function signatureOfTrack(
  trackList: unknown,
  type: "audio" | "sub",
  id: number,
): string | null {
  if (!Array.isArray(trackList)) return null;
  const raw = (trackList as MpvTrack[]).find(
    (track) => track && track.type === type && track.id === id,
  );
  return raw ? trackSignature(raw) : null;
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
  "inline-flex h-9 cursor-pointer items-center gap-2 rounded-md bg-zinc-100 px-3.5 text-[13px] font-medium text-zinc-900 transition-colors hover:bg-white focus-visible:outline-none";
const secondaryButton =
  "inline-flex h-9 cursor-pointer items-center gap-2 rounded-md border border-white/15 px-3.5 text-[13px] font-medium text-zinc-200 transition-colors hover:bg-white/10 focus-visible:outline-none";
const iconButton =
  "inline-flex h-8 w-9 shrink-0 cursor-pointer items-center justify-center rounded text-zinc-300 transition-colors hover:bg-white/10 hover:text-white focus-visible:outline-none disabled:cursor-default disabled:opacity-40";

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
  // Subtitles / playback (audio, speed, seek) / chapters are docked side
  // panels; shortcuts is the full-stage cheat-sheet. Only one panel is open
  // at a time (D3); subtitles and playback share one tabbed shell (D5).
  const [panel, setPanel] = useState<PlayerPanel>(null);
  const subMenuOpen = panel === "subtitles";
  const playbackOpen = panel === "playback";
  const chaptersOpen = panel === "chapters";
  const sheetOpen = panel === "shortcuts";
  const sidePanelOpen = subMenuOpen || playbackOpen || chaptersOpen;
  const togglePanel = useCallback((next: Exclude<PlayerPanel, null>) => {
    setPanel((current) => (current === next ? null : next));
  }, []);
  // OSD toast (D3): short message shown in the header strip (layout B has no
  // DOM over the video). `id` re-keys the pill so a repeated value animates.
  const [osd, setOsd] = useState<{ text: string; id: number } | null>(null);
  const osdTimerRef = useRef<number | null>(null);
  const osdIdRef = useRef(0);
  const [notice, setNotice] = useState<string | null>(null);
  // Mini player (D4): a small always-on-top mode of this same window (same
  // mpv session, so playback never hiccups). The header and footer give way
  // to a 36 px hover bar that hides itself while playback continues.
  const [mini, setMini] = useState(false);
  const miniRef = useRef(false);
  miniRef.current = mini;
  const [miniBarHidden, setMiniBarHidden] = useState(false);
  const miniBarHideTimerRef = useRef<number | null>(null);
  const miniCanHideRef = useRef(false);
  // Screenshots (D6/D8): chosen base folder ("" = the video's folder; each
  // title saves into a "<Title> Screenshots" subfolder) and whether a capture
  // is currently being written.
  const [screenshotDir, setScreenshotDir] = useState("");
  const [screenshotBusy, setScreenshotBusy] = useState(false);
  // D8: a "seek to this timestamp" request from the title page's Screenshots
  // tab. It runs once the matching file is loaded (or, after a reload, once
  // the previous load has cleared so it is not applied to the outgoing file).
  const [pendingSeek, setPendingSeek] = useState<{
    path: string;
    positionMs: number;
    armed: boolean;
  } | null>(null);
  /** Latest `performSeek`, so the pending-seek effect and event listener stay mounted. */
  const performSeekRef = useRef<(ms: number, userSeek: boolean) => void>(() => {});
  // Remembered preferences (D4): volume is debounced, speed / fullscreen save
  // at once. Patched on top of each other and flushed on close / unmount.
  const pendingPrefsRef = useRef<PlayerPrefsPatch>({});
  const prefsTimerRef = useRef<number | null>(null);
  // Track memory (D4): last audio / subtitle choice of the loaded playable.
  const trackPrefsForRef = useRef<string | null>(null);
  /** Remembered track choices of the loaded playable, tagged with its path. */
  const [trackPrefs, setTrackPrefs] = useState<{ path: string; prefs: TrackPrefs } | null>(null);
  const loadedTrackPrefs = snap?.path && trackPrefs?.path === snap.path ? trackPrefs.prefs : null;
  /** Path whose remembered audio track was already restored into mpv. */
  const audioRestoredForRef = useRef<string | null>(null);
  /** Signature (or "off") already restored as the subtitle choice for the loaded playable. */
  const subRestoredForRef = useRef<string | null>(null);
  /** Path whose resolved subtitle files finished being added (D4). */
  const [subsDonePath, setSubsDonePath] = useState<string | null>(null);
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
  /** Shortcut overrides (D1) from settings; defaults come from shortcuts.ts. */
  const [shortcutOverrides, setShortcutOverrides] = useState<ShortcutOverrides>({});
  const keymap = useMemo(() => resolveKeymap(shortcutOverrides), [shortcutOverrides]);
  const keymapRef = useRef(keymap);
  keymapRef.current = keymap;
  /** Runs a matched shortcut action; assigned after the playback handlers exist. */
  const runShortcutRef = useRef<(action: PlayerActionId) => void>(() => {});
  const appWindow = useMemo(() => getCurrentWindow(), []);

  /**
   * Loads the global settings that carry the subtitle style. Skipped while a
   * style change from this panel is still waiting to be saved, so an incoming
   * "settings-changed" event cannot undo the user's newest adjustments.
   */
  const refreshSubtitleStyle = useCallback(async () => {
    try {
      const settings = await api.getSettings();
      // Shortcuts are edited in the main window only, so they can always be
      // refreshed from the latest settings (D1).
      setShortcutOverrides(settings.player_shortcuts ?? {});
      if (styleSaveTimerRef.current !== null) {
        // A style change from this panel is still waiting to be saved: keep
        // its style fields, but carry the newer shortcut overrides along so
        // the pending save does not write stale shortcuts back.
        if (subSettingsRef.current) {
          subSettingsRef.current = {
            ...subSettingsRef.current,
            player_shortcuts: settings.player_shortcuts ?? {},
          };
        }
        return;
      }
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
  /** True while the mini player's hover bar takes up the bottom 36 px. */
  const miniBarShown = !mini || !miniBarHidden;
  const subtitleTracksList = useMemo(() => subtitleTracks(snap?.trackList), [snap?.trackList]);
  const subtitleTracksRef = useRef<SubtitleTrack[]>(subtitleTracksList);
  subtitleTracksRef.current = subtitleTracksList;
  const audioTracksList = useMemo(() => audioTracks(snap?.trackList), [snap?.trackList]);
  const audioTracksRef = useRef<AudioTrack[]>(audioTracksList);
  audioTracksRef.current = audioTracksList;
  const chaptersList = useMemo(() => parseChapters(snap?.chapterList), [snap?.chapterList]);
  // Layout B: DOM panels cannot draw over the native host, so the host is
  // parked off-screen whenever the stage shows DOM content instead (empty
  // state, error panel, shortcut cheat-sheet) or does not exist yet. The
  // subtitle / audio / chapter panels are docked side panels: the stage
  // shrinks beside them so the video stays visible while they are open.
  const hideHost =
    status !== "ready" || !!errorMessage || !hasFile || (sheetOpen && !mini);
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

  // ----- Screenshot timestamp seek (D8) -------------------------------------
  // Registered before the attach effect so a freshly opened window is already
  // listening by the time the main window loads the source and emits the
  // request.
  useEffect(() => {
    let disposed = false;
    let unlisten: UnlistenFn | undefined;
    listen<{ path?: string | null; positionMs?: number | null; reload?: boolean }>(
      "player://seek-to",
      (event) => {
        const payload = event.payload ?? {};
        const path = typeof payload.path === "string" ? payload.path.trim() : "";
        const positionMs =
          typeof payload.positionMs === "number" && Number.isFinite(payload.positionMs)
            ? Math.max(0, Math.round(payload.positionMs))
            : null;
        if (!path || positionMs == null) return;
        const current = snapRef.current;
        const sameLoaded =
          !!current &&
          current.loaded &&
          !current.error &&
          !!current.path &&
          sameSourcePath(current.path, path);
        // A reload request that arrives while the old snapshot still shows
        // the same file loaded must wait for it to clear first.
        const waitForReload = payload.reload === true && sameLoaded;
        setPendingSeek({ path, positionMs, armed: !waitForReload });
      },
    )
      .then((fn) => {
        if (disposed) fn();
        else unlisten = fn;
      })
      .catch(() => {});
    return () => {
      disposed = true;
      unlisten?.();
    };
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
  const stageVisible =
    status === "ready" && !errorMessage && hasFile && (mini || !sheetOpen);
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
  }, [status, stageVisible, hideHost, showChrome, sidePanelOpen, mini, miniBarShown, reportRect]);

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
        setSubsDonePath(null);
        audioRestoredForRef.current = null;
        subRestoredForRef.current = null;
        setPanel(null);
      }
      return;
    }
    const path = snap.path;
    if (subsAddedForRef.current === path) return;
    subsAddedForRef.current = path;
    setSubsDonePath(null);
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
      } finally {
        // D4: the remembered subtitle choice is restored only after the
        // resolved files are in, so the auto-select above cannot override it.
        if (subsGenRef.current === gen) setSubsDonePath(path);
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

  // Close any open panel when the stage it covers is needed again.
  useEffect(() => {
    if (panel !== null && (status !== "ready" || !!errorMessage || !hasFile || isEnded)) {
      setPanel(null);
    }
  }, [panel, status, errorMessage, hasFile, isEnded]);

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
    !mini &&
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
    panel === null &&
    !osd &&
    !toast;

  // Mini player (D4): the hover bar may hide itself only while playback is
  // actually running and nothing needs it (panel, toast, source change).
  const miniCanHide =
    mini &&
    status === "ready" &&
    !errorMessage &&
    !!snap &&
    snap.loaded &&
    !snap.paused &&
    !snap.buffering &&
    !snap.error &&
    !loadingFile &&
    panel === null &&
    !toast;
  miniCanHideRef.current = miniCanHide;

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
  const clearMiniBarTimer = useCallback(() => {
    if (miniBarHideTimerRef.current !== null) {
      window.clearTimeout(miniBarHideTimerRef.current);
      miniBarHideTimerRef.current = null;
    }
  }, []);
  /** Mini player: shows the hover bar again and restarts its idle countdown. */
  const wakeMiniBar = useCallback(() => {
    if (!miniRef.current) return;
    clearMiniBarTimer();
    setMiniBarHidden(false);
    if (!miniCanHideRef.current) return;
    miniBarHideTimerRef.current = window.setTimeout(() => {
      miniBarHideTimerRef.current = null;
      setMiniBarHidden(true);
    }, MINI_BAR_HIDE_MS);
  }, [clearMiniBarTimer]);
  /** Any pointer activity (over the chrome or over the video) shows the chrome and restarts the timer. */
  const wake = useCallback(() => {
    setChromeHidden(false);
    wakeMiniBar();
    scheduleHide();
  }, [scheduleHide, wakeMiniBar]);

  // Mini player bar: visible whenever playback is paused / idle or chrome is
  // needed; while playing it appears on pointer activity and hides again.
  useEffect(() => {
    if (!mini || !miniCanHide) {
      clearMiniBarTimer();
      setMiniBarHidden(false);
      return;
    }
    wakeMiniBar();
  }, [mini, miniCanHide, clearMiniBarTimer, wakeMiniBar]);

  // ----- Screenshot folder (D6) ---------------------------------------------
  // Loaded once the player is ready; the default is "" (the video's folder).
  useEffect(() => {
    if (status !== "ready") return;
    let disposed = false;
    playerApi
      .screenshotDirGet()
      .then((dir) => {
        if (!disposed) setScreenshotDir(dir);
      })
      .catch(() => {});
    return () => {
      disposed = true;
    };
  }, [status]);

  // ----- Remembered preferences (D4) -----------------------------------------
  /** Sends any pending preference patch (called by the debounce, on close and on unmount). */
  const flushPrefs = useCallback(() => {
    if (prefsTimerRef.current !== null) {
      window.clearTimeout(prefsTimerRef.current);
      prefsTimerRef.current = null;
    }
    const patch = pendingPrefsRef.current;
    pendingPrefsRef.current = {};
    if (Object.keys(patch).length === 0) return;
    void playerApi.prefsSet(patch).catch(() => {});
  }, []);
  /** Queues a preference change; volume is debounced, speed / fullscreen save at once. */
  const savePrefs = useCallback(
    (patch: PlayerPrefsPatch, immediate = false) => {
      pendingPrefsRef.current = { ...pendingPrefsRef.current, ...patch };
      if (immediate) {
        flushPrefs();
        return;
      }
      if (prefsTimerRef.current !== null) window.clearTimeout(prefsTimerRef.current);
      prefsTimerRef.current = window.setTimeout(() => {
        prefsTimerRef.current = null;
        flushPrefs();
      }, PREFS_SAVE_DELAY_MS);
    },
    [flushPrefs],
  );
  useEffect(() => () => flushPrefs(), [flushPrefs]);

  /** Switches the same window into / out of the mini player (D4). */
  const setMiniMode = useCallback(
    async (next: boolean) => {
      if (miniRef.current === next) return;
      miniRef.current = next;
      setMini(next);
      if (next) {
        // A docked panel / toast / hidden chrome have no place in mini mode.
        setPanel(null);
        setChromeHidden(false);
        setDragging(false);
        setDragSources({ webview: false, catcher: false });
        setMiniBarHidden(false);
        clearMiniBarTimer();
      }
      try {
        await playerApi.setMini(next);
      } catch (err) {
        miniRef.current = !next;
        setMini(!next);
        setUiError(String(err));
      }
    },
    [clearMiniBarTimer],
  );
  // A source error has no room in the mini player (and no way to recover):
  // return to the normal window so the error panel and its buttons are shown.
  useEffect(() => {
    if (mini && errorMessage) void setMiniMode(false);
  }, [mini, errorMessage, setMiniMode]);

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

  // ----- Track memory (D4) ---------------------------------------------------
  // Audio and subtitle track choices are remembered per playable (keyed like
  // the subtitle delay) and restored once per load. Audio is restored as soon
  // as mpv reports the audio tracks; subtitles wait until the resolved
  // subtitle files have been added so the automatic selection cannot win.
  useEffect(() => {
    if (status !== "ready") return;
    if (!snap?.loaded || !snap.path) {
      if (!snap?.loaded) {
        trackPrefsForRef.current = null;
        setTrackPrefs(null);
      }
      return;
    }
    const path = snap.path;
    if (trackPrefsForRef.current === path) return;
    trackPrefsForRef.current = path;
    setTrackPrefs(null);
    let cancelled = false;
    const playback = snap.playback;
    void (async () => {
      let prefs: TrackPrefs = { audioTrack: null, subTrack: null };
      try {
        prefs = await playerApi.trackPrefsGet(path, playback);
      } catch {
        // No remembered tracks: keep mpv's defaults.
      }
      if (cancelled || trackPrefsForRef.current !== path) return;
      const current = snapRef.current;
      if (!current || current.path !== path || !current.loaded) return;
      setTrackPrefs({ path, prefs });
    })();
    return () => {
      cancelled = true;
    };
  }, [status, snap?.loaded, snap?.path]);

  // Restore the remembered audio track (`aid`).
  useEffect(() => {
    if (status !== "ready" || !snap?.loaded || !snap.path) return;
    const path = snap.path;
    if (audioRestoredForRef.current === path) return;
    if (!loadedTrackPrefs) return;
    const saved = loadedTrackPrefs.audioTrack;
    if (!saved) {
      audioRestoredForRef.current = path;
      return;
    }
    // Wait for mpv to report the audio tracks before deciding there is no match.
    if (audioTracksList.length === 0) return;
    audioRestoredForRef.current = path;
    const id = findTrackIdBySignature(snap.trackList, "audio", saved);
    if (id === null || snap.aid === id) return;
    setSnap((prev) => (prev ? { ...prev, aid: id } : prev));
    void runCommandQuiet(playerCommands.selectAudio(id));
  }, [
    status,
    snap?.loaded,
    snap?.path,
    snap?.trackList,
    snap?.aid,
    loadedTrackPrefs,
    audioTracksList,
    runCommandQuiet,
  ]);

  // Restore the remembered subtitle choice (`sid`), or Off.
  useEffect(() => {
    if (status !== "ready" || !snap?.loaded || !snap.path) return;
    const path = snap.path;
    if (subRestoredForRef.current === path) return;
    if (!loadedTrackPrefs) return;
    // Wait until the resolved subtitle files are in the track list.
    if (subsDonePath !== path) return;
    const saved = loadedTrackPrefs.subTrack;
    if (!saved) {
      subRestoredForRef.current = path;
      return;
    }
    if (saved === SUB_TRACK_OFF) {
      subRestoredForRef.current = path;
      if (snap.sid !== null) {
        setSnap((prev) => (prev ? { ...prev, sid: null } : prev));
        void runCommandQuiet(playerCommands.selectSubtitle("no"));
      }
      return;
    }
    if (subtitleTracksList.length === 0) return;
    subRestoredForRef.current = path;
    const id = findTrackIdBySignature(snap.trackList, "sub", saved);
    if (id === null || snap.sid === id) return;
    setSnap((prev) => (prev ? { ...prev, sid: id } : prev));
    void runCommandQuiet(playerCommands.selectSubtitle(id));
  }, [
    status,
    snap?.loaded,
    snap?.path,
    snap?.trackList,
    snap?.sid,
    loadedTrackPrefs,
    subsDonePath,
    subtitleTracksList,
    runCommandQuiet,
  ]);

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
      setPanel(null);
      setPendingSeek(null);
      subsAddedForRef.current = null;
      subsGenRef.current += 1;
      setSubsDonePath(null);
      trackPrefsForRef.current = null;
      setTrackPrefs(null);
      audioRestoredForRef.current = null;
      subRestoredForRef.current = null;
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
  performSeekRef.current = performSeek;

  // D8: apply a pending screenshot timestamp seek once its file is loaded.
  useEffect(() => {
    if (!pendingSeek) return;
    const current = snapRef.current;
    if (!pendingSeek.armed) {
      const stillOldLoad =
        !!current &&
        current.loaded &&
        !current.error &&
        !!current.path &&
        sameSourcePath(current.path, pendingSeek.path);
      if (!stillOldLoad) {
        setPendingSeek((prev) =>
          prev === pendingSeek ? { ...prev, armed: true } : prev,
        );
      }
      return;
    }
    if (!current) return;
    if (current.error) {
      setPendingSeek((prev) => (prev === pendingSeek ? null : prev));
      return;
    }
    if (!current.loaded || !current.path) return;
    if (!sameSourcePath(current.path, pendingSeek.path)) return;
    setPendingSeek((prev) => (prev === pendingSeek ? null : prev));
    performSeekRef.current(pendingSeek.positionMs, true);
  }, [pendingSeek, snap]);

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
  /** Shows an OSD toast in the header strip (D3) and keeps the chrome awake for it. */
  const showOsd = useCallback(
    (text: string) => {
      osdIdRef.current += 1;
      setOsd({ text, id: osdIdRef.current });
      if (osdTimerRef.current !== null) window.clearTimeout(osdTimerRef.current);
      osdTimerRef.current = window.setTimeout(() => {
        osdTimerRef.current = null;
        setOsd(null);
      }, OSD_MS);
      wake();
    },
    [wake],
  );
  useEffect(
    () => () => {
      if (noticeTimerRef.current !== null) window.clearTimeout(noticeTimerRef.current);
      if (osdTimerRef.current !== null) window.clearTimeout(osdTimerRef.current);
      if (miniBarHideTimerRef.current !== null) {
        window.clearTimeout(miniBarHideTimerRef.current);
      }
    },
    [],
  );

  // OSD toast when mpv's playback speed changes (D3). No speed control exists
  // in the UI yet, so this also covers changes sent through mpv commands and
  // stays ready for the speed control in D4. The first loaded value is only
  // recorded as a baseline.
  const lastSpeedRef = useRef<number | null>(null);
  useEffect(() => {
    if (status !== "ready" || !snap?.loaded) {
      lastSpeedRef.current = null;
      return;
    }
    const speed = snap.speed;
    if (lastSpeedRef.current === null) {
      lastSpeedRef.current = speed;
      return;
    }
    if (Math.abs(speed - lastSpeedRef.current) < 0.005) return;
    lastSpeedRef.current = speed;
    showOsd(`Speed ${formatSpeed(speed)}×`);
  }, [status, snap?.loaded, snap?.speed, showOsd]);

  /** Switches the active subtitle (or turns them off), reflects it immediately and remembers it (D4). */
  const applySubtitleChoice = useCallback(
    (choice: SubtitleChoice, tracks: SubtitleTrack[]) => {
      setSnap((prev) => (prev ? { ...prev, sid: choice === "no" ? null : choice } : prev));
      void runCommandQuiet(playerCommands.selectSubtitle(choice));
      showNotice(subtitleChoiceLabel(tracks, choice));
      const current = snapRef.current;
      if (!current) return;
      const value =
        choice === "no" ? SUB_TRACK_OFF : signatureOfTrack(current.trackList, "sub", choice);
      if (value) {
        void playerApi
          .trackPrefSet(current.path, current.playback, "sub", value)
          .catch(() => {});
      }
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

  // ----- Audio tracks (D3) --------------------------------------------------
  /** Switches the audio track (`aid`), reflects it immediately and remembers it (D4). */
  const handleSelectAudio = useCallback(
    (id: number) => {
      setSnap((prev) => (prev ? { ...prev, aid: id } : prev));
      void runCommandQuiet(playerCommands.selectAudio(id));
      const track = audioTracksRef.current.find((item) => item.id === id);
      showOsd(track ? `Audio: ${track.name}` : "Audio track changed");
      const current = snapRef.current;
      if (!current) return;
      const value = signatureOfTrack(current.trackList, "audio", id);
      if (value) {
        void playerApi
          .trackPrefSet(current.path, current.playback, "audio", value)
          .catch(() => {});
      }
    },
    [runCommandQuiet, showOsd],
  );

  // ----- Chapters (D3) ------------------------------------------------------
  /** Jumps to a chapter start time (ms). */
  const handleSelectChapter = useCallback(
    (timeMs: number) => {
      performSeek(timeMs, true);
    },
    [performSeek],
  );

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
      showOsd(`Subtitle delay ${formatDelay(clamped)}`);
      // Saved per playable (local video path, or the torrent's file / stream hash).
      void playerApi.subtitleDelaySet(current.path, current.playback, clamped).catch(() => {});
    },
    [runCommandQuiet, showOsd],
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

  // Keyboard (D1/D3): shortcuts come from the keymap in `shortcuts.ts` with
  // the user's overrides from settings; `C` cycles subtitles and `V` opens the
  // audio menu by default; F1 or `?` (Shift+Slash) toggles the cheat-sheet;
  // Esc closes whichever panel is open (sub-menu views handle Esc themselves
  // in the capture phase). Ignored while typing in a field, while a picker
  // popover is open, and for non-repeatable actions on key repeat.
  useEffect(() => {
    if (status !== "ready") return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.defaultPrevented) return;
      if (isTypingTarget(event.target)) return;
      if (event.key === "Escape") {
        if (hasOpenPicker()) return;
        if (panel !== null) {
          event.preventDefault();
          setPanel(null);
        }
        return;
      }
      if (hasOpenPicker()) return;
      const current = snapRef.current;
      if (!current || current.error) return;
      const ended = !!current.eofReached && !current.loaded;
      if (!current.loaded && !ended) return;
      // Physical `code` (layout-independent): pressing the C key on any layout
      // gives `KeyC`, and custom bindings work the same way.
      const action = actionForEvent(event, keymapRef.current);
      if (action) {
        const def = PLAYER_ACTIONS.find((item) => item.id === action);
        if (event.repeat && !def?.repeatable) return;
        event.preventDefault();
        runShortcutRef.current(action);
        return;
      }
      // `?` (Shift+Slash on a US layout) is the second default key for the
      // cheat-sheet (D3); it yields to any action bound to Shift+Slash above.
      if (
        event.code === "Slash" &&
        event.shiftKey &&
        !event.ctrlKey &&
        !event.altKey &&
        !event.metaKey &&
        !event.repeat
      ) {
        event.preventDefault();
        // The mini player has no room for the cheat-sheet (D4).
        if (!miniRef.current) togglePanel("shortcuts");
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [status, panel, togglePanel]);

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
      // Build on a seek that is still being held (rapid clicks / held shortcut
      // key), so repeated ±steps accumulate instead of re-reading the poll.
      const hold = seekHoldRef.current;
      const base = hold && Date.now() < hold.until ? hold.posMs : current.positionMs;
      performSeek(base + seconds * 1000, true);
      // Whole-minute jumps (the Playback tab's ±1 min buttons) read "+1 min";
      // everything else stays in seconds.
      const abs = Math.abs(seconds);
      const magnitude = abs >= 60 && abs % 60 === 0 ? `${abs / 60} min` : `${abs} s`;
      showOsd(`${seconds > 0 ? "+" : "−"}${magnitude}`);
    },
    [performSeek, showOsd],
  );

  const handleVolumeChange = useCallback(
    (volume: number) => {
      const next = Math.round(Math.min(100, Math.max(0, volume)));
      const wasMuted = !!snap?.muted;
      setSnap((prev) => (prev ? { ...prev, volume: next, muted: false } : prev));
      void runCommand(playerCommands.setVolume(next));
      if (wasMuted) void runCommand(playerCommands.setMuted(false));
      showOsd(`Volume ${next}%`);
      // Remembered across sessions (D4); debounced while a slider is dragged.
      savePrefs({ volume: next });
    },
    [snap?.muted, runCommand, showOsd, savePrefs],
  );

  /**
   * Applies a playback speed (D4/D5). Called with a preset from the Playback
   * tab; the speed is normalized like Rust does, applied optimistically and
   * remembered at once.
   */
  const handleSpeedChange = useCallback(
    (value: number) => {
      const speed = normalizeSpeed(value);
      const current = snapRef.current?.speed ?? 1;
      if (Math.abs(current - speed) < 0.005) return;
      setSnap((prev) => (prev ? { ...prev, speed } : prev));
      void runCommandQuiet(playerCommands.setSpeed(speed));
      savePrefs({ speed }, true);
      // The speed OSD comes from the `snap.speed` watcher above.
    },
    [runCommandQuiet, savePrefs],
  );

  /** Steps one frame (D5). mpv pauses after the step, mirrored optimistically. */
  const handleFrameStep = useCallback(
    (direction: 1 | -1) => {
      const current = snapRef.current;
      if (!current || current.error || !current.loaded) return;
      setSnap((prev) => (prev ? { ...prev, paused: true } : prev));
      void runCommandQuiet(playerCommands.frameStep(direction));
      showOsd(direction > 0 ? "Next frame" : "Previous frame");
    },
    [runCommandQuiet, showOsd],
  );

  /** Captures the current frame to the saved screenshot folder (D6). */
  const handleTakeScreenshot = useCallback(async () => {
    if (screenshotBusy) return;
    setScreenshotBusy(true);
    try {
      await playerApi.takeScreenshot();
      showOsd("Screenshot saved");
      // The title page's Screenshots tab listens for this via the main window.
      void emit("player://library-changed").catch(() => {});
    } catch (err) {
      showNotice(errorText(err));
      showOsd("Screenshot failed");
    } finally {
      setScreenshotBusy(false);
    }
  }, [screenshotBusy, showNotice, showOsd]);

  /** Lets the user pick a screenshot folder; blank is never returned by the dialog. */
  const handleChooseScreenshotDir = useCallback(async () => {
    try {
      const selected = await openDialog({
        directory: true,
        multiple: false,
        title: "Choose screenshot folder",
        defaultPath: screenshotDir || undefined,
      });
      if (typeof selected !== "string") return;
      const saved = await playerApi.screenshotDirSet(selected);
      setScreenshotDir(saved);
      showOsd("Screenshot folder updated");
    } catch (err) {
      showNotice(errorText(err));
    }
  }, [screenshotDir, showNotice, showOsd]);

  /** Resets screenshots to the folder of the video being played. */
  const handleResetScreenshotDir = useCallback(async () => {
    try {
      const saved = await playerApi.screenshotDirSet("");
      setScreenshotDir(saved);
      showOsd("Screenshots save beside the video");
    } catch (err) {
      showNotice(errorText(err));
    }
  }, [showNotice, showOsd]);

  const handleToggleMute = useCallback(() => {
    const nextMuted = !(snap?.muted ?? false);
    setSnap((prev) => (prev ? { ...prev, muted: nextMuted } : prev));
    void runCommand(playerCommands.setMuted(nextMuted));
    showOsd(nextMuted ? "Muted" : "Unmuted");
  }, [snap?.muted, runCommand, showOsd]);

  const toggleFullscreen = useCallback(async () => {
    // In the mini player `F` / the fullscreen toggle restores the normal
    // window instead (fullscreen is one of the restored states).
    if (miniRef.current) {
      await setMiniMode(false);
      return;
    }
    try {
      const next = !(await appWindow.isFullscreen());
      await appWindow.setFullscreen(next);
      setIsFullscreen(next);
      // Remembered across sessions (D4) — only explicit toggles are saved.
      savePrefs({ fullscreen: next }, true);
    } catch (err) {
      setUiError(String(err));
    }
  }, [appWindow, savePrefs, setMiniMode]);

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
    flushPrefs();
    await flushForClose();
    try {
      // Rust shuts mpv down and force-destroys the window (no close-requested
      // round-trip), so closing works even while a file is still opening.
      await playerApi.closeWindow();
    } catch {
      // The window may already be closing; allow a retry.
      closingRef.current = false;
    }
  }, [flushForClose, flushPrefs]);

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
  // D8: screenshots save into a "<Title> Screenshots" subfolder of the chosen
  // folder (or of the video's folder). Mirror that name and base here so the
  // Playback tab shows the real destination.
  const screenshotFolder = screenshotFolderName(title);
  const localVideoPath =
    (snap?.path && !isHttpUrl(snap.path) ? snap.path : null) ??
    snap?.playback?.filePath ??
    (currentPath && !isHttpUrl(currentPath) ? currentPath : null);
  const screenshotBaseDir =
    screenshotDir || (localVideoPath ? dirName(localVideoPath) ?? null : null);
  const screenshotFolderPath = screenshotBaseDir
    ? `${screenshotBaseDir.replace(/[\\/]+$/, "")}\\${screenshotFolder}`
    : null;
  // D7: clicking the header title opens the tracked title's page in the main
  // window. Untracked files / streams (no mediaItemId) keep a plain label.
  const titleMediaItemId = snap?.playback?.mediaItemId ?? null;
  const handleOpenTitlePage = useCallback(async () => {
    if (titleMediaItemId == null) return;
    try {
      await emit("player://open-title", { mediaItemId: titleMediaItemId });
      await api.focusMainWindow();
    } catch (err) {
      showNotice(errorText(err));
    }
  }, [titleMediaItemId, showNotice]);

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

  // D1: dispatch for shortcuts matched by the keyboard listener above. Kept in
  // a ref so the listener can stay mounted while handlers change each render.
  runShortcutRef.current = (action: PlayerActionId) => {
    switch (action) {
      case "play-pause":
        handleTogglePlay();
        break;
      case "seek-back-5":
        handleSeekBy(-5);
        break;
      case "seek-forward-5":
        handleSeekBy(5);
        break;
      case "seek-back-10":
        handleSeekBy(-10);
        break;
      case "seek-forward-10":
        handleSeekBy(10);
        break;
      case "volume-up":
        handleVolumeChange((snapRef.current?.volume ?? 0) + 5);
        break;
      case "volume-down":
        handleVolumeChange((snapRef.current?.volume ?? 0) - 5);
        break;
      case "toggle-mute":
        handleToggleMute();
        break;
      case "toggle-fullscreen":
        void toggleFullscreen();
        break;
      case "cycle-subtitles": {
        const current = snapRef.current;
        if (!current || current.error || !current.loaded) break;
        cycleSubtitles();
        break;
      }
      case "toggle-audio-menu": {
        const current = snapRef.current;
        if (!current || current.error || !current.loaded) break;
        // Panels are unavailable in the mini player (D4).
        if (miniRef.current) break;
        togglePanel("playback");
        break;
      }
      case "show-shortcuts": {
        const current = snapRef.current;
        if (!current || current.error) break;
        if (miniRef.current) break;
        togglePanel("shortcuts");
        break;
      }
      case "stop":
        void trackerRef.current?.startOver();
        break;
    }
  };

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
      {status === "ready" && showChrome && !mini && (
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
            {titleMediaItemId != null ? (
              <button
                type="button"
                onClick={() => void handleOpenTitlePage()}
                title="Open title page"
                className="min-w-0 cursor-pointer truncate rounded text-left text-[13px] font-medium tracking-tight text-zinc-200 transition-colors hover:text-white hover:underline hover:underline-offset-2 focus-visible:outline-none"
              >
                {title}
              </button>
            ) : (
              <span
                data-tauri-drag-region
                className="truncate text-[13px] font-medium tracking-tight text-zinc-200"
              >
                {title}
              </span>
            )}
          </div>
          {/* OSD toast (D3): lives in the header strip because the native
              video host covers the stage in layout B. */}
          <div
            data-tauri-drag-region
            className="pointer-events-none flex min-w-0 flex-1 items-center justify-center px-2"
          >
            {osd && (
              <span
                key={osd.id}
                role="status"
                className="max-w-full truncate rounded-full border border-white/10 bg-white/[0.08] px-3 py-1 text-xs font-medium tabular-nums text-zinc-100 shadow-lg"
              >
                {osd.text}
              </span>
            )}
          </div>
          <div className="flex shrink-0 items-center gap-1">
            <button
              type="button"
              onClick={handleOpenFile}
              disabled={loadingFile}
              title="Open file"
              className="inline-flex h-8 cursor-pointer items-center gap-1.5 rounded px-2.5 text-[13px] font-medium text-zinc-100 transition-colors hover:bg-white/10 focus-visible:outline-none disabled:cursor-default disabled:opacity-40"
            >
              {loadingFile ? (
                <Loader2 className="h-4 w-4 animate-spin" strokeWidth={1.75} />
              ) : (
                <FolderOpen className="h-4 w-4" strokeWidth={1.75} />
              )}
              Open file
            </button>
            <div className="mx-1 h-5 w-px bg-white/10" />
            <button
              type="button"
              onClick={() => void setMiniMode(true)}
              aria-label="Mini player"
              title="Mini player - small always-on-top window"
              className={iconButton}
            >
              <PictureInPicture2 className="h-4 w-4" strokeWidth={1.75} />
            </button>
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
                  className="inline-flex h-8 w-9 shrink-0 cursor-pointer items-center justify-center rounded text-zinc-300 transition-colors hover:bg-red-500/90 hover:text-white focus-visible:outline-none"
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
            mini
              ? miniBarShown
                ? "pointer-events-none absolute inset-x-0 bottom-9 top-0"
                : "pointer-events-none absolute inset-0"
              : sidePanelOpen && showChrome
                ? "pointer-events-none absolute bottom-[4.5rem] left-0 right-[22rem] top-12"
                : showChrome
                  ? "pointer-events-none absolute inset-x-0 bottom-[4.5rem] top-12"
                  : "pointer-events-none absolute inset-0"
          }
        />
      )}

      {/* Mini player hover bar (D4): 36 px strip along the bottom. It hides
          while playback continues so the video fills the whole small window,
          and comes back on pointer activity or whenever paused. */}
      {mini && showChrome && miniBarShown && (
        <div
          data-tauri-drag-region
          className="absolute inset-x-0 bottom-0 z-10 flex h-9 items-center gap-1 border-t border-white/10 bg-[#0b0b0c] pl-3 pr-1"
        >
          <span
            data-tauri-drag-region
            className="min-w-0 flex-1 truncate text-[11px] font-medium text-zinc-300"
          >
            {osd ? osd.text : title}
          </span>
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

      {/* Docked side panel (D5): Subtitles | Playback (audio, speed, seek).
          It sits to the right of the stage so the video stays visible and
          shrinks beside it while open; switching tabs keeps it open. */}
      {status === "ready" &&
        !errorMessage &&
        hasFile &&
        snap &&
        (subMenuOpen || playbackOpen) && (
          <PlayerSidePanel
            tab={subMenuOpen ? "subtitles" : "playback"}
            onTabChange={(next) => setPanel(next)}
            onClose={() => setPanel(null)}
          >
            {subMenuOpen ? (
              <SubtitleMenu
                tracks={subtitleTracksList}
                selectedSid={snap.sid}
                onSelect={handleSelectSubtitle}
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
            ) : (
              <PlaybackPanel
                tracks={audioTracksList}
                selectedAid={snap.aid}
                onSelectAudio={handleSelectAudio}
                speed={snap.speed}
                onSpeedChange={handleSpeedChange}
                onSeekBy={handleSeekBy}
                onFrameStep={handleFrameStep}
                screenshotDir={screenshotDir}
                screenshotFolderName={screenshotFolder}
                screenshotFolderPath={screenshotFolderPath}
                screenshotBusy={screenshotBusy}
                onTakeScreenshot={() => void handleTakeScreenshot()}
                onChooseScreenshotDir={() => void handleChooseScreenshotDir()}
                onResetScreenshotDir={() => void handleResetScreenshotDir()}
                disabled={!snap.loaded || !!snap.error}
              />
            )}
          </PlayerSidePanel>
        )}

      {/* Chapter list (D3): docked right; jumping keeps it open for skipping around. */}
      {status === "ready" && !errorMessage && hasFile && snap && chaptersOpen && (
        <ChapterMenu
          chapters={chaptersList}
          positionMs={positionMs}
          onSelect={handleSelectChapter}
          onClose={() => setPanel(null)}
        />
      )}

      {/* Shortcut cheat-sheet (D3): full-stage DOM panel, so the native host
          is parked while it is open (see hideHost). */}
      {status === "ready" && !errorMessage && hasFile && snap && sheetOpen && (
        <ShortcutSheet keymap={keymap} onClose={() => setPanel(null)} />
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

      {status === "ready" && !errorMessage && hasFile && showChrome && snap && !mini && (
        <ControlBar
          snap={snap}
          positionMs={positionMs}
          durationMs={durationMs}
          bufferedMs={bufferedMs}
          chapters={chaptersList}
          dragging={dragging}
          onDraggingChange={setDragging}
          busyLabel={busyLabel}
          notice={dragOver ? "Drop subtitle file to add it" : notice}
          subtitlesOpen={subMenuOpen}
          playbackOpen={playbackOpen}
          chaptersOpen={chaptersOpen}
          onTogglePlayback={() => togglePanel("playback")}
          onToggleChapters={() => togglePanel("chapters")}
          showStop={showStartOver}
          onStop={() => void trackerRef.current?.startOver()}
          isFullscreen={isFullscreen}
          onSeek={handleSeek}
          onTogglePlay={handleTogglePlay}
          onSeekBy={handleSeekBy}
          onToggleSubtitles={() => togglePanel("subtitles")}
          onVolumeChange={handleVolumeChange}
          onToggleMute={handleToggleMute}
          onToggleFullscreen={toggleFullscreen}
        />
      )}

      {/* Completion toast (Undo / Log entry): floats over the bottom-right of
          the control bar. It stays inside the 64 px footer, below the stage,
          because the native video host sits above the webview. */}
      {status === "ready" && showChrome && toast && !mini && (
        <div className="pointer-events-none absolute bottom-1.5 right-3 z-30">
          <Toast message={toast} inline />
        </div>
      )}
    </div>
  );
}
