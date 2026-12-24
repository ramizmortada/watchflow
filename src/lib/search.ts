/**
 * Shared search helpers: query normalization, cache keys, and request
 * discipline constants for remote (TMDB) search.
 *
 * Rules (see docs/fuzzy-search-plan.md §6):
 * - Normalize before comparing or keying so case / whitespace-only edits
 *   reuse the same cache entry and never trigger another request.
 * - Remote type-ahead calls need at least TMDB_SEARCH_MIN_LENGTH characters.
 * - Every remote search goes through TanStack Query with the keys below so
 *   surfaces share one cache and identical in-flight requests are deduped.
 */

import type { FuzzyFields } from "@/lib/fuzzy";
import type { DiaryEntryItem, MediaItem } from "@/types";

export const TMDB_SEARCH_MIN_LENGTH = 2;
export const TMDB_PEOPLE_ALL_MIN_LENGTH = 3;
export const COMMAND_MEDIA_LIMIT = 10;
export const COMMAND_PEOPLE_LIMIT = 8;

export const TMDB_SEARCH_QUERY_OPTIONS = {
  staleTime: 10 * 60 * 1000,
  gcTime: 20 * 60 * 1000,
  refetchOnWindowFocus: false,
  refetchOnReconnect: false,
  retry: false,
} as const;

/** Trim, collapse internal whitespace, and lowercase. */
export function normalizeSearchText(input: string): string {
  return input.trim().replace(/\s+/g, " ").toLowerCase();
}

export interface DiscoverSearchParams {
  page?: number;
  year?: string;
  genres?: string[];
  sortBy?: string;
  language?: string;
  country?: string;
  /** Backend page size; omit for the default (36). */
  limit?: number;
}

export function discoverMediaQueryKey(
  query: string,
  mediaType: string,
  params: DiscoverSearchParams = {},
  options: { bypassCorrection?: boolean } = {},
) {
  const key = [
    "discover-media",
    normalizeSearchText(query),
    mediaType,
    params.page ?? 1,
    params.year ?? "all",
    params.genres && params.genres.length > 0 ? [...params.genres].sort() : [],
    params.sortBy ?? "",
    params.language ?? "all",
    params.country ?? "all",
    params.limit ?? 0,
  ];
  // "raw" marks an explicit "search original instead" request that bypasses
  // auto-correction and therefore needs its own cache entry.
  if (options.bypassCorrection) key.push("raw");
  return key as readonly (string | number)[];
}

export function tmdbPeopleQueryKey(
  query: string,
  page = 1,
  limit?: number,
  options: { bypassCorrection?: boolean } = {},
) {
  const key: (string | number)[] = [
    "tmdb-people-search",
    normalizeSearchText(query),
    page,
    limit ?? 0,
  ];
  if (options.bypassCorrection) key.push("raw");
  return key as readonly (string | number)[];
}

/** Fields of a library item that the fuzzy matcher searches. */
export function mediaFuzzyFields(item: MediaItem): FuzzyFields {
  return {
    title: item.title,
    altTitles: item.original_title ? [item.original_title] : [],
    director: item.director,
    cast: item.cast_members,
    genres: item.genres,
    year: item.year,
  };
}

/** Fields of a diary/entry row that the fuzzy matcher searches. */
export function entryFuzzyFields(item: DiaryEntryItem): FuzzyFields {
  return {
    title: item.title,
    notes: [...(item.body ? [item.body] : []), ...(item.tags ?? [])],
  };
}
