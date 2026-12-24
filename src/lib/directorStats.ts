import type { MediaItem } from "@/types";

/** Minimum runtime (minutes) for a movie to count as a feature film. */
export const FEATURE_FILM_MIN_RUNTIME = 40;

export interface DirectorSummary {
  name: string;
  /** Feature films in the library directed by this person. */
  items: MediaItem[];
  /** Feature films marked completed/watched. */
  watchedCount: number;
  /** Watched percentage, rounded to the nearest whole number (0–100). */
  watchedPct: number;
}

/**
 * Feature film = a movie in the library. TV entries store creators/directors in
 * the same `director` field, and shorts (< 40 min) are not feature films; the
 * runtime check is skipped when TMDB did not provide a runtime.
 */
export function isFeatureFilm(item: MediaItem): boolean {
  if (item.media_type !== "movie") return false;
  return item.runtime == null || item.runtime >= FEATURE_FILM_MIN_RUNTIME;
}

export function isWatchedTitle(item: MediaItem): boolean {
  return item.track_status === "completed" || item.watch_status === "watched";
}

/**
 * Build the Directors directory from library feature films only. A director
 * appears if they have at least one feature film in the library.
 */
export function buildDirectorSummaries(
  items: MediaItem[],
  mediaType: "all" | "movie" | "tv" = "all",
): DirectorSummary[] {
  if (mediaType === "tv") return [];

  const map = new Map<string, MediaItem[]>();
  for (const item of items) {
    if (mediaType !== "all" && item.media_type !== mediaType) continue;
    if (!isFeatureFilm(item)) continue;
    if (!item.director) continue;
    const names = item.director
      .split(",")
      .map((s) => s.trim())
      .filter(Boolean);
    for (const name of names) {
      const list = map.get(name);
      if (list) {
        if (!list.includes(item)) list.push(item);
      } else {
        map.set(name, [item]);
      }
    }
  }

  const list: DirectorSummary[] = [];
  for (const [name, dirItems] of map.entries()) {
    const sortedItems = [...dirItems].sort(
      (a, b) => (b.year ?? 0) - (a.year ?? 0) || a.title.localeCompare(b.title),
    );
    const watchedCount = sortedItems.filter(isWatchedTitle).length;
    const watchedPct = sortedItems.length
      ? Math.round((watchedCount / sortedItems.length) * 100)
      : 0;
    list.push({ name, items: sortedItems, watchedCount, watchedPct });
  }
  return list;
}
