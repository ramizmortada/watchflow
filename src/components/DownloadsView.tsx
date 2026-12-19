import { Component, type ReactNode, useEffect, useRef, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { listen } from "@tauri-apps/api/event";
import { open as openDialog } from "@tauri-apps/plugin-dialog";
import {
  AppWindow,
  ArrowUpDown,
  Check,
  CheckCircle2,
  CheckSquare,
  Download,
  Film,
  FolderOpen,
  Gamepad2,
  Layers,
  Library,
  Link2,
  Loader2,
  Pause,
  Play,
  Radio,
  RefreshCw,
  Search,
  Settings,
  Sparkles,
  Trash2,
  Tv,
  X,
} from "lucide-react";
import { api, localImageUrl } from "@/lib/api";
import type { DiscoverDetailTarget, StreamBufferStatus, StreamSession, TorrentItem, TmdbSearchCandidate } from "@/types";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Select } from "@/components/ui/select";
import { Tooltip } from "@/components/ui/tooltip";
import { MediaTypeBadge } from "@/components/ui/media-type-badge";
import { GenreMultiSelect } from "@/components/ui/genre-multi-select";
import { YearDecadePicker } from "@/components/ui/year-decade-picker";
import { Toast, useToast } from "@/components/ui/toast";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { cn, formatBytes, formatDuration, isTorrentPaused } from "@/lib/utils";

interface DownloadsViewProps {
  mediaType?: "all" | "movie" | "tv";
  searchText: string;
  onSearchChange?: (q: string) => void;
  onOpenSettings: () => void;
  onOpenMedia?: (mediaId: number) => void;
  onOpenDiscoverDetail?: (target: DiscoverDetailTarget) => void;
  onOpenYts?: () => void;
  onOpenDirector?: (director: string) => void;
}

type StateFilter = "all" | "downloading" | "paused" | "queued" | "completed";
type MediaTypeFilter = "everything" | "movie" | "tv" | "game" | "program";
type SortOption = "added_desc" | "status" | "type" | "progress_desc" | "size_desc" | "title_asc";

// Track torrents seen below 100% so we only auto-scan when an active download finishes
const inProgressHashes = new Set<string>();
const autoScannedCompletedHashes = new Set<string>();

const DOWNLOADS_FILTERS_KEY = "watchflow_downloads_filters";

interface SavedDownloadsFilters {
  stateFilter: StateFilter;
  mediaTypeFilter: MediaTypeFilter;
  genres: string[];
  year: string;
  sortBy: SortOption;
}

function loadSavedDownloadsFilters(): SavedDownloadsFilters {
  const defaults: SavedDownloadsFilters = {
    stateFilter: "all",
    mediaTypeFilter: "everything",
    genres: [],
    year: "all",
    sortBy: "added_desc",
  };
  try {
    const raw = localStorage.getItem(DOWNLOADS_FILTERS_KEY);
    if (!raw) return defaults;
    const p = JSON.parse(raw) as Partial<SavedDownloadsFilters>;
    return {
      stateFilter: p.stateFilter ?? "all",
      mediaTypeFilter: p.mediaTypeFilter ?? "everything",
      genres: Array.isArray(p.genres) ? p.genres.filter((g) => typeof g === "string") : [],
      year: typeof p.year === "string" ? p.year : "all",
      sortBy: p.sortBy ?? "added_desc",
    };
  } catch {
    return defaults;
  }
}

function formatSpeed(bytesPerSec: number): string {
  if (!bytesPerSec || bytesPerSec <= 0) return "";
  return `${formatBytes(bytesPerSec)}/s`;
}

function formatEta(secs: number): string {
  if (!secs || secs < 0 || secs >= 8640000) return "";
  if (secs < 60) return `${secs}s`;
  if (secs < 3600) return `${Math.floor(secs / 60)}m ${secs % 60}s`;
  const h = Math.floor(secs / 3600);
  const m = Math.floor((secs % 3600) / 60);
  return `${h}h ${m}m`;
}

const isPausedState = isTorrentPaused;

function isDownloadingState(state: string): boolean {
  return (
    state === "downloading" ||
    state === "metaDL" ||
    state === "forcedDL" ||
    state === "stalledDL" ||
    state === "queuedDL" ||
    state === "checkingDL" ||
    state === "allocating"
  );
}

function isNotStarted(item: TorrentItem): boolean {
  return item.progress === 0 && isPausedState(item.state);
}

function isResumablePaused(item: TorrentItem): boolean {
  return item.progress > 0 && item.progress < 1 && isPausedState(item.state);
}

function stateLabel(item: TorrentItem): { text: string; tone: string } {
  if (item.progress >= 1) {
    if (isPausedState(item.state)) {
      return { text: "Completed", tone: "bg-emerald-500 text-zinc-950 border-emerald-400/50" };
    }
    return { text: "Seeding", tone: "bg-emerald-500 text-zinc-950 border-emerald-400/50" };
  }
  if (isNotStarted(item)) {
    return { text: "Not Started", tone: "bg-zinc-600 text-zinc-100 border-zinc-500/50" };
  }
  if (isPausedState(item.state)) {
    return { text: "Paused", tone: "bg-amber-400 text-zinc-950 border-amber-300/50" };
  }
  if (item.state === "stalledDL") {
    return { text: "Stalled", tone: "bg-zinc-700 text-zinc-200 border-zinc-600/50" };
  }
  if (item.state === "metaDL") {
    return { text: "Metadata", tone: "bg-sky-400 text-zinc-950 border-sky-300/50" };
  }
  if (item.state === "error" || item.state === "missingFiles") {
    return { text: "Error", tone: "bg-red-500 text-white border-red-400/50" };
  }
  return { text: "Downloading", tone: "bg-sky-500 text-zinc-950 border-sky-400/50" };
}

class DownloadsErrorBoundary extends Component<
  { children: ReactNode },
  { error: Error | null }
> {
  state: { error: Error | null } = { error: null };
  static getDerivedStateFromError(error: Error) {
    return { error };
  }
  render() {
    if (this.state.error) {
      return (
        <div className="rounded-2xl border border-red-500/30 bg-red-500/10 p-6 text-sm text-red-300 space-y-2">
          <div className="font-medium">Downloads view error</div>
          <pre className="whitespace-pre-wrap text-xs opacity-90">
            {this.state.error.message}
          </pre>
        </div>
      );
    }
    return this.props.children;
  }
}

export function DownloadsView({ mediaType = "all", searchText, onSearchChange, onOpenSettings, onOpenMedia, onOpenDiscoverDetail, onOpenYts, onOpenDirector }: DownloadsViewProps) {
  return (
    <DownloadsErrorBoundary>
      <DownloadsViewInner
        mediaType={mediaType}
        searchText={searchText}
        onSearchChange={onSearchChange}
        onOpenSettings={onOpenSettings}
        onOpenMedia={onOpenMedia}
        onOpenDiscoverDetail={onOpenDiscoverDetail}
        onOpenYts={onOpenYts}
        onOpenDirector={onOpenDirector}
      />
    </DownloadsErrorBoundary>
  );
}

