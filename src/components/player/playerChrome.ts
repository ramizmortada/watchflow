import type { PlayerSnapshot } from "@/lib/player/api";
import type { Chapter } from "@/lib/player/chapters";
import type { StreamBufferStatus } from "@/types";
import type { PlayerPanel } from "./playerWindowHelpers";

/**
 * Chrome bar protocol (P1).
 *
 * One owner for the fullscreen chrome contract - header/footer state shapes,
 * action names, the player-state-to-bar projection, and the name-to-handler
 * action table - so the docked bar and the overlay windows read the same
 * state and dispatch the same actions. Pure and DOM-free; only type-only
 * imports so the Node check harness can load it directly.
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

export interface ChromeBarSources {
  snap: PlayerSnapshot | null;
  positionMs: number;
  durationMs: number;
  bufferedMs: number;
  chapters: Chapter[];
  busyLabel: string | null;
  dragOver: boolean;
  notice: string | null;
  loadingFile: boolean;
  panel: PlayerPanel;
  hasPlaylist: boolean;
  showStartOver: boolean;
  streamStatus: StreamBufferStatus | null;
  streamBusy: boolean;
}

export function projectChromeBar(sources: ChromeBarSources): ChromeFooterState | null {
  if (!sources.snap) return null;
  const {
    snap,
    positionMs,
    durationMs,
    bufferedMs,
    chapters,
    busyLabel,
    dragOver,
    notice,
    loadingFile,
    panel,
    hasPlaylist,
    showStartOver,
    streamStatus,
    streamBusy,
  } = sources;
  return {
    snap,
    positionMs,
    durationMs,
    bufferedMs,
    chapters,
    busyLabel,
    notice: dragOver ? "Drop subtitle file to add it" : notice,
    loadingFile,
    subtitlesOpen: panel === "subtitles",
    playbackOpen: panel === "playback",
    playlistOpen: panel === "playlist",
    chaptersOpen: panel === "chapters",
    shortcutsOpen: panel === "shortcuts",
    showPlaylist: hasPlaylist,
    showStop: showStartOver,
    streamStatus,
    streamBusy,
  };
}

export interface ChromeHeaderSources {
  title: string;
  titleMediaItemId: number | null;
  isMaximized: boolean;
}

export function projectChromeHeader(sources: ChromeHeaderSources): ChromeHeaderState {
  return {
    title: sources.title,
    canOpenTitle: sources.titleMediaItemId != null,
    isMaximized: sources.isMaximized,
  };
}

export interface ChromeActionHandlers {
  togglePlay: () => void;
  toggleStream: () => void;
  seek: (ms: number) => void;
  seekBy: (seconds: number) => void;
  volumeChange: (volume: number) => void;
  toggleMute: () => void;
  openFile: () => void;
  togglePanel: (panel: Exclude<PlayerPanel, null>) => void;
  startOver: () => void;
  toggleFullscreen: () => void;
  setMiniMode: (next: boolean) => void;
  minimize: () => void;
  toggleMaximize: () => void;
  close: () => void;
  openTitlePage: () => void;
  setDragging: (dragging: boolean) => void;
}

type ChromeActionRunner = (
  handlers: ChromeActionHandlers,
  value?: unknown,
) => void;

const CHROME_ACTION_TABLE: Record<ChromeActionName, ChromeActionRunner> = {
  "toggle-play": (h) => h.togglePlay(),
  "toggle-stream": (h) => h.toggleStream(),
  seek: (h, value) => {
    if (typeof value === "number") h.seek(value);
  },
  "seek-by": (h, value) => {
    if (typeof value === "number") h.seekBy(value);
  },
  volume: (h, value) => {
    if (typeof value === "number") h.volumeChange(value);
  },
  "toggle-mute": (h) => h.toggleMute(),
  "open-file": (h) => h.openFile(),
  "toggle-subtitles": (h) => h.togglePanel("subtitles"),
  "toggle-playback": (h) => h.togglePanel("playback"),
  "toggle-playlist": (h) => h.togglePanel("playlist"),
  "toggle-shortcuts": (h) => h.togglePanel("shortcuts"),
  "toggle-chapters": (h) => h.togglePanel("chapters"),
  stop: (h) => h.startOver(),
  "toggle-fullscreen": (h) => h.toggleFullscreen(),
  mini: (h) => h.setMiniMode(true),
  minimize: (h) => h.minimize(),
  "toggle-maximize": (h) => h.toggleMaximize(),
  close: (h) => h.close(),
  "open-title": (h) => h.openTitlePage(),
  dragging: (h, value) => h.setDragging(value === true),
};

export function dispatchChromeAction(
  payload: { name?: string | undefined; value?: unknown } | null | undefined,
  handlers: ChromeActionHandlers,
): void {
  const name = payload?.name;
  if (!name) return;
  if (!Object.prototype.hasOwnProperty.call(CHROME_ACTION_TABLE, name)) return;
  CHROME_ACTION_TABLE[name as ChromeActionName](handlers, payload?.value);
}
