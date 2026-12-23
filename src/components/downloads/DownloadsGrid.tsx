import type { Dispatch, SetStateAction } from "react";
import {
  AppWindow,
  Check,
  Film,
  FolderOpen,
  Gamepad2,
  Library,
  Loader2,
  Pause,
  Play,
  Radio,
  Sparkles,
  Trash2,
  Tv,
  X,
} from "lucide-react";

import { api, localImageUrl } from "@/lib/api";
import { cn, formatBytes, formatDuration } from "@/lib/utils";
import { mediaFromLibraryItem } from "@/components/MediaCard";
import { Button } from "@/components/ui/button";
import { CardBadge } from "@/components/ui/card-badge";
import { Tooltip } from "@/components/ui/tooltip";
import { MediaTypeBadge } from "@/components/ui/media-type-badge";
import { TrackStatusIconBadge } from "@/components/ui/tier-badge";
import type {
  DiscoverDetailTarget,
  MediaItem,
  StreamBufferStatus,
  TorrentItem,
} from "@/types";
import type { ActiveStreamSession } from "@/lib/useStreamSession";
import { formatEta, formatSpeed, stateLabel } from "./downloadsViewHelpers";
import { isCheckingState, isNotStarted, isPausedState } from "./torrentState";

export interface DownloadsGridProps {
  handleCancelStreamFor: (item: TorrentItem, starting: boolean) => void;
  handlePauseResume: (item: TorrentItem) => Promise<void>;
  handleStreamCard: (item: TorrentItem) => Promise<void>;
  libraryItemForTorrent: (t: TorrentItem) => MediaItem | undefined;
  onOpenDirector?: (director: string) => void;
  onOpenDiscoverDetail?: (target: DiscoverDetailTarget) => void;
  onOpenMedia?: (mediaId: number) => void;
  openFixMatch: (item: TorrentItem) => void;
  openTorrentTitlePage: (item: TorrentItem) => void;
  paginatedTorrents: TorrentItem[];
  reopenLaunchedStream: () => void;
  selectedGenres: string[];
  selectedHashes: Set<string>;
  selectionMode: boolean;
  setCtxMenu: Dispatch<SetStateAction<{ x: number; y: number; item: TorrentItem } | null>>;
  setDeleteFiles: Dispatch<SetStateAction<boolean>>;
  setDeleteTarget: Dispatch<SetStateAction<TorrentItem | null>>;
  setRemoveFromLibrary: Dispatch<SetStateAction<boolean>>;
  setRemoveFromQbt: Dispatch<SetStateAction<boolean>>;
  setSelectedGenres: Dispatch<SetStateAction<string[]>>;
  setSelectedYear: Dispatch<SetStateAction<string>>;
  startingStreamHash: string | null;
  streamLaunchedHash: string | null;
  streamSession: ActiveStreamSession | null;
  streamStatus: StreamBufferStatus | null;
  toggleSelectHash: (hash: string) => void;
  togglingTorrents: Record<string, "pausing" | "resuming">;
}

