/**
 * Background runner for Letterboxd imports.
 *
 * The run lives in module state (not in the Settings component), so leaving
 * Settings while an import is in progress does not cancel it. `App.tsx`
 * renders a global progress toast from this store, completion/error messages
 * go through the app-wide toast host, and the Settings screen re-attaches to
 * the last result when it is mounted again.
 *
 * Local-first matching: when the import starts, the movie library is read
 * once and indexed. Each film is looked up there before any TMDB request; a
 * safe hit reuses the existing media item, so only titles that are not in the
 * library (or are ambiguous there) go through TMDB search, link verification
 * and custom-title creation.
 */

import { useSyncExternalStore } from "react";
import type { QueryClient } from "@tanstack/react-query";
import { api } from "@/lib/api";
import { showAppToast } from "@/components/ui/toast";
import {
  decideFilmMatch,
  tmdbLinkMatchesFilm,
  type FilmMatchReviewReason,
} from "@/lib/letterboxdMatch";
import {
  buildLocalLibraryIndex,
  findLocalFilmMatch,
  isBareLetterboxdCustomTitle,
  type LocalLibraryIndex,
} from "@/lib/letterboxdLocalMatch";
import {
  completionDateForFilm,
  datePrecisionOf,
  effectiveWatchDate,
  filmKey,
  filmPageFetchUrl,
  isShortFilmRuntime,
  LETTERBOXD_LIST_DESTINATIONS,
  letterboxdFallbackId,
  nextSortOrder,
  orderedListItems,
  type LetterboxdFilmEntry,
  type LetterboxdListDestination,
  type LetterboxdSelection,
} from "@/lib/letterboxdPlan";
import type {
  ParsedLetterboxdArchive,
  ParsedLetterboxdDiaryItem,
  ParsedLetterboxdReview,
} from "@/lib/letterboxdArchive";
import { buildImportedCustomTitle } from "@/lib/titleMetadata";
import { createTmdbGate, tmdbIntervalMs } from "@/lib/tmdbRateLimit";
import type {
  ImportCustomTitleInput,
  ImportDiaryEntryInput,
  ListMediaInput,
  TmdbSearchCandidate,
  Tier,
  UnlinkedDirector,
  UrlMetadata,
} from "@/types";

const IMPORT_CONCURRENCY = 6;

export interface TitleSectionResult {
  imported: number;
  skipped: number;
  failed: number;
  local: number;
}

export interface DiarySectionResult {
  inserted: number;
  updated: number;
  skipped: number;
  failed: number;
  local: number;
  titlesCompleted: number;
}

export interface RatingsSectionResult {
  applied: number;
  skipped: number;
  failed: number;
  local: number;
}

export interface ReviewsSectionResult {
  inserted: number;
  updated: number;
  skipped: number;
  failed: number;
  local: number;
  titlesCompleted: number;
}

export type ActiveListDestination = Exclude<LetterboxdListDestination, "skip">;

export interface ListImportResult {
  name: string;
  destination: ActiveListDestination;
  listId: number | null;
  targetListName?: string;
  itemsAdded: number;
  itemsSkipped: number;
  itemsFailed: number;
  localItems: number;
  error?: string;
}

export interface LetterboxdImportResult {
  filmsTotal: number;
  tmdbMatched: number;
  /** Films reused from the local library without any TMDB lookup. */
  localMatched: number;
  localTitles: string[];
  /** Custom titles flagged as ambiguous matches ("Needs review"). */
  needsReviewCount: number;
  /** Unmatched films left out because the import skipped unmatched films. */
  unmatchedSkipped: number;
  skippedTitles: string[];
  /** Short films (under 40 min) left out because "Skip short films" was on. */
  shortSkipped: number;
  shortTitles: string[];
  /** The sections that were selected for this run (kept for the result panel). */
  selection: LetterboxdSelection;
  watched: TitleSectionResult;
  watchlist: TitleSectionResult;
  diary: DiarySectionResult;
  ratings: RatingsSectionResult;
  reviews: ReviewsSectionResult;
  lists: ListImportResult[];
  errors: string[];
}

export interface FilmBaseInput {
  tmdbId: number | null;
  /** Existing media item to track (local-library hit or imported custom title). */
  mediaId: number | null;
  mediaType: "movie";
  title: string;
  year: number | null;
  /** Letterboxd film page link to store on the title (kept apart from watch_url). */
  letterboxdUrl: string | null;
}

/** Letterboxd page link for a selected film (film page preferred over diary entry). */
function filmLetterboxdUrl(film: LetterboxdFilmEntry): string | null {
  const url = film.letterboxdUrl ?? film.filmUri ?? null;
  return url && /^https?:\/\//i.test(url.trim()) ? url.trim() : null;
}

interface FilmMatchInfo {
  mediaId: number | null;
  isLocal: boolean;
  completedInThisRun: boolean;
  /** Null when the film was skipped because it didn't match anything. */
  base: FilmBaseInput | null;
}

/** A custom title that was saved because its TMDB match was ambiguous. */
export interface NeedsReviewItem {
  mediaId: number;
  filmKey: string;
  title: string;
  year: number | null;
  reason: FilmMatchReviewReason;
  candidates: TmdbSearchCandidate[];
}

export interface LetterboxdImportProgress {
  current: number;
  total: number;
  label: string;
}

