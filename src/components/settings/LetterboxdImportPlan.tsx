import { useEffect, useMemo, useRef, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { open as openDialog } from "@tauri-apps/plugin-dialog";
import {
  AlertCircle,
  Check,
  CheckCircle2,
  ChevronsUpDown,
  Download,
  Film,
  Link2,
  Loader2,
  Search,
  Upload,
} from "lucide-react";
import { api } from "@/lib/api";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Select } from "@/components/ui/select";
import { FixMatchDialog } from "@/components/FixMatchDialog";
import { LinkTmdbPersonDialog } from "@/components/LinkTmdbPersonDialog";
import { cn } from "@/lib/utils";
import { reviewReasonText } from "@/lib/letterboxdMatch";
import {
  parseLetterboxdArchive,
  type ParsedLetterboxdArchive,
  type ParsedLetterboxdList,
} from "@/lib/letterboxdArchive";
import {
  letterboxdListArchiveFromPages,
  normalizeLetterboxdListUrl,
} from "@/lib/letterboxdListPage";
import {
  buildLetterboxdImportPlan,
  collectSelectedFilms,
  existingListFilmKeySet,
  isSingleLetterboxdListArchive,
  SHORT_FILM_MAX_RUNTIME_MINUTES,
  LETTERBOXD_LIST_DESTINATIONS,
  LETTERBOXD_SINGLE_LIST_DESTINATIONS,
  orderedListItems,
  planAppendToList,
  type LetterboxdFilmEntry,
  type LetterboxdImportPlan,
  type LetterboxdListDestination,
  type LetterboxdSelection,
} from "@/lib/letterboxdPlan";
import {
  clearLetterboxdImportRun,
  dismissNeedsReviewItem,
  errorMessage,
  invalidateLibraryQueries,
  listDestinationLabel,
  setUnlinkedDirectors as setRunnerUnlinkedDirectors,
  startLetterboxdImport,
  useLetterboxdImportRunner,
  type NeedsReviewItem,
} from "@/lib/letterboxdImportRunner";
import type { CustomListSummary, UnlinkedDirector } from "@/types";

