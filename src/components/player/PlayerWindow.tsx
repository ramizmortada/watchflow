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
  Maximize,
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
import type {
  MediaDetail,
  StreamBufferStatus,
  SubtitleOption,
  TmdbTvEpisode,
  TmdbTvSeason,
  WatchedEpisode,
} from "@/types";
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
import { PlaybackTracker, isCompletion } from "@/lib/player/progress";
import {
  PLAYER_ACTIONS,
  actionForEvent,
  isTypingTarget,
  resolveKeymap,
  type PlayerActionId,
  type ShortcutOverrides,
} from "@/lib/player/shortcuts";
import {
  isPlayerMouseGesture,
  resolveMouseKeymap,
  type MouseKeymap,
  type PlayerMouseActionId,
} from "@/lib/player/mouse";
import {
  buildPlaylistRows,
  playlistRowTarget,
  resolveAdjacentTarget,
  seasonNumbers,
  type EpisodeTarget,
  type PlaylistFile,
  type PlaylistRow,
} from "@/lib/player/playlist";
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
import {
  layoutOsdToast,
  layoutOverlayCards,
  type OverlayCardSpec,
} from "@/lib/player/overlayCards";
import { useToast } from "@/components/ui/toast";
import ChapterMenu from "./ChapterMenu";
import ControlBar from "./ControlBar";
import type { ChromeFooterState } from "./PlayerChromeOverlay";
import NextEpisodeCard, { episodeCode } from "./NextEpisodeCard";
import PlaybackPanel from "./PlaybackPanel";
import PlaylistPanel from "./PlaylistPanel";
import ShortcutsPanel from "./ShortcutsPanel";
import SubtitleMenu from "./SubtitleMenu";

/** Every player panel is its own docked panel and shares one open slot (D3, D5, E3, E4). */
type PlayerPanel =
  | "subtitles"
  | "playback"
  | "chapters"
  | "playlist"
  | "shortcuts"
  | null;

/** Keyboard actions plus the mouse-only action catalog (E1). */
type RunnerAction = PlayerActionId | PlayerMouseActionId;

/** Default seconds before auto-advancing to the next episode (E5). */
const NEXT_EPISODE_COUNTDOWN_SECONDS = 10;

const VIDEO_EXTENSIONS = ["mkv", "mp4", "m4v", "mov", "avi", "webm", "ts", "m2ts", "wmv", "flv"];
const SUBTITLE_EXTENSIONS = ["srt", "ass", "ssa", "vtt", "sub"];
const CHROME_HIDE_DELAY_MS = 3000;
const SEEK_HOLD_MS = 450;
/** How long a footer notice ("Subtitles: English") stays on screen. */
const NOTICE_MS = 2500;
/** How long an OSD toast (volume / speed / delay / seek jump) stays on screen. */
const OSD_MS = 1800;
/**
 * mpv `osd-overlay` id for OSD toasts over the video. Coordinates use the
 * stage's physical pixel space (the current mpv surface size), so the toast
 * keeps the same CSS size at any window size / DPI.
 */
const OSD_OVERLAY_ID = 1;
/**
 * Fullscreen hover zones (CSS px): the top strip shows the header overlay bar,
 * the bottom strip the footer overlay bar. The OSD toast and the bottom-right
 * cards reserve these strips while fullscreen chrome is active, so a bar
 * appearing on hover never covers them (and they never have to move).
 */
const FULLSCREEN_HEADER_ZONE = 48;
const FULLSCREEN_FOOTER_ZONE = 72;
/**
 * Second `osd-overlay` id for the bottom-right overlay cards (completion
 * toast + next-episode countdown, Round 4). Drawn in the stage's physical
 * pixel space via `layoutOverlayCards`, with hit regions reported to Rust.
 */
const CARDS_OVERLAY_ID = 2;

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

/**
 * Physical pixel size of the mpv overlay surface (the stage / video host),
 * read at call time so OSD toasts and cleared overlays always use the
 * current size. Falls back to the window size when the stage is not mounted.
 */
