/**
 * Remote search typo recovery + bounded session vocabulary
 * (docs/fuzzy-search-plan.md §2.5, §6.2 rule 7–8).
 *
 * - A successful TMDB response with zero items triggers at most one retry with
 *   a correction from `suggestCorrection`, using a vocabulary built from the
 *   local library, Notifying/wishlist, and titles/people seen this session.
 * - The corrected response is cached under the primary query key (with a
 *   `correctedQuery` marker for the UI note) and shared under the corrected
 *   query key so a later search for the fixed text costs no request.
 * - Errors are never retried (TanStack Query `retry: false` handles the call);
 *   only successful-empty responses are inspected.
 */

import type { QueryClient } from "@tanstack/react-query";
import { api } from "@/lib/api";
import { suggestCorrection } from "@/lib/fuzzy";
import {
  discoverMediaQueryKey,
  normalizeSearchText,
  tmdbPeopleQueryKey,
  type DiscoverSearchParams,
} from "@/lib/search";
import type {
  DiscoverResponse,
  MediaItem,
  TmdbPeopleResponse,
  WantToDownloadItem,
} from "@/types";

export type DiscoverSearchResult = DiscoverResponse & {
  /** Set when the results come from an auto-corrected retry. */
  correctedQuery?: string | null;
};

export type PeopleSearchResult = TmdbPeopleResponse & {
  correctedQuery?: string | null;
};

const MAX_SESSION_VOCABULARY = 3000;
const sessionVocabulary: string[] = [];
const sessionVocabularyKeys = new Set<string>();

/** Add display strings (titles / names) to the bounded session vocabulary. */
export function rememberSearchVocabulary(
  entries: Iterable<string | null | undefined>,
): void {
  for (const entry of entries) {
    if (!entry) continue;
    const trimmed = entry.trim();
    if (!trimmed) continue;
    const key = trimmed.toLowerCase();
    if (sessionVocabularyKeys.has(key)) continue;
    if (sessionVocabulary.length >= MAX_SESSION_VOCABULARY) return;
    sessionVocabularyKeys.add(key);
    sessionVocabulary.push(trimmed);
  }
}

function collectLibraryVocabulary(items: MediaItem[] | undefined): string[] {
  if (!items) return [];
  const out: string[] = [];
  for (const item of items) {
    out.push(item.title);
    if (item.original_title) out.push(item.original_title);
    if (item.director) out.push(item.director);
    for (const name of item.cast_members ?? []) out.push(name);
  }
  return out;
}

function collectWishlistVocabulary(
  items: WantToDownloadItem[] | undefined,
): string[] {
  if (!items) return [];
  const out: string[] = [];
  for (const item of items) {
    out.push(item.title);
    if (item.director) out.push(item.director);
  }
  return out;
}

/**
 * Vocabulary for typo correction: cached library + Notifying titles (read
 * without triggering any requests), plus everything TMDB has returned this
 * session. Callers can add in-memory items they already hold.
 */
export function getCachedSearchVocabulary(
  queryClient: QueryClient,
  extra: Iterable<string | null | undefined> = [],
): string[] {
  const out: string[] = [];
  out.push(
    ...collectLibraryVocabulary(
      queryClient.getQueryData<MediaItem[]>(["media-list", "all-unfiltered"]),
    ),
  );
  out.push(
    ...collectWishlistVocabulary(
      queryClient.getQueryData<WantToDownloadItem[]>(["want-to-download"]),
    ),
  );
  for (const entry of extra) {
    if (entry) out.push(entry);
  }
  out.push(...sessionVocabulary);
  return out;
}

// Retry budget: at most one corrected retry per cache key (normalized query +
// variant/filters), bounded so the set can't grow forever.
const MAX_RETRIED_KEYS = 500;
const retriedKeys = new Set<string>();

function markRetried(key: string): boolean {
  const serialized = JSON.stringify(key);
  if (retriedKeys.has(serialized)) return false;
  if (retriedKeys.size >= MAX_RETRIED_KEYS) retriedKeys.clear();
  retriedKeys.add(serialized);
  return true;
}

