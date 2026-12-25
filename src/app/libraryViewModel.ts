import type {
  MediaItem,
  MediaQuery,
  Tier,
  TorrentItem,
  WantToDownloadItem,
} from "@/types";
import { scoreFields } from "../lib/fuzzy.ts";
import {
  isItemUntracked,
  isPlannedItem,
  isRevisitItem,
  isTrackedItem,
  matchesStatusFilter,
} from "../lib/mediaStatus.ts";
import {
  sortMediaItems,
  type SortDirection,
  type SortField,
} from "../lib/mediaSort.ts";
import { mediaFuzzyFields } from "../lib/search.ts";
import { isCustomTitle } from "../lib/titleMetadata.ts";
import {
  TMDB_COUNTRY_OPTIONS,
  TMDB_LANGUAGE_OPTIONS,
  countryLabel,
  languageLabel,
} from "../lib/tmdbFacets.ts";
import type { FacetOption } from "../lib/tmdbFacets.ts";

/**
 * Pure library view model (A1): turns filter state plus library/download data
 * into the backend query, visible rows, facets, counts, home shelves and page
 * window. No React, no DOM, no aliased runtime imports: loaded directly by
 * the `node --experimental-strip-types` check harness.
 */

export type LibraryMediaTypeFilter = "all" | "movie" | "tv";
export type LibraryPresenceFilter =
  | "all"
  | "on_disk"
  | "not_on_disk"
  | "downloads"
  | "wishlist"
  | "custom";
export type LibraryTierFilter = "all" | Tier | "unrated";

export interface LibraryFilterState {
  libraryMediaTypeFilter: LibraryMediaTypeFilter;
  search: string;
  genres: string[];
  year: string;
  effectiveWatchStatus: string;
  mood: string;
  libraryPresence: LibraryPresenceFilter;
  tierFilter: LibraryTierFilter;
  languageFilter: string;
  countryFilter: string;
}

/** Backend list query derived from the saved/active filter state. */
export function buildLibraryQuery(filters: LibraryFilterState): MediaQuery {
  const {
    libraryMediaTypeFilter,
    search,
    genres,
    year,
    effectiveWatchStatus,
    mood,
    libraryPresence,
    tierFilter,
    languageFilter,
    countryFilter,
  } = filters;
  const isDecade = /^\d{4}s$/.test(year);
  const isSingleYear = /^\d{4}$/.test(year);
  let trackStatusFilter: MediaQuery["track_status"] = undefined;
  let plannedPriorityFilter: MediaQuery["planned_priority"] = undefined;
  let effectiveTier: MediaQuery["tier"] = tierFilter !== "all" ? tierFilter : undefined;
  // "In downloads" and "Notifying" are filtered client-side below, so the
  // backend query only narrows by on-disk / not-on-disk.
  let presenceQuery: MediaQuery["library_presence"] =
    libraryPresence === "on_disk"
      ? "in_library"
      : libraryPresence === "not_on_disk"
        ? "not_in_library"
        : undefined;

  if (effectiveWatchStatus === "planned" || effectiveWatchStatus === "to_watch") {
    trackStatusFilter = "planned";
  } else if (effectiveWatchStatus === "prio_up_next") {
    trackStatusFilter = "planned";
    plannedPriorityFilter = "up_next";
  } else if (effectiveWatchStatus === "prio_high") {
    trackStatusFilter = "planned";
    plannedPriorityFilter = "high";
  } else if (effectiveWatchStatus === "prio_normal") {
    trackStatusFilter = "planned";
    plannedPriorityFilter = "normal";
  } else if (effectiveWatchStatus === "tier_unrated") {
    effectiveTier = "unrated";
  } else if (effectiveWatchStatus.startsWith("tier_")) {
    effectiveTier = effectiveWatchStatus.slice(5) as Tier;
  } else if (
    effectiveWatchStatus === "in_progress" ||
    effectiveWatchStatus === "watching"
  ) {
    trackStatusFilter = "in_progress";
  } else if (effectiveWatchStatus === "revisit") {
    trackStatusFilter = "revisit";
  } else if (
    effectiveWatchStatus === "completed" ||
    effectiveWatchStatus === "watched"
  ) {
    trackStatusFilter = "completed";
  } else if (effectiveWatchStatus === "on_hold") {
    trackStatusFilter = "on_hold";
  } else if (effectiveWatchStatus === "dropped") {
    trackStatusFilter = "dropped";
  } else if (effectiveWatchStatus === "untracked") {
    presenceQuery = "untracked";
  }

  return {
    media_type: libraryMediaTypeFilter,
    search: search.trim() || undefined,
    genres: genres.length > 0 ? genres : undefined,
    year: isSingleYear ? Number(year) : undefined,
    decade: isDecade ? Number(year.slice(0, 4)) : undefined,
    track_status: trackStatusFilter,
    planned_priority: plannedPriorityFilter,
    mood: mood !== "all" ? mood : undefined,
    library_presence: presenceQuery,
    tier: effectiveTier,
    sort_by: "added_desc",
    language: languageFilter !== "all" ? languageFilter : undefined,
    country: countryFilter !== "all" ? countryFilter : undefined,
  };
}

