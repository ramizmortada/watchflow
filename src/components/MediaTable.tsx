import {
  ArrowDown,
  ArrowUp,
  ArrowUpDown,
  Bookmark,
  Check,
  CheckCheck,
  EyeOff,
  Film,
  Pause,
  Play,
  RotateCcw,
  Tv,
  XCircle,
} from "lucide-react";
import { localImageUrl } from "@/lib/api";
import {
  libraryPlayLabel,
  libraryPlayTarget,
  type QuickPlayContext,
} from "@/lib/playback";
import { getStatusLabel } from "@/lib/mediaStatus";
import { useTitleAvailability } from "@/lib/useTitleAvailability";
import type { MediaItem, TrackStatus } from "@/types";
import { StorageStateBadge } from "@/components/ui/storage-state-badge";
import { PlannedPriorityIcon, TierBadge } from "@/components/ui/tier-badge";
import { selectionCheckClasses } from "@/components/ui/selection-check";
import { Tooltip } from "@/components/ui/tooltip";
import { cn, formatDuration } from "@/lib/utils";
import type { SortDirection, SortField } from "@/lib/mediaSort";

export type { SortDirection, SortField } from "@/lib/mediaSort";

/** Off-disk rows use the same availability-aware badge as the cards. */
function OffDiskStorageBadge({ item }: { item: MediaItem }) {
  const availability = useTitleAvailability({
    tmdbId: item.tmdb_id,
    mediaType: item.media_type,
    title: item.title,
    year: item.year,
    enabled: item.file_count === 0,
  });
  return (
    <span
      data-availability-card="true"
      data-availability-needs-check={
        availability === "not_available" ? "true" : "false"
      }
      data-availability-tmdb-id={item.tmdb_id ?? ""}
      data-availability-media-type={item.media_type}
      data-availability-title={item.title}
      data-availability-year={item.year ?? ""}
    >
      <StorageStateBadge
        onDisk={false}
        availability={availability}
        className="text-[10px] font-normal"
      />
    </span>
  );
}

interface MediaTableProps {
  items: MediaItem[];
  sortField: SortField;
  sortDir: SortDirection;
  onSortChange: (field: SortField, dir: SortDirection) => void;
  onSelect: (item: MediaItem) => void;
  onQuickPlay?: (filePath: string, context?: QuickPlayContext) => void;
  onContextMenu?: (e: React.MouseEvent, item: MediaItem) => void;
  selectionMode?: boolean;
  selectedIds: Set<number>;
  onToggleSelect?: (id: number, shiftKey?: boolean) => void;
  hideTypeColumn?: boolean;
  hideStatusColumn?: boolean;
  hideLastWatchedColumn?: boolean;
  dimWatched?: boolean;
  onSelectMediaType?: (type: "movie" | "tv") => void;
  onSelectStatus?: (status: MediaItem["watch_status"] | "revisit") => void;
  onSelectYear?: (year: number) => void;
  onSelectDirector?: (director: string) => void;
  onSelectGenre?: (genre: string) => void;
}

const TRACK_STATUS_META: Record<
  TrackStatus,
  { Icon: typeof CheckCheck; className: string }
> = {
  planned: {
    Icon: Bookmark,
    className: "text-amber-400 bg-amber-500/10 border-amber-500/20",
  },
  in_progress: {
    Icon: Play,
    className: "text-sky-400 bg-sky-500/10 border-sky-500/20",
  },
  completed: {
    Icon: CheckCheck,
    className: "text-[#4cc38a] bg-[#4cc38a]/10 border-[#4cc38a]/25",
  },
  on_hold: {
    Icon: Pause,
    className: "text-violet-400 bg-violet-500/10 border-violet-500/20",
  },
  dropped: {
    Icon: XCircle,
    className: "text-rose-400 bg-rose-500/10 border-rose-500/20",
  },
  none: {
    Icon: EyeOff,
    className: "text-[hsl(var(--muted-foreground))] bg-white/5 border-white/10",
  },
};

const REVISIT_META: { order: number; Icon: typeof CheckCheck; className: string } = {
  order: 3,
  Icon: RotateCcw,
  className: "text-teal-400 bg-teal-500/10 border-teal-500/25",
};

function formatShortDate(value: string | null): string {
  if (!value) return "—";
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return "—";
  return date.toLocaleDateString(undefined, {
    year: "numeric",
    month: "short",
    day: "numeric",
  });
}

