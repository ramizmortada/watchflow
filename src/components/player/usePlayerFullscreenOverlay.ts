import {
  useCallback,
  useEffect,
  useMemo,
  type Dispatch,
  type SetStateAction,
} from "react";
import { emit, listen, type UnlistenFn } from "@tauri-apps/api/event";
import { getCurrentWindow } from "@tauri-apps/api/window";

import { api } from "@/lib/api";
import { playerApi, type PlayerSnapshot } from "@/lib/player/api";
import type { Chapter } from "@/lib/player/chapters";
import type { PlaybackTracker } from "@/lib/player/progress";
import type { StreamBufferStatus } from "@/types";
import type { ChromeFooterState } from "./PlayerChromeOverlay";
import {
  errorText,
  FULLSCREEN_FOOTER_ZONE,
  FULLSCREEN_HEADER_ZONE,
  type PlayerPanel,
} from "./playerWindowHelpers";

export interface PlayerFullscreenOverlayParams {
  snap: PlayerSnapshot | null;
  positionMs: number;
  durationMs: number;
  bufferedMs: number;
  chaptersList: Chapter[];
  busyLabel: string | null;
  dragOver: boolean;
  notice: string | null;
  loadingFile: boolean;
  subMenuOpen: boolean;
  playbackOpen: boolean;
  playlistOpen: boolean;
  chaptersOpen: boolean;
  shortcutsOpen: boolean;
  hasPlaylist: boolean;
  showStartOver: boolean;
  streamStatus: StreamBufferStatus | null;
  streamBusy: boolean;
  fullscreenOverlay: boolean;
  headerTitle: string;
  titleMediaItemId: number | null;
  isMaximized: boolean;
  chromeReadyTick: number;
  chromeZone: "header" | "footer" | null;
  setChromeZone: Dispatch<SetStateAction<"header" | "footer" | null>>;
  appWindow: ReturnType<typeof getCurrentWindow>;
  cursorCanAutoHide: boolean;
  showNotice: (text: string) => void;
  handleTogglePlay: () => void;
  handleToggleStream: () => Promise<void>;
  handleSeek: (ms: number) => void;
  handleSeekBy: (seconds: number) => void;
  handleVolumeChange: (volume: number) => void;
  handleToggleMute: () => void;
  handleOpenFile: () => Promise<void>;
  togglePanel: (next: Exclude<PlayerPanel, null>) => void;
  setMiniMode: (next: boolean) => Promise<void>;
  handleClose: () => Promise<void>;
  handleOpenTitlePage: () => Promise<void>;
  handleToggleMaximize: () => Promise<void>;
  trackerRef: { current: PlaybackTracker | null };
  toggleFullscreenRef: { current: () => Promise<void> };
  setDragging: Dispatch<SetStateAction<boolean>>;
}

export function usePlayerFullscreenOverlay(params: PlayerFullscreenOverlayParams): {
  handleOpenShortcutsSettings: () => Promise<void>;
} {
  const {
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
    fullscreenOverlay,
    headerTitle,
    titleMediaItemId,
    isMaximized,
    chromeReadyTick,
    chromeZone,
    setChromeZone,
    appWindow,
    cursorCanAutoHide,
    showNotice,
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
    trackerRef,
    toggleFullscreenRef,
    setDragging,
  } = params;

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

  return { handleOpenShortcutsSettings };
}
