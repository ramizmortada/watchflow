import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  type Dispatch,
  type SetStateAction,
} from "react";
import { emit, listen, type UnlistenFn } from "@tauri-apps/api/event";
import { getCurrentWindow } from "@tauri-apps/api/window";

import { api } from "@/lib/api";
import { playerApi } from "@/lib/player/api";
import {
  dispatchChromeAction,
  projectChromeBar,
  projectChromeHeader,
  type ChromeActionHandlers,
  type ChromeBarSources,
  type ChromeFooterState,
  type ChromeHeaderState,
  type ChromeHeaderSources,
} from "./playerChrome";
import {
  errorText,
  FULLSCREEN_FOOTER_ZONE,
  FULLSCREEN_HEADER_ZONE,
} from "./playerWindowHelpers";

export interface PlayerChromeParams {
  bar: ChromeBarSources;
  header: ChromeHeaderSources;
  overlay: {
    fullscreenOverlay: boolean;
    chromeZone: "header" | "footer" | null;
    setChromeZone: Dispatch<SetStateAction<"header" | "footer" | null>>;
    chromeReadyTick: number;
    appWindow: ReturnType<typeof getCurrentWindow>;
    cursorCanAutoHide: boolean;
  };
  handlers: ChromeActionHandlers;
  showNotice: (text: string) => void;
}

export interface PlayerChromeResult {
  bar: ChromeFooterState | null;
  header: ChromeHeaderState;
  dispatchAction: (name: string | undefined, value?: unknown) => void;
  handleOpenShortcutsSettings: () => Promise<void>;
}

export function usePlayerChrome(params: PlayerChromeParams): PlayerChromeResult {
  const { bar, header, overlay, handlers, showNotice } = params;
  const {
    fullscreenOverlay,
    chromeZone,
    setChromeZone,
    chromeReadyTick,
    appWindow,
    cursorCanAutoHide,
  } = overlay;

  // ----- Projection (one shape for the docked and overlay bars) -------------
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
  } = bar;
  const chromeFooterState = useMemo<ChromeFooterState | null>(
    () =>
      projectChromeBar({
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
      }),
    [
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
    ],
  );

  const { title, titleMediaItemId, isMaximized } = header;
  const chromeHeaderState = useMemo<ChromeHeaderState>(
    () =>
      projectChromeHeader({
        title,
        titleMediaItemId,
        isMaximized,
      }),
    [title, titleMediaItemId, isMaximized],
  );

  // ----- Actions (one name-to-handler table for both bars) ------------------
  const handlersRef = useRef(handlers);
  handlersRef.current = handlers;
  const dispatchAction = useCallback(
    (name: string | undefined, value?: unknown) => {
      dispatchChromeAction({ name, value }, handlersRef.current);
    },
    [],
  );

  // Push the current header / footer state to the overlay webviews.
  useEffect(() => {
    if (!fullscreenOverlay) return;
    void emit("player://chrome-header", chromeHeaderState).catch(() => {});
  }, [fullscreenOverlay, chromeHeaderState, chromeReadyTick]);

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
      dispatchAction(name, value);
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
  }, [dispatchAction]);

  // Leaving fullscreen / opening a panel / entering mini hides the bars.
  useEffect(() => {
    if (!fullscreenOverlay) setChromeZone(null);
  }, [fullscreenOverlay, setChromeZone]);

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

  // Shortcuts panel: jump to Settings  Controls in the main window to remap keys.
  const handleOpenShortcutsSettings = useCallback(async () => {
    try {
      await emit("player://open-settings", { section: "controls" });
      await api.focusMainWindow();
    } catch (err) {
      showNotice(errorText(err));
    }
  }, [showNotice]);

  return {
    bar: chromeFooterState,
    header: chromeHeaderState,
    dispatchAction,
    handleOpenShortcutsSettings,
  };
}
