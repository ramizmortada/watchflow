import { useMemo, useState } from "react";
import { useQueries, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  ArrowLeft,
  Bell,
  BellRing,
  CheckCircle2,
  CircleDashed,
  Download,
  Film,
  Layers,
  Library,
  Loader2,
  MapPin,
  Search,
  Tv,
  User,
  X,
} from "lucide-react";
import { api } from "@/lib/api";
import type { DiscoverDetailTarget, DiscoverItem, TorrentItem } from "@/types";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { GenreMultiSelect } from "@/components/ui/genre-multi-select";
import { Input } from "@/components/ui/input";
import { MediaTypeBadge } from "@/components/ui/media-type-badge";
import { Select } from "@/components/ui/select";
import { Toast } from "@/components/ui/toast";
import { Tooltip } from "@/components/ui/tooltip";
import { YearDecadePicker } from "@/components/ui/year-decade-picker";
import { cn } from "@/lib/utils";

interface DirectorViewProps {
  directorName: string;
  mediaType: "all" | "movie" | "tv";
  onBack: () => void;
  onOpenMedia: (id: number) => void;
  onOpenDiscoverDetail: (target: DiscoverDetailTarget) => void;
}

export function DirectorView({
  directorName,
  mediaType,
  onBack,
  onOpenMedia,
  onOpenDiscoverDetail,
}: DirectorViewProps) {
  const queryClient = useQueryClient();
  const [statusFilter, setStatusFilter] = useState<
    "all" | "not_added" | "library" | "downloads" | "wishlist"
  >("all");
  const [selectedGenres, setSelectedGenres] = useState<string[]>([]);
  const [selectedYear, setSelectedYear] = useState<string>("all");
  const [searchQuery, setSearchQuery] = useState("");
  const [togglingId, setTogglingId] = useState<string | null>(null);
  const [toast, setToast] = useState<string | null>(null);

  const showToast = (msg: string) => {
    setToast(msg);
    setTimeout(() => setToast((prev) => (prev === msg ? null : prev)), 2600);
  };

  const {
    data: profile,
    isLoading,
    isError,
    error,
  } = useQuery({
    queryKey: ["tmdb-person", directorName],
    queryFn: () => api.getTmdbPersonFilmography(directorName),
    staleTime: 30 * 60 * 1000,
    gcTime: 60 * 60 * 1000,
    refetchOnWindowFocus: false,
    retry: false,
  });

  const { data: qbtTorrents = [] } = useQuery({
    queryKey: ["qbt-torrents"],
    queryFn: api.qbtListTorrents,
    retry: false,
  });

  const items = profile?.filmography ?? [];

  const findInDownloads = (item: DiscoverItem): TorrentItem | undefined => {
    return qbtTorrents.find(
      (t) =>
        t.is_media &&
        t.tmdb_id === item.tmdb_id &&
        t.media_type === item.media_type,
    );
  };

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

    if (mediaType !== "all" && i.media_type !== mediaType) return false;
    if (searchQuery.trim()) {
      const q = searchQuery.trim().toLowerCase();
      if (!i.title.toLowerCase().includes(q)) return false;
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

  const availabilityInput = useMemo(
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

  const availabilityKeySet = useMemo(
    () => new Set(availabilityInput.map((i) => `${i.media_type}-${i.tmdb_id}`)),
    [availabilityInput],
  );

  const availabilityChunks = useMemo(() => {
    const chunks: typeof availabilityInput[] = [];
    for (let i = 0; i < availabilityInput.length; i += 4) {
      chunks.push(availabilityInput.slice(i, i + 4));
    }
    return chunks;
  }, [availabilityInput]);

  const availabilityQueries = useQueries({
    queries: availabilityChunks.map((chunk) => {
      const chunkKey = chunk.map((i) => `${i.media_type}-${i.tmdb_id}`).join(",");
      return {
        queryKey: ["director-availability", directorName, chunkKey],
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

  const checkingAvailability = availabilityQueries.some((q) => q.isFetching);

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
      queryClient.invalidateQueries({ queryKey: ["tmdb-person", directorName] });
    } finally {
      setTogglingId(null);
    }
  }

  const openDiscoverItem = (item: DiscoverItem) => {
    onOpenDiscoverDetail({
      tmdbId: item.tmdb_id,
      mediaType: item.media_type === "tv" ? "tv" : "movie",
      title: item.title,
      year: item.year,
      posterSrc: item.poster_url,
      overview: item.overview,
      director: item.director ?? profile?.name ?? directorName,
      genres: item.genres,
      inLibraryId: item.in_library_id,
    });
  };

  if (isLoading) {
    return (
      <div className="flex h-64 items-center justify-center gap-2 text-sm text-[hsl(var(--muted-foreground))]">
        <Loader2 className="h-4 w-4 animate-spin" />
        Loading {directorName} on TMDB...
      </div>
    );
  }

  if (isError || !profile) {
    return (
      <div className="space-y-4">
        <Button variant="secondary" size="sm" onClick={onBack}>
          <ArrowLeft className="h-4 w-4" />
          Back
        </Button>
        <div className="rounded-xl border border-red-500/30 bg-red-500/10 p-6 text-sm text-red-300">
          {error instanceof Error ? error.message : String(error ?? "Director not found")}
        </div>
      </div>
    );
  }

  return (
    <div className="space-y-6 pb-12">
      <Toast message={toast} />

      {/* Director Hero */}
      <div className="relative rounded-2xl border border-[hsl(var(--border))] bg-[hsl(var(--card))] p-6 md:p-8">
        <div className="flex flex-col gap-6 md:flex-row">
          <div className="aspect-[2/3] w-36 shrink-0 self-start overflow-hidden rounded-xl border border-[hsl(var(--border))] bg-zinc-900 shadow-xl">
            {profile.profile_url ? (
              <img
                src={profile.profile_url}
                alt={profile.name}
                className="h-full w-full object-cover"
              />
            ) : (
              <div className="flex h-full w-full items-center justify-center text-[hsl(var(--muted-foreground))]">
                <User className="h-10 w-10 opacity-40" />
              </div>
            )}
          </div>

          <div className="flex-1 space-y-3">
            <div className="flex flex-wrap items-center gap-2">
              <Badge variant="secondary">Director / Creator</Badge>
              <Badge variant="outline">{items.length} Titles on TMDB</Badge>
            </div>
            <h1 className="text-3xl font-medium tracking-tight">{profile.name}</h1>
            {(profile.birthday || profile.place_of_birth) && (
              <div className="flex flex-wrap items-center gap-3 text-xs text-[hsl(var(--muted-foreground))]">
                {profile.birthday && <span>Born {profile.birthday}</span>}
                {profile.place_of_birth && (
                  <span className="inline-flex items-center gap-1">
                    <MapPin className="h-3 w-3" />
                    {profile.place_of_birth}
                  </span>
                )}
              </div>
            )}
            {profile.biography && (
              <p className="max-w-3xl text-sm leading-relaxed text-zinc-300 line-clamp-5">
                {profile.biography}
              </p>
            )}
          </div>
        </div>
      </div>

      {/* Filmography Filters */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="relative w-64 shrink-0">
          <Search className="pointer-events-none absolute left-2.5 top-2 h-4 w-4 text-[hsl(var(--muted-foreground))]" />
          <Input
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            placeholder={`Search ${profile.name}'s titles`}
            className={cn("h-8 text-xs", searchQuery ? "pl-8 pr-7" : "pl-8")}
          />
          {searchQuery && (
            <Tooltip
              content="Clear search"
              side="bottom"
              className="absolute right-1.5 top-1.5"
            >
              <button
                type="button"
                onClick={() => setSearchQuery("")}
                className="rounded p-0.5 text-[hsl(var(--muted-foreground))] hover:bg-[hsl(var(--accent))] hover:text-[hsl(var(--foreground))] cursor-pointer"
              >
                <X className="h-3.5 w-3.5" />
              </button>
            </Tooltip>
          )}
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <span className="mr-1 font-mono text-xs text-[hsl(var(--muted-foreground))] tabular-nums">
            {filteredItems.length} title{filteredItems.length === 1 ? "" : "s"}
          </span>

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
              library: <CheckCircle2 className="h-3.5 w-3.5 text-emerald-400" />,
              downloads: <Download className="h-3.5 w-3.5 text-sky-400" />,
              wishlist: <Bell className="h-3.5 w-3.5 text-sky-400" />,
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
            align="right"
          />

          <YearDecadePicker
            value={selectedYear}
            onChange={setSelectedYear}
            availableYears={availableYears}
            align="right"
          />
        </div>
      </div>

      {/* Filmography Grid (matches DiscoverView card style) */}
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

              <div className="flex flex-1 flex-col justify-between space-y-2.5 p-3">
                <div>
                  <h3
                    className="line-clamp-1 text-sm font-medium leading-tight text-[hsl(var(--foreground))]"
                    title={item.title}
                  >
                    {item.title}
                  </h3>
                  <p className="mt-1 text-xs text-[hsl(var(--muted-foreground))] tabular-nums">
                    {item.year ? (
                      <Tooltip content={`Filter by ${item.year}`} side="top">
                        <button
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation();
                            setSelectedYear(String(item.year));
                          }}
                          className="hover:text-[hsl(var(--foreground))] hover:underline cursor-pointer"
                        >
                          {item.year}
                        </button>
                      </Tooltip>
                    ) : (
                      "Upcoming"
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
                      className="h-7 w-full border-emerald-500/40 px-2 text-[11px] text-emerald-300"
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
                  ) : checkingAvailability &&
                    availabilityKeySet.has(key) &&
                    availabilityMap[key] === undefined ? (
                    <Button
                      type="button"
                      size="sm"
                      variant="outline"
                      className="h-7 w-full px-2 text-[11px]"
                      disabled
                    >
                      <Loader2 className="h-3 w-3 animate-spin" />
                      <span>Checking...</span>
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
    </div>
  );
}