function DownloadsViewInner({ mediaType = "all", searchText, onSearchChange, onOpenSettings, onOpenMedia, onOpenDiscoverDetail, onOpenYts, onOpenDirector }: DownloadsViewProps) {
  const queryClient = useQueryClient();
  const [initialFilters] = useState<SavedDownloadsFilters>(() => loadSavedDownloadsFilters());
  const [stateFilter, setStateFilter] = useState<StateFilter>(initialFilters.stateFilter);
  const [mediaTypeFilter, setMediaTypeFilter] = useState<MediaTypeFilter>(initialFilters.mediaTypeFilter);

  useEffect(() => {
    if (mediaType === "movie") {
      setMediaTypeFilter("movie");
    } else if (mediaType === "tv") {
      setMediaTypeFilter("tv");
    } else if (mediaType === "all" && (mediaTypeFilter === "movie" || mediaTypeFilter === "tv")) {
      setMediaTypeFilter("everything");
    }
  }, [mediaType]);
  const [selectedGenres, setSelectedGenres] = useState<string[]>(initialFilters.genres);
  const [selectedYear, setSelectedYear] = useState<string>(initialFilters.year);
  const [sortBy, setSortBy] = useState<SortOption>(initialFilters.sortBy);

  useEffect(() => {
    try {
      const payload: SavedDownloadsFilters = {
        stateFilter,
        mediaTypeFilter,
        genres: selectedGenres,
        year: selectedYear,
        sortBy,
      };
      localStorage.setItem(DOWNLOADS_FILTERS_KEY, JSON.stringify(payload));
    } catch {
      // ignore storage errors
    }
  }, [stateFilter, mediaTypeFilter, selectedGenres, selectedYear, sortBy]);
  const [actionError, setActionError] = useState<string | null>(null);
  const { toast, showToast, setToast } = useToast(3500);
  const [streamSession, setStreamSession] = useState<{
    session: StreamSession;
    title: string;
  } | null>(null);
  const [streamStatus, setStreamStatus] = useState<StreamBufferStatus | null>(null);
  const [startingStreamHash, setStartingStreamHash] = useState<string | null>(null);
  const [togglingTorrents, setTogglingTorrents] = useState<
    Record<string, "pausing" | "resuming">
  >({});
  const [selectionMode, setSelectionMode] = useState(false);
  const [selectedHashes, setSelectedHashes] = useState<Set<string>>(new Set());
  const [bulkBusy, setBulkBusy] = useState(false);
  const [bulkDeleteOpen, setBulkDeleteOpen] = useState(false);
  const streamLaunchedRef = useRef<string | null>(null);

  function clearSelection() {
    setSelectionMode(false);
    setSelectedHashes(new Set());
  }

  function toggleSelectHash(hash: string) {
    setSelectedHashes((prev) => {
      const next = new Set(prev);
      if (next.has(hash)) next.delete(hash);
      else next.add(hash);
      return next;
    });
    if (!selectionMode) setSelectionMode(true);
  }

  useEffect(() => {
    if (!streamSession) return;
    let cancelled = false;
    const poll = async () => {
      try {
        const st = await api.getStreamBufferStatus(streamSession.session.hash);
        if (cancelled) return;
        setStreamStatus(st);
        if (st.ready && streamLaunchedRef.current !== streamSession.session.hash) {
          streamLaunchedRef.current = streamSession.session.hash;
          try {
            await api.launchStreamPlayer(streamSession.session.stream_url, st.file_path);
            setToast("Stream ready — launched player");
          } catch (e) {
            setToast(e instanceof Error ? e.message : String(e));
          }
        }
      } catch (e) {
        if (!cancelled) {
          setToast(e instanceof Error ? e.message : String(e));
        }
      }
    };
    poll();
    const timer = setInterval(poll, 1000);
    return () => {
      cancelled = true;
      clearInterval(timer);
    };
  }, [streamSession]);

  async function handleStreamCard(item: TorrentItem) {
    setStartingStreamHash(item.hash);
    try {
      const session = await api.streamExistingTorrent(
        item.hash,
        item.tmdb_id,
        item.media_type,
      );
      streamLaunchedRef.current = null;
      setStreamStatus(null);
      setStreamSession({ session, title: item.title || item.name });
      setToast(`Buffering stream for "${item.title || item.name}"...`);
      refetchTorrents();
    } catch (e) {
      setToast(e instanceof Error ? e.message : String(e));
    } finally {
      setStartingStreamHash(null);
    }
  }

  function openTorrentTitlePage(item: TorrentItem) {
    if (item.media_item_id && onOpenMedia) {
      onOpenMedia(item.media_item_id);
      return;
    }
    if (item.is_media && item.tmdb_id && onOpenDiscoverDetail) {
      onOpenDiscoverDetail({
        tmdbId: item.tmdb_id,
        mediaType: item.media_type === "tv" ? "tv" : "movie",
        title: item.title,
        year: item.year,
        posterSrc: localImageUrl(item.poster_local_path) ?? null,
        overview: null,
        director: item.director,
        genres: item.genres,
        runtime: item.runtime,
        inLibraryId: item.media_item_id,
      });
    }
  }

  // Magnet dialog
  const [magnetOpen, setMagnetOpen] = useState(false);
  const [magnetInput, setMagnetInput] = useState("");
  const [magnetType, setMagnetType] = useState<"auto" | "movie" | "tv" | "game" | "program">("auto");
  const [magnetSavePath, setMagnetSavePath] = useState("");
  const [addingMagnet, setAddingMagnet] = useState(false);

  // Context menu
  const [ctxMenu, setCtxMenu] = useState<{
    x: number;
    y: number;
    item: TorrentItem;
  } | null>(null);

  // Delete confirmation dialog
  const [deleteTarget, setDeleteTarget] = useState<TorrentItem | null>(null);
  const [removeFromQbt, setRemoveFromQbt] = useState(true);
  const [removeFromLibrary, setRemoveFromLibrary] = useState(false);
  const [deleteFiles, setDeleteFiles] = useState(false);
  const [deleting, setDeleting] = useState(false);

  // Fix match dialog
  const [fixTarget, setFixTarget] = useState<TorrentItem | null>(null);
  const [fixQuery, setFixQuery] = useState("");
  const [fixMediaType, setFixMediaType] = useState<"movie" | "tv">("movie");
  const [fixResults, setFixResults] = useState<TmdbSearchCandidate[]>([]);
  const [fixSearching, setFixSearching] = useState(false);

  const { data: folders = [] } = useQuery({
    queryKey: ["folders"],
    queryFn: api.listFolders,
  });

  const defaultMovieSavePath =
    folders.find((f) => f.media_hint === "movie")?.path ?? null;

  const {
    data: torrents = [],
    isLoading: torrentsLoading,
    isFetching: torrentsFetching,
    error: torrentsError,
    refetch: refetchTorrents,
  } = useQuery({
    queryKey: ["qbt-torrents"],
    queryFn: api.qbtListTorrents,
    refetchInterval: 2500,
    retry: false,
  });

  useEffect(() => {
    const unlistenMatches = listen("qbt-matches-updated", () => {
      queryClient.invalidateQueries({ queryKey: ["qbt-torrents"] });
    });
    const unlistenSync = listen("qbt-library-synced", () => {
      queryClient.invalidateQueries({ queryKey: ["media-list"] });
      queryClient.invalidateQueries({ queryKey: ["filter-options"] });
    });
    return () => {
      unlistenMatches.then((fn) => fn());
      unlistenSync.then((fn) => fn());
    };
  }, [queryClient]);

  useEffect(() => {
    if (folders.length === 0) return;
    const watchedRoots = folders.map((f) => f.path.toLowerCase().replace(/[\\/]+$/, ""));
    const newlyCompleted: TorrentItem[] = [];

    for (const t of torrents) {
      if (!t.is_media) continue;
      if (t.progress < 1) {
        inProgressHashes.add(t.hash);
        continue;
      }
      // Only auto-scan if we observed this torrent downloading (< 100%) in this session
      if (
        t.media_item_id === null &&
        inProgressHashes.has(t.hash) &&
        !autoScannedCompletedHashes.has(t.hash)
      ) {
        const p = (t.content_path || t.save_path).toLowerCase().replace(/[\\/]+$/, "");
        if (watchedRoots.some((root) => p === root || p.startsWith(`${root}\\`) || p.startsWith(`${root}/`))) {
          newlyCompleted.push(t);
        }
      }
    }

    if (newlyCompleted.length === 0) return;
    for (const t of newlyCompleted) {
      autoScannedCompletedHashes.add(t.hash);
      inProgressHashes.delete(t.hash);
    }
    api
      .scanLibrary()
      .then(() => {
        queryClient.invalidateQueries({ queryKey: ["media-list"] });
        queryClient.invalidateQueries({ queryKey: ["filter-options"] });
        queryClient.invalidateQueries({ queryKey: ["qbt-torrents"] });
      })
      .catch(() => {});
  }, [torrents, folders, queryClient]);

  useEffect(() => {
    if (!ctxMenu) return;
    const close = () => setCtxMenu(null);
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") close();
    };
    window.addEventListener("click", close);
    window.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener("click", close);
      window.removeEventListener("keydown", onKey);
    };
  }, [ctxMenu]);

  useEffect(() => {
    setTogglingTorrents((prev) => {
      const keys = Object.keys(prev);
      if (keys.length === 0) return prev;
      let changed = false;
      const next = { ...prev };
      for (const hash of keys) {
        const torrent = torrents.find((t) => t.hash === hash);
        if (!torrent) {
          delete next[hash];
          changed = true;
          continue;
        }
        const paused = isPausedState(torrent.state);
        if ((prev[hash] === "pausing" && paused) || (prev[hash] === "resuming" && !paused)) {
          delete next[hash];
          changed = true;
        }
      }
      return changed ? next : prev;
    });
  }, [torrents]);

  async function handlePauseResume(item: TorrentItem) {
    if (togglingTorrents[item.hash]) return;
    setActionError(null);
    const paused = isPausedState(item.state);
    const action: "pausing" | "resuming" = paused ? "resuming" : "pausing";
    setTogglingTorrents((prev) => ({ ...prev, [item.hash]: action }));
    try {
      if (paused) {
        const path = item.content_path || item.save_path;
        await api.qbtResumeTorrents([item.hash], path ? [path] : undefined);
        if (item.is_media && item.progress >= 1 && item.media_item_id === null) {
          api.scanLibrary().then(() => {
            queryClient.invalidateQueries({ queryKey: ["media-list"] });
            queryClient.invalidateQueries({ queryKey: ["qbt-torrents"] });
          }).catch(() => {});
        }
      } else {
        await api.qbtPauseTorrents([item.hash]);
      }
      setTimeout(() => {
        void refetchTorrents();
      }, 600);
      setTimeout(() => {
        setTogglingTorrents((prev) => {
          if (!prev[item.hash]) return prev;
          const next = { ...prev };
          delete next[item.hash];
          return next;
        });
      }, 4000);
    } catch (err) {
      setTogglingTorrents((prev) => {
        if (!prev[item.hash]) return prev;
        const next = { ...prev };
        delete next[item.hash];
        return next;
      });
      setActionError(String(err));
    }
  }

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape" && selectionMode && !bulkDeleteOpen && !deleteTarget) {
        clearSelection();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [selectionMode, bulkDeleteOpen, deleteTarget]);

  const activeDeleteTargets: TorrentItem[] = bulkDeleteOpen
    ? torrents.filter((t) => selectedHashes.has(t.hash))
    : deleteTarget
      ? [deleteTarget]
      : [];
  const deleteDialogOpen = activeDeleteTargets.length > 0;
  const anyDeleteInLibrary = activeDeleteTargets.some((t) => t.media_item_id !== null);

  function closeDeleteDialog() {
    if (deleting) return;
    setDeleteTarget(null);
    setBulkDeleteOpen(false);
  }

  async function handleBulkResume() {
    const targets = torrents.filter((t) => selectedHashes.has(t.hash));
    if (targets.length === 0 || bulkBusy) return;
    setBulkBusy(true);
    setActionError(null);
    try {
      const hashes = targets.map((t) => t.hash);
      const paths = targets
        .map((t) => t.content_path || t.save_path)
        .filter((p): p is string => Boolean(p));
      await api.qbtResumeTorrents(hashes, paths.length > 0 ? paths : undefined);
      setToast(`Resumed ${targets.length} ${targets.length === 1 ? "download" : "downloads"}`);
      setTimeout(() => {
        void refetchTorrents();
      }, 600);
    } catch (err) {
      setActionError(String(err));
    } finally {
      setBulkBusy(false);
    }
  }

  async function handleBulkPause() {
    const targets = torrents.filter((t) => selectedHashes.has(t.hash));
    if (targets.length === 0 || bulkBusy) return;
    setBulkBusy(true);
    setActionError(null);
    try {
      await api.qbtPauseTorrents(targets.map((t) => t.hash));
      setToast(`Paused ${targets.length} ${targets.length === 1 ? "download" : "downloads"}`);
      setTimeout(() => {
        void refetchTorrents();
      }, 600);
    } catch (err) {
      setActionError(String(err));
    } finally {
      setBulkBusy(false);
    }
  }

  async function handleConfirmDelete() {
    if (activeDeleteTargets.length === 0) return;
    if (!removeFromQbt && !removeFromLibrary) return;
    setDeleting(true);
    setActionError(null);
    try {
      if (removeFromLibrary) {
        const mediaIds = Array.from(
          new Set(
            activeDeleteTargets
              .map((t) => t.media_item_id)
              .filter((id): id is number => id !== null && id !== undefined),
          ),
        );
        if (mediaIds.length > 0) {
          await api.removeMediaItems(mediaIds, false);
          queryClient.invalidateQueries({ queryKey: ["media-list"] });
          queryClient.invalidateQueries({ queryKey: ["filter-options"] });
        }
      }
      if (removeFromQbt) {
        await api.qbtDeleteTorrents(
          activeDeleteTargets.map((t) => t.hash),
          deleteFiles,
        );
      }
      const removedCount = activeDeleteTargets.length;
      const wasBulk = bulkDeleteOpen;
      setDeleteTarget(null);
      setBulkDeleteOpen(false);
      setRemoveFromQbt(true);
      setRemoveFromLibrary(false);
      setDeleteFiles(false);
      if (wasBulk) {
        clearSelection();
        setToast(`Removed ${removedCount} ${removedCount === 1 ? "download" : "downloads"}`);
      }
      await refetchTorrents();
    } catch (err) {
      setActionError(String(err));
    } finally {
      setDeleting(false);
    }
  }

  function openMagnetDialog() {
    setMagnetSavePath(defaultMovieSavePath ?? "");
    setMagnetOpen(true);
  }

  async function handleBrowseMagnetPath() {
    const selected = await openDialog({
      directory: true,
      multiple: false,
      title: "Select Download Folder",
    });
    if (typeof selected === "string" && selected.trim()) {
      setMagnetSavePath(selected);
    }
  }

  async function handleAddMagnetSubmit(paused: boolean) {
    if (!magnetInput.trim()) return;
    setAddingMagnet(true);
    setActionError(null);
    try {
      const cat =
        magnetType === "movie"
          ? "movies"
          : magnetType === "tv"
            ? "tv"
            : magnetType === "game"
              ? "games"
              : magnetType === "program"
                ? "software"
                : undefined;
      await api.qbtAddMagnet(
        magnetInput.trim(),
        magnetSavePath.trim() || null,
        paused,
        { category: cat },
      );
      setMagnetInput("");
      setMagnetType("auto");
      setMagnetOpen(false);
      showToast(paused ? "Added magnet paused to qBittorrent" : "Started magnet download in qBittorrent");
      await refetchTorrents();
    } catch (err) {
      setActionError(String(err));
    } finally {
      setAddingMagnet(false);
    }
  }

  async function handleSetTorrentType(
    item: TorrentItem,
    mediaType: "movie" | "tv" | "game" | "program",
  ) {
    setCtxMenu(null);
    setActionError(null);
    try {
      await api.qbtSetTorrentType(item.hash, item.title, mediaType);
      await refetchTorrents();
      showToast(`Set "${item.title}" as ${mediaType}`);
    } catch (err) {
      setActionError(String(err));
    }
  }

  function openFixMatch(item: TorrentItem) {
    setFixTarget(item);
    setFixQuery(item.title);
    setFixMediaType(item.media_type === "tv" ? "tv" : "movie");
    setFixResults([]);
  }

  async function runFixSearch(e: React.FormEvent) {
    e.preventDefault();
    if (!fixQuery.trim()) return;
    setFixSearching(true);
    try {
      const res = await api.searchTmdb(fixQuery.trim(), fixMediaType, null);
      setFixResults(res);
    } catch (err) {
      setActionError(String(err));
    } finally {
      setFixSearching(false);
    }
  }

  async function applyFixCandidate(c: TmdbSearchCandidate) {
    if (!fixTarget) return;
    try {
      await api.qbtFixMatch(fixTarget.hash, c.tmdb_id, c.media_type);
      setFixTarget(null);
      await refetchTorrents();
      queryClient.invalidateQueries({ queryKey: ["media-list"] });
      queryClient.invalidateQueries({ queryKey: ["media-detail"] });
      showToast(`Matched to ${c.title}`);
    } catch (err) {
      setActionError(String(err));
    }
  }

  function matchesType(t: TorrentItem, filter: MediaTypeFilter): boolean {
    if (filter === "movie") return t.is_media && t.media_type !== "tv";
    if (filter === "tv") return t.is_media && t.media_type === "tv";
    if (filter === "game") return !t.is_media && t.media_type === "game";
    if (filter === "program") return !t.is_media && t.media_type !== "game";
    return true;
  }

  function matchesStatus(t: TorrentItem, filter: StateFilter): boolean {
    if (filter === "downloading") return t.progress < 1 && isDownloadingState(t.state);
    if (filter === "paused") return isResumablePaused(t);
    if (filter === "queued") return isNotStarted(t);
    if (filter === "completed") return t.progress >= 1;
    return true;
  }

  function matchesFacetFilters(
    t: TorrentItem,
    exclude: "type" | "status" | "genre" | "none",
  ): boolean {
    if (exclude !== "type" && !matchesType(t, mediaTypeFilter)) return false;
    if (exclude !== "status" && !matchesStatus(t, stateFilter)) return false;
    if (
      exclude !== "genre" &&
      selectedGenres.length > 0 &&
      !selectedGenres.every((g) => t.genres.includes(g))
    ) {
      return false;
    }
    if (selectedYear !== "all") {
      if (/^\d{4}s$/.test(selectedYear)) {
        const dec = Number(selectedYear.slice(0, 4));
        if (t.year === null || t.year < dec || t.year > dec + 9) return false;
      } else if (t.year !== Number(selectedYear)) {
        return false;
      }
    }
    if (searchText.trim()) {
      const q = searchText.toLowerCase();
      if (!t.title.toLowerCase().includes(q) && !t.name.toLowerCase().includes(q)) {
        return false;
      }
    }
    return true;
  }

  const statusPool = torrents.filter((t) => matchesFacetFilters(t, "status"));
  const statusCounts = {
    all: statusPool.length,
    downloading: statusPool.filter((t) => matchesStatus(t, "downloading")).length,
    paused: statusPool.filter((t) => matchesStatus(t, "paused")).length,
    queued: statusPool.filter((t) => matchesStatus(t, "queued")).length,
    completed: statusPool.filter((t) => matchesStatus(t, "completed")).length,
  };

  const typePool = torrents.filter((t) => matchesFacetFilters(t, "type"));
  const mediaTypeCounts = {
    everything: typePool.length,
    movie: typePool.filter((t) => matchesType(t, "movie")).length,
    tv: typePool.filter((t) => matchesType(t, "tv")).length,
    game: typePool.filter((t) => matchesType(t, "game")).length,
    program: typePool.filter((t) => matchesType(t, "program")).length,
  };

  const genrePool = torrents.filter((t) => matchesFacetFilters(t, "genre"));
  const genreOptions = Array.from(
    genrePool
      .flatMap((t) => t.genres)
      .reduce((acc, g) => acc.set(g, (acc.get(g) ?? 0) + 1), new Map<string, number>()),
  )
    .map(([name, count]) => ({ name, count }))
    .sort((a, b) => b.count - a.count || a.name.localeCompare(b.name));

  const availableYears = Array.from(
    new Set(
      torrents
        .filter((t) => matchesFacetFilters(t, "none"))
        .map((t) => t.year)
        .filter((y): y is number => y !== null && y > 0),
    ),
  ).sort((a, b) => b - a);

  const filteredTorrents = torrents.filter((t) => matchesFacetFilters(t, "none"));

  function statusOrder(item: TorrentItem): number {
    if (item.progress < 1 && isDownloadingState(item.state)) return 0;
    if (isResumablePaused(item)) return 1;
    if (isNotStarted(item)) return 2;
    if (item.progress >= 1) return 3;
    return 4;
  }

  function typeOrder(item: TorrentItem): number {
    if (item.is_media && item.media_type !== "tv") return 0;
    if (item.is_media && item.media_type === "tv") return 1;
    if (!item.is_media && item.media_type === "game") return 2;
    return 3;
  }

  const sortedTorrents = [...filteredTorrents].sort((a, b) => {
    switch (sortBy) {
      case "status":
        return statusOrder(a) - statusOrder(b) || b.added_on - a.added_on;
      case "type":
        return typeOrder(a) - typeOrder(b) || a.title.localeCompare(b.title);
      case "progress_desc":
        return b.progress - a.progress || b.added_on - a.added_on;
      case "size_desc":
        return b.size - a.size;
      case "title_asc":
        return a.title.localeCompare(b.title);
      case "added_desc":
      default:
        return b.added_on - a.added_on;
    }
  });

  return (
    <div className="space-y-5 pb-12">
      <Toast message={toast} />

      {/* Floating Multi-Action Bar */}
      {selectionMode && (
        <div
          onClick={(e) => e.stopPropagation()}
          className="fixed bottom-5 left-1/2 z-40 flex max-w-[95vw] -translate-x-1/2 flex-nowrap items-center gap-1.5 overflow-x-auto whitespace-nowrap rounded-2xl border border-[hsl(var(--border))] bg-[hsl(var(--card))] px-3 py-2 shadow-[0_12px_32px_rgba(0,0,0,0.5)]"
        >
          <span className="inline-flex h-6 min-w-6 items-center justify-center rounded-full bg-[hsl(var(--primary))]/15 px-2 font-mono text-xs font-semibold text-[hsl(var(--primary))] tabular-nums">
            {selectedHashes.size}
          </span>
          <Button
            size="sm"
            variant="ghost"
            onClick={() => {
              const allVisibleSelected =
                sortedTorrents.length > 0 &&
                sortedTorrents.every((t) => selectedHashes.has(t.hash));
              if (allVisibleSelected) {
                setSelectedHashes(new Set());
              } else {
                setSelectedHashes(new Set(sortedTorrents.map((t) => t.hash)));
              }
            }}
          >
            {sortedTorrents.length > 0 &&
            sortedTorrents.every((t) => selectedHashes.has(t.hash))
              ? "Clear"
              : "Select All"}
          </Button>
          <Button
            size="sm"
            variant="secondary"
            disabled={selectedHashes.size === 0 || bulkBusy}
            onClick={handleBulkResume}
          >
            {bulkBusy ? (
              <Loader2 className="h-3.5 w-3.5 animate-spin" />
            ) : (
              <Play className="h-3.5 w-3.5" />
            )}
            Resume / Start
          </Button>
          <Button
            size="sm"
            variant="outline"
            disabled={selectedHashes.size === 0 || bulkBusy}
            onClick={handleBulkPause}
          >
            <Pause className="h-3.5 w-3.5" />
            Pause
          </Button>
          <Button
            size="sm"
            variant="destructive"
            disabled={selectedHashes.size === 0 || bulkBusy}
            onClick={() => {
              setDeleteTarget(null);
              setRemoveFromQbt(true);
              setRemoveFromLibrary(false);
              setDeleteFiles(false);
              setBulkDeleteOpen(true);
            }}
          >
            <Trash2 className="h-3.5 w-3.5" />
            Remove
          </Button>
          <Button
            size="sm"
            variant="ghost"
            onClick={clearSelection}
            aria-label="Exit selection mode"
            title="Done selecting"
          >
            <X className="h-3.5 w-3.5" />
          </Button>
        </div>
      )}

      {actionError && (
        <div className="rounded-xl border border-red-500/30 bg-red-500/10 px-4 py-2.5 text-xs text-red-300">
          {actionError}
        </div>
      )}

      <div className="space-y-4">
          {/* Toolbar */}
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="flex flex-wrap items-center gap-2">
              {onSearchChange && (
                <div className="relative w-56">
                  <Search className="pointer-events-none absolute left-2.5 top-2 h-4 w-4 text-[hsl(var(--muted-foreground))]" />
                  <Input
                    value={searchText}
                    onChange={(e) => onSearchChange(e.target.value)}
                    placeholder="Filter downloads"
                    className={cn("h-8 text-xs", searchText ? "pl-8 pr-7" : "pl-8")}
                  />
                  {searchText && (
                    <Tooltip
                      content="Clear search"
                      side="bottom"
                      className="absolute right-1.5 top-1.5"
                    >
                      <button
                        type="button"
                        onClick={() => onSearchChange("")}
                        className="rounded p-0.5 text-[hsl(var(--muted-foreground))] hover:bg-[hsl(var(--accent))] hover:text-[hsl(var(--foreground))] cursor-pointer"
                      >
                        <X className="h-3.5 w-3.5" />
                      </button>
                    </Tooltip>
                  )}
                </div>
              )}

              <Select
                size="sm"
                value={stateFilter}
                onChange={(e) => setStateFilter(e.target.value as StateFilter)}
                className="w-44"
                icons={{
                  all: <Layers className="h-3.5 w-3.5 text-[hsl(var(--muted-foreground))]" />,
                  downloading: <Download className="h-3.5 w-3.5 text-sky-400" />,
                  paused: <Pause className="h-3.5 w-3.5 text-amber-400" />,
                  queued: <Play className="h-3.5 w-3.5 text-zinc-400" />,
                  completed: <CheckCircle2 className="h-3.5 w-3.5 text-emerald-400" />,
                }}
              >
                <option value="all">All Status ({statusCounts.all})</option>
                <option value="downloading">Downloading ({statusCounts.downloading})</option>
                <option value="paused">Paused ({statusCounts.paused})</option>
                <option value="queued">Not Started ({statusCounts.queued})</option>
                <option value="completed">Completed ({statusCounts.completed})</option>
              </Select>

              <Select
                size="sm"
                value={mediaTypeFilter}
                onChange={(e) => setMediaTypeFilter(e.target.value as MediaTypeFilter)}
                className="w-44"
                icons={{
                  everything: <Layers className="h-3.5 w-3.5 text-[hsl(var(--muted-foreground))]" />,
                  movie: <Film className="h-3.5 w-3.5 text-amber-400" />,
                  tv: <Tv className="h-3.5 w-3.5 text-sky-400" />,
                  game: <Gamepad2 className="h-3.5 w-3.5 text-violet-400" />,
                  program: <AppWindow className="h-3.5 w-3.5 text-zinc-400" />,
                }}
              >
                <option value="everything">All Types ({mediaTypeCounts.everything})</option>
                <option value="movie">Movies ({mediaTypeCounts.movie})</option>
                <option value="tv">TV Shows ({mediaTypeCounts.tv})</option>
                <option value="game">Games ({mediaTypeCounts.game})</option>
                <option value="program">Programs ({mediaTypeCounts.program})</option>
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
                  status: <ArrowUpDown className="h-3.5 w-3.5 text-[hsl(var(--muted-foreground))]" />,
                  type: <ArrowUpDown className="h-3.5 w-3.5 text-[hsl(var(--muted-foreground))]" />,
                  progress_desc: <ArrowUpDown className="h-3.5 w-3.5 text-[hsl(var(--muted-foreground))]" />,
                  size_desc: <ArrowUpDown className="h-3.5 w-3.5 text-[hsl(var(--muted-foreground))]" />,
                  title_asc: <ArrowUpDown className="h-3.5 w-3.5 text-[hsl(var(--muted-foreground))]" />,
                }}
              >
                <option value="added_desc">Last Added</option>
                <option value="status">Sort: Status</option>
                <option value="type">Sort: Type</option>
                <option value="progress_desc">Sort: Progress</option>
                <option value="size_desc">Sort: Size</option>
                <option value="title_asc">Sort: Title (A–Z)</option>
              </Select>
            </div>
            <div className="flex items-center gap-2">
              <Button
                type="button"
                variant={selectionMode ? "secondary" : "outline"}
                size="sm"
                onClick={(e) => {
                  e.stopPropagation();
                  if (selectionMode) clearSelection();
                  else setSelectionMode(true);
                }}
              >
                <CheckSquare className="h-3.5 w-3.5" />
                {selectionMode ? "Done Selecting" : "Select"}
              </Button>
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={openMagnetDialog}
              >
                <Link2 className="h-3.5 w-3.5" />
                Add Magnet
              </Button>
              <Button
                type="button"
                size="sm"
                variant="outline"
                onClick={() => refetchTorrents()}
                title="Refresh torrents from qBittorrent"
                aria-label="Refresh torrents"
              >
                <RefreshCw className={cn("h-3.5 w-3.5", torrentsFetching && "animate-spin")} />
              </Button>
              <Button
                type="button"
                variant="ghost"
                size="sm"
                onClick={onOpenSettings}
                title="qBittorrent Settings"
              >
                <Settings className="h-4 w-4" />
              </Button>
            </div>
          </div>

          {torrentsError ? (
            <div className="mx-auto max-w-lg rounded-2xl border border-dashed border-[hsl(var(--border))] bg-[hsl(var(--card))] p-8 text-center space-y-4">
              <Download className="mx-auto h-8 w-8 text-[hsl(var(--muted-foreground))]" />
              <div className="space-y-1">
                <h3 className="text-sm font-medium">
                  {String(torrentsError).toLowerCase().includes("qBittorrent is closed".toLowerCase())
                    ? "qBittorrent is not running"
                    : "qBittorrent not connected"}
                </h3>
                <p className="text-xs text-[hsl(var(--muted-foreground))]">
                  {String(torrentsError)}
                </p>
              </div>
              <div className="flex justify-center gap-2">
                <Button size="sm" variant="outline" onClick={() => refetchTorrents()}>
                  Retry
                </Button>
                <Button size="sm" onClick={onOpenSettings}>
                  Configure qBittorrent
                </Button>
              </div>
            </div>
          ) : torrentsLoading ? (
            <div className="flex items-center justify-center py-20 text-sm text-[hsl(var(--muted-foreground))] gap-2">
              <Loader2 className="h-4 w-4 animate-spin" />
              Loading qBittorrent transfers...
            </div>
          ) : sortedTorrents.length === 0 ? (
            <div className="rounded-2xl border border-dashed border-[hsl(var(--border))] bg-[hsl(var(--card))] p-10 text-center space-y-3">
              <Film className="mx-auto h-8 w-8 text-[hsl(var(--muted-foreground))]" />
              <p className="text-sm text-[hsl(var(--muted-foreground))]">
                No torrents match the current filter.
              </p>
              {onOpenYts && (
                <Button size="sm" variant="outline" onClick={onOpenYts}>
                  Search YTS Films
                </Button>
              )}
            </div>
          ) : (
            <div className="grid grid-cols-2 gap-4 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-5 xl:grid-cols-6">
              {sortedTorrents.map((item) => {
                const posterSrc = localImageUrl(item.poster_local_path);
                const pct = Math.round(item.progress * 100);
                const badge = stateLabel(item);
                const paused = isPausedState(item.state);
                const speed = formatSpeed(item.dlspeed);
                const eta = formatEta(item.eta);
                const selected = selectedHashes.has(item.hash);

                return (
                  <div
                    key={item.hash}
                    onContextMenu={(e) => {
                      e.preventDefault();
                      setCtxMenu({ x: e.clientX, y: e.clientY, item });
                    }}
                    className={cn(
                      "group flex flex-col overflow-hidden rounded-xl border bg-[hsl(var(--card))] transition-colors",
                      selected
                        ? "border-[hsl(var(--primary))] ring-2 ring-[hsl(var(--primary))]/60"
                        : "border-[hsl(var(--border))] hover:border-white/20",
                    )}
                  >
                    {/* Poster */}
                    <div
                      onClick={(e) => {
                        if (e.ctrlKey || e.metaKey || selectionMode) {
                          e.preventDefault();
                          toggleSelectHash(item.hash);
                          return;
                        }
                        openTorrentTitlePage(item);
                      }}
                      className={cn(
                        "relative aspect-[2/3] w-full overflow-hidden bg-zinc-900",
                        (selectionMode ||
                          (item.media_item_id && onOpenMedia) ||
                          (item.is_media && item.tmdb_id && onOpenDiscoverDetail)) &&
                          "cursor-pointer",
                      )}
                    >
                      {posterSrc ? (
                        <img
                          src={posterSrc}
                          alt={item.title}
                          className="h-full w-full object-cover transition-transform duration-300 group-hover:scale-[1.03]"
                          loading="lazy"
                        />
                      ) : (
                        <div className="flex h-full w-full flex-col items-center justify-center gap-2 p-3 text-center text-[hsl(var(--muted-foreground))]">
                          {!item.is_media && item.media_type === "game" ? (
                            <Gamepad2 className="h-8 w-8 opacity-40" />
                          ) : !item.is_media ? (
                            <AppWindow className="h-8 w-8 opacity-40" />
                          ) : item.media_type === "tv" ? (
                            <Tv className="h-8 w-8 opacity-40" />
                          ) : (
                            <Film className="h-8 w-8 opacity-40" />
                          )}
                          <span className="line-clamp-3 text-[11px] leading-tight">
                            {item.title}
                          </span>
                        </div>
                      )}

                      {/* Top badges */}
                      <div className="absolute inset-x-2 top-2 flex items-start justify-between gap-1">
                        <div className="flex flex-wrap items-center gap-1">
                          {(selectionMode || selected) && (
                            <button
                              type="button"
                              aria-label={selected ? "Deselect download" : "Select download"}
                              onClick={(e) => {
                                e.stopPropagation();
                                toggleSelectHash(item.hash);
                              }}
                              className={cn(
                                "inline-flex h-5 w-5 shrink-0 items-center justify-center rounded border transition-colors cursor-pointer",
                                selected
                                  ? "border-[hsl(var(--primary))] bg-[hsl(var(--primary))] text-[hsl(var(--primary-foreground))]"
                                  : "border-white/50 bg-black/70 text-transparent hover:border-white",
                              )}
                            >
                              <Check className="h-3.5 w-3.5" strokeWidth={2.5} />
                            </button>
                          )}
                          <MediaTypeBadge
                            mediaType={
                              !item.is_media && item.media_type === "game"
                                ? "game"
                                : !item.is_media
                                  ? "program"
                                  : item.media_type === "tv"
                                    ? "tv"
                                    : "movie"
                            }
                          />
                          {item.resolution && (
                            <span className="inline-flex h-5 items-center rounded bg-black/80 px-1.5 font-mono text-[10px] font-medium leading-none text-zinc-100 tabular-nums">
                              {item.resolution}
                            </span>
                          )}
                          {item.runtime != null && item.runtime > 0 && (
                            <span className="inline-flex h-5 items-center rounded bg-black/80 px-1.5 font-mono text-[10px] font-medium leading-none text-zinc-100 tabular-nums">
                              {formatDuration(item.runtime)}
                            </span>
                          )}
                        </div>
                        <span
                          className={cn(
                            "inline-flex h-5 shrink-0 items-center rounded border px-1.5 font-mono text-[10px] font-medium leading-none backdrop-blur-sm tabular-nums",
                            badge.tone,
                          )}
                        >
                          {badge.text}
                        </span>
                      </div>

                      {/* Progress overlay */}
                      <div className="absolute inset-x-0 bottom-0 bg-gradient-to-t from-black/90 via-black/60 to-transparent p-2.5 pt-6">
                        <div className="mb-1 flex items-center justify-between text-[10px] font-mono text-zinc-200 tabular-nums">
                          <span>{pct}%</span>
                          <span>
                            {item.progress < 1 && speed
                              ? `${speed}${eta ? ` · ${eta}` : ""}`
                              : formatBytes(item.size)}
                          </span>
                        </div>
                        <div className="h-1.5 w-full overflow-hidden rounded-full bg-white/15">
                          <div
                            className={cn(
                              "h-full transition-all duration-300",
                              item.progress >= 1
                                ? "bg-emerald-400"
                                : paused
                                  ? "bg-amber-400"
                                  : "bg-sky-400",
                            )}
                            style={{ width: `${Math.min(100, Math.max(0, pct))}%` }}
                          />
                        </div>
                      </div>
                    </div>

                    {/* Metadata & Actions */}
                    <div className="flex flex-1 flex-col justify-between p-3 space-y-2.5">
                      <div>
                        <h3
                          onClick={(e) => {
                            if (e.ctrlKey || e.metaKey || selectionMode) {
                              e.preventDefault();
                              toggleSelectHash(item.hash);
                              return;
                            }
                            openTorrentTitlePage(item);
                          }}
                          className={cn(
                            "text-sm font-medium leading-tight text-[hsl(var(--foreground))] line-clamp-1",
                            (selectionMode ||
                              (item.media_item_id && onOpenMedia) ||
                              (item.is_media && item.tmdb_id && onOpenDiscoverDetail)) &&
                              "cursor-pointer hover:text-[hsl(var(--primary))]",
                          )}
                          title={item.name}
                        >
                          {item.title}
                        </h3>
                        <p className="mt-1 flex items-center gap-1 text-xs text-[hsl(var(--muted-foreground))] truncate tabular-nums">
                          {item.year !== null || item.director ? (
                            <>
                              {item.year !== null && (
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
                              )}
                              {item.year !== null && item.director && (
                                <span className="shrink-0">·</span>
                              )}
                              {item.director &&
                                (onOpenDirector ? (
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
                                ))}
                            </>
                          ) : (
                            <span className="truncate">
                              {item.media_type === "tv" ? "TV Show" : "Movie"} · {item.num_seeds} seeds
                            </span>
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

                      <div className="flex items-center justify-between gap-1 border-t border-[hsl(var(--border))] pt-2">
                        <Tooltip
                          content={
                            isNotStarted(item)
                              ? "Start Download"
                              : paused
                                ? "Resume Download"
                                : "Pause Download"
                          }
                          side="top"
                        >
                          <Button
                            type="button"
                            size="sm"
                            variant="ghost"
                            className="h-7 px-2"
                            disabled={Boolean(togglingTorrents[item.hash])}
                            onClick={() => handlePauseResume(item)}
                          >
                            {togglingTorrents[item.hash] ? (
                              <Loader2 className="h-3.5 w-3.5 animate-spin" />
                            ) : paused ? (
                              <Play className="h-3.5 w-3.5" />
                            ) : (
                              <Pause className="h-3.5 w-3.5" />
                            )}
                          </Button>
                        </Tooltip>
                        {item.is_media && item.progress < 1 && (
                          <Tooltip
                            content={
                              streamSession?.session.hash === item.hash.toLowerCase()
                                ? streamLaunchedRef.current === streamSession.session.hash
                                  ? "Open Player Again"
                                  : `Buffering (${Math.round(streamStatus?.progress_pct ?? 0)}%)`
                                : "Stream in Player"
                            }
                            side="top"
                          >
                            <Button
                              type="button"
                              size="sm"
                              variant={
                                streamSession?.session.hash === item.hash.toLowerCase()
                                  ? "secondary"
                                  : "ghost"
                              }
                              className="h-7 gap-1 px-2 text-sky-400 hover:text-sky-300"
                              disabled={startingStreamHash === item.hash}
                              onClick={() => {
                                if (
                                  streamSession?.session.hash === item.hash.toLowerCase() &&
                                  streamStatus?.ready
                                ) {
                                  api.launchStreamPlayer(
                                    streamSession.session.stream_url,
                                    streamStatus.file_path,
                                  );
                                } else {
                                  handleStreamCard(item);
                                }
                              }}
                            >
                              {startingStreamHash === item.hash ||
                              (streamSession?.session.hash === item.hash.toLowerCase() &&
                                !streamStatus?.ready) ? (
                                <>
                                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                                  {streamSession?.session.hash === item.hash.toLowerCase() &&
                                    streamStatus && (
                                      <span className="font-mono text-[10px] tabular-nums">
                                        {Math.round(streamStatus.progress_pct)}%
                                      </span>
                                    )}
                                </>
                              ) : (
                                <Radio className="h-3.5 w-3.5" />
                              )}
                            </Button>
                          </Tooltip>
                        )}
                        <Tooltip content="Open Folder" side="top">
                          <Button
                            type="button"
                            size="sm"
                            variant="ghost"
                            className="h-7 px-2"
                            onClick={() =>
                              api.openInExplorer(item.content_path || item.save_path)
                            }
                          >
                            <FolderOpen className="h-3.5 w-3.5" />
                          </Button>
                        </Tooltip>
                        {item.is_media && (
                          <Tooltip content="Fix TMDB Match" side="top">
                            <Button
                              type="button"
                              size="sm"
                              variant="ghost"
                              className="h-7 px-2"
                              onClick={() => openFixMatch(item)}
                            >
                              <Sparkles className="h-3.5 w-3.5" />
                            </Button>
                          </Tooltip>
                        )}
                        {item.media_item_id && onOpenMedia && (
                          <Tooltip content="Open in Library" side="top">
                            <Button
                              type="button"
                              size="sm"
                              variant="ghost"
                              className="h-7 px-2 text-emerald-400 hover:text-emerald-300"
                              onClick={() => onOpenMedia(item.media_item_id!)}
                            >
                              <Library className="h-3.5 w-3.5" />
                            </Button>
                          </Tooltip>
                        )}
                        <Tooltip content="Remove Torrent" side="top">
                          <Button
                            type="button"
                            size="sm"
                            variant="ghost"
                            className="h-7 px-2 text-red-400 hover:text-red-300"
                            onClick={() => {
                              setRemoveFromQbt(true);
                              setRemoveFromLibrary(false);
                              setDeleteFiles(false);
                              setDeleteTarget(item);
                            }}
                          >
                            <Trash2 className="h-3.5 w-3.5" />
                          </Button>
                        </Tooltip>
                      </div>
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>

      {/* Add Magnet Dialog */}
      <Dialog
        open={magnetOpen}
        onOpenChange={(o) => !o && !addingMagnet && setMagnetOpen(false)}
      >
        <DialogContent
          className="max-w-lg p-6"
          onClose={() => !addingMagnet && setMagnetOpen(false)}
        >
          <DialogHeader className="mb-5">
            <DialogTitle>Add Magnet Link</DialogTitle>
            <DialogDescription>
              Paste a magnet URI, pick its type, and choose where to save it.
            </DialogDescription>
          </DialogHeader>

          <div className="space-y-5">
            <div className="space-y-2">
              <label className="block text-xs font-medium text-[hsl(var(--muted-foreground))]">
                Magnet URI
              </label>
              <Input
                value={magnetInput}
                onChange={(e) => setMagnetInput(e.target.value)}
                placeholder="magnet:?xt=urn:btih:..."
                className="font-mono text-xs"
                autoFocus
              />
            </div>

            <div className="space-y-2">
              <label className="block text-xs font-medium text-[hsl(var(--muted-foreground))]">
                Torrent Type
              </label>
              <Select
                value={magnetType}
                onChange={(e) =>
                  setMagnetType(
                    e.target.value as "auto" | "movie" | "tv" | "game" | "program",
                  )
                }
                icons={{
                  auto: <Layers className="h-3.5 w-3.5 text-[hsl(var(--muted-foreground))]" />,
                  movie: <Film className="h-3.5 w-3.5 text-amber-400" />,
                  tv: <Tv className="h-3.5 w-3.5 text-sky-400" />,
                  game: <Gamepad2 className="h-3.5 w-3.5 text-violet-400" />,
                  program: <AppWindow className="h-3.5 w-3.5 text-zinc-400" />,
                }}
              >
                <option value="auto">Auto-detect</option>
                <option value="movie">Movie</option>
                <option value="tv">TV Show</option>
                <option value="game">Game</option>
                <option value="program">Program</option>
              </Select>
            </div>

            <div className="space-y-2">
              <div className="flex items-center justify-between gap-2">
                <label className="block text-xs font-medium text-[hsl(var(--muted-foreground))]">
                  Download Location
                </label>
                {folders.length > 0 && (
                  <div className="flex flex-wrap gap-1.5">
                    {folders.map((f) => {
                      const active = magnetSavePath === f.path;
                      return (
                        <button
                          key={f.id}
                          type="button"
                          onClick={() => setMagnetSavePath(f.path)}
                          className={
                            active
                              ? "inline-flex items-center gap-1 rounded-md border border-emerald-500/40 bg-emerald-500/15 px-2 py-0.5 text-[11px] font-medium text-emerald-300 cursor-pointer"
                              : "inline-flex items-center gap-1 rounded-md border border-[hsl(var(--border))] bg-[hsl(var(--background))] px-2 py-0.5 text-[11px] text-[hsl(var(--muted-foreground))] hover:text-[hsl(var(--foreground))] cursor-pointer"
                          }
                        >
                          <FolderOpen className="h-3 w-3" />
                          <span className="max-w-[150px] truncate">{f.path}</span>
                        </button>
                      );
                    })}
                  </div>
                )}
              </div>
              <div className="flex gap-2">
                <Input
                  value={magnetSavePath}
                  onChange={(e) => setMagnetSavePath(e.target.value)}
                  placeholder="Leave empty for qBittorrent default folder..."
                  className="font-mono text-xs"
                />
                <Button
                  type="button"
                  variant="outline"
                  onClick={handleBrowseMagnetPath}
                >
                  Browse...
                </Button>
              </div>
            </div>

            <div className="flex items-center justify-between gap-3 border-t border-[hsl(var(--border))] pt-4">
              <Button
                type="button"
                variant="ghost"
                disabled={addingMagnet}
                onClick={() => setMagnetOpen(false)}
              >
                Cancel
              </Button>
              <div className="flex items-center gap-2">
                <Button
                  type="button"
                  variant="outline"
                  disabled={addingMagnet || !magnetInput.trim()}
                  onClick={() => handleAddMagnetSubmit(true)}
                >
                  {addingMagnet ? (
                    <Loader2 className="h-3.5 w-3.5 animate-spin" />
                  ) : (
                    <Pause className="h-3.5 w-3.5" />
                  )}
                  Add Paused
                </Button>
                <Button
                  type="button"
                  disabled={addingMagnet || !magnetInput.trim()}
                  onClick={() => handleAddMagnetSubmit(false)}
                >
                  {addingMagnet ? (
                    <Loader2 className="h-3.5 w-3.5 animate-spin" />
                  ) : (
                    <Play className="h-3.5 w-3.5" />
                  )}
                  Add &amp; Start
                </Button>
              </div>
            </div>
          </div>
        </DialogContent>
      </Dialog>

      {/* Delete Torrent Dialog (Single or Bulk) */}
      <Dialog
        open={deleteDialogOpen}
        onOpenChange={(o) => !o && closeDeleteDialog()}
      >
        <DialogContent
          className="max-w-md p-6"
          onClose={closeDeleteDialog}
        >
          <DialogHeader className="mb-4">
            <DialogTitle>
              {activeDeleteTargets.length === 1
                ? <>Remove &ldquo;{activeDeleteTargets[0].title}&rdquo;</>
                : `Remove ${activeDeleteTargets.length} downloads`}
            </DialogTitle>
            <DialogDescription>
              Choose what you want to remove.
            </DialogDescription>
          </DialogHeader>

          <div className="space-y-3">
            <label className="flex items-start gap-2.5 rounded-lg border border-[hsl(var(--border))] bg-[hsl(var(--background))]/60 p-3 text-sm cursor-pointer">
              <input
                type="checkbox"
                checked={removeFromQbt}
                onChange={(e) => {
                  const checked = e.target.checked;
                  setRemoveFromQbt(checked);
                  if (!checked) setDeleteFiles(false);
                }}
                className="mt-0.5 h-4 w-4 accent-[hsl(var(--primary))]"
              />
              <div>
                <div className="font-medium">Remove from qBittorrent</div>
                <div className="text-xs text-[hsl(var(--muted-foreground))]">
                  {activeDeleteTargets.length === 1
                    ? "Stops and removes this transfer from qBittorrent."
                    : `Stops and removes ${activeDeleteTargets.length} transfers from qBittorrent.`}
                </div>
              </div>
            </label>

            {anyDeleteInLibrary && (
              <label className="flex items-start gap-2.5 rounded-lg border border-[hsl(var(--border))] bg-[hsl(var(--background))]/60 p-3 text-sm cursor-pointer">
                <input
                  type="checkbox"
                  checked={removeFromLibrary}
                  onChange={(e) => setRemoveFromLibrary(e.target.checked)}
                  className="mt-0.5 h-4 w-4 accent-[hsl(var(--primary))]"
                />
                <div>
                  <div className="font-medium">Remove from Watchflow Library</div>
                  <div className="text-xs text-[hsl(var(--muted-foreground))]">
                    {activeDeleteTargets.length === 1
                      ? "Removes the title from your Watchflow library."
                      : "Removes the matching titles from your Watchflow library."}
                  </div>
                </div>
              </label>
            )}

            <label
              className={cn(
                "flex items-start gap-2.5 rounded-lg border border-[hsl(var(--border))] bg-[hsl(var(--background))]/60 p-3 text-sm",
                removeFromQbt ? "cursor-pointer" : "opacity-50 cursor-not-allowed",
              )}
            >
              <input
                type="checkbox"
                disabled={!removeFromQbt}
                checked={deleteFiles}
                onChange={(e) => setDeleteFiles(e.target.checked)}
                className="mt-0.5 h-4 w-4 accent-red-500"
              />
              <div>
                <div className="font-medium text-red-300">
                  Delete downloaded files from disk
                </div>
                <div className="text-xs text-[hsl(var(--muted-foreground))]">
                  Permanently deletes the downloaded content from your drive.
                </div>
              </div>
            </label>

            <div className="flex items-center justify-between gap-2 border-t border-[hsl(var(--border))] pt-4">
              <Button
                type="button"
                size="sm"
                variant="ghost"
                disabled={deleting}
                onClick={() => {
                  setRemoveFromQbt(true);
                  if (anyDeleteInLibrary) {
                    setRemoveFromLibrary(true);
                  }
                  setDeleteFiles(true);
                }}
              >
                Select All
              </Button>
              <div className="flex items-center gap-2">
                <Button
                  type="button"
                  variant="outline"
                  disabled={deleting}
                  onClick={closeDeleteDialog}
                >
                  Cancel
                </Button>
                <Button
                  type="button"
                  variant="destructive"
                  disabled={deleting || (!removeFromQbt && !removeFromLibrary)}
                  onClick={handleConfirmDelete}
                >
                  {deleting ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : null}
                  Remove
                </Button>
              </div>
            </div>
          </div>
        </DialogContent>
      </Dialog>

      {/* Fix TMDB Match Dialog */}
      <Dialog open={!!fixTarget} onOpenChange={(o) => !o && setFixTarget(null)}>
        <DialogContent className="max-w-lg">
          <DialogHeader>
            <DialogTitle>Fix TMDB Match</DialogTitle>
            <DialogDescription className="line-clamp-1">
              {fixTarget?.name}
            </DialogDescription>
          </DialogHeader>
          <form onSubmit={runFixSearch} className="flex gap-2">
            <Input
              value={fixQuery}
              onChange={(e) => setFixQuery(e.target.value)}
              placeholder="Title or TMDB ID..."
              autoFocus
            />
            <Button
              type="button"
              variant="outline"
              onClick={() => setFixMediaType((m) => (m === "movie" ? "tv" : "movie"))}
            >
              {fixMediaType === "movie" ? "Movie" : "TV"}
            </Button>
            <Button type="submit" disabled={fixSearching}>
              {fixSearching ? <Loader2 className="h-4 w-4 animate-spin" /> : "Search"}
            </Button>
          </form>
          <div className="max-h-72 space-y-2 overflow-y-auto">
            {fixResults.map((c) => (
              <button
                key={`${c.media_type}-${c.tmdb_id}`}
                type="button"
                onClick={() => applyFixCandidate(c)}
                className="flex w-full items-center gap-3 rounded-lg border border-[hsl(var(--border))] p-2 text-left hover:bg-[hsl(var(--accent))]/50 cursor-pointer"
              >
                {c.poster_url ? (
                  <img
                    src={c.poster_url}
                    alt={c.title}
                    className="h-14 w-10 rounded object-cover"
                  />
                ) : (
                  <div className="flex h-14 w-10 items-center justify-center rounded bg-zinc-900">
                    <Film className="h-4 w-4 opacity-40" />
                  </div>
                )}
                <div className="min-w-0 flex-1">
                  <div className="truncate text-sm font-medium">{c.title}</div>
                  <div className="text-xs text-[hsl(var(--muted-foreground))]">
                    {c.year ?? "Unknown"} · {c.media_type.toUpperCase()}
                  </div>
                </div>
              </button>
            ))}
          </div>
        </DialogContent>
      </Dialog>

      {/* Card Right-Click Context Menu */}
      {ctxMenu && (
        <div
          onClick={(e) => e.stopPropagation()}
          style={{
            left: Math.min(ctxMenu.x, window.innerWidth - 220),
            top: Math.min(ctxMenu.y, window.innerHeight - 320),
          }}
          className="fixed z-50 w-52 rounded-xl border border-[hsl(var(--border))] bg-[hsl(var(--card))] p-1.5 shadow-2xl"
        >
          <button
            type="button"
            onClick={() => {
              const target = ctxMenu.item;
              setCtxMenu(null);
              handlePauseResume(target);
            }}
            className="flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-xs hover:bg-[hsl(var(--accent))] cursor-pointer"
          >
            {isPausedState(ctxMenu.item.state) ? (
              <Play className="h-3.5 w-3.5" />
            ) : (
              <Pause className="h-3.5 w-3.5" />
            )}
            <span>
              {isNotStarted(ctxMenu.item)
                ? "Start Download"
                : isPausedState(ctxMenu.item.state)
                  ? "Resume"
                  : "Pause"}
            </span>
          </button>
          <button
            type="button"
            onClick={() => {
              const p = ctxMenu.item.content_path || ctxMenu.item.save_path;
              setCtxMenu(null);
              api.openInExplorer(p);
            }}
            className="flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-xs hover:bg-[hsl(var(--accent))] cursor-pointer"
          >
            <FolderOpen className="h-3.5 w-3.5" />
            <span>Open Folder</span>
          </button>
          {ctxMenu.item.is_media && (
            <button
              type="button"
              onClick={() => {
                const target = ctxMenu.item;
                setCtxMenu(null);
                openFixMatch(target);
              }}
              className="flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-xs hover:bg-[hsl(var(--accent))] cursor-pointer"
            >
              <Sparkles className="h-3.5 w-3.5" />
              <span>Fix TMDB Match</span>
            </button>
          )}

          <div className="my-1 border-t border-[hsl(var(--border))]" />
          <div className="px-2.5 py-1 text-[10px] font-medium uppercase tracking-wider text-[hsl(var(--muted-foreground))]">
            Set Type
          </div>
          {(
            [
              { id: "movie", label: "Movie", Icon: Film, color: "text-amber-400" },
              { id: "tv", label: "TV Show", Icon: Tv, color: "text-sky-400" },
              { id: "game", label: "Game", Icon: Gamepad2, color: "text-violet-400" },
              { id: "program", label: "Program", Icon: AppWindow, color: "text-zinc-300" },
            ] as const
          ).map(({ id, label, Icon, color }) => {
            const current = ctxMenu.item.is_media
              ? ctxMenu.item.media_type === "tv"
                ? "tv"
                : "movie"
              : ctxMenu.item.media_type === "game"
                ? "game"
                : "program";
            return (
              <button
                key={id}
                type="button"
                onClick={() => handleSetTorrentType(ctxMenu.item, id)}
                className="flex w-full items-center justify-between rounded-lg px-2.5 py-1.5 text-xs hover:bg-[hsl(var(--accent))] cursor-pointer"
              >
                <span className="flex items-center gap-2">
                  <Icon className={cn("h-3.5 w-3.5", color)} />
                  <span>{label}</span>
                </span>
                {current === id && <Check className="h-3.5 w-3.5 text-emerald-400" />}
              </button>
            );
          })}

          <div className="my-1 border-t border-[hsl(var(--border))]" />
          <button
            type="button"
            onClick={() => {
              const target = ctxMenu.item;
              setCtxMenu(null);
              setRemoveFromQbt(true);
              setRemoveFromLibrary(false);
              setDeleteFiles(false);
              setDeleteTarget(target);
            }}
            className="flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-xs text-red-400 hover:bg-red-500/10 cursor-pointer"
          >
            <Trash2 className="h-3.5 w-3.5" />
            <span>Remove Torrent</span>
          </button>
        </div>
      )}
    </div>
  );
}
