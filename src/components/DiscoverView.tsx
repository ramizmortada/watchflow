import { useEffect, useMemo, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import {
  Bell,
  BellRing,
  CircleDashed,
  Download,
  Film,
  Layers,
  Library,
  Loader2,
  Settings,
  Tv,
} from "lucide-react";
import { api } from "@/lib/api";
import type { DiscoverItem, TorrentItem } from "@/types";
import { Button } from "@/components/ui/button";
import { Select } from "@/components/ui/select";
import { GenreMultiSelect } from "@/components/ui/genre-multi-select";
import { YearDecadePicker } from "@/components/ui/year-decade-picker";
import { Toast } from "@/components/ui/toast";
import {
  TorrentSearchModal,
  type TorrentSearchTarget,
} from "@/components/TorrentSearchModal";
import { cn } from "@/lib/utils";

interface DiscoverViewProps {
  submittedQuery: string;
  onOpenSettings: () => void;
  onOpenMedia: (id: number) => void;
}

const DISCOVER_FILTERS_KEY = "watchflow_discover_filters";

interface SavedDiscoverFilters {
  mediaType: "all" | "movie" | "tv";
  statusFilter: "all" | "not_added" | "library" | "downloads" | "wishlist";
  genres: string[];
  year: string;
}

function loadSavedDiscoverFilters(): SavedDiscoverFilters {
  const defaults: SavedDiscoverFilters = {
    mediaType: "all",
    statusFilter: "all",
    genres: [],
    year: "all",
  };
  try {
    const raw = localStorage.getItem(DISCOVER_FILTERS_KEY);
    if (!raw) return defaults;
    const p = JSON.parse(raw) as Partial<SavedDiscoverFilters>;
    return {
      mediaType: p.mediaType ?? "all",
      statusFilter: p.statusFilter ?? "all",
      genres: Array.isArray(p.genres) ? p.genres.filter((g) => typeof g === "string") : [],
      year: typeof p.year === "string" ? p.year : "all",
    };
  } catch {
    return defaults;
  }
}

export function DiscoverView({
  submittedQuery,
  onOpenSettings,
  onOpenMedia,
}: DiscoverViewProps) {
  const queryClient = useQueryClient();
  const [initialFilters] = useState<SavedDiscoverFilters>(() => loadSavedDiscoverFilters());
  const [mediaType, setMediaType] = useState<"all" | "movie" | "tv">(initialFilters.mediaType);
  const [statusFilter, setStatusFilter] = useState<
    "all" | "not_added" | "library" | "downloads" | "wishlist"
  >(initialFilters.statusFilter);
  const [selectedGenres, setSelectedGenres] = useState<string[]>(initialFilters.genres);
  const [selectedYear, setSelectedYear] = useState<string>(initialFilters.year);

  useEffect(() => {
    try {
      const payload: SavedDiscoverFilters = {
        mediaType,
        statusFilter,
        genres: selectedGenres,
        year: selectedYear,
      };
      localStorage.setItem(DISCOVER_FILTERS_KEY, JSON.stringify(payload));
    } catch {
      // ignore storage errors
    }
  }, [mediaType, statusFilter, selectedGenres, selectedYear]);
  const [torrentTarget, setTorrentTarget] = useState<TorrentSearchTarget | null>(null);
  const [toast, setToast] = useState<string | null>(null);
  const [togglingId, setTogglingId] = useState<string | null>(null);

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
        .filter((i) => !i.in_library_id)
        .map((i) => ({
          tmdb_id: i.tmdb_id,
          media_type: i.media_type,
          title: i.title,
          year: i.year,
        })),
    [items],
  );

  const { data: availabilityMap = {} } = useQuery({
    queryKey: [
      "discover-availability",
      checkCandidates.map((c) => `${c.media_type}-${c.tmdb_id}`).join(","),
    ],
    queryFn: () => api.checkDiscoverAvailability(checkCandidates),
    enabled: checkCandidates.length > 0,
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

  function showToast(msg: string) {
    setToast(msg);
    setTimeout(() => {
      setToast((prev) => (prev === msg ? null : prev));
    }, 3500);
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
    if (statusFilter === "not_added" && (i.in_library_id || dl || i.in_wishlist)) {
      return false;
    }
    if (statusFilter === "library" && !i.in_library_id) return false;
    if (statusFilter === "downloads" && !dl) return false;
    if (statusFilter === "wishlist" && !i.in_wishlist) return false;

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
        showToast(`Removed "${item.title}" from Want to Download`);
      } else {
        await api.addWantToDownload({
          tmdbId: item.tmdb_id,
          mediaType: item.media_type,
          title: item.title,
          year: item.year,
          overview: item.overview,
        });
        showToast(`Added "${item.title}" to Want to Download`);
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
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap items-center gap-2">
          <Select
            size="sm"
            value={mediaType}
            onChange={(e) => setMediaType(e.target.value as "all" | "movie" | "tv")}
            className="w-40"
            icons={{
              all: <Layers className="h-3.5 w-3.5 text-[hsl(var(--muted-foreground))]" />,
              movie: <Film className="h-3.5 w-3.5 text-amber-400" />,
              tv: <Tv className="h-3.5 w-3.5 text-sky-400" />,
            }}
          >
            <option value="all">All Types</option>
            <option value="movie">Movies</option>
            <option value="tv">TV Shows</option>
          </Select>

          <Select
            size="sm"
            value={statusFilter}
            onChange={(e) =>
              setStatusFilter(
                e.target.value as
                  | "all"
                  | "not_added"
                  | "library"
                  | "downloads"
                  | "wishlist",
              )
            }
            className="w-44"
            icons={{
              all: <Layers className="h-3.5 w-3.5 text-[hsl(var(--muted-foreground))]" />,
              not_added: <CircleDashed className="h-3.5 w-3.5 text-zinc-400" />,
              library: <Library className="h-3.5 w-3.5 text-emerald-400" />,
              downloads: <Download className="h-3.5 w-3.5 text-sky-400" />,
              wishlist: <BellRing className="h-3.5 w-3.5 text-sky-400" />,
            }}
          >
            <option value="all">All Status</option>
            <option value="not_added">Not Added</option>
            <option value="library">In Library</option>
            <option value="downloads">In Downloads</option>
            <option value="wishlist">Notifying</option>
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
            const busy = togglingId === key;
            return (
              <div
                key={key}
                className={cn(
                  "group flex flex-col overflow-hidden rounded-xl border transition-colors",
                  item.in_library_id
                    ? "border-emerald-500/35 bg-emerald-500/[0.06]"
                    : "border-[hsl(var(--border))] bg-[hsl(var(--card))] hover:border-white/20",
                )}
              >
                <div className="relative aspect-[2/3] w-full overflow-hidden bg-zinc-900">
                  {item.poster_url ? (
                    <img
                      src={item.poster_url}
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

                    {item.in_library_id ? (
                      <button
                        type="button"
                        onClick={() => onOpenMedia(item.in_library_id!)}
                        className="inline-flex items-center gap-1 rounded-md bg-emerald-500 px-1.5 py-0.5 text-[10px] font-medium text-zinc-950 hover:bg-emerald-400 cursor-pointer"
                        title="Open in Library"
                      >
                        <Library className="h-2.5 w-2.5" />
                        In Library
                      </button>
                    ) : (() => {
                      const dl = findInDownloads(item);
                      if (dl) {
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
                      }
                      if (item.in_wishlist) {
                        return (
                          <span className="inline-flex items-center gap-1 rounded-md bg-sky-500 px-1.5 py-0.5 text-[10px] font-medium text-zinc-950">
                            <BellRing className="h-2.5 w-2.5" />
                            Notify On
                          </span>
                        );
                      }
                      return null;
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
                    <p className="mt-1 text-xs text-[hsl(var(--muted-foreground))] tabular-nums">
                      {item.year ?? "Upcoming"}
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

                  <div className="flex items-center border-t border-[hsl(var(--border))] pt-2">
                    {item.in_library_id ? (
                      <Button
                        type="button"
                        size="sm"
                        variant="outline"
                        className="h-7 w-full px-2 text-[11px] border-emerald-500/40 text-emerald-300"
                        onClick={() => onOpenMedia(item.in_library_id!)}
                      >
                        <Library className="h-3 w-3" />
                        Open in Library
                      </Button>
                    ) : availabilityMap[key] === true ? (
                      <Button
                        type="button"
                        size="sm"
                        variant="outline"
                        className="h-7 w-full px-2 text-[11px]"
                        onClick={() =>
                          setTorrentTarget({
                            tmdbId: item.tmdb_id,
                            mediaType: item.media_type,
                            title: item.title,
                            year: item.year,
                            posterSrc: item.poster_url,
                            overview: item.overview,
                            inWishlist: item.in_wishlist,
                          })
                        }
                      >
                        <Download className="h-3 w-3" />
                        Download
                      </Button>
                    ) : (
                      <Button
                        type="button"
                        size="sm"
                        variant={item.in_wishlist ? "secondary" : "outline"}
                        className="h-7 w-full px-2 text-[11px]"
                        disabled={busy}
                        onClick={() => toggleWishlist(item)}
                      >
                        {busy ? (
                          <Loader2 className="h-3 w-3 animate-spin" />
                        ) : item.in_wishlist ? (
                          <BellRing className="h-3 w-3 text-sky-400" />
                        ) : (
                          <Bell className="h-3 w-3" />
                        )}
                        <span>{item.in_wishlist ? "Notifying" : "Notify Me"}</span>
                      </Button>
                    )}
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
        onAddToWishlist={async (t) => {
          await api.addWantToDownload({
            tmdbId: t.tmdbId,
            mediaType: t.mediaType,
            title: t.title,
            year: t.year,
            overview: t.overview,
          });
          queryClient.invalidateQueries({ queryKey: ["want-to-download"] });
          queryClient.invalidateQueries({ queryKey: ["discover-media"] });
          setTorrentTarget(null);
          showToast(`Saved "${t.title}" to Want to Download`);
        }}
      />
    </div>
  );
}
