import { useEffect, useMemo, useRef, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { open as openDialog } from "@tauri-apps/plugin-dialog";
import {
  AlertCircle,
  Check,
  CheckCircle2,
  ChevronsUpDown,
  Download,
  Loader2,
  Search,
  Upload,
} from "lucide-react";
import { api } from "@/lib/api";
import { Button } from "@/components/ui/button";
import { Select } from "@/components/ui/select";
import { FixMatchDialog } from "@/components/FixMatchDialog";
import { LinkTmdbPersonDialog } from "@/components/LinkTmdbPersonDialog";
import { cn } from "@/lib/utils";
import {
  decideFilmMatch,
  reviewReasonText,
  tmdbLinkMatchesFilm,
  type FilmMatchReviewReason,
} from "@/lib/letterboxdMatch";
import {
  parseLetterboxdArchive,
  type ParsedLetterboxdArchive,
  type ParsedLetterboxdDiaryItem,
  type ParsedLetterboxdList,
  type ParsedLetterboxdReview,
} from "@/lib/letterboxdArchive";
import {
  buildLetterboxdImportPlan,
  collectSelectedFilms,
  completionDateForFilm,
  datePrecisionOf,
  effectiveWatchDate,
  existingListFilmKeySet,
  filmKey,
  isSingleLetterboxdListArchive,
  LETTERBOXD_LIST_DESTINATIONS,
  LETTERBOXD_SINGLE_LIST_DESTINATIONS,
  letterboxdFallbackId,
  listIsRanked,
  nextSortOrder,
  orderedListItems,
  planAppendToList,
  type LetterboxdFilmEntry,
  type LetterboxdImportPlan,
  type LetterboxdListDestination,
  type LetterboxdSelection,
} from "@/lib/letterboxdPlan";
import { buildImportedCustomTitle } from "@/lib/titleMetadata";
import { createTmdbGate, tmdbIntervalMs } from "@/lib/tmdbRateLimit";
import type {
  CustomListSummary,
  ImportCustomTitleInput,
  ImportDiaryEntryInput,
  ListMediaInput,
  TmdbSearchCandidate,
  Tier,
  UnlinkedDirector,
  UrlMetadata,
} from "@/types";

const IMPORT_CONCURRENCY = 6;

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
  let fetched: UrlMetadata | null = null;
  if (prefetched) {
    fetched = prefetched.metadata;
  } else if (film.filmUri) {
    try {
      fetched = await api.fetchUrlMetadata(film.filmUri);
    } catch {
      // Fall back to the CSV title/year when the Letterboxd page can't be read.
    }
  }
  const { posterUrl, ...values } = buildImportedCustomTitle(
    { title: film.title, year: film.year ?? null },
    fetched,
    film.filmUri,
  );
  const input: ImportCustomTitleInput = {
    ...values,
    media_type: "movie",
    legacy_external_id: letterboxdFallbackId(film),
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
  };
}

