import type {
  Dispatch,
  PointerEvent as ReactPointerEvent,
  RefObject,
  SetStateAction,
} from "react";
import {
  AppWindow,
  Check,
  ChevronDown,
  ChevronUp,
  Film,
  FolderOpen,
  Gamepad2,
  Loader2,
  Pause,
  Play,
  RefreshCw,
  Trash2,
} from "lucide-react";

import { api, localImageUrl } from "@/lib/api";
import { cn, formatBytes } from "@/lib/utils";
import type { TorrentItem } from "@/types";
import { Tooltip } from "@/components/ui/tooltip";
import type { TableSortCol } from "./downloadsFilters";
import { formatEta, formatSpeed, stateLabel } from "./downloadsViewHelpers";
import { isCheckingState, isPausedState } from "./torrentState";

export interface DownloadsTableProps {
  dragCol: TableSortCol | null;
  dragOverCol: TableSortCol | null;
  handlePauseResume: (item: TorrentItem) => Promise<void>;
  handleRecheck: (hashes: string[]) => Promise<void>;
  openTorrentTitlePage: (item: TorrentItem) => void;
  paginatedTorrents: TorrentItem[];
  selectedHashes: Set<string>;
  selectionMode: boolean;
  setColMenuPos: Dispatch<SetStateAction<{ x: number; y: number } | null>>;
  setCtxMenu: Dispatch<SetStateAction<{ x: number; y: number; item: TorrentItem } | null>>;
  setDeleteFiles: Dispatch<SetStateAction<boolean>>;
  setDeleteTarget: Dispatch<SetStateAction<TorrentItem | null>>;
  setRemoveFromLibrary: Dispatch<SetStateAction<boolean>>;
  setRemoveFromQbt: Dispatch<SetStateAction<boolean>>;
  startColumnPointerDrag: (col: TableSortCol, e: ReactPointerEvent) => void;
  suppressSortClickRef: RefObject<boolean>;
  tableSort: { col: TableSortCol; dir: "asc" | "desc" } | null;
  toggleSelectHash: (hash: string) => void;
  toggleTableSort: (col: TableSortCol) => void;
  visibleTableColumns: TableSortCol[];
}

