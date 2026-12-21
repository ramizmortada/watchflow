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
import { getStatusLabel } from "@/lib/mediaStatus";
import { useTitleAvailability } from "@/lib/useTitleAvailability";
import type { MediaItem, TrackStatus } from "@/types";
import { StorageStateBadge } from "@/components/ui/storage-state-badge";
import { PlannedPriorityIcon, TierBadge } from "@/components/ui/tier-badge";
import { Tooltip } from "@/components/ui/tooltip";
import { cn, formatDuration } from "@/lib/utils";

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

export type SortField =
  | "title"
  | "media_type"
  | "year"
  | "runtime"
  | "director"
  | "genres"
  | "watch_status"
  | "planned_priority"
  | "added_at"
  | "last_watched_at";

export type SortDirection = "asc" | "desc";

interface MediaTableProps {
  items: MediaItem[];
  sortField: SortField;
  sortDir: SortDirection;
  onSortChange: (field: SortField, dir: SortDirection) => void;
  onSelect: (item: MediaItem) => void;
  onQuickPlay?: (filePath: string) => void;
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
  { order: number; Icon: typeof CheckCheck; className: string }
> = {
  planned: {
    order: 0,
    Icon: Bookmark,
    className: "text-amber-400 bg-amber-500/10 border-amber-500/20",
  },
  in_progress: {
    order: 1,
    Icon: Play,
    className: "text-sky-400 bg-sky-500/10 border-sky-500/20",
  },
  completed: {
    order: 2,
    Icon: CheckCheck,
    className: "text-[#4cc38a] bg-[#4cc38a]/10 border-[#4cc38a]/25",
  },
  on_hold: {
    order: 3,
    Icon: Pause,
    className: "text-violet-400 bg-violet-500/10 border-violet-500/20",
  },
  dropped: {
    order: 4,
    Icon: XCircle,
    className: "text-rose-400 bg-rose-500/10 border-rose-500/20",
  },
  none: {
    order: 5,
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

export function sortMediaItems(
  items: MediaItem[],
  sortField: SortField,
  sortDir: SortDirection,
): MediaItem[] {
  const copy = [...items];
  const dir = sortDir === "asc" ? 1 : -1;

  copy.sort((a, b) => {
    switch (sortField) {
      case "title":
        return a.title.localeCompare(b.title) * dir;
      case "media_type":
        return a.media_type.localeCompare(b.media_type) * dir;
      case "year": {
        const ay = a.year ?? -Infinity;
        const by = b.year ?? -Infinity;
        return (ay - by) * dir;
      }
      case "runtime": {
        const ar = a.runtime ?? -Infinity;
        const br = b.runtime ?? -Infinity;
        return (ar - br) * dir;
      }
      case "director": {
        const ad = a.director ?? "";
        const bd = b.director ?? "";
        if (!ad && !bd) return 0;
        if (!ad) return 1;
        if (!bd) return -1;
        return ad.localeCompare(bd) * dir;
      }
      case "genres": {
        const ag = a.genres[0] ?? "";
        const bg = b.genres[0] ?? "";
        if (!ag && !bg) return 0;
        if (!ag) return 1;
        if (!bg) return -1;
        return ag.localeCompare(bg) * dir;
      }
      case "watch_status": {
        const ao = TRACK_STATUS_META[a.track_status ?? "none"]?.order ?? 99;
        const bo = TRACK_STATUS_META[b.track_status ?? "none"]?.order ?? 99;
        if (ao !== bo) return (ao - bo) * dir;
        return b.added_at.localeCompare(a.added_at);
      }
      case "planned_priority": {
        const rank = (item: MediaItem) => {
          if (!item.want_to_watch && item.track_status !== "planned") return 99;
          if (item.planned_priority === "up_next") return 0;
          if (item.planned_priority === "high") return 1;
          return 2;
        };
        const ao = rank(a);
        const bo = rank(b);
        if (ao !== bo) return (ao - bo) * dir;
        return b.added_at.localeCompare(a.added_at);
      }
      case "last_watched_at": {
        const al =
          (a.track_status ?? "none") === "planned" || (a.track_status ?? "none") === "none"
            ? ""
            : (a.last_watched_at ?? "");
        const bl =
          (b.track_status ?? "none") === "planned" || (b.track_status ?? "none") === "none"
            ? ""
            : (b.last_watched_at ?? "");
        if (!al && !bl) return 0;
        if (!al) return 1;
        if (!bl) return -1;
        return al.localeCompare(bl) * dir;
      }
      case "added_at":
      default:
        return a.added_at.localeCompare(b.added_at) * dir;
    }
  });

  return copy;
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
  }[] = [
    { field: "title", label: "Title" },
    ...(!hideTypeColumn
      ? [{ field: "media_type" as const, label: "Type", className: "w-24" }]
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
    <div className="min-h-0 flex-1 overflow-y-auto scroll-gutter-stable rounded-xl border border-[hsl(var(--border))] bg-[hsl(var(--card))]">
      <table className="w-full border-collapse text-left text-sm">
        <thead className="sticky top-0 z-10 bg-[hsl(var(--card))] shadow-[0_1px_0_0_hsl(var(--border))]">
          <tr className="text-xs font-medium text-[hsl(var(--muted-foreground))]">
            {showCheckboxes && <th className="w-10 px-3 py-3" />}
            {columns.map(({ field, label, className }) => {
              const active = sortField === field;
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
              ? "Revisit"
              : getStatusLabel(ts, item.media_type);
            const StatusIcon = statusMeta.Icon;
            const playTarget =
              item.media_type === "tv"
                ? item.next_episode_file_path || item.primary_file_path
                : item.primary_file_path;

            return (
              <tr
                key={item.id}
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
                    ? "bg-[hsl(var(--primary))]/10 hover:bg-[hsl(var(--primary))]/15"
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
                        "flex h-4 w-4 items-center justify-center rounded border cursor-pointer",
                        selected
                          ? "border-[hsl(var(--primary))] bg-[hsl(var(--primary))] text-[hsl(var(--primary-foreground))]"
                          : "border-white/40 bg-black/40 text-transparent hover:border-white",
                      )}
                    >
                      <Check className="h-3 w-3 stroke-[3]" />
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
                    <button
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation();
                        onSelectMediaType?.(item.media_type);
                      }}
                      title={`Filter by ${item.media_type === "tv" ? "TV Shows" : "Movies"}`}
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
                  </td>
                )}

                {/* Year */}
                <td className="px-3 py-2.5 font-mono text-xs text-[hsl(var(--muted-foreground))] tabular-nums">
                  {item.year !== null ? (
                    <button
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation();
                        onSelectYear?.(item.year!);
                      }}
                      title={`Filter by ${item.year}`}
                      className="hover:text-[hsl(var(--foreground))] hover:underline cursor-pointer"
                    >
                      {item.year}
                    </button>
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
                    <button
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation();
                        onSelectDirector?.(item.director!);
                      }}
                      title={`Filter by ${item.director}`}
                      className="max-w-full truncate text-left transition-colors hover:text-[hsl(var(--foreground))] hover:underline cursor-pointer"
                    >
                      {item.director}
                    </button>
                  ) : (
                    "—"
                  )}
                </td>

                {/* Genres */}
                <td className="max-w-[220px] px-3 py-2.5 text-xs text-[hsl(var(--muted-foreground))]">
                  {item.genres.length > 0 ? (
                    <div className="flex flex-wrap gap-1">
                      {item.genres.slice(0, 3).map((g) => (
                        <button
                          key={g}
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation();
                            onSelectGenre?.(g);
                          }}
                          title={`Filter by ${g}`}
                          className="rounded-md border border-[hsl(var(--border))] bg-[hsl(var(--background))]/70 px-1.5 py-0.5 text-[10px] font-medium text-[hsl(var(--muted-foreground))] transition-colors hover:border-white/20 hover:text-[hsl(var(--foreground))] cursor-pointer"
                        >
                          {g}
                        </button>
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
                      <button
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation();
                          onSelectStatus?.(isRevisit ? "revisit" : item.watch_status);
                        }}
                        title={`Filter by ${statusLabel}`}
                        className={cn(
                          "inline-flex items-center gap-1.5 rounded-md border px-2 py-0.5 text-xs font-medium transition-all hover:brightness-125 cursor-pointer",
                          statusMeta.className,
                        )}
                      >
                        <StatusIcon className="h-3 w-3 shrink-0" strokeWidth={2} />
                        {statusLabel}
                      </button>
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
                    <Tooltip
                      content={
                        item.next_episode_label
                          ? `Play ${item.next_episode_label}`
                          : "Play"
                      }
                      side="left"
                    >
                      <button
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation();
                          onQuickPlay(playTarget);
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