export function createWishlistKeySet(
  items: readonly Pick<WantToDownloadItem, "media_type" | "tmdb_id">[],
): Set<string> {
  const s = new Set<string>();
  for (const w of items) {
    s.add(`${w.media_type}:${w.tmdb_id}`);
  }
  return s;
}

export function deriveLanguageSelectOptions(items: MediaItem[]): FacetOption[] {
  const opts = [...TMDB_LANGUAGE_OPTIONS];
  const known = new Set(opts.map((o) => o.value));
  for (const item of items) {
    const code = item.original_language;
    if (code && !known.has(code)) {
      known.add(code);
      opts.push({ value: code, label: languageLabel(code) });
    }
  }
  return opts;
}

export function deriveCountrySelectOptions(items: MediaItem[]): FacetOption[] {
  const opts = [...TMDB_COUNTRY_OPTIONS];
  const known = new Set(opts.map((o) => o.value));
  for (const item of items) {
    for (const code of item.origin_country ?? []) {
      if (code && !known.has(code)) {
        known.add(code);
        opts.push({ value: code, label: countryLabel(code) });
      }
    }
  }
  return opts;
}

export function findDownloadTorrentForItem(
  item: MediaItem,
  torrents: TorrentItem[],
): TorrentItem | undefined {
  return torrents.find(
    (t) =>
      t.is_media &&
      ((t.media_item_id != null && t.media_item_id === item.id) ||
        (item.tmdb_id != null &&
          t.tmdb_id === item.tmdb_id &&
          t.media_type === item.media_type)),
  );
}

export function incompleteTorrentPrefixes(torrents: TorrentItem[]): string[] {
  return torrents
    .filter((t) => t.is_media && t.progress < 1)
    .flatMap((t) => {
      const out: string[] = [];
      if (t.content_path) {
        out.push(t.content_path.toLowerCase().replace(/[\\/]+$/, ""));
      }
      if (t.save_path && t.name) {
        const sp = t.save_path.toLowerCase().replace(/[\\/]+$/, "");
        const nm = t.name.toLowerCase();
        out.push(`${sp}\\${nm}`);
        out.push(`${sp}/${nm}`);
      }
      return out;
    });
}

export function filterSearchableItems(
  items: MediaItem[],
  prefixes: string[],
): MediaItem[] {
  if (prefixes.length === 0) return items;
  return items.filter((item) => {
    // A title with its own tracking/watched state is a real library entry,
    // even if its torrent is still under 100% (e.g. seeding a partial
    // selection). Only hide untracked rows that come from an incomplete
    // torrent's files.
    const hasTracking =
      (item.track_status != null && item.track_status !== "none") ||
      item.watch_status !== "untracked" ||
      Boolean(item.is_favorite) ||
      Boolean(item.want_to_watch) ||
      item.tier != null;
    if (hasTracking) return true;
    const p = item.primary_file_path?.toLowerCase().replace(/[\\/]+$/, "");
    if (!p) return true;
    return !prefixes.some(
      (pref) => p === pref || p.startsWith(`${pref}\\`) || p.startsWith(`${pref}/`),
    );
  });
}

/** Fuzzy relevance scores for the active search, null when not searching. */
export function computeSearchScores(
  items: MediaItem[],
  search?: string,
): Map<number, number> | null {
  const searchQuery = search?.trim() ?? "";
  if (!searchQuery) return null;
  const scores = new Map<number, number>();
  for (const item of items) {
    scores.set(item.id, scoreFields(searchQuery, mediaFuzzyFields(item)));
  }
  return scores;
}

