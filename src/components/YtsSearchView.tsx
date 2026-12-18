import { useEffect, useMemo, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { open as openDialog } from "@tauri-apps/plugin-dialog";
import {
  ArrowUpDown,
  CheckCircle2,
  CircleDashed,
  Download,
  FileText,
  Film,
  FolderOpen,
  Layers,
  Library,
  Loader2,
  Pause,
  Play,
  Search,
  Settings,
  X,
} from "lucide-react";
import { api } from "@/lib/api";
import type { DiscoverDetailTarget, MediaItem, YtsMovie, YtsTorrentVariant } from "@/types";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Select } from "@/components/ui/select";
import { GenreMultiSelect } from "@/components/ui/genre-multi-select";
import { YearDecadePicker } from "@/components/ui/year-decade-picker";
import { Toast } from "@/components/ui/toast";
import { Tooltip } from "@/components/ui/tooltip";
import { cn, formatDuration } from "@/lib/utils";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";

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
}

function formatBytes(bytes: number): string {
  if (!bytes || bytes <= 0) return "0 B";
  const units = ["B", "KB", "MB", "GB", "TB"];
  const i = Math.min(Math.floor(Math.log(bytes) / Math.log(1024)), units.length - 1);
  const val = bytes / Math.pow(1024, i);
  return `${val.toFixed(i >= 2 ? 2 : 0)} ${units[i]}`;
}

function normalizeTitle(s: string): string {
  return s
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, " ")
    .trim();
}

