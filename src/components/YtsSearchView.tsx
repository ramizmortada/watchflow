import { useEffect, useMemo, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import {
  ArrowUpDown,
  CircleDashed,
  Download,
  Layers,
  Library,
  Loader2,
  Search,
  Settings,
  X,
} from "lucide-react";
import { api } from "@/lib/api";
import type { DiscoverDetailTarget, DiscoverItem, MediaItem, YtsMovie } from "@/types";
import { MediaCard, mediaFromDiscoverItem } from "@/components/MediaCard";
import { DiscoverContextMenu } from "@/components/DiscoverContextMenu";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Select } from "@/components/ui/select";
import { GenreMultiSelect } from "@/components/ui/genre-multi-select";
import { YearDecadePicker } from "@/components/ui/year-decade-picker";
import { Tooltip } from "@/components/ui/tooltip";
import { cn } from "@/lib/utils";

const YTS_FILTERS_STORAGE_KEY = "watchflow_yts_filters";

type YtsStatusFilter = "all" | "not_added" | "library" | "downloads";

interface SavedYtsFilters {
  status: YtsStatusFilter;
  genres: string[];
  year: string;
  sort: string;
}

function loadSavedYtsFilters(): SavedYtsFilters {
  const defaults: SavedYtsFilters = {
    status: "all",
    genres: [],
    year: "all",
    sort: "relevance",
  };
  try {
    const raw = localStorage.getItem(YTS_FILTERS_STORAGE_KEY);
    if (!raw) return defaults;
    const p = JSON.parse(raw) as Partial<SavedYtsFilters>;
    return {
      status: p.status ?? "all",
      genres: Array.isArray(p.genres) ? p.genres.filter((g) => typeof g === "string") : [],
      year: typeof p.year === "string" ? p.year : "all",
      sort: typeof p.sort === "string" ? p.sort : "relevance",
    };
  } catch {
    return defaults;
  }
}

const YTS_GENRES = [
  "Action",
  "Adventure",
  "Animation",
  "Biography",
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
] as const;

interface YtsSearchViewProps {
  query: string;
  onQueryChange: (q: string) => void;
  submittedQuery: string;
  onSubmitQuery: (q: string) => void;
  libraryItems: MediaItem[];
  onOpenSettings: () => void;
  onOpenMedia: (mediaId: number) => void;
  onOpenDiscoverDetail: (target: DiscoverDetailTarget) => void;
  onLibraryContextMenu?: (e: React.MouseEvent, mediaId: number) => void;
}

function normalizeTitle(s: string): string {
  return s
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, " ")
    .trim();
}

