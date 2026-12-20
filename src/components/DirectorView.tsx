import { useEffect, useMemo, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import {
  ArrowDownWideNarrow,
  ArrowLeft,
  ChevronLeft,
  ChevronRight,
  Film,
  Library,
  Loader2,
  MapPin,
  Search,
  Tv,
  User,
  X,
} from "lucide-react";
import { api, localImageUrl } from "@/lib/api";
import type { DiscoverDetailTarget, DiscoverItem, TorrentItem } from "@/types";
import { MediaCard, mediaFromDiscoverItem } from "@/components/MediaCard";
import { DiscoverContextMenu } from "@/components/DiscoverContextMenu";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { GenreMultiSelect } from "@/components/ui/genre-multi-select";
import { Input } from "@/components/ui/input";
import { SegmentedTabs } from "@/components/ui/segmented-tabs";
import { Select } from "@/components/ui/select";
import {
  StorageFilterSelect,
  type StorageFilter,
} from "@/components/ui/storage-filter-select";
import { StatusFilterSelect } from "@/components/ui/status-filter-select";
import { Toast, useToast } from "@/components/ui/toast";
import { Tooltip } from "@/components/ui/tooltip";
import { YearDecadePicker } from "@/components/ui/year-decade-picker";
import { cn } from "@/lib/utils";

type DirectorFilmographySort =
  | "year_desc"
  | "year_asc"
  | "title_asc"
  | "title_desc"
  | "library_first";

interface DirectorViewProps {
  directorName: string;
  mediaType: "all" | "movie" | "tv";
  onBack: () => void;
  onOpenMedia: (id: number) => void;
  onOpenDiscoverDetail: (target: DiscoverDetailTarget) => void;
  onLibraryContextMenu?: (e: React.MouseEvent, mediaId: number) => void;
  onDiscoverContextMenu?: (e: React.MouseEvent, item: DiscoverItem) => void;
}

export function DirectorView({
  directorName,
  mediaType,
  onBack,
  onOpenMedia,
  onOpenDiscoverDetail,
  onLibraryContextMenu,
  onDiscoverContextMenu,
}: DirectorViewProps) {
  const queryClient = useQueryClient();
  const [storageFilter, setStorageFilter] = useState<StorageFilter>("all");
  const [typeFilter, setTypeFilter] = useState<"all" | "movie" | "tv">(mediaType);
  const [roleFilter, setRoleFilter] = useState<"directed" | "acted" | "all">("all");
  const [sortBy, setSortBy] = useState<DirectorFilmographySort>("year_desc");
  const [trackStatusFilter, setTrackStatusFilter] = useState<string>("all");
  const [selectedGenres, setSelectedGenres] = useState<string[]>([]);
  const [selectedYear, setSelectedYear] = useState<string>("all");
  const [searchQuery, setSearchQuery] = useState("");
  const [page, setPage] = useState(1);
  const pageSize = 48;
  const [togglingId, setTogglingId] = useState<string | null>(null);
  const [contextMenu, setContextMenu] = useState<{
    x: number;
    y: number;
    item: DiscoverItem;
  } | null>(null);
  const { toast, showToast } = useToast(2600);

  const {
    data: profile,
    isLoading,
    isError,
    error,
  } = useQuery({
    queryKey: ["tmdb-person", "v2", directorName],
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

  const { data: cachedAvatars = {} } = useQuery({
    queryKey: ["director-avatars", [directorName]],
    queryFn: () => api.getDirectorAvatars([directorName]),
    staleTime: 30 * 60 * 1000,
  });
  const localAvatarSrc = localImageUrl(cachedAvatars[directorName] ?? null);
  const heroAvatarSrc = profile?.profile_url || localAvatarSrc;

  const items = profile?.filmography ?? [];
  const directedSet = useMemo(
    () => new Set(profile?.directed_keys ?? []),
    [profile?.directed_keys],
  );
  const actedSet = useMemo(
    () => new Set(profile?.acted_keys ?? []),
    [profile?.acted_keys],
  );

  useEffect(() => {
    setTypeFilter(mediaType);
    setStorageFilter("all");
    setTrackStatusFilter("all");
    setSelectedGenres([]);
    setSelectedYear("all");
    setSearchQuery("");
    setPage(1);
  }, [directorName, mediaType]);

  useEffect(() => {
    if (!profile) return;
    const isActorDept = profile.department?.toLowerCase() === "actor";
    const actedLen = profile.acted_keys?.length ?? 0;
    const directedLen = profile.directed_keys?.length ?? 0;
    if (isActorDept && actedLen > 0) {
      setRoleFilter("acted");
    } else if (directedLen > 0) {
      setRoleFilter("directed");
    } else if (actedLen > 0) {
      setRoleFilter("acted");
    } else {
      setRoleFilter("all");
    }
  }, [profile]);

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

  const filteredItems = useMemo(() => {
    const hasAnyDirected = items.some((i) => directedSet.has(`${i.media_type}-${i.tmdb_id}`));
    const hasAnyActed = items.some((i) => actedSet.has(`${i.media_type}-${i.tmdb_id}`));
    const list = items.filter((i) => {
      const key = `${i.media_type}-${i.tmdb_id}`;
      if (roleFilter === "directed" && hasAnyDirected && !directedSet.has(key)) {
        return false;
      }
      if (roleFilter === "acted" && hasAnyActed && !actedSet.has(key)) {
        return false;
      }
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

      if (typeFilter !== "all" && i.media_type !== typeFilter) return false;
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

    return [...list].sort((a, b) => {
      switch (sortBy) {
        case "year_asc":
          return (a.year ?? 0) - (b.year ?? 0) || a.title.localeCompare(b.title);
        case "title_asc":
          return a.title.localeCompare(b.title);
        case "title_desc":
          return b.title.localeCompare(a.title);
        case "library_first":
          return (
            Number(Boolean(b.on_disk)) - Number(Boolean(a.on_disk)) ||
            (b.year ?? 0) - (a.year ?? 0) ||
            a.title.localeCompare(b.title)
          );
        case "year_desc":
        default:
          return (b.year ?? 0) - (a.year ?? 0) || a.title.localeCompare(b.title);
      }
    });
  }, [
    items,
    qbtTorrents,
    storageFilter,
    trackStatusFilter,
    typeFilter,
    searchQuery,
    selectedGenres,
    selectedYear,
    sortBy,
  ]);

  useEffect(() => {
    setPage(1);
  }, [directorName, typeFilter, storageFilter, trackStatusFilter, roleFilter, searchQuery, selectedGenres, selectedYear, sortBy]);

  const totalPages = Math.max(1, Math.ceil(filteredItems.length / pageSize));
  const safePage = Math.min(page, totalPages);
  const paginatedItems = useMemo(() => {
    const start = (safePage - 1) * pageSize;
    return filteredItems.slice(start, start + pageSize);
  }, [filteredItems, safePage, pageSize]);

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
            {heroAvatarSrc ? (
              <img
                src={heroAvatarSrc}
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
              <Badge variant="secondary">{profile.department ?? "Director"}</Badge>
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

          {(directedSet.size > 0 || actedSet.size > 0) && (
            <Select
              size="sm"
              value={roleFilter}
              onChange={(e) => setRoleFilter(e.target.value as "directed" | "acted" | "all")}
              className="w-36"
            >
              {directedSet.size > 0 && (
                <option value="directed">Directed ({directedSet.size})</option>
              )}
              {actedSet.size > 0 && (
                <option value="acted">Acted In ({actedSet.size})</option>
              )}
              {directedSet.size > 0 && actedSet.size > 0 && (
                <option value="all">All Roles ({items.length})</option>
              )}
            </Select>
          )}

          <SegmentedTabs
            ariaLabel="Media type"
            value={typeFilter}
            onChange={setTypeFilter}
            className="h-8 shrink-0"
            items={[
              { id: "all", label: "All", Icon: Library },
              { id: "movie", label: "Movies", Icon: Film },
              { id: "tv", label: "Shows", Icon: Tv },
            ]}
          />

          <StorageFilterSelect
            value={storageFilter}
            onChange={setStorageFilter}
            align="right"
          />

          <StatusFilterSelect
            value={trackStatusFilter}
            onChange={setTrackStatusFilter}
            mediaType={typeFilter}
          />

          <Select
            size="sm"
            align="right"
            value={sortBy}
            onChange={(e) => setSortBy(e.target.value as DirectorFilmographySort)}
            className="w-44"
            icons={{
              year_desc: <ArrowDownWideNarrow className="h-3.5 w-3.5 text-[hsl(var(--muted-foreground))]" />,
              year_asc: <ArrowDownWideNarrow className="h-3.5 w-3.5 text-[hsl(var(--muted-foreground))]" />,
              title_asc: <ArrowDownWideNarrow className="h-3.5 w-3.5 text-[hsl(var(--muted-foreground))]" />,
              title_desc: <ArrowDownWideNarrow className="h-3.5 w-3.5 text-[hsl(var(--muted-foreground))]" />,
              library_first: <ArrowDownWideNarrow className="h-3.5 w-3.5 text-[hsl(var(--muted-foreground))]" />,
            }}
          >
            <option value="year_desc">Sort: Newest First</option>
            <option value="year_asc">Sort: Oldest First</option>
            <option value="title_asc">Sort: Title (A–Z)</option>
            <option value="title_desc">Sort: Title (Z–A)</option>
            <option value="library_first">Sort: On Disk First</option>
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

      {/* Filmography Grid */}
      <div className="grid grid-cols-2 gap-4 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-5 xl:grid-cols-6">
        {paginatedItems.map((item) => {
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
              onSelectYear={(y) =>
                setSelectedYear((prev) => (prev === String(y) ? "all" : String(y)))
              }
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

      {filteredItems.length > 0 && totalPages > 1 && (
        <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-[hsl(var(--border))] bg-[hsl(var(--card))] px-4 py-2.5 text-xs text-[hsl(var(--muted-foreground))]">
          <span>
            Showing {(safePage - 1) * pageSize + 1}–
            {Math.min(safePage * pageSize, filteredItems.length)} of {filteredItems.length}
          </span>

          <div className="flex items-center gap-2">
            <Button
              variant="secondary"
              size="sm"
              disabled={safePage <= 1}
              onClick={() => setPage((p) => Math.max(1, p - 1))}
              className="gap-1 px-2.5"
            >
              <ChevronLeft className="h-3.5 w-3.5" />
              Prev
            </Button>

            <span className="px-1.5 font-medium text-[hsl(var(--foreground))]">
              Page {safePage} of {totalPages}
            </span>

            <Button
              variant="secondary"
              size="sm"
              disabled={safePage >= totalPages}
              onClick={() => setPage((p) => Math.min(totalPages, p + 1))}
              className="gap-1 px-2.5"
            >
              Next
              <ChevronRight className="h-3.5 w-3.5" />
            </Button>
          </div>
        </div>
      )}

      {contextMenu && (
        <DiscoverContextMenu
          x={contextMenu.x}
          y={contextMenu.y}
          title={contextMenu.item.title}
          inLibraryId={contextMenu.item.in_library_id}
          inWishlist={contextMenu.item.in_wishlist}
          onClose={() => setContextMenu(null)}
          onOpenDetail={() => openDiscoverItem(contextMenu.item)}
          onOpenLibrary={onOpenMedia}
          onToggleWishlist={() => toggleWishlist(contextMenu.item)}
        />
      )}
    </div>
  );
}
