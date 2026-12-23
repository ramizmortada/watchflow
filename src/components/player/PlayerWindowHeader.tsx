import { Copy, Maximize, Minus, Minimize2, PictureInPicture2, Square, X } from "lucide-react";
import { getCurrentWindow } from "@tauri-apps/api/window";

import { iconButton, type PlayerStatus } from "./playerWindowHelpers";

export interface PlayerWindowHeaderProps {
  status: PlayerStatus;
  showChrome: boolean;
  mini: boolean;
  fullscreenOverlay: boolean;
  titleMediaItemId: number | null;
  handleOpenTitlePage: () => Promise<void>;
  headerTitle: string;
  setMiniMode: (next: boolean) => Promise<void>;
  isFullscreen: boolean;
  toggleFullscreen: () => Promise<void>;
  appWindow: ReturnType<typeof getCurrentWindow>;
  handleToggleMaximize: () => Promise<void>;
  isMaximized: boolean;
  handleClose: () => Promise<void>;
}

export default function PlayerWindowHeader(props: PlayerWindowHeaderProps) {
  const {
    status,
    showChrome,
    mini,
    fullscreenOverlay,
    titleMediaItemId,
    handleOpenTitlePage,
    headerTitle,
    setMiniMode,
    isFullscreen,
    toggleFullscreen,
    appWindow,
    handleToggleMaximize,
    isMaximized,
    handleClose,
  } = props;
  return (
    <>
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
    </>
  );
}