export function YtsSearchView({
  query,
  onQueryChange,
  submittedQuery,
  onSubmitQuery,
  libraryItems,
  onOpenSettings,
  onOpenMedia,
  onOpenDiscoverDetail,
  onLibraryContextMenu,
}: YtsSearchViewProps) {
  const [initial] = useState<SavedYtsFilters>(() => loadSavedYtsFilters());
  const [ytsStatus, setYtsStatus] = useState<YtsStatusFilter>(initial.status);
  const [ytsGenres, setYtsGenres] = useState<string[]>(initial.genres);
  const [ytsYear, setYtsYear] = useState(initial.year);
  const [ytsSort, setYtsSort] = useState(initial.sort);
  const [openingMovieId, setOpeningMovieId] = useState<number | null>(null);
  const [contextMenu, setContextMenu] = useState<{
    x: number;
    y: number;
    movie: YtsMovie;
    libMatch: MediaItem | undefined;
  } | null>(null);

  async function openYtsTitlePage(movie: YtsMovie, libMatch?: MediaItem) {
    if (libMatch) {
      onOpenMedia(libMatch.id);
      return;
    }
    setOpeningMovieId(movie.id);
    try {
      let resolvedTmdbId: number | null = null;
      try {
        resolvedTmdbId = await api.resolveTmdbMovieByImdb({
          imdbId: movie.imdb_code,
          title: movie.title,
          year: movie.year,
        });
      } catch {
        // fallback to YTS id if TMDB lookup fails
      }
      onOpenDiscoverDetail({
        tmdbId: resolvedTmdbId ?? movie.id,
        mediaType: "movie",
        title: movie.title,
        year: movie.year,
        posterSrc: movie.poster_url || null,
        overview: movie.summary || null,
        genres: movie.genres,
        runtime: movie.runtime > 0 ? movie.runtime : null,
      });
    } finally {
      setOpeningMovieId(null);
    }
  }

  useEffect(() => {
    try {
      const payload: SavedYtsFilters = {
        status: ytsStatus,
        genres: ytsGenres,
        year: ytsYear,
        sort: ytsSort,
      };
      localStorage.setItem(YTS_FILTERS_STORAGE_KEY, JSON.stringify(payload));
    } catch {
      // ignore storage errors
    }
  }, [ytsStatus, ytsGenres, ytsYear, ytsSort]);

  const { data: torrents = [] } = useQuery({
    queryKey: ["qbt-torrents"],
    queryFn: api.qbtListTorrents,
    retry: false,
  });

  const primaryGenreParam = ytsGenres.length > 0 ? ytsGenres[0].toLowerCase() : "all";

  const {
    data: ytsMovies = [],
    isLoading: ytsLoading,
    error: ytsError,
  } = useQuery({
    queryKey: ["yts-search", submittedQuery, primaryGenreParam, ytsSort, ytsYear !== "all"],
    queryFn: () =>
      api.ytsSearchMovies(
        submittedQuery,
        primaryGenreParam,
        ytsSort,
        ytsYear !== "all" || ytsGenres.length > 1 ? 50 : 40,
      ),
    retry: false,
  });

  const genreOptions = useMemo(() => {
    const counts = new Map<string, number>();
    for (const m of ytsMovies) {
      for (const g of m.genres) {
        counts.set(g, (counts.get(g) ?? 0) + 1);
      }
    }
    for (const g of YTS_GENRES) {
      if (!counts.has(g)) counts.set(g, 0);
    }
    return Array.from(counts.entries())
      .map(([name, count]) => ({ name, count }))
      .sort((a, b) => b.count - a.count || a.name.localeCompare(b.name));
  }, [ytsMovies]);

  const availableYears = useMemo(
    () =>
      Array.from(
        new Set(
          ytsMovies
            .map((m) => m.year)
            .filter((y) => Number.isFinite(y) && y > 1900),
        ),
      ).sort((a, b) => b - a),
    [ytsMovies],
  );

  const filteredYtsMovies = ytsMovies.filter((m) => {
    const libMatch = findLibraryMatch(m);
    const activeTorrent =
      m.torrents
        .map((t) => torrents.find((q) => q.hash.toLowerCase() === t.hash.toLowerCase()))
        .find(Boolean) ??
      torrents.find(
        (q) =>
          q.is_media &&
          q.media_type !== "tv" &&
          normalizeTitle(q.title) === normalizeTitle(m.title) &&
          (q.year === null || q.year === m.year),
      );
    if (ytsStatus === "not_added" && (libMatch || activeTorrent)) return false;
    if (ytsStatus === "library" && !libMatch) return false;
    if (ytsStatus === "downloads" && !activeTorrent) return false;

    if (ytsGenres.length > 0) {
      const mGenres = new Set(m.genres.map((g) => g.toLowerCase()));
      if (!ytsGenres.every((g) => mGenres.has(g.toLowerCase()))) return false;
    }
    if (ytsYear === "all") return true;
    if (/^\d{4}s$/.test(ytsYear)) {
      const dec = Number(ytsYear.slice(0, 4));
      return m.year >= dec && m.year <= dec + 9;
    }
    return String(m.year) === ytsYear;
  });

  function findLibraryMatch(movie: YtsMovie): MediaItem | undefined {
    const targetTitle = normalizeTitle(movie.title);
    return libraryItems.find(
      (item) =>
        item.media_type === "movie" &&
        normalizeTitle(item.title) === targetTitle &&
        (item.year === null || item.year === movie.year),
    );
  }

  return (
    <div className="space-y-5 pb-12">
      {/* Filter Toolbar */}
      <div className="sticky -top-6 z-30 -mx-6 -mt-6 flex flex-wrap items-center justify-between gap-3 border-b border-[hsl(var(--border))] bg-[hsl(var(--background))]/95 px-6 py-3 backdrop-blur-md">
        <div className="flex flex-wrap items-center gap-2">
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
                placeholder="Search YTS films"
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

          <Select
            size="sm"
            value={ytsStatus}
            onChange={(e) => setYtsStatus(e.target.value as YtsStatusFilter)}
            className="w-44"
            icons={{
              all: <Layers className="h-3.5 w-3.5 text-[hsl(var(--muted-foreground))]" />,
              not_added: <CircleDashed className="h-3.5 w-3.5 text-zinc-400" />,
              library: <Library className="h-3.5 w-3.5 text-emerald-400" />,
              downloads: <Download className="h-3.5 w-3.5 text-sky-400" />,
            }}
          >
            <option value="all">All Status</option>
            <option value="not_added">Not Added</option>
            <option value="library">In Library</option>
            <option value="downloads">In Downloads</option>
          </Select>

          <GenreMultiSelect
            selected={ytsGenres}
            onChange={setYtsGenres}
            options={genreOptions}
            align="left"
          />
          <YearDecadePicker
            value={ytsYear}
            onChange={setYtsYear}
            availableYears={availableYears}
            align="left"
          />
          <Select
            size="sm"
            value={ytsSort}
            onChange={(e) => setYtsSort(e.target.value)}
            className="w-40"
            icons={{
              relevance: <ArrowUpDown className="h-3.5 w-3.5 text-[hsl(var(--muted-foreground))]" />,
              seeds: <ArrowUpDown className="h-3.5 w-3.5 text-[hsl(var(--muted-foreground))]" />,
              year: <ArrowUpDown className="h-3.5 w-3.5 text-[hsl(var(--muted-foreground))]" />,
              rating: <ArrowUpDown className="h-3.5 w-3.5 text-[hsl(var(--muted-foreground))]" />,
              date_added: <ArrowUpDown className="h-3.5 w-3.5 text-[hsl(var(--muted-foreground))]" />,
            }}
          >
            <option value="relevance">Sort: Relevance</option>
            <option value="seeds">Sort: Most Seeds</option>
            <option value="year">Sort: Newest Year</option>
            <option value="rating">Sort: Highest Rated</option>
            <option value="date_added">Sort: Recently Added</option>
          </Select>
        </div>

        <Button
          type="button"
          variant="ghost"
          size="sm"
          onClick={onOpenSettings}
          title="YTS Search Settings"
        >
          <Settings className="h-4 w-4" />
        </Button>
      </div>

      {ytsError ? (
        <div className="rounded-2xl border border-dashed border-[hsl(var(--border))] bg-[hsl(var(--card))] p-8 text-center space-y-3">
          <p className="text-sm text-red-300">{String(ytsError)}</p>
          <p className="text-xs text-[hsl(var(--muted-foreground))]">
            If your ISP blocks the default YTS domain, update the YTS Mirror URL in Settings.
          </p>
          <Button size="sm" variant="outline" onClick={onOpenSettings}>
            Open Settings
          </Button>
        </div>
      ) : ytsLoading ? (
        <div className="flex items-center justify-center py-20 text-sm text-[hsl(var(--muted-foreground))] gap-2">
          <Loader2 className="h-4 w-4 animate-spin" />
          Searching YTS...
        </div>
      ) : filteredYtsMovies.length === 0 ? (
        <div className="rounded-2xl border border-dashed border-[hsl(var(--border))] bg-[hsl(var(--card))] p-10 text-center text-sm text-[hsl(var(--muted-foreground))]">
          No YTS movies found matching your filters.
        </div>
      ) : (
        <div className="grid grid-cols-2 gap-4 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-5 xl:grid-cols-6">
          {filteredYtsMovies.map((movie) => {
            const libMatch = findLibraryMatch(movie);
            const activeTorrents = movie.torrents
              .map((t) =>
                torrents.find((q) => q.hash.toLowerCase() === t.hash.toLowerCase()),
              )
              .filter((q): q is NonNullable<typeof q> => Boolean(q));
            const titleTorrentMatch =
              activeTorrents[0] ??
              torrents.find(
                (q) =>
                  q.is_media &&
                  q.media_type !== "tv" &&
                  normalizeTitle(q.title) === normalizeTitle(movie.title) &&
                  (q.year === null || q.year === movie.year),
              );

            const discoverItem: DiscoverItem = {
              tmdb_id: movie.id,
              media_type: "movie",
              title: movie.title,
              year: movie.year > 0 ? movie.year : null,
              director: null,
              genres: movie.genres,
              runtime: movie.runtime > 0 ? movie.runtime : null,
              overview: movie.summary || null,
              poster_url: movie.poster_url || null,
              imdb_id: movie.imdb_code || null,
              in_library_id: libMatch?.id ?? null,
              on_disk: Boolean(libMatch),
              in_wishlist: false,
            };

            return (
              <MediaCard
                key={movie.id}
                media={mediaFromDiscoverItem(discoverItem)}
                downloadMatch={titleTorrentMatch}
                availabilityOverride="available"
                isTogglingWishlist={openingMovieId === movie.id}
                selectedGenres={ytsGenres}
                onSelect={() => openYtsTitlePage(movie, libMatch)}
                onOpenLibrary={
                  libMatch ? () => onOpenMedia(libMatch.id) : undefined
                }
                onSelectYear={(y) =>
                  setYtsYear((prev) => (prev === String(y) ? "all" : String(y)))
                }
                onToggleGenre={(g) =>
                  setYtsGenres((prev) =>
                    prev.includes(g) ? prev.filter((x) => x !== g) : [...prev, g],
                  )
                }
                onContextMenu={(e) => {
                  if (libMatch && onLibraryContextMenu) {
                    onLibraryContextMenu(e, libMatch.id);
                  } else {
                    setContextMenu({ x: e.clientX, y: e.clientY, movie, libMatch });
                  }
                }}
              />
            );
          })}
        </div>
      )}

      {contextMenu && (
        <DiscoverContextMenu
          x={contextMenu.x}
          y={contextMenu.y}
          title={contextMenu.movie.title}
          inLibraryId={contextMenu.libMatch?.id ?? null}
          onClose={() => setContextMenu(null)}
          onOpenDetail={() => openYtsTitlePage(contextMenu.movie, contextMenu.libMatch)}
          onOpenLibrary={onOpenMedia}
        />
      )}
    </div>
  );
}
