import type { PlannedPriority, TrackStatus } from "@/types";

export type MediaType = "movie" | "tv";

export interface StatusMeta {
  label: string;
  actionVerb: string;
  badgeClass: string;
  textColor: string;
  bgColor: string;
  borderColor: string;
}

export const TRACK_STATUS_STYLE: Record<
  Exclude<TrackStatus, "none">,
  {
    badgeClass: string;
    textColor: string;
    bgColor: string;
    borderColor: string;
  }
> = {
  completed: {
    badgeClass: "bg-emerald-500/15 text-emerald-400 border-emerald-500/30",
    textColor: "text-emerald-400",
    bgColor: "bg-emerald-500/15",
    borderColor: "border-emerald-500/30",
  },
  in_progress: {
    badgeClass: "bg-sky-500/15 text-sky-400 border-sky-500/30",
    textColor: "text-sky-400",
    bgColor: "bg-sky-500/15",
    borderColor: "border-sky-500/30",
  },
  planned: {
    badgeClass: "bg-amber-500/15 text-amber-400 border-amber-500/30",
    textColor: "text-amber-400",
    bgColor: "bg-amber-500/15",
    borderColor: "border-amber-500/30",
  },
  on_hold: {
    badgeClass: "bg-violet-500/15 text-violet-400 border-violet-500/30",
    textColor: "text-violet-400",
    bgColor: "bg-violet-500/15",
    borderColor: "border-violet-500/30",
  },
  dropped: {
    badgeClass: "bg-rose-500/15 text-rose-400 border-rose-500/30",
    textColor: "text-rose-400",
    bgColor: "bg-rose-500/15",
    borderColor: "border-rose-500/30",
  },
};

export const MEDIA_STATUS_CONFIG: Record<
  MediaType,
  Record<Exclude<TrackStatus, "none">, StatusMeta>
> = {
  movie: {
    in_progress: {
      label: "Active",
      actionVerb: "Active",
      ...TRACK_STATUS_STYLE.in_progress,
    },
    planned: {
      label: "Want to Watch",
      actionVerb: "Want to Watch",
      ...TRACK_STATUS_STYLE.planned,
    },
    completed: {
      label: "Watched",
      actionVerb: "Mark Watched",
      ...TRACK_STATUS_STYLE.completed,
    },
    on_hold: {
      label: "On Hold",
      actionVerb: "On Hold",
      ...TRACK_STATUS_STYLE.on_hold,
    },
    dropped: {
      label: "Dropped",
      actionVerb: "Drop",
      ...TRACK_STATUS_STYLE.dropped,
    },
  },
  tv: {
    in_progress: {
      label: "Active",
      actionVerb: "Active",
      ...TRACK_STATUS_STYLE.in_progress,
    },
    planned: {
      label: "Want to Watch",
      actionVerb: "Want to Watch",
      ...TRACK_STATUS_STYLE.planned,
    },
    completed: {
      label: "Completed",
      actionVerb: "Mark Completed",
      ...TRACK_STATUS_STYLE.completed,
    },
    on_hold: {
      label: "On Hold",
      actionVerb: "On Hold",
      ...TRACK_STATUS_STYLE.on_hold,
    },
    dropped: {
      label: "Dropped",
      actionVerb: "Drop",
      ...TRACK_STATUS_STYLE.dropped,
    },
  },
};

export function getMediaTypeLabel(mediaType: string, plural = false): string {
  if (mediaType === "tv") return plural ? "Shows" : "Show";
  return plural ? "Movies" : "Movie";
}

export function getStatusMeta(
  status: TrackStatus | string | undefined | null,
  mediaType: MediaType | string = "movie",
): StatusMeta | null {
  if (!status || status === "none") return null;
  const mt: MediaType = mediaType === "tv" ? "tv" : "movie";
  const cfg = MEDIA_STATUS_CONFIG[mt] as Record<string, StatusMeta>;
  return cfg[status] ?? null;
}

