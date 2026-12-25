/**
 * Destination-centric Letterboxd import plan (pure, checkable).
 *
 * Builds the selectable sections shown in the review screen: watched, diary,
 * watchlist, ratings, reviews and per-list destinations. Also consolidates
 * every selected section into one film list for TMDB matching/local fallback.
 */

import type {
  ParsedLetterboxdArchive,
  ParsedLetterboxdDiaryItem,
  ParsedLetterboxdIgnoredFile,
  ParsedLetterboxdList,
  ParsedLetterboxdListItem,
} from "./letterboxdArchive.ts";
import type { Tier } from "../types";

export type LetterboxdPlanKind =
  | "watched"
  | "diary"
  | "watchlist"
  | "ratings"
  | "reviews"
  | "list";

export interface LetterboxdPlanSection {
  id: string;
  kind: LetterboxdPlanKind;
  label: string;
  count: number;
  /** Distinct films after dedupe within the section. */
  uniqueFilms: number;
  enabled: boolean;
  defaultChecked: boolean;
  /** Default destination text; list sections can override it per list. */
  destination: string;
  listName?: string;
  /** Index into `archive.lists` for `kind === "list"` sections. */
  listIndex?: number;
  /**
   * Whether the list is imported as ranked by default. Letterboxd list exports
   * fill `Position` for manual order too, so imports default to standard
   * lists; the review screen can opt a list into ranked mode.
   */
  ranked?: boolean;
}

export interface LetterboxdImportPlan {
  sections: LetterboxdPlanSection[];
  ignored: ParsedLetterboxdIgnoredFile[];
  warnings: string[];
  uniqueFilms: number;
  totalRows: number;
  importable: boolean;
}

/** Where an individual Letterboxd list should land. */
export type LetterboxdListDestination =
  | "import"
  | "existing"
  | "want_to_watch"
  | "completed"
  | "skip";

export const LETTERBOXD_LIST_DESTINATIONS: ReadonlyArray<{
  value: LetterboxdListDestination;
  label: string;
}> = [
  { value: "import", label: "Import as new list" },
  { value: "existing", label: "Add to existing list…" },
  { value: "want_to_watch", label: "Want to Watch" },
  { value: "completed", label: "Completed" },
  { value: "skip", label: "Skip" },
];

/** Destinations offered for a standalone Letterboxd list CSV. */
export const LETTERBOXD_SINGLE_LIST_DESTINATIONS: ReadonlyArray<{
  value: LetterboxdListDestination;
  label: string;
}> = [
  { value: "import", label: "Create a new list" },
  { value: "existing", label: "Add to existing list" },
  { value: "want_to_watch", label: "Want to Watch" },
  { value: "completed", label: "Completed" },
];

/**
 * True when the export is just one Letterboxd list CSV — no watched, diary,
 * watchlist, ratings or reviews sections carry rows.
 */
export function isSingleLetterboxdListArchive(
  archive: ParsedLetterboxdArchive,
): boolean {
  return (
    archive.lists.length === 1 &&
    archive.watched.length === 0 &&
    archive.diary.length === 0 &&
    archive.watchlist.length === 0 &&
    archive.ratings.length === 0 &&
    archive.reviews.length === 0
  );
}

export interface FilmIdentity {
  title: string;
  year?: number | null;
  uri?: string | null;
}

/**
 * Stable identity for a film within one import run: normalized title + year.
 *
 * The Letterboxd URI is deliberately not part of the key: watched.csv and
 * watchlist.csv carry the film page URI, while diary.csv and reviews.csv carry
 * the diary *entry* URI, so the same film has different URIs across sections.
 */
export function filmKey(item: FilmIdentity): string {
  const title = item.title.trim().toLowerCase().replace(/\s+/g, " ");
  const year = item.year ?? "";
  return `${title}|${year}`;
}

export interface WatchDateFields {
  watchedDate?: string;
  date?: string;
  effectiveDate?: string;
}

/** Real watch date: `Watched Date` when present, else `Date`. */
export function effectiveWatchDate(item: WatchDateFields): string | undefined {
  return item.watchedDate || item.effectiveDate || item.date || undefined;
}

