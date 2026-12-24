import { useEffect, useMemo, useState } from "react";
import { keepPreviousData, useQuery, useQueryClient } from "@tanstack/react-query";
import { ArrowUpDown, Plus, Search, Settings, X } from "lucide-react";
import { api } from "@/lib/api";
import { OFFICIAL_GENRES, normalizeGenreNames } from "@/lib/genres";
import { discoverDetailTargetFromItem } from "@/app/discoverTitleActions";
import type { DiscoverDetailTarget, DiscoverItem, TorrentItem } from "@/types";
import { MediaCard, mediaFromDiscoverItem } from "@/components/MediaCard";
import { MediaGridSkeleton } from "@/components/ui/skeleton";
import { DiscoverContextMenu } from "@/components/DiscoverContextMenu";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Select } from "@/components/ui/select";
import {
  StorageFilterSelect,
  type StorageFilter,
} from "@/components/ui/storage-filter-select";
import { StatusFilterSelect } from "@/components/ui/status-filter-select";
import { FacetCombobox } from "@/components/ui/facet-combobox";
import { GenreMultiSelect } from "@/components/ui/genre-multi-select";
import { YearDecadePicker } from "@/components/ui/year-decade-picker";
import { Toast, useToast } from "@/components/ui/toast";
import { Tooltip } from "@/components/ui/tooltip";
import { PaginationBar } from "@/components/ui/pagination-bar";
import { cn } from "@/lib/utils";
import { TMDB_COUNTRY_OPTIONS, TMDB_LANGUAGE_OPTIONS } from "@/lib/tmdbFacets";
import { matchesStatusFilter } from "@/lib/mediaStatus";
import {
  TMDB_SEARCH_QUERY_OPTIONS,
  discoverMediaQueryKey,
  normalizeSearchText,
} from "@/lib/search";
import { rerankByQuery } from "@/lib/fuzzy";
import { fetchDiscoverSearch } from "@/lib/searchRecovery";
import { SearchCorrectionNote } from "@/components/SearchCorrectionNote";

interface DiscoverViewProps {
  mediaType: "all" | "movie" | "tv";
  query: string;
  onQueryChange: (q: string) => void;
  submittedQuery: string;
  onSubmitQuery: (q: string) => void;
  onOpenSettings: () => void;
  onOpenMedia: (id: number) => void;
  onOpenDiscoverDetail: (target: DiscoverDetailTarget) => void;
  onOpenDirector?: (director: string) => void;
  onLibraryContextMenu?: (e: React.MouseEvent, mediaId: number) => void;
  onDiscoverContextMenu?: (e: React.MouseEvent, item: DiscoverItem) => void;
  onCreateCustomTitle?: (query: string) => void;
}

const DISCOVER_FILTERS_KEY = "watchflow_discover_filters";

type DiscoverSort =
  | "popularity.desc"
  | "vote_average.desc"
  | "primary_release_date.desc"
  | "vote_count.desc";

interface SavedDiscoverFilters {
  mediaType: "all" | "movie" | "tv";
  storageFilter: StorageFilter;
  trackStatusFilter: string;
  genres: string[];
  year: string;
  sortBy: DiscoverSort;
  language: string;
  country: string;
}

function loadSavedDiscoverFilters(): SavedDiscoverFilters {
  const defaults: SavedDiscoverFilters = {
    mediaType: "all",
    storageFilter: "all",
    trackStatusFilter: "all",
    genres: [],
    year: "all",
    sortBy: "popularity.desc",
    language: "all",
    country: "all",
  };
  try {
    const raw = localStorage.getItem(DISCOVER_FILTERS_KEY);
    if (!raw) return defaults;
    const p = JSON.parse(raw) as Partial<SavedDiscoverFilters>;
    const validSorts: DiscoverSort[] = [
      "popularity.desc",
      "vote_average.desc",
      "primary_release_date.desc",
      "vote_count.desc",
    ];
    return {
      mediaType: p.mediaType ?? "all",
      storageFilter: p.storageFilter ?? "all",
      trackStatusFilter: typeof p.trackStatusFilter === "string" ? p.trackStatusFilter : "all",
      genres: Array.isArray(p.genres)
        ? normalizeGenreNames(p.genres.filter((g): g is string => typeof g === "string"))
        : [],
      year: typeof p.year === "string" ? p.year : "all",
      sortBy: p.sortBy && validSorts.includes(p.sortBy) ? p.sortBy : "popularity.desc",
      language: typeof p.language === "string" ? p.language : "all",
      country: typeof p.country === "string" ? p.country : "all",
    };
  } catch {
    return defaults;
  }
}