function makeCorrection(
  queryClient: QueryClient,
  normalizedQuery: string,
  extraVocabulary: () => Iterable<string | null | undefined>,
): string | null {
  if (!normalizedQuery) return null;
  const correction = suggestCorrection(
    normalizedQuery,
    getCachedSearchVocabulary(queryClient, extraVocabulary()),
  );
  if (!correction) return null;
  if (normalizeSearchText(correction) === normalizedQuery) return null;
  return correction;
}

/**
 * `api.discoverMedia` with at-most-one typo-correction retry on a successful
 * empty response. Cache keys include normalized query, media type and params.
 */
export async function fetchDiscoverSearch(
  queryClient: QueryClient,
  query: string,
  mediaType: "all" | "movie" | "tv",
  params: DiscoverSearchParams,
  extraVocabulary: () => Iterable<string | null | undefined> = () => [],
  options: { bypassCorrection?: boolean } = {},
): Promise<DiscoverSearchResult> {
  const normalizedQuery = normalizeSearchText(query);
  const response = await api.discoverMedia(normalizedQuery, mediaType, params);
  rememberSearchVocabulary(response.items.map((item) => item.title));
  if (response.items.length > 0 || options.bypassCorrection) return response;

  const correction = makeCorrection(queryClient, normalizedQuery, extraVocabulary);
  if (!correction) return response;

  const correctedKey = discoverMediaQueryKey(correction, mediaType, params);
  // Reuse an already-cached corrected outcome (e.g. after a query
  // invalidation refetches the primary key) instead of spending a retry.
  const cachedCorrected =
    queryClient.getQueryData<DiscoverResponse>(correctedKey);
  if (cachedCorrected && cachedCorrected.items.length > 0) {
    return { ...cachedCorrected, correctedQuery: correction };
  }

  const retryKey = JSON.stringify(
    discoverMediaQueryKey(normalizedQuery, mediaType, params),
  );
  if (!markRetried(retryKey)) return response;

  const retryResponse = await api.discoverMedia(correction, mediaType, params);
  rememberSearchVocabulary(retryResponse.items.map((item) => item.title));
  // Share the corrected outcome under the corrected key so searching the
  // fixed text later reuses it without another request.
  queryClient.setQueryData(correctedKey, retryResponse);
  return { ...retryResponse, correctedQuery: correction };
}

/**
 * `api.searchTmdbPeople` with at-most-one typo-correction retry on a
 * successful empty response.
 */
export async function fetchPeopleSearch(
  queryClient: QueryClient,
  query: string,
  page = 1,
  limit?: number,
  extraVocabulary: () => Iterable<string | null | undefined> = () => [],
  options: { bypassCorrection?: boolean } = {},
): Promise<PeopleSearchResult> {
  const normalizedQuery = normalizeSearchText(query);
  const response = await api.searchTmdbPeople(normalizedQuery, page, limit);
  rememberSearchVocabulary(response.items.map((person) => person.name));
  if (response.items.length > 0 || options.bypassCorrection) return response;

  const correction = makeCorrection(queryClient, normalizedQuery, extraVocabulary);
  if (!correction) return response;

  const correctedKey = tmdbPeopleQueryKey(correction, page, limit);
  const cachedCorrected =
    queryClient.getQueryData<TmdbPeopleResponse>(correctedKey);
  if (cachedCorrected && cachedCorrected.items.length > 0) {
    return { ...cachedCorrected, correctedQuery: correction };
  }

  const retryKey = JSON.stringify(tmdbPeopleQueryKey(normalizedQuery, page, limit));
  if (!markRetried(retryKey)) return response;

  const retryResponse = await api.searchTmdbPeople(correction, page, limit);
  rememberSearchVocabulary(retryResponse.items.map((person) => person.name));
  queryClient.setQueryData(correctedKey, retryResponse);
  return { ...retryResponse, correctedQuery: correction };
}
