import { useEffect, useMemo, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { ArrowUpDown, Search, Settings, X } from "lucide-react";
import { api } from "@/lib/api";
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
import { GenreMultiSelect } from "@/components/ui/genre-multi-select";
import { YearDecadePicker } from "@/components/ui/year-decade-picker";
import { Toast, useToast } from "@/components/ui/toast";
import { Tooltip } from "@/components/ui/tooltip";
import { PaginationBar } from "@/components/ui/pagination-bar";
import { cn } from "@/lib/utils";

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
}

const DISCOVER_GENRES = [
  "Action",
  "Adventure",
  "Animation",
  "Comedy",
  "Crime",
  "Documentary",
  "Drama",
  "Family",
  "Fantasy",
  "History",
  "Horror",
  "Music",
  "Mystery",
  "Romance",
  "Sci-Fi",
  "Thriller",
  "War",
  "Western",
];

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
      genres: Array.isArray(p.genres) ? p.genres.filter((g) => typeof g === "string") : [],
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

  useEffect(() => {
    setPage(1);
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
    onOpenDiscoverDetail({
      tmdbId: item.tmdb_id,
      mediaType: item.media_type === "tv" ? "tv" : "movie",
      title: item.title,
      year: item.year,
      posterSrc: item.poster_url,
      overview: item.overview,
      genres: item.genres,
      inLibraryId: item.in_library_id,
    });
  };

  const {
    data: discoverData,
    isLoading,
    error,
  } = useQuery({
    queryKey: [
      "discover-media",
      submittedQuery,
      mediaType,
      page,
      selectedYear,
      selectedGenres,
      sortBy,
      selectedLanguage,
      selectedCountry,
    ],
    queryFn: () =>
      api.discoverMedia(submittedQuery, mediaType, {
        page,
        year: selectedYear !== "all" ? selectedYear : undefined,
        genres: selectedGenres.length > 0 ? selectedGenres : undefined,
        sortBy: !submittedQuery.trim() ? sortBy : undefined,
        language: !submittedQuery.trim() && selectedLanguage !== "all" ? selectedLanguage : undefined,
        country: !submittedQuery.trim() && selectedCountry !== "all" ? selectedCountry : undefined,
      }),
    staleTime: 15 * 60 * 1000,
    retry: false,
  });

  const items = discoverData?.items ?? [];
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
    for (const g of DISCOVER_GENRES) {
      counts.set(g, 0);
    }
    for (const i of items) {
      for (const g of i.genres) {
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

    if (trackStatusFilter !== "all") {
      const ts = i.track_status ?? "none";
      const isPlanned = ts === "planned" || Boolean(i.want_to_watch);
      if (trackStatusFilter === "planned") {
        if (!isPlanned) return false;
      } else if (trackStatusFilter === "untracked") {
        if (ts !== "none" || i.want_to_watch || i.tier) return false;
      } else if (ts !== trackStatusFilter) {
        return false;
      }
    }

    if (selectedGenres.length > 0 && !selectedGenres.every((g) => i.genres.includes(g))) {
      return false;
    }
    if (selectedYear !== "all") {
      if (/^\d{4}s$/.test(selectedYear)) {
        const dec = Number(selectedYear.slice(0, 4));
        if (i.year === null || i.year < dec || i.year > dec + 9) return false;
      } else if (i.year !== Number(selectedYear)) {
        return false;
      }
    }
    return true;
  });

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
    <div className="space-y-5 pb-12">
      <Toast message={toast} />

      {/* Filter Toolbar */}
      <div className="sticky -top-6 z-30 -mx-6 -mt-6 flex flex-wrap items-center justify-between gap-3 border-b border-[hsl(var(--border))] bg-[hsl(var(--background))]/95 px-6 py-3 backdrop-blur-md">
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
              <Select
                size="sm"
                value={selectedLanguage}
                onChange={(e) => setSelectedLanguage(e.target.value)}
                className="w-36"
              >
                <option value="all">All Languages</option>
                <option value="ar">Arabic</option>
                <option value="en">English</option>
                <option value="fr">French</option>
                <option value="es">Spanish</option>
                <option value="tr">Turkish</option>
                <option value="ko">Korean</option>
                <option value="ja">Japanese</option>
                <option value="hi">Hindi</option>
                <option value="de">German</option>
                <option value="it">Italian</option>
                <option value="fa">Persian</option>
              </Select>

              <Select
                size="sm"
                value={selectedCountry}
                onChange={(e) => setSelectedCountry(e.target.value)}
                className="w-36"
              >
                <option value="all">All Countries</option>
                <option value="EG">Egypt</option>
                <option value="SA">Saudi Arabia</option>
                <option value="AE">UAE</option>
                <option value="LB">Lebanon</option>
                <option value="SY">Syria</option>
                <option value="JO">Jordan</option>
                <option value="MA">Morocco</option>
                <option value="TN">Tunisia</option>
                <option value="KW">Kuwait</option>
                <option value="US">United States</option>
                <option value="GB">United Kingdom</option>
                <option value="FR">France</option>
                <option value="KR">South Korea</option>
                <option value="JP">Japan</option>
                <option value="TR">Turkey</option>
                <option value="IN">India</option>
                <option value="DE">Germany</option>
                <option value="ES">Spain</option>
                <option value="IT">Italy</option>
              </Select>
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

      {error ? (
        <div className="rounded-2xl border border-dashed border-[hsl(var(--border))] bg-[hsl(var(--card))] p-8 text-center space-y-3">
          <p className="text-sm text-red-300">{String(error)}</p>
          <Button size="sm" variant="outline" onClick={onOpenSettings}>
            Open Settings
          </Button>
        </div>
      ) : isLoading ? (
        <MediaGridSkeleton count={18} />
      ) : filteredItems.length === 0 ? (
        <div className="rounded-2xl border border-dashed border-[hsl(var(--border))] bg-[hsl(var(--card))] p-10 text-center text-sm text-[hsl(var(--muted-foreground))]">
          No Movies or TV Shows found matching your search.
        </div>
      ) : (
        <div className="grid grid-cols-2 gap-4 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-5 xl:grid-cols-6">
          {filteredItems.map((item) => {
            const key = `${item.media_type}-${item.tmdb_id}`;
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
