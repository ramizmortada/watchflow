import { useEffect, useMemo, useRef, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Command } from "cmdk";
import {
  Bookmark,
  BookOpen,
  CheckCheck,
  CircleDashed,
  Clock,
  Film,
  LayoutGrid,
  Library,
  Loader2,
  Pause,
  Play,
  Plus,
  RotateCcw,
  Search,
  Star,
  Tv,
  User,
  Users,
  X,
  XCircle,
} from "lucide-react";
import { api, localImageUrl } from "@/lib/api";
import {
  discoverDetailTargetFromItem,
  discoverLibraryRefFromItem,
  discoverLibraryRefFromTarget,
  ensureTrackedId,
  findDiscoverLibraryRow,
} from "@/app/discoverTitleActions";
import { EntryComposerDialog, type EntryComposerTarget } from "@/components/EntryComposerDialog";
import { SegmentedTabs } from "@/components/ui/segmented-tabs";
import { Select } from "@/components/ui/select";
import { PlannedPriorityIcon, TierIcon } from "@/components/ui/tier-badge";
import { Tooltip } from "@/components/ui/tooltip";
import { TIERS, TIER_CONFIG } from "@/lib/tiers";
import { rankByQuery, rerankByQuery } from "@/lib/fuzzy";
import {
  fetchDiscoverSearch,
  fetchPeopleSearch,
} from "@/lib/searchRecovery";
import { SearchCorrectionNote } from "@/components/SearchCorrectionNote";
import {
  loadRecentSearches,
  recentKey,
  recordRecentSearch,
  removeRecentSearch,
  saveRecentSearches,
  SEARCH_TABS,
  type RecentSearch,
  type RecentTarget,
  type SearchTab,
} from "./command-search/recents";
import {
  COMMAND_MEDIA_LIMIT,
  COMMAND_PEOPLE_LIMIT,
  TMDB_PEOPLE_ALL_MIN_LENGTH,
  TMDB_SEARCH_MIN_LENGTH,
  TMDB_SEARCH_QUERY_OPTIONS,
  discoverMediaQueryKey,
  mediaFuzzyFields,
  normalizeSearchText,
  tmdbPeopleQueryKey,
} from "@/lib/search";
import type {
  DiscoverDetailTarget,
  DiscoverItem,
  MediaItem,
  PlannedPriority,
  Tier,
  TmdbPersonSearchItem,
  TrackStatus,
} from "@/types";

const ACTIVE_TAB_KEY = "watchflow_cmd_active_tab";

function loadSavedTab(): SearchTab {
  try {
    const raw = localStorage.getItem(ACTIVE_TAB_KEY);
    if (raw && (SEARCH_TABS as string[]).includes(raw)) {
      return raw as SearchTab;
    }
  } catch {
    // ignore storage errors
  }
  return "all";
}

const SEARCH_TAB_LABELS: Record<SearchTab, string> = {
  all: "All",
  library: "Library",
  movie: "Movies",
  tv: "Shows",
  person: "People",
};

function libraryTargetFromItem(item: MediaItem): RecentTarget {
  return {
    kind: "library",
    id: item.id,
    title: item.title,
    year: item.year,
    mediaType: item.media_type === "tv" ? "tv" : "movie",
    posterLocalPath: item.poster_local_path,
  };
}

interface RecentDisplay {
  title: string;
  subtitle: string;
  posterUrl: string | null;
  fallback: "movie" | "tv" | "person" | "clock";
}

function describeRecent(recent: RecentSearch): RecentDisplay {
  const target = recent.target;
  if (target?.kind === "library") {
    const mt = target.mediaType === "tv" ? "TV Show" : "Movie";
    return {
      title: target.title,
      subtitle: target.year ? `${mt} · ${target.year}` : mt,
      posterUrl: localImageUrl(target.posterLocalPath),
      fallback: target.mediaType === "tv" ? "tv" : "movie",
    };
  }
  if (target?.kind === "discover") {
    const t = target.target;
    const mt = t.mediaType === "tv" ? "TV Show" : "Movie";
    return {
      title: t.title,
      subtitle: t.year ? `${mt} · ${t.year}` : mt,
      posterUrl: t.posterSrc,
      fallback: t.mediaType === "tv" ? "tv" : "movie",
    };
  }
  if (target?.kind === "person") {
    return {
      title: target.name,
      subtitle: "Person",
      posterUrl: null,
      fallback: "person",
    };
  }
  return {
    title: recent.query,
    subtitle: `Search in ${SEARCH_TAB_LABELS[recent.tab]}`,
    posterUrl: null,
    fallback: "clock",
  };
}

const ALL_LIBRARY_LIMIT = 6;
const ALL_TMDB_LIMIT = 8;
const ALL_PEOPLE_LIMIT = 5;
/** Library titles offered under the hint on tabs without results when the query is empty. */
const EMPTY_QUERY_LIBRARY_LIMIT = 8;

interface CommandSearchProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  items: MediaItem[];
  onSelect: (item: MediaItem) => void;
  onOpenDiscoverDetail: (target: DiscoverDetailTarget) => void;
  onOpenDirector: (director: string) => void;
  onCreateCustomTitle: (query: string) => void;
}

interface QuickActionTarget {
  key: string;
  libraryId: number | null;
  tmdbId: number | null;
  imdbId?: string | null;
  mediaType: "movie" | "tv";
  title: string;
  year: number | null;
  overview: string | null;
  posterLocalPath: string | null;
  trackStatus: TrackStatus;
  wantToWatch: boolean;
  plannedPriority: PlannedPriority | null;
  tier: Tier | null;
}

