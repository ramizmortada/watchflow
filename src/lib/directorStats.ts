import type { DiaryActivityRow, MediaItem } from "@/types";

/** Minimum runtime (minutes) for a movie to count as a feature film. */
export const FEATURE_FILM_MIN_RUNTIME = 40;

export interface DirectorSummary {
  name: string;
  /** Feature films and TV shows in the library directed/created by this person. */
  items: MediaItem[];
  /** Titles marked completed/watched. */
  watchedCount: number;
  /** Watched percentage, rounded to the nearest whole number (0–100). */
  watchedPct: number;
}

export type DirectorSort =
  | "count_desc"
  | "watched_desc"
  | "pct_desc"
  | "pct_asc"
  | "latest_desc"
  | "recent_watched_desc"
  | "name_asc"
  | "name_desc";

export type DirectorProgressFilter = "all" | "unwatched" | "partial" | "complete";

export interface DirectorFilters {
  /** Selected genre names (all must be present on the same title). */
  genres: string[];
  /** Selected ISO country code, or "all". */
  country: string;
  progress: DirectorProgressFilter;
  /** Release year: "all" | "2020s" | "2024". */
  year: string;
  /** Diary activity year: "all" | "2026". */
  watchedYear: string;
}

export const DEFAULT_DIRECTOR_FILTERS: DirectorFilters = {
  genres: [],
  country: "all",
  progress: "all",
  year: "all",
  watchedYear: "all",
};

/** Map of media item id -> years in which the user watched that title. */
export type WatchYearMap = ReadonlyMap<number, ReadonlySet<number>>;

/**
 * Feature film = a movie in the library. Shorts (< 40 min) are not feature
 * films; the runtime check is skipped when TMDB did not provide a runtime.
 */
export function isFeatureFilm(item: MediaItem): boolean {
  if (item.media_type !== "movie") return false;
  return item.runtime == null || item.runtime >= FEATURE_FILM_MIN_RUNTIME;
}

/**
 * Titles counted for the Directors directory: feature films plus TV shows
 * (TV entries store creators/directors in the same `director` field).
 */
export function isDirectorTitle(item: MediaItem): boolean {
  return item.media_type === "tv" || isFeatureFilm(item);
}

export function isWatchedTitle(item: MediaItem): boolean {
  return item.track_status === "completed" || item.watch_status === "watched";
}

function yearOf(raw: string | null | undefined): number | null {
  if (!raw) return null;
  const match = /^(\d{4})/.exec(raw.trim());
  if (!match) return null;
  const year = parseInt(match[1], 10);
  return year >= 1900 && year <= 2100 ? year : null;
}

/** Watch years recorded directly on the title (no diary entries). */
function itemTimestampYears(item: MediaItem): Set<number> {
  const years = new Set<number>();
  const last = yearOf(item.last_watched_at);
  const completed = yearOf(item.completed_at);
  if (last != null) years.add(last);
  if (completed != null) years.add(completed);
  return years;
}

/**
 * Build per-title watch activity years. Diary dates are the source of truth
 * (imported entries carry the real watched date in `logged_date`); the title's
 * own watch timestamps are only a fallback when a title has no diary entries,
 * so an import timestamp never adds a fake "this year" watch.
 */
export function buildWatchActivityYears(
  items: readonly MediaItem[],
  entries: readonly DiaryActivityRow[],
): Map<number, Set<number>> {
  const diaryYears = new Map<number, Set<number>>();
  const entryIds = new Set<number>();
  for (const entry of entries) {
    entryIds.add(entry.media_item_id);
    const year = yearOf(entry.logged_date) ?? yearOf(entry.created_at);
    if (year == null) continue;
    let set = diaryYears.get(entry.media_item_id);
    if (!set) {
      set = new Set<number>();
      diaryYears.set(entry.media_item_id, set);
    }
    set.add(year);
  }

  const result = new Map<number, Set<number>>();
  for (const item of items) {
    if (entryIds.has(item.id)) {
      result.set(item.id, new Set(diaryYears.get(item.id) ?? []));
    } else {
      result.set(item.id, itemTimestampYears(item));
    }
  }
  return result;
}

/** Activity years available across the given titles, newest first. */
export function collectActivityYears(
  items: readonly MediaItem[],
  watchYears: WatchYearMap,
): number[] {
  const years = new Set<number>();
  for (const item of items) {
    for (const year of watchYears.get(item.id) ?? []) {
      years.add(year);
    }
  }
  return [...years].sort((a, b) => b - a);
}

/**
 * Build the Directors directory from library feature films and TV shows. A
 * director appears if they have at least one counted title in the library.
 */