export default function DownloadsGrid(props: DownloadsGridProps) {
  const {
    handleCancelStreamFor,
    handlePauseResume,
    handleStreamCard,
    libraryItemForTorrent,
    onOpenDirector,
    onOpenDiscoverDetail,
    onOpenMedia,
    openFixMatch,
    openTorrentTitlePage,
    paginatedTorrents,
    reopenLaunchedStream,
    selectedGenres,
    selectedHashes,
    selectionMode,
    setCtxMenu,
    setDeleteFiles,
    setDeleteTarget,
    setRemoveFromLibrary,
    setRemoveFromQbt,
    setSelectedGenres,
    setSelectedYear,
    startingStreamHash,
    streamLaunchedHash,
    streamSession,
    streamStatus,
    toggleSelectHash,
    togglingTorrents,
  } = props;

  return (
    <>
            <div className="grid grid-cols-2 gap-4 md:grid-cols-3 lg:grid-cols-4 xl:grid-cols-6">
              {paginatedTorrents.map((item) => {
                const posterSrc = localImageUrl(item.poster_local_path);
                const pct = Math.round(item.progress * 100);
                const badge = stateLabel(item);
                const paused = isPausedState(item.state);
                const speed = formatSpeed(item.dlspeed);
                const eta = formatEta(item.eta);
                const selected = selectedHashes.has(item.hash);
                const matchedLibraryItem = libraryItemForTorrent(item);
                const matchedLibraryMedia = matchedLibraryItem
                  ? mediaFromLibraryItem(matchedLibraryItem)
                  : null;

                return (
                  <div
                    key={item.hash}
                    data-download-card
                    onContextMenu={(e) => {
                      e.preventDefault();
                      setCtxMenu({ x: e.clientX, y: e.clientY, item });
                    }}
                    className={cn(
                      "group flex flex-col overflow-hidden rounded-xl border bg-[hsl(var(--card))] transition-colors",
                      selected
                        ? "border-[hsl(var(--primary))] ring-2 ring-[hsl(var(--primary))]/60"
                        : "border-[hsl(var(--border))] hover:border-white/20",
                    )}
                  >
                    {/* Poster */}
                    <div
                      onClick={(e) => {
                        if (e.ctrlKey || e.metaKey || selectionMode) {
                          e.preventDefault();
                          toggleSelectHash(item.hash);
                          return;
                        }
                        openTorrentTitlePage(item);
                      }}
                      className={cn(
                        "relative aspect-[2/3] w-full overflow-hidden bg-zinc-900",
                        (selectionMode ||
                          (item.media_item_id && onOpenMedia) ||
                          (item.is_media && item.tmdb_id && onOpenDiscoverDetail)) &&
                          "cursor-pointer",
                      )}
                    >
                      {posterSrc ? (
                        <img
                          src={posterSrc}
                          alt={item.title}
                          className="h-full w-full object-cover transition-transform duration-300 group-hover:scale-[1.03]"
                          loading="lazy"
                        />
                      ) : (
                        <div className="flex h-full w-full flex-col items-center justify-center gap-2 p-3 text-center text-[hsl(var(--muted-foreground))]">
                          {!item.is_media && item.media_type === "game" ? (
                            <Gamepad2 className="h-8 w-8 opacity-40" />
                          ) : !item.is_media ? (
                            <AppWindow className="h-8 w-8 opacity-40" />
                          ) : item.media_type === "tv" ? (
                            <Tv className="h-8 w-8 opacity-40" />
                          ) : (
                            <Film className="h-8 w-8 opacity-40" />
                          )}
                          <span className="line-clamp-3 text-[11px] leading-tight">
                            {item.title}
                          </span>
                        </div>
                      )}

                      {/* Top badges */}
                      <div className="absolute inset-x-2 top-2 flex items-start justify-between gap-1">
                        <div className="flex min-w-0 flex-wrap items-center gap-1">
                          {(selectionMode || selected) && (
                            <button
                              type="button"
                              aria-label={selected ? "Deselect download" : "Select download"}
                              onClick={(e) => {
                                e.stopPropagation();
                                toggleSelectHash(item.hash);
                              }}
                              className={cn(
                                "inline-flex h-5 w-5 shrink-0 items-center justify-center rounded border transition-colors cursor-pointer",
                                selected
                                  ? "border-[hsl(var(--primary))] bg-[hsl(var(--primary))] text-[hsl(var(--primary-foreground))]"
                                  : "border-white/50 bg-black/70 text-transparent hover:border-white",
                              )}
                            >
                              <Check className="h-3.5 w-3.5" strokeWidth={2.5} />
                            </button>
                          )}
                          <MediaTypeBadge
                            mediaType={
                              !item.is_media && item.media_type === "game"
                                ? "game"
                                : !item.is_media
                                  ? "program"
                                  : item.media_type === "tv"
                                    ? "tv"
                                    : "movie"
                            }
                          />
                          {matchedLibraryMedia && (
                            <TrackStatusIconBadge
                              status={matchedLibraryMedia.trackStatus}
                              wantToWatch={matchedLibraryMedia.wantToWatch}
                              plannedPriority={matchedLibraryMedia.plannedPriority}
                              tier={matchedLibraryMedia.tier}
                              untracked={matchedLibraryMedia.untracked}
                              mediaType={matchedLibraryMedia.mediaType}
                            />
                          )}
                        </div>
                        <div className="flex shrink-0 flex-col items-end gap-1">
                          <span
                            className={cn(
                              "inline-flex h-5 items-center rounded border px-1.5 font-mono text-[10px] font-medium leading-none backdrop-blur-sm tabular-nums",
                              badge.tone,
                            )}
                          >
                            {badge.text}
                          </span>
                          {(item.resolution ||
                            (item.runtime != null && item.runtime > 0)) && (
                            <div className="flex flex-col items-end gap-1">
                              {item.resolution && (
                                <CardBadge>{item.resolution}</CardBadge>
                              )}
                              {item.runtime != null && item.runtime > 0 && (
                                <CardBadge>
                                  {formatDuration(item.runtime)}
                                </CardBadge>
                              )}
                            </div>
                          )}
                        </div>
                      </div>

                      {/* Progress overlay */}
                      <div className="absolute inset-x-0 bottom-0 bg-gradient-to-t from-black/90 via-black/60 to-transparent p-2.5 pt-6">
                        <div className="mb-1 flex items-center justify-between text-[10px] font-mono text-zinc-200 tabular-nums">
                          <span>{pct}%</span>
                          <span>
                            {item.progress < 1 && speed
                              ? `${speed}${eta ? ` · ${eta}` : ""}`
                              : formatBytes(item.size)}
                          </span>
                        </div>
                        <div className="h-1.5 w-full overflow-hidden rounded-full bg-white/15">
                          <div
                            className={cn(
                              "h-full transition-all duration-300",
                              isCheckingState(item.state)
                                ? "bg-violet-400 animate-pulse"
                                : item.progress >= 1
                                  ? "bg-emerald-400"
                                  : paused
                                    ? "bg-amber-400"
                                    : "bg-sky-400",
                            )}
                            style={{ width: `${Math.min(100, Math.max(0, pct))}%` }}
                          />
                        </div>
                      </div>
                    </div>

                    {/* Metadata & Actions */}
                    <div className="flex flex-1 flex-col justify-between p-3 space-y-2.5">
                      <div>
                        <h3
                          onClick={(e) => {
                            if (e.ctrlKey || e.metaKey || selectionMode) {
                              e.preventDefault();
                              toggleSelectHash(item.hash);
                              return;
                            }
                            openTorrentTitlePage(item);
                          }}
                          className={cn(
                            "text-sm font-medium leading-tight text-[hsl(var(--foreground))] line-clamp-1",
                            (selectionMode ||
                              (item.media_item_id && onOpenMedia) ||
                              (item.is_media && item.tmdb_id && onOpenDiscoverDetail)) &&
                              "cursor-pointer hover:text-[hsl(var(--primary))]",
                          )}
                          title={item.name}
                        >
                          {item.title}
                        </h3>
                        <p className="mt-1 flex items-center gap-1 text-xs text-[hsl(var(--muted-foreground))] truncate tabular-nums">
                          {item.year !== null || item.director ? (
                            <>
                              {item.year !== null && (
                                <Tooltip content={`Filter by ${item.year}`} side="top">
                                  <button
                                    type="button"
                                    onClick={(e) => {
                                      e.stopPropagation();
                                      setSelectedYear(String(item.year));
                                    }}
                                    className="shrink-0 hover:text-[hsl(var(--foreground))] hover:underline cursor-pointer"
                                  >
                                    {item.year}
                                  </button>
                                </Tooltip>
                              )}
                              {item.year !== null && item.director && (
                                <span className="shrink-0">·</span>
                              )}
                              {item.director &&
                                (onOpenDirector ? (
                                  <span className="flex min-w-0 items-center truncate">
                                    {item.director
                                      .split(",")
                                      .map((d) => d.trim())
                                      .filter(Boolean)
                                      .map((dir, i) => (
                                        <span key={dir} className="inline-flex min-w-0 items-center">
                                          {i > 0 && <span className="mr-1 shrink-0">,</span>}
                                          <Tooltip content={`View ${dir}`} side="top" className="min-w-0">
                                            <button
                                              type="button"
                                              onClick={(e) => {
                                                e.stopPropagation();
                                                onOpenDirector(dir);
                                              }}
                                              className="truncate text-left hover:text-[hsl(var(--foreground))] hover:underline cursor-pointer"
                                            >
                                              {dir}
                                            </button>
                                          </Tooltip>
                                        </span>
                                      ))}
                                  </span>
                                ) : (
                                  <span className="min-w-0 truncate">{item.director}</span>
                                ))}
                            </>
                          ) : (
                            <span className="truncate">
                              {item.media_type === "tv"
                                ? "TV Show"
                                : item.media_type === "game"
                                  ? "Game"
                                  : item.media_type === "program"
                                    ? "Program"
                                    : item.media_type === "other"
                                      ? "Other"
                                      : "Movie"}{" "}
                              · {item.num_seeds} seeds
                            </span>
                          )}
                        </p>
                        {item.genres.length > 0 && (
                          <div className="mt-2 flex flex-wrap gap-1">
                            {item.genres.slice(0, 3).map((g) => (
                              <Tooltip key={g} content={`Filter by ${g}`} side="top">
                                <button
                                  type="button"
                                  onClick={(e) => {
                                    e.stopPropagation();
                                    setSelectedGenres((prev) =>
                                      prev.includes(g)
                                        ? prev.filter((x) => x !== g)
                                        : [...prev, g],
                                    );
                                  }}
                                  className={cn(
                                    "rounded-md border px-1.5 py-0.5 text-[10px] font-medium transition-colors cursor-pointer",
                                    selectedGenres.includes(g)
                                      ? "border-[hsl(var(--primary))]/60 bg-[hsl(var(--primary))]/15 text-[hsl(var(--primary))]"
                                      : "border-[hsl(var(--border))] bg-[hsl(var(--background))]/70 text-[hsl(var(--muted-foreground))] hover:text-[hsl(var(--foreground))]",
                                  )}
                                >
                                  {g}
                                </button>
                              </Tooltip>
                            ))}
                          </div>
                        )}
                      </div>

                      <div className="flex items-center justify-between gap-1 border-t border-[hsl(var(--border))] pt-2">
                        <Tooltip
                          content={
                            isNotStarted(item)
                              ? "Start Download"
                              : paused
                                ? "Resume Download"
                                : "Pause Download"
                          }
                          side="top"
                        >
                          <Button
                            type="button"
                            size="sm"
                            variant="ghost"
                            className="h-7 px-2"
                            disabled={Boolean(togglingTorrents[item.hash]) || isCheckingState(item.state)}
                            onClick={() => handlePauseResume(item)}
                          >
                            {togglingTorrents[item.hash] || isCheckingState(item.state) ? (
                              <Loader2 className={cn("h-3.5 w-3.5 animate-spin", isCheckingState(item.state) && "text-violet-400")} />
                            ) : paused ? (
                              <Play className="h-3.5 w-3.5" />
                            ) : (
                              <Pause className="h-3.5 w-3.5" />
                            )}
                          </Button>
                        </Tooltip>
                        {item.is_media && item.progress < 1 && (() => {
                          const itemHash = item.hash.toLowerCase();
                          const isThisStreaming =
                            streamSession?.session.hash === itemHash;
                          const launchedThis =
                            isThisStreaming && streamSession
                              ? streamLaunchedHash === streamSession.session.hash
                              : false;
                          const isStartingThis = startingStreamHash === item.hash;
                          const busyThis =
                            isStartingThis || (isThisStreaming && !launchedThis);
                          return (
                            <>
                              <Tooltip
                                content={
                                  isThisStreaming
                                    ? launchedThis
                                      ? "Open Player Again"
                                      : `Buffering (${Math.round((isStartingThis ? 0 : streamStatus?.progress_pct) ?? 0)}%)`
                                    : "Stream in Player"
                                }
                                side="top"
                              >
                                <Button
                                  type="button"
                                  size="sm"
                                  variant={isThisStreaming ? "secondary" : "ghost"}
                                  className="h-7 gap-1 px-2 text-sky-400 hover:text-sky-300"
                                  disabled={isStartingThis}
                                  onClick={() => {
                                    if (isThisStreaming && launchedThis) {
                                      reopenLaunchedStream();
                                    } else if (!isThisStreaming) {
                                      void handleStreamCard(item);
                                    }
                                  }}
                                >
                                  {busyThis ? (
                                    <>
                                      <Loader2 className="h-3.5 w-3.5 animate-spin" />
                                      {isThisStreaming && streamStatus && (
                                        <span className="font-mono text-[10px] tabular-nums">
                                          {Math.round(streamStatus.progress_pct)}%
                                        </span>
                                      )}
                                    </>
                                  ) : (
                                    <Radio className="h-3.5 w-3.5" />
                                  )}
                                </Button>
                              </Tooltip>
                              {busyThis && (
                                <Tooltip content="Cancel stream" side="top">
                                  <Button
                                    type="button"
                                    size="sm"
                                    variant="ghost"
                                    className="h-7 px-2 text-red-400 hover:text-red-300"
                                    onClick={() =>
                                      handleCancelStreamFor(item, isStartingThis)
                                    }
                                  >
                                    <X className="h-3.5 w-3.5" />
                                  </Button>
                                </Tooltip>
                              )}
                            </>
                          );
                        })()}
                        <Tooltip content="Open Folder" side="top">
                          <Button
                            type="button"
                            size="sm"
                            variant="ghost"
                            className="h-7 px-2"
                            onClick={() =>
                              api.openInExplorer(item.content_path || item.save_path)
                            }
                          >
                            <FolderOpen className="h-3.5 w-3.5" />
                          </Button>
                        </Tooltip>
                        <Tooltip
                          content={
                            item.is_media ? "Fix TMDB Match" : "Fix Match"
                          }
                          side="top"
                        >
                          <Button
                            type="button"
                            size="sm"
                            variant="ghost"
                            className="h-7 px-2"
                            onClick={() => openFixMatch(item)}
                          >
                            <Sparkles className="h-3.5 w-3.5" />
                          </Button>
                        </Tooltip>
                        {matchedLibraryItem && onOpenMedia && (
                          <Tooltip content="Open in Library" side="top">
                            <Button
                              type="button"
                              size="sm"
                              variant="ghost"
                              className="h-7 px-2 text-emerald-400 hover:text-emerald-300"
                              onClick={() => onOpenMedia(matchedLibraryItem.id)}
                            >
                              <Library className="h-3.5 w-3.5" />
                            </Button>
                          </Tooltip>
                        )}
                        <Tooltip content="Remove Torrent" side="top">
                          <Button
                            type="button"
                            size="sm"
                            variant="ghost"
                            className="h-7 px-2 text-red-400 hover:text-red-300"
                            onClick={() => {
                              setRemoveFromQbt(true);
                              setRemoveFromLibrary(false);
                              setDeleteFiles(false);
                              setDeleteTarget(item);
                            }}
                          >
                            <Trash2 className="h-3.5 w-3.5" />
                          </Button>
                        </Tooltip>
                      </div>
                    </div>
                  </div>
                );
              })}
            </div>
    </>
  );
}