export function filterLibraryItems(
  items: MediaItem[],
  query: MediaQuery,
  searchScores: Map<number, number> | null,
): MediaItem[] {
  // Priority views (Up Next / High / Someday) include completed titles queued
  // for a revisit, matching the sidebar priority counts.
  const includeRevisitInPlanned = Boolean(
    query.track_status === "planned" &&
      query.planned_priority &&
      query.planned_priority !== "all",
  );
  // Untracked reference rows never show in the Library; only the "Untracked"
  // view (file-backed rows) or an explicit opt-in may include them.
  const asksForUntracked = query.library_presence === "untracked";
  const includeUntracked = asksForUntracked || query.include_untracked === true;
  return items.filter((item) => {
    if (
      query.media_type &&
      query.media_type !== "all" &&
      item.media_type !== query.media_type
    ) {
      return false;
    }
    if (
      query.library_presence === "untracked"
        ? !isItemUntracked(item)
        : !includeUntracked && !isTrackedItem(item)
    ) {
      return false;
    }
    if (query.library_presence) {
      if (query.library_presence === "in_library" && item.file_count === 0) return false;
      if (query.library_presence === "not_in_library" && item.file_count > 0) return false;
    }
    if (
      query.track_status &&
      query.track_status !== "all" &&
      !matchesStatusFilter(item, query.track_status, { includeRevisitInPlanned })
    ) {
      return false;
    }
    if (query.planned_priority && query.planned_priority !== "all") {
      const effective = item.planned_priority ?? "normal";
      if (effective !== query.planned_priority) return false;
    }
    if (query.tier && query.tier !== "all") {
      if (query.tier === "unrated") {
        if (item.tier != null) return false;
      } else if (item.tier !== query.tier) {
        return false;
      }
    }
    if (query.mood && query.mood !== "all" && item.mood !== query.mood) {
      return false;
    }
    if (query.year != null && item.year !== query.year) {
      return false;
    }
    if (query.decade != null) {
      if (item.year == null || item.year < query.decade || item.year > query.decade + 9) {
        return false;
      }
    }
    if (query.genres && query.genres.length > 0) {
      const itemGenresLc = item.genres.map((g) => g.toLowerCase());
      for (const req of query.genres) {
        if (!itemGenresLc.includes(req.toLowerCase())) return false;
      }
    }
    if (query.language && item.original_language !== query.language) {
      return false;
    }
    if (
      query.country &&
      !(item.origin_country ?? []).includes(query.country)
    ) {
      return false;
    }
    if (searchScores && (searchScores.get(item.id) ?? 0) <= 0) {
      return false;
    }
    return true;
  });
}

export interface PresenceFilterInput {
  libraryPresence: LibraryPresenceFilter;
  qbtTorrents: TorrentItem[];
  wishlistKeySet: Set<string>;
}

export function applyPresenceFilter(
  items: MediaItem[],
  input: PresenceFilterInput,
): MediaItem[] {
  if (input.libraryPresence === "downloads") {
    return items.filter((item) =>
      Boolean(findDownloadTorrentForItem(item, input.qbtTorrents)),
    );
  }
  if (input.libraryPresence === "wishlist") {
    return items.filter(
      (item) =>
        item.tmdb_id != null &&
        input.wishlistKeySet.has(`${item.media_type}:${item.tmdb_id}`),
    );
  }
  if (input.libraryPresence === "custom") {
    // Local custom movies (manual metadata, no TMDB or external link): the
    // "Custom movies" filter on the Movies / Library pages replaced the old
    // separate Custom Titles page.
    return items.filter((item) => isCustomTitle(item));
  }
  return items;
}

/** Base chosen sort, then a stable relevance re-sort when searching. */
export function sortLibraryItems(
  items: MediaItem[],
  sortField: SortField,
  sortDir: SortDirection,
  searchScores: Map<number, number> | null,
): MediaItem[] {
  const base = sortMediaItems(items, sortField, sortDir);
  if (!searchScores) return base;
  return base
    .map((item) => ({ item, score: searchScores.get(item.id) ?? 0 }))
    .sort((a, b) => b.score - a.score)
    .map((entry) => entry.item);
}

export const LIBRARY_PAGE_SIZE = 36;

export interface LibraryPageWindow {
  pageSize: number;
  totalPages: number;
  safePage: number;
  items: MediaItem[];
}

export function paginateLibraryItems(
  sortedItems: MediaItem[],
  page: number,
  pageSize = LIBRARY_PAGE_SIZE,
): LibraryPageWindow {
  const totalPages = Math.max(1, Math.ceil(sortedItems.length / pageSize));
  const safePage = Math.min(page, totalPages);
  const start = (safePage - 1) * pageSize;
  return {
    pageSize,
    totalPages,
    safePage,
    items: sortedItems.slice(start, start + pageSize),
  };
}