export function buildDirectorSummaries(
  items: MediaItem[],
  mediaType: "all" | "movie" | "tv" = "all",
): DirectorSummary[] {
  const map = new Map<string, MediaItem[]>();
  for (const item of items) {
    if (mediaType !== "all" && item.media_type !== mediaType) continue;
    if (!isDirectorTitle(item)) continue;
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

function matchesReleaseYear(item: MediaItem, yearFilter: string): boolean {
  if (yearFilter === "all") return true;
  if (item.year == null) return false;
  if (/^\d{4}s$/.test(yearFilter)) {
    const start = parseInt(yearFilter.slice(0, 4), 10);
    return item.year >= start && item.year < start + 10;
  }
  if (/^\d{4}$/.test(yearFilter)) {
    return item.year === parseInt(yearFilter, 10);
  }
  return true;
}

function activityYearsFor(item: MediaItem, watchYears?: WatchYearMap): ReadonlySet<number> {
  if (watchYears) return watchYears.get(item.id) ?? new Set<number>();
  return itemTimestampYears(item);
}

export function filterDirectorSummaries(
  summaries: DirectorSummary[],
  filters: DirectorFilters,
  watchYears?: WatchYearMap,
): DirectorSummary[] {
  const country = filters.country.toUpperCase();
  const watchedYear =
    filters.watchedYear === "all" ? null : parseInt(filters.watchedYear, 10);
  return summaries.filter((summary) => {
    const items = summary.items;
    if (
      filters.genres.length > 0 &&
      !items.some((item) =>
        filters.genres.every((genre) => (item.genres ?? []).includes(genre)),
      )
    ) {
      return false;
    }
    if (
      filters.country !== "all" &&
      !items.some((item) =>
        (item.origin_country ?? []).some((c) => c.toUpperCase() === country),
      )
    ) {
      return false;
    }
    if (
      filters.year !== "all" &&
      !items.some((item) => matchesReleaseYear(item, filters.year))
    ) {
      return false;
    }
    if (watchedYear != null && Number.isFinite(watchedYear)) {
      if (
        !items.some((item) => activityYearsFor(item, watchYears).has(watchedYear))
      ) {
        return false;
      }
    }
    if (filters.progress === "unwatched" && summary.watchedCount !== 0) return false;
    if (
      filters.progress === "partial" &&
      !(summary.watchedCount > 0 && summary.watchedCount < items.length)
    ) {
      return false;
    }
    if (
      filters.progress === "complete" &&
      (items.length === 0 || summary.watchedCount !== items.length)
    ) {
      return false;
    }
    return true;
  });
}

function latestYear(summary: DirectorSummary): number {
  let max = 0;
  for (const item of summary.items) {
    if (item.year != null && item.year > max) max = item.year;
  }
  return max;
}

function latestWatchedAt(summary: DirectorSummary): number {
  let max = 0;
  for (const item of summary.items) {
    for (const raw of [item.last_watched_at, item.completed_at]) {
      const value = raw ? Date.parse(raw) : NaN;
      if (!Number.isNaN(value) && value > max) max = value;
    }
  }
  return max;
}

export function sortDirectorSummaries(
  summaries: DirectorSummary[],
  sortBy: DirectorSort,
): DirectorSummary[] {
  const byName = (a: DirectorSummary, b: DirectorSummary) =>
    a.name.localeCompare(b.name);
  return [...summaries].sort((a, b) => {
    if (sortBy === "name_asc") return byName(a, b);
    if (sortBy === "name_desc") return byName(b, a);
    if (sortBy === "watched_desc") {
      return (
        b.watchedCount - a.watchedCount ||
        b.watchedPct - a.watchedPct ||
        b.items.length - a.items.length ||
        byName(a, b)
      );
    }
    if (sortBy === "pct_desc") {
      return (
        b.watchedPct - a.watchedPct ||
        b.watchedCount - a.watchedCount ||
        b.items.length - a.items.length ||
        byName(a, b)
      );
    }
    if (sortBy === "pct_asc") {
      return (
        a.watchedPct - b.watchedPct ||
        a.watchedCount - b.watchedCount ||
        a.items.length - b.items.length ||
        byName(a, b)
      );
    }
    if (sortBy === "latest_desc") {
      return latestYear(b) - latestYear(a) || byName(a, b);
    }
    if (sortBy === "recent_watched_desc") {
      return latestWatchedAt(b) - latestWatchedAt(a) || byName(a, b);
    }
    return b.items.length - a.items.length || byName(a, b);
  });
}