export interface LetterboxdImportPlanProps {
  onNotify?: (msg: string) => void;
  /** Lets the parent disable platform switching while an import is running. */
  onRunningChange?: (running: boolean) => void;
  /**
   * When set, the UI imports only Letterboxd lists into this existing list:
   * list sections are preselected, non-list sections are hidden, and the
   * destination is fixed to this list.
   */
  targetList?: { id: number; name: string; listMode: "standard" | "ranked" };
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
  targetListName?: string;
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
  /** Custom titles flagged as ambiguous matches ("Needs review"). */
  needsReviewCount: number;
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
  /** Existing media item to track (imported custom titles). */
  mediaId: number | null;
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

/** A custom title that was saved because its TMDB match was ambiguous. */
interface NeedsReviewItem {
  mediaId: number;
  filmKey: string;
  title: string;
  year: number | null;
  reason: FilmMatchReviewReason;
  candidates: TmdbSearchCandidate[];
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

/**
 * Searchable combobox for picking an existing custom list. Shows list name,
 * mode and title count, and filters as the user types.
 */
function ListTargetCombobox({
  value,
  options,
  onChange,
  disabled,
}: {
  value: number | null;
  options: CustomListSummary[];
  onChange: (targetId: number | null) => void;
  disabled?: boolean;
}) {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const rootRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => {
      if (rootRef.current && !rootRef.current.contains(e.target as Node)) {
        setOpen(false);
        setQuery("");
      }
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        setOpen(false);
        setQuery("");
      }
    };
    window.addEventListener("mousedown", onDown);
    window.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener("mousedown", onDown);
      window.removeEventListener("keydown", onKey);
    };
  }, [open]);

  const selected = options.find((list) => list.id === value) ?? null;
  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return options;
    return options.filter(
      (list) =>
        list.name.toLowerCase().includes(q) ||
        (list.list_mode === "ranked" ? "ranked" : "standard normal").includes(q) ||
        (list.tags ?? []).some((tag) => tag.toLowerCase().includes(q)),
    );
  }, [options, query]);

  return (
    <div ref={rootRef} className="relative w-full sm:w-60">
      <button
        type="button"
        disabled={disabled}
        aria-haspopup="listbox"
        aria-expanded={open}
        onClick={() => {
          if (disabled) return;
          setOpen((v) => !v);
          setQuery("");
        }}
        className={cn(
          "flex h-8 w-full items-center justify-between gap-2 rounded-lg border border-[hsl(var(--border))] bg-[hsl(var(--card))] px-2.5 text-xs font-medium transition-colors hover:bg-[hsl(var(--accent))] disabled:pointer-events-none disabled:opacity-50 cursor-pointer",
          selected
            ? "text-[hsl(var(--foreground))]"
            : "text-[hsl(var(--muted-foreground))]",
        )}
      >
        <span className="truncate">{selected ? selected.name : "Choose a list"}</span>
        <ChevronsUpDown className="h-3.5 w-3.5 shrink-0 text-[hsl(var(--muted-foreground))]" />
      </button>

      {open && (
        <div className="absolute right-0 z-50 mt-1.5 w-full min-w-0 rounded-xl border border-[hsl(var(--border))] bg-[hsl(var(--popover))] p-1.5 shadow-xl">
          <div className="relative mb-1.5">
            <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-[hsl(var(--muted-foreground))]" />
            <input
              autoFocus
              type="text"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="Search lists"
              className="h-8 w-full rounded-lg border border-[hsl(var(--border))] bg-[hsl(var(--background))] pl-8 pr-2.5 text-xs text-[hsl(var(--foreground))] placeholder:text-[hsl(var(--muted-foreground))] transition-colors focus:outline-none focus:border-[hsl(var(--muted-foreground))]/40"
            />
          </div>
          <div
            role="listbox"
            className="max-h-56 space-y-0.5 overflow-y-auto pr-0.5"
          >
            {filtered.length === 0 ? (
              <p className="px-2 py-3 text-center text-[11px] text-[hsl(var(--muted-foreground))]">
                {query.trim() ? `No lists match "${query.trim()}"` : "No lists yet"}
              </p>
            ) : (
              filtered.map((list) => {
                const isSelected = list.id === value;
                return (
                  <button
                    key={list.id}
                    type="button"
                    role="option"
                    aria-selected={isSelected}
                    onClick={() => {
                      onChange(list.id);
                      setOpen(false);
                      setQuery("");
                    }}
                    className={`flex w-full items-center justify-between gap-2 rounded-lg px-2 py-1.5 text-left text-xs transition-colors cursor-pointer ${
                      isSelected
                        ? "bg-[hsl(var(--accent))] text-[hsl(var(--foreground))]"
                        : "text-[hsl(var(--muted-foreground))] hover:bg-[hsl(var(--accent))]/60 hover:text-[hsl(var(--foreground))]"
                    }`}
                  >
                    <span className="min-w-0 truncate">{list.name}</span>
                    <span className="flex shrink-0 items-center gap-2 text-[10px] text-[hsl(var(--muted-foreground))]">
                      <span className="font-mono tabular-nums">{list.item_count}</span>
                      {isSelected && (
                        <Check className="h-3.5 w-3.5 shrink-0 text-[hsl(var(--foreground))]" />
                      )}
                    </span>
                  </button>
                );
              })
            )}
          </div>
        </div>
      )}
    </div>
  );
}

/**
 * Target picker + add/skip preview for one Letterboxd list whose destination
 * is an existing custom list. In targeted list-page mode the target is locked
 * and only the preview + "Add to this list" marker are shown.
 */
