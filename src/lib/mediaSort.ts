import type { MediaItem, TrackStatus } from "@/types";

/**
 * Pure library-table sort policy (moved out of MediaTable so the library view
 * model can share it). No React, no aliased runtime imports: loaded directly
 * by the `node --experimental-strip-types` check harness.
 */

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

/** Track-status grouping order used by the `watch_status` sort column. */
export const TRACK_STATUS_SORT_ORDER: Record<TrackStatus, number> = {
  planned: 0,
  in_progress: 1,
  completed: 2,
  on_hold: 3,
  dropped: 4,
  none: 5,
};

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
        const ao = TRACK_STATUS_SORT_ORDER[a.track_status ?? "none"] ?? 99;
        const bo = TRACK_STATUS_SORT_ORDER[b.track_status ?? "none"] ?? 99;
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
