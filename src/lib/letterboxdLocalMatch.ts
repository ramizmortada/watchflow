/**
 * Local-library-first lookup for Letterboxd imports (pure, checkable).
 *
 * Before any TMDB request, every selected film is looked up against the
 * titles already in the library. A safe local hit reuses that media item so
 * the import skips TMDB search, link verification and title creation for it.
 * Anything that is not a safe hit returns "none" or "ambiguous" and falls
 * through to the existing TMDB matching + review + custom-title flow.
 *
 * Rules (mirroring `decideFilmMatch`):
 *  - a unique row carrying the film's Letterboxd external id (legacy
 *    `letterboxd:` rows) wins over everything else;
 *  - a unique same-title row from the film's year matches;
 *  - when nothing matches the film's year, a unique same-title row within
 *    MATCH_YEAR_TOLERANCE matches (festival premiere vs. release year);
 *  - several candidates, an unknown film year, or a different year only ->
 *    not a local hit; TMDB decides.
 */

import { MATCH_YEAR_TOLERANCE, normalizeTitle } from "./letterboxdMatch.ts";
import { letterboxdFallbackId } from "./letterboxdPlan.ts";

export interface LocalLibraryItem {
  id: number;
  tmdb_id?: number | null;
  media_type?: string | null;
  title: string;
  original_title?: string | null;
  year?: number | null;
  external_id?: string | null;
  metadata_source?: string | null;
  overview?: string | null;
  genres?: readonly string[] | null;
  runtime?: number | null;
  poster_local_path?: string | null;
  director?: string | null;
  cast_members?: readonly string[] | null;
  letterboxd_url?: string | null;
}

/**
 * True for a bare custom title left behind by an earlier Letterboxd import
 * (before Letterboxd pages were fetched for diary/review-only films): a
 * manual custom title linked to Letterboxd with no overview, genres, runtime,
 * poster, director or cast. Re-importing the film fills it in place.
 */
export function isBareLetterboxdCustomTitle(item: LocalLibraryItem): boolean {
  if (item.metadata_source !== "manual") return false;
  if (item.tmdb_id != null) return false;
  if ((item.external_id ?? "").trim()) return false;
  if (!(item.letterboxd_url ?? "").trim()) return false;
  if ((item.overview ?? "").trim()) return false;
  if ((item.genres?.length ?? 0) > 0) return false;
  if ((item.runtime ?? 0) > 0) return false;
  if ((item.poster_local_path ?? "").trim()) return false;
  if ((item.director ?? "").trim()) return false;
  if ((item.cast_members?.length ?? 0) > 0) return false;
  return true;
}

export interface LocalMatchFilm {
  title: string;
  year?: number | null;
  /** Film page URI when the export has one (watched/watchlist/ratings/lists). */
  filmUri?: string | null;
}

export type LocalMatchMethod = "external-id" | "title-year" | "title-near-year";

export type LocalFilmMatch =
  | { kind: "match"; item: LocalLibraryItem; matchedBy: LocalMatchMethod }
  | { kind: "ambiguous"; candidates: LocalLibraryItem[] }
  | { kind: "none" };

export interface LocalLibraryIndex {
  byExternalId: Map<string, LocalLibraryItem[]>;
  byTitle: Map<string, LocalLibraryItem[]>;
  /** Movie rows in the index (TV rows are ignored: Letterboxd films are movies). */
  movieCount: number;
}

function addToBucket(
  bucket: Map<string, LocalLibraryItem[]>,
  rawKey: string,
  item: LocalLibraryItem,
) {
  const key = rawKey.trim();
  if (!key) return;
  const list = bucket.get(key);
  if (!list) {
    bucket.set(key, [item]);
    return;
  }
  if (list.some((existing) => existing.id === item.id)) return;
  list.push(item);
}

/**
 * Index the local library once per import: movie rows by lowercased
 * `external_id` and by normalized `title` + `original_title`.
 */
export function buildLocalLibraryIndex(
  items: readonly LocalLibraryItem[],
): LocalLibraryIndex {
  const byExternalId = new Map<string, LocalLibraryItem[]>();
  const byTitle = new Map<string, LocalLibraryItem[]>();
  let movieCount = 0;

  for (const item of items) {
    if (item.media_type && item.media_type !== "movie") continue;
    movieCount += 1;
    const externalId = item.external_id?.trim().toLowerCase();
    if (externalId) addToBucket(byExternalId, externalId, item);
    const titleKey = normalizeTitle(item.title ?? "");
    if (titleKey) addToBucket(byTitle, titleKey, item);
    const originalKey = item.original_title ? normalizeTitle(item.original_title) : "";
    if (originalKey) addToBucket(byTitle, originalKey, item);
  }

  return { byExternalId, byTitle, movieCount };
}

function sortCandidates(items: readonly LocalLibraryItem[]): LocalLibraryItem[] {
  return [...items].sort((a, b) => {
    const ay = a.year ?? Number.MAX_SAFE_INTEGER;
    const by = b.year ?? Number.MAX_SAFE_INTEGER;
    if (ay !== by) return ay - by;
    return a.id - b.id;
  });
}

/**
 * Look a Letterboxd film up in the local library index.
 * `ambiguous` and `none` both mean "let the TMDB matching flow handle it".
 */
export function findLocalFilmMatch(
  index: LocalLibraryIndex,
  film: LocalMatchFilm,
): LocalFilmMatch {
  const filmYear = film.year ?? null;
  const externalId = letterboxdFallbackId({
    title: film.title,
    year: filmYear,
    filmUri: film.filmUri ?? undefined,
  })
    .trim()
    .toLowerCase();

  const byExternalId = index.byExternalId.get(externalId);
  if (byExternalId && byExternalId.length === 1) {
    return { kind: "match", item: byExternalId[0], matchedBy: "external-id" };
  }
  if (byExternalId && byExternalId.length > 1) {
    return { kind: "ambiguous", candidates: sortCandidates(byExternalId) };
  }

  const titleKey = normalizeTitle(film.title);
  const sameTitle = titleKey ? index.byTitle.get(titleKey) ?? [] : [];
  if (sameTitle.length === 0) return { kind: "none" };

  // Without the film's year a title match is never safe on its own (the TMDB
  // rules send unknown-year films to review), so leave it to TMDB.
  if (filmYear == null) return { kind: "none" };

  const exact = sameTitle.filter((item) => item.year === filmYear);
  if (exact.length === 1) {
    return { kind: "match", item: exact[0], matchedBy: "title-year" };
  }
  if (exact.length > 1) {
    return { kind: "ambiguous", candidates: sortCandidates(sameTitle) };
  }

  const nearby = sameTitle.filter(
    (item) =>
      item.year != null && Math.abs(item.year - filmYear) <= MATCH_YEAR_TOLERANCE,
  );
  if (nearby.length === 1) {
    return { kind: "match", item: nearby[0], matchedBy: "title-near-year" };
  }
  if (nearby.length > 1) {
    return { kind: "ambiguous", candidates: sortCandidates(sameTitle) };
  }
  return { kind: "none" };
}
