import type { Dispatch, RefObject, SetStateAction } from "react";
import {
  AppWindow,
  Check,
  CheckSquare,
  ExternalLink,
  Film,
  FolderInput,
  FolderOpen,
  Gamepad2,
  Layers,
  Pause,
  Play,
  RefreshCw,
  Sparkles,
  Trash2,
  Tv,
} from "lucide-react";

import { api } from "@/lib/api";
import { openInPlayer } from "@/lib/playback";
import { cn } from "@/lib/utils";
import { SegmentedTabs } from "@/components/ui/segmented-tabs";
import type { StreamBufferStatus, TorrentItem } from "@/types";
import type { ActiveStreamSession } from "@/lib/useStreamSession";
import type { ToastContent } from "@/components/ui/toast";
import { DEFAULT_TABLE_COLUMNS, type TableSortCol } from "./downloadsFilters";
import { isNotStarted, isPausedState } from "./downloadsViewHelpers";

export interface DownloadsContextMenuProps {
  ctxBulk: boolean;
  ctxCanOpenTitle: boolean;
  ctxMenu: { x: number; y: number; item: TorrentItem };
  ctxMenuPos: { left: number; top: number } | null;
  ctxMenuRef: RefObject<HTMLDivElement | null>;
  ctxOtherVersions: number;
  ctxTargets: TorrentItem[];
  handleBulkPause: () => Promise<void>;
  handleBulkResume: () => Promise<void>;
  handlePauseResume: (item: TorrentItem) => Promise<void>;
  handleRecheck: (hashes: string[]) => Promise<void>;
  handleSetTorrentType: (
    item: TorrentItem,
    mediaType: "movie" | "tv" | "game" | "program" | "other",
  ) => Promise<void>;
  handleStreamCard: (item: TorrentItem) => Promise<void>;
  openFixMatch: (item: TorrentItem) => void;
  openTorrentTitlePage: (item: TorrentItem) => void;
  selectedHashes: Set<string>;
  selectionMode: boolean;
  setBulkDeleteOpen: Dispatch<SetStateAction<boolean>>;
  setCtxMenu: Dispatch<SetStateAction<{ x: number; y: number; item: TorrentItem } | null>>;
  setDeleteFiles: Dispatch<SetStateAction<boolean>>;
  setDeleteTarget: Dispatch<SetStateAction<TorrentItem | null>>;
  setLocationInput: Dispatch<SetStateAction<string>>;
  setLocationMoveFiles: Dispatch<SetStateAction<boolean>>;
  setLocationTargets: Dispatch<SetStateAction<TorrentItem[]>>;
  setRemoveFromLibrary: Dispatch<SetStateAction<boolean>>;
  setRemoveFromQbt: Dispatch<SetStateAction<boolean>>;
  setToast: Dispatch<SetStateAction<ToastContent | null>>;
  streamSession: ActiveStreamSession | null;
  streamStatus: StreamBufferStatus | null;
  toggleSelectHash: (hash: string) => void;
}