function formatTorrentType(t: string): string {
  const lc = t.trim().toLowerCase();
  if (lc === "bluray") return "BluRay";
  if (lc === "web") return "WEB";
  return t;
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
}: YtsSearchViewProps) {
  const queryClient = useQueryClient();
  const [initial] = useState<SavedYtsFilters>(() => loadSavedYtsFilters());
  const [ytsStatus, setYtsStatus] = useState<YtsStatusFilter>(initial.status);
  const [ytsGenres, setYtsGenres] = useState<string[]>(initial.genres);
  const [ytsYear, setYtsYear] = useState(initial.year);
  const [ytsSort, setYtsSort] = useState(initial.sort);
  const [actionError, setActionError] = useState<string | null>(null);
  const [openingMovieId, setOpeningMovieId] = useState<number | null>(null);
  const [toast, setToast] = useState<string | null>(null);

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

  // Add download dialog state
  const [pendingDownload, setPendingDownload] = useState<{
    movie: YtsMovie;
    variant: YtsTorrentVariant;
  } | null>(null);
  const [savePathInput, setSavePathInput] = useState("");
  const [submittingDownload, setSubmittingDownload] = useState(false);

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

  const { data: folders = [] } = useQuery({
    queryKey: ["folders"],
    queryFn: api.listFolders,
  });

  const movieFolders = folders.filter((f) => f.media_hint === "movie");

  const {
    data: torrentPreview,
    isLoading: previewLoading,
    error: previewError,
  } = useQuery({
    queryKey: ["yts-preview", pendingDownload?.variant.hash],
    queryFn: () => api.ytsPreviewTorrent(pendingDownload!.variant.torrent_url),
    enabled: Boolean(pendingDownload?.variant.torrent_url),
    retry: false,
  });

  async function handleBrowseSavePath() {
    const selected = await openDialog({
      directory: true,
      multiple: false,
      title: "Select Download Folder",
    });
    if (typeof selected === "string" && selected.trim()) {
      setSavePathInput(selected);
    }
  }

  async function handleConfirmDownload(paused: boolean) {
    if (!pendingDownload) return;
    const { movie, variant } = pendingDownload;
    setSubmittingDownload(true);
    setActionError(null);
    try {
      await api.qbtAddMagnet(
        variant.magnet,
        savePathInput.trim() || null,
        paused,
        {
          torrentUrl: variant.torrent_url,
          hash: variant.hash,
          title: movie.title,
          year: movie.year,
          resolution: variant.quality,
        },
      );
      setPendingDownload(null);
      showToast(
        paused
          ? `Added ${movie.title} (${variant.quality}) paused to qBittorrent`
          : `Started downloading ${movie.title} (${variant.quality})`,
      );
      queryClient.invalidateQueries({ queryKey: ["qbt-torrents"] });
    } catch (err) {
      setActionError(String(err));
    } finally {
      setSubmittingDownload(false);
    }
  }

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

  function showToast(msg: string) {
    setToast(msg);
    setTimeout(() => {
      setToast((prev) => (prev === msg ? null : prev));
    }, 3500);
  }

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
      <Toast message={toast} />

      {actionError && (
        <div className="rounded-xl border border-red-500/30 bg-red-500/10 px-4 py-2.5 text-xs text-red-300">
          {actionError}
        </div>
      )}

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

            const isCompleted =
              Boolean(libMatch) ||
              (titleTorrentMatch !== undefined && titleTorrentMatch.progress >= 1);
            const isDownloading =
              !isCompleted &&
              titleTorrentMatch !== undefined &&
              titleTorrentMatch.progress < 1;

            return (
              <div
                key={movie.id}
                className={cn(
                  "group flex flex-col overflow-hidden rounded-xl border transition-colors",
                  libMatch
                    ? "border-emerald-500/35 bg-emerald-500/[0.06]"
                    : "border-[hsl(var(--border))] bg-[hsl(var(--card))] hover:border-white/20",
                )}
              >
                <div
                  className="relative aspect-[2/3] w-full cursor-pointer overflow-hidden bg-zinc-900"
                  onClick={() => openYtsTitlePage(movie, libMatch)}
                >
                  {movie.poster_url ? (
                    <img
                      src={movie.poster_url}
                      alt={movie.title}
                      className="h-full w-full object-cover transition-transform duration-300 group-hover:scale-[1.03]"
                      loading="lazy"
                    />
                  ) : (
                    <div className="flex h-full w-full flex-col items-center justify-center gap-2 p-3 text-center text-[hsl(var(--muted-foreground))]">
                      <Film className="h-8 w-8 opacity-40" />
                      <span className="line-clamp-3 text-[11px] leading-tight">
                        {movie.title}
                      </span>
                    </div>
                  )}

                  <div className="absolute inset-x-2 top-2 flex items-start justify-between gap-1">
                    <div className="flex items-center gap-1">
                      <span className="inline-flex items-center gap-1 rounded bg-black/80 px-1.5 py-0.5 font-mono text-[10px] font-medium text-zinc-100">
                        <Film className="h-3 w-3 text-amber-400" strokeWidth={1.75} />
                        <span>Film</span>
                      </span>
                      {movie.runtime > 0 && (
                        <span className="rounded bg-black/80 px-1.5 py-0.5 font-mono text-[10px] font-medium text-zinc-100 tabular-nums">
                          {formatDuration(movie.runtime)}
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
                    ) : isCompleted ? (
                      <span className="inline-flex items-center gap-1 rounded-md bg-emerald-500 px-1.5 py-0.5 text-[10px] font-medium text-zinc-950">
                        <CheckCircle2 className="h-2.5 w-2.5" />
                        Downloaded
                      </span>
                    ) : isDownloading && titleTorrentMatch ? (
                      <span className="rounded-md bg-sky-500 px-1.5 py-0.5 font-mono text-[10px] font-medium text-zinc-950">
                        {Math.round(titleTorrentMatch.progress * 100)}%
                      </span>
                    ) : null}
                  </div>
                </div>

                <div className="flex flex-1 flex-col justify-between p-3 space-y-2.5">
                  <div>
                    <h3
                      className="line-clamp-1 cursor-pointer text-sm font-medium leading-tight hover:text-[hsl(var(--primary))]"
                      title={movie.title}
                      onClick={() => openYtsTitlePage(movie, libMatch)}
                    >
                      {movie.title}
                    </h3>
                    <div className="mt-1 flex flex-wrap items-center gap-x-1.5 gap-y-0.5 text-xs text-[hsl(var(--muted-foreground))] tabular-nums">
                      {movie.year > 0 && (
                        <Tooltip content={`Filter by ${movie.year}`} side="top">
                          <button
                            type="button"
                            onClick={(e) => {
                              e.stopPropagation();
                              setYtsYear((prev) =>
                                prev === String(movie.year) ? "all" : String(movie.year),
                              );
                            }}
                            className={cn(
                              "cursor-pointer transition-colors hover:text-[hsl(var(--foreground))]",
                              ytsYear === String(movie.year) &&
                                "font-medium text-[hsl(var(--primary))]",
                            )}
                          >
                            {movie.year}
                          </button>
                        </Tooltip>
                      )}
                    </div>
                    {movie.genres.length > 0 && (
                      <div className="mt-2 flex flex-wrap gap-1">
                        {movie.genres.slice(0, 3).map((g) => (
                          <Tooltip key={g} content={`Filter by ${g}`} side="top">
                            <button
                              type="button"
                              onClick={(e) => {
                                e.stopPropagation();
                                setYtsGenres((prev) =>
                                  prev.includes(g)
                                    ? prev.filter((x) => x !== g)
                                    : [...prev, g],
                                );
                              }}
                              className={cn(
                                "rounded-md border px-1.5 py-0.5 text-[10px] font-medium transition-colors cursor-pointer",
                                ytsGenres.includes(g)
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
                    {libMatch ? (
                      <Button
                        type="button"
                        size="sm"
                        variant="outline"
                        className="h-7 w-full border-emerald-500/40 px-2 text-[11px] text-emerald-300"
                        onClick={(e) => {
                          e.stopPropagation();
                          onOpenMedia(libMatch.id);
                        }}
                      >
                        <Library className="h-3 w-3" />
                        Open in Library
                      </Button>
                    ) : (
                      <Button
                        type="button"
                        size="sm"
                        variant="outline"
                        disabled={openingMovieId === movie.id}
                        className="h-7 w-full px-2 text-[11px]"
                        onClick={(e) => {
                          e.stopPropagation();
                          openYtsTitlePage(movie, libMatch);
                        }}
                      >
                        {openingMovieId === movie.id ? (
                          <Loader2 className="h-3 w-3 animate-spin" />
                        ) : (
                          <Download className="h-3 w-3" />
                        )}
                        Download
                      </Button>
                    )}
                  </div>
                </div>
              </div>
            );
          })}
        </div>
      )}
      {/* Add Download Dialog */}
      <Dialog
        open={Boolean(pendingDownload)}
        onOpenChange={(o) => !o && !submittingDownload && setPendingDownload(null)}
      >
        <DialogContent
          className="max-w-lg p-6"
          onClose={() => !submittingDownload && setPendingDownload(null)}
        >
          <DialogHeader className="mb-5">
            <DialogTitle>Add to qBittorrent</DialogTitle>
            <DialogDescription>
              Select a save folder and how you want to queue this download.
            </DialogDescription>
          </DialogHeader>

          {pendingDownload && (() => {
            const existingInLib = findLibraryMatch(pendingDownload.movie);
            const tType = formatTorrentType(pendingDownload.variant.torrent_type);
            return (
              <div className="space-y-5">
                {/* Movie Summary Card */}
                <div className="flex items-start gap-4 rounded-xl border border-[hsl(var(--border))] bg-[hsl(var(--background))]/70 p-3.5">
                  {pendingDownload.movie.poster_url ? (
                    <img
                      src={pendingDownload.movie.poster_url}
                      alt={pendingDownload.movie.title}
                      className="h-24 w-16 shrink-0 rounded-lg object-cover shadow-md ring-1 ring-white/10"
                    />
                  ) : (
                    <div className="flex h-24 w-16 shrink-0 items-center justify-center rounded-lg bg-zinc-900">
                      <Film className="h-6 w-6 opacity-40" />
                    </div>
                  )}
                  <div className="min-w-0 flex-1 space-y-1.5">
                    <div>
                      <h4 className="truncate text-base font-medium text-[hsl(var(--foreground))]">
                        {pendingDownload.movie.title}
                      </h4>
                      <p className="text-xs text-[hsl(var(--muted-foreground))] tabular-nums">
                        {pendingDownload.movie.year}
                        {pendingDownload.movie.runtime > 0
                          ? ` · ${pendingDownload.movie.runtime}m`
                          : ""}
                      </p>
                    </div>

                    <div className="flex flex-wrap items-center gap-1.5">
                      <span className="rounded-md border border-[hsl(var(--border))] bg-[hsl(var(--card))] px-2 py-0.5 font-mono text-[11px] font-medium text-[hsl(var(--foreground))]">
                        {pendingDownload.variant.quality}
                        {tType ? ` ${tType}` : ""}
                      </span>
                      <span className="rounded-md border border-[hsl(var(--border))] bg-[hsl(var(--card))] px-2 py-0.5 font-mono text-[11px] text-[hsl(var(--muted-foreground))]">
                        {pendingDownload.variant.size}
                      </span>
                      <span className="inline-flex items-center gap-1 rounded-md border border-[hsl(var(--border))] bg-[hsl(var(--card))] px-2 py-0.5 font-mono text-[11px] text-[hsl(var(--muted-foreground))]">
                        <span className="h-1.5 w-1.5 rounded-full bg-emerald-400" />
                        {pendingDownload.variant.seeds} seeds
                      </span>
                    </div>

                    {existingInLib && (
                      <p className="text-[11px] text-emerald-400">
                        Already in your library
                        {existingInLib.resolution ? ` (${existingInLib.resolution})` : ""}
                      </p>
                    )}
                  </div>
                </div>

                {/* Torrent Files Preview */}
                <div className="space-y-1.5">
                  <div className="flex items-center justify-between text-xs text-[hsl(var(--muted-foreground))]">
                    <span className="font-medium">Torrent Contents</span>
                    {torrentPreview && (
                      <span className="font-mono text-[11px] tabular-nums">
                        {torrentPreview.files.length}{" "}
                        {torrentPreview.files.length === 1 ? "file" : "files"} ·{" "}
                        {formatBytes(torrentPreview.total_size)}
                      </span>
                    )}
                  </div>
                  <div className="max-h-36 overflow-y-auto rounded-xl border border-[hsl(var(--border))] bg-[hsl(var(--background))]/70 p-2">
                    {previewLoading ? (
                      <div className="flex items-center justify-center gap-2 py-4 text-xs text-[hsl(var(--muted-foreground))]">
                        <Loader2 className="h-3.5 w-3.5 animate-spin" />
                        Fetching torrent metadata...
                      </div>
                    ) : previewError ? (
                      <div className="py-2 text-center text-[11px] text-[hsl(var(--muted-foreground))]">
                        Could not preview files (will fall back to magnet link).
                      </div>
                    ) : torrentPreview && torrentPreview.files.length > 0 ? (
                      <div className="space-y-1">
                        {torrentPreview.files.map((f) => (
                          <div
                            key={f.path}
                            className="flex items-center justify-between gap-3 rounded-md px-1.5 py-1 text-[11px] hover:bg-[hsl(var(--accent))]/40"
                          >
                            <span className="flex min-w-0 items-center gap-1.5 text-[hsl(var(--foreground))]">
                              <FileText className="h-3 w-3 shrink-0 text-[hsl(var(--muted-foreground))]" />
                              <span className="truncate font-mono" title={f.path}>
                                {f.path}
                              </span>
                            </span>
                            <span className="shrink-0 font-mono text-[10px] text-[hsl(var(--muted-foreground))] tabular-nums">
                              {formatBytes(f.size)}
                            </span>
                          </div>
                        ))}
                      </div>
                    ) : (
                      <div className="py-2 text-center text-[11px] text-[hsl(var(--muted-foreground))]">
                        No file list available.
                      </div>
                    )}
                  </div>
                </div>

                {/* Download Location */}
                <div className="space-y-2.5">
                  <div className="flex items-center justify-between">
                    <label className="text-xs font-medium text-[hsl(var(--muted-foreground))]">
                      Download Location
                    </label>
                    {movieFolders.length > 0 && (
                      <div className="flex flex-wrap gap-1.5">
                        {movieFolders.map((f) => {
                          const active = savePathInput === f.path;
                          return (
                            <button
                              key={f.id}
                              type="button"
                              onClick={() => setSavePathInput(f.path)}
                              className={
                                active
                                  ? "inline-flex items-center gap-1.5 rounded-md border border-emerald-500/40 bg-emerald-500/15 px-2 py-0.5 text-[11px] font-medium text-emerald-300 cursor-pointer"
                                  : "inline-flex items-center gap-1.5 rounded-md border border-[hsl(var(--border))] bg-[hsl(var(--background))] px-2 py-0.5 text-[11px] text-[hsl(var(--muted-foreground))] hover:text-[hsl(var(--foreground))] cursor-pointer"
                              }
                            >
                              <FolderOpen className="h-3 w-3" />
                              <span className="max-w-[180px] truncate">{f.path}</span>
                            </button>
                          );
                        })}
                      </div>
                    )}
                  </div>
                  <div className="flex gap-2">
                    <Input
                      value={savePathInput}
                      onChange={(e) => setSavePathInput(e.target.value)}
                      placeholder="Leave empty for qBittorrent default folder..."
                      className="font-mono text-xs"
                    />
                    <Button
                      type="button"
                      variant="outline"
                      onClick={handleBrowseSavePath}
                    >
                      Browse...
                    </Button>
                  </div>
                </div>

                {/* Footer */}
                <div className="flex items-center justify-between gap-3 border-t border-[hsl(var(--border))] pt-4">
                  <Button
                    type="button"
                    variant="ghost"
                    disabled={submittingDownload}
                    onClick={() => setPendingDownload(null)}
                  >
                    Cancel
                  </Button>
                  <div className="flex items-center gap-2">
                    <Button
                      type="button"
                      variant="outline"
                      disabled={submittingDownload}
                      onClick={() => handleConfirmDownload(true)}
                    >
                      {submittingDownload ? (
                        <Loader2 className="h-3.5 w-3.5 animate-spin" />
                      ) : (
                        <Pause className="h-3.5 w-3.5" />
                      )}
                      Add Paused
                    </Button>
                    <Button
                      type="button"
                      disabled={submittingDownload}
                      onClick={() => handleConfirmDownload(false)}
                    >
                      {submittingDownload ? (
                        <Loader2 className="h-3.5 w-3.5 animate-spin" />
                      ) : (
                        <Play className="h-3.5 w-3.5" />
                      )}
                      Add &amp; Start
                    </Button>
                  </div>
                </div>
              </div>
            );
          })()}
        </DialogContent>
      </Dialog>
    </div>
  );
}