export default function DownloadsTable(props: DownloadsTableProps) {
  const {
    dragCol,
    dragOverCol,
    handlePauseResume,
    handleRecheck,
    openTorrentTitlePage,
    paginatedTorrents,
    selectedHashes,
    selectionMode,
    setColMenuPos,
    setCtxMenu,
    setDeleteFiles,
    setDeleteTarget,
    setRemoveFromLibrary,
    setRemoveFromQbt,
    startColumnPointerDrag,
    suppressSortClickRef,
    tableSort,
    toggleSelectHash,
    toggleTableSort,
    visibleTableColumns,
  } = props;

  return (
    <>
            <div className="overflow-x-clip rounded-2xl border border-[hsl(var(--border))] bg-[hsl(var(--card))]">
              <table className="w-full min-w-[880px] border-collapse text-left text-xs">
                <thead
                  onContextMenu={(e) => {
                    e.preventDefault();
                    e.stopPropagation();
                    setColMenuPos({
                      x: Math.min(e.clientX, window.innerWidth - 200),
                      y: Math.min(e.clientY, window.innerHeight - 340),
                    });
                  }}
                  className="sticky top-[33px] z-20 border-b border-[hsl(var(--border))] bg-[hsl(var(--card))] text-[11px] font-medium text-[hsl(var(--muted-foreground))] shadow-[0_1px_0_0_hsl(var(--border))]"
                >
                  <tr>
                    {selectionMode && <th className="w-9 px-3 py-2.5" />}
                    {visibleTableColumns.map((col) => {
                      const meta: Record<TableSortCol, { label: string; cls: string; align: "left" | "right" }> = {
                        title: { label: "Title", cls: "px-3.5 py-2.5", align: "left" },
                        type: { label: "Type", cls: "w-24 px-3 py-2.5", align: "left" },
                        status: { label: "Status", cls: "w-28 px-3 py-2.5", align: "left" },
                        progress: { label: "Progress", cls: "w-40 px-3 py-2.5", align: "left" },
                        size: { label: "Size", cls: "w-24 px-3 py-2.5 text-right", align: "right" },
                        speed: { label: "Speed", cls: "w-24 px-3 py-2.5 text-right", align: "right" },
                        eta: { label: "ETA", cls: "w-20 px-3 py-2.5 text-right", align: "right" },
                        seeds: { label: "Seeds", cls: "w-16 px-3 py-2.5 text-right", align: "right" },
                        peers: { label: "Peers", cls: "w-16 px-3 py-2.5 text-right", align: "right" },
                      };
                      const { label, cls, align } = meta[col];
                      const active = tableSort?.col === col;
                      const isOver = dragOverCol === col && dragCol !== col;
                      return (
                        <th
                          key={col}
                          data-col={col}
                          onPointerDown={(e) => startColumnPointerDrag(col, e)}
                          title="Click to sort · Drag to reorder"
                          className={cn(
                            cls,
                            "transition-colors select-none cursor-grab active:cursor-grabbing",
                            dragCol === col && "opacity-40",
                            isOver && "border-l-2 border-l-sky-400 bg-[hsl(var(--accent))]/40",
                          )}
                        >
                          <button
                            type="button"
                            onClick={() => {
                              if (suppressSortClickRef.current) return;
                              toggleTableSort(col);
                            }}
                            className={cn(
                              "inline-flex items-center gap-1 transition-colors hover:text-[hsl(var(--foreground))] cursor-pointer select-none",
                              align === "right" && "ml-auto justify-end",
                              active && "text-[hsl(var(--foreground))]",
                            )}
                          >
                            <span>{label}</span>
                            {active ? (
                              tableSort.dir === "asc" ? (
                                <ChevronUp className="h-3 w-3 shrink-0" />
                              ) : (
                                <ChevronDown className="h-3 w-3 shrink-0" />
                              )
                            ) : null}
                          </button>
                        </th>
                      );
                    })}
                    <th className="w-36 px-3 py-2.5 text-right">Actions</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[hsl(var(--border))]/60">
                  {paginatedTorrents.map((item) => {
                    const posterSrc = localImageUrl(item.poster_local_path);
                    const pct = Math.round(item.progress * 100);
                    const badge = stateLabel(item);
                    const paused = isPausedState(item.state);
                    const speed = formatSpeed(item.dlspeed);
                    const eta = formatEta(item.eta);
                    const selected = selectedHashes.has(item.hash);
                    const typeText =
                      item.media_type === "tv"
                        ? "TV Show"
                        : item.media_type === "game"
                          ? "Game"
                          : item.media_type === "program"
                            ? "Program"
                            : item.media_type === "other"
                              ? "Other"
                              : "Movie";

                    return (
                      <tr
                        key={item.hash}
                        data-download-card
                        onClick={() => {
                          if (selectionMode) {
                            toggleSelectHash(item.hash);
                          } else {
                            openTorrentTitlePage(item);
                          }
                        }}
                        onContextMenu={(e) => {
                          e.preventDefault();
                          setCtxMenu({ x: e.clientX, y: e.clientY, item });
                        }}
                        className={cn(
                          "transition-colors hover:bg-[hsl(var(--accent))]/40 cursor-pointer",
                          selected && "bg-[hsl(var(--accent))]/60",
                        )}
                      >
                        {selectionMode && (
                          <td className="px-3 py-2" onClick={(e) => e.stopPropagation()}>
                            <button
                              type="button"
                              onClick={() => toggleSelectHash(item.hash)}
                              className={cn(
                                "flex h-4 w-4 items-center justify-center rounded border transition-colors cursor-pointer",
                                selected
                                  ? "border-emerald-400 bg-emerald-500 text-black"
                                  : "border-[hsl(var(--border))] bg-[hsl(var(--background))]",
                              )}
                            >
                              {selected && <Check className="h-3 w-3" strokeWidth={2.5} />}
                            </button>
                          </td>
                        )}
                        {visibleTableColumns.map((col) => {
                          const inactiveSwarm = paused || isCheckingState(item.state);
                          switch (col) {
                            case "title":
                              return (
                                <td key={col} className="max-w-[280px] px-3.5 py-2">
                                  <div className="flex items-center gap-2.5">
                                    <div className="h-9 w-6 shrink-0 overflow-hidden rounded bg-zinc-900 flex items-center justify-center">
                                      {posterSrc ? (
                                        <img
                                          src={posterSrc}
                                          alt={item.title}
                                          className="h-full w-full object-cover"
                                          loading="lazy"
                                        />
                                      ) : item.media_type === "game" ? (
                                        <Gamepad2 className="h-3.5 w-3.5 text-zinc-500" />
                                      ) : !item.is_media ? (
                                        <AppWindow className="h-3.5 w-3.5 text-zinc-500" />
                                      ) : (
                                        <Film className="h-3.5 w-3.5 text-zinc-500" />
                                      )}
                                    </div>
                                    <span
                                      className="truncate font-medium text-[hsl(var(--foreground))]"
                                      title={item.title || item.name}
                                    >
                                      {item.title || item.name}
                                    </span>
                                  </div>
                                </td>
                              );
                            case "type":
                              return (
                                <td key={col} className="px-3 py-2 text-[hsl(var(--muted-foreground))]">
                                  {typeText}
                                </td>
                              );
                            case "status":
                              return (
                                <td key={col} className="px-3 py-2">
                                  <span
                                    className={cn(
                                      "inline-flex items-center rounded border px-1.5 py-0.5 text-[10px] font-medium leading-none",
                                      badge.tone,
                                    )}
                                  >
                                    {badge.text}
                                  </span>
                                </td>
                              );
                            case "progress":
                              return (
                                <td key={col} className="px-3 py-2">
                                  <div className="flex items-center gap-1.5">
                                    <div className="h-1.5 flex-1 overflow-hidden rounded-full bg-white/10">
                                      <div
                                        className={cn(
                                          "h-full rounded-full transition-all",
                                          isCheckingState(item.state)
                                            ? "bg-violet-400 animate-pulse"
                                            : item.progress >= 1
                                              ? "bg-emerald-400"
                                              : paused
                                                ? "bg-amber-400/80"
                                                : "bg-sky-400",
                                        )}
                                        style={{ width: `${Math.max(0, Math.min(100, pct))}%` }}
                                      />
                                    </div>
                                    <span className="w-8 shrink-0 text-right font-mono text-[11px] tabular-nums text-[hsl(var(--muted-foreground))]">
                                      {pct}%
                                    </span>
                                  </div>
                                </td>
                              );
                            case "size":
                              return (
                                <td key={col} className="px-3 py-2 text-right font-mono tabular-nums text-[hsl(var(--muted-foreground))]">
                                  {formatBytes(item.size)}
                                </td>
                              );
                            case "speed":
                              return (
                                <td key={col} className="px-3 py-2 text-right font-mono tabular-nums text-[hsl(var(--muted-foreground))]">
                                  {speed || "—"}
                                </td>
                              );
                            case "eta":
                              return (
                                <td key={col} className="px-3 py-2 text-right font-mono tabular-nums text-[hsl(var(--muted-foreground))]">
                                  {eta || "—"}
                                </td>
                              );
                            case "seeds":
                              return (
                                <td key={col} className="px-3 py-2 text-right font-mono tabular-nums text-[hsl(var(--muted-foreground))]">
                                  {inactiveSwarm ? "—" : item.num_seeds}
                                </td>
                              );
                            case "peers":
                              return (
                                <td key={col} className="px-3 py-2 text-right font-mono tabular-nums text-[hsl(var(--muted-foreground))]">
                                  {inactiveSwarm ? "—" : item.num_leechs}
                                </td>
                              );
                          }
                        })}
                        <td className="px-3 py-2" onClick={(e) => e.stopPropagation()}>
                          <div className="flex items-center justify-end gap-1">
                            <Tooltip
                              content={isCheckingState(item.state) ? "Checking files..." : paused ? "Resume" : "Pause"}
                              side="top"
                            >
                              <button
                                type="button"
                                disabled={isCheckingState(item.state)}
                                onClick={() => void handlePauseResume(item)}
                                className="rounded-md p-1.5 text-[hsl(var(--muted-foreground))] hover:bg-[hsl(var(--accent))] hover:text-[hsl(var(--foreground))] disabled:cursor-not-allowed disabled:opacity-60 cursor-pointer"
                              >
                                {isCheckingState(item.state) ? (
                                  <Loader2 className="h-3.5 w-3.5 animate-spin text-violet-400" />
                                ) : paused ? (
                                  <Play className="h-3.5 w-3.5" />
                                ) : (
                                  <Pause className="h-3.5 w-3.5" />
                                )}
                              </button>
                            </Tooltip>
                            <Tooltip content="Force Recheck" side="top">
                              <button
                                type="button"
                                onClick={() => void handleRecheck([item.hash])}
                                className="rounded-md p-1.5 text-[hsl(var(--muted-foreground))] hover:bg-[hsl(var(--accent))] hover:text-[hsl(var(--foreground))] cursor-pointer"
                              >
                                <RefreshCw className="h-3.5 w-3.5" />
                              </button>
                            </Tooltip>
                            <Tooltip content="Open Folder" side="top">
                              <button
                                type="button"
                                onClick={() => api.openInExplorer(item.content_path || item.save_path)}
                                className="rounded-md p-1.5 text-[hsl(var(--muted-foreground))] hover:bg-[hsl(var(--accent))] hover:text-[hsl(var(--foreground))] cursor-pointer"
                              >
                                <FolderOpen className="h-3.5 w-3.5" />
                              </button>
                            </Tooltip>
                            <Tooltip content="Remove" side="top">
                              <button
                                type="button"
                                onClick={() => {
                                  setDeleteTarget(item);
                                  setRemoveFromQbt(true);
                                  setRemoveFromLibrary(false);
                                  setDeleteFiles(false);
                                }}
                                className="rounded-md p-1.5 text-red-400/80 hover:bg-red-500/15 hover:text-red-300 cursor-pointer"
                              >
                                <Trash2 className="h-3.5 w-3.5" />
                              </button>
                            </Tooltip>
                          </div>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
    </>
  );
}
