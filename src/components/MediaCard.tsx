import { BellRing, Check, Download, Film, HardDrive, Play, Tv } from "lucide-react";
import { localImageUrl } from "@/lib/api";
import { isItemUntracked } from "@/lib/mediaStatus";
import type { MediaItem, TorrentItem } from "@/types";
import { TrackStatusIconBadge } from "@/components/ui/tier-badge";
import { Tooltip } from "@/components/ui/tooltip";
import { MediaTypeBadge } from "@/components/ui/media-type-badge";
import { cn, formatDuration } from "@/lib/utils";

interface MediaCardProps {
  item: MediaItem;
  downloadMatch?: TorrentItem;
  inWishlist?: boolean;
  onSelect: (item: MediaItem) => void;
  onQuickPlay?: (filePath: string) => void;
  onContextMenu?: (e: React.MouseEvent, item: MediaItem) => void;
  onFilterByYear?: (year: number) => void;
  onFilterByDirector?: (director: string) => void;
  onFilterByGenre?: (genre: string) => void;
  selectionMode?: boolean;
  selected?: boolean;
  onToggleSelect?: (id: number) => void;
  dimWatched?: boolean;
}

export function MediaCard({
  item,
  downloadMatch,
  inWishlist = false,
  onSelect,
  onQuickPlay,
  onContextMenu,
  onFilterByYear,
  onFilterByDirector,
  onFilterByGenre,
  selectionMode = false,
  selected = false,
  onToggleSelect,
  dimWatched = false,
}: MediaCardProps) {
  const posterUrl = localImageUrl(item.poster_local_path);
  const playTarget =
    item.media_type === "tv"
      ? item.next_episode_file_path || item.primary_file_path
      : item.primary_file_path;

  function handleClick(e: React.MouseEvent) {
    e.stopPropagation();
    if ((e.ctrlKey || e.metaKey || selectionMode) && onToggleSelect) {
      e.preventDefault();
      onToggleSelect(item.id);
      return;
    }
    onSelect(item);
  }

  const effectiveTrackStatus =
    item.track_status ?? (item.watch_status === "watched" ? "completed" : item.watch_status === "watching" ? "in_progress" : "none");
  const isCompleted = effectiveTrackStatus === "completed";
  const isUntracked = isItemUntracked(item);
  const notOnDisk = item.file_count === 0;

  return (
    <div
      onClick={handleClick}
      onContextMenu={(e) => {
        if (onContextMenu) {
          e.preventDefault();
          onContextMenu(e, item);
        }
      }}
      className={cn(
        "group relative flex select-none flex-col overflow-hidden rounded-xl border bg-[hsl(var(--card))] transition-[colors,opacity] duration-150 ease-[cubic-bezier(0.22,1,0.36,1)] cursor-pointer",
        selected
          ? "border-[hsl(var(--primary))] ring-2 ring-[hsl(var(--primary))]/40"
          : isUntracked && !notOnDisk
            ? "border-dashed border-white/25 hover:border-white/40"
            : "border-[hsl(var(--border))] hover:border-white/20",
        dimWatched && isCompleted && "opacity-45 hover:opacity-100",
      )}
    >
      <div className="relative aspect-[2/3] w-full overflow-hidden isolate bg-[hsl(var(--card))]">
        {posterUrl ? (
          <img
            src={posterUrl}
            alt={item.title}
            loading="lazy"
            className="block h-full w-full object-cover"
          />
        ) : (
          <div className="flex h-full w-full flex-col items-center justify-center gap-2 p-4 text-center text-[hsl(var(--muted-foreground))]">
            {item.media_type === "tv" ? (
              <Tv className="h-10 w-10 opacity-40" />
            ) : (
              <Film className="h-10 w-10 opacity-40" />
            )}
            <span className="text-xs font-medium line-clamp-2">{item.title}</span>
          </div>
        )}

        {/* Top badges / selection checkbox */}
        <div className="absolute left-2 right-2 top-2 flex items-center justify-between gap-1">
          <div className="flex items-center gap-1">
            {(selectionMode || selected) && onToggleSelect && (
              <button
                onClick={(e) => {
                  e.stopPropagation();
                  onToggleSelect(item.id);
                }}
                className={cn(
                  "flex h-5 w-5 items-center justify-center rounded border cursor-pointer",
                  selected
                    ? "border-[hsl(var(--primary))] bg-[hsl(var(--primary))] text-[hsl(var(--primary-foreground))]"
                    : "border-white/60 bg-black/70 text-transparent hover:border-white",
                )}
              >
                <Check className="h-3.5 w-3.5 stroke-[3]" />
              </button>
            )}
            <MediaTypeBadge
              mediaType={item.media_type === "tv" ? "tv" : "movie"}
            />
            <TrackStatusIconBadge
              status={effectiveTrackStatus}
              wantToWatch={item.want_to_watch}
              plannedPriority={item.planned_priority}
              tier={item.tier}
              untracked={isUntracked}
              mediaType={item.media_type === "tv" ? "tv" : "movie"}
            />
          </div>

          <div className="flex items-center gap-1">
            {downloadMatch ? (
              <Tooltip
                content={`In Downloads (${Math.round(downloadMatch.progress * 100)}%)`}
                side="top"
              >
                <span
                  className={cn(
                    "inline-flex h-5 items-center gap-1 rounded px-1.5 font-mono text-[10px] font-medium leading-none tabular-nums",
                    downloadMatch.progress >= 1
                      ? "bg-emerald-500 text-zinc-950"
                      : "bg-sky-500 text-zinc-950",
                  )}
                >
                  <Download className="h-3 w-3 shrink-0" strokeWidth={1.75} />
                  <span className="leading-none">
                    {downloadMatch.progress >= 1
                      ? "Downloaded"
                      : `In Downloads ${Math.round(downloadMatch.progress * 100)}%`}
                  </span>
                </span>
              </Tooltip>
            ) : inWishlist && notOnDisk ? (
              <span className="inline-flex h-5 items-center gap-1 rounded bg-sky-500 px-1.5 font-mono text-[10px] font-medium leading-none text-zinc-950">
                <BellRing className="h-3 w-3 shrink-0" strokeWidth={1.75} />
                <span className="leading-none">Notifying</span>
              </span>
            ) : null}
          </div>
        </div>

        {/* Hover play overlay */}
        {!selectionMode && (
          <div className="absolute -inset-px flex items-center justify-center bg-black/45 opacity-0 transition-opacity duration-150 ease-[cubic-bezier(0.22,1,0.36,1)] group-hover:opacity-100">
            {playTarget && onQuickPlay && (
              <Tooltip
                content={
                  item.next_episode_label
                    ? `Play ${item.next_episode_label}`
                    : "Play"
                }
                side="top"
              >
                <button
                  onClick={(e) => {
                    e.stopPropagation();
                    onQuickPlay(playTarget);
                  }}
                  className="flex h-11 w-11 items-center justify-center rounded-full bg-[hsl(var(--primary))] text-[hsl(var(--primary-foreground))] shadow-[inset_0_1px_0_rgba(255,255,255,0.2)] transition-transform duration-150 active:scale-[0.96] cursor-pointer"
                >
                  <Play className="h-5 w-5 fill-current ml-0.5" />
                </button>
              </Tooltip>
            )}
          </div>
        )}

        {/* Bottom disk / TV progress */}
        <div className="absolute inset-x-0 -bottom-px bg-gradient-to-t from-black/90 via-black/45 to-transparent p-2.5 pt-8">
          <div className="flex items-center justify-between gap-1 text-[10px] text-zinc-200 tabular-nums">
            <div className="flex items-center gap-1">
              {notOnDisk ? (
                <span className="inline-flex items-center gap-1 rounded bg-zinc-900/90 border border-white/15 px-1.5 py-0.5 font-medium text-zinc-300">
                  <HardDrive className="h-2.5 w-2.5 opacity-70" />
                  Not on disk
                </span>
              ) : (
                <span className="inline-flex items-center gap-1 rounded bg-zinc-900/90 border border-emerald-500/35 px-1.5 py-0.5 font-medium text-emerald-300">
                  <HardDrive className="h-2.5 w-2.5" />
                  On disk
                </span>
              )}
            </div>
            <div className="flex items-center gap-1">
              {item.media_type === "tv" && item.total_episodes > 0 && (
                <span className="rounded bg-black/80 px-1.5 py-0.5 font-mono text-[10px] font-medium text-zinc-200">
                  {item.watched_episodes}/{item.total_episodes}
                </span>
              )}
              {item.media_type === "tv" && item.next_episode_label && (
                <span className="rounded bg-[hsl(var(--primary))] px-1.5 py-0.5 font-mono text-[10px] font-medium text-[hsl(var(--primary-foreground))]">
                  {item.next_episode_label}
                </span>
              )}
              {item.media_type === "movie" && item.runtime != null && item.runtime > 0 && (
                <span className="rounded bg-black/80 px-1.5 py-0.5 font-mono text-[10px] font-medium text-zinc-100">
                  {formatDuration(item.runtime)}
                </span>
              )}
            </div>
          </div>
        </div>
      </div>

      <div className="flex flex-1 flex-col justify-between p-3">
        <div>
          <h3 className="text-sm font-medium leading-tight text-[hsl(var(--foreground))] line-clamp-1">
            {item.title}
          </h3>
          <p className="mt-1 flex items-center gap-1 text-xs text-[hsl(var(--muted-foreground))] truncate tabular-nums">
            {item.year !== null || item.director ? (
              <>
                {item.year !== null &&
                  (!selectionMode && onFilterByYear ? (
                    <Tooltip content={`Filter by ${item.year}`} side="top">
                      <button
                        type="button"
                        onClick={(e) => {
                          if (e.ctrlKey || e.metaKey) return;
                          e.stopPropagation();
                          onFilterByYear(item.year!);
                        }}
                        className="shrink-0 hover:text-[hsl(var(--foreground))] hover:underline cursor-pointer"
                      >
                        {item.year}
                      </button>
                    </Tooltip>
                  ) : (
                    <span className="shrink-0">{item.year}</span>
                  ))}
                {item.year !== null && item.director && (
                  <span className="shrink-0">·</span>
                )}
                {item.director &&
                  (!selectionMode && onFilterByDirector ? (
                    <span className="flex min-w-0 items-center gap-1 truncate">
                      {item.director
                        .split(",")
                        .map((d) => d.trim())
                        .filter(Boolean)
                        .map((dir, i) => (
                          <span key={dir} className="inline-flex min-w-0 items-center">
                            {i > 0 && <span className="mr-1 shrink-0 text-[hsl(var(--muted-foreground))]">,</span>}
                            <Tooltip content={`View ${dir}`} side="top" className="min-w-0">
                              <button
                                type="button"
                                onClick={(e) => {
                                  if (e.ctrlKey || e.metaKey) return;
                                  e.stopPropagation();
                                  onFilterByDirector(dir);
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
                  ? `${item.watched_episodes}/${item.total_episodes} episodes`
                  : "Local Video"}
              </span>
            )}
          </p>
          {item.genres.length > 0 && (
            <div className="mt-2 flex flex-wrap gap-1">
              {item.genres.slice(0, 3).map((g) =>
                !selectionMode && onFilterByGenre ? (
                  <button
                    key={g}
                    type="button"
                    onClick={(e) => {
                      if (e.ctrlKey || e.metaKey) return;
                      e.stopPropagation();
                      onFilterByGenre(g);
                    }}
                    title={`Filter by ${g}`}
                    className="rounded-md border border-[hsl(var(--border))] bg-[hsl(var(--background))]/70 px-1.5 py-0.5 text-[10px] font-medium text-[hsl(var(--muted-foreground))] transition-colors hover:border-white/20 hover:text-[hsl(var(--foreground))] cursor-pointer"
                  >
                    {g}
                  </button>
                ) : (
                  <span
                    key={g}
                    className="rounded-md border border-[hsl(var(--border))] bg-[hsl(var(--background))]/70 px-1.5 py-0.5 text-[10px] font-medium text-[hsl(var(--muted-foreground))]"
                  >
                    {g}
                  </span>
                ),
              )}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
