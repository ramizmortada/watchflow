import { useEffect, useMemo, useState } from "react";
import { useQueries, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  Bell,
  BellRing,
  CircleDashed,
  Download,
  Film,
  Layers,
  Library,
  Loader2,
  Search,
  Settings,
  Tv,
  X,
} from "lucide-react";
import { api } from "@/lib/api";
import type { DiscoverDetailTarget, DiscoverItem, TorrentItem } from "@/types";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Select } from "@/components/ui/select";
import { GenreMultiSelect } from "@/components/ui/genre-multi-select";
import { YearDecadePicker } from "@/components/ui/year-decade-picker";
import { Toast } from "@/components/ui/toast";
import { Tooltip } from "@/components/ui/tooltip";
import { MediaTypeBadge } from "@/components/ui/media-type-badge";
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
  mediaType,
  query,
  onQueryChange,
  submittedQuery,
  onSubmitQuery,
  onOpenSettings,
  onOpenMedia,
  onOpenDiscoverDetail,
  onOpenDirector,
}: DiscoverViewProps) {
  const queryClient = useQueryClient();
  const [initialFilters] = useState<SavedDiscoverFilters>(() => loadSavedDiscoverFilters());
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
  const [toast, setToast] = useState<string | null>(null);
  const [togglingId, setTogglingId] = useState<string | null>(null);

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
        .filter((i) => !i.in_library_id)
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
      <div className="flex flex-wrap items-center justify-between gap-3">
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
                <div
                  className="relative aspect-[2/3] w-full cursor-pointer overflow-hidden bg-zinc-900"
                  onClick={() => openDiscoverItem(item)}
                >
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
                    <MediaTypeBadge
                      mediaType={item.media_type === "tv" ? "tv" : "movie"}
                    />

                    {item.in_library_id ? (
                      <Tooltip content="Open in Library" side="top">
                        <button
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation();
                            onOpenMedia(item.in_library_id!);
                          }}
                          className="inline-flex h-5 items-center gap-1 rounded bg-emerald-500 px-1.5 font-mono text-[10px] font-medium leading-none text-zinc-950 hover:bg-emerald-400 cursor-pointer"
                        >
                          <Library className="h-3 w-3 shrink-0" strokeWidth={1.75} />
                          <span className="leading-none">In Library</span>
                        </button>
                      </Tooltip>
                    ) : (() => {
                      const dl = findInDownloads(item);
                      if (dl) {
                        const pct = Math.round(dl.progress * 100);
                        return (
                          <Tooltip content={`In Downloads (${pct}%)`} side="top">
                            <span
                              className={cn(
                                "inline-flex h-5 items-center gap-1 rounded px-1.5 font-mono text-[10px] font-medium leading-none tabular-nums",
                                dl.progress >= 1
                                  ? "bg-emerald-500 text-zinc-950"
                                  : "bg-sky-500 text-zinc-950",
                              )}
                            >
                              <Download className="h-3 w-3 shrink-0" strokeWidth={1.75} />
                              <span className="leading-none">
                                {dl.progress >= 1 ? "Downloaded" : `In Downloads ${pct}%`}
                              </span>
                            </span>
                          </Tooltip>
                        );
                      }
                      if (item.in_wishlist) {
                        return (
                          <span className="inline-flex h-5 items-center gap-1 rounded bg-sky-500 px-1.5 font-mono text-[10px] font-medium leading-none text-zinc-950">
                            <BellRing className="h-3 w-3 shrink-0" strokeWidth={1.75} />
                            <span className="leading-none">Notifying</span>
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
                    <p className="mt-1 flex items-center gap-1 text-xs text-[hsl(var(--muted-foreground))] truncate tabular-nums">
                      {item.year !== null ? (
                        <Tooltip content={`Filter by ${item.year}`} side="top">
                          <button
                            type="button"
                            onClick={(e) => {
                              e.stopPropagation();
                              setSelectedYear(String(item.year));
                            }}
                            className="shrink-0 hover:text-[hsl(var(--foreground))] hover:underline cursor-pointer"
                          >
                            {item.year}
                          </button>
                        </Tooltip>
                      ) : (
                        <span>Upcoming</span>
                      )}
                      {item.director && (
                        <>
                          <span className="shrink-0">·</span>
                          {onOpenDirector ? (
                            <span className="flex min-w-0 items-center truncate">
                              {item.director
                                .split(",")
                                .map((d) => d.trim())
                                .filter(Boolean)
                                .map((dir, i) => (
                                  <span key={dir} className="inline-flex min-w-0 items-center">
                                    {i > 0 && <span className="mr-1 shrink-0">,</span>}
                                    <Tooltip content={`View ${dir}`} side="top" className="min-w-0">
                                      <button
                                        type="button"
                                        onClick={(e) => {
                                          e.stopPropagation();
                                          onOpenDirector(dir);
                                        }}
                                        className="truncate text-left hover:text-[hsl(var(--foreground))] hover:underline cursor-pointer"
                                      >
                                        {dir}
                                      </button>
                                    </Tooltip>
                                  </span>
                                ))}
                            </span>
                          ) : (
                            <span className="min-w-0 truncate">{item.director}</span>
                          )}
                        </>
                      )}
                    </p>
                    {item.genres.length > 0 && (
                      <div className="mt-2 flex flex-wrap gap-1">
                        {item.genres.slice(0, 3).map((g) => (
                          <Tooltip key={g} content={`Filter by ${g}`} side="top">
                            <button
                              type="button"
                              onClick={(e) => {
                                e.stopPropagation();
                                setSelectedGenres((prev) =>
                                  prev.includes(g)
                                    ? prev.filter((x) => x !== g)
                                    : [...prev, g],
                                );
                              }}
                              className={cn(
                                "rounded-md border px-1.5 py-0.5 text-[10px] font-medium transition-colors cursor-pointer",
                                selectedGenres.includes(g)
                                  ? "border-[hsl(var(--primary))]/60 bg-[hsl(var(--primary))]/15 text-[hsl(var(--primary))]"
                                  : "border-[hsl(var(--border))] bg-[hsl(var(--background))]/70 text-[hsl(var(--muted-foreground))] hover:text-[hsl(var(--foreground))]",
                              )}
                            >
                              {g}
                            </button>
                          </Tooltip>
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
                        onClick={(e) => {
                          e.stopPropagation();
                          onOpenMedia(item.in_library_id!);
                        }}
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
                        onClick={(e) => {
                          e.stopPropagation();
                          openDiscoverItem(item);
                        }}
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
                        onClick={(e) => {
                          e.stopPropagation();
                          toggleWishlist(item);
                        }}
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

    </div>
  );
}