export interface FilterOptionsResult {
  genres: { name: string; count: number }[];
  years: number[];
}

export interface LibraryFacetInput {
  items: MediaItem[];
  libraryMediaTypeFilter: LibraryMediaTypeFilter;
  query: MediaQuery;
  mood: string;
  genres: string[];
  year: string;
  languageFilter: string;
  countryFilter: string;
  searchScores: Map<number, number> | null;
  /** Client-side presence filter; only "custom" narrows the facet pool. */
  libraryPresence?: LibraryPresenceFilter;
}

/** Faceted filter options: only values available in the current view. */
export function deriveFilterOptions({
  items,
  libraryMediaTypeFilter,
  query,
  mood,
  genres,
  year,
  languageFilter,
  countryFilter,
  searchScores,
  libraryPresence = "all",
}: LibraryFacetInput): FilterOptionsResult {
  const includeUntracked =
    query.include_untracked === true || query.library_presence === "untracked";
  const basePool = items.filter((item) => {
    if (libraryMediaTypeFilter !== "all" && item.media_type !== libraryMediaTypeFilter) {
      return false;
    }
    if (
      query.library_presence === "untracked"
        ? !isItemUntracked(item)
        : !includeUntracked && !isTrackedItem(item)
    ) {
      return false;
    }
    if (libraryPresence === "custom" && !isCustomTitle(item)) {
      return false;
    }
    if (query.track_status) {
      const includeRevisitInPlanned = Boolean(
        query.track_status === "planned" &&
          query.planned_priority &&
          query.planned_priority !== "all",
      );
      if (
        !matchesStatusFilter(item, query.track_status, {
          includeRevisitInPlanned,
        })
      ) {
        return false;
      }
    }
    if (query.planned_priority) {
      const pp = item.planned_priority ?? "normal";
      if (pp !== query.planned_priority) return false;
    }
    if (query.tier) {
      if (query.tier === "unrated") {
        if (item.tier) return false;
      } else if (item.tier !== query.tier) {
        return false;
      }
    }
    if (query.library_presence === "in_library" && item.file_count === 0) {
      return false;
    }
    if (query.library_presence === "not_in_library" && item.file_count > 0) {
      return false;
    }
    if (query.library_presence === "untracked" && !isItemUntracked(item)) {
      return false;
    }
    if (mood !== "all" && item.mood !== mood) {
      return false;
    }
    if (languageFilter !== "all" && item.original_language !== languageFilter) {
      return false;
    }
    if (
      countryFilter !== "all" &&
      !(item.origin_country ?? []).includes(countryFilter)
    ) {
      return false;
    }
    if (searchScores && (searchScores.get(item.id) ?? 0) <= 0) {
      return false;
    }
    return true;
  });

  const matchesOthers = (
    item: MediaItem,
    exclude: "genre" | "year",
  ) => {
    if (
      exclude !== "genre" &&
      genres.length > 0 &&
      !genres.every((g) => item.genres.includes(g))
    ) {
      return false;
    }
    if (exclude !== "year" && year !== "all") {
      if (/^\d{4}s$/.test(year)) {
        const dec = Number(year.slice(0, 4));
        if (item.year === null || item.year < dec || item.year > dec + 9) {
          return false;
        }
      } else if (item.year !== Number(year)) {
        return false;
      }
    }
    return true;
  };

  const genreCounts = new Map<string, number>();
  const yearSet = new Set<number>();

  for (const item of basePool) {
    if (
      matchesOthers(item, "genre") &&
      (genres.length === 0 || genres.every((g) => item.genres.includes(g)))
    ) {
      for (const g of item.genres) {
        genreCounts.set(g, (genreCounts.get(g) ?? 0) + 1);
      }
    }
    if (matchesOthers(item, "year") && item.year !== null) {
      yearSet.add(item.year);
    }
  }

  return {
    genres: Array.from(genreCounts.entries())
      .map(([name, count]) => ({ name, count }))
      .sort((a, b) => a.name.localeCompare(b.name)),
    years: Array.from(yearSet).sort((a, b) => b - a),
  };
}

export interface SidebarCounts {
  all: number;
  planned: number;
  favorites: number;
  in_progress: number;
  completed: number;
  revisit: number;
  on_hold: number;
  dropped: number;
  untracked: number;
}