export function MediaTable({
  items,
  sortField,
  sortDir,
  onSortChange,
  onSelect,
  onQuickPlay,
  onContextMenu,
  selectionMode = false,
  selectedIds,
  onToggleSelect,
  hideTypeColumn = false,
  hideStatusColumn = false,
  hideLastWatchedColumn = false,
  dimWatched = false,
  onSelectMediaType,
  onSelectStatus,
  onSelectYear,
  onSelectDirector,
  onSelectGenre,
}: MediaTableProps) {
  function handleSort(field: SortField) {
    if (sortField === field) {
      onSortChange(field, sortDir === "asc" ? "desc" : "asc");
      return;
    }
    const defaultDir: SortDirection =
      field === "year" || field === "added_at" || field === "last_watched_at"
        ? "desc"
        : "asc";
    onSortChange(field, defaultDir);
  }

  const showCheckboxes = selectionMode || selectedIds.size > 0;

  const columns: {
    field: SortField;
    label: string;
    className?: string;
    sortable?: boolean;
  }[] = [
    { field: "title", label: "Title" },
    ...(!hideTypeColumn
      ? [{ field: "media_type" as const, label: "Type", className: "w-24", sortable: false }]
      : []),
    { field: "year", label: "Year", className: "w-20" },
    { field: "runtime", label: "Duration", className: "w-24" },
    { field: "director", label: "Director" },
    { field: "genres", label: "Genres" },
    ...(!hideStatusColumn
      ? [{ field: "watch_status" as const, label: "Status", className: "w-36" }]
      : []),
    { field: "added_at", label: "Date Added", className: "w-32" },
    ...(!hideLastWatchedColumn
      ? [{ field: "last_watched_at" as const, label: "Last Watched", className: "w-32" }]
      : []),
  ];

  return (
    <div
      data-page-scroll
      className="min-h-0 flex-1 overflow-y-auto scroll-gutter-stable rounded-xl border border-[hsl(var(--border))] bg-[hsl(var(--card))]"
    >
      <table className="w-full border-collapse text-left text-sm">
        <thead className="sticky top-0 z-10 bg-[hsl(var(--card))] shadow-[0_1px_0_0_hsl(var(--border))]">
          <tr className="text-xs font-medium text-[hsl(var(--muted-foreground))]">
            {showCheckboxes && <th className="w-10 px-3 py-3" />}
            {columns.map(({ field, label, className, sortable = true }) => {
              const active = sortable && sortField === field;
              if (!sortable) {
                return (
                  <th key={field} className={cn("px-3 py-3", className)}>
                    <span className="inline-block px-1 -ml-1">{label}</span>
                  </th>
                );
              }
              return (
                <th key={field} className={cn("px-3 py-3", className)}>
                  <button
                    type="button"
                    onClick={() => handleSort(field)}
                    className={cn(
                      "group inline-flex items-center gap-1.5 rounded px-1 -ml-1 py-0.5 transition-colors cursor-pointer",
                      active
                        ? "text-[hsl(var(--foreground))]"
                        : "hover:text-[hsl(var(--foreground))]",
                    )}
                  >
                    <span>{label}</span>
                    {active ? (
                      sortDir === "asc" ? (
                        <ArrowUp className="h-3.5 w-3.5 text-[hsl(var(--primary))]" />
                      ) : (
                        <ArrowDown className="h-3.5 w-3.5 text-[hsl(var(--primary))]" />
                      )
                    ) : (
                      <ArrowUpDown className="h-3 w-3 opacity-0 transition-opacity group-hover:opacity-60" />
                    )}
                  </button>
                </th>
              );
            })}
            <th className="w-12 px-3 py-3" />
          </tr>
        </thead>

        <tbody className="divide-y divide-[hsl(var(--border))]">
          {items.map((item) => {
            const posterUrl = localImageUrl(item.poster_local_path);
            const selected = selectedIds.has(item.id);
            const ts = item.track_status ?? "none";
            const isRevisit = ts === "completed" && Boolean(item.want_to_watch);
            const statusMeta = isRevisit ? REVISIT_META : TRACK_STATUS_META[ts];
            const statusLabel = isRevisit
              ? "To Revisit"
              : getStatusLabel(ts, item.media_type);
            const StatusIcon = statusMeta.Icon;
            const playTarget = libraryPlayTarget(item);

            return (
              <tr
                key={item.id}
                data-selection-surface=""
                onClick={(e) => {
                  e.stopPropagation();
                  if ((e.ctrlKey || e.metaKey || e.shiftKey || selectionMode) && onToggleSelect) {
                    e.preventDefault();
                    onToggleSelect(item.id, e.shiftKey);
                    return;
                  }
                  onSelect(item);
                }}
                onContextMenu={(e) => {
                  if (onContextMenu) {
                    e.preventDefault();
                    onContextMenu(e, item);
                  }
                }}
                className={cn(
                  "group select-none transition-[colors,opacity] duration-100 cursor-pointer",
                  selected
                    ? "bg-emerald-500/[0.08] hover:bg-emerald-500/[0.12]"
                    : "hover:bg-[hsl(var(--accent))]/40",
                  dimWatched && ts === "completed" && "opacity-45 hover:opacity-100",
                )}
              >
                {showCheckboxes && (
                  <td className="px-3 py-2.5">
                    <button
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation();
                        onToggleSelect?.(item.id, e.shiftKey);
                      }}
                      className={cn(
                        selectionCheckClasses(selected),
                        "h-4 w-4 cursor-pointer [&>svg]:h-2.5 [&>svg]:w-2.5",
                      )}
                    >
                      <Check strokeWidth={2.5} />
                    </button>
                  </td>
                )}

                {/* Title + Thumbnail */}
                <td className="px-3 py-2.5">
                  <div className="flex items-center gap-3">
                    <div className="h-11 w-7 shrink-0 overflow-hidden rounded bg-[hsl(var(--background))] border border-[hsl(var(--border))]">
                      {posterUrl ? (
                        <img
                          src={posterUrl}
                          alt={item.title}
                          loading="lazy"
                          className="h-full w-full object-cover"
                        />
                      ) : (
                        <div className="flex h-full w-full items-center justify-center text-[hsl(var(--muted-foreground))]">
                          {item.media_type === "tv" ? (
                            <Tv className="h-3.5 w-3.5 opacity-50" />
                          ) : (
                            <Film className="h-3.5 w-3.5 opacity-50" />
                          )}
                        </div>
                      )}
                    </div>
                    <div className="min-w-0">
                      <div className="truncate font-medium text-[hsl(var(--foreground))]">
                        {item.title}
                      </div>
                      {item.media_type === "tv" && (
                        <div className="mt-0.5 flex items-center gap-2 text-xs text-[hsl(var(--muted-foreground))] tabular-nums">
                          <span>
                            {item.watched_episodes}/{item.total_episodes} episodes
                          </span>
                          {item.next_episode_label && (
                            <span className="rounded bg-[hsl(var(--primary))]/15 px-1.5 py-0.2 font-mono text-[10px] font-medium text-[hsl(var(--primary))]">
                              {item.next_episode_label}
                            </span>
                          )}
                        </div>
                      )}
                    </div>
                  </div>
                </td>

                {/* Type */}
                {!hideTypeColumn && (
                  <td className="px-3 py-2.5">
                    <Tooltip
                      content={`Filter by ${item.media_type === "tv" ? "TV Shows" : "Movies"}`}
                      side="top"
                    >
                      <button
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation();
                          onSelectMediaType?.(item.media_type);
                        }}
                        className="inline-flex items-center gap-1 rounded-md border border-[hsl(var(--border))] bg-[hsl(var(--background))] px-2 py-0.5 text-xs text-[hsl(var(--muted-foreground))] transition-colors hover:border-white/25 hover:text-[hsl(var(--foreground))] cursor-pointer"
                      >
                      {item.media_type === "tv" ? (
                        <>
                          <Tv className="h-3 w-3" />
                          TV
                        </>
                      ) : (
                        <>
                          <Film className="h-3 w-3" />
                          Movie
                        </>
                      )}
                      </button>
                    </Tooltip>
                  </td>
                )}

                {/* Year */}
                <td className="px-3 py-2.5 font-mono text-xs text-[hsl(var(--muted-foreground))] tabular-nums">
                  {item.year !== null && item.year > 0 ? (
                    <Tooltip content={`Filter by ${item.year}`} side="top">
                      <button
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation();
                          onSelectYear?.(item.year!);
                        }}
                        className="hover:text-[hsl(var(--foreground))] hover:underline cursor-pointer"
                      >
                        {item.year}
                      </button>
                    </Tooltip>
                  ) : (
                    "—"
                  )}
                </td>

                {/* Duration */}
                <td className="px-3 py-2.5 font-mono text-xs text-[hsl(var(--muted-foreground))] tabular-nums">
                  {item.runtime != null && item.runtime > 0
                    ? formatDuration(item.runtime)
                    : "—"}
                </td>

                {/* Director */}
                <td className="max-w-[200px] truncate px-3 py-2.5 text-xs text-[hsl(var(--muted-foreground))]">
                  {item.director ? (
                    <Tooltip content={`Filter by ${item.director}`} side="top" className="max-w-full">
                      <button
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation();
                          onSelectDirector?.(item.director!);
                        }}
                        className="max-w-full truncate text-left transition-colors hover:text-[hsl(var(--foreground))] hover:underline cursor-pointer"
                      >
                        {item.director}
                      </button>
                    </Tooltip>
                  ) : (
                    "—"
                  )}
                </td>

                {/* Genres */}
                <td className="max-w-[220px] px-3 py-2.5 text-xs text-[hsl(var(--muted-foreground))]">
                  {item.genres.length > 0 ? (
                    <div className="flex flex-wrap gap-1">
                      {item.genres.slice(0, 3).map((g) => (
                        <Tooltip key={g} content={`Filter by ${g}`} side="top">
                          <button
                            type="button"
                            onClick={(e) => {
                              e.stopPropagation();
                              onSelectGenre?.(g);
                            }}
                            className="rounded-md border border-[hsl(var(--border))] bg-[hsl(var(--background))]/70 px-1.5 py-0.5 text-[10px] font-medium text-[hsl(var(--muted-foreground))] transition-colors hover:border-white/20 hover:text-[hsl(var(--foreground))] cursor-pointer"
                          >
                            {g}
                          </button>
                        </Tooltip>
                      ))}
                    </div>
                  ) : (
                    "—"
                  )}
                </td>

                {/* Status + Tier + Want/Disk */}
                {!hideStatusColumn && (
                  <td className="px-3 py-2.5">
                    <div className="flex flex-wrap items-center gap-1.5">
                      <Tooltip content={`Filter by ${statusLabel}`} side="top">
                        <button
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation();
                            onSelectStatus?.(isRevisit ? "revisit" : item.watch_status);
                          }}
                          className={cn(
                            "inline-flex items-center gap-1.5 rounded-md border px-2 py-0.5 text-xs font-medium transition-all hover:brightness-125 cursor-pointer",
                            statusMeta.className,
                          )}
                        >
                          <StatusIcon className="h-3 w-3 shrink-0" strokeWidth={2} />
                          {statusLabel}
                        </button>
                      </Tooltip>
                      {item.tier && <TierBadge tier={item.tier} compact />}
                      {item.want_to_watch && ts !== "planned" && (
                        <Tooltip content="Want to Watch" side="top">
                          <span className="inline-flex h-5 w-5 items-center justify-center rounded-md border border-amber-500/30 bg-amber-500/10 text-amber-400">
                            <PlannedPriorityIcon priority={item.planned_priority} className="h-3 w-3" />
                          </span>
                        </Tooltip>
                      )}
                      {item.file_count === 0 && (
                        <OffDiskStorageBadge item={item} />
                      )}
                    </div>
                  </td>
                )}

                {/* Date Added */}
                <td className="px-3 py-2.5 font-mono text-xs text-[hsl(var(--muted-foreground))] tabular-nums">
                  {formatShortDate(item.added_at)}
                </td>

                {/* Last Watched */}
                {!hideLastWatchedColumn && (
                  <td className="px-3 py-2.5 font-mono text-xs text-[hsl(var(--muted-foreground))] tabular-nums">
                    {ts === "planned" || ts === "none"
                      ? "—"
                      : formatShortDate(item.last_watched_at)}
                  </td>
                )}

                {/* Quick Play */}
                <td className="px-3 py-2.5 text-right">
                  {!selectionMode && playTarget && onQuickPlay && (
                    <Tooltip content={libraryPlayLabel(item)} side="left">
                      <button
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation();
                          onQuickPlay(playTarget, {
                            libraryId: item.id,
                            mediaType: item.media_type,
                          });
                        }}
                        className="inline-flex h-7 w-7 items-center justify-center rounded-full bg-[hsl(var(--primary))] text-[hsl(var(--primary-foreground))] opacity-0 transition-opacity duration-150 group-hover:opacity-100 cursor-pointer"
                      >
                        <Play className="h-3.5 w-3.5 fill-current ml-0.5" />
                      </button>
                    </Tooltip>
                  )}
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}