function ExistingTargetControl({
  sourceList,
  targetId,
  targetName,
  targetOptions,
  onTargetChange,
  locked,
  importing,
}: {
  sourceList: ParsedLetterboxdList;
  targetId: number | null;
  targetName?: string;
  targetOptions: CustomListSummary[];
  onTargetChange: (targetId: number | null) => void;
  locked?: boolean;
  importing: boolean;
}) {
  const { data: detail } = useQuery({
    queryKey: ["custom-list-detail", targetId],
    queryFn: () => api.getCustomListDetail(targetId as number),
    enabled: targetId != null,
  });

  const preview = useMemo(() => {
    if (!detail || targetId == null) return null;
    return planAppendToList(
      sourceList,
      existingListFilmKeySet(
        detail.items.map((item) => ({
          title: item.media.title,
          year: item.media.year,
        })),
      ),
      detail.items.map((item) => item.sort_order),
    );
  }, [detail, sourceList, targetId]);

  const previewText = preview ? (
    <span>
      {preview.toAdd} new · {preview.alreadyInList} already in list
      {preview.duplicates > 0
        ? ` · ${preview.duplicates} duplicate${preview.duplicates === 1 ? "" : "s"} ignored`
        : ""}
    </span>
  ) : null;

  if (locked) {
    return (
      <div className="flex w-full flex-wrap items-center gap-x-3 gap-y-1 text-[11px] text-[hsl(var(--muted-foreground))]">
        <span className="inline-flex items-center rounded-md border border-emerald-500/30 bg-emerald-500/10 px-2 py-0.5 font-medium text-emerald-300">
          Add to this list{targetName ? `: ${targetName}` : ""}
        </span>
        {previewText}
      </div>
    );
  }

  return (
    <div className="flex w-full flex-col items-end gap-1.5">
      <ListTargetCombobox
        value={targetId}
        options={targetOptions}
        onChange={onTargetChange}
        disabled={importing || targetOptions.length === 0}
      />
      {targetOptions.length === 0 ? (
        <span className="text-right text-[11px] text-[hsl(var(--muted-foreground))]">
          No lists yet — create a new list instead.
        </span>
      ) : (
        previewText && (
          <span className="text-right text-[11px] text-[hsl(var(--muted-foreground))] tabular-nums">
            {previewText}
          </span>
        )
      )}
    </div>
  );
}