export function DownloadsContextMenu(props: DownloadsContextMenuProps) {
  const {
    ctxBulk,
    ctxCanOpenTitle,
    ctxMenu,
    ctxMenuPos,
    ctxMenuRef,
    ctxOtherVersions,
    ctxTargets,
    handleBulkPause,
    handleBulkResume,
    handlePauseResume,
    handleRecheck,
    handleSetTorrentType,
    handleStreamCard,
    openFixMatch,
    openTorrentTitlePage,
    selectedHashes,
    selectionMode,
    setBulkDeleteOpen,
    setCtxMenu,
    setDeleteFiles,
    setDeleteTarget,
    setLocationInput,
    setLocationMoveFiles,
    setLocationTargets,
    setRemoveFromLibrary,
    setRemoveFromQbt,
    setToast,
    streamSession,
    streamStatus,
    toggleSelectHash,
  } = props;

  return (
    <>
        <div
          ref={ctxMenuRef}
          data-download-menu
          onClick={(e) => e.stopPropagation()}
          style={{
            left: ctxMenuPos?.left ?? ctxMenu.x,
            top: ctxMenuPos?.top ?? ctxMenu.y,
            visibility: ctxMenuPos ? "visible" : "hidden",
          }}
          className="fixed z-50 w-56 max-h-[calc(100vh-24px)] overflow-y-auto rounded-xl border border-[hsl(var(--border))] bg-[hsl(var(--card))] p-1.5 shadow-2xl"
        >
          {ctxBulk ? (
            <>
              <div className="px-2.5 py-1 text-[10px] font-semibold uppercase tracking-wider text-[hsl(var(--muted-foreground))]">
                {ctxTargets.length} selected
              </div>
              <button
                type="button"
                onClick={() => {
                  setCtxMenu(null);
                  void handleBulkResume();
                }}
                className="flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-xs hover:bg-[hsl(var(--accent))] cursor-pointer"
              >
                <Play className="h-3.5 w-3.5" />
                <span>Resume / Start</span>
              </button>
              <button
                type="button"
                onClick={() => {
                  setCtxMenu(null);
                  void handleBulkPause();
                }}
                className="flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-xs hover:bg-[hsl(var(--accent))] cursor-pointer"
              >
                <Pause className="h-3.5 w-3.5" />
                <span>Pause</span>
              </button>
              <button
                type="button"
                onClick={() => {
                  const hashes = ctxTargets.map((t) => t.hash);
                  setCtxMenu(null);
                  void handleRecheck(hashes);
                }}
                className="flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-xs hover:bg-[hsl(var(--accent))] cursor-pointer"
              >
                <RefreshCw className="h-3.5 w-3.5" />
                <span>Force Recheck</span>
              </button>
              <button
                type="button"
                onClick={() => {
                  const targets = ctxTargets;
                  setCtxMenu(null);
                  if (targets.length === 0) return;
                  setLocationTargets(targets);
                  setLocationInput(
                    targets[0].save_path || targets[0].content_path || "",
                  );
                  setLocationMoveFiles(true);
                }}
                className="flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-xs hover:bg-[hsl(var(--accent))] cursor-pointer"
              >
                <FolderInput className="h-3.5 w-3.5" />
                <span>Set Location…</span>
              </button>
              <div className="my-1 border-t border-[hsl(var(--border))]" />
              <button
                type="button"
                onClick={() => {
                  setCtxMenu(null);
                  setRemoveFromQbt(true);
                  setRemoveFromLibrary(false);
                  setDeleteFiles(false);
                  setBulkDeleteOpen(true);
                }}
                className="flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-xs text-red-400 hover:bg-red-500/10 cursor-pointer"
              >
                <Trash2 className="h-3.5 w-3.5" />
                <span>Remove {ctxTargets.length} Torrents…</span>
              </button>
            </>
          ) : (
            <>
          <button
            type="button"
            onClick={() => {
              const target = ctxMenu.item;
              setCtxMenu(null);
              handlePauseResume(target);
            }}
            className="flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-xs hover:bg-[hsl(var(--accent))] cursor-pointer"
          >
            {isPausedState(ctxMenu.item.state) ? (
              <Play className="h-3.5 w-3.5" />
            ) : (
              <Pause className="h-3.5 w-3.5" />
            )}
            <span>
              {isNotStarted(ctxMenu.item)
                ? "Start Download"
                : isPausedState(ctxMenu.item.state)
                  ? "Resume"
                  : "Pause"}
            </span>
          </button>
          <button
            type="button"
            onClick={() => {
              const target = ctxMenu.item;
              setCtxMenu(null);
              void handleRecheck([target.hash]);
            }}
            className="flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-xs hover:bg-[hsl(var(--accent))] cursor-pointer"
          >
            <RefreshCw className="h-3.5 w-3.5" />
            <span>Force Recheck</span>
          </button>

          <div className="my-1 border-t border-[hsl(var(--border))]" />

          {ctxCanOpenTitle && (
            <button
              type="button"
              onClick={() => {
                const target = ctxMenu.item;
                setCtxMenu(null);
                openTorrentTitlePage(target);
              }}
              className="flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-xs hover:bg-[hsl(var(--accent))] cursor-pointer"
            >
              <ExternalLink className="h-3.5 w-3.5" />
              <span>Open Title Details</span>
            </button>
          )}
          {ctxMenu.item.is_media && (
            <button
              type="button"
              onClick={() => {
                const target = ctxMenu.item;
                setCtxMenu(null);
                if (
                  streamSession?.session.hash === target.hash.toLowerCase() &&
                  streamStatus?.ready
                ) {
                  void openInPlayer(
                    {
                      kind: "stream",
                      url: streamSession.session.stream_url,
                      filePath: streamStatus.file_path,
                      streamHash: streamSession.session.hash || null,
                    },
                    { title: streamSession.title, ...(streamSession.playback ?? {}) },
                  ).catch((e) =>
                    setToast(e instanceof Error ? e.message : String(e)),
                  );
                } else {
                  void handleStreamCard(target);
                }
              }}
              className="flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-xs hover:bg-[hsl(var(--accent))] cursor-pointer"
            >
              <Play className="h-3.5 w-3.5" />
              <span>Play / Stream</span>
            </button>
          )}
          <button
            type="button"
            onClick={() => {
              const p = ctxMenu.item.content_path || ctxMenu.item.save_path;
              setCtxMenu(null);
              api.openInExplorer(p);
            }}
            className="flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-xs hover:bg-[hsl(var(--accent))] cursor-pointer"
          >
            <FolderOpen className="h-3.5 w-3.5" />
            <span>Open Folder</span>
          </button>
          <button
            type="button"
            onClick={() => {
              const target = ctxMenu.item;
              setCtxMenu(null);
              setLocationTargets([target]);
              setLocationInput(target.save_path || target.content_path || "");
              setLocationMoveFiles(true);
            }}
            className="flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-xs hover:bg-[hsl(var(--accent))] cursor-pointer"
          >
            <FolderInput className="h-3.5 w-3.5" />
            <span>Set Location…</span>
          </button>

          {ctxOtherVersions > 0 && (
            <>
              <div className="my-1 border-t border-[hsl(var(--border))]" />
              <div className="flex items-center gap-2 px-2.5 py-1 text-[10px] text-[hsl(var(--muted-foreground))]">
                <Layers className="h-3 w-3 shrink-0" />
                <span>
                  {ctxOtherVersions} other{" "}
                  {ctxOtherVersions === 1 ? "download" : "downloads"} for this
                  title
                </span>
              </div>
            </>
          )}

          <div className="my-1 border-t border-[hsl(var(--border))]" />
          <button
            type="button"
            onClick={() => {
              const target = ctxMenu.item;
              setCtxMenu(null);
              openFixMatch(target);
            }}
            className="flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-xs hover:bg-[hsl(var(--accent))] cursor-pointer"
          >
            <Sparkles className="h-3.5 w-3.5" />
            <span>{ctxMenu.item.is_media ? "Fix TMDB Match" : "Fix Match"}</span>
          </button>

          <div className="my-1 border-t border-[hsl(var(--border))]" />
          <div className="px-2.5 py-1 text-[10px] font-medium uppercase tracking-wider text-[hsl(var(--muted-foreground))]">
            Set Type
          </div>
          <div className="px-1.5 pb-1">
            <SegmentedTabs
              fullWidth
              iconOnly
              ariaLabel="Set Type"
              value={
                ctxMenu.item.is_media
                  ? ctxMenu.item.media_type === "tv"
                    ? "tv"
                    : "movie"
                  : ctxMenu.item.media_type === "game"
                    ? "game"
                    : ctxMenu.item.media_type === "other"
                      ? "other"
                      : "program"
              }
              onChange={(id) => handleSetTorrentType(ctxMenu.item, id)}
              items={[
                { id: "movie", label: "Movie", Icon: Film },
                { id: "tv", label: "TV Show", Icon: Tv },
                { id: "game", label: "Game", Icon: Gamepad2 },
                { id: "program", label: "Program", Icon: AppWindow },
                { id: "other", label: "Other", Icon: FolderOpen },
              ]}
            />
          </div>

          <div className="my-1 border-t border-[hsl(var(--border))]" />
          <button
            type="button"
            onClick={() => {
              const hash = ctxMenu.item.hash;
              setCtxMenu(null);
              toggleSelectHash(hash);
            }}
            className="flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-xs hover:bg-[hsl(var(--accent))] cursor-pointer"
          >
            <CheckSquare className="h-3.5 w-3.5" />
            <span>
              {selectionMode && selectedHashes.has(ctxMenu.item.hash)
                ? "Remove from Selection"
                : "Add to Selection"}
            </span>
          </button>

          <div className="my-1 border-t border-[hsl(var(--border))]" />
          <button
            type="button"
            onClick={() => {
              const target = ctxMenu.item;
              setCtxMenu(null);
              setRemoveFromQbt(true);
              setRemoveFromLibrary(false);
              setDeleteFiles(false);
              setDeleteTarget(target);
            }}
            className="flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-xs text-red-400 hover:bg-red-500/10 cursor-pointer"
          >
            <Trash2 className="h-3.5 w-3.5" />
            <span>Remove Torrent</span>
          </button>
            </>
          )}
        </div>
    </>
  );
}