export interface LetterboxdImportRequest {
  archive: ParsedLetterboxdArchive;
  selection: LetterboxdSelection;
  films: LetterboxdFilmEntry[];
  skipExisting: boolean;
  diaryMode: "skip" | "fill";
  /** What to do with films that match neither TMDB nor the local library. */
  unmatchedMode: "custom" | "skip";
  /** Leave films whose known runtime is under 40 minutes out completely. */
  skipShortFilms: boolean;
  targeted: boolean;
  targetListId: number | null;
  listDestinations: Record<number, LetterboxdListDestination>;
  /**
   * Mode for newly created lists, keyed by index into `archive.lists`.
   * Missing entries import as standard lists.
   */
  listModes?: Record<number, "standard" | "ranked">;
  existingTargets: Record<number, number | null>;
}

export interface LetterboxdImportRunnerState {
  running: boolean;
  progress: LetterboxdImportProgress | null;
  rateLimitNotice: string | null;
  result: LetterboxdImportResult | null;
  needsReview: NeedsReviewItem[];
  unlinkedDirectors: UnlinkedDirector[];
  importedMediaIds: number[];
  error: string | null;
}

// ---------------------------------------------------------------------------
// Module store
// ---------------------------------------------------------------------------

const EMPTY_RUN: Pick<
  LetterboxdImportRunnerState,
  "result" | "needsReview" | "unlinkedDirectors" | "importedMediaIds" | "error"
> = {
  result: null,
  needsReview: [],
  unlinkedDirectors: [],
  importedMediaIds: [],
  error: null,
};

let snapshot: LetterboxdImportRunnerState = {
  running: false,
  progress: null,
  rateLimitNotice: null,
  ...EMPTY_RUN,
};

const listeners = new Set<() => void>();

function setRunnerState(patch: Partial<LetterboxdImportRunnerState>) {
  snapshot = { ...snapshot, ...patch };
  for (const listener of listeners) listener();
}

