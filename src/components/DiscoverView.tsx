import { useEffect, useMemo, useState } from "react";
import { useQueries, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  BellRing,
  CloudOff,
  Download,
  HardDrive,
  Layers,
  Loader2,
  Search,
  Settings,
  X,
} from "lucide-react";
import { api } from "@/lib/api";
import type { DiscoverDetailTarget, DiscoverItem, TorrentItem } from "@/types";
import { DiscoverMediaCard } from "@/components/DiscoverMediaCard";
import { DiscoverContextMenu } from "@/components/DiscoverContextMenu";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Select } from "@/components/ui/select";
import { StatusFilterSelect } from "@/components/ui/status-filter-select";
import { GenreMultiSelect } from "@/components/ui/genre-multi-select";
import { YearDecadePicker } from "@/components/ui/year-decade-picker";
import { Toast, useToast } from "@/components/ui/toast";
import { Tooltip } from "@/components/ui/tooltip";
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

const DISCOVER_FILTERS_KEY = "watchflow_discover_filters";

interface SavedDiscoverFilters {
  mediaType: "all" | "movie" | "tv";
  storageFilter: "all" | "on_disk" | "not_on_disk" | "downloads" | "wishlist";
  trackStatusFilter: string;
  genres: string[];
  year: string;
}

function loadSavedDiscoverFilters(): SavedDiscoverFilters {
  const defaults: SavedDiscoverFilters = {
    mediaType: "all",
    storageFilter: "all",
    trackStatusFilter: "all",
    genres: [],
    year: "all",
  };
  try {
    const raw = localStorage.getItem(DISCOVER_FILTERS_KEY);
    if (!raw) return defaults;
    const p = JSON.parse(raw) as Partial<SavedDiscoverFilters>;
    return {
      mediaType: p.mediaType ?? "all",
      storageFilter: p.storageFilter ?? "all",
      trackStatusFilter: typeof p.trackStatusFilter === "string" ? p.trackStatusFilter : "all",
      genres: Array.isArray(p.genres) ? p.genres.filter((g) => typeof g === "string") : [],
      year: typeof p.year === "string" ? p.year : "all",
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

  useEffect(() => {
    try {
      const payload: SavedDiscoverFilters = {
        mediaType,
        storageFilter,
        trackStatusFilter,
        genres: selectedGenres,
        year: selectedYear,
      };
      localStorage.setItem(DISCOVER_FILTERS_KEY, JSON.stringify(payload));
    } catch {
      // ignore storage errors
    }
  }, [mediaType, storageFilter, trackStatusFilter, selectedGenres, selectedYear]);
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
    data: items = [],
    isLoading,
    error,
  } = useQuery({
    queryKey: ["discover-media", submittedQuery, mediaType],
    queryFn: () => api.discoverMedia(submittedQuery, mediaType),
    retry: false,
  });

  const { data: qbtTorrents = [] } = useQuery({
    queryKey: ["qbt-torrents"],
    queryFn: api.qbtListTorrents,
    retry: false,
  });

  const checkCandidates = useMemo(
    () =>
      items
        .filter((i) => !i.on_disk)
        .map((i) => ({
          tmdb_id: i.tmdb_id,
          media_type: i.media_type,
          title: i.title,
          year: i.year,
        })),
    [items],
  );

  const checkChunks = useMemo(() => {
    const chunks: typeof checkCandidates[] = [];
    for (let i = 0; i < checkCandidates.length; i += 4) {
      chunks.push(checkCandidates.slice(i, i + 4));
    }
    return chunks;
  }, [checkCandidates]);

  const availabilityQueries = useQueries({
    queries: checkChunks.map((chunk) => {
      const chunkKey = chunk.map((c) => `${c.media_type}-${c.tmdb_id}`).join(",");
      return {
        queryKey: ["discover-availability", chunkKey],
        queryFn: () => api.checkDiscoverAvailability(chunk),
        staleTime: 30 * 60 * 1000,
        gcTime: 60 * 60 * 1000,
        refetchOnWindowFocus: false,
        refetchOnMount: false,
        retry: false,
      };
    }),
  });

  const availabilityMap = useMemo(() => {
    const merged: Record<string, boolean> = {};
    for (const q of availabilityQueries) {
      if (q.data) Object.assign(merged, q.data);
    }
    return merged;
  }, [availabilityQueries]);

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
    for (const i of items) {
      for (const g of i.genres) {
        counts.set(g, (counts.get(g) ?? 0) + 1);
      }
    }
    return Array.from(counts.entries())
      .map(([name, count]) => ({ name, count }))
      .sort((a, b) => b.count - a.count || a.name.localeCompare(b.name));
  }, [items]);

  const availableYears = useMemo(
    () =>
      Array.from(
        new Set(
          items
            .map((i) => i.year)
            .filter((y): y is number => y !== null && y > 0),
        ),
      ).sort((a, b) => b - a),
    [items],
  );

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

          <Select
            size="sm"
            value={storageFilter}
            onChange={(e) =>
              setStorageFilter(
                e.target.value as
                  | "all"
                  | "on_disk"
                  | "not_on_disk"
                  | "downloads"
                  | "wishlist",
              )
            }
            className="w-40"
            icons={{
              all: <Layers className="h-3.5 w-3.5 text-[hsl(var(--muted-foreground))]" />,
              on_disk: <HardDrive className="h-3.5 w-3.5 text-emerald-400" />,
              not_on_disk: <CloudOff className="h-3.5 w-3.5 text-zinc-400" />,
              downloads: <Download className="h-3.5 w-3.5 text-sky-400" />,
              wishlist: <BellRing className="h-3.5 w-3.5 text-sky-400" />,
            }}
          >
            <option value="all">All Storage</option>
            <option value="on_disk">On Disk</option>
            <option value="not_on_disk">Not on Disk</option>
            <option value="downloads">In Downloads</option>
            <option value="wishlist">Notifying</option>
          </Select>

          <StatusFilterSelect
            value={trackStatusFilter}
            onChange={setTrackStatusFilter}
            mediaType={mediaType}
          />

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
        </div>

        <Button
          type="button"
          variant="ghost"
          size="sm"
          onClick={onOpenSettings}
          title="TMDB & Torrent Search Settings"
        >
          <Settings className="h-4 w-4" />
        </Button>
      </div>

      {error ? (
        <div className="rounded-2xl border border-dashed border-[hsl(var(--border))] bg-[hsl(var(--card))] p-8 text-center space-y-3">
          <p className="text-sm text-red-300">{String(error)}</p>
          <Button size="sm" variant="outline" onClick={onOpenSettings}>
            Open Settings
          </Button>
        </div>
      ) : isLoading ? (
        <div className="flex items-center justify-center gap-2 py-20 text-sm text-[hsl(var(--muted-foreground))]">
          <Loader2 className="h-4 w-4 animate-spin" />
          Searching TMDB...
        </div>
      ) : filteredItems.length === 0 ? (
        <div className="rounded-2xl border border-dashed border-[hsl(var(--border))] bg-[hsl(var(--card))] p-10 text-center text-sm text-[hsl(var(--muted-foreground))]">
          No Movies or TV Shows found matching your search.
        </div>
      ) : (
        <div className="grid grid-cols-2 gap-4 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-5 xl:grid-cols-6">
          {filteredItems.map((item) => {
            const key = `${item.media_type}-${item.tmdb_id}`;
            return (
              <DiscoverMediaCard
                key={key}
                item={item}
                downloadMatch={findInDownloads(item)}
                isAvailable={availabilityMap[key] === true}
                isTogglingWishlist={togglingId === key}
                selectedGenres={selectedGenres}
                selectedYear={selectedYear}
                onOpenDetail={() => openDiscoverItem(item)}
                onOpenLibrary={onOpenMedia}
                onOpenDirector={onOpenDirector}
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