export function CommandSearch({
  open,
  onOpenChange,
  items,
  onSelect,
  onOpenDiscoverDetail,
  onOpenDirector,
  onCreateCustomTitle,
}: CommandSearchProps) {
  const queryClient = useQueryClient();
  const listRef = useRef<HTMLDivElement>(null);
  const [activeTab, setActiveTab] = useState<SearchTab>(loadSavedTab);

  useEffect(() => {
    try {
      localStorage.setItem(ACTIVE_TAB_KEY, activeTab);
    } catch {
      // ignore storage errors
    }
  }, [activeTab]);
  const [query, setQuery] = useState("");
  const [busyKey, setBusyKey] = useState<string | null>(null);
  // Set when the user clicks "Search ... instead" on a corrected remote
  // section: that section then shows TMDB's raw result for the original text.
  const [bypassCorrection, setBypassCorrection] = useState<{
    query: string;
    scope: "media" | "people";
  } | null>(null);
  const [composerTarget, setComposerTarget] = useState<EntryComposerTarget | null>(null);
  const [composerOpen, setComposerOpen] = useState(false);
  const [recentSearches, setRecentSearches] = useState<RecentSearch[]>(loadRecentSearches);

  function recordRecent(entry: RecentSearch) {
    setRecentSearches((prev) => {
      const next = recordRecentSearch(prev, entry);
      if (next !== prev) saveRecentSearches(next);
      return next;
    });
  }

  function clearRecent() {
    setRecentSearches([]);
    saveRecentSearches([]);
  }

  function removeRecent(key: string) {
    setRecentSearches((prev) => {
      const next = removeRecentSearch(prev, key);
      saveRecentSearches(next);
      return next;
    });
  }

  function openRecent(recent: RecentSearch) {
    // Re-opening a recent entry moves it back to the top, like a fresh visit.
    recordRecent(recent);
    const target = recent.target;
    if (target?.kind === "library") {
      const item = items.find((i) => i.id === target.id);
      if (item) {
        onSelect(item);
        onOpenChange(false);
        return;
      }
    } else if (target?.kind === "discover") {
      const matchedLib = findDiscoverLibraryRow(
        discoverLibraryRefFromTarget(target.target),
        items,
      );
      if (matchedLib) {
        onSelect(matchedLib);
      } else {
        onOpenDiscoverDetail(target.target);
      }
      onOpenChange(false);
      return;
    } else if (target?.kind === "person") {
      onOpenDirector(target.name);
      onOpenChange(false);
      return;
    }
    // Query-only entry (or the saved title is gone): re-run the search.
    if (recent.query) {
      setActiveTab(recent.tab);
      setQuery(recent.query);
    }
  }

  const filteredLibraryItems = useMemo(
    () => rankByQuery(items, query, mediaFuzzyFields).slice(0, 40).map((r) => r.item),
    [items, query],
  );

  useEffect(() => {
    if (!open) {
      setQuery("");
    }
  }, [open]);

  useEffect(() => {
    if (listRef.current) {
      listRef.current.scrollTop = 0;
    }
  }, [activeTab, query]);

  // Remote TMDB search goes through TanStack Query under shared, normalized
  // keys (docs/fuzzy-search-plan.md §6): cached results are reused across
  // palette reopen / tab switches, identical requests are deduped, and
  // trailing-space or case-only edits reuse the same cache entry. A trailing
  // 260 ms debounce sits in front of the remote queries; local ranking below
  // stays instant per keystroke.
  const trimmedQuery = useMemo(() => query.trim(), [query]);
  const normalizedQuery = useMemo(() => normalizeSearchText(query), [query]);
  const [debouncedNormalizedQuery, setDebouncedNormalizedQuery] = useState("");
  useEffect(() => {
    if (!open) {
      setDebouncedNormalizedQuery("");
      return;
    }
    const timer = window.setTimeout(
      () => setDebouncedNormalizedQuery(normalizedQuery),
      260,
    );
    return () => window.clearTimeout(timer);
  }, [normalizedQuery, open]);

  const debouncePending =
    open && normalizedQuery !== debouncedNormalizedQuery;
  const remoteQueryReady =
    debouncedNormalizedQuery.length >= TMDB_SEARCH_MIN_LENGTH;
  const mediaTypeParam: "all" | "movie" | "tv" | null =
    activeTab === "all"
      ? "all"
      : activeTab === "movie" || activeTab === "tv"
        ? activeTab
        : null;
  const mediaEnabled = open && remoteQueryReady && mediaTypeParam !== null;
  const peopleEnabled =
    open &&
    remoteQueryReady &&
    (activeTab === "person" ||
      (activeTab === "all" &&
        debouncedNormalizedQuery.length >= TMDB_PEOPLE_ALL_MIN_LENGTH));

  useEffect(() => {
    setBypassCorrection(null);
  }, [normalizedQuery, open]);

  const mediaBypass =
    bypassCorrection?.scope === "media" &&
    bypassCorrection.query === debouncedNormalizedQuery;
  const peopleBypass =
    bypassCorrection?.scope === "people" &&
    bypassCorrection.query === debouncedNormalizedQuery;

  // Library titles/directors/cast already in memory seed typo correction.
  const libraryVocabulary = useMemo(() => {
    const out: string[] = [];
    for (const item of items) {
      out.push(item.title);
      if (item.original_title) out.push(item.original_title);
      if (item.director) out.push(item.director);
      for (const name of item.cast_members ?? []) out.push(name);
    }
    return out;
  }, [items]);

  const mediaSearchQuery = useQuery({
    queryKey: discoverMediaQueryKey(
      debouncedNormalizedQuery,
      mediaTypeParam ?? "all",
      { page: 1, limit: COMMAND_MEDIA_LIMIT },
      { bypassCorrection: mediaBypass },
    ),
    queryFn: () =>
      fetchDiscoverSearch(
        queryClient,
        debouncedNormalizedQuery,
        mediaTypeParam ?? "all",
        { page: 1, limit: COMMAND_MEDIA_LIMIT },
        () => libraryVocabulary,
        { bypassCorrection: mediaBypass },
      ),
    enabled: mediaEnabled,
    ...TMDB_SEARCH_QUERY_OPTIONS,
  });

  const peopleSearchQuery = useQuery({
    queryKey: tmdbPeopleQueryKey(
      debouncedNormalizedQuery,
      1,
      COMMAND_PEOPLE_LIMIT,
      { bypassCorrection: peopleBypass },
    ),
    queryFn: () =>
      fetchPeopleSearch(
        queryClient,
        debouncedNormalizedQuery,
        1,
        COMMAND_PEOPLE_LIMIT,
        () => libraryVocabulary,
        { bypassCorrection: peopleBypass },
      ),
    enabled: peopleEnabled,
    ...TMDB_SEARCH_QUERY_OPTIONS,
  });

  const mediaCorrectedQuery =
    mediaEnabled && !debouncePending
      ? (mediaSearchQuery.data?.correctedQuery ?? null)
      : null;
  const peopleCorrectedQuery =
    peopleEnabled && !debouncePending
      ? (peopleSearchQuery.data?.correctedQuery ?? null)
      : null;

  // Rank TMDB rows by local relevance before they are sliced for display;
  // non-matching rows stay at the end in TMDB's original order. Hide the
  // previous query's rows while the debounce is still settling.
  const tmdbItems =
    mediaEnabled && !debouncePending
      ? rerankByQuery(
          mediaSearchQuery.data?.items ?? [],
          mediaCorrectedQuery ?? debouncedNormalizedQuery,
          (item) => ({
            title: item.title,
            director: item.director,
            genres: item.genres,
            year: item.year,
          }),
        )
      : [];
  const tmdbPeople =
    peopleEnabled && !debouncePending
      ? rerankByQuery(
          peopleSearchQuery.data?.items ?? [],
          peopleCorrectedQuery ?? debouncedNormalizedQuery,
          (person) => ({ title: person.name }),
        )
      : [];
  const isSearching =
    debouncePending ||
    (mediaEnabled && !debouncePending && mediaSearchQuery.isFetching) ||
    (peopleEnabled && !debouncePending && peopleSearchQuery.isFetching);
  const remoteQueryTooShort =
    trimmedQuery.length > 0 &&
    normalizedQuery.length < TMDB_SEARCH_MIN_LENGTH &&
    activeTab !== "library";

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape" && !composerOpen) onOpenChange(false);
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [open, composerOpen, onOpenChange]);

  async function refreshQueries() {
    await queryClient.invalidateQueries({ queryKey: ["media-list"] });
    await queryClient.invalidateQueries({ queryKey: ["filter-options"] });
    await queryClient.invalidateQueries({ queryKey: ["discover-media"] });
  }

  async function ensureLibraryId(
    target: QuickActionTarget,
    initialStatus?: TrackStatus,
    wantToWatch?: boolean,
  ): Promise<number> {
    return ensureTrackedId(
      api,
      {
        libraryId: target.libraryId,
        identity: {
          tmdbId: target.tmdbId,
          imdbId: target.imdbId ?? null,
          mediaType: target.mediaType,
          title: target.title,
          year: target.year,
          overview: target.overview,
        },
      },
      {
        status: initialStatus ?? "none",
        wantToWatch: wantToWatch ?? false,
      },
    );
  }

  async function handleQuickStatus(
    target: QuickActionTarget,
    nextStatus: TrackStatus | "revisit",
  ) {
    if (busyKey) return;
    setBusyKey(target.key);
    try {
      const status: TrackStatus = nextStatus === "revisit" ? "completed" : nextStatus;
      const options =
        nextStatus === "revisit"
          ? { wantToWatch: true }
          : nextStatus === "completed"
            ? { wantToWatch: false }
            : undefined;
      if (target.libraryId != null) {
        await api.setMediaStatus(target.libraryId, status, options);
      } else {
        await ensureLibraryId(target, status, options?.wantToWatch ?? false);
      }
      await refreshQueries();
    } finally {
      setBusyKey(null);
    }
  }

  async function handleQuickPlanned(
    target: QuickActionTarget,
    prio: PlannedPriority | "remove",
  ) {
    if (busyKey) return;
    setBusyKey(target.key);
    try {
      if (prio === "remove") {
        if (target.libraryId != null) {
          await api.setPlannedPriority(target.libraryId, null);
        }
      } else if (target.libraryId != null) {
        await api.setPlannedPriority(target.libraryId, prio);
      } else {
        const id = await ensureLibraryId(target, "planned", true);
        await api.setPlannedPriority(id, prio);
      }
      await refreshQueries();
    } finally {
      setBusyKey(null);
    }
  }

  async function handleQuickTier(target: QuickActionTarget, tier: Tier | "clear") {
    if (busyKey) return;
    setBusyKey(target.key);
    try {
      const nextTier = tier === "clear" ? null : tier;
      const id = await ensureLibraryId(target, "completed", false);
      await api.setMediaTier(id, nextTier);
      await refreshQueries();
    } finally {
      setBusyKey(null);
    }
  }

  async function handleQuickLog(target: QuickActionTarget) {
    if (busyKey) return;
    setBusyKey(target.key);
    try {
      const id = await ensureLibraryId(target, "none", false);
      await refreshQueries();
      setComposerTarget({
        mediaItemId: id,
        mediaType: target.mediaType,
        title: target.title,
        year: target.year,
        posterLocalPath: target.posterLocalPath,
        currentStatus: target.trackStatus,
        currentTier: target.tier,
      });
      setComposerOpen(true);
    } finally {
      setBusyKey(null);
    }
  }

  function renderQuickActions(target: QuickActionTarget) {
    const isBusy = busyKey === target.key;
    const isRevisit = target.trackStatus === "completed" && target.wantToWatch;
    const statusValue = isRevisit
      ? "revisit"
      : target.trackStatus === "in_progress" ||
          target.trackStatus === "completed" ||
          target.trackStatus === "on_hold" ||
          target.trackStatus === "dropped"
        ? target.trackStatus
        : "placeholder";
    const plannedValue =
      target.wantToWatch && target.plannedPriority
        ? target.plannedPriority
        : target.wantToWatch
          ? "normal"
          : "placeholder";
    const tierValue = target.tier ?? "placeholder";

    return (
      <div
        className="flex shrink-0 items-center gap-1"
        onClick={(e) => e.stopPropagation()}
        onMouseDown={(e) => e.stopPropagation()}
      >
        <Tooltip content="Log or Review" side="top">
          <button
            type="button"
            disabled={isBusy}
            onClick={(e) => {
              e.stopPropagation();
              handleQuickLog(target);
            }}
            className="flex h-7 w-7 items-center justify-center rounded-lg border border-[hsl(var(--border))] bg-[hsl(var(--card))] text-[hsl(var(--muted-foreground))] transition-colors hover:border-emerald-500/40 hover:text-emerald-400 disabled:opacity-50 cursor-pointer"
          >
            {isBusy ? (
              <Loader2 className="h-3.5 w-3.5 animate-spin" />
            ) : (
              <BookOpen className="h-3.5 w-3.5" />
            )}
          </button>
        </Tooltip>

        <Tooltip content="Set Status" side="top">
          <Select
            size="sm"
            align="right"
            iconOnly
            disabled={isBusy}
            value={statusValue}
            icons={{
              placeholder: <Plus className="h-3.5 w-3.5 text-[hsl(var(--muted-foreground))]" strokeWidth={1.75} />,
              in_progress: <Play className="h-3.5 w-3.5 fill-sky-400 text-sky-400" strokeWidth={1.75} />,
              completed: <CheckCheck className="h-3.5 w-3.5 text-[#4cc38a]" strokeWidth={1.75} />,
              revisit: <RotateCcw className="h-3.5 w-3.5 text-teal-400" strokeWidth={1.75} />,
              on_hold: <Pause className="h-3.5 w-3.5 text-violet-400" strokeWidth={1.75} />,
              dropped: <XCircle className="h-3.5 w-3.5 text-rose-400" strokeWidth={1.75} />,
              none: <CircleDashed className="h-3.5 w-3.5 text-[hsl(var(--muted-foreground))]" strokeWidth={1.75} />,
            }}
            onChange={(e) => {
              const val = e.target.value;
              if (val !== "placeholder") {
                handleQuickStatus(target, val as TrackStatus | "revisit");
              }
            }}
          >
            <option value="placeholder">Set Status</option>
            <option value="in_progress">Active</option>
            <option value="completed">
              {target.mediaType === "tv" ? "Completed" : "Watched"}
            </option>
            <option value="revisit">To Revisit</option>
            <option value="on_hold">On Hold</option>
            <option value="dropped">Dropped</option>
            {target.libraryId != null && <option value="none">Clear Status</option>}
          </Select>
        </Tooltip>

        <Tooltip content="Planned Priority" side="top">
          <Select
            size="sm"
            align="right"
            iconOnly
            disabled={isBusy}
            value={plannedValue}
            icons={{
              placeholder: <Bookmark className="h-3.5 w-3.5 text-[hsl(var(--muted-foreground))]" strokeWidth={1.75} />,
              up_next: <PlannedPriorityIcon priority="up_next" className="h-3.5 w-3.5 text-amber-400" />,
              high: <PlannedPriorityIcon priority="high" className="h-3.5 w-3.5 text-amber-400" />,
              normal: <PlannedPriorityIcon priority="normal" className="h-3.5 w-3.5 text-amber-400" />,
              remove: <X className="h-3.5 w-3.5 text-rose-400" />,
            }}
            onChange={(e) => {
              const val = e.target.value;
              if (val !== "placeholder") {
                handleQuickPlanned(target, val as PlannedPriority | "remove");
              }
            }}
          >
            <option value="placeholder">Add to Planned</option>
            <option value="up_next">Up Next</option>
            <option value="high">High Priority</option>
            <option value="normal">Someday</option>
            {target.wantToWatch && <option value="remove">Remove from Planned</option>}
          </Select>
        </Tooltip>

        <Tooltip content="Set Tier" side="top">
          <Select
            size="sm"
            align="right"
            iconOnly
            disabled={isBusy}
            value={tierValue}
            icons={{
              placeholder: <Star className="h-3.5 w-3.5 text-[hsl(var(--muted-foreground))]" strokeWidth={1.75} />,
              favorite: <TierIcon tier="favorite" className="h-3.5 w-3.5" />,
              loved: <TierIcon tier="loved" className="h-3.5 w-3.5" />,
              liked: <TierIcon tier="liked" className="h-3.5 w-3.5" />,
              mixed: <TierIcon tier="mixed" className="h-3.5 w-3.5" />,
              disliked: <TierIcon tier="disliked" className="h-3.5 w-3.5" />,
              clear: <X className="h-3.5 w-3.5 text-[hsl(var(--muted-foreground))]" />,
            }}
            onChange={(e) => {
              const val = e.target.value;
              if (val !== "placeholder") {
                handleQuickTier(target, val as Tier | "clear");
              }
            }}
          >
            <option value="placeholder">Set Tier</option>
            {TIERS.map((tier) => (
              <option key={tier} value={tier}>
                {TIER_CONFIG[tier].label}
              </option>
            ))}
            {target.tier && <option value="clear">Clear Rating</option>}
          </Select>
        </Tooltip>
      </div>
    );
  }

  function matchedLibraryItem(item: DiscoverItem): MediaItem | undefined {
    return findDiscoverLibraryRow(discoverLibraryRefFromItem(item), items);
  }

  function selectLibraryItem(item: MediaItem) {
    recordRecent({ tab: activeTab, query, target: libraryTargetFromItem(item) });
    onSelect(item);
    onOpenChange(false);
  }

  function selectTmdbItem(item: DiscoverItem) {
    const matchedLib = matchedLibraryItem(item);
    const target = discoverDetailTargetFromItem(item);
    recordRecent({
      tab: activeTab,
      query,
      target: matchedLib
        ? libraryTargetFromItem(matchedLib)
        : { kind: "discover", target },
    });
    if (matchedLib) {
      onSelect(matchedLib);
    } else {
      onOpenDiscoverDetail(target);
    }
    onOpenChange(false);
  }

  function selectPerson(person: TmdbPersonSearchItem) {
    recordRecent({
      tab: activeTab,
      query,
      target: { kind: "person", name: person.name },
    });
    onOpenDirector(person.name);
    onOpenChange(false);
  }

  function renderLibraryRow(item: MediaItem) {
    const posterUrl = localImageUrl(item.poster_local_path);
    const mt = item.media_type === "tv" ? "tv" : "movie";
    return (
      <Command.Item
        key={`lib-${item.id}`}
        value={`lib-${item.id}`}
        onSelect={() => selectLibraryItem(item)}
        className="flex items-center justify-between gap-3 rounded-xl px-3 py-2 text-sm aria-selected:bg-[hsl(var(--accent))] cursor-pointer"
      >
        <div className="flex items-center gap-3.5 min-w-0">
          <div className="h-14 w-10 shrink-0 overflow-hidden rounded-md border border-[hsl(var(--border))] bg-zinc-900 flex items-center justify-center">
            {posterUrl ? (
              <img
                src={posterUrl}
                alt={item.title}
                loading="lazy"
                className="h-full w-full object-cover"
              />
            ) : item.media_type === "tv" ? (
              <Tv
                className="h-4 w-4 text-[hsl(var(--muted-foreground))]"
                strokeWidth={1.5}
              />
            ) : (
              <Film
                className="h-4 w-4 text-[hsl(var(--muted-foreground))]"
                strokeWidth={1.5}
              />
            )}
          </div>
          <div className="min-w-0">
            <div className="flex items-center gap-2 truncate tabular-nums">
              <span className="font-medium truncate">{item.title}</span>
              {item.year && (
                <span className="text-xs text-[hsl(var(--muted-foreground))]">
                  ({item.year})
                </span>
              )}
            </div>
            <div className="mt-0.5 flex items-center gap-2 text-xs text-[hsl(var(--muted-foreground))] truncate">
              <span>{item.media_type === "tv" ? "TV Show" : "Movie"}</span>
              {item.director && <span>· {item.director}</span>}
              {item.genres.length > 0 && (
                <span className="hidden sm:inline">
                  · {item.genres.slice(0, 2).join(", ")}
                </span>
              )}
            </div>
          </div>
        </div>
        {renderQuickActions({
          key: `lib-${item.id}`,
          libraryId: item.id,
          tmdbId: item.tmdb_id,
          mediaType: mt,
          title: item.title,
          year: item.year,
          overview: item.overview,
          posterLocalPath: item.poster_local_path,
          trackStatus: item.track_status ?? "none",
          wantToWatch: Boolean(item.want_to_watch),
          plannedPriority: item.planned_priority ?? null,
          tier: item.tier ?? null,
        })}
      </Command.Item>
    );
  }

  function renderTmdbRow(item: DiscoverItem) {
    const matchedLib = matchedLibraryItem(item);
    const rowId = `tmdb-${item.media_type}-${item.imdb_id ?? item.tmdb_id}-${item.title}`;
    return (
      <Command.Item
        key={rowId}
        value={rowId}
        onSelect={() => selectTmdbItem(item)}
        className="flex items-center justify-between gap-3 rounded-xl px-3 py-2 text-sm aria-selected:bg-[hsl(var(--accent))] cursor-pointer"
      >
        <div className="flex items-center gap-3.5 min-w-0">
          <div className="h-14 w-10 shrink-0 overflow-hidden rounded-md border border-[hsl(var(--border))] bg-zinc-900 flex items-center justify-center">
            {item.poster_url ? (
              <img
                src={item.poster_url}
                alt={item.title}
                onError={(e) => {
                  e.currentTarget.style.display = "none";
                }}
                className="h-full w-full object-cover"
              />
            ) : item.media_type === "tv" ? (
              <Tv className="h-4 w-4 text-[hsl(var(--muted-foreground))]" />
            ) : (
              <Film className="h-4 w-4 text-[hsl(var(--muted-foreground))]" />
            )}
          </div>
          <div className="min-w-0">
            <div className="flex items-center gap-2 truncate tabular-nums">
              <span className="font-medium truncate">{item.title}</span>
              {item.year && (
                <span className="text-xs text-[hsl(var(--muted-foreground))]">
                  ({item.year})
                </span>
              )}
            </div>
            <div className="mt-0.5 flex items-center gap-2 text-xs text-[hsl(var(--muted-foreground))] truncate">
              <span>{item.media_type === "tv" ? "TV Show" : "Movie"}</span>
              {item.director && <span>· {item.director}</span>}
              {item.genres.length > 0 && (
                <span className="hidden sm:inline">
                  · {item.genres.slice(0, 2).join(", ")}
                </span>
              )}
            </div>
          </div>
        </div>
        {renderQuickActions({
          key: `tmdb-${item.media_type}-${item.tmdb_id}`,
          libraryId: matchedLib?.id ?? item.in_library_id ?? null,
          tmdbId: item.tmdb_id,
          mediaType: item.media_type,
          title: item.title,
          year: item.year,
          overview: item.overview,
          posterLocalPath: matchedLib?.poster_local_path ?? null,
          trackStatus: (matchedLib?.track_status ??
            item.track_status ??
            "none") as TrackStatus,
          wantToWatch: Boolean(
            matchedLib?.want_to_watch ?? item.want_to_watch,
          ),
          plannedPriority: (matchedLib?.planned_priority ??
            item.planned_priority ??
            null) as PlannedPriority | null,
          tier: (matchedLib?.tier ?? item.tier ?? null) as Tier | null,
        })}
      </Command.Item>
    );
  }

  function renderPersonRow(person: TmdbPersonSearchItem) {
    return (
      <Command.Item
        key={`person-${person.tmdb_id}`}
        value={`person-${person.tmdb_id}`}
        onSelect={() => selectPerson(person)}
        className="flex items-center justify-between gap-3 rounded-xl px-3 py-2 text-sm aria-selected:bg-[hsl(var(--accent))] cursor-pointer"
      >
        <div className="flex items-center gap-3.5 min-w-0">
          <div className="h-12 w-12 shrink-0 overflow-hidden rounded-full border border-[hsl(var(--border))] bg-zinc-900 flex items-center justify-center">
            {person.profile_url ? (
              <img
                src={person.profile_url}
                alt={person.name}
                className="h-full w-full object-cover"
              />
            ) : (
              <User className="h-5 w-5 text-[hsl(var(--muted-foreground))]" />
            )}
          </div>
          <div className="min-w-0">
            <div className="font-medium truncate">{person.name}</div>
            <div className="mt-0.5 flex items-center gap-2 text-xs text-[hsl(var(--muted-foreground))] truncate">
              {person.department && (
                <span className="text-amber-400">{person.department}</span>
              )}
              {person.known_for.length > 0 && (
                <span className="truncate">
                  · {person.known_for.join(", ")}
                </span>
              )}
            </div>
          </div>
        </div>
      </Command.Item>
    );
  }

  function renderLoadingRows(label: string) {
    return (
      <div role="status" aria-live="polite" className="space-y-1">
        <div className="flex items-center gap-2 px-3 py-2 text-xs text-[hsl(var(--muted-foreground))]">
          <Loader2 className="h-3.5 w-3.5 animate-spin" />
          {label}
        </div>
        {[0, 1, 2].map((i) => (
          <div
            key={i}
            className="flex items-center gap-3.5 rounded-xl px-3 py-2"
          >
            <div className="h-14 w-10 shrink-0 animate-pulse rounded-md border border-[hsl(var(--border))] bg-[hsl(var(--accent))]/60" />
            <div className="min-w-0 flex-1 space-y-2">
              <div className="h-3.5 w-2/5 animate-pulse rounded bg-[hsl(var(--accent))]/70" />
              <div className="h-3 w-1/4 animate-pulse rounded bg-[hsl(var(--accent))]/50" />
            </div>
          </div>
        ))}
      </div>
    );
  }

  function renderEmptyQueryLibrary() {
    return (
      <>
        {filteredLibraryItems
          .slice(0, EMPTY_QUERY_LIBRARY_LIMIT)
          .map((item) => renderLibraryRow(item))}
      </>
    );
  }

  function openCreateCustomTitle(searchQuery: string) {
    const clean = searchQuery.trim();
    if (!clean) return;
    recordRecent({ tab: activeTab, query: clean });
    onOpenChange(false);
    onCreateCustomTitle(clean);
  }

  // Only offered when the search finds nothing, so an existing title is never
  // duplicated by a custom one.
  function renderCreateCustomRow() {
    if (!trimmedQuery) return null;
    return (
      <>
        <div className="my-2" />
        <Command.Item
          key="create-custom-title"
          value="__create_custom_title__"
          onSelect={() => openCreateCustomTitle(trimmedQuery)}
          className="flex items-center gap-3 rounded-xl border border-dashed border-[hsl(var(--primary))]/50 bg-[hsl(var(--primary))]/[0.06] px-3 py-3 text-sm aria-selected:bg-[hsl(var(--accent))] cursor-pointer"
        >
          <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg border border-dashed border-[hsl(var(--border))] text-[hsl(var(--muted-foreground))]">
            <Plus className="h-4 w-4" />
          </span>
          <span className="min-w-0 flex-1">
            <span className="block truncate font-medium">
              Create custom movie "{trimmedQuery}"
            </span>
            <span className="block text-xs text-[hsl(var(--muted-foreground))]">
              Movie · added to your library only
            </span>
          </span>
        </Command.Item>
      </>
    );
  }

  if (!open) return null;

  const allLibraryItems = filteredLibraryItems.slice(0, ALL_LIBRARY_LIMIT);
  const allTmdbItems = tmdbItems.slice(0, ALL_TMDB_LIMIT);
  const allTmdbPeople = tmdbPeople.slice(0, ALL_PEOPLE_LIMIT);
  const hasSelectableResults =
    activeTab === "library"
      ? filteredLibraryItems.length > 0
      : activeTab === "all"
        ? filteredLibraryItems.length > 0 ||
          tmdbItems.length > 0 ||
          tmdbPeople.length > 0
        : activeTab === "person"
          ? tmdbPeople.length > 0
          : tmdbItems.length > 0;

  const placeholder =
    activeTab === "library"
      ? "Search your library..."
      : activeTab === "all"
        ? "Search library, TMDB movies, shows & people..."
        : activeTab === "movie"
          ? "Search TMDB movies..."
          : activeTab === "tv"
            ? "Search TMDB shows..."
            : "Search directors & people...";

  return (
    <div
      className="fixed inset-0 z-50 flex items-start justify-center bg-black/75 pt-[12vh] p-4"
      onClick={() => onOpenChange(false)}
    >
      <Command
        shouldFilter={false}
        onClick={(e) => e.stopPropagation()}
        className="w-full max-w-2xl overflow-hidden rounded-2xl border border-[hsl(var(--border))] bg-[hsl(var(--card))] shadow-[0_24px_64px_rgba(0,0,0,0.65)]"
      >
        <div className="flex items-center border-b border-[hsl(var(--border))] px-4">
          <Search className="mr-3 h-4 w-4 text-[hsl(var(--muted-foreground))]" />
          <Command.Input
            autoFocus
            value={query}
            onValueChange={setQuery}
            onKeyDown={(e) => {
              // Selected results record their own target page; a bare query
              // only becomes a recent entry when nothing matched.
              if (e.key === "Enter" && trimmedQuery && !hasSelectableResults) {
                recordRecent({ tab: activeTab, query: trimmedQuery });
              }
            }}
            placeholder={placeholder}
            className="h-12 w-full bg-transparent text-sm text-[hsl(var(--foreground))] placeholder:text-[hsl(var(--muted-foreground))] focus:outline-none"
          />
          {isSearching && (
            <Loader2 className="ml-2 h-4 w-4 shrink-0 animate-spin text-[hsl(var(--muted-foreground))]" />
          )}
        </div>

        {/* Tab Bar */}
        <div className="border-b border-[hsl(var(--border))] bg-[hsl(var(--background))]/50 px-3 py-2">
          <SegmentedTabs
            ariaLabel="Search category"
            value={activeTab}
            onChange={setActiveTab}
            fullWidth
            items={[
              { id: "all", label: "All", Icon: LayoutGrid },
              { id: "library", label: "Library", Icon: Library },
              { id: "movie", label: "Movies", Icon: Film },
              { id: "tv", label: "Shows", Icon: Tv },
              { id: "person", label: "People", Icon: Users },
            ]}
          />
        </div>

        <Command.List
          ref={listRef}
          className="min-h-[20rem] max-h-[30rem] overflow-y-auto p-2.5 space-y-1"
        >
          {!query.trim() && recentSearches.length > 0 && (
            <div className="pb-1">
              <div className="flex items-center justify-between px-2 pb-1">
                <span className="text-[11px] font-semibold uppercase tracking-wider text-[hsl(var(--muted-foreground))]">
                  Recent
                </span>
                <button
                  type="button"
                  onClick={(e) => {
                    e.stopPropagation();
                    clearRecent();
                  }}
                  onMouseDown={(e) => e.stopPropagation()}
                  className="rounded px-1.5 py-0.5 text-xs text-[hsl(var(--muted-foreground))] transition-colors hover:text-[hsl(var(--foreground))] cursor-pointer"
                >
                  Clear
                </button>
              </div>
              {recentSearches.map((recent) => {
                const info = describeRecent(recent);
                const key = recentKey(recent);
                return (
                  <Command.Item
                    key={key}
                    value={`recent-${key}`}
                    onSelect={() => openRecent(recent)}
                    className="flex items-center justify-between gap-3 rounded-xl px-3 py-2 text-sm aria-selected:bg-[hsl(var(--accent))] cursor-pointer"
                  >
                    <div className="flex items-center gap-3.5 min-w-0">
                      {info.fallback === "clock" ? (
                        <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-lg border border-[hsl(var(--border))] bg-[hsl(var(--background))]">
                          <Clock
                            className="h-4 w-4 text-[hsl(var(--muted-foreground))]"
                            strokeWidth={1.5}
                          />
                        </div>
                      ) : info.fallback === "person" ? (
                        <div className="flex h-10 w-10 shrink-0 items-center justify-center overflow-hidden rounded-full border border-[hsl(var(--border))] bg-zinc-900">
                          <User
                            className="h-4 w-4 text-[hsl(var(--muted-foreground))]"
                            strokeWidth={1.5}
                          />
                        </div>
                      ) : (
                        <div className="h-14 w-10 shrink-0 overflow-hidden rounded-md border border-[hsl(var(--border))] bg-zinc-900 flex items-center justify-center">
                          {info.posterUrl ? (
                            <img
                              src={info.posterUrl}
                              alt={info.title}
                              loading="lazy"
                              className="h-full w-full object-cover"
                            />
                          ) : info.fallback === "tv" ? (
                            <Tv
                              className="h-4 w-4 text-[hsl(var(--muted-foreground))]"
                              strokeWidth={1.5}
                            />
                          ) : (
                            <Film
                              className="h-4 w-4 text-[hsl(var(--muted-foreground))]"
                              strokeWidth={1.5}
                            />
                          )}
                        </div>
                      )}
                      <div className="min-w-0">
                        <div className="font-medium truncate">{info.title}</div>
                        <div className="mt-0.5 text-xs text-[hsl(var(--muted-foreground))] truncate">
                          {info.subtitle}
                        </div>
                      </div>
                    </div>
                    <div className="flex items-center gap-1.5 shrink-0">
                      {recent.tab !== activeTab && (
                        <span className="shrink-0 rounded border border-[hsl(var(--border))] px-1.5 py-0.5 text-[10px] text-[hsl(var(--muted-foreground))]">
                          {SEARCH_TAB_LABELS[recent.tab]}
                        </span>
                      )}
                      <button
                        type="button"
                        aria-label={`Remove ${info.title} from recent searches`}
                        onClick={(e) => {
                          e.stopPropagation();
                          removeRecent(key);
                        }}
                        onMouseDown={(e) => e.stopPropagation()}
                        className="rounded p-1 text-[hsl(var(--muted-foreground))] opacity-60 transition hover:bg-white/10 hover:text-[hsl(var(--foreground))] hover:opacity-100 cursor-pointer"
                      >
                        <X className="h-3.5 w-3.5" />
                      </button>
                    </div>
                  </Command.Item>
                );
              })}
              <div className="mx-1 my-1 border-b border-[hsl(var(--border))]" />
            </div>
          )}
          {activeTab === "library" && (
            <>
              {filteredLibraryItems.length === 0 ? (
                <div className="py-10 text-center text-sm text-[hsl(var(--muted-foreground))]">
                  {trimmedQuery ? "No matching titles found" : "Your library is empty"}
                </div>
              ) : (
                filteredLibraryItems.map((item) => renderLibraryRow(item))
              )}
            </>
          )}

          {activeTab === "all" && (
            <>
              {!trimmedQuery ? (
                renderEmptyQueryLibrary()
              ) : isSearching &&
                filteredLibraryItems.length === 0 &&
                tmdbItems.length === 0 &&
                tmdbPeople.length === 0 ? (
                renderLoadingRows("Searching your library, TMDB, and people...")
              ) : remoteQueryTooShort &&
                filteredLibraryItems.length === 0 &&
                tmdbItems.length === 0 &&
                tmdbPeople.length === 0 ? (
                <div className="py-10 text-center text-sm text-[hsl(var(--muted-foreground))]">
                  Keep typing to search TMDB...
                </div>
              ) : !isSearching &&
                filteredLibraryItems.length === 0 &&
                tmdbItems.length === 0 &&
                tmdbPeople.length === 0 ? (
                <div className="py-10 text-center text-sm text-[hsl(var(--muted-foreground))]">
                  No results found for "{trimmedQuery}"
                </div>
              ) : (
                <>
                  {allLibraryItems.length > 0 && (
                    <div>
                      <div className="px-2 pb-1 text-[11px] font-semibold uppercase tracking-wider text-[hsl(var(--muted-foreground))]">
                        Library
                      </div>
                      {allLibraryItems.map((item) => renderLibraryRow(item))}
                    </div>
                  )}
                  {allTmdbItems.length > 0 && (
                    <div className={allLibraryItems.length > 0 ? "pt-1" : undefined}>
                      <div className="px-2 pb-1 text-[11px] font-semibold uppercase tracking-wider text-[hsl(var(--muted-foreground))]">
                        Movies &amp; Shows
                      </div>
                      {mediaCorrectedQuery && (
                        <SearchCorrectionNote
                          correctedQuery={mediaCorrectedQuery}
                          originalQuery={trimmedQuery}
                          onSearchOriginal={() => {
                            setQuery(trimmedQuery);
                            setBypassCorrection({
                              query: debouncedNormalizedQuery,
                              scope: "media",
                            });
                          }}
                          className="px-3 pb-1.5"
                        />
                      )}
                      {allTmdbItems.map((item) => renderTmdbRow(item))}
                    </div>
                  )}
                  {allTmdbPeople.length > 0 && (
                    <div
                      className={
                        allLibraryItems.length > 0 || allTmdbItems.length > 0
                          ? "pt-1"
                          : undefined
                      }
                    >
                      <div className="px-2 pb-1 text-[11px] font-semibold uppercase tracking-wider text-[hsl(var(--muted-foreground))]">
                        People
                      </div>
                      {peopleCorrectedQuery && (
                        <SearchCorrectionNote
                          correctedQuery={peopleCorrectedQuery}
                          originalQuery={trimmedQuery}
                          onSearchOriginal={() => {
                            setQuery(trimmedQuery);
                            setBypassCorrection({
                              query: debouncedNormalizedQuery,
                              scope: "people",
                            });
                          }}
                          className="px-3 pb-1.5"
                        />
                      )}
                      {allTmdbPeople.map((person) => renderPersonRow(person))}
                    </div>
                  )}
                  {isSearching &&
                    allTmdbItems.length === 0 &&
                    allTmdbPeople.length === 0 && (
                      <div className="pt-1">
                        {renderLoadingRows("Searching TMDB movies, shows, and people...")}
                      </div>
                    )}
                </>
              )}
            </>
          )}

          {(activeTab === "movie" || activeTab === "tv") && (
            <>
              {!trimmedQuery ? (
                renderEmptyQueryLibrary()
              ) : remoteQueryTooShort ? (
                <div className="py-10 text-center text-sm text-[hsl(var(--muted-foreground))]">
                  Keep typing to search TMDB...
                </div>
              ) : isSearching ? (
                renderLoadingRows(
                  `Searching TMDB ${activeTab === "movie" ? "movies" : "shows"}...`,
                )
              ) : tmdbItems.length === 0 ? (
                <div className="py-10 text-center text-sm text-[hsl(var(--muted-foreground))]">
                  No TMDB {activeTab === "movie" ? "movies" : "shows"} found for "{trimmedQuery}"
                </div>
              ) : (
                <>
                  {mediaCorrectedQuery && (
                    <SearchCorrectionNote
                      correctedQuery={mediaCorrectedQuery}
                      originalQuery={trimmedQuery}
                      onSearchOriginal={() => {
                        setQuery(trimmedQuery);
                        setBypassCorrection({
                          query: debouncedNormalizedQuery,
                          scope: "media",
                        });
                      }}
                      className="px-3 pb-2"
                    />
                  )}
                  {tmdbItems.map((item) => renderTmdbRow(item))}
                </>
              )}
            </>
          )}

          {activeTab === "person" && (
            <>
              {!trimmedQuery ? (
                renderEmptyQueryLibrary()
              ) : remoteQueryTooShort ? (
                <div className="py-10 text-center text-sm text-[hsl(var(--muted-foreground))]">
                  Keep typing to search people...
                </div>
              ) : isSearching ? (
                renderLoadingRows("Searching people...")
              ) : tmdbPeople.length === 0 ? (
                <div className="py-10 text-center text-sm text-[hsl(var(--muted-foreground))]">
                  No people found for "{trimmedQuery}"
                </div>
              ) : (
                <>
                  {peopleCorrectedQuery && (
                    <SearchCorrectionNote
                      correctedQuery={peopleCorrectedQuery}
                      originalQuery={trimmedQuery}
                      onSearchOriginal={() => {
                        setQuery(trimmedQuery);
                        setBypassCorrection({
                          query: debouncedNormalizedQuery,
                          scope: "people",
                        });
                      }}
                      className="px-3 pb-2"
                    />
                  )}
                  {tmdbPeople.map((person) => renderPersonRow(person))}
                </>
              )}
            </>
          )}

          {!hasSelectableResults && renderCreateCustomRow()}
        </Command.List>
      </Command>

      {composerTarget && (
        <EntryComposerDialog
          open={composerOpen}
          onOpenChange={setComposerOpen}
          target={composerTarget}
          onSaved={() => {
            refreshQueries();
          }}
        />
      )}
    </div>
  );
}