export interface LetterboxdImportPlanProps {
  /**
   * When set, the UI imports only Letterboxd lists into this existing list:
   * list sections are preselected, non-list sections are hidden, and the
   * destination is fixed to this list.
   */
  targetList?: { id: number; name: string; listMode: "standard" | "ranked" };
  /**
   * Show only the public-list-by-URL import (no export file picker). Used by
   * the Lists page header dialog; Settings keeps the file picker only.
   */
  urlOnly?: boolean;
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

export function LetterboxdImportPlan({ targetList, urlOnly = false }: LetterboxdImportPlanProps) {
  const queryClient = useQueryClient();
  const targeted = Boolean(targetList);
  // The run itself lives in the module-level runner so it keeps going when
  // this component unmounts (navigating away from Settings). We only read its
  // progress/result/review state here.
  const {
    running: importing,
    progress,
    rateLimitNotice,
    result,
    needsReview,
    unlinkedDirectors,
    importedMediaIds,
    error: runError,
  } = useLetterboxdImportRunner();

  const [sourceName, setSourceName] = useState("");
  const [archive, setArchive] = useState<ParsedLetterboxdArchive | null>(null);
  const [plan, setPlan] = useState<LetterboxdImportPlan | null>(null);
  const [checked, setChecked] = useState<Record<string, boolean>>({});
  const [listDestinations, setListDestinations] = useState<
    Record<number, LetterboxdListDestination>
  >({});
  // New lists import as standard by default; this opts individual lists in
  // to ranked mode.
  const [rankedLists, setRankedLists] = useState<Record<number, boolean>>({});
  const [existingTargets, setExistingTargets] = useState<
    Record<number, number | null>
  >({});
  const [skipExisting, setSkipExisting] = useState(true);
  const [diaryMode, setDiaryMode] = useState<"skip" | "fill">("skip");
  const [unmatchedMode, setUnmatchedMode] = useState<"custom" | "skip">("custom");
  const [skipShortFilms, setSkipShortFilms] = useState(false);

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
  const [listUrl, setListUrl] = useState("");
  const [urlLoading, setUrlLoading] = useState(false);
  // File/read errors for this mount; import-run errors come from the runner.
  const [error, setError] = useState<string | null>(null);
  const displayError = error ?? runError;
  // Ambiguous TMDB matches from the last import: saved as custom titles and
  // listed here until the user picks a TMDB match or keeps the custom title.
  const [reviewMatchItem, setReviewMatchItem] = useState<NeedsReviewItem | null>(
    null,
  );
  const [linkDirector, setLinkDirector] = useState<UnlinkedDirector | null>(
    null,
  );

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

  // A new source (file or URL) starts a fresh view: drop the previous run's
  // result/review and every per-list choice.
  const resetImportView = () => {
    clearLetterboxdImportRun();
    setReviewMatchItem(null);
    setLinkDirector(null);
    setArchive(null);
    setPlan(null);
    setSourceName("");
    setChecked({});
    setListDestinations({});
    setRankedLists({});
    setExistingTargets({});
  };

  const applyArchive = (
    nextArchive: ParsedLetterboxdArchive,
    label: string,
    warnings: string[] = [],
  ) => {
    if (warnings.length > 0) nextArchive.warnings.push(...warnings);
    const nextPlan = buildLetterboxdImportPlan(nextArchive);
    const singleListArchive = isSingleLetterboxdListArchive(nextArchive);
    const initialChecked: Record<string, boolean> = {};
    for (const section of nextPlan.sections) {
      initialChecked[section.id] =
        targeted || singleListArchive
          ? section.kind === "list" && section.count > 0
          : section.enabled && section.defaultChecked;
    }
    setSourceName(label);
    setArchive(nextArchive);
    setPlan(nextPlan);
    setChecked(initialChecked);
  };

  const loadExport = async (path: string) => {
    setLoading(true);
    setError(null);
    resetImportView();
    try {
      const read = await api.readLetterboxdExport(path);
      const nextArchive = parseLetterboxdArchive(read.files, read.ignored);
      applyArchive(
        nextArchive,
        read.source_name || path.split(/[\\/]/).pop() || "Letterboxd export",
      );
      if (Object.keys(read.files).length === 0) {
        setError("No Letterboxd CSV files were found in this export.");
      }
    } catch (err) {
      setError(`Could not read export: ${errorMessage(err)}`);
    } finally {
      setLoading(false);
    }
  };

  // Public list by URL: the Rust command fetches the list pages, the parser
  // turns their HTML into the same single-list archive a list CSV produces.
  const handleImportListUrl = async () => {
    if (importing || loading || urlLoading) return;
    setError(null);
    const canonical = normalizeLetterboxdListUrl(listUrl);
    if (!canonical) {
      setError("Paste a public Letterboxd list link.");
      return;
    }
    setUrlLoading(true);
    resetImportView();
    try {
      const pages = await api.fetchLetterboxdList(canonical);
      const nextArchive = letterboxdListArchiveFromPages(pages, canonical);
      const list = nextArchive.lists[0];
      if (!list || list.items.length === 0) {
        setError("No films found. The list may be private or empty.");
        return;
      }
      applyArchive(nextArchive, list.name || canonical);
    } catch (err) {
      setError(`Could not import that Letterboxd list: ${errorMessage(err)}`);
    } finally {
      setUrlLoading(false);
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

  const setListRanked = (index: number, ranked: boolean) => {
    if (importing) return;
    setRankedLists((prev) => ({ ...prev, [index]: ranked }));
  };

  const handleRunImport = () => {
    if (importing || !archive || !plan) return;
    if (!hasAnythingSelected || selectedFilms.length === 0) return;
    setReviewMatchItem(null);
    setError(null);
    // Only lists targeting a new custom list need a mode; everything else
    // imports as standard unless the user ticked Ranked.
    const listModes: Record<number, "standard" | "ranked"> = {};
    for (const index of selection.lists) {
      const destination = targeted
        ? "existing"
        : listDestinations[index] ?? "import";
      if (destination === "import") {
        listModes[index] = rankedLists[index] ? "ranked" : "standard";
      }
    }
    // Starts the module-level runner and returns immediately: the import
    // keeps running in the background if this screen is closed.
    void startLetterboxdImport(
      {
        archive,
        selection,
        films: selectedFilms,
        skipExisting,
        diaryMode,
        unmatchedMode,
        skipShortFilms,
        targeted,
        targetListId: targetList?.id ?? null,
        listDestinations,
        listModes,
        existingTargets,
      },
      queryClient,
    );
  };

  const refreshAfterLibraryChange = async () => {
    await invalidateLibraryQueries(queryClient);
  };

  const refreshUnlinkedDirectors = async () => {
    if (importedMediaIds.length === 0) return;
    try {
      setRunnerUnlinkedDirectors(await api.listUnlinkedDirectors(importedMediaIds));
    } catch {
      // Keep the list we already have; linking still succeeded.
    }
  };

  const keepAsCustomTitle = (mediaId: number) => {
    dismissNeedsReviewItem(mediaId);
  };

  const handleReviewMatched = async (item: NeedsReviewItem) => {
    dismissNeedsReviewItem(item.mediaId);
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
      {urlOnly ? (
        /* Public list link: the Rust command fetches the list pages and the
           parser turns them into the same single-list archive as a CSV. */
        <form
          className="space-y-2"
          onSubmit={(e) => {
            e.preventDefault();
            void handleImportListUrl();
          }}
        >
          <label
            htmlFor="letterboxd-list-url"
            className="block text-xs font-medium text-[hsl(var(--foreground))]"
          >
            List link
          </label>
          <div className="flex items-center gap-2">
            <div className="relative min-w-0 flex-1">
              <Link2 className="pointer-events-none absolute left-3 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-[hsl(var(--muted-foreground))]" />
              <Input
                id="letterboxd-list-url"
                value={listUrl}
                onChange={(e) => setListUrl(e.target.value)}
                placeholder="https://letterboxd.com/username/list/list-name/"
                disabled={importing || loading || urlLoading}
                className="w-full pl-9"
                autoFocus
              />
            </div>
            <Button
              type="submit"
              size="default"
              disabled={importing || loading || urlLoading || !listUrl.trim()}
              className="shrink-0 gap-2"
            >
              {urlLoading ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
              ) : (
                <Link2 className="h-3.5 w-3.5" />
              )}
              {urlLoading ? "Loading..." : "Load"}
            </Button>
          </div>
          <p className="text-[11px] text-[hsl(var(--muted-foreground))]">
            Public lists only.
          </p>
        </form>
      ) : (
        <div className="flex flex-wrap items-center gap-3">
          <Button
            variant="secondary"
            size="sm"
            onClick={() => void handleChooseFile()}
            disabled={importing || loading || urlLoading}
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
      )}

      {displayError && (
        <div className="flex items-start gap-2 rounded-md border border-red-500/30 bg-red-500/10 p-3 text-xs text-red-400">
          <AlertCircle className="h-4 w-4 shrink-0 mt-0.5" />
          <span>{displayError}</span>
        </div>
      )}

      {plan && archive && (
        <div
          className={cn(
            "space-y-4 rounded-xl border border-[hsl(var(--border))] bg-[hsl(var(--background))]/60 p-4",
            urlOnly && "space-y-5 p-5",
          )}
        >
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
            urlOnly ? (
              /* Dialog layout: list preview on top, save options underneath. */
              <div className="space-y-5">
                <div className="flex items-start gap-3">
                  <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl border border-[hsl(var(--border))] bg-[hsl(var(--card))]">
                    <Film className="h-4 w-4 text-emerald-400" />
                  </div>
                  <div className="min-w-0 flex-1 space-y-1">
                    <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
                      <div className="text-sm font-medium leading-snug text-[hsl(var(--foreground))]">
                        {singleListSource.name}
                      </div>
                      <span className="inline-flex shrink-0 items-center rounded-full border border-[hsl(var(--border))] bg-[hsl(var(--card))] px-2 py-0.5 text-[11px] tabular-nums text-[hsl(var(--muted-foreground))]">
                        {singleListCount} film{singleListCount === 1 ? "" : "s"}
                      </span>
                    </div>
                    {singleListSource.url && (
                      <a
                        href={singleListSource.url}
                        target="_blank"
                        rel="noreferrer"
                        className="inline-flex max-w-full items-center gap-1 text-[11px] text-[hsl(var(--muted-foreground))] transition-colors hover:text-[hsl(var(--foreground))]"
                      >
                        <Link2 className="h-3 w-3 shrink-0" />
                        <span className="truncate">{singleListSource.url}</span>
                      </a>
                    )}
                    {singleListSource.description && (
                      <p className="line-clamp-4 whitespace-pre-line pt-1.5 text-xs leading-relaxed text-[hsl(var(--muted-foreground))]">
                        {singleListSource.description}
                      </p>
                    )}
                  </div>
                </div>

                <div className="space-y-3 border-t border-[hsl(var(--border))] pt-4">
                  <div className="space-y-1.5">
                    <label className="block text-xs font-medium text-[hsl(var(--foreground))]">
                      Save to
                    </label>
                    <Select
                      size="default"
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
                  </div>
                  {singleListDestination === "import" && (
                    <label className="flex items-center gap-2 text-xs text-[hsl(var(--foreground))] cursor-pointer select-none">
                      <input
                        type="checkbox"
                        checked={Boolean(rankedLists[0])}
                        onChange={(e) => setListRanked(0, e.target.checked)}
                        disabled={importing || singleListCount === 0}
                        className="rounded border-[hsl(var(--border))] accent-[hsl(var(--primary))]"
                      />
                      Ranked list
                    </label>
                  )}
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
                {singleListDestination === "import" && (
                  <label className="flex items-center gap-2 text-[11px] text-[hsl(var(--muted-foreground))] cursor-pointer select-none">
                    <input
                      type="checkbox"
                      checked={Boolean(rankedLists[0])}
                      onChange={(e) => setListRanked(0, e.target.checked)}
                      disabled={importing || singleListCount === 0}
                      className="rounded border-[hsl(var(--border))] accent-[hsl(var(--primary))]"
                    />
                    Ranked list (otherwise standard)
                  </label>
                )}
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
            )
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
                        <>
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
                          {destination === "import" && (
                            <label className="flex items-center gap-1.5 text-[11px] text-[hsl(var(--muted-foreground))] cursor-pointer select-none">
                              <input
                                type="checkbox"
                                checked={Boolean(rankedLists[listIndex])}
                                onChange={(e) =>
                                  setListRanked(listIndex, e.target.checked)
                                }
                                disabled={importing || section.count === 0}
                                className="rounded border-[hsl(var(--border))] accent-[hsl(var(--primary))]"
                              />
                              Ranked
                            </label>
                          )}
                        </>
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

          {(showSkipExisting ||
            targeted ||
            selection.diary ||
            selection.reviews ||
            selectedFilms.length > 0) && (
            <div
              className={
                urlOnly
                  ? "space-y-3 border-t border-[hsl(var(--border))] pt-4"
                  : "space-y-2.5"
              }
            >
              {urlOnly && (
                <div className="text-xs font-medium text-[hsl(var(--foreground))]">
                  Options
                </div>
              )}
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

              {selectedFilms.length > 0 && (
                <div className="space-y-1.5">
                  <div className="flex flex-wrap items-center justify-between gap-3">
                    <span className="text-xs text-[hsl(var(--muted-foreground))]">
                      Films not found
                    </span>
                    <Select
                      size="sm"
                      className="w-full sm:w-60"
                      value={unmatchedMode}
                      onChange={(e) =>
                        setUnmatchedMode(e.target.value as "custom" | "skip")
                      }
                      disabled={importing}
                    >
                      <option value="custom">Save as custom movies</option>
                      <option value="skip">Skip them</option>
                    </Select>
                  </div>
                  {!urlOnly && (
                    <p className="text-[11px] text-[hsl(var(--muted-foreground))]">
                      {unmatchedMode === "skip"
                        ? "Films not on TMDB or in your library are skipped completely: no custom movie, no tracking, diary or list entry."
                        : "Films not on TMDB or in your library are saved as custom movies with details from their Letterboxd page."}
                    </p>
                  )}
                </div>
              )}

              {selectedFilms.length > 0 && (
                <div className="space-y-1">
                  <label className="flex items-center gap-2 text-xs text-[hsl(var(--foreground))] cursor-pointer select-none">
                    <input
                      type="checkbox"
                      checked={skipShortFilms}
                      onChange={(e) => setSkipShortFilms(e.target.checked)}
                      disabled={importing}
                      className="rounded border-[hsl(var(--border))] accent-[hsl(var(--primary))]"
                    />
                    Skip short films (under {SHORT_FILM_MAX_RUNTIME_MINUTES} min)
                  </label>
                  {!urlOnly && (
                    <p className="text-[11px] text-[hsl(var(--muted-foreground))]">
                      Shorts are left out completely — no custom movie, tracking,
                      diary or list entry. Runtimes are read from TMDB or the
                      film's Letterboxd page; films with an unknown runtime are kept.
                    </p>
                  )}
                </div>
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

          <div
            className={cn(
              "flex flex-wrap items-center gap-2",
              urlOnly && "border-t border-[hsl(var(--border))] pt-4",
            )}
          >
            <Button
              variant="default"
              size={urlOnly ? "default" : "sm"}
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
              Titles already in your library are matched locally without TMDB.
              Everything else is paced to stay under the shared TMDB rate limit,
              so matching many new films can take a while. Adding your own free
              TMDB API key in Settings removes the wait.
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
              {result.tmdbMatched} matched on TMDB
              {result.localMatched > 0
                ? ` · ${result.localMatched} already in library`
                : ""}{" "}
              · {result.localTitles.length} saved as custom movie
              {result.localTitles.length === 1 ? "" : "s"}
              {result.needsReviewCount > 0
                ? ` (${result.needsReviewCount} need${result.needsReviewCount === 1 ? "s" : ""} review)`
                : ""}
              {result.unmatchedSkipped > 0
                ? ` · ${result.unmatchedSkipped} skipped (no match)`
                : ""}
              {result.shortSkipped > 0
                ? ` · ${result.shortSkipped} short film${result.shortSkipped === 1 ? "" : "s"} skipped`
                : ""}
            </span>
          </div>

          {needsReview.length > 0 && (
            <div className="rounded-lg border border-amber-500/25 bg-amber-500/5 p-3 space-y-2">
              <div className="flex items-center gap-1.5 text-[11px] font-medium text-amber-200/90">
                <AlertCircle className="h-3.5 w-3.5 shrink-0" />
                <span>
                  Needs review ({needsReview.length}) — kept as custom movies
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
                        Keep custom movie
                      </Button>
                    </div>
                  </li>
                ))}
              </ul>
            </div>
          )}

          <div className="space-y-1 text-[11px] text-[hsl(var(--muted-foreground))]">
            {result.selection.watched && (
              <div>
                <span className="text-[hsl(var(--foreground))]">Watched:</span>{" "}
                {result.watched.imported} imported · {result.watched.skipped} skipped
                {result.watched.local > 0 ? ` · ${result.watched.local} local` : ""}
                {result.watched.failed > 0 ? ` · ${result.watched.failed} failed` : ""}
              </div>
            )}
            {result.selection.diary && (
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
            {result.selection.watchlist && (
              <div>
                <span className="text-[hsl(var(--foreground))]">Watchlist:</span>{" "}
                {result.watchlist.imported} imported · {result.watchlist.skipped} skipped
                {result.watchlist.local > 0 ? ` · ${result.watchlist.local} local` : ""}
                {result.watchlist.failed > 0
                  ? ` · ${result.watchlist.failed} failed`
                  : ""}
              </div>
            )}
            {result.selection.ratings && (
              <div>
                <span className="text-[hsl(var(--foreground))]">Ratings:</span>{" "}
                {result.ratings.applied} tiers applied · {result.ratings.skipped} skipped
                {result.ratings.local > 0 ? ` · ${result.ratings.local} local` : ""}
                {result.ratings.failed > 0 ? ` · ${result.ratings.failed} failed` : ""}
              </div>
            )}
            {result.selection.reviews && (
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
                Saved as custom movies ({result.localTitles.length})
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

          {result.skippedTitles.length > 0 && (
            <details className="text-[11px] text-[hsl(var(--muted-foreground))]">
              <summary className="cursor-pointer select-none">
                Skipped — no match ({result.skippedTitles.length})
              </summary>
              <ul className="mt-1.5 space-y-0.5 pl-4 list-disc">
                {result.skippedTitles.slice(0, 12).map((title, idx) => (
                  <li key={`${title}-${idx}`}>{title}</li>
                ))}
                {result.skippedTitles.length > 12 && (
                  <li>and {result.skippedTitles.length - 12} more…</li>
                )}
              </ul>
            </details>
          )}

          {result.shortTitles.length > 0 && (
            <details className="text-[11px] text-[hsl(var(--muted-foreground))]">
              <summary className="cursor-pointer select-none">
                Skipped — short films ({result.shortTitles.length})
              </summary>
              <ul className="mt-1.5 space-y-0.5 pl-4 list-disc">
                {result.shortTitles.slice(0, 12).map((title, idx) => (
                  <li key={`${title}-${idx}`}>{title}</li>
                ))}
                {result.shortTitles.length > 12 && (
                  <li>and {result.shortTitles.length - 12} more…</li>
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
