import { useMemo, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { open as openDialog } from "@tauri-apps/plugin-dialog";
import {
  AlertCircle,
  CheckCircle2,
  Download,
  Loader2,
  Upload,
} from "lucide-react";
import { api } from "@/lib/api";
import { Button } from "@/components/ui/button";
import { Select } from "@/components/ui/select";
import {
  parseLetterboxdArchive,
  type ParsedLetterboxdArchive,
  type ParsedLetterboxdDiaryItem,
  type ParsedLetterboxdReview,
} from "@/lib/letterboxdArchive";
import {
  buildLetterboxdImportPlan,
  collectSelectedFilms,
  completionDateForFilm,
  datePrecisionOf,
  effectiveWatchDate,
  filmKey,
  LETTERBOXD_LIST_DESTINATIONS,
  letterboxdFallbackId,
  listIsRanked,
  orderedListItems,
  type LetterboxdFilmEntry,
  type LetterboxdImportPlan,
  type LetterboxdListDestination,
  type LetterboxdSelection,
} from "@/lib/letterboxdPlan";
import type {
  ImportDiaryEntryInput,
  ListMediaInput,
  TmdbSearchCandidate,
  Tier,
} from "@/types";

const IMPORT_CONCURRENCY = 6;

interface LetterboxdImportPlanProps {
  onNotify?: (msg: string) => void;
  /** Lets the parent disable platform switching while an import is running. */
  onRunningChange?: (running: boolean) => void;
}

interface TitleSectionResult {
  imported: number;
  skipped: number;
  failed: number;
  local: number;
}

interface DiarySectionResult {
  inserted: number;
  updated: number;
  skipped: number;
  failed: number;
  local: number;
  titlesCompleted: number;
}

interface RatingsSectionResult {
  applied: number;
  skipped: number;
  failed: number;
  local: number;
}

interface ReviewsSectionResult {
  inserted: number;
  updated: number;
  skipped: number;
  failed: number;
  local: number;
  titlesCompleted: number;
}

type ActiveListDestination = Exclude<LetterboxdListDestination, "skip">;

interface ListImportResult {
  name: string;
  destination: ActiveListDestination;
  listId: number | null;
  itemsAdded: number;
  itemsSkipped: number;
  itemsFailed: number;
  localItems: number;
  error?: string;
}

interface LetterboxdImportResult {
  filmsTotal: number;
  tmdbMatched: number;
  localTitles: string[];
  watched: TitleSectionResult;
  watchlist: TitleSectionResult;
  diary: DiarySectionResult;
  ratings: RatingsSectionResult;
  reviews: ReviewsSectionResult;
  lists: ListImportResult[];
  errors: string[];
}

interface FilmBaseInput {
  tmdbId: number | null;
  externalId: string | null;
  mediaType: "movie";
  title: string;
  year: number | null;
}

interface FilmMatchInfo {
  mediaId: number | null;
  isLocal: boolean;
  completedInThisRun: boolean;
  base: FilmBaseInput;
}

function pickBestTmdbMatch(
  candidates: TmdbSearchCandidate[],
  year?: number,
): TmdbSearchCandidate | null {
  if (candidates.length === 0) return null;
  if (year) {
    const exact = candidates.find((c) => c.year === year);
    if (exact) return exact;
    const close = candidates.find(
      (c) => c.year !== null && Math.abs(c.year - year) <= 1,
    );
    if (close) return close;
  }
  return candidates[0];
}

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

function errorMessage(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

function filmLabel(film: { title: string; year?: number | null }): string {
  return film.year ? `${film.title} (${film.year})` : film.title;
}

function listDestinationLabel(destination: ActiveListDestination): string {
  const option = LETTERBOXD_LIST_DESTINATIONS.find((d) => d.value === destination);
  return option?.label ?? destination;
}

export function LetterboxdImportPlan({
  onNotify,
  onRunningChange,
}: LetterboxdImportPlanProps) {
  const queryClient = useQueryClient();

  const [sourceName, setSourceName] = useState("");
  const [archive, setArchive] = useState<ParsedLetterboxdArchive | null>(null);
  const [plan, setPlan] = useState<LetterboxdImportPlan | null>(null);
  const [checked, setChecked] = useState<Record<string, boolean>>({});
  const [listDestinations, setListDestinations] = useState<
    Record<number, LetterboxdListDestination>
  >({});
  const [skipExisting, setSkipExisting] = useState(true);
  const [diaryMode, setDiaryMode] = useState<"skip" | "fill">("skip");

  const [loading, setLoading] = useState(false);
  const [importing, setImporting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [progress, setProgress] = useState<{
    current: number;
    total: number;
    label: string;
  } | null>(null);
  const [result, setResult] = useState<LetterboxdImportResult | null>(null);

  const selection: LetterboxdSelection = useMemo(() => {
    const listIndexes: number[] = [];
    if (archive) {
      archive.lists.forEach((_, index) => {
        const isChecked = Boolean(checked[`list:${index}`]);
        const destination = listDestinations[index] ?? "import";
        if (isChecked && destination !== "skip") listIndexes.push(index);
      });
    }
    return {
      watched: Boolean(checked["watched"]),
      diary: Boolean(checked["diary"]),
      watchlist: Boolean(checked["watchlist"]),
      ratings: Boolean(checked["ratings"]),
      reviews: Boolean(checked["reviews"]),
      lists: listIndexes,
    };
  }, [archive, checked, listDestinations]);

  const selectedFilms = useMemo(() => {
    if (!archive) return [] as LetterboxdFilmEntry[];
    const anySelected =
      selection.watched ||
      selection.diary ||
      selection.watchlist ||
      selection.ratings ||
      selection.reviews ||
      selection.lists.length > 0;
    if (!anySelected) return [] as LetterboxdFilmEntry[];
    return collectSelectedFilms(archive, selection);
  }, [archive, selection]);

  const hasAnythingSelected =
    selection.watched ||
    selection.diary ||
    selection.watchlist ||
    selection.ratings ||
    selection.reviews ||
    selection.lists.length > 0;

  const loadExport = async (path: string) => {
    setLoading(true);
    setError(null);
    setResult(null);
    setArchive(null);
    setPlan(null);
    setSourceName("");
    setChecked({});
    setListDestinations({});
    try {
      const read = await api.readLetterboxdExport(path);
      const nextArchive = parseLetterboxdArchive(read.files, read.ignored);
      const nextPlan = buildLetterboxdImportPlan(nextArchive);
      const initialChecked: Record<string, boolean> = {};
      for (const section of nextPlan.sections) {
        initialChecked[section.id] = section.enabled && section.defaultChecked;
      }
      setSourceName(
        read.source_name || path.split(/[\\/]/).pop() || "Letterboxd export",
      );
      setArchive(nextArchive);
      setPlan(nextPlan);
      setChecked(initialChecked);
      if (Object.keys(read.files).length === 0) {
        setError("No Letterboxd CSV files were found in this export.");
      }
    } catch (err) {
      setError(`Could not read export: ${errorMessage(err)}`);
    } finally {
      setLoading(false);
    }
  };

  const handleChooseFile = async () => {
    if (importing || loading) return;
    setError(null);
    try {
      const picked = await openDialog({
        multiple: false,
        directory: false,
        title: "Choose a Letterboxd export",
        filters: [{ name: "Letterboxd export", extensions: ["zip", "csv"] }],
      });
      if (typeof picked !== "string" || !picked) return;
      await loadExport(picked);
    } catch (err) {
      setError(`Could not open file picker: ${errorMessage(err)}`);
    }
  };

  const toggleSection = (sectionId: string, enabled: boolean) => {
    if (importing || !enabled) return;
    setChecked((prev) => ({ ...prev, [sectionId]: !prev[sectionId] }));
  };

  const setListDestination = (
    index: number,
    destination: LetterboxdListDestination,
  ) => {
    if (importing) return;
    setListDestinations((prev) => ({ ...prev, [index]: destination }));
  };

  const handleRunImport = async () => {
    if (importing || !archive || !plan) return;
    if (!hasAnythingSelected || selectedFilms.length === 0) return;

    setImporting(true);
    onRunningChange?.(true);
    setResult(null);
    setError(null);

    const watched = emptyTitleStats();
    const watchlist = emptyTitleStats();
    const diary = emptyDiaryStats();
    const ratings = emptyRatingsStats();
    const reviews = emptyReviewsStats();
    const listResults: ListImportResult[] = [];
    const errors: string[] = [];
    const localTitles = new Set<string>();
    let tmdbMatched = 0;

    const films = selectedFilms;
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

    const totalUnits =
      films.length +
      (selection.diary ? 1 : 0) +
      (selection.reviews ? 1 : 0) +
      selection.lists.length;
    let completedUnits = 0;
    setProgress({ current: 0, total: Math.max(totalUnits, 1), label: "Matching films..." });

    const bump = (label: string) => {
      completedUnits += 1;
      setProgress({
        current: Math.min(completedUnits, Math.max(totalUnits, 1)),
        total: Math.max(totalUnits, 1),
        label,
      });
    };

    const failedForFilm = (film: LetterboxdFilmEntry) => {
      if (film.inWatched) watched.failed += 1;
      if (film.inDiary) diary.failed += 1;
      if (film.inWatchlist) watchlist.failed += 1;
      if (film.inRatings) ratings.failed += 1;
      if (film.inReviews) reviews.failed += 1;
    };

    try {
      await runWithConcurrency(films, IMPORT_CONCURRENCY, async (film) => {
        try {
          let candidates: TmdbSearchCandidate[];
          try {
            candidates = await api.searchTmdb(
              film.title,
              "movie",
              film.year ?? null,
            );
          } catch (err) {
            errors.push(`${filmLabel(film)}: TMDB search failed — ${errorMessage(err)}`);
            failedForFilm(film);
            return;
          }
          const match = pickBestTmdbMatch(candidates, film.year);
          const isLocal = !match;
          if (match) tmdbMatched += 1;
          if (isLocal) {
            localTitles.add(filmLabel(film));
            if (film.inWatched) watched.local += 1;
            if (film.inDiary) diary.local += 1;
            if (film.inWatchlist) watchlist.local += 1;
            if (film.inRatings) ratings.local += 1;
            if (film.inReviews) reviews.local += 1;
          }

          const base: FilmBaseInput = {
            tmdbId: match?.tmdb_id ?? null,
            externalId: match ? null : letterboxdFallbackId(film),
            mediaType: "movie",
            title: match?.title || film.title,
            year: match?.year ?? film.year ?? null,
          };

          let mediaId: number | null = null;
          let completedInThisRun = false;

          // Watched, diary, ratings and reviews all imply a completed title.
          if (film.inWatched || film.inDiary || film.inRatings || film.inReviews) {
            const completedAt = completionDateForFilm(film) ?? null;
            const tier: Tier | null = film.inRatings ? film.ratingTier ?? null : null;
            try {
              const [id, didUpdate] = await api.importTrackerItem({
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
              const [id, didUpdate] = await api.importTrackerItem({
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
              const [id] = await api.importTrackerItem({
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
        setProgress({
          current: Math.min(completedUnits, Math.max(totalUnits, 1)),
          total: Math.max(totalUnits, 1),
          label: "Saving diary entries...",
        });
        try {
          if (diaryInputs.length > 0) {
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
        setProgress({
          current: Math.min(completedUnits, Math.max(totalUnits, 1)),
          total: Math.max(totalUnits, 1),
          label: "Merging reviews...",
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
        const rawDestination = listDestinations[index] ?? "import";
        const destination: ActiveListDestination =
          rawDestination === "skip" ? "import" : rawDestination;
        setProgress({
          current: Math.min(completedUnits, Math.max(totalUnits, 1)),
          total: Math.max(totalUnits, 1),
          label: `List: ${list.name}`,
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
              listMode: listIsRanked(list) ? "ranked" : "standard",
              listType: "media",
            });
            listResult.listId = created.id;

            const items: ListMediaInput[] = [];
            for (const { item, sortOrder } of ordered) {
              const info = filmResults.get(filmKey(item));
              if (!info || info.mediaId === null) {
                listResult.itemsFailed += 1;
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
          } else {
            // Want to Watch / Completed destinations track each list film.
            for (const { item } of ordered) {
              const info = filmResults.get(filmKey(item));
              if (!info) {
                listResult.itemsFailed += 1;
                continue;
              }
              if (info.isLocal) listResult.localItems += 1;
              if (info.completedInThisRun) {
                // Already watched/completed in this run: leave it Completed.
                listResult.itemsSkipped += 1;
                continue;
              }
              try {
                const [, didUpdate] = await api.importTrackerItem(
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
      const nextResult: LetterboxdImportResult = {
        filmsTotal: films.length,
        tmdbMatched,
        localTitles: localList,
        watched,
        watchlist,
        diary,
        ratings,
        reviews,
        lists: listResults,
        errors: errors.slice(0, 15),
      };
      setResult(nextResult);

      await Promise.all([
        queryClient.invalidateQueries({ queryKey: ["media-list"] }),
        queryClient.invalidateQueries({ queryKey: ["media-detail"] }),
        queryClient.invalidateQueries({ queryKey: ["entries"] }),
        queryClient.invalidateQueries({ queryKey: ["diary"] }),
        queryClient.invalidateQueries({ queryKey: ["media-entries"] }),
        queryClient.invalidateQueries({ queryKey: ["library-stats"] }),
        queryClient.invalidateQueries({ queryKey: ["diary-activity"] }),
        queryClient.invalidateQueries({ queryKey: ["filter-options"] }),
        queryClient.invalidateQueries({ queryKey: ["custom-lists"] }),
        queryClient.invalidateQueries({ queryKey: ["custom-list-detail"] }),
        queryClient.invalidateQueries({ queryKey: ["lists-for-media"] }),
      ]);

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
        if (listItems > 0) {
          parts.push(`${listItems} list items imported`);
        }
      }
      const localSuffix =
        localList.length > 0 ? ` · ${localList.length} saved as local titles` : "";
      onNotify?.(
        `Letterboxd import finished: ${parts.join(", ") || "nothing imported"}${localSuffix}`,
      );
    } catch (err) {
      const msg = errorMessage(err);
      setError(`Import error: ${msg}`);
      errors.push(msg);
      onNotify?.(`Import failed: ${msg}`);
    } finally {
      setImporting(false);
      onRunningChange?.(false);
      setProgress(null);
    }
  };

  const unmatchedPreview = result ? result.localTitles.slice(0, 12) : [];

  return (
    <div className="space-y-4">
      <div className="space-y-2">
        <div className="flex flex-wrap items-center gap-3">
          <Button
            variant="secondary"
            size="sm"
            onClick={() => void handleChooseFile()}
            disabled={importing || loading}
            className="gap-2"
          >
            {loading ? (
              <Loader2 className="h-3.5 w-3.5 animate-spin" />
            ) : (
              <Upload className="h-3.5 w-3.5" />
            )}
            {sourceName ? "Change Export" : "Choose Letterboxd Export (.zip or .csv)"}
          </Button>
          {sourceName && (
            <span className="text-xs text-[hsl(var(--foreground))] font-mono truncate max-w-xs">
              {sourceName}
            </span>
          )}
        </div>
        <p className="text-[11px] text-[hsl(var(--muted-foreground))]">
          Upload the Letterboxd export ZIP once — Watchflow reads watched, diary,
          watchlist, ratings, reviews and lists from it. Imports write to the
          active profile&apos;s library.
        </p>
      </div>

      {error && (
        <div className="flex items-start gap-2 rounded-md border border-red-500/30 bg-red-500/10 p-3 text-xs text-red-400">
          <AlertCircle className="h-4 w-4 shrink-0 mt-0.5" />
          <span>{error}</span>
        </div>
      )}

      {plan && archive && (
        <div className="rounded-md border border-[hsl(var(--border))] bg-[hsl(var(--background))] p-3 space-y-3">
          <div className="flex flex-wrap items-baseline justify-between gap-2">
            <div className="text-xs font-medium text-[hsl(var(--foreground))]">
              Import plan — {sourceName}
            </div>
            <div className="text-[11px] text-[hsl(var(--muted-foreground))]">
              {plan.uniqueFilms} unique film{plan.uniqueFilms === 1 ? "" : "s"} found
              {" · "}
              {selectedFilms.length} in selected sections
            </div>
          </div>

          {plan.warnings.length > 0 && (
            <ul className="space-y-1 text-[11px] text-amber-300">
              {plan.warnings.map((warning, idx) => (
                <li key={idx}>{warning}</li>
              ))}
            </ul>
          )}

          <div className="divide-y divide-[hsl(var(--border))]/60 rounded-md border border-[hsl(var(--border))]/70">
            {plan.sections
              .filter((section) => section.enabled || section.count > 0)
              .map((section) => {
                const isChecked = Boolean(checked[section.id]);
                const listIndex = section.listIndex;
                const destination =
                  section.kind === "list" && listIndex !== undefined
                    ? listDestinations[listIndex] ?? "import"
                    : null;
                return (
                  <div
                    key={section.id}
                    className={`flex flex-wrap items-center gap-x-3 gap-y-1 px-3 py-2 text-xs ${
                      section.enabled
                        ? "text-[hsl(var(--foreground))]"
                        : "text-[hsl(var(--muted-foreground))]"
                    }`}
                  >
                    <label
                      className={`flex items-center gap-2 min-w-0 flex-1 ${
                        section.enabled
                          ? "cursor-pointer select-none"
                          : "cursor-not-allowed opacity-70"
                      }`}
                    >
                      <input
                        type="checkbox"
                        checked={section.enabled ? isChecked : false}
                        onChange={() => toggleSection(section.id, section.enabled)}
                        disabled={!section.enabled || importing || section.count === 0}
                        className="rounded border-[hsl(var(--border))] accent-[hsl(var(--primary))]"
                      />
                      <span className="truncate">{section.label}</span>
                      <span className="font-mono text-[11px] text-[hsl(var(--muted-foreground))] shrink-0">
                        {section.count}
                      </span>
                    </label>
                    {section.kind === "list" && listIndex !== undefined ? (
                      <Select
                        size="sm"
                        value={destination ?? "import"}
                        onChange={(e) =>
                          setListDestination(
                            listIndex,
                            e.target.value as LetterboxdListDestination,
                          )
                        }
                        disabled={importing || section.count === 0}
                        className="min-w-[176px]"
                      >
                        {LETTERBOXD_LIST_DESTINATIONS.map((option) => (
                          <option key={option.value} value={option.value}>
                            {option.value === "import"
                              ? section.ranked
                                ? "Import as new ranked list"
                                : "Import as new list"
                              : option.label}
                          </option>
                        ))}
                      </Select>
                    ) : (
                      <span className="inline-flex items-center rounded-md border border-[hsl(var(--border))] bg-[hsl(var(--card))] px-2 py-0.5 text-[11px] text-[hsl(var(--muted-foreground))]">
                        → {section.destination}
                      </span>
                    )}
                  </div>
                );
              })}
          </div>

          {archive.ignored.length > 0 && (
            <details className="text-[11px] text-[hsl(var(--muted-foreground))]">
              <summary className="cursor-pointer select-none">
                Not imported ({archive.ignored.length})
              </summary>
              <ul className="mt-1.5 space-y-0.5 pl-4 list-disc">
                {archive.ignored.map((entry, idx) => (
                  <li key={`${entry.path}-${idx}`}>
                    <span className="font-mono">{entry.path}</span> — {entry.reason}
                  </li>
                ))}
              </ul>
            </details>
          )}

          <div className="space-y-2 pt-1">
            <label className="flex items-center gap-2 text-xs text-[hsl(var(--foreground))] cursor-pointer select-none">
              <input
                type="checkbox"
                checked={skipExisting}
                onChange={(e) => setSkipExisting(e.target.checked)}
                disabled={importing}
                className="rounded border-[hsl(var(--border))] accent-[hsl(var(--primary))]"
              />
              Skip titles already in library (keeps your existing status and tier)
            </label>

            {selection.diary && (
              <div className="flex flex-col sm:flex-row sm:items-center gap-2 sm:gap-4">
                <span className="text-xs text-[hsl(var(--muted-foreground))]">
                  Diary duplicates (same title + same watched date):
                </span>
                <div className="w-full sm:w-56">
                  <Select
                    value={diaryMode}
                    onChange={(e) =>
                      setDiaryMode(e.target.value as "skip" | "fill")
                    }
                    disabled={importing}
                  >
                    <option value="skip">Skip existing entries</option>
                    <option value="fill">Fill missing info only</option>
                  </Select>
                </div>
              </div>
            )}

            {selection.reviews && (
              <p className="text-[11px] text-[hsl(var(--muted-foreground))]">
                Reviews merge into the matching diary entry (same film + watch
                date) and only fill missing info.
              </p>
            )}
          </div>

          <div className="pt-1 flex flex-wrap items-center gap-2">
            <Button
              variant="default"
              size="sm"
              onClick={() => void handleRunImport()}
              disabled={importing || loading || selectedFilms.length === 0}
              className="gap-2"
            >
              {importing ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
              ) : (
                <Download className="h-3.5 w-3.5" />
              )}
              {importing ? "Importing..." : "Import selected"}
            </Button>
            {selectedFilms.length > 0 && (
              <span className="text-[11px] text-[hsl(var(--muted-foreground))]">
                {selectedFilms.length} film{selectedFilms.length === 1 ? "" : "s"} selected
                {selection.diary ? ` · ${archive.diary.length} diary rows` : ""}
                {selection.reviews ? ` · ${archive.reviews.length} reviews` : ""}
                {selection.lists.length > 0 ? ` · ${selection.lists.length} lists` : ""}
              </span>
            )}
          </div>
        </div>
      )}

      {progress && (
        <div className="space-y-1.5">
          <div className="flex items-center justify-between text-xs text-[hsl(var(--muted-foreground))]">
            <span className="truncate">Importing {progress.label}...</span>
            <span className="font-mono shrink-0 ml-2">
              {progress.current} / {progress.total}
            </span>
          </div>
          <div className="h-1.5 w-full overflow-hidden rounded-full bg-[hsl(var(--background))]">
            <div
              className="h-full bg-[hsl(var(--primary))] transition-all duration-200"
              style={{
                width: `${Math.round(
                  (progress.current / Math.max(progress.total, 1)) * 100,
                )}%`,
              }}
            />
          </div>
        </div>
      )}

      {result && (
        <div className="rounded-md border border-[hsl(var(--border))] bg-[hsl(var(--background))] p-3 space-y-2 text-xs">
          <div className="flex items-center gap-2 font-medium text-[hsl(var(--foreground))]">
            <CheckCircle2 className="h-4 w-4 text-emerald-400 shrink-0" />
            <span>
              {result.filmsTotal} film{result.filmsTotal === 1 ? "" : "s"} processed ·{" "}
              {result.tmdbMatched} matched on TMDB ·{" "}
              {result.localTitles.length} saved as local title
              {result.localTitles.length === 1 ? "" : "s"} (no TMDB match)
            </span>
          </div>
          <div className="space-y-1 text-[11px] text-[hsl(var(--muted-foreground))]">
            {selection.watched && (
              <div>
                <span className="text-[hsl(var(--foreground))]">Watched:</span>{" "}
                {result.watched.imported} imported · {result.watched.skipped} skipped
                {result.watched.local > 0 ? ` · ${result.watched.local} local` : ""}
                {result.watched.failed > 0 ? ` · ${result.watched.failed} failed` : ""}
              </div>
            )}
            {selection.diary && (
              <div>
                <span className="text-[hsl(var(--foreground))]">Diary:</span>{" "}
                {result.diary.inserted} added · {result.diary.updated} updated ·{" "}
                {result.diary.skipped} skipped
                {result.diary.titlesCompleted > 0
                  ? ` · ${result.diary.titlesCompleted} titles completed`
                  : ""}
                {result.diary.local > 0 ? ` · ${result.diary.local} local` : ""}
                {result.diary.failed > 0 ? ` · ${result.diary.failed} failed` : ""}
              </div>
            )}
            {selection.watchlist && (
              <div>
                <span className="text-[hsl(var(--foreground))]">Watchlist:</span>{" "}
                {result.watchlist.imported} imported · {result.watchlist.skipped} skipped
                {result.watchlist.local > 0 ? ` · ${result.watchlist.local} local` : ""}
                {result.watchlist.failed > 0
                  ? ` · ${result.watchlist.failed} failed`
                  : ""}
              </div>
            )}
            {selection.ratings && (
              <div>
                <span className="text-[hsl(var(--foreground))]">Ratings:</span>{" "}
                {result.ratings.applied} tiers applied · {result.ratings.skipped} skipped
                {result.ratings.local > 0 ? ` · ${result.ratings.local} local` : ""}
                {result.ratings.failed > 0 ? ` · ${result.ratings.failed} failed` : ""}
              </div>
            )}
            {selection.reviews && (
              <div>
                <span className="text-[hsl(var(--foreground))]">Reviews:</span>{" "}
                {result.reviews.inserted} added · {result.reviews.updated} merged ·{" "}
                {result.reviews.skipped} skipped
                {result.reviews.titlesCompleted > 0
                  ? ` · ${result.reviews.titlesCompleted} titles completed`
                  : ""}
                {result.reviews.local > 0 ? ` · ${result.reviews.local} local` : ""}
                {result.reviews.failed > 0 ? ` · ${result.reviews.failed} failed` : ""}
              </div>
            )}
            {result.lists.map((list, idx) => (
              <div key={`${list.name}-${idx}`}>
                <span className="text-[hsl(var(--foreground))]">
                  {list.name}:
                </span>{" "}
                {list.error
                  ? `failed — ${list.error}`
                  : list.destination === "import"
                    ? `${list.listId !== null ? "new list created" : "list not created"} · ${list.itemsAdded} items added · ${list.itemsSkipped} skipped`
                    : `${listDestinationLabel(list.destination)} · ${list.itemsAdded} imported · ${list.itemsSkipped} skipped`}
                {list.localItems > 0 ? ` · ${list.localItems} local` : ""}
                {list.itemsFailed > 0 ? ` · ${list.itemsFailed} failed` : ""}
              </div>
            ))}
          </div>

          {unmatchedPreview.length > 0 && (
            <details className="text-[11px] text-[hsl(var(--muted-foreground))]">
              <summary className="cursor-pointer select-none">
                Saved as local titles without a TMDB match ({result.localTitles.length})
              </summary>
              <ul className="mt-1.5 space-y-0.5 pl-4 list-disc">
                {unmatchedPreview.map((title, idx) => (
                  <li key={`${title}-${idx}`}>{title}</li>
                ))}
                {result.localTitles.length > unmatchedPreview.length && (
                  <li>and {result.localTitles.length - unmatchedPreview.length} more…</li>
                )}
              </ul>
            </details>
          )}

          {result.errors.length > 0 && (
            <ul className="space-y-1 text-[11px] text-red-400 pl-6 list-disc">
              {result.errors.map((err, idx) => (
                <li key={idx}>{err}</li>
              ))}
            </ul>
          )}
        </div>
      )}
    </div>
  );
}