export interface DownloadsColumnMenuProps {
  colMenuPos: { x: number; y: number };
  hiddenTableColumns: TableSortCol[];
  setColMenuPos: Dispatch<SetStateAction<{ x: number; y: number } | null>>;
  setHiddenTableColumns: Dispatch<SetStateAction<TableSortCol[]>>;
  setTableColumns: Dispatch<SetStateAction<TableSortCol[]>>;
  toggleTableColumnVisibility: (col: TableSortCol) => void;
}

export function DownloadsColumnMenu(props: DownloadsColumnMenuProps) {
  const {
    colMenuPos,
    hiddenTableColumns,
    setColMenuPos,
    setHiddenTableColumns,
    setTableColumns,
    toggleTableColumnVisibility,
  } = props;

  return (
    <>
        <div
          style={{ left: colMenuPos.x, top: colMenuPos.y }}
          onClick={(e) => e.stopPropagation()}
          className="fixed z-50 w-44 rounded-xl border border-[hsl(var(--border))] bg-[hsl(var(--card))] p-1.5 shadow-2xl"
        >
          <div className="px-2 py-1 text-[10px] font-semibold uppercase tracking-wide text-[hsl(var(--muted-foreground))]">
            Columns
          </div>
          {(
            [
              { col: "title", label: "Title", locked: true },
              { col: "type", label: "Type", locked: false },
              { col: "status", label: "Status", locked: false },
              { col: "progress", label: "Progress", locked: false },
              { col: "size", label: "Size", locked: false },
              { col: "speed", label: "Speed", locked: false },
              { col: "eta", label: "ETA", locked: false },
              { col: "seeds", label: "Seeds", locked: false },
              { col: "peers", label: "Peers", locked: false },
            ] as const
          ).map(({ col, label, locked }) => {
            const visible = locked || !hiddenTableColumns.includes(col);
            return (
              <button
                key={col}
                type="button"
                disabled={locked}
                onClick={() => toggleTableColumnVisibility(col)}
                className={cn(
                  "flex w-full items-center justify-between rounded-lg px-2 py-1.5 text-xs transition-colors",
                  locked
                    ? "cursor-not-allowed text-[hsl(var(--muted-foreground))] opacity-60"
                    : "cursor-pointer hover:bg-[hsl(var(--accent))]",
                )}
              >
                <span>{label}</span>
                {visible && <Check className="h-3.5 w-3.5 text-emerald-400" />}
              </button>
            );
          })}
          <div className="flex w-full cursor-not-allowed items-center justify-between rounded-lg px-2 py-1.5 text-xs text-[hsl(var(--muted-foreground))] opacity-60">
            <span>Actions</span>
            <Check className="h-3.5 w-3.5 text-emerald-400" />
          </div>
          <div className="my-1 border-t border-[hsl(var(--border))]" />
          <button
            type="button"
            onClick={() => {
              setTableColumns(DEFAULT_TABLE_COLUMNS);
              setHiddenTableColumns([]);
              setColMenuPos(null);
            }}
            className="flex w-full items-center rounded-lg px-2 py-1.5 text-xs text-[hsl(var(--muted-foreground))] hover:bg-[hsl(var(--accent))] hover:text-[hsl(var(--foreground))] cursor-pointer"
          >
            Reset Columns
          </button>
        </div>
    </>
  );
}
