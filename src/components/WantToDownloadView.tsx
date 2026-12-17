import { useEffect, useMemo, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import {
  ArrowUpDown,
  Bell,
  Download,
  Film,
  Layers,
  Library,
  Loader2,
  Settings,
  Trash2,
  Tv,
} from "lucide-react";
import { api, localImageUrl } from "@/lib/api";
import type { MediaItem, TorrentItem, WantToDownloadItem } from "@/types";
import { Button } from "@/components/ui/button";
import { Select } from "@/components/ui/select";
import { GenreMultiSelect } from "@/components/ui/genre-multi-select";
import { YearDecadePicker } from "@/components/ui/year-decade-picker";
import { Toast } from "@/components/ui/toast";
import {
  TorrentSearchModal,
  type TorrentSearchTarget,
} from "@/components/TorrentSearchModal";
import { cn, formatDuration } from "@/lib/utils";

interface WantToDownloadViewProps {
  searchText: string;
  libraryItems: MediaItem[];
  onOpenSettings: () => void;
  onOpenMedia: (id: number) => void;
  onOpenDiscover: () => void;
}

type TypeFilter = "all" | "movie" | "tv";
type SortOption = "added_desc" | "title_asc" | "year_desc";

const WISHLIST_FILTERS_KEY = "watchflow_wishlist_filters";

interface SavedWishlistFilters {
  typeFilter: TypeFilter;
  genres: string[];
  year: string;
  sortBy: SortOption;
}

function loadSavedWishlistFilters(): SavedWishlistFilters {
  const defaults: SavedWishlistFilters = {
    typeFilter: "all",
    genres: [],
    year: "all",
    sortBy: "added_desc",
  };
  try {
    const raw = localStorage.getItem(WISHLIST_FILTERS_KEY);
    if (!raw) return defaults;
    const p = JSON.parse(raw) as Partial<SavedWishlistFilters>;
    return {
      typeFilter: p.typeFilter ?? "all",
      genres: Array.isArray(p.genres) ? p.genres.filter((g) => typeof g === "string") : [],
      year: typeof p.year === "string" ? p.year : "all",
      sortBy: p.sortBy ?? "added_desc",
    };
  } catch {
    return defaults;
  }
}

export function WantToDownloadView({
  searchText,
  libraryItems,
  onOpenSettings,
  onOpenMedia,
  onOpenDiscover,
}: WantToDownloadViewProps) {
  const queryClient = useQueryClient();
  const [initialFilters] = useState<SavedWishlistFilters>(() => loadSavedWishlistFilters());
  const [typeFilter, setTypeFilter] = useState<TypeFilter>(initialFilters.typeFilter);
  const [selectedGenres, setSelectedGenres] = useState<string[]>(initialFilters.genres);
  const [selectedYear, setSelectedYear] = useState<string>(initialFilters.year);
  const [sortBy, setSortBy] = useState<SortOption>(initialFilters.sortBy);

  useEffect(() => {
    try {
      const payload: SavedWishlistFilters = {
        typeFilter,
        genres: selectedGenres,
        year: selectedYear,
        sortBy,
      };
      localStorage.setItem(WISHLIST_FILTERS_KEY, JSON.stringify(payload));
    } catch {
      // ignore storage errors
    }
  }, [typeFilter, selectedGenres, selectedYear, sortBy]);
  const [torrentTarget, setTorrentTarget] = useState<TorrentSearchTarget | null>(null);
  const [toast, setToast] = useState<string | null>(null);

  const { data: items = [], isLoading } = useQuery({
    queryKey: ["want-to-download"],
    queryFn: api.listWantToDownload,
  });

  const { data: qbtTorrents = [] } = useQuery({
    queryKey: ["qbt-torrents"],
    queryFn: api.qbtListTorrents,
    retry: false,
  });

  function findInDownloads(item: WantToDownloadItem): TorrentItem | undefined {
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

  function showToast(msg: string) {
    setToast(msg);
    setTimeout(() => {
      setToast((prev) => (prev === msg ? null : prev));
    }, 3500);
  }

  function findInLibrary(item: WantToDownloadItem): MediaItem | undefined {
    return libraryItems.find(
      (m) => m.tmdb_id === item.tmdb_id && m.media_type === item.media_type,
    );
  }

  const typeCounts = {
    all: items.length,
    movie: items.filter((i) => i.media_type === "movie").length,
    tv: items.filter((i) => i.media_type === "tv").length,
  };

  const genreOptions = useMemo(() => {
    const counts = new Map<string, number>();
    for (const i of items) {
      if (typeFilter !== "all" && i.media_type !== typeFilter) continue;
      for (const g of i.genres) {
        counts.set(g, (counts.get(g) ?? 0) + 1);
      }
    }
    return Array.from(counts.entries())
      .map(([name, count]) => ({ name, count }))
      .sort((a, b) => b.count - a.count || a.name.localeCompare(b.name));
  }, [items, typeFilter]);

  const availableYears = useMemo(
    () =>
      Array.from(
        new Set(
          items
            .filter((i) => typeFilter === "all" || i.media_type === typeFilter)
            .map((i) => i.year)
            .filter((y): y is number => y !== null && y > 0),
        ),
      ).sort((a, b) => b - a),
    [items, typeFilter],
  );

  const filtered = items
    .filter((i) => {
      if (typeFilter !== "all" && i.media_type !== typeFilter) return false;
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
      if (searchText.trim()) {
        const q = searchText.toLowerCase();
        if (
          !i.title.toLowerCase().includes(q) &&
          !(i.director?.toLowerCase().includes(q) ?? false)
        ) {
          return false;
        }
      }
      return true;
    })
    .sort((a, b) => {
      if (sortBy === "title_asc") return a.title.localeCompare(b.title);
      if (sortBy === "year_desc") return (b.year ?? 0) - (a.year ?? 0);
      return b.id - a.id;
    });

  async function handleRemove(item: WantToDownloadItem) {
    await api.removeWantToDownload(item.tmdb_id, item.media_type);
    queryClient.invalidateQueries({ queryKey: ["want-to-download"] });
    queryClient.invalidateQueries({ queryKey: ["discover-media"] });
    showToast(`Removed "${item.title}" from Want to Download`);
  }

  return (
    <div className="space-y-5 pb-12">
      <Toast message={toast} />

      {/* Filter Toolbar */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap items-center gap-2">
          <Select
            size="sm"
            value={typeFilter}
            onChange={(e) => setTypeFilter(e.target.value as TypeFilter)}
            className="w-44"
            icons={{
              all: <Layers className="h-3.5 w-3.5 text-[hsl(var(--muted-foreground))]" />,
              movie: <Film className="h-3.5 w-3.5 text-amber-400" />,
              tv: <Tv className="h-3.5 w-3.5 text-sky-400" />,
            }}
          >
            <option value="all">All Types ({typeCounts.all})</option>
            <option value="movie">Movies ({typeCounts.movie})</option>
            <option value="tv">TV Shows ({typeCounts.tv})</option>
          </Select>

          <GenreMultiSelect
            selected={selectedGenres}
            onChange={setSelectedGenres}
            options={genreOptions}
            align="left"
          />

          <YearDecadePicker
            value={selectedYear}
            onChange={setSelectedYear}
            availableYears={availableYears}
            align="left"
          />

          <Select
            size="sm"
            value={sortBy}
            onChange={(e) => setSortBy(e.target.value as SortOption)}
            className="w-40"
            icons={{
              added_desc: <ArrowUpDown className="h-3.5 w-3.5 text-[hsl(var(--muted-foreground))]" />,
              title_asc: <ArrowUpDown className="h-3.5 w-3.5 text-[hsl(var(--muted-foreground))]" />,
              year_desc: <ArrowUpDown className="h-3.5 w-3.5 text-[hsl(var(--muted-foreground))]" />,
            }}
          >
            <option value="added_desc">Last Added</option>
            <option value="title_asc">Sort: Title (A–Z)</option>
            <option value="year_desc">Sort: Newest Year</option>
          </Select>
        </div>

        <Button
          type="button"
          variant="ghost"
          size="sm"
          onClick={onOpenSettings}
          title="Download & Search Settings"
        >
          <Settings className="h-4 w-4" />
        </Button>
      </div>

      {isLoading ? (
        <div className="flex items-center justify-center gap-2 py-20 text-sm text-[hsl(var(--muted-foreground))]">
          <Loader2 className="h-4 w-4 animate-spin" />
          Loading wishlist...
        </div>
      ) : filtered.length === 0 ? (
        <div className="rounded-2xl border border-dashed border-[hsl(var(--border))] bg-[hsl(var(--card))] p-10 text-center space-y-3">
          <Bell className="mx-auto h-8 w-8 text-[hsl(var(--muted-foreground))]" />
          <p className="text-sm text-[hsl(var(--muted-foreground))]">
            {items.length === 0
              ? "No titles in Want to Download yet."
              : "No titles match the current filters."}
          </p>
          {items.length === 0 && (
            <Button size="sm" variant="outline" onClick={onOpenDiscover}>
              Discover Movies &amp; TV Shows
            </Button>
          )}
        </div>
      ) : (
        <div className="grid grid-cols-2 gap-4 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-5 xl:grid-cols-6">
          {filtered.map((item) => {
            const posterSrc = localImageUrl(item.poster_local_path);
            const libMatch = findInLibrary(item);
            return (
              <div
                key={item.id}
                className={cn(
                  "group flex flex-col overflow-hidden rounded-xl border transition-colors",
                  libMatch
                    ? "border-emerald-500/35 bg-emerald-500/[0.06]"
                    : "border-[hsl(var(--border))] bg-[hsl(var(--card))] hover:border-white/20",
                )}
              >
                <div className="relative aspect-[2/3] w-full overflow-hidden bg-zinc-900">
                  {posterSrc ? (
                    <img
                      src={posterSrc}
                      alt={item.title}
                      className="h-full w-full object-cover transition-transform duration-300 group-hover:scale-[1.03]"
                      loading="lazy"
                    />
                  ) : (
                    <div className="flex h-full w-full flex-col items-center justify-center gap-2 p-3 text-center text-[hsl(var(--muted-foreground))]">
                      {item.media_type === "tv" ? (
                        <Tv className="h-8 w-8 opacity-40" />
                      ) : (
                        <Film className="h-8 w-8 opacity-40" />
                      )}
                      <span className="line-clamp-3 text-[11px] leading-tight">
                        {item.title}
                      </span>
                    </div>
                  )}

                  <div className="absolute inset-x-2 top-2 flex items-start justify-between gap-1">
                    <div className="flex items-center gap-1">
                      <span className="inline-flex items-center gap-1 rounded bg-black/80 px-1.5 py-0.5 font-mono text-[10px] font-medium text-zinc-100">
                        {item.media_type === "tv" ? (
                          <>
                            <Tv className="h-3 w-3 text-sky-400" strokeWidth={1.75} />
                            <span>TV</span>
                          </>
                        ) : (
                          <>
                            <Film className="h-3 w-3 text-amber-400" strokeWidth={1.75} />
                            <span>Film</span>
                          </>
                        )}
                      </span>
                      {item.runtime != null && item.runtime > 0 && (
                        <span className="rounded bg-black/80 px-1.5 py-0.5 font-mono text-[10px] font-medium text-zinc-100 tabular-nums">
                          {formatDuration(item.runtime)}
                        </span>
                      )}
                    </div>

                    {libMatch ? (
                      <button
                        type="button"
                        onClick={() => onOpenMedia(libMatch.id)}
                        className="inline-flex items-center gap-1 rounded-md bg-emerald-500 px-1.5 py-0.5 text-[10px] font-medium text-zinc-950 hover:bg-emerald-400 cursor-pointer"
                        title="Open in Library"
                      >
                        <Library className="h-2.5 w-2.5" />
                        In Library
                      </button>
                    ) : (() => {
                      const dl = findInDownloads(item);
                      if (!dl) return null;
                      const pct = Math.round(dl.progress * 100);
                      return (
                        <span
                          className={cn(
                            "inline-flex items-center gap-1 rounded-md px-1.5 py-0.5 text-[10px] font-medium",
                            dl.progress >= 1
                              ? "bg-emerald-500 text-zinc-950"
                              : "bg-sky-500 text-zinc-950",
                          )}
                          title={`In Downloads (${pct}%)`}
                        >
                          <Download className="h-2.5 w-2.5" />
                          {dl.progress >= 1 ? "Downloaded" : `In Downloads ${pct}%`}
                        </span>
                      );
                    })()}
                  </div>
                </div>

                <div className="flex flex-1 flex-col justify-between p-3 space-y-2.5">
                  <div>
                    <h3
                      className="text-sm font-medium leading-tight text-[hsl(var(--foreground))] line-clamp-1"
                      title={item.title}
                    >
                      {item.title}
                    </h3>
                    <p className="mt-1 flex items-center gap-1 text-xs text-[hsl(var(--muted-foreground))] truncate tabular-nums">
                      {item.year !== null && <span className="shrink-0">{item.year}</span>}
                      {item.year !== null && item.director && <span className="shrink-0">·</span>}
                      {item.director && <span className="min-w-0 truncate">{item.director}</span>}
                      {item.year === null && !item.director && (
                        <span>{item.media_type === "tv" ? "TV Show" : "Movie"}</span>
                      )}
                    </p>
                    {item.genres.length > 0 && (
                      <div className="mt-2 flex flex-wrap gap-1">
                        {item.genres.slice(0, 3).map((g) => (
                          <span
                            key={g}
                            className="rounded-md border border-[hsl(var(--border))] bg-[hsl(var(--background))]/70 px-1.5 py-0.5 text-[10px] font-medium text-[hsl(var(--muted-foreground))]"
                          >
                            {g}
                          </span>
                        ))}
                      </div>
                    )}
                  </div>

                  <div className="flex items-center gap-1.5 border-t border-[hsl(var(--border))] pt-2">
                    <Button
                      type="button"
                      size="sm"
                      variant="outline"
                      className="h-7 flex-1 px-2 text-[11px]"
                      onClick={() =>
                        setTorrentTarget({
                          tmdbId: item.tmdb_id,
                          mediaType: item.media_type,
                          title: item.title,
                          year: item.year,
                          posterSrc,
                          overview: item.overview,
                          inWishlist: true,
                        })
                      }
                    >
                      <Download className="h-3 w-3" />
                      Find Torrents
                    </Button>
                    <Button
                      type="button"
                      size="sm"
                      variant="ghost"
                      className="h-7 px-2 text-red-400 hover:text-red-300"
                      onClick={() => handleRemove(item)}
                      title="Remove from Want to Download"
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                    </Button>
                  </div>
                </div>
              </div>
            );
          })}
        </div>
      )}

      <TorrentSearchModal
        target={torrentTarget}
        onClose={() => setTorrentTarget(null)}
        onAddedToDownloads={(msg) => showToast(msg)}
      />
    </div>
  );
}
