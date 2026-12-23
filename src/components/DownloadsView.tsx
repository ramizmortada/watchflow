import {
  Component,
  type ReactNode,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { listen } from "@tauri-apps/api/event";
import { open as openDialog } from "@tauri-apps/plugin-dialog";
import {
  AppWindow,
  ArrowUpDown,
  Check,
  Gauge,
  Turtle,
  Zap,
  CheckCircle2,
  CheckSquare,
  ChevronDown,
  ChevronUp,
  Download,
  ExternalLink,
  Film,
  FolderInput,
  FolderOpen,
  Gamepad2,
  Layers,
  LayoutGrid,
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
  Table2,
  Trash2,
  Tv,
  Unlink,
  X,
} from "lucide-react";
import { api, localImageUrl } from "@/lib/api";
import { rankByQuery, scoreFields } from "@/lib/fuzzy";
import { openInPlayer } from "@/lib/playback";
import { useStreamSession, withStreamTimeout } from "@/lib/useStreamSession";
import type { DiscoverDetailTarget, MediaItem, TorrentItem, TmdbSearchCandidate } from "@/types";
import { Button } from "@/components/ui/button";
import { CardBadge } from "@/components/ui/card-badge";
import { Input } from "@/components/ui/input";
import { Select } from "@/components/ui/select";
import { Tooltip } from "@/components/ui/tooltip";
import { PaginationBar } from "@/components/ui/pagination-bar";
import { MediaTypeBadge } from "@/components/ui/media-type-badge";
import { SegmentedTabs } from "@/components/ui/segmented-tabs";
import { TrackStatusIconBadge } from "@/components/ui/tier-badge";
import { mediaFromLibraryItem } from "@/components/MediaCard";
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
  /** Download type filter controlled by the main header. */
  typeFilter?: MediaTypeFilter;
  onTypeFilterChange?: (value: MediaTypeFilter) => void;
  searchText: string;
  onSearchChange?: (q: string) => void;
  onOpenSettings: () => void;
  onOpenMedia?: (mediaId: number) => void;
  onOpenDiscoverDetail?: (target: DiscoverDetailTarget) => void;
  onOpenYts?: () => void;
  onOpenDirector?: (director: string) => void;
}

type StateFilter = "all" | "downloading" | "paused" | "queued" | "completed";
type MediaTypeFilter = "everything" | "movie" | "tv" | "game" | "program" | "other";
type SortOption = "added_desc" | "status" | "type" | "progress_desc" | "size_desc" | "title_asc";
type TableSortCol = "title" | "type" | "status" | "progress" | "size" | "speed" | "eta" | "seeds" | "peers";

const DEFAULT_TABLE_COLUMNS: TableSortCol[] = [
  "title",
  "type",
  "status",
  "progress",
  "size",
  "speed",
  "eta",
  "seeds",
  "peers",
];

/** Canonical title key shared by multiple torrent versions of the same title. */
function torrentTitleKey(t: TorrentItem): string | null {
  if (t.media_item_id != null) return `media:${t.media_item_id}`;
  if (t.is_media && t.tmdb_id != null) return `tmdb:${t.media_type}:${t.tmdb_id}`;
  return null;
}

/** Fields a torrent row is searched on: display title, with the raw name as fallback. */
function torrentFuzzyFields(t: TorrentItem) {
  return {
    title: t.title || t.name,
    altTitles: t.title && t.name && t.name !== t.title ? [t.name] : [],
  };
}

function normalizeTableColumns(raw: unknown): TableSortCol[] {
  if (!Array.isArray(raw)) return DEFAULT_TABLE_COLUMNS;
  const valid = raw.filter(
    (c): c is TableSortCol => typeof c === "string" && DEFAULT_TABLE_COLUMNS.includes(c as TableSortCol),
  );
  const deduped = Array.from(new Set(valid));
  for (const col of DEFAULT_TABLE_COLUMNS) {
    if (!deduped.includes(col)) deduped.push(col);
  }
  return deduped;
}

/** Best-effort SxxEyy / NxNN parse from a torrent name (for episode subtitle search). */
function seasonEpisodeFromName(name: string): { season?: number; episode?: number } {
  const match = /\bs(\d{1,2})[\s._-]?e(\d{1,3})\b/i.exec(name)
    ?? /\b(\d{1,2})x(\d{1,3})\b/i.exec(name);
  if (!match) return {};
  const season = Number(match[1]);
  const episode = Number(match[2]);
  if (!Number.isFinite(season) || !Number.isFinite(episode)) return {};
  return { season, episode };
}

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
  tableSort: { col: TableSortCol; dir: "asc" | "desc" } | null;
  tableColumns: TableSortCol[];
  hiddenTableColumns: TableSortCol[];
}