export function deriveSidebarCounts(
  items: MediaItem[],
  libraryMediaTypeFilter: LibraryMediaTypeFilter,
): SidebarCounts {
  const counts: SidebarCounts = {
    all: 0,
    planned: 0,
    favorites: 0,
    in_progress: 0,
    completed: 0,
    revisit: 0,
    on_hold: 0,
    dropped: 0,
    untracked: 0,
  };
  for (const item of items) {
    if (libraryMediaTypeFilter !== "all" && item.media_type !== libraryMediaTypeFilter) {
      continue;
    }
    if (isItemUntracked(item)) {
      counts.untracked += 1;
      continue;
    }
    if (!isTrackedItem(item)) continue;
    counts.all += 1;
    const ts = item.track_status ?? "none";
    if (isPlannedItem(item)) counts.planned += 1;
    if (item.is_favorite || item.tier === "favorite") counts.favorites += 1;
    if (ts === "in_progress") counts.in_progress += 1;
    if (isRevisitItem(item)) counts.revisit += 1;
    else if (ts === "completed") counts.completed += 1;
    if (ts === "on_hold") counts.on_hold += 1;
    if (ts === "dropped") counts.dropped += 1;
  }
  return counts;
}

export interface PriorityCounts {
  up_next: number;
  high: number;
  normal: number;
}

export function derivePriorityCounts(
  items: MediaItem[],
  libraryMediaTypeFilter: LibraryMediaTypeFilter,
): PriorityCounts {
  const counts: PriorityCounts = {
    up_next: 0,
    high: 0,
    normal: 0,
  };
  for (const item of items) {
    if (libraryMediaTypeFilter !== "all" && item.media_type !== libraryMediaTypeFilter) {
      continue;
    }
    if (!item.want_to_watch && item.track_status !== "planned") continue;
    if (item.planned_priority === "up_next") counts.up_next += 1;
    else if (item.planned_priority === "high") counts.high += 1;
    else counts.normal += 1;
  }
  return counts;
}

export type TierCounts = Record<Tier | "unrated", number>;

export function deriveTierCounts(
  items: MediaItem[],
  libraryMediaTypeFilter: LibraryMediaTypeFilter,
): TierCounts {
  const counts: TierCounts = {
    favorite: 0,
    loved: 0,
    liked: 0,
    mixed: 0,
    disliked: 0,
    unrated: 0,
  };
  for (const item of items) {
    if (libraryMediaTypeFilter !== "all" && item.media_type !== libraryMediaTypeFilter) {
      continue;
    }
    if (item.tier && item.tier in counts) {
      counts[item.tier] += 1;
    } else {
      counts.unrated += 1;
    }
  }
  return counts;
}

export interface MoodCounts {
  all: number;
  light: number;
  heavy: number;
  intense: number;
  curious: number;
  uncategorized: number;
}

export function deriveMoodCounts(
  items: MediaItem[],
  libraryMediaTypeFilter: LibraryMediaTypeFilter,
): MoodCounts {
  const counts: MoodCounts = {
    all: 0,
    light: 0,
    heavy: 0,
    intense: 0,
    curious: 0,
    uncategorized: 0,
  };
  for (const item of items) {
    if (libraryMediaTypeFilter !== "all" && item.media_type !== libraryMediaTypeFilter) {
      continue;
    }
    counts.all += 1;
    if (item.mood in counts) {
      counts[item.mood as keyof typeof counts] += 1;
    } else {
      counts.uncategorized += 1;
    }
  }
  return counts;
}

export interface HomeSections {
  rewatchItems: MediaItem[];
}

export function deriveHomeSections(items: MediaItem[]): HomeSections {
  return {
    rewatchItems: items
      .filter(
        (i) =>
          (i.want_to_watch || i.track_status === "planned") &&
          i.planned_priority === "up_next",
      )
      .slice(0, 12),
  };
}

export interface ActiveFilterInput {
  search: string;
  genres: string[];
  year: string;
  libraryPresence: LibraryPresenceFilter;
  tierFilter: LibraryTierFilter;
  languageFilter: string;
  countryFilter: string;
  showInlineStatusFilter: boolean;
  moodWatchStatus: string;
}

export function hasActiveLibraryFilters({
  search,
  genres,
  year,
  libraryPresence,
  tierFilter,
  languageFilter,
  countryFilter,
  showInlineStatusFilter,
  moodWatchStatus,
}: ActiveFilterInput): boolean {
  return (
    search !== "" ||
    genres.length > 0 ||
    year !== "all" ||
    libraryPresence !== "all" ||
    tierFilter !== "all" ||
    languageFilter !== "all" ||
    countryFilter !== "all" ||
    (showInlineStatusFilter && moodWatchStatus !== "all")
  );
}