function osdSurface(stage: HTMLDivElement | null): [number, number] {
  const rect = readStageRect(stage);
  if (rect && rect[2] > 0 && rect[3] > 0) return [rect[2], rect[3]];
  const dpr = window.devicePixelRatio || 1;
  return [Math.round(window.innerWidth * dpr), Math.round(window.innerHeight * dpr)];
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
  /** Stage size in physical pixels (the mpv host size), reported by `reportRect`. */
  const [stagePx, setStagePx] = useState<[number, number] | null>(null);
  /** Overlay button id -> action map for clicks reported by Rust. */
  const overlayActionsRef = useRef<Map<string, () => void>>(new Map());
  const [status, setStatus] = useState<"attaching" | "ready" | "error">("attaching");
  const [attachError, setAttachError] = useState<string | null>(null);
  const [attachAttempt, setAttachAttempt] = useState(0);
  const [snap, setSnap] = useState<PlayerSnapshot | null>(null);
  const [currentPath, setCurrentPath] = useState<string | null>(null);
  const [loadingFile, setLoadingFile] = useState(false);
  const [uiError, setUiError] = useState<string | null>(null);
  const [dragging, setDragging] = useState(false);
  const [chromeHidden, setChromeHidden] = useState(false);
  // Round 5: fullscreen hover zone under the pointer (top strip = header,
  // bottom strip = footer, elsewhere = none). The matching bar is shown in a
  // transparent overlay window above the video host; the stage never moves.
  const [chromeZone, setChromeZone] = useState<"header" | "footer" | null>(null);
  const [chromeReadyTick, setChromeReadyTick] = useState(0);
  const [isFullscreen, setIsFullscreen] = useState(false);
  const [isMaximized, setIsMaximized] = useState(false);
  // Subtitles, playback (audio, speed, seek, screenshots), playlist, chapters
  // and shortcuts are each their own docked panel (D5, E3, E4). Only one
  // panel is open at a time (D3).
  const [panel, setPanel] = useState<PlayerPanel>(null);
  const subMenuOpen = panel === "subtitles";
  const playbackOpen = panel === "playback";
  const playlistOpen = panel === "playlist";
  const shortcutsOpen = panel === "shortcuts";
  const chaptersOpen = panel === "chapters";
  const sidePanelOpen =
    subMenuOpen || playbackOpen || playlistOpen || shortcutsOpen || chaptersOpen;
  const togglePanel = useCallback((next: Exclude<PlayerPanel, null>) => {
    setPanel((current) => (current === next ? null : next));
  }, []);
  // OSD toast (D3): drawn by mpv's `osd-overlay` on top of the native video,
  // so it never takes layout space from the stage. The timer removes it.
  const osdTimerRef = useRef<number | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  // Mini player (D4): a small always-on-top mode of this same window (same
  // mpv session, so playback never hiccups). The header and footer give way
  // to a 36 px hover bar that hides itself while playback continues.
  const [mini, setMini] = useState(false);
  const miniRef = useRef(false);
  miniRef.current = mini;
  const isFullscreenRef = useRef(false);
  isFullscreenRef.current = isFullscreen;
  const toggleFullscreenRef = useRef<() => Promise<void>>(async () => {});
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
  /** Download hash backing the current stream (torrent hash or `direct-…`). */
  const streamHash = snap?.playback?.streamHash?.trim() || null;
  const streamHashRef = useRef<string | null>(null);
  streamHashRef.current = streamHash;
  const [streamStatus, setStreamStatus] = useState<StreamBufferStatus | null>(null);
  const streamStatusRef = useRef<StreamBufferStatus | null>(null);
  streamStatusRef.current = streamStatus;
  const [streamBusy, setStreamBusy] = useState(false);
  const streamBusyRef = useRef(false);
  /** True when playback was paused automatically because the download paused. */
  const streamAutoPausedRef = useRef(false);
  /** Last observed stream category, so OSD / playback sync only fires on transitions. */
  const streamLastCatRef = useRef<"active" | "paused" | "terminal" | "done" | null>(null);
  /** Ignore stale `paused` polls briefly after a manual resume. */
  const streamResumeGraceRef = useRef(0);
  const snapPausedRef = useRef(false);
  snapPausedRef.current = snap?.paused ?? false;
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
  const [subLanguageSetting, setSubLanguageSetting] = useState("Arabic,English");
  /** Pending debounced save of a style change made in the player panel. */
  const styleSaveTimerRef = useRef<number | null>(null);
  /** Shortcut overrides (D1) from settings; defaults come from shortcuts.ts. */
  const [shortcutOverrides, setShortcutOverrides] = useState<ShortcutOverrides>({});
  const keymap = useMemo(() => resolveKeymap(shortcutOverrides), [shortcutOverrides]);
  const keymapRef = useRef(keymap);
  keymapRef.current = keymap;
  /** Mouse & wheel mapping (E1) from settings; defaults come from mouse.ts. */
  const [mouseKeymap, setMouseKeymap] = useState<MouseKeymap>(() => resolveMouseKeymap());
  const mouseKeymapRef = useRef(mouseKeymap);
  mouseKeymapRef.current = mouseKeymap;
  /** Runs a matched key / mouse action; assigned after the playback handlers exist. */
  const runShortcutRef = useRef<(action: RunnerAction) => void>(() => {});
  /** Dispatching a mouse gesture from the Rust watcher (E1). */
  const runMouseGestureRef = useRef<(gesture: string) => void>(() => {});
  // E4: playlist data for the tracked TV episode being played.
  const [playlistDetail, setPlaylistDetail] = useState<MediaDetail | null>(null);
  const [playlistWatched, setPlaylistWatched] = useState<WatchedEpisode[]>([]);
  const [playlistSeasons, setPlaylistSeasons] = useState<TmdbTvSeason[]>([]);
  const [playlistSeason, setPlaylistSeason] = useState<number | null>(null);
  const [episodeCache, setEpisodeCache] = useState<{
    tmdbId: number;
    seasons: Record<number, TmdbTvEpisode[]>;
  }>({ tmdbId: 0, seasons: {} });
  const episodeCacheRef = useRef(episodeCache);
  episodeCacheRef.current = episodeCache;
  /** Bumped when the library changes so playlist data refreshes. */
  const [libraryTick, setLibraryTick] = useState(0);
  // E5: end-of-episode countdown. `key` identifies the playable it belongs to.
  const [countdown, setCountdown] = useState<{
    key: string;
    target: EpisodeTarget;
    remaining: number;
  } | null>(null);
  const countdownRef = useRef(countdown);
  countdownRef.current = countdown;
  /** Playable key whose auto-advance was cancelled (Cancel / Esc / Undo). */
  const advanceSuppressedRef = useRef<string | null>(null);
  /** Stable hook the tracker's Undo action calls to stop the countdown. */
  const cancelAutoAdvanceRef = useRef<() => void>(() => {});
  const appWindow = useMemo(() => getCurrentWindow(), []);

  /**
   * Loads the global settings that carry the subtitle style. The style is
   * kept local while a change from this panel is still waiting to be saved,
   * so an incoming "settings-changed" event cannot undo the newest adjustment.
   */
  const refreshSubtitleStyle = useCallback(async () => {
    try {
      const settings = await api.getSettings();
      // Shortcuts and mouse bindings are edited in the main window only, so
      // they can always be refreshed from the latest settings (D1, E1).
      setShortcutOverrides(settings.player_shortcuts ?? {});
      setMouseKeymap(resolveMouseKeymap(settings.player_mouse_buttons));
      if (styleSaveTimerRef.current !== null) return;
      setSubLanguageSetting(settings.subtitle_language || "Arabic,English");
      setSubtitleStyle(subtitleStyleFromSettings(settings));
    } catch {
      // Keep whatever style we already have (the panel shows a loading note).
    }
  }, []);

  /**
   * Saves a style change made in the player. Reads the latest settings first
   * and replaces only the style fields, so edits made in the Settings page
   * (API keys, folders, shortcuts, ...) are never overwritten by a stale copy.
   * The last change (from either window) therefore always wins.
   */
  const persistSubtitleStyle = useCallback(async (style: SubtitleStyle) => {
    try {
      const latest = await api.getSettings();
      await api.saveSettings(applySubtitleStyleToSettings(latest, style));
    } catch {
      // Keep the local style applied; the next change retries the save.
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
  // Rust keeps the display title of the current source (caller-supplied for
  // streams, derived from the path otherwise) and it survives EOF / errors.
  const title =
    snap?.title?.trim() || (currentPath ? fileName(currentPath) : "Watchflow Player");
  // The header shows the exact name of the video file being played (episode
  // files of one show differ), while `title` stays the caller / library title
  // used for screenshots, tracking and the title-page link. Streams with no
  // local video file (HLS / proxy) keep the caller title as fallback.
  const playedFilePath =
    snap?.playback?.filePath?.trim() ||
    (snap?.path && !isHttpUrl(snap.path) ? snap.path.trim() : "") ||
    (currentPath && !isHttpUrl(currentPath) ? currentPath.trim() : "");
  const headerTitle = playedFilePath ? fileName(playedFilePath) : title;
  const titleRef = useRef("");
  titleRef.current = title;
  // Round 5: in fullscreen the header / footer cannot be DOM over the native
  // video host (Layout B), so they live in two transparent overlay windows
  // shown one at a time from the hover zones. A docked panel falls back to the
  // normal docked layout with DOM chrome.
  const fullscreenOverlay =
    isFullscreen &&
    !mini &&
    status === "ready" &&
    !errorMessage &&
    hasFile &&
    !!snap &&
    panel === null;
  const fullscreenOverlayRef = useRef(false);
  fullscreenOverlayRef.current = fullscreenOverlay;
  // Rust hides the cursor over the video after a short idle period while this
  // is true (fullscreen playback, no open panel, not loading / dragging).
  const cursorCanAutoHide =
    fullscreenOverlay &&
    !loadingFile &&
    !dragging &&
    !dragOver &&
    !panel &&
    !uiError &&
    !!snap;
  // Completion toast + next-episode countdown are drawn by mpv over the video
  // at the bottom-right (Round 4), exactly like OSD toasts: they never use a
  // DOM strip and never shift the stage. The mini player keeps its DOM
  // countdown in the hover bar because the video host does not cover it.
  const subtitleTracksList = useMemo(() => subtitleTracks(snap?.trackList), [snap?.trackList]);
  const subtitleTracksRef = useRef<SubtitleTrack[]>(subtitleTracksList);
  subtitleTracksRef.current = subtitleTracksList;
  const audioTracksList = useMemo(() => audioTracks(snap?.trackList), [snap?.trackList]);
  const audioTracksRef = useRef<AudioTrack[]>(audioTracksList);
  audioTracksRef.current = audioTracksList;
  const chaptersList = useMemo(() => parseChapters(snap?.chapterList), [snap?.chapterList]);
  const chaptersListRef = useRef(chaptersList);
  chaptersListRef.current = chaptersList;
  // Layout B: DOM panels cannot draw over the native host, so the host is
  // parked off-screen whenever the stage shows DOM content instead (empty
  // state, error panel) or does not exist yet. Every player panel (subtitles,
  // playback, playlist, shortcuts, chapters) is docked: the stage shrinks
  // beside it so the video stays visible and keeps playing while it is open.
  const hideHost = status !== "ready" || !!errorMessage || !hasFile;
  const hideHostRef = useRef(hideHost);
  hideHostRef.current = hideHost;

  const reportRect = useCallback(() => {
    if (hideHostRef.current) {
      playerApi.setVideoRect(...HIDDEN_RECT).catch(() => {});
      return;
    }
    const rect = readStageRect(stageRef.current);
    if (rect) {
      playerApi.setVideoRect(...rect).catch(() => {});
      // Stage physical size drives the bottom-right overlay card layout and
      // its hit regions (Round 4).
      setStagePx((prev) =>
        prev && prev[0] === rect[2] && prev[1] === rect[3] ? prev : [rect[2], rect[3]],
      );
    }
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
        const latest = subtitleStyleRef.current;
        if (latest) void persistSubtitleStyle(latest);
      }
    },
    [persistSubtitleStyle],
  );

  // Close any open panel when the stage it covers is needed again. The
  // playlist tab also closes when the loaded file stops being a tracked TV
  // episode (E4).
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
    !toast &&
    !countdown &&
    !fullscreenOverlay;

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
    !toast &&
    !countdown;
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
  // Round 5: the same payload carries the pointer position relative to the
  // player window (physical px) for the fullscreen header / footer hover zones.
  useEffect(() => {
    let disposed = false;
    const cleanups: UnlistenFn[] = [];
    const track = (promise: Promise<UnlistenFn>) => {
      promise
        .then((fn) => {
          if (disposed) fn();
          else cleanups.push(fn);
        })
        .catch(() => {});
    };
    track(
      listen<{ x?: number; y?: number; width?: number; height?: number }>(
        "player://pointer-active",
        (event) => {
          wake();
          if (!fullscreenOverlayRef.current) return;
          const p = event.payload;
          if (
            !p ||
            typeof p.y !== "number" ||
            typeof p.width !== "number" ||
            typeof p.height !== "number" ||
            p.width <= 0 ||
            p.height <= 0
          ) {
            return;
          }
          const dpr = window.devicePixelRatio || 1;
          const zone: "header" | "footer" | null =
            p.y < FULLSCREEN_HEADER_ZONE * dpr
              ? "header"
              : p.y > p.height - FULLSCREEN_FOOTER_ZONE * dpr
                ? "footer"
                : null;
          setChromeZone((prev) => (prev === zone ? prev : zone));
        },
      ),
    );
    track(
      listen("player://pointer-left", () => {
        setChromeZone(null);
      }),
    );
    // A chrome overlay webview that just loaded asks for the current state.
    track(
      listen<{ role?: string }>("player://chrome-ready", () => {
        setChromeReadyTick((t) => t + 1);
      }),
    );
    return () => {
      disposed = true;
      cleanups.forEach((fn) => fn());
    };
  }, [wake]);

  // Round 5: create the hidden fullscreen chrome windows once the player is
  // ready so entering fullscreen can show them without a blank flash.
  useEffect(() => {
    if (status !== "ready") return;
    void playerApi.prepareChrome().catch(() => {});
  }, [status]);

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
      // E5: any manual load stops a running countdown.
      setCountdown(null);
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
  /**
   * Shows an OSD toast over the video (D3) via mpv's `osd-overlay`. It never
   * wakes or moves the chrome or the stage, and removes itself after OSD_MS.
   * While fullscreen chrome is active the toast sits below the header hover
   * zone so the header bar cannot cover it.
   */
  const showOsd = useCallback(
    (text: string, overlayChrome?: boolean) => {
      if (osdTimerRef.current !== null) window.clearTimeout(osdTimerRef.current);
      const [width, height] = osdSurface(stageRef.current);
      const scale = window.devicePixelRatio || 1;
      const topInset =
        (overlayChrome ?? fullscreenOverlayRef.current) ? FULLSCREEN_HEADER_ZONE : 0;
      // Old rounded pill look: `rounded-full` white/10 border, white/8 fill,
      // 12 px zinc-100 text, drawn as vector shapes in the overlay space.
      const data = layoutOsdToast(text, width, scale, topInset);
      void runCommandQuiet(
        playerCommands.osdOverlay(OSD_OVERLAY_ID, data, width, height),
      );
      osdTimerRef.current = window.setTimeout(() => {
        osdTimerRef.current = null;
        const [clearW, clearH] = osdSurface(stageRef.current);
        void runCommandQuiet(
          playerCommands.clearOsdOverlay(OSD_OVERLAY_ID, clearW, clearH),
        );
      }, OSD_MS);
    },
    [runCommandQuiet],
  );
  useEffect(
    () => () => {
      if (noticeTimerRef.current !== null) window.clearTimeout(noticeTimerRef.current);
      const [surfaceW, surfaceH] = osdSurface(stageRef.current);
      if (osdTimerRef.current !== null) {
        window.clearTimeout(osdTimerRef.current);
        void playerApi
          .command(playerCommands.clearOsdOverlay(OSD_OVERLAY_ID, surfaceW, surfaceH))
          .catch(() => {});
      }
      if (miniBarHideTimerRef.current !== null) {
        window.clearTimeout(miniBarHideTimerRef.current);
      }
      // Clear the bottom-right overlay cards (id 2) and their hit regions.
      void playerApi.setOverlayRegions([]).catch(() => {});
      void playerApi
        .command(playerCommands.clearOsdOverlay(CARDS_OVERLAY_ID, surfaceW, surfaceH))
        .catch(() => {});
    },
    [],
  );

  // ----- Stream download status & pause / resume -----------------------------
  // Poll the download behind the stream so pauses / resumes / removal made in
  // Downloads are reflected here, and keep playback in step with the download.
  // Closing the player stops playback only; the download keeps going (App shows
  // a notice via `player://stream-closed`).
  useEffect(() => {
    if (status !== "ready" || !streamHash) {
      setStreamStatus(null);
      setStreamBusy(false);
      streamBusyRef.current = false;
      streamAutoPausedRef.current = false;
      streamLastCatRef.current = null;
      streamResumeGraceRef.current = 0;
      return;
    }
    let disposed = false;
    streamAutoPausedRef.current = false;
    streamLastCatRef.current = null;
    streamResumeGraceRef.current = 0;
    setStreamStatus(null);
    setStreamBusy(false);
    streamBusyRef.current = false;

    const applyPlaybackPaused = (next: boolean) => {
      const current = snapRef.current;
      if (!current || current.paused === next) return;
      setSnap((prev) => (prev ? { ...prev, paused: next } : prev));
      void runCommandQuiet(playerCommands.setPaused(next));
    };

    const tick = async () => {
      let st: StreamBufferStatus;
      try {
        st = await api.getStreamBufferStatus(streamHash);
      } catch {
        return; // Transient error; the next tick retries.
      }
      if (disposed) return;
      setStreamStatus(st);
      const state = st.state.toLowerCase();
      const cat: "active" | "paused" | "terminal" | "done" =
        state === "missing" || state === "error"
          ? "terminal"
          : state === "pausedup" || state === "uploading"
            ? "done"
            : state === "pauseddl" || state === "stoppeddl"
              ? "paused"
              : "active";
      // Right after a manual resume the backend may still report paused for a
      // moment; keep showing active instead of flipping back.
      if (cat === "paused" && Date.now() < streamResumeGraceRef.current) {
        return;
      }
      const prev = streamLastCatRef.current;
      if (prev === cat) return;
      streamLastCatRef.current = cat;
      if (cat === "paused") {
        // Paused elsewhere (e.g. from Downloads): stop playback so the buffer
        // is not consumed while the download is stopped.
        if (!snapPausedRef.current) {
          streamAutoPausedRef.current = true;
          applyPlaybackPaused(true);
        }
        showOsd("Stream paused - resume download in Downloads");
      } else if (cat === "active") {
        if (prev === "paused" && streamAutoPausedRef.current) {
          streamAutoPausedRef.current = false;
          applyPlaybackPaused(false);
          showOsd("Stream resumed");
        }
      } else if (cat === "terminal") {
        streamAutoPausedRef.current = false;
        applyPlaybackPaused(true);
        showOsd(
          st.error_message ||
            (state === "missing" ? "Download removed" : "Download failed"),
        );
      } else if (cat === "done") {
        streamAutoPausedRef.current = false;
      }
    };
    void tick();
    const id = window.setInterval(() => void tick(), 1000);
    return () => {
      disposed = true;
      window.clearInterval(id);
    };
  }, [status, streamHash, runCommandQuiet, showOsd]);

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
      const label = subtitleChoiceLabel(tracks, choice);
      showNotice(label);
      showOsd(`Subtitles: ${label}`);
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
    [runCommandQuiet, showNotice, showOsd],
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
      if (styleSaveTimerRef.current !== null) {
        window.clearTimeout(styleSaveTimerRef.current);
      }
      styleSaveTimerRef.current = window.setTimeout(() => {
        styleSaveTimerRef.current = null;
        const latest = subtitleStyleRef.current;
        if (latest) void persistSubtitleStyle(latest);
      }, 350);
    },
    [persistSubtitleStyle, runCommandQuiet],
  );

  const handleStyleReset = useCallback(
    () => handleStyleChange(SUBTITLE_STYLE_DEFAULTS),
    [handleStyleChange],
  );

  // ----- Subtitles: add / find (C3) -----------------------------------------
  /** Local video file used for SubDL search + download (streams carry the torrent's / direct download's file in playback.filePath). */
  const playableSearchPath = useMemo(() => {
    const playbackFile = snap?.playback?.filePath ?? null;
    if (playbackFile) return playbackFile;
    const local = snap?.path ?? currentPath;
    if (local && !isHttpUrl(local)) return local;
    return null;
  }, [snap?.playback?.filePath, snap?.path, currentPath]);
  /** Search/download target: streams without a local file send "" and rely on TMDB context. */
  const subtitleSearchFile = useMemo(
    () => (playableSearchPath ? playableSearchPath.replace(/\.part$/i, "") : ""),
    [playableSearchPath],
  );
  const subtitlePlayback = snap?.playback ?? null;
  const subtitleSearchEnabled =
    !!playableSearchPath ||
    subtitlePlayback?.mediaItemId != null ||
    subtitlePlayback?.tmdbId != null;
  const searchDisabledReason = subtitleSearchEnabled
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
      const playback = snapRef.current?.playback ?? null;
      if (!subtitleSearchFile && playback?.mediaItemId == null && playback?.tmdbId == null) {
        throw new Error("Subtitle search is not available for this stream.");
      }
      return api.searchSubtitles({
        mediaId: playback?.mediaItemId ?? null,
        tmdbId: playback?.tmdbId ?? null,
        mediaType: playback?.mediaType ?? null,
        filePath: subtitleSearchFile,
        season: playback?.season || null,
        episode: playback?.episode || null,
        forceRefresh,
      });
    },
    [subtitleSearchFile],
  );

  const handleDownloadSubtitle = useCallback(
    async (option: SubtitleOption): Promise<void> => {
      const playback = snapRef.current?.playback ?? null;
      if (!subtitleSearchFile && playback?.mediaItemId == null && playback?.tmdbId == null) {
        throw new Error("Subtitle search is not available for this stream.");
      }
      const saved = await api.downloadSubtitle({
        mediaId: playback?.mediaItemId ?? null,
        filePath: subtitleSearchFile,
        downloadUrl: option.download_url,
        language: option.language,
        season: playback?.season || null,
        episode: playback?.episode || null,
        title: snapRef.current?.title ?? null,
      });
      const added = await addSubtitleFile(saved, true);
      showNotice(added ? `Subtitles: ${fileName(saved)}` : "Could not add the subtitle file");
      void emit("player://library-changed").catch(() => {});
    },
    [addSubtitleFile, subtitleSearchFile, showNotice],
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

  // Keyboard (D1/D3/E3/E5): shortcuts come from the keymap in `shortcuts.ts`
  // with the user's overrides from settings; `C` cycles subtitles and `V`
  // opens the Playback panel by default; F1 or `?` (Shift+Slash) toggles the
  // Shortcuts panel; N / Shift+N jump between episodes on disk; Esc closes the
  // countdown and whichever panel is open (sub-menu views handle Esc
  // themselves in the capture phase). Ignored while typing in a field, while
  // a picker popover is open, and for non-repeatable actions on key repeat.
  useEffect(() => {
    if (status !== "ready") return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.defaultPrevented) return;
      if (isTypingTarget(event.target)) return;
      if (event.key === "Escape") {
        if (hasOpenPicker()) return;
        if (countdownRef.current) {
          // E5: Esc cancels the next-episode countdown (and suppresses it for
          // this playable) before closing an open panel or leaving fullscreen.
          event.preventDefault();
          cancelAutoAdvanceRef.current();
          return;
        }
        if (panel !== null) {
          event.preventDefault();
          setPanel(null);
          return;
        }
        if (isFullscreenRef.current) {
          // Round 5: Esc leaves fullscreen when nothing else wants it.
          event.preventDefault();
          void toggleFullscreenRef.current();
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
      notify: (t) =>
        showToast({
          ...t,
          meta:
            t.meta ??
            (t.actions?.some((action) => action.label === "Log entry")
              ? titleRef.current || undefined
              : undefined),
        }),
      onLibraryChanged: () => {
        void emit("player://library-changed").catch(() => {});
      },
      onLogEntry: (mediaItemId) => {
        void emit("player://log-entry", { mediaItemId }).catch(() => {});
        void api.focusMainWindow().catch(() => {});
      },
      onUndoCompletion: () => cancelAutoAdvanceRef.current(),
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
    // A manual play / pause takes over from the stream auto-pause: an external
    // resume must no longer start playback on its own.
    streamAutoPausedRef.current = false;
    const ended = snap.eofReached && !snap.loaded;
    if (ended || (!snap.loaded && !snap.path)) {
      // mpv went idle after the end of the file: replay it from the start
      // (keeping the title, which may be a caller-supplied name for a stream,
      // and the playback context so the replay is tracked as a rewatch).
      if (currentPath) {
        showOsd("Play");
        void loadPath(currentPath, snap.title, snap.playback);
      }
      return;
    }
    const nextPaused = !snap.paused;
    setSnap((prev) => (prev ? { ...prev, paused: nextPaused } : prev));
    void runCommand(playerCommands.setPaused(nextPaused));
    // E2: action feedback for every entry point (button, key, mouse).
    showOsd(nextPaused ? "Pause" : "Play");
  }, [snap, currentPath, loadPath, runCommand, showOsd]);

  /**
   * Pauses / resumes the stream as a whole: playback and the underlying
   * download (torrent or direct) together, from the footer chip button or the
   * fullscreen overlay. Clicking Play only toggles playback (`handleTogglePlay`).
   */
  const handleToggleStream = useCallback(async () => {
    const hash = streamHashRef.current;
    const current = streamStatusRef.current;
    if (!hash || !current || streamBusyRef.current) return;
    const state = current.state.toLowerCase();
    const terminal = state === "missing" || state === "error";
    const done = state === "pausedup" || state === "uploading";
    if (terminal || done) return;
    const isPaused = state === "pauseddl" || state === "stoppeddl";
    streamBusyRef.current = true;
    setStreamBusy(true);
    try {
      if (isPaused) {
        const filePath = snapRef.current?.playback?.filePath ?? null;
        await api.qbtResumeTorrents([hash], filePath ? [filePath] : undefined);
        streamResumeGraceRef.current = Date.now() + 3000;
        streamLastCatRef.current = "active";
        streamAutoPausedRef.current = false;
        setStreamStatus((prev) =>
          prev ? { ...prev, state: "downloading", error_message: null } : prev,
        );
        const cur = snapRef.current;
        if (cur && cur.paused) {
          setSnap((p) => (p ? { ...p, paused: false } : p));
          void runCommandQuiet(playerCommands.setPaused(false));
        }
        showOsd("Stream resumed");
      } else {
        await api.qbtPauseTorrents([hash]);
        streamLastCatRef.current = "paused";
        streamAutoPausedRef.current = false;
        setStreamStatus((prev) =>
          prev
            ? { ...prev, state: "pausedDL", error_message: "Download is paused" }
            : prev,
        );
        const cur = snapRef.current;
        if (cur && !cur.paused) {
          setSnap((p) => (p ? { ...p, paused: true } : p));
          void runCommandQuiet(playerCommands.setPaused(true));
        }
        showOsd("Stream paused");
      }
    } catch (err) {
      showOsd(err instanceof Error ? err.message : String(err));
    } finally {
      streamBusyRef.current = false;
      setStreamBusy(false);
    }
  }, [runCommandQuiet, showOsd]);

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
      // Whole-minute jumps (the Playback panel's ±1 min buttons) read "+1 min";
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
      // Round 5: the OSD reflects what just happened (entering vs leaving).
      // Entering fullscreen uses the fullscreen-chrome safe offset when no
      // panel is open (docked panels keep the DOM header in the layout).
      showOsd(next ? "Fullscreen" : "Windowed", next && panel === null);
      // Remembered across sessions (D4) — only explicit toggles are saved.
      savePrefs({ fullscreen: next }, true);
    } catch (err) {
      setUiError(String(err));
    }
  }, [appWindow, panel, savePrefs, setMiniMode, showOsd]);

  /**
   * Maximize / restore toggle. The button is also shown in the fullscreen
   * overlay header: there it leaves fullscreen first and then applies the
   * window state the button represents (restore -> unmaximized, maximize ->
   * maximized), so one click always lands on a sensible windowed state.
   */
  const handleToggleMaximize = useCallback(async () => {
    try {
      const fullscreen = await appWindow.isFullscreen();
      const maximized = await appWindow.isMaximized();
      if (fullscreen) {
        await appWindow.setFullscreen(false);
        setIsFullscreen(false);
        savePrefs({ fullscreen: false }, true);
        if (maximized) {
          await appWindow.unmaximize();
          setIsMaximized(false);
        } else {
          await appWindow.maximize();
          setIsMaximized(true);
        }
        showOsd("Windowed");
        return;
      }
      if (maximized) {
        await appWindow.unmaximize();
        setIsMaximized(false);
      } else {
        await appWindow.maximize();
        setIsMaximized(true);
      }
    } catch (err) {
      setUiError(String(err));
    }
  }, [appWindow, savePrefs, showOsd]);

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
    // Closing stops playback only: the download keeps going in Downloads, and
    // the main window says so. Only report streams that are still active or
    // paused (not finished / removed downloads).
    const hash = streamHashRef.current;
    const st = streamStatusRef.current;
    if (hash && st) {
      const state = st.state.toLowerCase();
      const terminal = state === "missing" || state === "error";
      const done = state === "pausedup" || state === "uploading";
      if (!terminal && !done) {
        const paused = state === "pauseddl" || state === "stoppeddl";
        void emit("player://stream-closed", { paused }).catch(() => {});
      }
    }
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

  // ----- Playlist (E4) & next/previous targets (E5) --------------------------
  const playbackCtx = snap?.playback ?? null;
  const playlistMediaId = playbackCtx?.mediaItemId ?? null;
  const playlistCurrentSeason = playbackCtx?.season ?? null;
  const playlistCurrentEpisode = playbackCtx?.episode ?? null;
  /** Identifies the tracked playable (null for untracked files and movies). */
  const currentPlaybackKey =
    playlistMediaId != null &&
    playlistCurrentSeason != null &&
    playlistCurrentEpisode != null &&
    playlistCurrentEpisode > 0
      ? `${playlistMediaId}:${playlistCurrentSeason}:${playlistCurrentEpisode}`
      : null;
  const playlistDetailForCurrent = useMemo(
    () =>
      playlistDetail && playlistMediaId != null && playlistDetail.item.id === playlistMediaId
        ? playlistDetail
        : null,
    [playlistDetail, playlistMediaId],
  );
  const playlistTmdbId = playlistDetailForCurrent?.item.tmdb_id ?? null;
  const playlistIsTv = playlistDetailForCurrent?.item.media_type === "tv";
  /** The Playlist panel exists only for tracked TV episodes. */
  const hasPlaylist = currentPlaybackKey !== null && playlistIsTv;
  const hasPlaylistRef = useRef(hasPlaylist);
  hasPlaylistRef.current = hasPlaylist;
  const playlistFiles = useMemo<PlaylistFile[]>(
    () =>
      (playlistDetailForCurrent?.files ?? []).map((file) => ({
        id: file.id,
        file_path: file.file_path,
        season: file.season,
        episode: file.episode,
        episode_title: file.episode_title,
        duration_secs: file.duration_secs,
        watched: file.watched,
      })),
    [playlistDetailForCurrent],
  );
  const playlistSeasonValue = playlistSeason ?? playlistCurrentSeason ?? 1;

  // Load the show's detail, watched ticks and TMDB seasons once per playable
  // and refresh them whenever the library changes.
  useEffect(() => {
    if (status !== "ready") return;
    if (
      playlistMediaId == null ||
      playlistCurrentSeason == null ||
      playlistCurrentEpisode == null ||
      playlistCurrentEpisode <= 0
    ) {
      setPlaylistDetail(null);
      setPlaylistWatched([]);
      setPlaylistSeasons([]);
      return;
    }
    let cancelled = false;
    let unlisten: UnlistenFn | undefined;
    const load = async () => {
      try {
        const [detail, watched] = await Promise.all([
          api.getMediaDetail(playlistMediaId),
          api.getWatchedEpisodes(playlistMediaId),
        ]);
        if (cancelled) return;
        setPlaylistDetail(detail);
        setPlaylistWatched(Array.isArray(watched) ? watched : []);
        const tmdbId = detail.item.tmdb_id;
        if (tmdbId != null && detail.item.media_type === "tv") {
          try {
            const seasons = await api.getTmdbTvSeasons(tmdbId);
            if (!cancelled) setPlaylistSeasons(seasons);
          } catch {
            if (!cancelled) setPlaylistSeasons([]);
          }
        } else {
          setPlaylistSeasons([]);
        }
      } catch {
        // Keep whatever we already have; the playlist falls back to local files.
      }
    };
    void load();
    listen("player://library-changed", () => {
      if (cancelled) return;
      setLibraryTick((tick) => tick + 1);
      void load();
    })
      .then((fn) => {
        if (cancelled) fn();
        else unlisten = fn;
      })
      .catch(() => {});
    return () => {
      cancelled = true;
      unlisten?.();
    };
  }, [status, playlistMediaId, playlistCurrentSeason, playlistCurrentEpisode]);

  // The season select starts on the playing episode's season.
  useEffect(() => {
    setPlaylistSeason(playlistCurrentSeason);
  }, [playlistMediaId, playlistCurrentSeason]);

  // Fetch TMDB episodes for the playing season and the selected season.
  useEffect(() => {
    if (status !== "ready" || playlistTmdbId == null || !playlistIsTv) return;
    const wanted: number[] = [];
    if (playlistCurrentSeason != null) wanted.push(playlistCurrentSeason);
    if (playlistSeasonValue != null && !wanted.includes(playlistSeasonValue)) {
      wanted.push(playlistSeasonValue);
    }
    if (wanted.length === 0) return;
    let cancelled = false;
    void (async () => {
      for (const season of wanted) {
        let episodes: TmdbTvEpisode[] = [];
        try {
          episodes = await api.getTmdbTvSeasonEpisodes(playlistTmdbId, season);
        } catch {
          // TMDB unavailable: an empty list makes buildPlaylistRows use local files.
        }
        if (cancelled) return;
        setEpisodeCache((prev) => {
          const base =
            prev.tmdbId === playlistTmdbId ? prev : { tmdbId: playlistTmdbId, seasons: {} };
          return { tmdbId: playlistTmdbId, seasons: { ...base.seasons, [season]: episodes } };
        });
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [status, playlistTmdbId, playlistIsTv, playlistCurrentSeason, playlistSeasonValue, libraryTick]);

  const cachedEpisodes =
    playlistTmdbId != null && episodeCache.tmdbId === playlistTmdbId ? episodeCache.seasons : {};
  const currentSeasonEpisodes =
    playlistCurrentSeason != null ? (cachedEpisodes[playlistCurrentSeason] ?? null) : null;
  const selectedSeasonEpisodes = cachedEpisodes[playlistSeasonValue] ?? null;
  const playlistLoading =
    hasPlaylist &&
    playlistTmdbId != null &&
    selectedSeasonEpisodes === undefined;

  const currentSeasonRows = useMemo(
    () =>
      buildPlaylistRows(
        currentSeasonEpisodes,
        playlistFiles,
        playlistWatched,
        playlistCurrentSeason != null && playlistCurrentEpisode != null
          ? { season: playlistCurrentSeason, episode: playlistCurrentEpisode }
          : null,
        playlistCurrentSeason,
      ),
    [
      currentSeasonEpisodes,
      playlistFiles,
      playlistWatched,
      playlistCurrentSeason,
      playlistCurrentEpisode,
    ],
  );
  const playlistRows = useMemo(
    () =>
      buildPlaylistRows(
        selectedSeasonEpisodes,
        playlistFiles,
        playlistWatched,
        playlistCurrentSeason != null && playlistCurrentEpisode != null
          ? { season: playlistCurrentSeason, episode: playlistCurrentEpisode }
          : null,
        playlistSeasonValue,
      ),
    [
      selectedSeasonEpisodes,
      playlistFiles,
      playlistWatched,
      playlistCurrentSeason,
      playlistCurrentEpisode,
      playlistSeasonValue,
    ],
  );
  const playlistSeasonList = useMemo(
    () => seasonNumbers(playlistSeasons, playlistFiles, playlistCurrentSeason),
    [playlistSeasons, playlistFiles, playlistCurrentSeason],
  );
  const nextEpisodeTarget = useMemo(
    () =>
      hasPlaylist
        ? resolveAdjacentTarget(
            { season: playlistCurrentSeason, episode: playlistCurrentEpisode },
            currentSeasonRows,
            playlistFiles,
            "next",
          )
        : null,
    [
      hasPlaylist,
      playlistCurrentSeason,
      playlistCurrentEpisode,
      currentSeasonRows,
      playlistFiles,
    ],
  );
  const prevEpisodeTarget = useMemo(
    () =>
      hasPlaylist
        ? resolveAdjacentTarget(
            { season: playlistCurrentSeason, episode: playlistCurrentEpisode },
            currentSeasonRows,
            playlistFiles,
            "prev",
          )
        : null,
    [
      hasPlaylist,
      playlistCurrentSeason,
      playlistCurrentEpisode,
      currentSeasonRows,
      playlistFiles,
    ],
  );

  // Close the Playlist panel if the loaded file stops being a tracked TV episode.
  useEffect(() => {
    if (panel === "playlist" && !hasPlaylist) setPanel(null);
  }, [panel, hasPlaylist]);

  /** Loads an episode target into the same window (E4/E5). Returns false if it has no file. */
  const loadEpisodeTarget = useCallback(
    (target: EpisodeTarget, osdText?: string): boolean => {
      const ctx = snapRef.current?.playback;
      const item = playlistDetailForCurrent?.item ?? null;
      if (!target.filePath || !ctx || ctx.mediaItemId == null || !item) return false;
      const nextCtx: PlaybackContext = {
        mediaItemId: ctx.mediaItemId,
        season: target.season,
        episode: target.episode,
        fileId: target.fileId ?? null,
        episodeTitle: target.episodeTitle ?? target.name,
        runtime: target.runtime,
        filePath: null,
        tmdbId: ctx.tmdbId ?? null,
        mediaType: ctx.mediaType ?? null,
      };
      if (osdText) showOsd(osdText);
      void trackerRef.current?.flush();
      void loadPath(target.filePath, item.title, nextCtx, false);
      return true;
    },
    [playlistDetailForCurrent, loadPath, showOsd],
  );

  const handleSelectPlaylistRow = useCallback(
    (row: PlaylistRow) => {
      if (row.current || !row.downloaded) return;
      loadEpisodeTarget(
        playlistRowTarget(row),
        `Episode · ${episodeCode(row.season, row.episode)}`,
      );
    },
    [loadEpisodeTarget],
  );

  const handleFindEpisodeDownload = useCallback(
    (season: number, episode: number) => {
      const mediaItemId = snapRef.current?.playback?.mediaItemId ?? playlistMediaId;
      if (mediaItemId == null) return;
      void emit("player://open-episode-download", {
        mediaItemId,
        season,
        episode,
      }).catch(() => {});
    },
    [playlistMediaId],
  );

  const handleNextEpisode = useCallback(() => {
    if (!nextEpisodeTarget || !nextEpisodeTarget.filePath) {
      showOsd("No next episode on disk");
      return;
    }
    loadEpisodeTarget(
      nextEpisodeTarget,
      `Next episode · ${episodeCode(nextEpisodeTarget.season, nextEpisodeTarget.episode)}`,
    );
  }, [nextEpisodeTarget, loadEpisodeTarget, showOsd]);

  const handlePrevEpisode = useCallback(() => {
    if (!prevEpisodeTarget || !prevEpisodeTarget.filePath) {
      showOsd("No previous episode on disk");
      return;
    }
    loadEpisodeTarget(
      prevEpisodeTarget,
      `Previous episode · ${episodeCode(prevEpisodeTarget.season, prevEpisodeTarget.episode)}`,
    );
  }, [prevEpisodeTarget, loadEpisodeTarget, showOsd]);

  /** Cancels a running countdown and suppresses auto-advance for this playable. */
  cancelAutoAdvanceRef.current = () => {
    if (currentPlaybackKey) advanceSuppressedRef.current = currentPlaybackKey;
    setCountdown(null);
  };

  // E5: start the countdown once the episode reaches its completion tail or EOF.
  useEffect(() => {
    if (status !== "ready" || !snap || !hasPlaylist || !nextEpisodeTarget || !currentPlaybackKey) {
      return;
    }
    const eof = !!snap.eofReached && !snap.loaded && !snap.error;
    if (!snap.loaded && !eof) return;
    if (advanceSuppressedRef.current === currentPlaybackKey) return;
    if (countdownRef.current?.key === currentPlaybackKey) return;
    const inTail = isCompletion(snap.positionMs, snap.durationMs, eof);
    if (!eof && !inTail) return;
    setCountdown({
      key: currentPlaybackKey,
      target: nextEpisodeTarget,
      remaining: NEXT_EPISODE_COUNTDOWN_SECONDS,
    });
  }, [status, snap, hasPlaylist, nextEpisodeTarget, currentPlaybackKey]);

  // Tick the countdown once per second while it is showing.
  const countdownKey = countdown?.key ?? null;
  useEffect(() => {
    if (countdownKey === null) return;
    const id = window.setInterval(() => {
      setCountdown((prev) =>
        prev ? { ...prev, remaining: Math.max(0, prev.remaining - 1) } : prev,
      );
    }, 1000);
    return () => window.clearInterval(id);
  }, [countdownKey]);

  // Advance when the countdown reaches zero (or suppress when the file is missing).
  useEffect(() => {
    if (!countdown || countdown.remaining > 0) return;
    const { target, key } = countdown;
    setCountdown(null);
    if (!target.filePath) {
      advanceSuppressedRef.current = key;
      return;
    }
    loadEpisodeTarget(target, `Next episode · ${episodeCode(target.season, target.episode)}`);
  }, [countdown, loadEpisodeTarget]);

  // Play now / Find download / Cancel handlers for the countdown card.
  const handlePlayNextNow = useCallback(() => {
    const cd = countdownRef.current;
    if (!cd) return;
    setCountdown(null);
    if (!cd.target.filePath) {
      advanceSuppressedRef.current = cd.key;
      handleFindEpisodeDownload(cd.target.season, cd.target.episode);
      return;
    }
    loadEpisodeTarget(
      cd.target,
      `Next episode · ${episodeCode(cd.target.season, cd.target.episode)}`,
    );
  }, [handleFindEpisodeDownload, loadEpisodeTarget]);

  const handleCancelCountdown = useCallback(() => {
    cancelAutoAdvanceRef.current();
  }, []);

  // ----- Bottom-right overlay cards (Round 4/5) ------------------------------
  // The completion toast and next-episode countdown are drawn over the video
  // by mpv (`osd-overlay` id 2) side by side at the bottom-right, bottom
  // aligned. Buttons are hit regions handled by the Rust pointer watcher,
  // which emits `player://overlay-action` with the region id.
  const overlayCards = useMemo<OverlayCardSpec[]>(() => {
    const cards: OverlayCardSpec[] = [];
    if (toast) {
      const options = typeof toast === "string" ? { message: toast } : toast;
      const buttons: OverlayCardSpec["buttons"] = [];
      if (options.actionLabel && options.onAction) {
        buttons.push({
          id: "toast:action:legacy",
          label: options.actionLabel,
          onPress: options.onAction,
          kind: "primary",
        });
      }
      options.actions?.forEach((action, index) => {
        buttons.push({
          id: `toast:action:${index}`,
          label: action.label,
          onPress: () => action.onAction(),
          kind: buttons.length === 0 ? "primary" : "secondary",
        });
      });
      cards.push({
        id: "toast",
        icon: "✓",
        title: options.message,
        meta: options.meta,
        tone: "toast",
        buttons,
      });
    }
    if (countdown) {
      const missing = !countdown.target.filePath;
      const code = episodeCode(countdown.target.season, countdown.target.episode);
      cards.push({
        id: "countdown",
        title: missing
          ? "Not downloaded"
          : `Next episode in ${Math.max(0, countdown.remaining)} s`,
        meta: countdown.target.name ? `${code} · ${countdown.target.name}` : code,
        tone: "plain",
        buttons: missing
          ? [
              {
                id: "countdown:find",
                label: "Find download",
                kind: "primary",
                onPress: () =>
                  handleFindEpisodeDownload(
                    countdown.target.season,
                    countdown.target.episode,
                  ),
              },
              {
                id: "countdown:cancel",
                label: "Cancel",
                kind: "ghost",
                onPress: handleCancelCountdown,
              },
            ]
          : [
              {
                id: "countdown:play",
                label: "Play now",
                kind: "primary",
                onPress: handlePlayNextNow,
              },
              {
                id: "countdown:cancel",
                label: "Cancel",
                kind: "ghost",
                onPress: handleCancelCountdown,
              },
            ],
      });
    }
    return cards;
  }, [
    toast,
    countdown,
    handleFindEpisodeDownload,
    handlePlayNextNow,
    handleCancelCountdown,
  ]);

  const overlayActionMap = useMemo(() => {
    const map = new Map<string, () => void>();
    for (const card of overlayCards) {
      for (const button of card.buttons) map.set(button.id, button.onPress);
    }
    return map;
  }, [overlayCards]);
  overlayActionsRef.current = overlayActionMap;

  const cardsVisible =
    status === "ready" &&
    !mini &&
    !errorMessage &&
    hasFile &&
    stageVisible &&
    stagePx !== null &&
    overlayCards.length > 0;

  useEffect(() => {
    if (!stagePx) return;
    const [width, height] = stagePx;
    const clear = () => {
      void playerApi.setOverlayRegions([]).catch(() => {});
      void playerApi
        .command(playerCommands.clearOsdOverlay(CARDS_OVERLAY_ID, width, height))
        .catch(() => {});
    };
    if (!cardsVisible) {
      clear();
      return;
    }
    // Fullscreen overlay chrome: keep the cards above the footer hover zone
    // (and below the header zone) so an overlay bar appearing on hover never
    // covers them. Docked layouts already exclude the DOM chrome from the
    // stage, so no insets are needed there.
    const layout = layoutOverlayCards(
      overlayCards,
      width,
      height,
      window.devicePixelRatio || 1,
      fullscreenOverlay
        ? { top: FULLSCREEN_HEADER_ZONE, bottom: FULLSCREEN_FOOTER_ZONE }
        : undefined,
    );
    void playerApi.setOverlayRegions(layout.regions).catch(() => {});
    if (layout.data) {
      void runCommandQuiet(
        playerCommands.osdOverlay(CARDS_OVERLAY_ID, layout.data, width, height),
      );
    } else {
      void runCommandQuiet(
        playerCommands.clearOsdOverlay(CARDS_OVERLAY_ID, width, height),
      );
    }
  }, [cardsVisible, stagePx, overlayCards, fullscreenOverlay, runCommandQuiet]);

  // Mouse & wheel gestures over the native video area (E1) arrive from the
  // Rust pointer watcher; they run the same action runner as the keyboard.
  useEffect(() => {
    if (status !== "ready") return;
    let disposed = false;
    let unlisten: UnlistenFn | undefined;
    listen<{ gesture?: string }>("player://mouse-action", (event) => {
      if (disposed) return;
      const gesture = event.payload?.gesture;
      if (isPlayerMouseGesture(gesture)) runMouseGestureRef.current(gesture);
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
  }, [status]);

  // Bottom-right overlay card buttons (Round 4): Rust hit-tests clicks over
  // the video and sends the region id; the current toast actions run here.
  useEffect(() => {
    if (status !== "ready") return;
    let disposed = false;
    let unlisten: UnlistenFn | undefined;
    listen<{ id?: string }>("player://overlay-action", (event) => {
      if (disposed) return;
      const id = event.payload?.id;
      if (!id) return;
      overlayActionsRef.current.get(id)?.();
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
  }, [status]);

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

  // D8: screenshots save into a "<Title> Screenshots" subfolder of the chosen
  // folder (or of the video's folder). Mirror that name and base here so the
  // Playback panel shows the real destination.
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
  // ----- Fullscreen chrome overlay (Round 5) --------------------------------
  const chromeFooterState = useMemo<ChromeFooterState | null>(() => {
    if (!snap) return null;
    return {
      snap,
      positionMs,
      durationMs,
      bufferedMs,
      chapters: chaptersList,
      busyLabel,
      notice: dragOver ? "Drop subtitle file to add it" : notice,
      loadingFile,
      subtitlesOpen: subMenuOpen,
      playbackOpen,
      playlistOpen,
      chaptersOpen,
      shortcutsOpen,
      showPlaylist: hasPlaylist,
      showStop: showStartOver,
      streamStatus,
      streamBusy,
    };
  }, [
    snap,
    positionMs,
    durationMs,
    bufferedMs,
    chaptersList,
    busyLabel,
    dragOver,
    notice,
    loadingFile,
    subMenuOpen,
    playbackOpen,
    playlistOpen,
    chaptersOpen,
    shortcutsOpen,
    hasPlaylist,
    showStartOver,
    streamStatus,
    streamBusy,
  ]);

  // Push the current header / footer state to the overlay webviews.
  useEffect(() => {
    if (!fullscreenOverlay) return;
    void emit("player://chrome-header", {
      title: headerTitle,
      canOpenTitle: titleMediaItemId != null,
      isMaximized,
    }).catch(() => {});
  }, [fullscreenOverlay, headerTitle, titleMediaItemId, isMaximized, chromeReadyTick]);

  useEffect(() => {
    if (!fullscreenOverlay || !chromeFooterState) return;
    void emit("player://chrome-footer", chromeFooterState).catch(() => {});
  }, [fullscreenOverlay, chromeFooterState, chromeReadyTick]);

  // Actions sent back by the overlay windows.
  useEffect(() => {
    let disposed = false;
    let unlisten: UnlistenFn | undefined;
    listen<{ name?: string; value?: unknown }>("player://chrome-action", (event) => {
      const { name, value } = event.payload ?? {};
      switch (name) {
        case "toggle-play":
          handleTogglePlay();
          break;
        case "toggle-stream":
          void handleToggleStream();
          break;
        case "seek":
          if (typeof value === "number") handleSeek(value);
          break;
        case "seek-by":
          if (typeof value === "number") handleSeekBy(value);
          break;
        case "volume":
          if (typeof value === "number") handleVolumeChange(value);
          break;
        case "toggle-mute":
          handleToggleMute();
          break;
        case "open-file":
          void handleOpenFile();
          break;
        case "toggle-subtitles":
          togglePanel("subtitles");
          break;
        case "toggle-playback":
          togglePanel("playback");
          break;
        case "toggle-playlist":
          togglePanel("playlist");
          break;
        case "toggle-shortcuts":
          togglePanel("shortcuts");
          break;
        case "toggle-chapters":
          togglePanel("chapters");
          break;
        case "stop":
          void trackerRef.current?.startOver();
          break;
        case "toggle-fullscreen":
          void toggleFullscreenRef.current();
          break;
        case "mini":
          void setMiniMode(true);
          break;
        case "minimize":
          appWindow.minimize().catch(() => {});
          break;
        case "toggle-maximize":
          void handleToggleMaximize();
          break;
        case "close":
          void handleClose();
          break;
        case "open-title":
          void handleOpenTitlePage();
          break;
        case "dragging":
          setDragging(value === true);
          break;
        default:
          break;
      }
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
  }, [
    handleTogglePlay,
    handleToggleStream,
    handleSeek,
    handleSeekBy,
    handleVolumeChange,
    handleToggleMute,
    handleOpenFile,
    togglePanel,
    setMiniMode,
    handleClose,
    handleOpenTitlePage,
    handleToggleMaximize,
    appWindow,
  ]);

  // Leaving fullscreen / opening a panel / entering mini hides the bars.
  useEffect(() => {
    if (!fullscreenOverlay) setChromeZone(null);
  }, [fullscreenOverlay]);

  // NOTE: the bars are hidden only by the Rust pointer payloads (pointer-left
  // or moving into the middle of the screen). Do not hide them on window
  // blur: showing a transparent overlay window can transiently change focus
  // and would make the bar flash in and out while the pointer rests on it.

  // Show only the bar of the active zone (header or footer, never both) in the
  // two owned transparent windows positioned over the player's top / bottom.
  useEffect(() => {
    if (!fullscreenOverlay) return;
    let disposed = false;
    const apply = async () => {
      if (disposed || !chromeZone) {
        void playerApi.setChrome(null, null).catch(() => {});
        return;
      }
      try {
        const [pos, size, scale] = await Promise.all([
          appWindow.outerPosition(),
          appWindow.innerSize(),
          appWindow.scaleFactor(),
        ]);
        if (disposed) return;
        const width = Math.max(1, Math.round(size.width));
        const height = Math.max(1, Math.round(size.height));
        const headerHeight = Math.round(FULLSCREEN_HEADER_ZONE * scale);
        const footerHeight = Math.round(FULLSCREEN_FOOTER_ZONE * scale);
        const header =
          chromeZone === "header"
            ? { x: pos.x, y: pos.y, width, height: headerHeight }
            : null;
        const footer =
          chromeZone === "footer"
            ? { x: pos.x, y: pos.y + height - footerHeight, width, height: footerHeight }
            : null;
        await playerApi.setChrome(header, footer).catch(() => {});
      } catch {
        // Ignore: the next pointer event retries.
      }
    };
    void apply();
    const unlisten = appWindow.onResized(() => void apply());
    return () => {
      disposed = true;
      void unlisten.then((fn) => fn()).catch(() => {});
      void playerApi.setChrome(null, null).catch(() => {});
    };
  }, [appWindow, fullscreenOverlay, chromeZone]);

  // Cursor auto-hide: tell Rust when the pointer may disappear over the video
  // in fullscreen playback. Turning it off restores the cursor immediately.
  useEffect(() => {
    void playerApi.setCursorAutohide(cursorCanAutoHide).catch(() => {});
  }, [cursorCanAutoHide]);
  useEffect(
    () => () => {
      void playerApi.setCursorAutohide(false).catch(() => {});
    },
    [],
  );

  // Shortcuts panel: jump to Settings → Controls in the main window to remap keys.
  const handleOpenShortcutsSettings = useCallback(async () => {
    try {
      await emit("player://open-settings", { section: "controls" });
      await api.focusMainWindow();
    } catch (err) {
      showNotice(errorText(err));
    }
  }, [showNotice]);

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

  // D1/E1: dispatch for actions matched by the keyboard or mouse listener
  // above. Kept in a ref so the listeners can stay mounted while handlers
  // change each render.
  toggleFullscreenRef.current = toggleFullscreen;
  runShortcutRef.current = (action: RunnerAction) => {
    switch (action) {
      case "nothing":
        break;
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
      case "toggle-audio-menu":
      case "playback-panel": {
        const current = snapRef.current;
        if (!current || current.error || !current.loaded) break;
        // Panels are unavailable in the mini player (D4).
        if (miniRef.current) break;
        togglePanel("playback");
        break;
      }
      case "subtitles-panel": {
        const current = snapRef.current;
        if (!current || current.error || !current.loaded) break;
        if (miniRef.current) break;
        togglePanel("subtitles");
        break;
      }
      case "chapters-panel": {
        const current = snapRef.current;
        if (!current || current.error || !current.loaded) break;
        if (miniRef.current || chaptersListRef.current.length === 0) break;
        togglePanel("chapters");
        break;
      }
      case "playlist-panel": {
        const current = snapRef.current;
        if (!current || current.error) break;
        if (miniRef.current || !hasPlaylistRef.current) break;
        togglePanel("playlist");
        break;
      }
      case "show-shortcuts": {
        const current = snapRef.current;
        if (!current || current.error) break;
        if (miniRef.current) break;
        togglePanel("shortcuts");
        break;
      }
      case "next-episode":
        handleNextEpisode();
        break;
      case "prev-episode":
        handlePrevEpisode();
        break;
      case "stop":
        void trackerRef.current?.startOver();
        break;
    }
  };

  // E1: mouse & wheel gestures detected over the native video host. Guards
  // match the keyboard listener: no picker open, a loaded (or ended) file.
  runMouseGestureRef.current = (gesture) => {
    if (!isPlayerMouseGesture(gesture)) return;
    if (hasOpenPicker()) return;
    const current = snapRef.current;
    if (!current || current.error) return;
    const ended = !!current.eofReached && !current.loaded;
    if (!current.loaded && !ended) return;
    const action = mouseKeymapRef.current[gesture];
    if (action === "nothing") return;
    runShortcutRef.current(action);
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
      {/* Header — hidden together with the footer only while the chrome auto-hides in fullscreen.
          Round 5: in fullscreen the overlay window renders it over the video instead. */}
      {status === "ready" && showChrome && !mini && !fullscreenOverlay && (
        <header
          data-tauri-drag-region
          className="absolute inset-x-0 top-0 z-10 flex h-12 items-center justify-between gap-3 border-b border-white/5 bg-[#0b0b0c] pl-4 pr-1.5"
        >
          <div data-tauri-drag-region className="flex min-w-0 flex-1 items-center gap-2.5">
            <img
              src="/icon.svg"
              alt=""
              draggable={false}
              data-tauri-drag-region
              className="h-6 w-6 shrink-0"
            />
            <div
              data-tauri-drag-region
              className="relative flex min-w-0 flex-1 items-center"
            >
              {titleMediaItemId != null ? (
                <button
                  type="button"
                  onClick={() => void handleOpenTitlePage()}
                  title="Open title page"
                  className="min-w-0 cursor-pointer truncate rounded text-left text-[13px] font-medium tracking-tight text-zinc-200 transition-colors hover:text-white hover:underline hover:underline-offset-2 focus-visible:outline-none"
                >
                  {headerTitle}
                </button>
              ) : (
                <span
                  data-tauri-drag-region
                  className="truncate text-[13px] font-medium tracking-tight text-zinc-200"
                >
                  {headerTitle}
                </span>
              )}
            </div>
          </div>
          <div className="flex shrink-0 items-center gap-1">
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
                  onClick={toggleFullscreen}
                  aria-label="Enter fullscreen"
                  title="Fullscreen"
                  className={iconButton}
                >
                  <Maximize className="h-4 w-4" strokeWidth={1.75} />
                </button>
                <div className="mx-1 h-5 w-px bg-white/10" />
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
                  onClick={() => void handleToggleMaximize()}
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
                  className="inline-flex h-8 w-9 shrink-0 cursor-pointer items-center justify-center rounded text-zinc-400 transition-colors hover:bg-red-500/90 hover:text-white focus-visible:outline-none"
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
          when the chrome is hidden or fullscreen is active. OSD toasts and the
          bottom-right overlay cards (completion toast / countdown) are drawn
          by mpv over the video, so nothing here shifts the stage. */}
      {stageVisible && (
        <div
          ref={stageRef}
          className={
            mini
              ? miniBarShown
                ? "pointer-events-none absolute inset-x-0 bottom-9 top-0"
                : "pointer-events-none absolute inset-0"
              : fullscreenOverlay
                ? "pointer-events-none absolute inset-0"
                : showChrome
                  ? `pointer-events-none absolute bottom-[4.5rem] left-0 ${
                      sidePanelOpen ? "right-[22rem]" : "right-0"
                    } top-12`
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

      {/* Subtitles panel (C2/C4/D5): its own docked panel; the video stays
          visible and shrinks beside it while open. */}
      {status === "ready" && !errorMessage && hasFile && snap && subMenuOpen && (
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
          onClose={() => setPanel(null)}
        />
      )}

      {/* Playback panel (D5/D6): audio, speed, seek, frame step, screenshots. */}
      {status === "ready" && !errorMessage && hasFile && snap && playbackOpen && (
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
          onClose={() => setPanel(null)}
        />
      )}

      {/* Playlist panel (E4): its own docked panel; tracked TV episodes only. */}
      {status === "ready" && !errorMessage && hasFile && snap && playlistOpen && (
        <PlaylistPanel
          seasons={playlistSeasonList}
          season={playlistSeasonValue}
          onSeasonChange={setPlaylistSeason}
          rows={playlistRows}
          loading={playlistLoading}
          onSelect={handleSelectPlaylistRow}
          onFindDownload={(row) => handleFindEpisodeDownload(row.season, row.episode)}
          onClose={() => setPanel(null)}
        />
      )}

      {/* Shortcuts panel (D3/E3): its own docked panel. Links to Settings →
          Controls for remapping. */}
      {status === "ready" && !errorMessage && hasFile && snap && shortcutsOpen && (
        <ShortcutsPanel
          keymap={keymap}
          mouseKeymap={mouseKeymap}
          onOpenSettings={() => void handleOpenShortcutsSettings()}
          onClose={() => setPanel(null)}
        />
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

      {status === "ready" &&
        !errorMessage &&
        hasFile &&
        showChrome &&
        snap &&
        !mini &&
        !fullscreenOverlay && (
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
          playlistOpen={playlistOpen}
          shortcutsOpen={shortcutsOpen}
          chaptersOpen={chaptersOpen}
          showPlaylist={hasPlaylist}
          loadingFile={loadingFile}
          onOpenFile={() => void handleOpenFile()}
          onToggleSubtitles={() => togglePanel("subtitles")}
          onTogglePlayback={() => togglePanel("playback")}
          onTogglePlaylist={() => togglePanel("playlist")}
          onToggleShortcuts={() => togglePanel("shortcuts")}
          onToggleChapters={() => togglePanel("chapters")}
          showStop={showStartOver}
          onStop={() => void trackerRef.current?.startOver()}
          onSeek={handleSeek}
          onTogglePlay={handleTogglePlay}
          onSeekBy={handleSeekBy}
          onVolumeChange={handleVolumeChange}
          onToggleMute={handleToggleMute}
          streamStatus={streamStatus}
          streamBusy={streamBusy}
          onToggleStream={() => void handleToggleStream()}
        />
      )}
    </div>
  );
}