export function getStatusLabel(
  status: TrackStatus | string | undefined | null,
  mediaType: MediaType | string = "movie",
): string {
  if (status === "revisit") return "To Revisit";
  const meta = getStatusMeta(status, mediaType);
  if (meta) return meta.label;
  if (!status || status === "none") return "Untracked";
  return status.replace(/_/g, " ");
}

/**
 * Revisit is a derived status for titles that are already completed but
 * queued to be experienced again (track_status "completed" + want_to_watch).
 */
export function isRevisitItem(item: {
  track_status?: TrackStatus | null;
  want_to_watch?: boolean;
}): boolean {
  return item.track_status === "completed" && Boolean(item.want_to_watch);
}

/**
 * Planned membership, excluding completed titles that belong to Revisit.
 */
export function isPlannedItem(item: {
  track_status?: TrackStatus | null;
  want_to_watch?: boolean;
}): boolean {
  if (isRevisitItem(item)) return false;
  return item.track_status === "planned" || Boolean(item.want_to_watch);
}

/**
 * Shared matcher for the status filter across Library, Discover, Director and
 * List pages. Understands the derived "revisit" status and keeps "completed"
 * and "planned" mutually exclusive with it.
 */
export function matchesStatusFilter(
  item: {
    track_status?: TrackStatus | null;
    want_to_watch?: boolean;
    tier?: string | null;
  },
  filter: string | null | undefined,
  options?: { includeRevisitInPlanned?: boolean },
): boolean {
  if (!filter || filter === "all") return true;
  const ts = item.track_status ?? "none";
  const want = Boolean(item.want_to_watch);
  switch (filter) {
    case "planned":
      if (options?.includeRevisitInPlanned) {
        return ts === "planned" || want;
      }
      return ts === "planned" || (want && ts !== "completed");
    case "revisit":
      return ts === "completed" && want;
    case "completed":
      return ts === "completed" && !want;
    case "untracked":
      return ts === "none" && !want && !item.tier;
    default:
      return ts === filter;
  }
}

export const PLANNED_PRIORITY_ORDER: readonly PlannedPriority[] = [
  "up_next",
  "high",
  "normal",
] as const;

export const PLANNED_PRIORITY_CONFIG: Record<
  PlannedPriority,
  {
    label: string;
    shortLabel: string;
    description: string;
    rank: number;
    badgeClass: string;
  }
> = {
  up_next: {
    label: "Up Next",
    shortLabel: "Up Next",
    description: "Immediate queue — watch next",
    rank: 3,
    badgeClass: "bg-amber-500/20 text-amber-300 border-amber-500/50",
  },
  high: {
    label: "High Priority",
    shortLabel: "High",
    description: "Shortlist — get to soon",
    rank: 2,
    badgeClass: "bg-amber-500/15 text-amber-300/90 border-amber-500/35",
  },
  normal: {
    label: "Someday",
    shortLabel: "Someday",
    description: "General backlog",
    rank: 1,
    badgeClass: "bg-white/10 text-white/75 border-white/20",
  },
};

export function normalizePlannedPriority(
  priority: string | undefined | null,
): PlannedPriority {
  if (priority === "up_next" || priority === "high" || priority === "normal") {
    return priority;
  }
  return "normal";
}

/**
 * A title belongs to the Library once it carries any tracking signal: a track
 * status, want-to-watch, favorite, or tier. Untracked rows stay in the database
 * so diary entries, lists, search and metadata keep working, but the Library
 * hides them.
 */
export function isTrackedItem(item: {
  track_status?: TrackStatus | null;
  want_to_watch?: boolean;
  is_favorite?: boolean;
  tier?: string | null;
}): boolean {
  return (
    (item.track_status != null && item.track_status !== "none") ||
    Boolean(item.want_to_watch) ||
    Boolean(item.is_favorite) ||
    (item.tier != null && item.tier.trim() !== "")
  );
}

export function isItemUntracked(item: {
  file_count: number;
  track_status?: TrackStatus;
  want_to_watch?: boolean;
  is_favorite?: boolean;
  tier?: string | null;
}): boolean {
  return (
    item.file_count > 0 &&
    (!item.track_status || item.track_status === "none") &&
    !item.want_to_watch &&
    !item.is_favorite &&
    !item.tier
  );
}