export function datePrecisionOf(date?: string | null): "day" | "month" | "year" | null {
  if (!date) return null;
  if (/^\d{4}$/.test(date)) return "year";
  if (/^\d{4}-\d{2}$/.test(date)) return "month";
  if (/^\d{4}-\d{2}-\d{2}$/.test(date)) return "day";
  return null;
}

/**
 * Stable external ID for a title with no TMDB match. Uses the film page URI
 * when the export has one (watched/watchlist/ratings/lists); diary and review
 * rows carry an entry URI that changes per log, so those fall back to a
 * title+year slug.
 */
export function letterboxdFallbackId(film: {
  title: string;
  year?: number | null;
  filmUri?: string;
}): string {
  if (film.filmUri) {
    const cleaned = film.filmUri.trim().replace(/^https?:\/\//i, "");
    if (cleaned) return `letterboxd:${cleaned}`;
  }
  const slug = film.title
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
  return `letterboxd:${slug || "item"}:${film.year ?? ""}`;
}

/** Latest effective watch date per film across diary rows (ISO strings sort). */
export function latestDiaryDateByFilm(
  diary: ParsedLetterboxdDiaryItem[],
): Map<string, string> {
  const latest = new Map<string, string>();
  for (const row of diary) {
    const date = effectiveWatchDate(row);
    if (!date) continue;
    const key = filmKey(row);
    const current = latest.get(key);
    if (!current || date > current) latest.set(key, date);
  }
  return latest;
}

/** Latest effective watch date per film across any dated rows. */
export function latestDateByFilm(
  items: Array<FilmIdentity & { effectiveDate?: string; watchedDate?: string; date?: string }>,
): Map<string, string> {
  const latest = new Map<string, string>();
  for (const row of items) {
    const date = effectiveWatchDate(row);
    if (!date) continue;
    const key = filmKey(row);
    const current = latest.get(key);
    if (!current || date > current) latest.set(key, date);
  }
  return latest;
}

/** Counts distinct films across the given item lists. */
export function countUniqueFilms(
  groups: Array<Array<FilmIdentity>>,
): number {
  const keys = new Set<string>();
  for (const group of groups) {
    for (const item of group) keys.add(filmKey(item));
  }
  return keys.size;
}

function uniqueFilmCount(group: FilmIdentity[]): number {
  const keys = new Set<string>();
  for (const item of group) keys.add(filmKey(item));
  return keys.size;
}

/**
 * Diary/review merge identity: the same film on the same effective watch date.
 * Keeps Letterboxd's per-log reviews merged into their diary entry instead of
 * creating duplicates.
 */
export function diaryEntryKey(
  item: FilmIdentity & WatchDateFields,
): string {
  return `${filmKey(item)}|${effectiveWatchDate(item) ?? ""}`;
}

// ---------- list helpers ----------

/**
 * True when list rows carry explicit `Position` values. Real Letterboxd CSVs
 * fill `Position` for manually ordered lists as well, so this only decides
 * item ordering on import and never forces a ranked list by itself.
 */
export function listIsRanked(list: Pick<ParsedLetterboxdList, "items">): boolean {
  return list.items.some((item) => item.position !== undefined);
}

/** Drops duplicate films within one list, keeping the first occurrence. */
export function dedupeListItems(
  items: ParsedLetterboxdListItem[],
): ParsedLetterboxdListItem[] {
  const seen = new Set<string>();
  const out: ParsedLetterboxdListItem[] = [];
  for (const item of items) {
    const key = filmKey(item);
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(item);
  }
  return out;
}

export interface OrderedListItem {
  item: ParsedLetterboxdListItem;
  /** Explicit custom-list sort order used on import. */
  sortOrder: number;
}

/**
 * Items in import order with explicit sort orders. Ranked lists sort by
 * `Position` (gaps kept; positionless rows follow in row order); standard
 * lists keep CSV row order as 0-based positions.
 */
export function orderedListItems(
  list: Pick<ParsedLetterboxdList, "items">,
): OrderedListItem[] {
  const unique = dedupeListItems(list.items);
  if (!listIsRanked(list)) {
    return unique.map((item, index) => ({ item, sortOrder: index }));
  }
  const positioned = unique
    .filter((item) => item.position !== undefined)
    .sort((a, b) => (a.position ?? 0) - (b.position ?? 0));
  const unpositioned = unique.filter((item) => item.position === undefined);
  const maxPosition = positioned.reduce(
    (max, item) => Math.max(max, item.position ?? 0),
    0,
  );
  return [
    ...positioned.map((item) => ({ item, sortOrder: item.position as number })),
    ...unpositioned.map((item, index) => ({
      item,
      sortOrder: maxPosition + 1 + index,
    })),
  ];
}

// ---------- appending to an existing list ----------

/** First free sort order for appending to a list (existing orders never move). */
export function nextSortOrder(existingSortOrders: Iterable<number>): number {
  let max = -1;
  for (const order of existingSortOrders) {
    if (Number.isFinite(order) && order > max) max = order;
  }
  return max + 1;
}

/** Film identities already present in an existing list (title + year). */
export function existingListFilmKeySet(
  items: Array<{ title: string; year?: number | null }>,
): Set<string> {
  const keys = new Set<string>();
  for (const item of items) {
    keys.add(filmKey({ title: item.title, year: item.year ?? null }));
  }
  return keys;
}

export interface AppendPlanEntry {
  item: ParsedLetterboxdListItem;
  /** Explicit sort order for new rows; null when already in the list. */
  sortOrder: number | null;
  alreadyInList: boolean;
}

export interface AppendPlan {
  entries: AppendPlanEntry[];
  toAdd: number;
  alreadyInList: number;
  /** Duplicate rows removed from the Letterboxd list itself. */
  duplicates: number;
}

/**
 * Pure preview/plan for appending a Letterboxd list to an existing list.
 * Existing items keep their order; new items are appended in Letterboxd import
 * order (position order for ranked lists, file order for normal lists),
 * continuing from the target list's next free sort order. The target list's
 * own mode/name/description/tags are never changed.
 */
export function planAppendToList(
  list: Pick<ParsedLetterboxdList, "items">,
  existingFilmKeys: ReadonlySet<string>,
  existingSortOrders: Iterable<number>,
): AppendPlan {
  const ordered = orderedListItems(list);
  const base = nextSortOrder(existingSortOrders);
  const entries: AppendPlanEntry[] = [];
  let toAdd = 0;
  let alreadyInList = 0;
  for (const { item } of ordered) {
    if (existingFilmKeys.has(filmKey(item))) {
      alreadyInList += 1;
      entries.push({ item, sortOrder: null, alreadyInList: true });
    } else {
      entries.push({
        item,
        sortOrder: base + toAdd,
        alreadyInList: false,
      });
      toAdd += 1;
    }
  }
  return {
    entries,
    toAdd,
    alreadyInList,
    duplicates: list.items.length - ordered.length,
  };
}

/** Picker label: list name, mode, and title count. */
export function existingListTargetLabel(list: {
  name: string;
  list_mode: string;
  item_count: number;
}): string {
  const mode = list.list_mode === "ranked" ? "Ranked" : "Normal";
  return `${list.name} — ${mode} · ${list.item_count} ${
    list.item_count === 1 ? "title" : "titles"
  }`;
}

// ---------- plan ----------

export function buildLetterboxdImportPlan(
  archive: ParsedLetterboxdArchive,
): LetterboxdImportPlan {
  const sections: LetterboxdPlanSection[] = [];

  sections.push({
    id: "watched",
    kind: "watched",
    label: "Watched films",
    count: archive.watched.length,
    uniqueFilms: uniqueFilmCount(archive.watched),
    enabled: true,
    defaultChecked: archive.watched.length > 0,
    destination: "Completed",
  });

  sections.push({
    id: "diary",
    kind: "diary",
    label: "Diary entries",
    count: archive.diary.length,
    uniqueFilms: uniqueFilmCount(archive.diary),
    enabled: true,
    defaultChecked: archive.diary.length > 0,
    destination: "Diary entries + Completed",
  });

  sections.push({
    id: "watchlist",
    kind: "watchlist",
    label: "Watchlist",
    count: archive.watchlist.length,
    uniqueFilms: uniqueFilmCount(archive.watchlist),
    enabled: true,
    defaultChecked: archive.watchlist.length > 0,
    destination: "Want to Watch",
  });

  sections.push({
    id: "ratings",
    kind: "ratings",
    label: "Ratings",
    count: archive.ratings.length,
    uniqueFilms: uniqueFilmCount(archive.ratings),
    enabled: true,
    defaultChecked: archive.ratings.length > 0,
    destination: "Titles + Tiers",
  });

  sections.push({
    id: "reviews",
    kind: "reviews",
    label: "Reviews",
    count: archive.reviews.length,
    uniqueFilms: uniqueFilmCount(archive.reviews),
    enabled: true,
    defaultChecked: archive.reviews.length > 0,
    destination: "Diary reviews",
  });

  archive.lists.forEach((list, index) => {
    // List imports always default to standard lists; `Position` only orders
    // the items. The user can opt into ranked per list in the review screen.
    sections.push({
      id: `list:${index}`,
      kind: "list",
      label: `List: ${list.name}`,
      count: list.items.length,
      uniqueFilms: uniqueFilmCount(list.items),
      enabled: true,
      defaultChecked: false,
      destination: "New custom list",
      listName: list.name,
      listIndex: index,
      ranked: false,
    });
  });

  const totalRows =
    archive.watched.length +
    archive.diary.length +
    archive.watchlist.length +
    archive.ratings.length +
    archive.reviews.length +
    archive.lists.reduce((acc, list) => acc + list.items.length, 0);

  const uniqueFilms = countUniqueFilms([
    archive.watched,
    archive.diary,
    archive.watchlist,
    archive.ratings,
    archive.reviews,
    ...archive.lists.map((list) => list.items),
  ]);

  return {
    sections,
    ignored: [...archive.ignored],
    warnings: [...archive.warnings],
    uniqueFilms,
    totalRows,
    importable: sections.some((s) => s.enabled && s.defaultChecked),
  };
}

// ---------- selected films ----------

export interface LetterboxdSelection {
  watched: boolean;
  diary: boolean;
  watchlist: boolean;
  ratings: boolean;
  reviews: boolean;
  /** Indexes into `archive.lists` selected for import (checked, not skipped). */
  lists: number[];
}

/**
 * Consolidates every selected section into one film list for matching.
 * `sources` records which sections contain the film so the import can apply
 * title status once (completed sources first, then watchlist).
 */
export interface LetterboxdFilmEntry {
  key: string;
  title: string;
  year?: number;
  /**
   * Film page URI (from watched.csv / watchlist.csv / ratings.csv / lists).
   * Diary and review rows carry an entry URI instead, so `filmUri` stays
   * undefined for diary/review-only films and local-title fallback IDs use the
   * stable title+year slug.
   */
  filmUri?: string;
  /**
   * Letterboxd link stored on the imported title: the film page URI when any
   * selected section has one, otherwise a diary/review entry URI (which still
   * opens the film on Letterboxd). Independent from `filmUri` so the stable
   * local-title fallback id is unchanged.
   */
  letterboxdUrl?: string;
  inWatched: boolean;
  inDiary: boolean;
  inWatchlist: boolean;
  inRatings: boolean;
  inReviews: boolean;
  inLists: boolean;
  /** Tier mapped from the film's rating via `mapRatingToTier` (during parsing). */
  ratingTier?: Tier;
  watchedDate?: string;
  /** Latest diary watch date for this film, if any. */
  diaryDate?: string;
  watchlistDate?: string;
  /** Latest review effective watch date for this film, if any. */
  reviewDate?: string;
  /** Rating/log date from ratings.csv, if any. */
  ratingDate?: string;
}

/**
 * Letterboxd page to fetch film details from: the film page URI when a
 * selected section has one, otherwise the stored Letterboxd link (e.g. a
 * diary or review entry link). Diary/review-only selections leave `filmUri`
 * empty, so this fallback lets their pages be fetched too.
 */
export function filmPageFetchUrl(
  film: Pick<LetterboxdFilmEntry, "filmUri" | "letterboxdUrl">,
): string | null {
  for (const candidate of [film.filmUri, film.letterboxdUrl]) {
    const url = candidate?.trim();
    if (url && /^https?:\/\//i.test(url)) return url;
  }
  return null;
}

/**
 * Films shorter than this (in minutes) count as short films for the optional
 * "Skip short films" import setting. Letterboxd CSV exports carry no runtime,
 * so the runtime is read from TMDB or the film's Letterboxd page.
 */
export const SHORT_FILM_MAX_RUNTIME_MINUTES = 40;

/**
 * True when a known runtime is a short film (under 40 minutes). Unknown or
 * non-positive runtimes return false so the import keeps the film instead of
 * guessing.
 */
export function isShortFilmRuntime(
  runtime: number | null | undefined,
): boolean {
  return (
    typeof runtime === "number" &&
    Number.isFinite(runtime) &&
    runtime > 0 &&
    runtime < SHORT_FILM_MAX_RUNTIME_MINUTES
  );
}

export function collectSelectedFilms(
  archive: ParsedLetterboxdArchive,
  selected: LetterboxdSelection,
): LetterboxdFilmEntry[] {
  const byKey = new Map<string, LetterboxdFilmEntry>();

  const ensure = (
    item: { title: string; year?: number; uri?: string },
    useAsFilmUri: boolean,
  ): LetterboxdFilmEntry => {
    const key = filmKey(item);
    let entry = byKey.get(key);
    if (!entry) {
      entry = {
        key,
        title: item.title.trim(),
        year: item.year,
        filmUri: useAsFilmUri && item.uri ? item.uri : undefined,
        letterboxdUrl: item.uri,
        inWatched: false,
        inDiary: false,
        inWatchlist: false,
        inRatings: false,
        inReviews: false,
        inLists: false,
      };
      byKey.set(key, entry);
    } else {
      if (entry.year === undefined && item.year !== undefined) entry.year = item.year;
      if (useAsFilmUri && item.uri && !entry.filmUri) entry.filmUri = item.uri;
      // Prefer a film page link over a diary/review entry link.
      if (item.uri && (useAsFilmUri || !entry.letterboxdUrl)) {
        entry.letterboxdUrl = item.uri;
      }
    }
    return entry;
  };

  if (selected.watched) {
    for (const item of archive.watched) {
      const entry = ensure(item, true);
      entry.inWatched = true;
      if (item.date && (!entry.watchedDate || item.date > entry.watchedDate)) {
        entry.watchedDate = item.date;
      }
    }
  }

  if (selected.diary) {
    for (const item of archive.diary) {
      // Diary URI is the entry URI, not the film URI.
      const entry = ensure(item, false);
      entry.inDiary = true;
      const date = effectiveWatchDate(item);
      if (date && (!entry.diaryDate || date > entry.diaryDate)) {
        entry.diaryDate = date;
      }
    }
  }

  if (selected.watchlist) {
    for (const item of archive.watchlist) {
      const entry = ensure(item, true);
      entry.inWatchlist = true;
      if (item.date && (!entry.watchlistDate || item.date < entry.watchlistDate)) {
        entry.watchlistDate = item.date;
      }
    }
  }

  if (selected.ratings) {
    for (const item of archive.ratings) {
      // ratings.csv carries the film page URI.
      const entry = ensure(item, true);
      entry.inRatings = true;
      if (item.tier && !entry.ratingTier) entry.ratingTier = item.tier;
      if (item.date && (!entry.ratingDate || item.date > entry.ratingDate)) {
        entry.ratingDate = item.date;
      }
    }
  }

  if (selected.reviews) {
    for (const item of archive.reviews) {
      // Reviews carry the diary entry URI, not the film URI.
      const entry = ensure(item, false);
      entry.inReviews = true;
      const date = effectiveWatchDate(item);
      if (date && (!entry.reviewDate || date > entry.reviewDate)) {
        entry.reviewDate = date;
      }
    }
  }

  const selectedLists = new Set(selected.lists);
  for (const index of selectedLists) {
    const list = archive.lists[index];
    if (!list) continue;
    for (const { item } of orderedListItems(list)) {
      const entry = ensure(item, true);
      entry.inLists = true;
    }
  }

  return Array.from(byKey.values());
}

/**
 * Watch date used to mark a title Completed: real diary/review watch dates
 * first, then watched.csv's date, then the ratings.csv log date.
 */
export function completionDateForFilm(film: LetterboxdFilmEntry): string | undefined {
  return (
    film.diaryDate ??
    film.reviewDate ??
    film.watchedDate ??
    film.ratingDate ??
    undefined
  );
}