export function DiscoverView({
  mediaType,
  query,
  onQueryChange,
  submittedQuery,
  onSubmitQuery,
  onOpenSettings,
  onOpenMedia,
  onOpenDiscoverDetail,
  onOpenDirector,
  onLibraryContextMenu,
  onDiscoverContextMenu,
  onCreateCustomTitle,
}: DiscoverViewProps) {
  const queryClient = useQueryClient();
  const [initialFilters] = useState<SavedDiscoverFilters>(() => loadSavedDiscoverFilters());
  const [storageFilter, setStorageFilter] = useState<
    "all" | "on_disk" | "not_on_disk" | "downloads" | "wishlist"
  >(initialFilters.storageFilter);
  const [trackStatusFilter, setTrackStatusFilter] = useState<string>(
    initialFilters.trackStatusFilter,
  );
  const [selectedGenres, setSelectedGenres] = useState<string[]>(initialFilters.genres);
  const [selectedYear, setSelectedYear] = useState<string>(initialFilters.year);
  const [sortBy, setSortBy] = useState<DiscoverSort>(initialFilters.sortBy);
  const [selectedLanguage, setSelectedLanguage] = useState<string>(initialFilters.language);
  const [selectedCountry, setSelectedCountry] = useState<string>(initialFilters.country);
  const [page, setPage] = useState(1);
  // Set when the user clicks "Search ... instead" on a corrected search: the
  // next query for this text skips auto-correction and shows TMDB's raw result.
  const [bypassCorrectionFor, setBypassCorrectionFor] = useState<string | null>(
    null,
  );

  useEffect(() => {
    setPage(1);
    setBypassCorrectionFor(null);
  }, [submittedQuery, mediaType, selectedYear, selectedGenres, sortBy, selectedLanguage, selectedCountry]);

  useEffect(() => {
    try {
      const payload: SavedDiscoverFilters = {
        mediaType,
        storageFilter,
        trackStatusFilter,
        genres: selectedGenres,
        year: selectedYear,
        sortBy,
        language: selectedLanguage,
        country: selectedCountry,
      };
      localStorage.setItem(DISCOVER_FILTERS_KEY, JSON.stringify(payload));
    } catch {
      // ignore storage errors
    }
  }, [mediaType, storageFilter, trackStatusFilter, selectedGenres, selectedYear, sortBy, selectedLanguage, selectedCountry]);
  const { toast, showToast } = useToast(3500);
  const [togglingId, setTogglingId] = useState<string | null>(null);
  const [contextMenu, setContextMenu] = useState<{
    x: number;
    y: number;
    item: DiscoverItem;
  } | null>(null);

  const openDiscoverItem = (item: DiscoverItem) => {
    onOpenDiscoverDetail(discoverDetailTargetFromItem(item));
  };

  // Normalize once so case/whitespace-only differences hit the same cache
  // entry and never trigger a new TMDB request.
  const normalizedSubmittedQuery = normalizeSearchText(submittedQuery);
  const discoverParams = {
    page,
    year: selectedYear !== "all" ? selectedYear : undefined,
    genres: selectedGenres.length > 0 ? selectedGenres : undefined,
    sortBy: !normalizedSubmittedQuery ? sortBy : undefined,
    language:
      !normalizedSubmittedQuery && selectedLanguage !== "all"
        ? selectedLanguage
        : undefined,
    country:
      !normalizedSubmittedQuery && selectedCountry !== "all"
        ? selectedCountry
        : undefined,
  };

  const bypassCorrection =
    normalizedSubmittedQuery.length > 0 &&
    bypassCorrectionFor === normalizedSubmittedQuery;

  const {
    data: discoverData,
    isLoading,
    error,
  } = useQuery({
    queryKey: discoverMediaQueryKey(
      normalizedSubmittedQuery,
      mediaType,
      discoverParams,
      { bypassCorrection },
    ),
    queryFn: () =>
      fetchDiscoverSearch(
        queryClient,
        normalizedSubmittedQuery,
        mediaType,
        discoverParams,
        undefined,
        { bypassCorrection },
      ),
    ...TMDB_SEARCH_QUERY_OPTIONS,
    staleTime: 15 * 60 * 1000,
    // Keep the previous page visible while a new one loads (no skeleton flash,
    // no extra request triggered by layout changes).
    placeholderData: keepPreviousData,
  });

  const items = discoverData?.items ?? [];
  const correctedQuery = discoverData?.correctedQuery ?? null;
  const totalPages = Math.max(1, discoverData?.total_pages ?? 1);
  const totalResults = discoverData?.total_results ?? 0;
  const safePage = Math.min(page, totalPages);

  const { data: qbtTorrents = [] } = useQuery({
    queryKey: ["qbt-torrents"],
    queryFn: api.qbtListTorrents,
    retry: false,
  });

  function findInDownloads(item: DiscoverItem): TorrentItem | undefined {
    const titleLc = item.title.trim().toLowerCase();
    return qbtTorrents.find(
      (t) =>
        t.is_media &&
        ((t.tmdb_id !== null &&
          t.tmdb_id === item.tmdb_id &&
          t.media_type === item.media_type) ||
          (t.media_type === item.media_type &&
            t.title.trim().toLowerCase() === titleLc &&
            (item.year === null || t.year === null || t.year === item.year))),
    );
  }

  const genreOptions = useMemo(() => {
    const counts = new Map<string, number>();
    for (const g of OFFICIAL_GENRES) {
      counts.set(g, 0);
    }
    for (const i of items) {
      for (const g of normalizeGenreNames(i.genres)) {
        counts.set(g, (counts.get(g) ?? 0) + 1);
      }
    }
    return Array.from(counts.entries())
      .map(([name, count]) => ({ name, count }))
      .sort((a, b) => b.count - a.count || a.name.localeCompare(b.name));
  }, [items]);

  const filteredItems = items.filter((i) => {
    const dl = findInDownloads(i);
    if (storageFilter === "on_disk" && !i.on_disk) return false;
    if (storageFilter === "not_on_disk" && i.on_disk) return false;
    if (storageFilter === "downloads" && !dl) return false;
    if (storageFilter === "wishlist" && !i.in_wishlist) return false;

    if (!matchesStatusFilter(i, trackStatusFilter)) return false;

    if (selectedGenres.length > 0 && i.genres.length > 0 && !selectedGenres.every((g) => i.genres.includes(g))) {
      return false;
    }
    if (selectedYear !== "all" && i.year !== null) {
      if (/^\d{4}s$/.test(selectedYear)) {
        const dec = Number(selectedYear.slice(0, 4));
        if (i.year === null || i.year < dec || i.year > dec + 9) return false;
      } else if (i.year !== Number(selectedYear)) {
        return false;
      }
    }
    return true;
  });

  // When a search is active, rerank the returned page by local relevance
  // (TMDB's order is the tie-break). Non-matching rows are kept at the end.
  const rankingQuery = correctedQuery ?? normalizedSubmittedQuery;
  const rankedItems = rankingQuery
    ? rerankByQuery(filteredItems, rankingQuery, (item) => ({
        title: item.title,
        director: item.director,
        genres: item.genres,
        year: item.year,
      }))
    : filteredItems;

  const trimmedSubmittedQuery = submittedQuery.trim();
  const hasActiveFilters =
    selectedGenres.length > 0 ||
    selectedYear !== "all" ||
    selectedLanguage !== "all" ||
    selectedCountry !== "all" ||
    storageFilter !== "all" ||
    trackStatusFilter !== "all";

  function clearFilters() {
    setSelectedGenres([]);
    setSelectedYear("all");
    setSelectedLanguage("all");
    setSelectedCountry("all");
    setStorageFilter("all");
    setTrackStatusFilter("all");
  }

  function clearSearch() {
    onQueryChange("");
    onSubmitQuery("");
  }

  async function toggleWishlist(item: DiscoverItem) {
    const key = `${item.media_type}-${item.tmdb_id}`;
    setTogglingId(key);
    try {
      if (item.in_wishlist) {
        await api.removeWantToDownload(item.tmdb_id, item.media_type);
        showToast(`Removed "${item.title}" from Notifying`);
      } else {
        await api.addWantToDownload({
          tmdbId: item.tmdb_id,
          mediaType: item.media_type,
          title: item.title,
          year: item.year,
          overview: item.overview,
        });
        showToast(`Added "${item.title}" to Notifying`);
      }
      queryClient.invalidateQueries({ queryKey: ["want-to-download"] });
      queryClient.invalidateQueries({ queryKey: ["discover-media"] });
    } finally {
      setTogglingId(null);
    }
  }

  return (
    <div className="space-y-5">
      <Toast message={toast} />

      {/* Filter Toolbar */}
      <div className="sticky -top-6 z-30 -mx-6 -mt-6 flex h-16 flex-nowrap items-center justify-between gap-3 border-b border-[hsl(var(--border))] bg-[hsl(var(--background))]/95 px-6 backdrop-blur-md">
        <form
          onSubmit={(e) => {
            e.preventDefault();
            onSubmitQuery(query.trim());
          }}
          className="flex items-center gap-1.5"
        >
          <div className="relative w-60">
            <Search className="pointer-events-none absolute left-2.5 top-2 h-4 w-4 text-[hsl(var(--muted-foreground))]" />
            <Input
              value={query}
              onChange={(e) => onQueryChange(e.target.value)}
              placeholder="Search movies & TV shows"
              className={cn("h-8 text-xs", query ? "pl-8 pr-7" : "pl-8")}
            />
            {query && (
              <Tooltip
                content="Clear search"
                side="bottom"
                className="absolute right-1.5 top-1.5"
              >
                <button
                  type="button"
                  onClick={() => {
                    onQueryChange("");
                    onSubmitQuery("");
                  }}
                  className="rounded p-0.5 text-[hsl(var(--muted-foreground))] hover:bg-[hsl(var(--accent))] hover:text-[hsl(var(--foreground))] cursor-pointer"
                >
                  <X className="h-3.5 w-3.5" />
                </button>
              </Tooltip>
            )}
          </div>
          <Button type="submit" size="sm" variant="secondary" className="h-8">
            Search
          </Button>
        </form>

        <div className="flex flex-wrap items-center justify-end gap-2">
          <StorageFilterSelect
            value={storageFilter}
            onChange={setStorageFilter}
          />

          <StatusFilterSelect
            value={trackStatusFilter}
            onChange={setTrackStatusFilter}
            mediaType={mediaType}
          />

          <GenreMultiSelect
            selected={selectedGenres}
            onChange={setSelectedGenres}
            options={genreOptions}
            align="right"
          />

          <YearDecadePicker
            value={selectedYear}
            onChange={setSelectedYear}
            align="right"
          />

          {!submittedQuery.trim() && (
            <>
              <FacetCombobox
                value={selectedLanguage}
                onChange={setSelectedLanguage}
                options={TMDB_LANGUAGE_OPTIONS}
                allLabel="All Languages"
                searchPlaceholder="Search languages..."
                align="right"
                className="w-40"
              />

              <FacetCombobox
                value={selectedCountry}
                onChange={setSelectedCountry}
                options={TMDB_COUNTRY_OPTIONS}
                allLabel="All Countries"
                searchPlaceholder="Search countries..."
                showFlags
                align="right"
                className="w-44"
              />
            </>
          )}

          {!submittedQuery.trim() && (
            <Select
              size="sm"
              align="right"
              value={sortBy}
              onChange={(e) => setSortBy(e.target.value as DiscoverSort)}
              icons={{
                "popularity.desc": <ArrowUpDown className="h-3.5 w-3.5 text-[hsl(var(--muted-foreground))]" />,
                "vote_average.desc": <ArrowUpDown className="h-3.5 w-3.5 text-amber-400" />,
                "primary_release_date.desc": <ArrowUpDown className="h-3.5 w-3.5 text-sky-400" />,
                "vote_count.desc": <ArrowUpDown className="h-3.5 w-3.5 text-emerald-400" />,
              }}
            >
              <option value="popularity.desc">Most Popular</option>
              <option value="vote_average.desc">Highest Rated</option>
              <option value="primary_release_date.desc">Newest Release</option>
              <option value="vote_count.desc">Most Voted</option>
            </Select>
          )}

          <Tooltip content="TMDB & Torrent Search Settings" side="bottom">
            <Button
              type="button"
              variant="ghost"
              size="sm"
              onClick={onOpenSettings}
            >
              <Settings className="h-4 w-4" />
            </Button>
          </Tooltip>
        </div>
      </div>

      {correctedQuery && trimmedSubmittedQuery && rankedItems.length > 0 && (
        <SearchCorrectionNote
          correctedQuery={correctedQuery}
          originalQuery={trimmedSubmittedQuery}
          onSearchOriginal={() => {
            // Re-run the user's text without auto-correction (the automatic
            // retry was already used for this query).
            onQueryChange(trimmedSubmittedQuery);
            setBypassCorrectionFor(normalizedSubmittedQuery);
          }}
        />
      )}

      {error ? (
        <div className="rounded-2xl border border-dashed border-[hsl(var(--border))] bg-[hsl(var(--card))] p-8 text-center space-y-3">
          <p className="text-sm text-red-300">{String(error)}</p>
          <Button size="sm" variant="outline" onClick={onOpenSettings}>
            Open Settings
          </Button>
        </div>
      ) : isLoading ? (
        <MediaGridSkeleton count={18} />
      ) : rankedItems.length === 0 ? (
        <div className="rounded-2xl border border-dashed border-[hsl(var(--border))] bg-[hsl(var(--card))] p-10 text-center space-y-3">
          {trimmedSubmittedQuery ? (
            <>
              <p className="text-sm text-[hsl(var(--muted-foreground))]">
                No Movies or TV Shows found for "{trimmedSubmittedQuery}"
              </p>
              <div className="flex flex-wrap items-center justify-center gap-2">
                {onCreateCustomTitle && (
                  <Button
                    size="sm"
                    onClick={() => onCreateCustomTitle(trimmedSubmittedQuery)}
                  >
                    <Plus className="h-3.5 w-3.5" />
                    Create custom title "{trimmedSubmittedQuery}"
                  </Button>
                )}
                <Button size="sm" variant="outline" onClick={clearSearch}>
                  <X className="h-3.5 w-3.5" />
                  Clear search
                </Button>
              </div>
            </>
          ) : hasActiveFilters ? (
            <>
              <p className="text-sm text-[hsl(var(--muted-foreground))]">
                No titles match the current filters
              </p>
              <Button size="sm" variant="outline" onClick={clearFilters} className="mx-auto">
                <X className="h-3.5 w-3.5" />
                Clear filters
              </Button>
            </>
          ) : (
            <p className="text-sm text-[hsl(var(--muted-foreground))]">
              No titles to show right now
            </p>
          )}
        </div>
      ) : (
        <div className="grid grid-cols-2 gap-4 md:grid-cols-3 lg:grid-cols-4 xl:grid-cols-6">
          {rankedItems.map((item, idx) => {
            const key = `${item.media_type}-${item.imdb_id ?? item.tmdb_id}-${idx}`;
            return (
              <MediaCard
                key={key}
                media={mediaFromDiscoverItem(item)}
                downloadMatch={findInDownloads(item)}
                isTogglingWishlist={togglingId === key}
                selectedGenres={selectedGenres}
                onSelect={() => openDiscoverItem(item)}
                onOpenLibrary={
                  item.on_disk && item.in_library_id != null
                    ? () => onOpenMedia(item.in_library_id as number)
                    : undefined
                }
                onSelectDirector={onOpenDirector}
                onSelectYear={(y) => setSelectedYear(String(y))}
                onToggleGenre={(g) =>
                  setSelectedGenres((prev) =>
                    prev.includes(g) ? prev.filter((x) => x !== g) : [...prev, g],
                  )
                }
                onToggleWishlist={() => toggleWishlist(item)}
                onContextMenu={(e) => {
                  if (onDiscoverContextMenu) {
                    onDiscoverContextMenu(e, item);
                  } else if (item.in_library_id && onLibraryContextMenu) {
                    onLibraryContextMenu(e, item.in_library_id);
                  } else {
                    setContextMenu({ x: e.clientX, y: e.clientY, item });
                  }
                }}
              />
            );
          })}
        </div>
      )}

      {!isLoading && !error && (
        <PaginationBar
          page={safePage}
          totalPages={totalPages}
          totalItems={totalResults}
          pageSize={36}
          itemCountOnPage={items.length}
          onPageChange={setPage}
        />
      )}

      {contextMenu && (
        <DiscoverContextMenu
          x={contextMenu.x}
          y={contextMenu.y}
          title={contextMenu.item.title}
          director={contextMenu.item.director}
          inLibraryId={contextMenu.item.in_library_id}
          inWishlist={contextMenu.item.in_wishlist}
          onClose={() => setContextMenu(null)}
          onOpenDetail={() => openDiscoverItem(contextMenu.item)}
          onOpenLibrary={onOpenMedia}
          onOpenDirector={onOpenDirector}
          onToggleWishlist={() => toggleWishlist(contextMenu.item)}
        />
      )}
    </div>
  );
}