function loadSavedDownloadsFilters(): SavedDownloadsFilters {
  const defaults: SavedDownloadsFilters = {
    stateFilter: "all",
    mediaTypeFilter: "everything",
    genres: [],
    year: "all",
    sortBy: "added_desc",
    tableSort: null,
    tableColumns: DEFAULT_TABLE_COLUMNS,
    hiddenTableColumns: [],
  };
  try {
    const raw = localStorage.getItem(DOWNLOADS_FILTERS_KEY);
    if (!raw) return defaults;
    const p = JSON.parse(raw) as Partial<SavedDownloadsFilters>;
    const ts =
      p.tableSort &&
      typeof p.tableSort.col === "string" &&
      DEFAULT_TABLE_COLUMNS.includes(p.tableSort.col as TableSortCol) &&
      (p.tableSort.dir === "asc" || p.tableSort.dir === "desc")
        ? { col: p.tableSort.col as TableSortCol, dir: p.tableSort.dir }
        : null;
    return {
      stateFilter: p.stateFilter ?? "all",
      mediaTypeFilter: p.mediaTypeFilter ?? "everything",
      genres: Array.isArray(p.genres) ? p.genres.filter((g) => typeof g === "string") : [],
      year: typeof p.year === "string" ? p.year : "all",
      sortBy: p.sortBy ?? "added_desc",
      tableSort: ts,
      tableColumns: normalizeTableColumns(p.tableColumns),
      hiddenTableColumns: Array.isArray(p.hiddenTableColumns)
        ? p.hiddenTableColumns.filter(
            (c): c is TableSortCol =>
              typeof c === "string" &&
              c !== "title" &&
              DEFAULT_TABLE_COLUMNS.includes(c as TableSortCol),
          )
        : [],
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

function isCheckingState(state: string): boolean {
  return (
    state === "checkingDL" ||
    state === "checkingUP" ||
    state === "checkingResumeData"
  );
}

function stateLabel(item: TorrentItem): { text: string; tone: string } {
  if (isCheckingState(item.state)) {
    return {
      text: "Checking",
      tone: "bg-violet-500 text-white border-violet-400/50",
    };
  }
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

export function DownloadsView({ mediaType = "all", typeFilter, searchText, onSearchChange, onOpenSettings, onOpenMedia, onOpenDiscoverDetail, onOpenYts, onOpenDirector }: DownloadsViewProps) {
  return (
    <DownloadsErrorBoundary>
      <DownloadsViewInner
        mediaType={mediaType}
        typeFilter={typeFilter}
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

function DownloadsViewInner({ typeFilter, onTypeFilterChange, searchText, onSearchChange, onOpenSettings, onOpenMedia, onOpenDiscoverDetail, onOpenYts, onOpenDirector }: DownloadsViewProps) {
  const queryClient = useQueryClient();
  const [initialFilters] = useState<SavedDownloadsFilters>(() => loadSavedDownloadsFilters());
  const [stateFilter, setStateFilter] = useState<StateFilter>(initialFilters.stateFilter);
  const [mediaTypeFilter, setMediaTypeFilter] = useState<MediaTypeFilter>(
    typeFilter ?? initialFilters.mediaTypeFilter,
  );
  useEffect(() => {
    if (typeFilter) setMediaTypeFilter(typeFilter);
  }, [typeFilter]);
  const [selectedGenres, setSelectedGenres] = useState<string[]>(initialFilters.genres);
  const [selectedYear, setSelectedYear] = useState<string>(initialFilters.year);
  const [sortBy, setSortBy] = useState<SortOption>(initialFilters.sortBy);
  const [tableSort, setTableSort] = useState<{ col: TableSortCol; dir: "asc" | "desc" } | null>(
    initialFilters.tableSort,
  );
  const [tableColumns, setTableColumns] = useState<TableSortCol[]>(initialFilters.tableColumns);
  const [hiddenTableColumns, setHiddenTableColumns] = useState<TableSortCol[]>(
    initialFilters.hiddenTableColumns,
  );
  const [colMenuPos, setColMenuPos] = useState<{ x: number; y: number } | null>(null);
  const visibleTableColumns = tableColumns.filter(
    (c) => c === "title" || !hiddenTableColumns.includes(c),
  );
  function toggleTableColumnVisibility(col: TableSortCol) {
    if (col === "title") return;
    setHiddenTableColumns((prev) =>
      prev.includes(col) ? prev.filter((c) => c !== col) : [...prev, col],
    );
  }
  useEffect(() => {
    if (!colMenuPos) return;
    const close = () => setColMenuPos(null);
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") close();
    };
    window.addEventListener("click", close);
    window.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener("click", close);
      window.removeEventListener("keydown", onKey);
    };
  }, [colMenuPos]);
  const [dragCol, setDragCol] = useState<TableSortCol | null>(null);
  const [dragOverCol, setDragOverCol] = useState<TableSortCol | null>(null);
  const suppressSortClickRef = useRef(false);

  function startColumnPointerDrag(col: TableSortCol, e: React.PointerEvent) {
    if (e.button !== 0) return;
    const startX = e.clientX;
    let activeDrag = false;
    let currentOver: TableSortCol | null = null;

    const onMove = (ev: PointerEvent) => {
      if (!activeDrag && Math.abs(ev.clientX - startX) > 6) {
        activeDrag = true;
        suppressSortClickRef.current = true;
        setDragCol(col);
        document.body.style.cursor = "grabbing";
      }
      if (!activeDrag) return;
      const el = document.elementFromPoint(ev.clientX, ev.clientY);
      const th = el?.closest("th[data-col]") as HTMLElement | null;
      const over = (th?.dataset.col as TableSortCol | undefined) ?? null;
      if (over !== currentOver) {
        currentOver = over;
        setDragOverCol(over && over !== col ? over : null);
      }
    };

    const onUp = () => {
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
      window.removeEventListener("pointercancel", onUp);
      document.body.style.cursor = "";
      if (activeDrag && currentOver && currentOver !== col) {
        const target = currentOver;
        setTableColumns((prev) => {
          const next = [...prev];
          const fromIdx = next.indexOf(col);
          const toIdx = next.indexOf(target);
          if (fromIdx === -1 || toIdx === -1) return prev;
          const [moved] = next.splice(fromIdx, 1);
          next.splice(toIdx, 0, moved);
          return next;
        });
      }
      setDragCol(null);
      setDragOverCol(null);
      if (activeDrag) {
        setTimeout(() => {
          suppressSortClickRef.current = false;
        }, 0);
      }
    };

    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp);
    window.addEventListener("pointercancel", onUp);
  }
  function toggleTableSort(col: TableSortCol) {
    setTableSort((prev) => {
      if (prev?.col === col) {
        return { col, dir: prev.dir === "asc" ? "desc" : "asc" };
      }
      const defaultDir: "asc" | "desc" =
        col === "title" || col === "type" || col === "status" || col === "eta" ? "asc" : "desc";
      return { col, dir: defaultDir };
    });
  }
  const [locationTargets, setLocationTargets] = useState<TorrentItem[]>([]);
  const [locationInput, setLocationInput] = useState("");
  const [locationMoveFiles, setLocationMoveFiles] = useState(true);
  const [locationBusy, setLocationBusy] = useState(false);
  const [viewMode, setViewMode] = useState<"grid" | "table">(() => {
    try {
      return localStorage.getItem("watchflow_downloads_view_mode") === "table" ? "table" : "grid";
    } catch {
      return "grid";
    }
  });
  function updateViewMode(mode: "grid" | "table") {
    setViewMode(mode);
    try {
      localStorage.setItem("watchflow_downloads_view_mode", mode);
    } catch {
      // ignore storage errors
    }
  }

  useEffect(() => {
    try {
      const payload: SavedDownloadsFilters = {
        stateFilter,
        mediaTypeFilter,
        genres: selectedGenres,
        year: selectedYear,
        sortBy,
        tableSort,
        tableColumns,
        hiddenTableColumns,
      };
      localStorage.setItem(DOWNLOADS_FILTERS_KEY, JSON.stringify(payload));
    } catch {
      // ignore storage errors
    }
  }, [stateFilter, mediaTypeFilter, selectedGenres, selectedYear, sortBy, tableSort, tableColumns, hiddenTableColumns]);
  const [actionError, setActionError] = useState<string | null>(null);
  const { toast, showToast, setToast, dismissToast } = useToast(3500);
  const [startingStreamHash, setStartingStreamHash] = useState<string | null>(null);
  const [togglingTorrents, setTogglingTorrents] = useState<
    Record<string, "pausing" | "resuming">
  >({});
  const [selectionMode, setSelectionMode] = useState(false);
  const [selectedHashes, setSelectedHashes] = useState<Set<string>>(new Set());
  const [bulkBusy, setBulkBusy] = useState(false);
  const [bulkDeleteOpen, setBulkDeleteOpen] = useState(false);
  const {
    streamSession,
    streamStatus,
    setStreamError,
    launchedHash: streamLaunchedHash,
    beginStream,
    cancelStream,
    clearStream,
    nextStartTicket,
    isStartCurrent,
    abandonStart,
  } = useStreamSession({
    showToast,
    dismissToast,
  });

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

  function reopenLaunchedStream() {
    if (!streamSession) return;
    void openInPlayer(
      {
        kind: "stream",
        url: streamSession.session.stream_url,
        filePath: streamStatus?.file_path ?? null,
        streamHash: streamSession.session.hash || null,
      },
      { title: streamSession.title, ...(streamSession.playback ?? {}) },
    ).catch((e) => {
      const msg = e instanceof Error ? e.message : String(e);
      setStreamError(msg);
      showToast({ message: msg, variant: "error", dismissible: true });
    });
  }

  async function handleStreamCard(item: TorrentItem) {
    const hash = item.hash.toLowerCase();
    const isActive = streamSession?.session.hash === hash;
    if (isActive && streamLaunchedHash === hash) {
      reopenLaunchedStream();
      return;
    }
    if (isActive) {
      // Already buffering: the X button beside the row cancels it.
      return;
    }
    const ticket = nextStartTicket();
    setStartingStreamHash(item.hash);
    try {
      const session = await withStreamTimeout(
        api.streamExistingTorrent(item.hash, item.tmdb_id, item.media_type),
      );
      if (!isStartCurrent(ticket)) {
        if (session.hash) void api.cancelStream(session.hash).catch(() => {});
        return;
      }
      beginStream(session, {
        title: item.title || item.name,
        key: `qbt-${hash}`,
        // Untracked for resume/completion (no mediaItemId) but carries the
        // TMDB context so SubDL subtitle search works while streaming.
        playback: {
          title: item.title || item.name,
          tmdbId: item.tmdb_id ?? null,
          mediaType: item.media_type,
          ...seasonEpisodeFromName(item.name),
        },
        retry: () => {
          void handleStreamCard(item);
        },
      });
      refetchTorrents();
    } catch (e) {
      if (!isStartCurrent(ticket)) return;
      const msg = e instanceof Error ? e.message : String(e);
      showToast({ message: msg, variant: "error", dismissible: true });
    } finally {
      if (isStartCurrent(ticket)) setStartingStreamHash(null);
    }
  }

  /** Cancel a pending start or a buffering session for one download row. */
  function handleCancelStreamFor(item: TorrentItem, starting: boolean) {
    if (starting) {
      abandonStart();
      setStartingStreamHash(null);
      showToast({ message: "Stopped waiting for stream", variant: "info", durationMs: 2500 });
      return;
    }
    if (streamSession?.session.hash === item.hash.toLowerCase()) void cancelStream();
  }

  function openTorrentTitlePage(item: TorrentItem) {
    const libItem = libraryItemForTorrent(item);
    if (libItem && onOpenMedia) {
      onOpenMedia(libItem.id);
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
        inLibraryId: libItem?.id ?? item.media_item_id,
      });
    }
  }

  // Magnet dialog
  const [magnetOpen, setMagnetOpen] = useState(false);
  const [magnetInput, setMagnetInput] = useState("");
  const [magnetType, setMagnetType] = useState<"auto" | "movie" | "tv" | "game" | "program" | "other">("auto");
  const [magnetSavePath, setMagnetSavePath] = useState("");
  const [addingMagnet, setAddingMagnet] = useState(false);

  // Context menu
  const [ctxMenu, setCtxMenu] = useState<{
    x: number;
    y: number;
    item: TorrentItem;
  } | null>(null);

  // Library state for title actions on matched downloads (same cache key as App).
  const { data: libraryItems = [] } = useQuery({
    queryKey: ["media-list", "all-unfiltered"],
    queryFn: () => api.listMedia({ sort_by: "added_desc" }),
  });
  const libraryById = useMemo(() => {
    const map = new Map<number, MediaItem>();
    for (const it of libraryItems) map.set(it.id, it);
    return map;
  }, [libraryItems]);
  const libraryByTmdb = useMemo(() => {
    const map = new Map<string, MediaItem>();
    for (const it of libraryItems) {
      if (it.tmdb_id != null) {
        map.set(`${it.media_type === "tv" ? "tv" : "movie"}:${it.tmdb_id}`, it);
      }
    }
    return map;
  }, [libraryItems]);
  function libraryItemForTorrent(t: TorrentItem): MediaItem | undefined {
    if (t.media_item_id != null) {
      const byId = libraryById.get(t.media_item_id);
      if (byId) return byId;
    }
    if (t.is_media && t.tmdb_id != null) {
      return libraryByTmdb.get(
        `${t.media_type === "tv" ? "tv" : "movie"}:${t.tmdb_id}`,
      );
    }
    return undefined;
  }
  const ctxLibraryItem = ctxMenu
    ? libraryItemForTorrent(ctxMenu.item)
    : undefined;

  const ctxMenuRef = useRef<HTMLDivElement>(null);
  const [ctxMenuPos, setCtxMenuPos] = useState<{
    left: number;
    top: number;
  } | null>(null);

  useLayoutEffect(() => {
    if (!ctxMenu) {
      setCtxMenuPos(null);
      return;
    }
    const el = ctxMenuRef.current;
    if (!el) return;
    const rect = el.getBoundingClientRect();
    const margin = 12;
    let left = ctxMenu.x;
    let top = ctxMenu.y;
    if (left + rect.width > window.innerWidth - margin) {
      left = Math.max(margin, window.innerWidth - margin - rect.width);
    }
    if (top + rect.height > window.innerHeight - margin) {
      top = ctxMenu.y - rect.height;
      if (top < margin) {
        top = Math.max(margin, window.innerHeight - margin - rect.height);
      }
    }
    setCtxMenuPos({ left: Math.max(margin, left), top: Math.max(margin, top) });
  }, [ctxMenu, selectedHashes, selectionMode]);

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
  const [fixTitle, setFixTitle] = useState("");
  const [fixNonMediaType, setFixNonMediaType] = useState<
    "game" | "program" | "other"
  >("other");
  const [fixClearing, setFixClearing] = useState(false);
  const [rematching, setRematching] = useState(false);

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

  async function handleRecheck(hashes: string[]) {
    if (hashes.length === 0) return;
    setActionError(null);
    try {
      await api.qbtRecheckTorrents(hashes);
      setTimeout(() => {
        void refetchTorrents();
      }, 600);
    } catch (err) {
      setActionError(String(err));
    }
  }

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

  const selectionOverlayOpen =
    bulkDeleteOpen ||
    locationTargets.length > 0 ||
    !!deleteTarget ||
    !!fixTarget ||
    !!streamSession;

  // Clicking anywhere outside the download cards clears the selection and exits select mode.
  useEffect(() => {
    if (!selectionMode) return;
    function handlePointerDown(e: PointerEvent) {
      if (selectionOverlayOpen) return;
      const target = e.target as Element | null;
      if (!target || typeof target.closest !== "function") return;
      if (
        target.closest(
          "[data-download-card], [data-selection-bar], [data-download-menu], [role='dialog'], [role='menu'], [role='tooltip'], [data-radix-popper-content-wrapper]",
        )
      ) {
        return;
      }
      clearSelection();
    }
    document.addEventListener("pointerdown", handlePointerDown, true);
    return () => document.removeEventListener("pointerdown", handlePointerDown, true);
  }, [selectionMode, selectionOverlayOpen]);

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
        const deletingHashes = activeDeleteTargets.map((t) => t.hash.toLowerCase());
        await api.qbtDeleteTorrents(
          activeDeleteTargets.map((t) => t.hash),
          deleteFiles,
        );
        if (streamSession && deletingHashes.includes(streamSession.session.hash)) {
          clearStream();
        }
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

  const { data: appSettings } = useQuery({
    queryKey: ["settings"],
    queryFn: api.getSettings,
  });
  const isQbt = appSettings?.torrent_engine === "qbittorrent";
  const engineLabel = isQbt ? "qBittorrent" : "Watchflow";

  function folderForTorrentType(t: "auto" | "movie" | "tv" | "game" | "program" | "other"): string {
    if (t === "movie") {
      return folders.find((f) => f.media_hint === "movie")?.path ?? appSettings?.default_download_dir ?? "";
    }
    if (t === "tv") {
      return folders.find((f) => f.media_hint === "tv")?.path ?? appSettings?.default_download_dir ?? "";
    }
    if (t === "game" || t === "program" || t === "other") {
      return appSettings?.default_download_dir ?? "";
    }
    return defaultMovieSavePath ?? appSettings?.default_download_dir ?? "";
  }

  function openMagnetDialog() {
    setMagnetSavePath(folderForTorrentType(magnetType));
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
                : magnetType === "other"
                  ? "other"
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
      showToast(paused ? `Added magnet paused to ${engineLabel}` : `Started magnet download in ${engineLabel}`);
      await refetchTorrents();
    } catch (err) {
      setActionError(String(err));
    } finally {
      setAddingMagnet(false);
    }
  }

  async function handleSetTorrentType(
    item: TorrentItem,
    mediaType: "movie" | "tv" | "game" | "program" | "other",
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
    setFixTitle(item.title);
    setFixNonMediaType(
      item.media_type === "game"
        ? "game"
        : item.media_type === "program"
          ? "program"
          : "other",
    );
    setFixResults([]);
    setFixClearing(false);
  }

  async function applyNonMediaFix(e: React.FormEvent) {
    e.preventDefault();
    if (!fixTarget) return;
    const title = fixTitle.trim() || fixTarget.title;
    try {
      await api.qbtSetTorrentType(fixTarget.hash, title, fixNonMediaType);
      setFixTarget(null);
      await refetchTorrents();
      showToast(`Saved "${title}" as ${fixNonMediaType}`);
    } catch (err) {
      setActionError(String(err));
    }
  }

  async function clearFixMatch() {
    if (!fixTarget) return;
    const itemLabel = fixTarget.title || fixTarget.name;
    setFixClearing(true);
    setActionError(null);
    try {
      await api.qbtClearMatch(fixTarget.hash);
      setFixTarget(null);
      await refetchTorrents();
      queryClient.invalidateQueries({ queryKey: ["media-list"] });
      queryClient.invalidateQueries({ queryKey: ["media-detail"] });
      showToast(`Cleared match for "${itemLabel}"`);
    } catch (err) {
      setActionError(String(err));
    } finally {
      setFixClearing(false);
    }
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
    if (filter === "program") return !t.is_media && t.media_type !== "game" && t.media_type !== "other";
    if (filter === "other") return !t.is_media && t.media_type === "other";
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
    if (searchText.trim() && scoreFields(searchText, torrentFuzzyFields(t)) <= 0) {
      return false;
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

  const hasActiveFilters =
    stateFilter !== "all" ||
    mediaTypeFilter !== "everything" ||
    selectedGenres.length > 0 ||
    selectedYear !== "all" ||
    searchText.trim().length > 0;

  function clearFilters() {
    setStateFilter("all");
    setMediaTypeFilter("everything");
    onTypeFilterChange?.("everything");
    setSelectedGenres([]);
    setSelectedYear("all");
    onSearchChange?.("");
  }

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

  const baseSortedTorrents = [...filteredTorrents].sort((a, b) => {
    if (viewMode === "table" && tableSort) {
      const mul = tableSort.dir === "asc" ? 1 : -1;
      switch (tableSort.col) {
        case "title":
          return mul * (a.title || a.name).localeCompare(b.title || b.name);
        case "type":
          return mul * (typeOrder(a) - typeOrder(b)) || (a.title || a.name).localeCompare(b.title || b.name);
        case "status":
          return mul * (statusOrder(a) - statusOrder(b)) || b.added_on - a.added_on;
        case "progress":
          return mul * (a.progress - b.progress);
        case "size":
          return mul * (a.size - b.size);
        case "speed":
          return mul * (a.dlspeed - b.dlspeed);
        case "eta": {
          const ae = a.eta >= 0 && a.eta < 8_640_000 ? a.eta : Number.MAX_SAFE_INTEGER;
          const be = b.eta >= 0 && b.eta < 8_640_000 ? b.eta : Number.MAX_SAFE_INTEGER;
          return mul * (ae - be);
        }
        case "seeds":
          return mul * (a.num_seeds - b.num_seeds);
        case "peers":
          return mul * (a.num_leechs - b.num_leechs);
      }
    }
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

  // While searching, relevance wins and the chosen sort stays as the tie-break.
  const sortedTorrents = searchText.trim()
    ? rankByQuery(baseSortedTorrents, searchText, torrentFuzzyFields).map((r) => r.item)
    : baseSortedTorrents;

  const [page, setPage] = useState(1);
  const pageSize = 36;
  useEffect(() => {
    setPage(1);
  }, [searchText, stateFilter, mediaTypeFilter, selectedGenres, selectedYear, sortBy, tableSort]);
  const totalPages = Math.max(1, Math.ceil(sortedTorrents.length / pageSize));
  const safePage = Math.min(page, totalPages);
  const paginatedTorrents = sortedTorrents.slice(
    (safePage - 1) * pageSize,
    safePage * pageSize,
  );

  const ctxBulk =
    ctxMenu !== null &&
    selectionMode &&
    selectedHashes.has(ctxMenu.item.hash) &&
    selectedHashes.size > 1;
  const ctxTargets = ctxMenu
    ? ctxBulk
      ? torrents.filter((t) => selectedHashes.has(t.hash))
      : [ctxMenu.item]
    : [];
  const ctxTitleKey = ctxMenu ? torrentTitleKey(ctxMenu.item) : null;
  const ctxOtherVersions =
    ctxMenu && ctxTitleKey
      ? torrents.filter(
          (t) =>
            t.hash !== ctxMenu.item.hash && torrentTitleKey(t) === ctxTitleKey,
        ).length
      : 0;
  const ctxCanOpenTitle = ctxMenu
    ? Boolean(
        (ctxLibraryItem && onOpenMedia) ||
          (ctxMenu.item.is_media &&
            ctxMenu.item.tmdb_id != null &&
            onOpenDiscoverDetail),
      )
    : false;

  const deleteTitleCount = new Set(
    activeDeleteTargets.map((t) => torrentTitleKey(t) ?? `hash:${t.hash}`),
  ).size;

  return (
    <div className="space-y-5">
      <Toast message={toast} />

      {/* Floating Multi-Action Bar */}
      {selectionMode && (
        <div
          data-selection-bar
          onClick={(e) => e.stopPropagation()}
          className="fixed bottom-5 left-1/2 z-40 flex max-w-[95vw] -translate-x-1/2 flex-wrap items-center justify-center gap-1.5 overflow-visible whitespace-nowrap rounded-2xl border border-[hsl(var(--border))] bg-[hsl(var(--card))] px-3 py-2 shadow-[0_12px_32px_rgba(0,0,0,0.5)]"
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
            variant="outline"
            disabled={selectedHashes.size === 0 || bulkBusy}
            onClick={() => void handleRecheck(Array.from(selectedHashes))}
          >
            <RefreshCw className="h-3.5 w-3.5" />
            Recheck
          </Button>
          <Button
            size="sm"
            variant="outline"
            disabled={selectedHashes.size === 0 || bulkBusy}
            onClick={() => {
              const targets = torrents.filter((t) => selectedHashes.has(t.hash));
              if (targets.length === 0) return;
              setLocationTargets(targets);
              setLocationInput(
                targets[0].save_path || targets[0].content_path || "",
              );
              setLocationMoveFiles(true);
            }}
          >
            <FolderInput className="h-3.5 w-3.5" />
            Set Location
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
          <div className="sticky -top-6 z-30 -mx-6 -mt-6 flex h-16 flex-nowrap items-center justify-between gap-2 border-b border-[hsl(var(--border))] bg-[hsl(var(--background))]/95 px-6 backdrop-blur-md">
            <div className="flex min-w-0 flex-1 flex-nowrap items-center gap-1.5 [&>*]:shrink-0">
              {onSearchChange && (
                <div className="relative w-44">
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
                className="w-36"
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
                className="w-36"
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
            <div className="flex shrink-0 items-center gap-1.5">
              {!isQbt && appSettings && (
                <SegmentedTabs
                  iconOnly
                  ariaLabel="Download speed limit"
                  className="h-8"
                  value={(appSettings.speed_profile || "high") as "low" | "medium" | "high"}
                  onChange={async (id) => {
                    const label =
                      id === "low" ? "Low" : id === "medium" ? "Med" : "High";
                    try {
                      const updated = await api.setSpeedProfile(id);
                      queryClient.setQueryData(["settings"], updated);
                      showToast(`Speed limit set to ${label}`);
                    } catch (err) {
                      setActionError(String(err));
                    }
                  }}
                  items={(
                    [
                      {
                        id: "low",
                        label: "Low",
                        Icon: Turtle,
                        dl: appSettings.speed_low_dl_kbps ?? 256,
                        ul: appSettings.speed_low_ul_kbps ?? 256,
                      },
                      {
                        id: "medium",
                        label: "Med",
                        Icon: Gauge,
                        dl: appSettings.speed_medium_dl_kbps ?? 2048,
                        ul: appSettings.speed_medium_ul_kbps ?? 2048,
                      },
                      {
                        id: "high",
                        label: "High",
                        Icon: Zap,
                        dl: 0,
                        ul: 0,
                      },
                    ] as const
                  ).map(({ id, label, Icon, dl, ul }) => ({
                    id,
                    label,
                    Icon,
                    title:
                      dl === 0 && ul === 0
                        ? `${label}: Unlimited speed`
                        : `${label}: ${dl === 0 ? "∞" : `${dl} KB/s`} down · ${ul === 0 ? "∞" : `${ul} KB/s`} up`,
                  }))}
                />
              )}
              <div className="inline-flex h-8 items-center rounded-lg border border-[hsl(var(--border))] bg-[hsl(var(--card))] p-0.5">
                {(
                  [
                    { id: "table", label: "Table View", Icon: Table2 },
                    { id: "grid", label: "Posters", Icon: LayoutGrid },
                  ] as const
                ).map(({ id, label, Icon }) => (
                  <Tooltip key={id} content={label} side="bottom">
                    <button
                      type="button"
                      onClick={() => updateViewMode(id)}
                      className={cn(
                        "flex h-7 w-7 items-center justify-center rounded-md transition-colors duration-150 cursor-pointer",
                        viewMode === id
                          ? "bg-[hsl(var(--accent))] text-[hsl(var(--foreground))]"
                          : "text-[hsl(var(--muted-foreground))] hover:text-[hsl(var(--foreground))]",
                      )}
                    >
                      <Icon className="h-3.5 w-3.5" />
                    </button>
                  </Tooltip>
                ))}
              </div>
              <Tooltip content="Re-match unmatched downloads with TMDB and your library" side="bottom">
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  className="h-8 w-8 p-0"
                  aria-label="Re-match unmatched downloads"
                  disabled={rematching}
                  onClick={async () => {
                    setRematching(true);
                    try {
                      const cleared = await api.qbtRematchUnmatched();
                      await queryClient.invalidateQueries({ queryKey: ["qbt-torrents"] });
                      showToast(
                        cleared > 0
                          ? `Re-matching ${cleared} unmatched download${cleared === 1 ? "" : "s"}...`
                          : "Refreshing download matches...",
                      );
                    } finally {
                      setRematching(false);
                    }
                  }}
                >
                  <Sparkles className={cn("h-3.5 w-3.5", rematching && "animate-pulse")} />
                </Button>
              </Tooltip>
              <Tooltip
                content={selectionMode ? "Done selecting" : "Select downloads"}
                side="bottom"
              >
                <Button
                  type="button"
                  variant={selectionMode ? "secondary" : "outline"}
                  size="sm"
                  aria-label={selectionMode ? "Done selecting" : "Select downloads"}
                  className="h-8 w-8 p-0"
                  onClick={(e) => {
                    e.stopPropagation();
                    if (selectionMode) clearSelection();
                    else setSelectionMode(true);
                  }}
                >
                  <CheckSquare className="h-3.5 w-3.5" />
                </Button>
              </Tooltip>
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
                title={`Refresh torrents from ${engineLabel}`}
                aria-label="Refresh torrents"
              >
                <RefreshCw className={cn("h-3.5 w-3.5", torrentsFetching && "animate-spin")} />
              </Button>
              <Button
                type="button"
                variant="ghost"
                size="sm"
                onClick={onOpenSettings}
                title="Download Settings"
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
                    : isQbt
                      ? "qBittorrent not connected"
                      : "Built-in engine error"}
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
                  Download Settings
                </Button>
              </div>
            </div>
          ) : torrentsLoading ? (
            <div className="flex items-center justify-center py-20 text-sm text-[hsl(var(--muted-foreground))] gap-2">
              <Loader2 className="h-4 w-4 animate-spin" />
              Loading downloads...
            </div>
          ) : sortedTorrents.length === 0 ? (
            <div className="rounded-2xl border border-dashed border-[hsl(var(--border))] bg-[hsl(var(--card))] p-10 text-center space-y-3">
              <Film className="mx-auto h-8 w-8 text-[hsl(var(--muted-foreground))]" />
              <p className="text-sm text-[hsl(var(--muted-foreground))]">
                {hasActiveFilters
                  ? "No downloads match the current filters"
                  : "No downloads yet"}
              </p>
              <div className="flex flex-wrap items-center justify-center gap-2">
                {hasActiveFilters && (
                  <Button size="sm" variant="outline" onClick={clearFilters}>
                    <X className="h-3.5 w-3.5" />
                    Clear filters
                  </Button>
                )}
                {onOpenYts && (
                  <Button size="sm" variant="outline" onClick={onOpenYts}>
                    Search YTS Films
                  </Button>
                )}
              </div>
            </div>
          ) : viewMode === "table" ? (
            <div className="overflow-x-clip rounded-2xl border border-[hsl(var(--border))] bg-[hsl(var(--card))]">
              <table className="w-full min-w-[880px] border-collapse text-left text-xs">
                <thead
                  onContextMenu={(e) => {
                    e.preventDefault();
                    e.stopPropagation();
                    setColMenuPos({
                      x: Math.min(e.clientX, window.innerWidth - 200),
                      y: Math.min(e.clientY, window.innerHeight - 340),
                    });
                  }}
                  className="sticky top-[33px] z-20 border-b border-[hsl(var(--border))] bg-[hsl(var(--card))] text-[11px] font-medium text-[hsl(var(--muted-foreground))] shadow-[0_1px_0_0_hsl(var(--border))]"
                >
                  <tr>
                    {selectionMode && <th className="w-9 px-3 py-2.5" />}
                    {visibleTableColumns.map((col) => {
                      const meta: Record<TableSortCol, { label: string; cls: string; align: "left" | "right" }> = {
                        title: { label: "Title", cls: "px-3.5 py-2.5", align: "left" },
                        type: { label: "Type", cls: "w-24 px-3 py-2.5", align: "left" },
                        status: { label: "Status", cls: "w-28 px-3 py-2.5", align: "left" },
                        progress: { label: "Progress", cls: "w-40 px-3 py-2.5", align: "left" },
                        size: { label: "Size", cls: "w-24 px-3 py-2.5 text-right", align: "right" },
                        speed: { label: "Speed", cls: "w-24 px-3 py-2.5 text-right", align: "right" },
                        eta: { label: "ETA", cls: "w-20 px-3 py-2.5 text-right", align: "right" },
                        seeds: { label: "Seeds", cls: "w-16 px-3 py-2.5 text-right", align: "right" },
                        peers: { label: "Peers", cls: "w-16 px-3 py-2.5 text-right", align: "right" },
                      };
                      const { label, cls, align } = meta[col];
                      const active = tableSort?.col === col;
                      const isOver = dragOverCol === col && dragCol !== col;
                      return (
                        <th
                          key={col}
                          data-col={col}
                          onPointerDown={(e) => startColumnPointerDrag(col, e)}
                          title="Click to sort · Drag to reorder"
                          className={cn(
                            cls,
                            "transition-colors select-none cursor-grab active:cursor-grabbing",
                            dragCol === col && "opacity-40",
                            isOver && "border-l-2 border-l-sky-400 bg-[hsl(var(--accent))]/40",
                          )}
                        >
                          <button
                            type="button"
                            onClick={() => {
                              if (suppressSortClickRef.current) return;
                              toggleTableSort(col);
                            }}
                            className={cn(
                              "inline-flex items-center gap-1 transition-colors hover:text-[hsl(var(--foreground))] cursor-pointer select-none",
                              align === "right" && "ml-auto justify-end",
                              active && "text-[hsl(var(--foreground))]",
                            )}
                          >
                            <span>{label}</span>
                            {active ? (
                              tableSort.dir === "asc" ? (
                                <ChevronUp className="h-3 w-3 shrink-0" />
                              ) : (
                                <ChevronDown className="h-3 w-3 shrink-0" />
                              )
                            ) : null}
                          </button>
                        </th>
                      );
                    })}
                    <th className="w-36 px-3 py-2.5 text-right">Actions</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[hsl(var(--border))]/60">
                  {paginatedTorrents.map((item) => {
                    const posterSrc = localImageUrl(item.poster_local_path);
                    const pct = Math.round(item.progress * 100);
                    const badge = stateLabel(item);
                    const paused = isPausedState(item.state);
                    const speed = formatSpeed(item.dlspeed);
                    const eta = formatEta(item.eta);
                    const selected = selectedHashes.has(item.hash);
                    const typeText =
                      item.media_type === "tv"
                        ? "TV Show"
                        : item.media_type === "game"
                          ? "Game"
                          : item.media_type === "program"
                            ? "Program"
                            : item.media_type === "other"
                              ? "Other"
                              : "Movie";

                    return (
                      <tr
                        key={item.hash}
                        data-download-card
                        onClick={() => {
                          if (selectionMode) {
                            toggleSelectHash(item.hash);
                          } else {
                            openTorrentTitlePage(item);
                          }
                        }}
                        onContextMenu={(e) => {
                          e.preventDefault();
                          setCtxMenu({ x: e.clientX, y: e.clientY, item });
                        }}
                        className={cn(
                          "transition-colors hover:bg-[hsl(var(--accent))]/40 cursor-pointer",
                          selected && "bg-[hsl(var(--accent))]/60",
                        )}
                      >
                        {selectionMode && (
                          <td className="px-3 py-2" onClick={(e) => e.stopPropagation()}>
                            <button
                              type="button"
                              onClick={() => toggleSelectHash(item.hash)}
                              className={cn(
                                "flex h-4 w-4 items-center justify-center rounded border transition-colors cursor-pointer",
                                selected
                                  ? "border-emerald-400 bg-emerald-500 text-black"
                                  : "border-[hsl(var(--border))] bg-[hsl(var(--background))]",
                              )}
                            >
                              {selected && <Check className="h-3 w-3" strokeWidth={2.5} />}
                            </button>
                          </td>
                        )}
                        {visibleTableColumns.map((col) => {
                          const inactiveSwarm = paused || isCheckingState(item.state);
                          switch (col) {
                            case "title":
                              return (
                                <td key={col} className="max-w-[280px] px-3.5 py-2">
                                  <div className="flex items-center gap-2.5">
                                    <div className="h-9 w-6 shrink-0 overflow-hidden rounded bg-zinc-900 flex items-center justify-center">
                                      {posterSrc ? (
                                        <img
                                          src={posterSrc}
                                          alt={item.title}
                                          className="h-full w-full object-cover"
                                          loading="lazy"
                                        />
                                      ) : item.media_type === "game" ? (
                                        <Gamepad2 className="h-3.5 w-3.5 text-zinc-500" />
                                      ) : !item.is_media ? (
                                        <AppWindow className="h-3.5 w-3.5 text-zinc-500" />
                                      ) : (
                                        <Film className="h-3.5 w-3.5 text-zinc-500" />
                                      )}
                                    </div>
                                    <span
                                      className="truncate font-medium text-[hsl(var(--foreground))]"
                                      title={item.title || item.name}
                                    >
                                      {item.title || item.name}
                                    </span>
                                  </div>
                                </td>
                              );
                            case "type":
                              return (
                                <td key={col} className="px-3 py-2 text-[hsl(var(--muted-foreground))]">
                                  {typeText}
                                </td>
                              );
                            case "status":
                              return (
                                <td key={col} className="px-3 py-2">
                                  <span
                                    className={cn(
                                      "inline-flex items-center rounded border px-1.5 py-0.5 text-[10px] font-medium leading-none",
                                      badge.tone,
                                    )}
                                  >
                                    {badge.text}
                                  </span>
                                </td>
                              );
                            case "progress":
                              return (
                                <td key={col} className="px-3 py-2">
                                  <div className="flex items-center gap-1.5">
                                    <div className="h-1.5 flex-1 overflow-hidden rounded-full bg-white/10">
                                      <div
                                        className={cn(
                                          "h-full rounded-full transition-all",
                                          isCheckingState(item.state)
                                            ? "bg-violet-400 animate-pulse"
                                            : item.progress >= 1
                                              ? "bg-emerald-400"
                                              : paused
                                                ? "bg-amber-400/80"
                                                : "bg-sky-400",
                                        )}
                                        style={{ width: `${Math.max(0, Math.min(100, pct))}%` }}
                                      />
                                    </div>
                                    <span className="w-8 shrink-0 text-right font-mono text-[11px] tabular-nums text-[hsl(var(--muted-foreground))]">
                                      {pct}%
                                    </span>
                                  </div>
                                </td>
                              );
                            case "size":
                              return (
                                <td key={col} className="px-3 py-2 text-right font-mono tabular-nums text-[hsl(var(--muted-foreground))]">
                                  {formatBytes(item.size)}
                                </td>
                              );
                            case "speed":
                              return (
                                <td key={col} className="px-3 py-2 text-right font-mono tabular-nums text-[hsl(var(--muted-foreground))]">
                                  {speed || "—"}
                                </td>
                              );
                            case "eta":
                              return (
                                <td key={col} className="px-3 py-2 text-right font-mono tabular-nums text-[hsl(var(--muted-foreground))]">
                                  {eta || "—"}
                                </td>
                              );
                            case "seeds":
                              return (
                                <td key={col} className="px-3 py-2 text-right font-mono tabular-nums text-[hsl(var(--muted-foreground))]">
                                  {inactiveSwarm ? "—" : item.num_seeds}
                                </td>
                              );
                            case "peers":
                              return (
                                <td key={col} className="px-3 py-2 text-right font-mono tabular-nums text-[hsl(var(--muted-foreground))]">
                                  {inactiveSwarm ? "—" : item.num_leechs}
                                </td>
                              );
                          }
                        })}
                        <td className="px-3 py-2" onClick={(e) => e.stopPropagation()}>
                          <div className="flex items-center justify-end gap-1">
                            <Tooltip
                              content={isCheckingState(item.state) ? "Checking files..." : paused ? "Resume" : "Pause"}
                              side="top"
                            >
                              <button
                                type="button"
                                disabled={isCheckingState(item.state)}
                                onClick={() => void handlePauseResume(item)}
                                className="rounded-md p-1.5 text-[hsl(var(--muted-foreground))] hover:bg-[hsl(var(--accent))] hover:text-[hsl(var(--foreground))] disabled:cursor-not-allowed disabled:opacity-60 cursor-pointer"
                              >
                                {isCheckingState(item.state) ? (
                                  <Loader2 className="h-3.5 w-3.5 animate-spin text-violet-400" />
                                ) : paused ? (
                                  <Play className="h-3.5 w-3.5" />
                                ) : (
                                  <Pause className="h-3.5 w-3.5" />
                                )}
                              </button>
                            </Tooltip>
                            <Tooltip content="Force Recheck" side="top">
                              <button
                                type="button"
                                onClick={() => void handleRecheck([item.hash])}
                                className="rounded-md p-1.5 text-[hsl(var(--muted-foreground))] hover:bg-[hsl(var(--accent))] hover:text-[hsl(var(--foreground))] cursor-pointer"
                              >
                                <RefreshCw className="h-3.5 w-3.5" />
                              </button>
                            </Tooltip>
                            <Tooltip content="Open Folder" side="top">
                              <button
                                type="button"
                                onClick={() => api.openInExplorer(item.content_path || item.save_path)}
                                className="rounded-md p-1.5 text-[hsl(var(--muted-foreground))] hover:bg-[hsl(var(--accent))] hover:text-[hsl(var(--foreground))] cursor-pointer"
                              >
                                <FolderOpen className="h-3.5 w-3.5" />
                              </button>
                            </Tooltip>
                            <Tooltip content="Remove" side="top">
                              <button
                                type="button"
                                onClick={() => {
                                  setDeleteTarget(item);
                                  setRemoveFromQbt(true);
                                  setRemoveFromLibrary(false);
                                  setDeleteFiles(false);
                                }}
                                className="rounded-md p-1.5 text-red-400/80 hover:bg-red-500/15 hover:text-red-300 cursor-pointer"
                              >
                                <Trash2 className="h-3.5 w-3.5" />
                              </button>
                            </Tooltip>
                          </div>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          ) : (
            <div className="grid grid-cols-2 gap-4 md:grid-cols-3 lg:grid-cols-4 xl:grid-cols-6">
              {paginatedTorrents.map((item) => {
                const posterSrc = localImageUrl(item.poster_local_path);
                const pct = Math.round(item.progress * 100);
                const badge = stateLabel(item);
                const paused = isPausedState(item.state);
                const speed = formatSpeed(item.dlspeed);
                const eta = formatEta(item.eta);
                const selected = selectedHashes.has(item.hash);
                const matchedLibraryItem = libraryItemForTorrent(item);
                const matchedLibraryMedia = matchedLibraryItem
                  ? mediaFromLibraryItem(matchedLibraryItem)
                  : null;

                return (
                  <div
                    key={item.hash}
                    data-download-card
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
                        <div className="flex min-w-0 flex-wrap items-center gap-1">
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
                          {matchedLibraryMedia && (
                            <TrackStatusIconBadge
                              status={matchedLibraryMedia.trackStatus}
                              wantToWatch={matchedLibraryMedia.wantToWatch}
                              plannedPriority={matchedLibraryMedia.plannedPriority}
                              tier={matchedLibraryMedia.tier}
                              untracked={matchedLibraryMedia.untracked}
                              mediaType={matchedLibraryMedia.mediaType}
                            />
                          )}
                        </div>
                        <div className="flex shrink-0 flex-col items-end gap-1">
                          <span
                            className={cn(
                              "inline-flex h-5 items-center rounded border px-1.5 font-mono text-[10px] font-medium leading-none backdrop-blur-sm tabular-nums",
                              badge.tone,
                            )}
                          >
                            {badge.text}
                          </span>
                          {(item.resolution ||
                            (item.runtime != null && item.runtime > 0)) && (
                            <div className="flex flex-col items-end gap-1">
                              {item.resolution && (
                                <CardBadge>{item.resolution}</CardBadge>
                              )}
                              {item.runtime != null && item.runtime > 0 && (
                                <CardBadge>
                                  {formatDuration(item.runtime)}
                                </CardBadge>
                              )}
                            </div>
                          )}
                        </div>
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
                              isCheckingState(item.state)
                                ? "bg-violet-400 animate-pulse"
                                : item.progress >= 1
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
                              {item.media_type === "tv"
                                ? "TV Show"
                                : item.media_type === "game"
                                  ? "Game"
                                  : item.media_type === "program"
                                    ? "Program"
                                    : item.media_type === "other"
                                      ? "Other"
                                      : "Movie"}{" "}
                              · {item.num_seeds} seeds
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
                            disabled={Boolean(togglingTorrents[item.hash]) || isCheckingState(item.state)}
                            onClick={() => handlePauseResume(item)}
                          >
                            {togglingTorrents[item.hash] || isCheckingState(item.state) ? (
                              <Loader2 className={cn("h-3.5 w-3.5 animate-spin", isCheckingState(item.state) && "text-violet-400")} />
                            ) : paused ? (
                              <Play className="h-3.5 w-3.5" />
                            ) : (
                              <Pause className="h-3.5 w-3.5" />
                            )}
                          </Button>
                        </Tooltip>
                        {item.is_media && item.progress < 1 && (() => {
                          const itemHash = item.hash.toLowerCase();
                          const isThisStreaming =
                            streamSession?.session.hash === itemHash;
                          const launchedThis =
                            isThisStreaming && streamSession
                              ? streamLaunchedHash === streamSession.session.hash
                              : false;
                          const isStartingThis = startingStreamHash === item.hash;
                          const busyThis =
                            isStartingThis || (isThisStreaming && !launchedThis);
                          return (
                            <>
                              <Tooltip
                                content={
                                  isThisStreaming
                                    ? launchedThis
                                      ? "Open Player Again"
                                      : `Buffering (${Math.round((isStartingThis ? 0 : streamStatus?.progress_pct) ?? 0)}%)`
                                    : "Stream in Player"
                                }
                                side="top"
                              >
                                <Button
                                  type="button"
                                  size="sm"
                                  variant={isThisStreaming ? "secondary" : "ghost"}
                                  className="h-7 gap-1 px-2 text-sky-400 hover:text-sky-300"
                                  disabled={isStartingThis}
                                  onClick={() => {
                                    if (isThisStreaming && launchedThis) {
                                      reopenLaunchedStream();
                                    } else if (!isThisStreaming) {
                                      void handleStreamCard(item);
                                    }
                                  }}
                                >
                                  {busyThis ? (
                                    <>
                                      <Loader2 className="h-3.5 w-3.5 animate-spin" />
                                      {isThisStreaming && streamStatus && (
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
                              {busyThis && (
                                <Tooltip content="Cancel stream" side="top">
                                  <Button
                                    type="button"
                                    size="sm"
                                    variant="ghost"
                                    className="h-7 px-2 text-red-400 hover:text-red-300"
                                    onClick={() =>
                                      handleCancelStreamFor(item, isStartingThis)
                                    }
                                  >
                                    <X className="h-3.5 w-3.5" />
                                  </Button>
                                </Tooltip>
                              )}
                            </>
                          );
                        })()}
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
                        <Tooltip
                          content={
                            item.is_media ? "Fix TMDB Match" : "Fix Match"
                          }
                          side="top"
                        >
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
                        {matchedLibraryItem && onOpenMedia && (
                          <Tooltip content="Open in Library" side="top">
                            <Button
                              type="button"
                              size="sm"
                              variant="ghost"
                              className="h-7 px-2 text-emerald-400 hover:text-emerald-300"
                              onClick={() => onOpenMedia(matchedLibraryItem.id)}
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

          {sortedTorrents.length > 0 && (
            <PaginationBar
              page={safePage}
              totalPages={totalPages}
              totalItems={sortedTorrents.length}
              pageSize={pageSize}
              onPageChange={setPage}
              className="mt-4"
            />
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
                onChange={(e) => {
                  const nextType = e.target.value as "auto" | "movie" | "tv" | "game" | "program" | "other";
                  setMagnetType(nextType);
                  setMagnetSavePath(folderForTorrentType(nextType));
                }}
                icons={{
                  auto: <Layers className="h-3.5 w-3.5 text-[hsl(var(--muted-foreground))]" />,
                  movie: <Film className="h-3.5 w-3.5 text-amber-400" />,
                  tv: <Tv className="h-3.5 w-3.5 text-sky-400" />,
                  game: <Gamepad2 className="h-3.5 w-3.5 text-violet-400" />,
                  program: <AppWindow className="h-3.5 w-3.5 text-zinc-400" />,
                  other: <FolderOpen className="h-3.5 w-3.5 text-amber-400" />,
                }}
              >
                <option value="auto">Auto-detect</option>
                <option value="movie">Movie</option>
                <option value="tv">TV Show</option>
                <option value="game">Game</option>
                <option value="program">Program</option>
                <option value="other">Other</option>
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
                  placeholder={`Leave empty for ${isQbt ? "qBittorrent" : "Watchflow"} default folder...`}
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
              <div className="flex items-center gap-1.5">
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
                : deleteTitleCount === activeDeleteTargets.length
                  ? `Remove ${activeDeleteTargets.length} downloads`
                  : `Remove ${activeDeleteTargets.length} downloads (${deleteTitleCount} titles)`}
            </DialogTitle>
            <DialogDescription>
              {activeDeleteTargets.length === 1 || deleteTitleCount === activeDeleteTargets.length
                ? "Choose what you want to remove."
                : `These downloads belong to ${deleteTitleCount} titles. Removing from the library affects the title, not just one version.`}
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
                <div className="font-medium">Remove from {engineLabel}</div>
                <div className="text-xs text-[hsl(var(--muted-foreground))]">
                  {activeDeleteTargets.length === 1
                    ? `Stops and removes this transfer from ${engineLabel}.`
                    : `Stops and removes ${activeDeleteTargets.length} transfers from ${engineLabel}.`}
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
                      : `Removes the matching ${deleteTitleCount} ${deleteTitleCount === 1 ? "title" : "titles"} from your Watchflow library.`}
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
              <div className="flex items-center gap-1.5">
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

      {/* Fix Match Dialog */}
      <Dialog
        open={!!fixTarget}
        onOpenChange={(o) => {
          if (!o && !fixClearing) setFixTarget(null);
        }}
      >
        <DialogContent className="max-w-lg">
          <DialogHeader>
            <DialogTitle>
              {fixTarget?.is_media ? "Fix TMDB Match" : "Fix Match"}
            </DialogTitle>
            <DialogDescription className="line-clamp-1">
              {fixTarget?.name}
            </DialogDescription>
          </DialogHeader>
          {fixTarget?.is_media ? (
            <>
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
              <div className="flex items-center justify-between gap-2.5 border-t border-[hsl(var(--border))] pt-3">
                <p className="text-[11px] leading-tight text-[hsl(var(--muted-foreground))]">
                  Wrong title? Clear the match to unlink it from this TMDB ID and
                  let it match again.
                </p>
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  className="shrink-0 gap-1.5 text-rose-400 hover:bg-rose-500/10 hover:text-rose-300"
                  disabled={fixClearing}
                  onClick={() => void clearFixMatch()}
                >
                  {fixClearing ? (
                    <Loader2 className="h-3.5 w-3.5 animate-spin" />
                  ) : (
                    <Unlink className="h-3.5 w-3.5" />
                  )}
                  Clear Match
                </Button>
              </div>
            </>
          ) : (
            <form onSubmit={applyNonMediaFix} className="space-y-4">
              <div className="space-y-2">
                <label className="block text-xs font-medium text-[hsl(var(--muted-foreground))]">
                  Title
                </label>
                <Input
                  value={fixTitle}
                  onChange={(e) => setFixTitle(e.target.value)}
                  placeholder="Title..."
                  autoFocus
                />
              </div>
              <div className="space-y-2">
                <label className="block text-xs font-medium text-[hsl(var(--muted-foreground))]">
                  Type
                </label>
                <div className="flex flex-wrap gap-1.5">
                  {(
                    [
                      { id: "game", label: "Game", Icon: Gamepad2, color: "text-violet-400" },
                      { id: "program", label: "Program", Icon: AppWindow, color: "text-zinc-300" },
                      { id: "other", label: "Other", Icon: FolderOpen, color: "text-amber-400" },
                    ] as const
                  ).map(({ id, label, Icon, color }) => (
                    <button
                      key={id}
                      type="button"
                      onClick={() => setFixNonMediaType(id)}
                      className={cn(
                        "inline-flex h-8 items-center gap-1.5 rounded-lg border px-2.5 text-xs font-medium transition-colors cursor-pointer",
                        fixNonMediaType === id
                          ? "border-[hsl(var(--primary))]/60 bg-[hsl(var(--primary))]/15 text-[hsl(var(--foreground))]"
                          : "border-[hsl(var(--border))] bg-[hsl(var(--card))] text-[hsl(var(--muted-foreground))] hover:text-[hsl(var(--foreground))]",
                      )}
                    >
                      <Icon className={cn("h-3.5 w-3.5", color)} />
                      {label}
                    </button>
                  ))}
                </div>
              </div>
              <p className="text-[11px] leading-tight text-[hsl(var(--muted-foreground))]">
                Clear the saved match to unlink this download and let Watchflow
                re-detect its title and type from the torrent name.
              </p>
              <div className="flex items-center justify-between gap-2 border-t border-[hsl(var(--border))] pt-3">
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  className="gap-1.5 text-rose-400 hover:bg-rose-500/10 hover:text-rose-300"
                  disabled={fixClearing}
                  onClick={() => void clearFixMatch()}
                >
                  {fixClearing ? (
                    <Loader2 className="h-3.5 w-3.5 animate-spin" />
                  ) : (
                    <Unlink className="h-3.5 w-3.5" />
                  )}
                  Clear Match
                </Button>
                <Button type="submit" size="sm">
                  Save
                </Button>
              </div>
            </form>
          )}
        </DialogContent>
      </Dialog>

      {/* Card Right-Click Context Menu */}
      {ctxMenu && (
        <div
          ref={ctxMenuRef}
          data-download-menu
          onClick={(e) => e.stopPropagation()}
          style={{
            left: ctxMenuPos?.left ?? ctxMenu.x,
            top: ctxMenuPos?.top ?? ctxMenu.y,
            visibility: ctxMenuPos ? "visible" : "hidden",
          }}
          className="fixed z-50 w-56 max-h-[calc(100vh-24px)] overflow-y-auto rounded-xl border border-[hsl(var(--border))] bg-[hsl(var(--card))] p-1.5 shadow-2xl"
        >
          {ctxBulk ? (
            <>
              <div className="px-2.5 py-1 text-[10px] font-semibold uppercase tracking-wider text-[hsl(var(--muted-foreground))]">
                {ctxTargets.length} selected
              </div>
              <button
                type="button"
                onClick={() => {
                  setCtxMenu(null);
                  void handleBulkResume();
                }}
                className="flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-xs hover:bg-[hsl(var(--accent))] cursor-pointer"
              >
                <Play className="h-3.5 w-3.5" />
                <span>Resume / Start</span>
              </button>
              <button
                type="button"
                onClick={() => {
                  setCtxMenu(null);
                  void handleBulkPause();
                }}
                className="flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-xs hover:bg-[hsl(var(--accent))] cursor-pointer"
              >
                <Pause className="h-3.5 w-3.5" />
                <span>Pause</span>
              </button>
              <button
                type="button"
                onClick={() => {
                  const hashes = ctxTargets.map((t) => t.hash);
                  setCtxMenu(null);
                  void handleRecheck(hashes);
                }}
                className="flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-xs hover:bg-[hsl(var(--accent))] cursor-pointer"
              >
                <RefreshCw className="h-3.5 w-3.5" />
                <span>Force Recheck</span>
              </button>
              <button
                type="button"
                onClick={() => {
                  const targets = ctxTargets;
                  setCtxMenu(null);
                  if (targets.length === 0) return;
                  setLocationTargets(targets);
                  setLocationInput(
                    targets[0].save_path || targets[0].content_path || "",
                  );
                  setLocationMoveFiles(true);
                }}
                className="flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-xs hover:bg-[hsl(var(--accent))] cursor-pointer"
              >
                <FolderInput className="h-3.5 w-3.5" />
                <span>Set Location…</span>
              </button>
              <div className="my-1 border-t border-[hsl(var(--border))]" />
              <button
                type="button"
                onClick={() => {
                  setCtxMenu(null);
                  setRemoveFromQbt(true);
                  setRemoveFromLibrary(false);
                  setDeleteFiles(false);
                  setBulkDeleteOpen(true);
                }}
                className="flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-xs text-red-400 hover:bg-red-500/10 cursor-pointer"
              >
                <Trash2 className="h-3.5 w-3.5" />
                <span>Remove {ctxTargets.length} Torrents…</span>
              </button>
            </>
          ) : (
            <>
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
              const target = ctxMenu.item;
              setCtxMenu(null);
              void handleRecheck([target.hash]);
            }}
            className="flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-xs hover:bg-[hsl(var(--accent))] cursor-pointer"
          >
            <RefreshCw className="h-3.5 w-3.5" />
            <span>Force Recheck</span>
          </button>

          <div className="my-1 border-t border-[hsl(var(--border))]" />

          {ctxCanOpenTitle && (
            <button
              type="button"
              onClick={() => {
                const target = ctxMenu.item;
                setCtxMenu(null);
                openTorrentTitlePage(target);
              }}
              className="flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-xs hover:bg-[hsl(var(--accent))] cursor-pointer"
            >
              <ExternalLink className="h-3.5 w-3.5" />
              <span>Open Title Details</span>
            </button>
          )}
          {ctxMenu.item.is_media && (
            <button
              type="button"
              onClick={() => {
                const target = ctxMenu.item;
                setCtxMenu(null);
                if (
                  streamSession?.session.hash === target.hash.toLowerCase() &&
                  streamStatus?.ready
                ) {
                  void openInPlayer(
                    {
                      kind: "stream",
                      url: streamSession.session.stream_url,
                      filePath: streamStatus.file_path,
                      streamHash: streamSession.session.hash || null,
                    },
                    { title: streamSession.title, ...(streamSession.playback ?? {}) },
                  ).catch((e) =>
                    setToast(e instanceof Error ? e.message : String(e)),
                  );
                } else {
                  void handleStreamCard(target);
                }
              }}
              className="flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-xs hover:bg-[hsl(var(--accent))] cursor-pointer"
            >
              <Play className="h-3.5 w-3.5" />
              <span>Play / Stream</span>
            </button>
          )}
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
          <button
            type="button"
            onClick={() => {
              const target = ctxMenu.item;
              setCtxMenu(null);
              setLocationTargets([target]);
              setLocationInput(target.save_path || target.content_path || "");
              setLocationMoveFiles(true);
            }}
            className="flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-xs hover:bg-[hsl(var(--accent))] cursor-pointer"
          >
            <FolderInput className="h-3.5 w-3.5" />
            <span>Set Location…</span>
          </button>

          {ctxOtherVersions > 0 && (
            <>
              <div className="my-1 border-t border-[hsl(var(--border))]" />
              <div className="flex items-center gap-2 px-2.5 py-1 text-[10px] text-[hsl(var(--muted-foreground))]">
                <Layers className="h-3 w-3 shrink-0" />
                <span>
                  {ctxOtherVersions} other{" "}
                  {ctxOtherVersions === 1 ? "download" : "downloads"} for this
                  title
                </span>
              </div>
            </>
          )}

          <div className="my-1 border-t border-[hsl(var(--border))]" />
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
            <span>{ctxMenu.item.is_media ? "Fix TMDB Match" : "Fix Match"}</span>
          </button>

          <div className="my-1 border-t border-[hsl(var(--border))]" />
          <div className="px-2.5 py-1 text-[10px] font-medium uppercase tracking-wider text-[hsl(var(--muted-foreground))]">
            Set Type
          </div>
          <div className="px-1.5 pb-1">
            <SegmentedTabs
              fullWidth
              iconOnly
              ariaLabel="Set Type"
              value={
                ctxMenu.item.is_media
                  ? ctxMenu.item.media_type === "tv"
                    ? "tv"
                    : "movie"
                  : ctxMenu.item.media_type === "game"
                    ? "game"
                    : ctxMenu.item.media_type === "other"
                      ? "other"
                      : "program"
              }
              onChange={(id) => handleSetTorrentType(ctxMenu.item, id)}
              items={[
                { id: "movie", label: "Movie", Icon: Film },
                { id: "tv", label: "TV Show", Icon: Tv },
                { id: "game", label: "Game", Icon: Gamepad2 },
                { id: "program", label: "Program", Icon: AppWindow },
                { id: "other", label: "Other", Icon: FolderOpen },
              ]}
            />
          </div>

          <div className="my-1 border-t border-[hsl(var(--border))]" />
          <button
            type="button"
            onClick={() => {
              const hash = ctxMenu.item.hash;
              setCtxMenu(null);
              toggleSelectHash(hash);
            }}
            className="flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-xs hover:bg-[hsl(var(--accent))] cursor-pointer"
          >
            <CheckSquare className="h-3.5 w-3.5" />
            <span>
              {selectionMode && selectedHashes.has(ctxMenu.item.hash)
                ? "Remove from Selection"
                : "Add to Selection"}
            </span>
          </button>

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
            </>
          )}
        </div>
      )}

      {colMenuPos && (
        <div
          style={{ left: colMenuPos.x, top: colMenuPos.y }}
          onClick={(e) => e.stopPropagation()}
          className="fixed z-50 w-44 rounded-xl border border-[hsl(var(--border))] bg-[hsl(var(--card))] p-1.5 shadow-2xl"
        >
          <div className="px-2 py-1 text-[10px] font-semibold uppercase tracking-wide text-[hsl(var(--muted-foreground))]">
            Columns
          </div>
          {(
            [
              { col: "title", label: "Title", locked: true },
              { col: "type", label: "Type", locked: false },
              { col: "status", label: "Status", locked: false },
              { col: "progress", label: "Progress", locked: false },
              { col: "size", label: "Size", locked: false },
              { col: "speed", label: "Speed", locked: false },
              { col: "eta", label: "ETA", locked: false },
              { col: "seeds", label: "Seeds", locked: false },
              { col: "peers", label: "Peers", locked: false },
            ] as const
          ).map(({ col, label, locked }) => {
            const visible = locked || !hiddenTableColumns.includes(col);
            return (
              <button
                key={col}
                type="button"
                disabled={locked}
                onClick={() => toggleTableColumnVisibility(col)}
                className={cn(
                  "flex w-full items-center justify-between rounded-lg px-2 py-1.5 text-xs transition-colors",
                  locked
                    ? "cursor-not-allowed text-[hsl(var(--muted-foreground))] opacity-60"
                    : "cursor-pointer hover:bg-[hsl(var(--accent))]",
                )}
              >
                <span>{label}</span>
                {visible && <Check className="h-3.5 w-3.5 text-emerald-400" />}
              </button>
            );
          })}
          <div className="flex w-full cursor-not-allowed items-center justify-between rounded-lg px-2 py-1.5 text-xs text-[hsl(var(--muted-foreground))] opacity-60">
            <span>Actions</span>
            <Check className="h-3.5 w-3.5 text-emerald-400" />
          </div>
          <div className="my-1 border-t border-[hsl(var(--border))]" />
          <button
            type="button"
            onClick={() => {
              setTableColumns(DEFAULT_TABLE_COLUMNS);
              setHiddenTableColumns([]);
              setColMenuPos(null);
            }}
            className="flex w-full items-center rounded-lg px-2 py-1.5 text-xs text-[hsl(var(--muted-foreground))] hover:bg-[hsl(var(--accent))] hover:text-[hsl(var(--foreground))] cursor-pointer"
          >
            Reset Columns
          </button>
        </div>
      )}

      <Dialog
        open={locationTargets.length > 0}
        onOpenChange={(open) => {
          if (!open && !locationBusy) setLocationTargets([]);
        }}
      >
        <DialogContent className="max-w-md">
          <DialogHeader>
            <DialogTitle>Set Location</DialogTitle>
            <DialogDescription className="truncate">
              {locationTargets.length === 1
                ? locationTargets[0].title || locationTargets[0].name
                : `Move ${locationTargets.length} downloads to one folder`}
            </DialogDescription>
          </DialogHeader>
          <div className="space-y-4 pt-2">
            <div className="space-y-2">
              <label className="block text-xs font-medium text-[hsl(var(--muted-foreground))]">
                Folder Path
              </label>
              <div className="flex gap-2">
                <Input
                  value={locationInput}
                  onChange={(e) => setLocationInput(e.target.value)}
                  placeholder="Select folder..."
                  className="font-mono text-xs"
                />
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  onClick={async () => {
                    const selected = await openDialog({
                      directory: true,
                      multiple: false,
                      defaultPath: locationInput || undefined,
                    });
                    if (typeof selected === "string" && selected.trim()) {
                      setLocationInput(selected);
                    }
                  }}
                >
                  Browse…
                </Button>
              </div>
            </div>
            <label className="flex items-center gap-2 text-xs text-[hsl(var(--foreground))] cursor-pointer select-none">
              <input
                type="checkbox"
                checked={locationMoveFiles}
                onChange={(e) => setLocationMoveFiles(e.target.checked)}
                className="h-3.5 w-3.5 accent-emerald-500"
              />
              Move existing files to the new folder
            </label>
            <div className="flex justify-end gap-2 border-t border-[hsl(var(--border))] pt-3">
              <Button
                type="button"
                size="sm"
                variant="ghost"
                disabled={locationBusy}
                onClick={() => setLocationTargets([])}
              >
                Cancel
              </Button>
              <Button
                type="button"
                size="sm"
                disabled={locationBusy || !locationInput.trim()}
                onClick={async () => {
                  if (locationTargets.length === 0) return;
                  setLocationBusy(true);
                  setActionError(null);
                  const destination = locationInput.trim();
                  try {
                    for (const target of locationTargets) {
                      await api.qbtSetLocation(
                        target.hash,
                        destination,
                        locationMoveFiles,
                      );
                    }
                    const moved = locationTargets.length;
                    setLocationTargets([]);
                    setToast(
                      `Moved ${moved} ${moved === 1 ? "download" : "downloads"}`,
                    );
                    setTimeout(() => {
                      void refetchTorrents();
                    }, 600);
                  } catch (err) {
                    setActionError(String(err));
                  } finally {
                    setLocationBusy(false);
                  }
                }}
              >
                {locationBusy ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : null}
                Save Location
              </Button>
            </div>
          </div>
        </DialogContent>
      </Dialog>
    </div>
  );
}