export function LetterboxdImportPlan({
  onNotify,
  onRunningChange,
  targetList,
}: LetterboxdImportPlanProps) {
  const queryClient = useQueryClient();
  const targeted = Boolean(targetList);

  const [sourceName, setSourceName] = useState("");
  const [archive, setArchive] = useState<ParsedLetterboxdArchive | null>(null);
  const [plan, setPlan] = useState<LetterboxdImportPlan | null>(null);
  const [checked, setChecked] = useState<Record<string, boolean>>({});
  const [listDestinations, setListDestinations] = useState<
    Record<number, LetterboxdListDestination>
  >({});
  const [existingTargets, setExistingTargets] = useState<
    Record<number, number | null>
  >({});
  const [skipExisting, setSkipExisting] = useState(true);
  const [diaryMode, setDiaryMode] = useState<"skip" | "fill">("skip");

  const { data: customLists = [] } = useQuery({
    queryKey: ["custom-lists"],
    queryFn: () => api.listCustomLists(),
    enabled: !targeted && Boolean(archive),
    staleTime: 30 * 1000,
  });

  const { data: importSettings } = useQuery({
    queryKey: ["settings"],
    queryFn: () => api.getSettings(),
    enabled: Boolean(plan),
  });
  const importUsesOwnTmdbKey = Boolean(
    importSettings?.use_custom_tmdb_key && importSettings.tmdb_api_key.trim(),
  );
  const mediaListOptions = useMemo(
    () => customLists.filter((l) => l.list_type === "media"),
    [customLists],
  );

  const [loading, setLoading] = useState(false);
  const [importing, setImporting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [progress, setProgress] = useState<{
    current: number;
    total: number;
    label: string;
  } | null>(null);
  const [rateLimitNotice, setRateLimitNotice] = useState<string | null>(null);
  const [result, setResult] = useState<LetterboxdImportResult | null>(null);
  // Ambiguous TMDB matches from the last import: saved as custom titles and
  // listed here until the user picks a TMDB match or keeps the custom title.
  const [needsReview, setNeedsReview] = useState<NeedsReviewItem[]>([]);
  const [reviewMatchItem, setReviewMatchItem] = useState<NeedsReviewItem | null>(
    null,
  );
  // Local directors/creators from the last import that have no TMDB link yet.
  const [unlinkedDirectors, setUnlinkedDirectors] = useState<
    UnlinkedDirector[]
  >([]);
  const [linkDirector, setLinkDirector] = useState<UnlinkedDirector | null>(
    null,
  );
  /** Library ids touched by the last import (used to refresh the lists above). */
  const [importedMediaIds, setImportedMediaIds] = useState<number[]>([]);

  const selection: LetterboxdSelection = useMemo(() => {
    const listIndexes: number[] = [];
    if (archive) {
      archive.lists.forEach((_, index) => {
        const isChecked = Boolean(checked[`list:${index}`]);
        const destination = targeted ? "existing" : listDestinations[index] ?? "import";
        if (isChecked && destination !== "skip") listIndexes.push(index);
      });
    }
    if (targeted) {
      return {
        watched: false,
        diary: false,
        watchlist: false,
        ratings: false,
        reviews: false,
        lists: listIndexes,
      };
    }
    return {
      watched: Boolean(checked["watched"]),
      diary: Boolean(checked["diary"]),
      watchlist: Boolean(checked["watchlist"]),
      ratings: Boolean(checked["ratings"]),
      reviews: Boolean(checked["reviews"]),
      lists: listIndexes,
    };
  }, [archive, checked, listDestinations, targeted]);

  const singleListCsv = useMemo(
    () => Boolean(archive && isSingleLetterboxdListArchive(archive)),
    [archive],
  );
  const singleListSource =
    singleListCsv && archive ? archive.lists[0] : undefined;
  const singleListCount = useMemo(
    () => (singleListSource ? orderedListItems(singleListSource).length : 0),
    [singleListSource],
  );
  const singleListDestination: LetterboxdListDestination =
    listDestinations[0] ?? "import";
  const singleListTargetId = existingTargets[0] ?? null;

  const missingExistingTarget = useMemo(() => {
    if (targeted || !archive) return false;
    return selection.lists.some(
      (index) =>
        (listDestinations[index] ?? "import") === "existing" &&
        existingTargets[index] == null,
    );
  }, [archive, existingTargets, listDestinations, selection.lists, targeted]);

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
    setExistingTargets({});
    try {
      const read = await api.readLetterboxdExport(path);
      const nextArchive = parseLetterboxdArchive(read.files, read.ignored);
      const nextPlan = buildLetterboxdImportPlan(nextArchive);
      const singleListCsv = isSingleLetterboxdListArchive(nextArchive);
      const initialChecked: Record<string, boolean> = {};
      for (const section of nextPlan.sections) {
        initialChecked[section.id] =
          targeted || singleListCsv
            ? section.kind === "list" && section.count > 0
            : section.enabled && section.defaultChecked;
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
    setNeedsReview([]);
    setReviewMatchItem(null);
    setUnlinkedDirectors([]);
    setImportedMediaIds([]);
    setError(null);
    setRateLimitNotice(null);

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
    const reviewByKey = new Map<
      string,
      { reason: FilmMatchReviewReason; candidates: TmdbSearchCandidate[] }
    >();
    const reviewItems: NeedsReviewItem[] = [];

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
        setRateLimitNotice(
          hasOwnTmdbKey
            ? `TMDB asked us to slow down — pausing ${retryAfterSeconds}s, then continuing.`
            : `TMDB proxy limit reached — pausing ${retryAfterSeconds}s, then continuing. Add your own TMDB API key in Settings to import without this wait.`,
        );
      },
    });
    const runGated = async <T,>(task: () => Promise<T>): Promise<T> => {
      const value = await tmdbGate.run(task);
      // Keep the notice while another worker's request has us paused again.
      if (!tmdbGate.snapshot().rateLimited) setRateLimitNotice(null);
      return value;
    };
    const searchTmdb = (film: LetterboxdFilmEntry) =>
      runGated(() => api.searchTmdb(film.title, "movie", film.year ?? null));
    // Importing a TMDB-matched title also fetches its details (one more TMDB
    // request), so those imports share the gate too. Custom titles never hit
    // TMDB, so they are not paced.
    const importTracked = (
      params: Parameters<typeof api.importTrackerItem>[0],
    ): Promise<[number, boolean]> =>
      params.tmdbId != null
        ? runGated(() => api.importTrackerItem(params))
        : api.importTrackerItem(params);

    try {
      await runWithConcurrency(films, IMPORT_CONCURRENCY, async (film) => {
        try {
          let candidates: TmdbSearchCandidate[];
          try {
            candidates = await searchTmdb(film);
          } catch (err) {
            errors.push(`${filmLabel(film)}: TMDB search failed - ${errorMessage(err)}`);
            failedForFilm(film);
            return;
          }
          // Only a certain match is linked automatically: a unique same-title
          // TMDB result with the exact same year. Anything else first checks
          // the TMDB id linked from the Letterboxd page (verified against the
          // film's title and year) and otherwise stays a custom title.
          const decision = decideFilmMatch(candidates, {
            title: film.title,
            year: film.year ?? null,
          });
          const isLocal = decision.kind !== "match";
          let base: FilmBaseInput;
          let linkedMatch: { tmdbId: number; title: string; year: number | null } | null =
            null;
          let pageMetadata: UrlMetadata | null = null;
          let pageFetched = false;
          if (decision.kind !== "match" && film.filmUri) {
            pageFetched = true;
            try {
              pageMetadata = await api.fetchUrlMetadata(film.filmUri);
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
                  };
                }
              } catch {
                // The linked TMDB id doesn't resolve (or TMDB is unreachable):
                // fall back to a custom title rather than guessing a match.
              }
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
            };
          } else if (linkedMatch) {
            tmdbMatched += 1;
            base = {
              tmdbId: linkedMatch.tmdbId,
              mediaId: null,
              mediaType: "movie",
              title: linkedMatch.title || film.title,
              year: linkedMatch.year ?? film.year ?? null,
            };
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
        const rawDestination = targeted
          ? "existing"
          : listDestinations[index] ?? "import";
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
          } else if (destination === "existing") {
            const targetId = targeted
              ? targetList?.id ?? null
              : existingTargets[index] ?? null;
            if (targetId == null) {
              throw new Error("Choose a list to add to.");
            }
            const snapshot = await ensureTargetSnapshot(targetId);
            listResult.listId = targetId;
            listResult.targetListName = snapshot.name;

            const items: ListMediaInput[] = [];
            for (const { item } of ordered) {
              const info = filmResults.get(filmKey(item));
              if (!info || info.mediaId === null) {
                listResult.itemsFailed += 1;
                continue;
              }
              if (snapshot.existingMediaIds.has(info.mediaId)) {
                // Already in the target list: skip and leave that row untouched.
                listResult.itemsSkipped += 1;
                continue;
              }
              const sortOrder = nextSortOrder(snapshot.sortOrders);
              snapshot.sortOrders.push(sortOrder);
              snapshot.existingMediaIds.add(info.mediaId);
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
      setNeedsReview(reviewList);
      setUnlinkedDirectors(directors);
      setImportedMediaIds(importedIds);
      const nextResult: LetterboxdImportResult = {
        filmsTotal: films.length,
        tmdbMatched,
        localTitles: localList,
        needsReviewCount: reviewList.length,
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
      const localSuffix =
        localList.length > 0
          ? ` · ${localList.length} saved as custom titles${
              reviewList.length > 0
                ? ` (${reviewList.length} need${reviewList.length === 1 ? "s" : ""} review)`
                : ""
            }`
          : "";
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
      setRateLimitNotice(null);
    }
  };

  const refreshAfterLibraryChange = async () => {
    await Promise.all([
      queryClient.invalidateQueries({ queryKey: ["media-list"] }),
      queryClient.invalidateQueries({ queryKey: ["media-detail"] }),
      queryClient.invalidateQueries({ queryKey: ["entries"] }),
      queryClient.invalidateQueries({ queryKey: ["diary"] }),
      queryClient.invalidateQueries({ queryKey: ["unified-diary"] }),
      queryClient.invalidateQueries({ queryKey: ["all-entries"] }),
      queryClient.invalidateQueries({ queryKey: ["media-entries"] }),
      queryClient.invalidateQueries({ queryKey: ["library-stats"] }),
      queryClient.invalidateQueries({ queryKey: ["filter-options"] }),
      queryClient.invalidateQueries({ queryKey: ["custom-lists"] }),
      queryClient.invalidateQueries({ queryKey: ["custom-list-detail"] }),
      queryClient.invalidateQueries({ queryKey: ["lists-for-media"] }),
      queryClient.invalidateQueries({ queryKey: ["person"] }),
      queryClient.invalidateQueries({ queryKey: ["local-people-search"] }),
      queryClient.invalidateQueries({ queryKey: ["director-avatars"] }),
    ]);
  };

  const refreshUnlinkedDirectors = async () => {
    if (importedMediaIds.length === 0) return;
    try {
      setUnlinkedDirectors(await api.listUnlinkedDirectors(importedMediaIds));
    } catch {
      // Keep the list we already have; linking still succeeded.
    }
  };

  const keepAsCustomTitle = (mediaId: number) => {
    setNeedsReview((prev) => prev.filter((item) => item.mediaId !== mediaId));
  };

  const handleReviewMatched = async (item: NeedsReviewItem) => {
    setNeedsReview((prev) => prev.filter((row) => row.mediaId !== item.mediaId));
    await refreshAfterLibraryChange();
    await refreshUnlinkedDirectors();
  };

  const handleDirectorLinked = async () => {
    await refreshUnlinkedDirectors();
    await refreshAfterLibraryChange();
  };

  const unmatchedPreview = result ? result.localTitles.slice(0, 12) : [];
  const showSkipExisting =
    !targeted &&
    (!singleListCsv ||
      singleListDestination === "want_to_watch" ||
      singleListDestination === "completed");
  const visibleWarnings =
    plan && singleListCsv && !targeted
      ? plan.warnings.filter((warning) => !warning.startsWith("Unrecognised CSV"))
      : plan?.warnings ?? [];

  return (
    <div className="space-y-4">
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
          {sourceName ? "Change File" : "Choose Letterboxd File"}
        </Button>
        {sourceName && (
          <span className="truncate font-mono text-xs text-[hsl(var(--muted-foreground))] max-w-xs">
            {sourceName}
          </span>
        )}
      </div>

      {error && (
        <div className="flex items-start gap-2 rounded-md border border-red-500/30 bg-red-500/10 p-3 text-xs text-red-400">
          <AlertCircle className="h-4 w-4 shrink-0 mt-0.5" />
          <span>{error}</span>
        </div>
      )}

      {plan && archive && (
        <div className="space-y-4 rounded-xl border border-[hsl(var(--border))] bg-[hsl(var(--background))]/60 p-4">
          {!(singleListCsv && !targeted) && (
            <div className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1">
              <div className="text-sm font-medium text-[hsl(var(--foreground))]">
                {targeted ? "Import Letterboxd list" : `Import plan — ${sourceName}`}
              </div>
              <div className="text-[11px] text-[hsl(var(--muted-foreground))] tabular-nums">
                {plan.uniqueFilms} unique film
                {plan.uniqueFilms === 1 ? "" : "s"} found{" · "}
                {selectedFilms.length} in selected sections
              </div>
            </div>
          )}

          {visibleWarnings.length > 0 && (
            <ul className="space-y-1 text-[11px] text-amber-300">
              {visibleWarnings.map((warning, idx) => (
                <li key={idx}>{warning}</li>
              ))}
            </ul>
          )}

          {targeted && targetList && (
            <div className="rounded-md border border-emerald-500/25 bg-emerald-500/[0.07] px-3 py-2 text-[11px] text-[hsl(var(--muted-foreground))]">
              Importing into{" "}
              <span className="font-medium text-[hsl(var(--foreground))]">
                {targetList.name}
              </span>
              . Only lists are imported.
            </div>
          )}

          {singleListCsv && !targeted && singleListSource ? (
            <div className="flex flex-wrap items-start justify-between gap-4">
              <div className="min-w-0 flex-1 space-y-0.5">
                <div className="truncate text-sm font-medium text-[hsl(var(--foreground))]">
                  {singleListSource.name}
                </div>
                <div className="text-[11px] text-[hsl(var(--muted-foreground))]">
                  {singleListCount} film{singleListCount === 1 ? "" : "s"}
                </div>
              </div>
              <div className="flex w-full flex-col gap-2 sm:w-60">
                <Select
                  size="sm"
                  className="w-full"
                  menuClassName="w-full min-w-full"
                  value={singleListDestination}
                  onChange={(e) =>
                    setListDestination(
                      0,
                      e.target.value as LetterboxdListDestination,
                    )
                  }
                  disabled={importing || singleListCount === 0}
                >
                  {LETTERBOXD_SINGLE_LIST_DESTINATIONS.map((option) => (
                    <option key={option.value} value={option.value}>
                      {option.label}
                    </option>
                  ))}
                </Select>
                {singleListDestination === "existing" && (
                  <ExistingTargetControl
                    sourceList={singleListSource}
                    targetId={singleListTargetId}
                    targetOptions={mediaListOptions}
                    onTargetChange={(id) =>
                      setExistingTargets((prev) => ({ ...prev, 0: id }))
                    }
                    importing={importing}
                  />
                )}
              </div>
            </div>
          ) : (
          <div className="divide-y divide-[hsl(var(--border))]/50">
            {plan.sections
              .filter((section) =>
                targeted
                  ? section.kind === "list"
                  : section.kind !== "list"
                    ? section.count > 0
                    : section.enabled || section.count > 0,
              )
              .map((section) => {
                const isChecked = Boolean(checked[section.id]);
                const listIndex = section.listIndex;
                const destination =
                  section.kind === "list" && listIndex !== undefined
                    ? targeted
                      ? "existing"
                      : listDestinations[listIndex] ?? "import"
                    : null;
                const sourceList =
                  listIndex !== undefined ? archive.lists[listIndex] : undefined;
                return (
                  <div
                    key={section.id}
                    className={`flex flex-wrap items-center gap-x-3 gap-y-1.5 py-2.5 text-xs first:pt-0 last:pb-0 ${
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
                      targeted ? (
                        <span className="inline-flex items-center rounded-md border border-emerald-500/30 bg-emerald-500/10 px-2 py-0.5 text-[11px] font-medium text-emerald-300">
                          Add to this list
                        </span>
                      ) : (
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
                          className="w-full sm:w-60"
                          menuClassName="w-full min-w-full"
                        >
                          {LETTERBOXD_LIST_DESTINATIONS.map((option) => (
                            <option key={option.value} value={option.value}>
                              {option.value === "import"
                                ? "Import as new list"
                                : option.label}
                            </option>
                          ))}
                        </Select>
                      )
                    ) : (
                      <span className="inline-flex items-center rounded-md border border-[hsl(var(--border))] bg-[hsl(var(--card))] px-2 py-0.5 text-[11px] text-[hsl(var(--muted-foreground))]">
                        → {section.destination}
                      </span>
                    )}
                    {section.kind === "list" &&
                      listIndex !== undefined &&
                      sourceList &&
                      destination === "existing" && (
                        <ExistingTargetControl
                          sourceList={sourceList}
                          targetId={
                            targeted
                              ? targetList?.id ?? null
                              : existingTargets[listIndex] ?? null
                          }
                          targetName={targeted ? targetList?.name : undefined}
                          targetOptions={mediaListOptions}
                          onTargetChange={(id) =>
                            setExistingTargets((prev) => ({
                              ...prev,
                              [listIndex]: id,
                            }))
                          }
                          locked={targeted}
                          importing={importing}
                        />
                      )}
                  </div>
                );
              })}
          </div>
          )}

          {targeted && archive.lists.length === 0 && (
            <p className="rounded-md border border-[hsl(var(--border))] bg-[hsl(var(--card))]/50 px-3 py-2 text-xs text-[hsl(var(--muted-foreground))]">
              This Letterboxd export has no lists to import.
            </p>
          )}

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

          {(showSkipExisting || targeted || selection.diary || selection.reviews) && (
            <div className="space-y-2.5">
              {showSkipExisting && (
                <label className="flex items-center gap-2 text-xs text-[hsl(var(--foreground))] cursor-pointer select-none">
                  <input
                    type="checkbox"
                    checked={skipExisting}
                    onChange={(e) => setSkipExisting(e.target.checked)}
                    disabled={importing}
                    className="rounded border-[hsl(var(--border))] accent-[hsl(var(--primary))]"
                  />
                  Skip titles already in library
                </label>
              )}

              {targeted && (
                <p className="text-[11px] text-[hsl(var(--muted-foreground))]">
                  Titles already in the list are skipped; existing items are never
                  changed.
                </p>
              )}

              {selection.diary && (
                <div className="flex flex-wrap items-center justify-between gap-3">
                  <span className="text-xs text-[hsl(var(--muted-foreground))]">
                    Duplicate diary entries
                  </span>
                  <Select
                    size="sm"
                    className="w-full sm:w-60"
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
              )}

              {selection.reviews && (
                <p className="text-[11px] text-[hsl(var(--muted-foreground))]">
                  Reviews merge into the matching diary entry (same film + watch
                  date) and only fill missing info.
                </p>
              )}
            </div>
          )}

          <div className="flex flex-wrap items-center gap-2">
            <Button
              variant="default"
              size="sm"
              onClick={() => void handleRunImport()}
              disabled={
                importing ||
                loading ||
                selectedFilms.length === 0 ||
                missingExistingTarget
              }
              className="gap-2"
            >
              {importing ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
              ) : (
                <Download className="h-3.5 w-3.5" />
              )}
              {importing
                ? "Importing..."
                : targeted
                  ? "Add to this list"
                  : singleListCsv
                    ? "Import list"
                    : "Import selected"}
            </Button>
            {missingExistingTarget && (
              <span className="text-[11px] text-amber-300">
                {singleListCsv && !targeted
                  ? "Pick an existing list first."
                  : "Pick an existing list for each selected list first."}
              </span>
            )}
            {selectedFilms.length > 0 && !(singleListCsv && !targeted) && (
              <span className="text-[11px] text-[hsl(var(--muted-foreground))]">
                {selectedFilms.length} film{selectedFilms.length === 1 ? "" : "s"} selected
                {selection.diary ? ` · ${archive.diary.length} diary rows` : ""}
                {selection.reviews ? ` · ${archive.reviews.length} reviews` : ""}
                {selection.lists.length > 0 ? ` · ${selection.lists.length} lists` : ""}
              </span>
            )}
          </div>
          {!importing && !importUsesOwnTmdbKey && selectedFilms.length >= 60 && (
            <p className="text-[11px] text-[hsl(var(--muted-foreground))]">
              Large imports are paced to stay under the shared TMDB rate limit,
              so matching many films can take a while. Adding your own free TMDB
              API key in Settings removes the wait.
            </p>
          )}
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
          {rateLimitNotice && (
            <div className="flex items-start gap-1.5 text-[11px] text-amber-400/90">
              <AlertCircle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
              <span>{rateLimitNotice}</span>
            </div>
          )}
        </div>
      )}

      {result && (
        <div className="rounded-xl border border-[hsl(var(--border))] bg-[hsl(var(--background))]/60 p-4 space-y-2 text-xs">
          <div className="flex items-center gap-2 font-medium text-[hsl(var(--foreground))]">
            <CheckCircle2 className="h-4 w-4 text-emerald-400 shrink-0" />
            <span>
              {result.filmsTotal} film{result.filmsTotal === 1 ? "" : "s"} processed ·{" "}
              {result.tmdbMatched} matched on TMDB ·{" "}
              {result.localTitles.length} saved as custom title
              {result.localTitles.length === 1 ? "" : "s"}
              {result.needsReviewCount > 0
                ? ` (${result.needsReviewCount} need${result.needsReviewCount === 1 ? "s" : ""} review)`
                : ""}
            </span>
          </div>

          {needsReview.length > 0 && (
            <div className="rounded-lg border border-amber-500/25 bg-amber-500/5 p-3 space-y-2">
              <div className="flex items-center gap-1.5 text-[11px] font-medium text-amber-200/90">
                <AlertCircle className="h-3.5 w-3.5 shrink-0" />
                <span>
                  Needs review ({needsReview.length}) — kept as custom titles
                  until you choose
                </span>
              </div>
              <ul className="space-y-1.5">
                {needsReview.map((item) => (
                  <li
                    key={item.mediaId}
                    className="flex flex-wrap items-center justify-between gap-2 text-[11px]"
                  >
                    <div className="min-w-0 flex-1">
                      <div className="font-medium text-[hsl(var(--foreground))]">
                        {item.year != null
                          ? `${item.title} (${item.year})`
                          : item.title}
                      </div>
                      <div className="text-[hsl(var(--muted-foreground))]">
                        {reviewReasonText(item.reason, item, item.candidates)}
                      </div>
                    </div>
                    <div className="flex shrink-0 items-center gap-1.5">
                      <Button
                        size="sm"
                        variant="secondary"
                        className="h-7 px-2 text-[11px]"
                        onClick={() => setReviewMatchItem(item)}
                      >
                        Choose TMDB match
                      </Button>
                      <Button
                        size="sm"
                        variant="ghost"
                        className="h-7 px-2 text-[11px]"
                        onClick={() => keepAsCustomTitle(item.mediaId)}
                      >
                        Keep custom title
                      </Button>
                    </div>
                  </li>
                ))}
              </ul>
            </div>
          )}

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
                    : list.destination === "existing"
                      ? `added to "${list.targetListName ?? "existing list"}" · ${list.itemsAdded} added · ${list.itemsSkipped} skipped`
                      : `${listDestinationLabel(list.destination)} · ${list.itemsAdded} imported · ${list.itemsSkipped} skipped`}
                {list.localItems > 0 ? ` · ${list.localItems} local` : ""}
                {list.itemsFailed > 0 ? ` · ${list.itemsFailed} failed` : ""}
              </div>
            ))}
          </div>

          {unmatchedPreview.length > 0 && (
            <details className="text-[11px] text-[hsl(var(--muted-foreground))]">
              <summary className="cursor-pointer select-none">
                Saved as custom titles ({result.localTitles.length})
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

          {unlinkedDirectors.length > 0 && (
            <div className="rounded-lg border border-[hsl(var(--border))] p-3 space-y-1.5">
              <div className="text-[11px] font-medium text-[hsl(var(--foreground))]">
                Directors not linked to TMDB
              </div>
              <p className="text-[11px] text-[hsl(var(--muted-foreground))]">
                Linking a person once updates every title that credits them.
              </p>
              <ul className="space-y-1">
                {unlinkedDirectors.map((director) => (
                  <li
                    key={director.person_id}
                    className="flex items-center justify-between gap-2 text-[11px]"
                  >
                    <span className="min-w-0 truncate">
                      {director.name}{" "}
                      <span className="text-[hsl(var(--muted-foreground))]">
                        · {director.film_count} title
                        {director.film_count === 1 ? "" : "s"}
                      </span>
                    </span>
                    <Button
                      size="sm"
                      variant="ghost"
                      className="h-7 shrink-0 px-2 text-[11px]"
                      onClick={() => setLinkDirector(director)}
                    >
                      Link to TMDB
                    </Button>
                  </li>
                ))}
              </ul>
            </div>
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

      {reviewMatchItem && (
        <FixMatchDialog
          open={true}
          onOpenChange={(open) => {
            if (!open) setReviewMatchItem(null);
          }}
          mediaId={reviewMatchItem.mediaId}
          initialTitle={reviewMatchItem.title}
          initialType="movie"
          initialYear={reviewMatchItem.year}
          isManual={true}
          isCustomTitle={true}
          onMatched={() => {
            void handleReviewMatched(reviewMatchItem);
          }}
        />
      )}

      {linkDirector && (
        <LinkTmdbPersonDialog
          open={true}
          onOpenChange={(open) => {
            if (!open) setLinkDirector(null);
          }}
          personId={linkDirector.person_id}
          initialQuery={linkDirector.name}
          onLinked={handleDirectorLinked}
        />
      )}
    </div>
  );
}