function subscribeLetterboxdImport(listener: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

function getLetterboxdImportSnapshot() {
  return snapshot;
}

/** Subscribe a component to the background import (progress, result, review). */
export function useLetterboxdImportRunner(): LetterboxdImportRunnerState {
  return useSyncExternalStore(
    subscribeLetterboxdImport,
    getLetterboxdImportSnapshot,
    getLetterboxdImportSnapshot,
  );
}

/** Clear the previous run's result/review state (ignored while running). */
export function clearLetterboxdImportRun() {
  if (snapshot.running) return;
  setRunnerState({ progress: null, rateLimitNotice: null, ...EMPTY_RUN });
}

/** Drop one "Needs review" row after the user picked a match or kept the title. */
export function dismissNeedsReviewItem(mediaId: number) {
  setRunnerState({
    needsReview: snapshot.needsReview.filter((item) => item.mediaId !== mediaId),
  });
}

/** Replace the unlinked-directors list after a manual TMDB link. */
export function setUnlinkedDirectors(directors: UnlinkedDirector[]) {
  setRunnerState({ unlinkedDirectors: directors });
}

// ---------------------------------------------------------------------------
// Small helpers
// ---------------------------------------------------------------------------

async function runWithConcurrency<T>(
  items: T[],
  concurrency: number,
  worker: (item: T) => Promise<void>,
) {
  if (items.length === 0) return;
  let nextIndex = 0;
  const workerCount = Math.min(concurrency, items.length);
  const runners = Array.from({ length: workerCount }, async () => {
    while (true) {
      const currentIndex = nextIndex++;
      if (currentIndex >= items.length) break;
      await worker(items[currentIndex]);
    }
  });
  await Promise.all(runners);
}

function emptyTitleStats(): TitleSectionResult {
  return { imported: 0, skipped: 0, failed: 0, local: 0 };
}

function emptyDiaryStats(): DiarySectionResult {
  return {
    inserted: 0,
    updated: 0,
    skipped: 0,
    failed: 0,
    local: 0,
    titlesCompleted: 0,
  };
}

function emptyRatingsStats(): RatingsSectionResult {
  return { applied: 0, skipped: 0, failed: 0, local: 0 };
}

function emptyReviewsStats(): ReviewsSectionResult {
  return {
    inserted: 0,
    updated: 0,
    skipped: 0,
    failed: 0,
    local: 0,
    titlesCompleted: 0,
  };
}

export function errorMessage(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

export function filmLabel(film: { title: string; year?: number | null }): string {
  return film.year ? `${film.title} (${film.year})` : film.title;
}

export function listDestinationLabel(destination: ActiveListDestination): string {
  const option = LETTERBOXD_LIST_DESTINATIONS.find((d) => d.value === destination);
  return option?.label ?? destination;
}

/**
 * Saves a non-TMDB Letterboxd film as a local custom title. When the export
 * provides the film's Letterboxd link, the page is fetched for details,
 * credits and poster; the link itself is never used as "Where to watch".
 * Older local rows with a `letterboxd:` external id are upgraded in place.
 * `prefetched` supplies page metadata already read for link verification so
 * the page is not fetched twice (`metadata: null` means the fetch failed).
 */
async function importLocalFilmAsCustomTitle(
  film: LetterboxdFilmEntry,
  prefetched?: { metadata: UrlMetadata | null },
): Promise<FilmBaseInput> {
  // Any stored Letterboxd link works (film page or diary/review entry); the
  // backend resolves entry links to the public film page.
  const fetchUrl = filmPageFetchUrl(film);
  let fetched: UrlMetadata | null = null;
  if (prefetched) {
    fetched = prefetched.metadata;
  } else if (fetchUrl) {
    try {
      fetched = await api.fetchUrlMetadata(fetchUrl);
    } catch {
      // Fall back to the CSV title/year when the Letterboxd page can't be read.
    }
  }
  const { posterUrl, ...values } = buildImportedCustomTitle(
    { title: film.title, year: film.year ?? null },
    fetched,
    fetchUrl,
  );
  const letterboxdUrl = filmLetterboxdUrl(film);
  const input: ImportCustomTitleInput = {
    ...values,
    media_type: "movie",
    legacy_external_id: letterboxdFallbackId(film),
    letterboxd_url: letterboxdUrl,
  };
  const saved = await api.importCustomTitle(input);
  // Only apply the fetched poster when the details were actually written (a
  // new custom title or an upgraded legacy row), never over an existing one.
  if (saved.applied && posterUrl) {
    try {
      await api.setMediaPosterFromUrl(saved.media_id, posterUrl);
    } catch {
      // The custom title is saved; a failed poster download is not fatal.
    }
  }
  return {
    tmdbId: null,
    mediaId: saved.media_id,
    mediaType: "movie",
    title: input.title,
    year: input.year ?? null,
    letterboxdUrl,
  };
}

/**
 * Queries that show library contents. Invalidated when an import finishes and
 * after a manual match/director link, so every view picks up the new data.
 */
export async function invalidateLibraryQueries(queryClient: QueryClient) {
  await Promise.all([
    queryClient.invalidateQueries({ queryKey: ["media-list"] }),
    queryClient.invalidateQueries({ queryKey: ["media-detail"] }),
    queryClient.invalidateQueries({ queryKey: ["entries"] }),
    queryClient.invalidateQueries({ queryKey: ["diary"] }),
    queryClient.invalidateQueries({ queryKey: ["unified-diary"] }),
    queryClient.invalidateQueries({ queryKey: ["all-entries"] }),
    queryClient.invalidateQueries({ queryKey: ["media-entries"] }),
    queryClient.invalidateQueries({ queryKey: ["library-stats"] }),
    queryClient.invalidateQueries({ queryKey: ["diary-activity"] }),
    queryClient.invalidateQueries({ queryKey: ["filter-options"] }),
    queryClient.invalidateQueries({ queryKey: ["custom-lists"] }),
    queryClient.invalidateQueries({ queryKey: ["custom-list-detail"] }),
    queryClient.invalidateQueries({ queryKey: ["lists-for-media"] }),
    queryClient.invalidateQueries({ queryKey: ["person"] }),
    queryClient.invalidateQueries({ queryKey: ["local-people-search"] }),
    queryClient.invalidateQueries({ queryKey: ["director-avatars"] }),
  ]);
}

function emptyLocalIndex(): LocalLibraryIndex {
  return buildLocalLibraryIndex([]);
}

// ---------------------------------------------------------------------------
// Import run
// ---------------------------------------------------------------------------

/**
 * Run one Letterboxd import in the background. Returns immediately (the
 * promise resolves when the run finishes) and ignores a second start while
 * one is already running. Completion/failure is announced with the app-wide
 * toast, so it is visible on any screen.
 */
export async function startLetterboxdImport(
  request: LetterboxdImportRequest,
  queryClient: QueryClient,
): Promise<void> {
  if (snapshot.running) return;

  const {
    archive,
    selection,
    films,
    skipExisting,
    diaryMode,
    unmatchedMode,
    skipShortFilms,
    targeted,
    targetListId,
    listDestinations,
    listModes,
    existingTargets,
  } = request;

  const watched = emptyTitleStats();
  const watchlist = emptyTitleStats();
  const diary = emptyDiaryStats();
  const ratings = emptyRatingsStats();
  const reviews = emptyReviewsStats();
  const listResults: ListImportResult[] = [];
  const errors: string[] = [];
  const localTitles = new Set<string>();
  const skippedTitles: string[] = [];
  const shortTitles: string[] = [];
  const skippedFilmKeys = new Set<string>();
  let unmatchedSkipped = 0;
  let shortSkipped = 0;
  let tmdbMatched = 0;
  let localMatched = 0;

  const totalUnits =
    films.length +
    (selection.diary ? 1 : 0) +
    (selection.reviews ? 1 : 0) +
    selection.lists.length;
  const maxUnits = Math.max(totalUnits, 1);
  let completedUnits = 0;

  setRunnerState({
    running: true,
    progress: { current: 0, total: maxUnits, label: "Checking your library..." },
    rateLimitNotice: null,
    result: null,
    needsReview: [],
    unlinkedDirectors: [],
    importedMediaIds: [],
    error: null,
  });

  const selectedFilmKeys = new Set(films.map((f) => f.key));
  const diaryByFilm = new Map<string, ParsedLetterboxdDiaryItem[]>();
  if (selection.diary) {
    for (const row of archive.diary) {
      const key = filmKey(row);
      if (!selectedFilmKeys.has(key)) continue;
      const bucket = diaryByFilm.get(key) ?? [];
      bucket.push(row);
      diaryByFilm.set(key, bucket);
    }
  }
  const reviewsByFilm = new Map<string, ParsedLetterboxdReview[]>();
  if (selection.reviews) {
    for (const row of archive.reviews) {
      const key = filmKey(row);
      if (!selectedFilmKeys.has(key)) continue;
      const bucket = reviewsByFilm.get(key) ?? [];
      bucket.push(row);
      reviewsByFilm.set(key, bucket);
    }
  }

  const diaryInputs: ImportDiaryEntryInput[] = [];
  const reviewInputs: ImportDiaryEntryInput[] = [];
  const filmResults = new Map<string, FilmMatchInfo>();
  const reviewByKey = new Map<
    string,
    { reason: FilmMatchReviewReason; candidates: TmdbSearchCandidate[] }
  >();
  const reviewItems: NeedsReviewItem[] = [];

  /**
   * Leave a film out of the import completely (no custom movie, no tracking,
   * diary, review or list entry) and remember it for the result panel.
   */
  const skipFilm = (film: LetterboxdFilmEntry, kind: "short" | "unmatched") => {
    if (kind === "short") {
      shortSkipped += 1;
      shortTitles.push(filmLabel(film));
    } else {
      unmatchedSkipped += 1;
      skippedTitles.push(filmLabel(film));
    }
    skippedFilmKeys.add(film.key);
    filmResults.set(film.key, {
      mediaId: null,
      isLocal: false,
      completedInThisRun: false,
      base: null,
    });
  };

  const bump = (label: string) => {
    completedUnits += 1;
    setRunnerState({
      progress: {
        current: Math.min(completedUnits, maxUnits),
        total: maxUnits,
        label,
      },
    });
  };

  const failedForFilm = (film: LetterboxdFilmEntry) => {
    if (film.inWatched) watched.failed += 1;
    if (film.inDiary) diary.failed += 1;
    if (film.inWatchlist) watchlist.failed += 1;
    if (film.inRatings) ratings.failed += 1;
    if (film.inReviews) reviews.failed += 1;
  };

  // Per-target snapshot so several Letterboxd lists can append to the same
  // existing list in one run without reusing sort orders or duplicating rows.
  const targetSnapshots = new Map<
    number,
    { name: string; existingMediaIds: Set<number>; sortOrders: number[] }
  >();
  const ensureTargetSnapshot = async (targetId: number) => {
    const cached = targetSnapshots.get(targetId);
    if (cached) return cached;
    const detail = await api.getCustomListDetail(targetId);
    const snapshot = {
      name: detail.list.name,
      existingMediaIds: new Set(detail.items.map((i) => i.media_item_id)),
      sortOrders: detail.items.map((i) => i.sort_order),
    };
    targetSnapshots.set(targetId, snapshot);
    return snapshot;
  };

  try {
    // Local-first lookup index: one read of the movie library up front. If it
    // fails, every film falls through to the TMDB flow as before.
    let localIndex = emptyLocalIndex();
    try {
      // Include untracked reference rows so a list/diary-only title still
      // matches its existing row instead of creating a duplicate.
      localIndex = buildLocalLibraryIndex(
        await api.listMedia({ include_untracked: true }),
      );
    } catch {
      localIndex = emptyLocalIndex();
    }

    // All TMDB lookups during the import go through one paced gate so a large
    // import stays under the proxy's limits (60 requests / 10s, 120 cache
    // misses / min). When a rate limit still happens, every worker pauses for
    // the Retry-After delay and the request is retried instead of failing the
    // film. A personal TMDB API key in Settings bypasses the proxy quota.
    let hasOwnTmdbKey = false;
    try {
      const settings = await api.getSettings();
      hasOwnTmdbKey = Boolean(
        settings.use_custom_tmdb_key && settings.tmdb_api_key.trim(),
      );
    } catch {
      // Assume the shared proxy and keep the conservative pacing.
    }
    const tmdbGate = createTmdbGate({
      minIntervalMs: tmdbIntervalMs(hasOwnTmdbKey),
      onRateLimit: ({ retryAfterSeconds }) => {
        setRunnerState({
          rateLimitNotice: hasOwnTmdbKey
            ? `TMDB asked us to slow down — pausing ${retryAfterSeconds}s, then continuing.`
            : `TMDB proxy limit reached — pausing ${retryAfterSeconds}s, then continuing. Add your own TMDB API key in Settings to import without this wait.`,
        });
      },
    });
    const runGated = async <T,>(task: () => Promise<T>): Promise<T> => {
      const value = await tmdbGate.run(task);
      // Keep the notice while another worker's request has us paused again.
      if (!tmdbGate.snapshot().rateLimited) setRunnerState({ rateLimitNotice: null });
      return value;
    };
    const searchTmdb = (film: LetterboxdFilmEntry) =>
      runGated(() => api.searchTmdb(film.title, "movie", film.year ?? null));
    // Importing a TMDB-matched title also fetches its details (one more TMDB
    // request), so those imports share the gate too. Local-library hits and
    // custom titles never hit TMDB, so they are not paced.
    const importTracked = (
      params: Parameters<typeof api.importTrackerItem>[0],
    ): Promise<[number, boolean]> =>
      params.tmdbId != null
        ? runGated(() => api.importTrackerItem(params))
        : api.importTrackerItem(params);

    await runWithConcurrency(films, IMPORT_CONCURRENCY, async (film) => {
      try {
        // Local library first: if this film is already in the library, reuse
        // that item and skip the TMDB search/verification entirely. Only
        // films that are missing (or ambiguous locally) go through TMDB.
        const local = findLocalFilmMatch(localIndex, film);
        let base: FilmBaseInput;
        let isLocal = false;

        if (local.kind === "match") {
          const item = local.item;
          if (skipShortFilms && isShortFilmRuntime(item.runtime)) {
            skipFilm(film, "short");
            return;
          }
          localMatched += 1;
          const filmExternalId = letterboxdFallbackId(film).trim().toLowerCase();
          const itemExternalId = item.external_id?.trim().toLowerCase() ?? "";
          const isLegacyLetterboxdRow =
            local.matchedBy === "external-id" &&
            item.tmdb_id == null &&
            itemExternalId === filmExternalId &&
            itemExternalId.startsWith("letterboxd:");
          // A bare custom title from an earlier Letterboxd import (e.g. a
          // diary-only import that saved the CSV title/year without fetching
          // the page) is refreshed in place from its Letterboxd link.
          const isBareLetterboxdRow = isBareLetterboxdCustomTitle(item);
          if (isLegacyLetterboxdRow || isBareLetterboxdRow) {
            base = await importLocalFilmAsCustomTitle(film);
          } else {
            base = {
              tmdbId: null,
              mediaId: item.id,
              mediaType: "movie",
              title: item.title || film.title,
              year: item.year ?? film.year ?? null,
              letterboxdUrl: filmLetterboxdUrl(film),
            };
          }
        } else {
          let candidates: TmdbSearchCandidate[];
          try {
            candidates = await searchTmdb(film);
          } catch (err) {
            errors.push(`${filmLabel(film)}: TMDB search failed - ${errorMessage(err)}`);
            failedForFilm(film);
            return;
          }
          // Only a certain match is linked automatically: a unique same-title
          // TMDB result in the film's year, or a unique one within a couple of
          // years when TMDB has nothing from that year. Anything else first
          // checks the TMDB id linked from the Letterboxd page (verified
          // against the film's title and release year) and otherwise stays a
          // custom title.
          const decision = decideFilmMatch(candidates, {
            title: film.title,
            year: film.year ?? null,
          });
          isLocal = decision.kind !== "match";
          let linkedMatch: {
            tmdbId: number;
            title: string;
            year: number | null;
            runtime: number | null;
          } | null = null;
          let pageMetadata: UrlMetadata | null = null;
          let pageFetched = false;
          const pageUrl = filmPageFetchUrl(film);
          if (decision.kind !== "match" && pageUrl) {
            pageFetched = true;
            try {
              pageMetadata = await api.fetchUrlMetadata(pageUrl);
            } catch {
              pageMetadata = null;
            }
            const linkedId = pageMetadata?.tmdb_id ?? null;
            if (linkedId != null) {
              try {
                // Verifying the linked id costs one TMDB request; it goes
                // through the same gate as search and import.
                const detail = await runGated(() =>
                  api.getTmdbTitleDetail(linkedId, "movie"),
                );
                if (
                  tmdbLinkMatchesFilm(detail, {
                    title: film.title,
                    year: film.year ?? null,
                  })
                ) {
                  linkedMatch = {
                    tmdbId: linkedId,
                    title: detail.title,
                    year: detail.year ?? null,
                    runtime: detail.runtime ?? null,
                  };
                }
              } catch {
                // The linked TMDB id doesn't resolve (or TMDB is unreachable):
                // fall back to a custom title rather than guessing a match.
              }
            }
          }
          if (skipShortFilms) {
            // Runtime comes from the verified TMDB detail, the TMDB detail of
            // an automatic search match, or the Letterboxd page fetched above
            // for unmatched/ambiguous films. Unknown runtimes keep the film.
            let runtime: number | null = null;
            if (decision.kind === "match") {
              try {
                const detail = await runGated(() =>
                  api.getTmdbTitleDetail(decision.match.tmdb_id, "movie"),
                );
                runtime = detail.runtime ?? null;
              } catch {
                runtime = null;
              }
            } else if (linkedMatch) {
              runtime = linkedMatch.runtime;
            } else {
              runtime = pageMetadata?.runtime ?? null;
            }
            if (isShortFilmRuntime(runtime)) {
              skipFilm(film, "short");
              return;
            }
          }
          if (decision.kind === "match") {
            const match = decision.match;
            tmdbMatched += 1;
            base = {
              tmdbId: match.tmdb_id,
              mediaId: null,
              mediaType: "movie",
              title: match.title || film.title,
              year: match.year ?? film.year ?? null,
              letterboxdUrl: filmLetterboxdUrl(film),
            };
          } else if (linkedMatch) {
            tmdbMatched += 1;
            base = {
              tmdbId: linkedMatch.tmdbId,
              mediaId: null,
              mediaType: "movie",
              title: linkedMatch.title || film.title,
              year: linkedMatch.year ?? film.year ?? null,
              letterboxdUrl: filmLetterboxdUrl(film),
            };
          } else if (unmatchedMode === "skip") {
            // Leave unmatched films (TV shows, shorts, …) out completely: no
            // custom movie, no tracking, diary, review or list entry.
            skipFilm(film, "unmatched");
            return;
          } else {
            localTitles.add(filmLabel(film));
            if (film.inWatched) watched.local += 1;
            if (film.inDiary) diary.local += 1;
            if (film.inWatchlist) watchlist.local += 1;
            if (film.inRatings) ratings.local += 1;
            if (film.inReviews) reviews.local += 1;
            // Save unmatched films as custom titles before tracking them.
            base = await importLocalFilmAsCustomTitle(
              film,
              pageFetched ? { metadata: pageMetadata } : undefined,
            );
            if (decision.kind === "review") {
              reviewByKey.set(film.key, {
                reason: decision.reason,
                candidates: decision.candidates,
              });
            }
          }
        }

        let mediaId: number | null = null;
        let completedInThisRun = false;

        // Watched, diary, ratings and reviews all imply a completed title.
        if (film.inWatched || film.inDiary || film.inRatings || film.inReviews) {
          const completedAt = completionDateForFilm(film) ?? null;
          const tier: Tier | null = film.inRatings ? film.ratingTier ?? null : null;
          try {
            const [id, didUpdate] = await importTracked({
              ...base,
              status: "completed",
              wantToWatch: false,
              plannedPriority: null,
              tier,
              completedAt,
              skipExisting,
            });
            mediaId = id;
            completedInThisRun = true;
            if (film.inWatched) {
              if (didUpdate) watched.imported += 1;
              else watched.skipped += 1;
            } else if (film.inDiary && didUpdate) {
              diary.titlesCompleted += 1;
            }
            if (film.inRatings) {
              if (didUpdate && tier) ratings.applied += 1;
              else ratings.skipped += 1;
            }
            if (film.inReviews && didUpdate && !film.inWatched && !film.inDiary) {
              reviews.titlesCompleted += 1;
            }
          } catch (err) {
            errors.push(`${filmLabel(film)}: ${errorMessage(err)}`);
            if (film.inWatched) watched.failed += 1;
            if (film.inDiary) diary.failed += 1;
            if (film.inRatings) ratings.failed += 1;
            if (film.inReviews) reviews.failed += 1;
          }
        }

        if (
          film.inWatchlist &&
          mediaId === null &&
          !completedInThisRun
        ) {
          // A film completed by watched/diary/ratings/reviews above is never
          // put back on Want to Watch; otherwise existing completed titles
          // are guarded in the backend too.
          try {
            const [id, didUpdate] = await importTracked({
              ...base,
              status: null,
              wantToWatch: true,
              plannedPriority: "normal",
              tier: null,
              completedAt: null,
              skipExisting,
            });
            mediaId = id;
            if (didUpdate) watchlist.imported += 1;
            else watchlist.skipped += 1;
          } catch (err) {
            errors.push(`${filmLabel(film)}: ${errorMessage(err)}`);
            watchlist.failed += 1;
          }
        } else if (film.inWatchlist && completedInThisRun) {
          watchlist.skipped += 1;
        }

        // List-only films still need a library title so they can be added to
        // the new list (or tracked by a list destination). This creates the
        // media item without changing status/want-to-watch/tier.
        if (mediaId === null && !completedInThisRun && film.inLists) {
          try {
            const [id] = await importTracked({
              ...base,
              status: null,
              wantToWatch: null,
              plannedPriority: null,
              tier: null,
              completedAt: null,
              skipExisting: true,
            });
            mediaId = id;
          } catch (err) {
            errors.push(`${filmLabel(film)}: ${errorMessage(err)}`);
          }
        }

        filmResults.set(film.key, {
          mediaId,
          isLocal,
          completedInThisRun,
          base,
        });

        const ambiguous = reviewByKey.get(film.key);
        if (ambiguous && base.mediaId != null) {
          reviewItems.push({
            mediaId: base.mediaId,
            filmKey: film.key,
            title: base.title,
            year: base.year,
            reason: ambiguous.reason,
            candidates: ambiguous.candidates,
          });
        }

        if (mediaId !== null && film.inDiary) {
          const rows = diaryByFilm.get(film.key) ?? [];
          for (const row of rows) {
            const date = effectiveWatchDate(row) ?? null;
            diaryInputs.push({
              media_item_id: mediaId,
              logged_date: date,
              date_precision: datePrecisionOf(date),
              is_rewatch: row.isRewatch,
              tier: row.tier ?? null,
              body: null,
              is_review: false,
              has_spoilers: false,
              tags: row.tags,
            });
          }
        }

        if (mediaId !== null && film.inReviews) {
          const rows = reviewsByFilm.get(film.key) ?? [];
          for (const row of rows) {
            const date = effectiveWatchDate(row) ?? null;
            const body = row.body.trim().length > 0 ? row.body : null;
            reviewInputs.push({
              media_item_id: mediaId,
              logged_date: date,
              date_precision: datePrecisionOf(date),
              is_rewatch: row.isRewatch,
              tier: row.tier ?? null,
              body,
              is_review: body !== null,
              has_spoilers: false,
              tags: row.tags,
            });
          }
        }
      } catch (err) {
        errors.push(`${filmLabel(film)}: ${errorMessage(err)}`);
        failedForFilm(film);
      } finally {
        bump(filmLabel(film));
      }
    });

    if (selection.diary) {
      setRunnerState({
        progress: {
          current: Math.min(completedUnits, maxUnits),
          total: maxUnits,
          label: "Saving diary entries...",
        },
      });
      try {
        if (diaryInputs.length > 0) {
          // `diaryMode` still applies to local-library hits: "skip" leaves
          // existing film+date rows alone, "fill" fills only blank fields.
          const diaryResult = await api.importDiaryEntries(diaryInputs, diaryMode);
          diary.inserted += diaryResult.inserted;
          diary.updated += diaryResult.updated;
          diary.skipped += diaryResult.skipped;
        }
      } catch (err) {
        const msg = errorMessage(err);
        errors.push(`Diary entries: ${msg}`);
        diary.failed += diaryInputs.length;
      }
      bump("Diary entries");
    }

    if (selection.reviews) {
      setRunnerState({
        progress: {
          current: Math.min(completedUnits, maxUnits),
          total: maxUnits,
          label: "Merging reviews...",
        },
      });
      try {
        if (reviewInputs.length > 0) {
          // Reviews always merge into the matching film + watch date entry
          // and only fill missing fields.
          const reviewResult = await api.importDiaryEntries(reviewInputs, "fill");
          reviews.inserted += reviewResult.inserted;
          reviews.updated += reviewResult.updated;
          reviews.skipped += reviewResult.skipped;
        }
      } catch (err) {
        const msg = errorMessage(err);
        errors.push(`Reviews: ${msg}`);
        reviews.failed += reviewInputs.length;
      }
      bump("Reviews");
    }

    for (const index of selection.lists) {
      const list = archive.lists[index];
      if (!list) continue;
      const rawDestination = targeted
        ? "existing"
        : listDestinations[index] ?? "import";
      const destination: ActiveListDestination =
        rawDestination === "skip" ? "import" : rawDestination;
      setRunnerState({
        progress: {
          current: Math.min(completedUnits, maxUnits),
          total: maxUnits,
          label: `List: ${list.name}`,
        },
      });
      const listResult: ListImportResult = {
        name: list.name,
        destination,
        listId: null,
        itemsAdded: 0,
        itemsSkipped: 0,
        itemsFailed: 0,
        localItems: 0,
      };
      const ordered = orderedListItems(list);

      try {
        if (destination === "import") {
          const created = await api.createCustomList({
            name: list.name,
            description: list.description ?? null,
            tags: list.tags,
            listMode:
              listModes?.[index] === "ranked" ? "ranked" : "standard",
            listType: "media",
          });
          listResult.listId = created.id;

          const items: ListMediaInput[] = [];
          for (const { item, sortOrder } of ordered) {
            const info = filmResults.get(filmKey(item));
            if (!info || info.mediaId === null) {
              if (info && skippedFilmKeys.has(filmKey(item))) {
                listResult.itemsSkipped += 1;
              } else {
                listResult.itemsFailed += 1;
              }
              continue;
            }
            if (info.isLocal) listResult.localItems += 1;
            items.push({
              media_item_id: info.mediaId,
              notes: item.notes ?? null,
              sort_order: sortOrder,
            });
          }
          if (items.length > 0) {
            const inserted = await api.addItemsToList(created.id, items);
            listResult.itemsAdded = inserted;
            listResult.itemsSkipped = items.length - inserted;
          }
        } else if (destination === "existing") {
          const targetId = targeted
            ? targetListId
            : existingTargets[index] ?? null;
          if (targetId == null) {
            throw new Error("Choose a list to add to.");
          }
          const targetSnapshot = await ensureTargetSnapshot(targetId);
          listResult.listId = targetId;
          listResult.targetListName = targetSnapshot.name;

          const items: ListMediaInput[] = [];
          for (const { item } of ordered) {
            const info = filmResults.get(filmKey(item));
            if (!info || info.mediaId === null) {
              if (info && skippedFilmKeys.has(filmKey(item))) {
                listResult.itemsSkipped += 1;
              } else {
                listResult.itemsFailed += 1;
              }
              continue;
            }
            if (targetSnapshot.existingMediaIds.has(info.mediaId)) {
              // Already in the target list: skip and leave that row untouched.
              listResult.itemsSkipped += 1;
              continue;
            }
            const sortOrder = nextSortOrder(targetSnapshot.sortOrders);
            targetSnapshot.sortOrders.push(sortOrder);
            targetSnapshot.existingMediaIds.add(info.mediaId);
            if (info.isLocal) listResult.localItems += 1;
            items.push({
              media_item_id: info.mediaId,
              notes: item.notes ?? null,
              sort_order: sortOrder,
            });
          }
          if (items.length > 0) {
            const inserted = await api.addItemsToList(targetId, items);
            listResult.itemsAdded = inserted;
            listResult.itemsSkipped += items.length - inserted;
          }
        } else {
          // Want to Watch / Completed destinations track each list film.
          for (const { item } of ordered) {
            const info = filmResults.get(filmKey(item));
            if (!info || !info.base) {
              if (info && skippedFilmKeys.has(filmKey(item))) {
                listResult.itemsSkipped += 1;
              } else {
                listResult.itemsFailed += 1;
              }
              continue;
            }
            if (info.isLocal) listResult.localItems += 1;
            if (info.completedInThisRun) {
              // Already watched/completed in this run: leave it Completed.
              listResult.itemsSkipped += 1;
              continue;
            }
            try {
              const [, didUpdate] = await importTracked(
                destination === "want_to_watch"
                  ? {
                      ...info.base,
                      status: null,
                      wantToWatch: true,
                      plannedPriority: "normal",
                      tier: null,
                      completedAt: null,
                      skipExisting,
                    }
                  : {
                      ...info.base,
                      status: "completed",
                      wantToWatch: false,
                      plannedPriority: null,
                      tier: null,
                      completedAt: null,
                      skipExisting,
                    },
              );
              if (didUpdate) listResult.itemsAdded += 1;
              else listResult.itemsSkipped += 1;
            } catch (err) {
              listResult.itemsFailed += 1;
              errors.push(
                `${filmLabel({ title: item.title, year: item.year })}: ${errorMessage(err)}`,
              );
            }
          }
        }
      } catch (err) {
        listResult.error = errorMessage(err);
        errors.push(`List "${list.name}": ${listResult.error}`);
      }

      listResults.push(listResult);
      bump(`List: ${list.name}`);
    }

    const localList = Array.from(localTitles);
    const reviewList = [...reviewItems].sort((a, b) =>
      a.title.localeCompare(b.title, undefined, { sensitivity: "base" }),
    );
    // Offer manual linking for directors/creators on the titles this run
    // touched. Nothing is linked automatically; a failure here is harmless.
    const importedIds = Array.from(
      new Set(
        Array.from(filmResults.values())
          .map((info) => info.mediaId)
          .filter((id): id is number => id != null),
      ),
    );
    let directors: UnlinkedDirector[] = [];
    if (importedIds.length > 0) {
      try {
        directors = await api.listUnlinkedDirectors(importedIds);
      } catch {
        directors = [];
      }
    }
    const nextResult: LetterboxdImportResult = {
      filmsTotal: films.length,
      tmdbMatched,
      localMatched,
      localTitles: localList,
      needsReviewCount: reviewList.length,
      unmatchedSkipped,
      skippedTitles: [...skippedTitles].sort((a, b) =>
        a.localeCompare(b, undefined, { sensitivity: "base" }),
      ),
      shortSkipped,
      shortTitles: [...shortTitles].sort((a, b) =>
        a.localeCompare(b, undefined, { sensitivity: "base" }),
      ),
      selection: { ...selection, lists: [...selection.lists] },
      watched,
      watchlist,
      diary,
      ratings,
      reviews,
      lists: listResults,
      errors: errors.slice(0, 15),
    };
    setRunnerState({
      needsReview: reviewList,
      unlinkedDirectors: directors,
      importedMediaIds: importedIds,
      result: nextResult,
    });

    await invalidateLibraryQueries(queryClient);

    const parts: string[] = [];
    if (selection.watched) {
      parts.push(`${watched.imported} watched imported`);
    }
    if (selection.diary) {
      parts.push(`${diary.inserted} diary entries added`);
    }
    if (selection.watchlist) {
      parts.push(`${watchlist.imported} watchlist imported`);
    }
    if (selection.ratings) {
      parts.push(`${ratings.applied} ratings applied`);
    }
    if (selection.reviews) {
      parts.push(`${reviews.inserted + reviews.updated} reviews imported`);
    }
    if (selection.lists.length > 0) {
      const createdLists = listResults.filter(
        (l) => l.destination === "import" && l.listId !== null,
      ).length;
      if (createdLists > 0) {
        parts.push(`${createdLists} list${createdLists === 1 ? "" : "s"} created`);
      }
      const listItems = listResults.reduce((sum, l) => sum + l.itemsAdded, 0);
      const addedToExisting = listResults.some(
        (l) => l.destination === "existing",
      );
      if (listItems > 0) {
        parts.push(
          addedToExisting
            ? `${listItems} list item${listItems === 1 ? "" : "s"} added to lists`
            : `${listItems} list items imported`,
        );
      }
    }
    const librarySuffix =
      localMatched > 0 ? ` · ${localMatched} matched from your library` : "";
    const localSuffix =
      localList.length > 0
        ? ` · ${localList.length} saved as custom movie${localList.length === 1 ? "" : "s"}${
            reviewList.length > 0
              ? ` (${reviewList.length} need${reviewList.length === 1 ? "s" : ""} review)`
              : ""
          }`
        : "";
    const skippedSuffix =
      unmatchedSkipped > 0
        ? ` · ${unmatchedSkipped} skipped (no match)`
        : "";
    const shortSuffix =
      shortSkipped > 0
        ? ` · ${shortSkipped} short film${shortSkipped === 1 ? "" : "s"} skipped`
        : "";
    showAppToast({
      message: `Letterboxd import finished: ${parts.join(", ") || "nothing imported"}${librarySuffix}${localSuffix}${skippedSuffix}${shortSuffix}`,
      variant: "success",
      durationMs: 8000,
    });
  } catch (err) {
    const msg = errorMessage(err);
    setRunnerState({ error: `Import error: ${msg}` });
    showAppToast({
      message: `Import failed: ${msg}`,
      variant: "error",
      durationMs: 10000,
    });
  } finally {
    setRunnerState({ running: false, progress: null, rateLimitNotice: null });
  }
}
