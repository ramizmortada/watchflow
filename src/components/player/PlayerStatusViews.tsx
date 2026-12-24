import type { Dispatch, SetStateAction } from "react";
import { ExternalLink, FileVideo, FolderOpen, Loader2 } from "lucide-react";

import type { PlayerSnapshot } from "@/lib/player/api";
import {
  primaryButton,
  secondaryButton,
  type PlayerStatus,
} from "./playerWindowHelpers";

export function PlayerAttachingView(props: { status: PlayerStatus }) {
  const { status } = props;
  return (
    <>
      {status === "attaching" && (
        <div className="flex h-full w-full items-center justify-center">
          <span className="inline-flex items-center gap-2 text-[13px] text-zinc-400">
            <Loader2 className="h-4 w-4 animate-spin" strokeWidth={1.75} />
            Starting the player…
          </span>
        </div>
      )}
    </>
  );
}

export interface PlayerLoadingViewProps {
  status: PlayerStatus;
  showChrome: boolean;
  openingFile: boolean;
}

/** Covers the empty-state screen while mpv is loading the requested file. */
export function PlayerLoadingView(props: PlayerLoadingViewProps) {
  const { status, showChrome, openingFile } = props;
  return (
    <>
      {status === "ready" && showChrome && openingFile && (
        <div className="absolute inset-x-0 bottom-0 top-12 z-20 flex items-center justify-center bg-[#0b0b0c] p-8">
          <div className="flex flex-col items-center text-center">
            <Loader2 className="h-6 w-6 animate-spin text-zinc-400" strokeWidth={1.75} />
            <p className="mt-3 text-sm font-medium text-zinc-200">Opening video…</p>
            <p className="mt-1 text-xs text-zinc-500">Preparing playback in the built-in player.</p>
          </div>
        </div>
      )}
    </>
  );
}

export interface PlayerErrorViewProps {
  status: PlayerStatus;
  attachError: string | null;
  setAttachAttempt: Dispatch<SetStateAction<number>>;
  currentPath: string | null;
  handleOpenExternal: () => Promise<void>;
}

export function PlayerErrorView(props: PlayerErrorViewProps) {
  const { status, attachError, setAttachAttempt, currentPath, handleOpenExternal } = props;
  return (
    <>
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
    </>
  );
}

export interface PlayerLoadErrorViewProps {
  status: PlayerStatus;
  errorMessage: string | null;
  showChrome: boolean;
  handleOpenFile: () => Promise<void>;
  currentPath: string | null;
  snap: PlayerSnapshot | null;
  handleOpenExternal: () => Promise<void>;
}

export function PlayerLoadErrorView(props: PlayerLoadErrorViewProps) {
  const {
    status,
    errorMessage,
    showChrome,
    handleOpenFile,
    currentPath,
    snap,
    handleOpenExternal,
  } = props;
  return (
    <>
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
    </>
  );
}

export interface PlayerEmptyViewProps {
  status: PlayerStatus;
  errorMessage: string | null;
  hasFile: boolean;
  showChrome: boolean;
  handleOpenFile: () => Promise<void>;
  loadingFile: boolean;
  openingFile: boolean;
}

export function PlayerEmptyView(props: PlayerEmptyViewProps) {
  const { status, errorMessage, hasFile, showChrome, handleOpenFile, loadingFile, openingFile } =
    props;
  return (
    <>
      {/* Nothing loaded yet. */}
      {status === "ready" && !errorMessage && !hasFile && showChrome && !openingFile && (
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
    </>
  );
}
