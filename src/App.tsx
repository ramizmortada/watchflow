import { useEffect, useMemo, useRef, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { listen } from "@tauri-apps/api/event";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { openUrl } from "@tauri-apps/plugin-opener";
import {
  Bookmark,
  CheckCircle2,
  CheckSquare,
  CircleDashed,
  Eye,
  Film,
  FolderCheck,
  FolderPlus,
  Grid2X2,
  Grid3X3,
  Home as HomeIcon,
  LayoutGrid,
  Loader2,
  MessageSquare,
  Minus,
  Play,
  RefreshCw,
  RotateCcw,
  Search,
  Settings,
  Shuffle,
  Square,
  Trash2,
  Tv,
  X,
} from "lucide-react";
import { api } from "@/lib/api";
import type { MediaItem, MediaQuery, ScanProgress, ScanResult } from "@/types";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Select } from "@/components/ui/select";
import { YearDecadePicker } from "@/components/ui/year-decade-picker";
import { MediaCard } from "@/components/MediaCard";
import { MediaDetailView } from "@/components/MediaDetailView";
import { SettingsView } from "@/components/SettingsView";
import { CommandSearch } from "@/components/CommandSearch";
import { MediaContextMenu } from "@/components/MediaContextMenu";
import { FixMatchDialog } from "@/components/FixMatchDialog";
import { AddTitleFolderDialog } from "@/components/AddTitleFolderDialog";
import { ChangePosterDialog } from "@/components/ChangePosterDialog";
import { AiAdvisorSidebar } from "@/components/AiAdvisorSidebar";
import { cn } from "@/lib/utils";

type NavTab = "home" | "movie" | "tv" | "settings";

export function App() {
  const queryClient = useQueryClient();

  const [tab, setTab] = useState<NavTab>("home");
  const [selectedId, setSelectedId] = useState<number | null>(null);
  const mainRef = useRef<HTMLElement>(null);
  const scrollPositionsRef = useRef<Record<string, number>>({});
  const [cardSize, setCardSize] = useState<"small" | "medium" | "large">(() => {
    const saved = localStorage.getItem("watchflow_card_size");
    return saved === "small" || saved === "large" ? saved : "medium";
  });

  function updateCardSize(size: "small" | "medium" | "large") {
    setCardSize(size);
    localStorage.setItem("watchflow_card_size", size);
  }

  const gridClass =
    cardSize === "small"
      ? "grid grid-cols-3 gap-3 sm:grid-cols-4 md:grid-cols-6 lg:grid-cols-7 xl:grid-cols-8"
      : cardSize === "large"
        ? "grid grid-cols-1 gap-5 sm:grid-cols-2 md:grid-cols-3 lg:grid-cols-4 xl:grid-cols-4"
        : "grid grid-cols-2 gap-4 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-5 xl:grid-cols-6";
  const [cmdOpen, setCmdOpen] = useState(false);
  const [scanTarget, setScanTarget] = useState<"movie" | "tv" | "all" | null>(null);
  const scanning = scanTarget !== null;
  const [scanProgress, setScanProgress] = useState<ScanProgress | null>(null);
  const [selectionMode, setSelectionMode] = useState(false);
  const [selectedIds, setSelectedIds] = useState<Set<number>>(new Set());
  const [contextMenu, setContextMenu] = useState<{
    x: number;
    y: number;
    item: MediaItem;
  } | null>(null);
  const [fixMatchItem, setFixMatchItem] = useState<MediaItem | null>(null);
  const [changePosterItem, setChangePosterItem] = useState<MediaItem | null>(null);
  const [addFolderOpen, setAddFolderOpen] = useState(false);
  const [aiOpen, setAiOpen] = useState(false);

  // Filters
  const [search, setSearch] = useState("");
  const [genre, setGenre] = useState("all");
  const [director, setDirector] = useState("all");
  const [year, setYear] = useState<string>("all");
  const [watchStatus, setWatchStatus] = useState("all");
  const [resolution, setResolution] = useState("all");
  const [sortBy, setSortBy] = useState("added_desc");

  const activeQuery: MediaQuery = useMemo(() => {
    const isDecade = /^\d{4}s$/.test(year);
    const isSingleYear = /^\d{4}$/.test(year);
    return {
      media_type: tab === "movie" || tab === "tv" ? tab : "all",
      search: search.trim() || undefined,
      genre: genre !== "all" ? genre : undefined,
      director: director !== "all" ? director : undefined,
      year: isSingleYear ? Number(year) : undefined,
      decade: isDecade ? Number(year.slice(0, 4)) : undefined,
      watch_status: watchStatus !== "all" ? watchStatus : undefined,
      resolution: resolution !== "all" ? resolution : undefined,
      sort_by: sortBy,
    };
  }, [tab, search, genre, director, year, watchStatus, resolution, sortBy]);

  const { data: allItems = [] } = useQuery({
    queryKey: ["media-list", "all-unfiltered"],
    queryFn: () => api.listMedia({ sort_by: "added_desc" }),
  });

  const { data: folders = [] } = useQuery({
    queryKey: ["folders"],
    queryFn: api.listFolders,
  });

  const { data: settings } = useQuery({
    queryKey: ["settings"],
    queryFn: api.getSettings,
  });

  const { data: filteredItems = [], isLoading } = useQuery({
    queryKey: ["media-list", activeQuery],
    queryFn: () => api.listMedia(activeQuery),
  });

  // Faceted filter options: only show values available in the current view & active filters
  const filterOptions = useMemo(() => {
    const searchLc = search.trim().toLowerCase();
    const basePool = allItems.filter((item) => {
      if ((tab === "movie" || tab === "tv") && item.media_type !== tab) {
        return false;
      }
      if (watchStatus !== "all" && item.watch_status !== watchStatus) {
        return false;
      }
      if (searchLc) {
        const inTitle = item.title.toLowerCase().includes(searchLc);
        const inDir = item.director?.toLowerCase().includes(searchLc) ?? false;
        const inCast = item.cast_members.some((c) =>
          c.toLowerCase().includes(searchLc),
        );
        const inGenre = item.genres.some((g) =>
          g.toLowerCase().includes(searchLc),
        );
        if (!inTitle && !inDir && !inCast && !inGenre) return false;
      }
      return true;
    });

    const matchesOthers = (
      item: MediaItem,
      exclude: "genre" | "year" | "director" | "resolution",
    ) => {
      if (exclude !== "genre" && genre !== "all" && !item.genres.includes(genre)) {
        return false;
      }
      if (exclude !== "year" && year !== "all") {
        if (/^\d{4}s$/.test(year)) {
          const dec = Number(year.slice(0, 4));
          if (item.year === null || item.year < dec || item.year > dec + 9) {
            return false;
          }
        } else if (item.year !== Number(year)) {
          return false;
        }
      }
      if (
        exclude !== "director" &&
        director !== "all" &&
        item.director !== director
      ) {
        return false;
      }
      if (
        exclude !== "resolution" &&
        resolution !== "all" &&
        item.resolution !== resolution
      ) {
        return false;
      }
      return true;
    };

    const genreSet = new Set<string>();
    const yearSet = new Set<number>();
    const directorSet = new Set<string>();
    const resolutionSet = new Set<string>();

    for (const item of basePool) {
      if (matchesOthers(item, "genre")) {
        for (const g of item.genres) genreSet.add(g);
      }
      if (matchesOthers(item, "year") && item.year !== null) {
        yearSet.add(item.year);
      }
      if (matchesOthers(item, "director") && item.director) {
        directorSet.add(item.director);
      }
      if (matchesOthers(item, "resolution") && item.resolution) {
        resolutionSet.add(item.resolution);
      }
    }

    return {
      genres: Array.from(genreSet).sort((a, b) => a.localeCompare(b)),
      years: Array.from(yearSet).sort((a, b) => b - a),
      directors: Array.from(directorSet).sort((a, b) => a.localeCompare(b)),
      resolutions: Array.from(resolutionSet).sort((a, b) => a.localeCompare(b)),
    };
  }, [allItems, tab, watchStatus, search, genre, year, director, resolution]);

  // Listen for live scan progress events across all tabs
  useEffect(() => {
    let dismissTimer: ReturnType<typeof setTimeout> | null = null;
    const unlistenPromise = listen<ScanProgress>("scan-progress", (event) => {
      const p = event.payload;
      setScanProgress(p);
      if (p.stage === "matching" && (p.current === 0 || p.current % 4 === 0)) {
        queryClient.invalidateQueries({ queryKey: ["media-list"] });
        queryClient.invalidateQueries({ queryKey: ["filter-options"] });
      }
      if (p.stage === "done") {
        queryClient.invalidateQueries({ queryKey: ["media-list"] });
        queryClient.invalidateQueries({ queryKey: ["filter-options"] });
        if (dismissTimer) clearTimeout(dismissTimer);
        dismissTimer = setTimeout(() => {
          setScanProgress(null);
        }, 6000);
      }
    });
    return () => {
      if (dismissTimer) clearTimeout(dismissTimer);
      unlistenPromise.then((u) => u());
    };
  }, [queryClient]);

  const hasAutoScannedRef = useRef(false);

  // Auto-scan once on startup when watched folders are loaded
  useEffect(() => {
    if (!hasAutoScannedRef.current && folders.length > 0) {
      hasAutoScannedRef.current = true;
      handleScan();
    }
  }, [folders.length]);

  // Listen for filesystem changes in watched folders
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | null = null;
    const unlistenPromise = listen("library-fs-changed", () => {
      if (timer) clearTimeout(timer);
      timer = setTimeout(() => {
        handleScan();
      }, 2000);
    });
    return () => {
      if (timer) clearTimeout(timer);
      unlistenPromise.then((u) => u());
    };
  }, [queryClient]);

  const continueWatching = useMemo(
    () =>
      allItems
        .filter((i) => i.watch_status === "watching" || (i.last_watched_at && i.watch_status !== "watched"))
        .sort((a, b) => (b.last_watched_at ?? "").localeCompare(a.last_watched_at ?? ""))
        .slice(0, 10),
    [allItems],
  );

  const upNextItems = useMemo(
    () => allItems.filter((i) => i.watch_status === "plan_to_watch").slice(0, 12),
    [allItems],
  );

  const rewatchItems = useMemo(
    () => allItems.filter((i) => i.watch_status === "rewatch").slice(0, 12),
    [allItems],
  );

  const recentlyAdded = useMemo(() => allItems.slice(0, 12), [allItems]);

  const sidebarCounts = useMemo(() => {
    const movie = { all: 0, plan_to_watch: 0, watching: 0, watched: 0, rewatch: 0, unwatched: 0 };
    const tv = { all: 0, plan_to_watch: 0, watching: 0, watched: 0, rewatch: 0, unwatched: 0 };
    const total = { plan_to_watch: 0, watching: 0, watched: 0, rewatch: 0, unwatched: 0 };
    for (const item of allItems) {
      const bucket = item.media_type === "tv" ? tv : movie;
      bucket.all += 1;
      const st = item.watch_status as keyof typeof total;
      if (st in bucket) {
        bucket[st] += 1;
      }
      if (st in total) {
        total[st] += 1;
      }
    }
    return { movie, tv, total };
  }, [allItems]);

  const hasActiveFilters =
    search !== "" ||
    genre !== "all" ||
    director !== "all" ||
    year !== "all" ||
    watchStatus !== "all" ||
    resolution !== "all";

  function clearFilters() {
    setSearch("");
    setGenre("all");
    setDirector("all");
    setYear("all");
    setWatchStatus("all");
    setResolution("all");
  }

  async function handleScan(mediaType?: "movie" | "tv"): Promise<ScanResult | null> {
    if (scanning) return null;
    setScanTarget(mediaType ?? "all");
    setScanProgress({
      stage: "scanning",
      message:
        mediaType === "movie"
          ? "Scanning movie folders..."
          : mediaType === "tv"
            ? "Scanning TV show folders..."
            : "Starting library scan...",
      current: 0,
      total: 0,
    });
    try {
      const res = await api.scanLibrary(mediaType);
      await queryClient.invalidateQueries({ queryKey: ["media-list"] });
      await queryClient.invalidateQueries({ queryKey: ["filter-options"] });
      return res;
    } catch (err) {
      setScanProgress({
        stage: "error",
        message: String(err),
        current: 0,
        total: 0,
      });
      return null;
    } finally {
      setScanTarget(null);
    }
  }

  async function handleRematchUnmatched(): Promise<ScanResult | null> {
    if (scanning) return null;
    setScanTarget("all");
    setScanProgress({
      stage: "matching",
      message: "Re-matching unmatched items...",
      current: 0,
      total: 0,
    });
    try {
      const res = await api.rematchUnmatched();
      await queryClient.invalidateQueries({ queryKey: ["media-list"] });
      await queryClient.invalidateQueries({ queryKey: ["filter-options"] });
      return res;
    } catch (err) {
      setScanProgress({
        stage: "error",
        message: String(err),
        current: 0,
        total: 0,
      });
      return null;
    } finally {
      setScanTarget(null);
    }
  }

  async function handleQuickPlay(filePath: string) {
    await api.playInPlayer(filePath);
    await queryClient.invalidateQueries({ queryKey: ["media-list"] });
  }

  function toggleSelectId(id: number) {
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) {
        next.delete(id);
      } else {
        next.add(id);
      }
      if (next.size > 0) setSelectionMode(true);
      return next;
    });
  }

  function clearSelection() {
    setSelectedIds(new Set());
    setSelectionMode(false);
  }

  async function refreshAllLists() {
    await queryClient.invalidateQueries({ queryKey: ["media-list"] });
    await queryClient.invalidateQueries({ queryKey: ["filter-options"] });
  }

  async function handleRematchItems(ids: number[]) {
    if (scanning || ids.length === 0) return;
    setScanTarget("all");
    setScanProgress({
      stage: "matching",
      message: `Re-matching ${ids.length} item(s)...`,
      current: 0,
      total: ids.length,
    });
    try {
      await api.rematchItems(ids);
      await refreshAllLists();
    } catch (err) {
      setScanProgress({
        stage: "error",
        message: String(err),
        current: 0,
        total: 0,
      });
    } finally {
      setScanTarget(null);
    }
  }

  async function handleRemoveFromLibrary(ids: number[]) {
    if (ids.length === 0) return;
    await api.removeMediaItems(ids, true);
    setSelectedIds((prev) => {
      const next = new Set(prev);
      for (const id of ids) next.delete(id);
      if (next.size === 0) setSelectionMode(false);
      return next;
    });
    await refreshAllLists();
  }

  async function handleBulkWatchStatus(
    status: "unwatched" | "plan_to_watch" | "watching" | "watched" | "rewatch",
  ) {
    const ids = Array.from(selectedIds);
    for (const id of ids) {
      await api.setWatchStatus(id, status);
    }
    await refreshAllLists();
  }

  function handleRandomPick() {
    const pool = filteredItems.filter((i) => i.watch_status !== "watched");
    const source = pool.length > 0 ? pool : filteredItems;
    if (source.length === 0) return;
    const pick = source[Math.floor(Math.random() * source.length)];
    openDetail(pick.id);
  }

  function openDetail(id: number) {
    if (mainRef.current) {
      const key = `${tab}:${watchStatus}`;
      scrollPositionsRef.current[key] = mainRef.current.scrollTop;
    }
    window.history.pushState({ mediaId: id }, "");
    setSelectedId(id);
    requestAnimationFrame(() => {
      if (mainRef.current) mainRef.current.scrollTop = 0;
    });
  }

  function closeDetail(fromPopState = false) {
    if (!fromPopState && window.history.state?.mediaId !== undefined) {
      window.history.back();
      return;
    }
    setSelectedId(null);
    const key = `${tab}:${watchStatus}`;
    const saved = scrollPositionsRef.current[key] ?? 0;
    requestAnimationFrame(() => {
      if (mainRef.current) mainRef.current.scrollTop = saved;
    });
  }

  function switchTab(nextTab: NavTab, nextStatus?: string) {
    if (mainRef.current && selectedId === null) {
      const prevKey = `${tab}:${watchStatus}`;
      scrollPositionsRef.current[prevKey] = mainRef.current.scrollTop;
    }
    if (nextTab !== tab && (nextTab === "movie" || nextTab === "tv")) {
      setDirector("all");
      setGenre("all");
      setYear("all");
      setResolution("all");
    }
    setSelectedId(null);
    setTab(nextTab);
    if (nextStatus !== undefined) {
      setWatchStatus(nextStatus);
    }
    const targetStatus = nextStatus ?? watchStatus;
    const nextKey = `${nextTab}:${targetStatus}`;
    const saved = scrollPositionsRef.current[nextKey] ?? 0;
    requestAnimationFrame(() => {
      if (mainRef.current) mainRef.current.scrollTop = saved;
    });
  }

  // Support Windows Mouse Back button (button 3), Alt+Left, and browser popstate
  useEffect(() => {
    const onPopState = () => {
      if (selectedId !== null) {
        closeDetail(true);
      }
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.altKey && e.key === "ArrowLeft" && selectedId !== null) {
        e.preventDefault();
        closeDetail();
      }
      if (e.key === "Escape" && selectionMode) {
        clearSelection();
      }
    };
    const onMouseUp = (e: MouseEvent) => {
      if (e.button === 3 && selectedId !== null) {
        e.preventDefault();
        closeDetail();
      }
    };
    window.addEventListener("popstate", onPopState);
    window.addEventListener("keydown", onKeyDown);
    window.addEventListener("mouseup", onMouseUp);
    return () => {
      window.removeEventListener("popstate", onPopState);
      window.removeEventListener("keydown", onKeyDown);
      window.removeEventListener("mouseup", onMouseUp);
    };
  }, [selectedId, tab, watchStatus, selectionMode]);

  function openDirectorFilter(dir: string) {
    setSelectedId(null);
    setTab("movie");
    setDirector(dir);
  }

  function openGenreFilter(g: string) {
    setSelectedId(null);
    setTab("movie");
    setGenre(g);
  }

  const appWindow = getCurrentWindow();

  return (
    <div className="flex h-screen flex-col overflow-hidden bg-[hsl(var(--background))] text-[hsl(var(--foreground))]">
      {/* Custom Frameless Window Titlebar */}
      <div
        data-tauri-drag-region
        className="flex h-9 shrink-0 select-none items-center justify-between border-b border-[hsl(var(--border))] bg-[hsl(var(--sidebar))] px-4"
      >
        <div
          data-tauri-drag-region
          className="flex items-center gap-2"
        >
          <img
            src="/full-logo.svg"
            alt="Watchflow"
            draggable={false}
            data-tauri-drag-region
            className="h-4 w-auto select-none"
          />
        </div>

        <div className="flex items-center gap-0.5">
          <button
            onClick={() => appWindow.minimize()}
            title="Minimize"
            className="flex h-7 w-9 items-center justify-center rounded-md text-[hsl(var(--muted-foreground))] hover:bg-[hsl(var(--accent))] hover:text-[hsl(var(--foreground))] cursor-pointer"
          >
            <Minus className="h-3.5 w-3.5" />
          </button>
          <button
            onClick={() => appWindow.toggleMaximize()}
            title="Maximize / Restore"
            className="flex h-7 w-9 items-center justify-center rounded-md text-[hsl(var(--muted-foreground))] hover:bg-[hsl(var(--accent))] hover:text-[hsl(var(--foreground))] cursor-pointer"
          >
            <Square className="h-3 w-3" />
          </button>
          <button
            onClick={() => appWindow.close()}
            title="Close"
            className="flex h-7 w-9 items-center justify-center rounded-md text-[hsl(var(--muted-foreground))] hover:bg-red-500/80 hover:text-white cursor-pointer"
          >
            <X className="h-3.5 w-3.5" />
          </button>
        </div>
      </div>

      <div className="flex flex-1 overflow-hidden">
        {/* Sidebar */}
        <aside className="flex w-64 shrink-0 flex-col border-r border-[hsl(var(--border))] bg-[hsl(var(--sidebar))]">
          {/* Sidebar Quick Search */}
          <div className="border-b border-[hsl(var(--border))] p-3">
            <button
              type="button"
              onClick={() => setCmdOpen(true)}
              className="flex h-9 w-full items-center justify-between rounded-lg border border-[hsl(var(--border))] bg-[hsl(var(--card))] px-3 text-sm text-[hsl(var(--muted-foreground))] transition-colors duration-150 hover:border-white/15 hover:text-[hsl(var(--foreground))] cursor-pointer"
            >
              <span className="flex items-center gap-2.5">
                <Search className="h-4 w-4 shrink-0" strokeWidth={1.5} />
                <span>Search</span>
              </span>
              <span className="flex items-center gap-1">
                <kbd className="flex h-5 items-center justify-center rounded border border-[hsl(var(--border))] bg-[hsl(var(--background))] px-1.5 font-mono text-[10px] text-[hsl(var(--muted-foreground))]">
                  Ctrl
                </kbd>
                <kbd className="flex h-5 min-w-5 items-center justify-center rounded border border-[hsl(var(--border))] bg-[hsl(var(--background))] px-1 font-mono text-[10px] text-[hsl(var(--muted-foreground))]">
                  K
                </kbd>
              </span>
            </button>
          </div>

          <nav className="flex-1 overflow-y-auto px-3 py-4">
            <div className="px-3 pb-2 text-xs text-[hsl(var(--muted-foreground))]">
              Navigation
            </div>
            <div className="space-y-0.5">
              <button
                onClick={() => switchTab("home")}
                className={cn(
                  "flex h-9 w-full items-center gap-2.5 rounded-lg border px-3 text-sm font-medium transition-colors duration-150 cursor-pointer",
                  tab === "home" && selectedId === null
                    ? "border-white/10 bg-gradient-to-b from-[#2b2b2b] to-[#1f1f1f] text-[hsl(var(--foreground))] shadow-[inset_0_1px_0_rgba(255,255,255,0.12)]"
                    : "border-transparent text-[hsl(var(--muted-foreground))] hover:bg-[hsl(var(--accent))]/50 hover:text-[hsl(var(--foreground))]",
                )}
              >
                <HomeIcon className="h-4 w-4 shrink-0" strokeWidth={1.5} />
                <span>Home</span>
              </button>

              {/* Movies & Statuses */}
              <div className="space-y-0.5">
                <button
                  onClick={() => switchTab("movie", "all")}
                  className={cn(
                    "flex h-9 w-full items-center justify-between rounded-lg border px-3 text-sm font-medium transition-colors duration-150 cursor-pointer",
                    tab === "movie" && watchStatus === "all" && selectedId === null
                      ? "border-white/10 bg-gradient-to-b from-[#2b2b2b] to-[#1f1f1f] text-[hsl(var(--foreground))] shadow-[inset_0_1px_0_rgba(255,255,255,0.12)]"
                      : "border-transparent text-[hsl(var(--muted-foreground))] hover:bg-[hsl(var(--accent))]/50 hover:text-[hsl(var(--foreground))]",
                  )}
                >
                  <span className="flex items-center gap-2.5">
                    <Film className="h-4 w-4 shrink-0" strokeWidth={1.5} />
                    <span>Movies</span>
                  </span>
                  <span className="font-mono text-xs text-[hsl(var(--muted-foreground))] tabular-nums">
                    {sidebarCounts.movie.all}
                  </span>
                </button>
                {(
                  [
                    { id: "plan_to_watch", label: "Up Next", Icon: Bookmark, color: "text-amber-400" },
                    { id: "watching", label: "Watching", Icon: Play, color: "text-sky-400" },
                    { id: "watched", label: "Watched", Icon: Eye, color: "text-[#4cc38a]" },
                    { id: "rewatch", label: "To Rewatch", Icon: RotateCcw, color: "text-violet-400" },
                    { id: "unwatched", label: "Unwatched", Icon: CircleDashed, color: "text-[hsl(var(--muted-foreground))]" },
                  ] as const
                ).map(({ id, label, Icon, color }) => (
                  <button
                    key={id}
                    onClick={() => switchTab("movie", id)}
                    className={cn(
                      "flex h-8 w-full items-center justify-between rounded-lg border px-3 text-[13px] font-medium transition-colors duration-150 cursor-pointer",
                      tab === "movie" && watchStatus === id && selectedId === null
                        ? "border-white/10 bg-gradient-to-b from-[#2b2b2b] to-[#1f1f1f] text-[hsl(var(--foreground))] shadow-[inset_0_1px_0_rgba(255,255,255,0.12)]"
                        : "border-transparent text-[hsl(var(--muted-foreground))] hover:bg-[hsl(var(--accent))]/50 hover:text-[hsl(var(--foreground))]",
                    )}
                  >
                    <span className="flex items-center gap-2.5">
                      <Icon className={cn("h-4 w-4 shrink-0", color)} strokeWidth={1.5} />
                      <span>{label}</span>
                    </span>
                    <span className="font-mono text-xs text-[hsl(var(--muted-foreground))] tabular-nums">
                      {sidebarCounts.movie[id]}
                    </span>
                  </button>
                ))}
              </div>

              {/* TV Shows & Statuses */}
              <div className="space-y-0.5 pt-2">
                <button
                  onClick={() => switchTab("tv", "all")}
                  className={cn(
                    "flex h-9 w-full items-center justify-between rounded-lg border px-3 text-sm font-medium transition-colors duration-150 cursor-pointer",
                    tab === "tv" && watchStatus === "all" && selectedId === null
                      ? "border-white/10 bg-gradient-to-b from-[#2b2b2b] to-[#1f1f1f] text-[hsl(var(--foreground))] shadow-[inset_0_1px_0_rgba(255,255,255,0.12)]"
                      : "border-transparent text-[hsl(var(--muted-foreground))] hover:bg-[hsl(var(--accent))]/50 hover:text-[hsl(var(--foreground))]",
                  )}
                >
                  <span className="flex items-center gap-2.5">
                    <Tv className="h-4 w-4 shrink-0" strokeWidth={1.5} />
                    <span>TV Shows</span>
                  </span>
                  <span className="font-mono text-xs text-[hsl(var(--muted-foreground))] tabular-nums">
                    {sidebarCounts.tv.all}
                  </span>
                </button>
                {(
                  [
                    { id: "plan_to_watch", label: "Up Next", Icon: Bookmark, color: "text-amber-400" },
                    { id: "watching", label: "Watching", Icon: Play, color: "text-sky-400" },
                    { id: "watched", label: "Watched", Icon: Eye, color: "text-[#4cc38a]" },
                    { id: "rewatch", label: "To Rewatch", Icon: RotateCcw, color: "text-violet-400" },
                    { id: "unwatched", label: "Unwatched", Icon: CircleDashed, color: "text-[hsl(var(--muted-foreground))]" },
                  ] as const
                ).map(({ id, label, Icon, color }) => (
                  <button
                    key={id}
                    onClick={() => switchTab("tv", id)}
                    className={cn(
                      "flex h-8 w-full items-center justify-between rounded-lg border px-3 text-[13px] font-medium transition-colors duration-150 cursor-pointer",
                      tab === "tv" && watchStatus === id && selectedId === null
                        ? "border-white/10 bg-gradient-to-b from-[#2b2b2b] to-[#1f1f1f] text-[hsl(var(--foreground))] shadow-[inset_0_1px_0_rgba(255,255,255,0.12)]"
                        : "border-transparent text-[hsl(var(--muted-foreground))] hover:bg-[hsl(var(--accent))]/50 hover:text-[hsl(var(--foreground))]",
                    )}
                  >
                    <span className="flex items-center gap-2.5">
                      <Icon className={cn("h-4 w-4 shrink-0", color)} strokeWidth={1.5} />
                      <span>{label}</span>
                    </span>
                    <span className="font-mono text-xs text-[hsl(var(--muted-foreground))] tabular-nums">
                      {sidebarCounts.tv[id]}
                    </span>
                  </button>
                ))}
              </div>

              <div className="pt-2">
                <button
                  onClick={() => switchTab("settings")}
                  className={cn(
                    "flex h-9 w-full items-center gap-2.5 rounded-lg border px-3 text-sm font-medium transition-colors duration-150 cursor-pointer",
                    tab === "settings" && selectedId === null
                      ? "border-white/10 bg-gradient-to-b from-[#2b2b2b] to-[#1f1f1f] text-[hsl(var(--foreground))] shadow-[inset_0_1px_0_rgba(255,255,255,0.12)]"
                      : "border-transparent text-[hsl(var(--muted-foreground))] hover:bg-[hsl(var(--accent))]/50 hover:text-[hsl(var(--foreground))]",
                  )}
                >
                  <Settings className="h-4 w-4 shrink-0" strokeWidth={1.5} />
                  <span>Settings</span>
                </button>
              </div>
            </div>
          </nav>

          {/* Bottom Collection Breakdown */}
          <div className="border-t border-[hsl(var(--border))] px-3 py-4">
            <div className="flex items-center justify-between px-3 pb-2 text-xs text-[hsl(var(--muted-foreground))] tabular-nums">
              <span>Library</span>
              <span className="font-mono">{allItems.length}</span>
            </div>
            <div className="space-y-0.5">
              {(
                [
                  { id: "plan_to_watch", label: "Up Next", Icon: Bookmark, color: "text-amber-400" },
                  { id: "watching", label: "Watching", Icon: Play, color: "text-sky-400" },
                  { id: "watched", label: "Watched", Icon: Eye, color: "text-[#4cc38a]" },
                  { id: "rewatch", label: "To Rewatch", Icon: RotateCcw, color: "text-violet-400" },
                  { id: "unwatched", label: "Unwatched", Icon: CircleDashed, color: "text-[hsl(var(--muted-foreground))]" },
                ] as const
              ).map(({ id, label, Icon, color }) => (
                <button
                  key={id}
                  type="button"
                  onClick={() => switchTab(tab === "tv" ? "tv" : "movie", id)}
                  className="flex h-8 w-full items-center justify-between rounded-lg px-3 text-[13px] font-medium text-[hsl(var(--muted-foreground))] transition-colors duration-150 hover:bg-[hsl(var(--accent))]/50 hover:text-[hsl(var(--foreground))] cursor-pointer"
                >
                  <span className="flex items-center gap-2.5">
                    <Icon className={cn("h-4 w-4 shrink-0", color)} strokeWidth={1.5} />
                    <span>{label}</span>
                  </span>
                  <span className="font-mono text-xs tabular-nums">
                    {sidebarCounts.total[id]}
                  </span>
                </button>
              ))}
            </div>
          </div>
        </aside>

      {/* Main Content */}
      <div className="flex flex-1 flex-col overflow-hidden">
        {/* Top Bar */}
        <header className="flex h-16 shrink-0 items-center justify-between gap-4 border-b border-[hsl(var(--border))] px-6">
          <div className="flex flex-1 items-center gap-3 max-w-xl">
            <div className="relative flex-1">
              <Search className="pointer-events-none absolute left-3 top-2.5 h-4 w-4 text-[hsl(var(--muted-foreground))]" />
              <Input
                value={search}
                onChange={(e) => {
                  setSearch(e.target.value);
                  if (tab === "settings" || tab === "home") {
                    setTab("movie");
                    setSelectedId(null);
                  }
                }}
                placeholder="Filter library"
                className="pl-9"
              />
            </div>
          </div>

          <div className="flex items-center gap-2">
            <Button
              variant="outline"
              onClick={() => setAddFolderOpen(true)}
              title="Scan a specific folder as one Movie or TV Show"
            >
              <FolderPlus className="h-4 w-4" strokeWidth={1.5} />
              Import Title Folder
            </Button>
            {filteredItems.length > 0 && tab !== "settings" && (
              <Button variant="outline" onClick={handleRandomPick}>
                <Shuffle className="h-4 w-4" strokeWidth={1.5} />
                Pick Something
              </Button>
            )}
            <Button
              variant="secondary"
              onClick={() => handleScan()}
              disabled={scanning}
            >
              {scanning ? (
                <Loader2 className="h-4 w-4 animate-spin" strokeWidth={1.5} />
              ) : (
                <RefreshCw className="h-4 w-4" strokeWidth={1.5} />
              )}
              {scanning ? "Scanning" : "Scan"}
            </Button>
            <Button
              variant={aiOpen ? "secondary" : "outline"}
              size="icon"
              onClick={() => setAiOpen((v) => !v)}
              title="AI Companion"
              aria-label="Toggle AI Companion"
            >
              <MessageSquare className="h-4 w-4" strokeWidth={1.5} />
            </Button>
          </div>
        </header>

        {/* Scrollable Body */}
        <main
          ref={mainRef}
          onClick={() => {
            if (selectionMode) clearSelection();
          }}
          className="flex-1 overflow-y-auto p-6"
        >
          {selectedId !== null ? (
            <MediaDetailView
              mediaId={selectedId}
              onBack={() => closeDetail()}
              onFilterByDirector={openDirectorFilter}
              onFilterByGenre={openGenreFilter}
            />
          ) : tab === "settings" ? (
            <SettingsView
              scanTarget={scanTarget}
              onStartScan={handleScan}
              onRematchUnmatched={handleRematchUnmatched}
            />
          ) : tab === "home" ? (
            <div className="space-y-8 pb-12">
              {allItems.length === 0 ? (
                <div className="mx-auto mt-12 max-w-xl rounded-2xl border border-dashed border-[hsl(var(--border))] bg-[hsl(var(--card))] p-8 space-y-6">
                  <div className="text-center space-y-2">
                    <img
                      src="/icon.svg"
                      alt="Watchflow"
                      draggable={false}
                      className="mx-auto h-9 w-auto"
                    />
                    <h2 className="text-xl font-medium">
                      Set up your library
                    </h2>
                    <p className="text-sm text-[hsl(var(--muted-foreground))]">
                      Index your local movies and shows in three steps. Playback opens directly in your system video player.
                    </p>
                  </div>

                  <div className="space-y-3 text-left">
                    <div className="flex items-start justify-between gap-4 rounded-xl border border-[hsl(var(--border))] bg-[hsl(var(--background))] p-4">
                      <div className="flex items-start gap-3">
                        {folders.length > 0 ? (
                          <CheckCircle2 className="mt-0.5 h-5 w-5 shrink-0 text-[#4cc38a]" strokeWidth={1.5} />
                        ) : (
                          <span className="mt-0.5 flex h-5 w-5 shrink-0 items-center justify-center rounded-full border border-[hsl(var(--border))] font-mono text-xs font-medium text-[hsl(var(--muted-foreground))]">
                            1
                          </span>
                        )}
                        <div>
                          <div className="text-sm font-medium">
                            Add Movie or TV Show folders
                          </div>
                          <p className="text-xs text-[hsl(var(--muted-foreground))]">
                            {folders.length > 0
                              ? `${folders.length} folder${folders.length === 1 ? "" : "s"} configured.`
                              : "Point Watchflow to the folders where your local videos live."}
                          </p>
                        </div>
                      </div>
                      <Button
                        size="sm"
                        variant={folders.length > 0 ? "outline" : "default"}
                        onClick={() => setTab("settings")}
                      >
                        {folders.length > 0 ? "Manage" : "Add Folders"}
                      </Button>
                    </div>

                    <div className="flex items-start justify-between gap-4 rounded-xl border border-[hsl(var(--border))] bg-[hsl(var(--background))] p-4">
                      <div className="flex items-start gap-3">
                        {settings?.tmdb_api_key ? (
                          <CheckCircle2 className="mt-0.5 h-5 w-5 shrink-0 text-[#4cc38a]" strokeWidth={1.5} />
                        ) : (
                          <span className="mt-0.5 flex h-5 w-5 shrink-0 items-center justify-center rounded-full border border-[hsl(var(--border))] font-mono text-xs font-medium text-[hsl(var(--muted-foreground))]">
                            2
                          </span>
                        )}
                        <div>
                          <div className="text-sm font-medium">
                            Add a TMDB API key{" "}
                            <span className="text-xs font-normal text-[hsl(var(--muted-foreground))]">
                              (Recommended)
                            </span>
                          </div>
                          <p className="text-xs text-[hsl(var(--muted-foreground))]">
                            Fetches posters, ratings, cast, and summaries.{" "}
                            <button
                              type="button"
                              onClick={() => openUrl("https://www.themoviedb.org/settings/api")}
                              className="text-[hsl(var(--primary))] hover:underline cursor-pointer"
                            >
                              Get a free key at TMDB
                            </button>
                            {" "}(Settings → API → v3 auth).
                          </p>
                        </div>
                      </div>
                      <Button
                        size="sm"
                        variant="outline"
                        onClick={() => setTab("settings")}
                      >
                        {settings?.tmdb_api_key ? "Configured" : "Set Key"}
                      </Button>
                    </div>

                    <div className="flex items-start justify-between gap-4 rounded-xl border border-[hsl(var(--border))] bg-[hsl(var(--background))] p-4">
                      <div className="flex items-start gap-3">
                        <span className="mt-0.5 flex h-5 w-5 shrink-0 items-center justify-center rounded-full border border-[hsl(var(--border))] font-mono text-xs font-medium text-[hsl(var(--muted-foreground))]">
                          3
                        </span>
                        <div>
                          <div className="text-sm font-medium">
                            Scan your library
                          </div>
                          <p className="text-xs text-[hsl(var(--muted-foreground))]">
                            Index your video files and build your Watchflow library.
                          </p>
                        </div>
                      </div>
                      <Button
                        size="sm"
                        disabled={folders.length === 0 || scanning}
                        onClick={() => handleScan()}
                      >
                        {scanning ? (
                          <Loader2 className="h-4 w-4 animate-spin" strokeWidth={1.5} />
                        ) : (
                          <RefreshCw className="h-4 w-4" strokeWidth={1.5} />
                        )}
                        {scanning ? "Scanning" : "Scan Now"}
                      </Button>
                    </div>
                  </div>
                </div>
              ) : (
                <>
                  {continueWatching.length > 0 && (
                    <section className="space-y-3">
                      <h2 className="text-sm font-medium text-[hsl(var(--foreground))]">
                        Continue Watching
                      </h2>
                      <div className={gridClass}>
                        {continueWatching.map((item) => (
                          <MediaCard
                            key={item.id}
                            item={item}
                            onSelect={(i) => openDetail(i.id)}
                            onQuickPlay={handleQuickPlay}
                            onContextMenu={(e, it) =>
                              setContextMenu({ x: e.clientX, y: e.clientY, item: it })
                            }
                            selectionMode={selectionMode}
                            selected={selectedIds.has(item.id)}
                            onToggleSelect={toggleSelectId}
                          />
                        ))}
                      </div>
                    </section>
                  )}

                  {upNextItems.length > 0 && (
                    <section className="space-y-3">
                      <h2 className="text-sm font-medium text-[hsl(var(--foreground))]">
                        Up Next
                      </h2>
                      <div className={gridClass}>
                        {upNextItems.map((item) => (
                          <MediaCard
                            key={item.id}
                            item={item}
                            onSelect={(i) => openDetail(i.id)}
                            onQuickPlay={handleQuickPlay}
                            onContextMenu={(e, it) =>
                              setContextMenu({ x: e.clientX, y: e.clientY, item: it })
                            }
                            selectionMode={selectionMode}
                            selected={selectedIds.has(item.id)}
                            onToggleSelect={toggleSelectId}
                          />
                        ))}
                      </div>
                    </section>
                  )}

                  {rewatchItems.length > 0 && (
                    <section className="space-y-3">
                      <h2 className="text-sm font-medium text-[hsl(var(--foreground))]">
                        To Rewatch
                      </h2>
                      <div className={gridClass}>
                        {rewatchItems.map((item) => (
                          <MediaCard
                            key={item.id}
                            item={item}
                            onSelect={(i) => openDetail(i.id)}
                            onQuickPlay={handleQuickPlay}
                            onContextMenu={(e, it) =>
                              setContextMenu({ x: e.clientX, y: e.clientY, item: it })
                            }
                            selectionMode={selectionMode}
                            selected={selectedIds.has(item.id)}
                            onToggleSelect={toggleSelectId}
                          />
                        ))}
                      </div>
                    </section>
                  )}

                  <section className="space-y-3">
                    <div className="flex items-center justify-between">
                      <h2 className="text-sm font-medium text-[hsl(var(--foreground))]">
                        Recently Added
                      </h2>
                      <Button
                        variant="ghost"
                        size="sm"
                        onClick={() => switchTab("movie", "all")}
                      >
                        Browse All
                      </Button>
                    </div>
                    <div className={gridClass}>
                      {recentlyAdded.map((item) => (
                        <MediaCard
                          key={item.id}
                          item={item}
                          onSelect={(i) => openDetail(i.id)}
                          onQuickPlay={handleQuickPlay}
                          onContextMenu={(e, it) =>
                            setContextMenu({ x: e.clientX, y: e.clientY, item: it })
                          }
                          selectionMode={selectionMode}
                          selected={selectedIds.has(item.id)}
                          onToggleSelect={toggleSelectId}
                        />
                      ))}
                    </div>
                  </section>
                </>
              )}
            </div>
          ) : (
            /* Movies / TV Shows Library View */
            <div className="space-y-5 pb-12">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <h1 className="text-lg font-medium text-[hsl(var(--foreground))]">
                  {tab === "movie" ? "Movies" : "TV Shows"}
                  <span className="ml-2 font-mono text-sm font-normal text-[hsl(var(--muted-foreground))] tabular-nums">
                    {filteredItems.length}
                  </span>
                </h1>

                {/* Filter Bar */}
                <div className="flex flex-wrap items-center gap-2">
                  {/* Card Size Toggle */}
                  <div className="inline-flex h-8 items-center rounded-lg border border-[hsl(var(--border))] bg-[hsl(var(--card))] p-0.5">
                    {(
                      [
                        { id: "small", label: "Small Posters", Icon: Grid3X3 },
                        { id: "medium", label: "Medium Posters", Icon: LayoutGrid },
                        { id: "large", label: "Large Posters", Icon: Grid2X2 },
                      ] as const
                    ).map(({ id, label, Icon }) => (
                      <button
                        key={id}
                        type="button"
                        onClick={() => updateCardSize(id)}
                        title={label}
                        className={cn(
                          "flex h-7 w-7 items-center justify-center rounded-md transition-colors duration-150 cursor-pointer",
                          cardSize === id
                            ? "bg-[hsl(var(--accent))] text-[hsl(var(--foreground))]"
                            : "text-[hsl(var(--muted-foreground))] hover:text-[hsl(var(--foreground))]",
                        )}
                      >
                        <Icon className="h-3.5 w-3.5" />
                      </button>
                    ))}
                  </div>
                  <Button
                    variant="outline"
                    size="sm"
                    onClick={() => setAddFolderOpen(true)}
                  >
                    <FolderPlus className="h-3.5 w-3.5" />
                    Add Title Folder
                  </Button>
                  <Button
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
                  {selectionMode && filteredItems.length > 0 && (
                    <Button
                      variant="outline"
                      size="sm"
                      onClick={(e) => {
                        e.stopPropagation();
                        setSelectedIds(new Set(filteredItems.map((i) => i.id)));
                      }}
                    >
                      Select All
                    </Button>
                  )}
                  <Select
                    size="sm"
                    value={genre}
                    onChange={(e) => setGenre(e.target.value)}
                  >
                    <option value="all">All Genres</option>
                    {filterOptions?.genres.map((g) => (
                      <option key={g} value={g}>
                        {g}
                      </option>
                    ))}
                  </Select>

                  <YearDecadePicker
                    value={year}
                    onChange={setYear}
                    availableYears={filterOptions.years}
                  />

                  <Select
                    size="sm"
                    value={director}
                    onChange={(e) => setDirector(e.target.value)}
                  >
                    <option value="all">All Directors</option>
                    {filterOptions?.directors.map((d) => (
                      <option key={d} value={d}>
                        {d}
                      </option>
                    ))}
                  </Select>

                  <Select
                    size="sm"
                    value={watchStatus}
                    onChange={(e) => setWatchStatus(e.target.value)}
                  >
                    <option value="all">Any Status</option>
                    <option value="unwatched">Unwatched</option>
                    <option value="plan_to_watch">Up Next</option>
                    <option value="watching">Watching</option>
                    <option value="watched">Watched</option>
                    <option value="rewatch">To Rewatch</option>
                  </Select>

                  <Select
                    size="sm"
                    value={resolution}
                    onChange={(e) => setResolution(e.target.value)}
                  >
                    <option value="all">Any Quality</option>
                    {filterOptions?.resolutions.map((r) => (
                      <option key={r} value={r}>
                        {r}
                      </option>
                    ))}
                  </Select>

                  <Select
                    size="sm"
                    value={sortBy}
                    onChange={(e) => setSortBy(e.target.value)}
                  >
                    <option value="added_desc">Recently Added</option>
                    <option value="year_desc">Release Year</option>
                    <option value="rating_desc">TMDB Rating</option>
                    <option value="title_asc">Title (A–Z)</option>
                    <option value="last_watched_desc">Last Watched</option>
                  </Select>

                  {hasActiveFilters && (
                    <Button variant="ghost" size="sm" onClick={clearFilters}>
                      <X className="h-3.5 w-3.5" />
                      Clear
                    </Button>
                  )}
                </div>
              </div>

              {isLoading ? (
                <div className="py-16 text-center text-sm text-[hsl(var(--muted-foreground))]">
                  Loading library
                </div>
              ) : filteredItems.length === 0 ? (
                <div className="rounded-2xl border border-dashed border-[hsl(var(--border))] py-16 text-center text-sm text-[hsl(var(--muted-foreground))]">
                  No items match your current filters
                </div>
              ) : (
                <div className={gridClass}>
                  {filteredItems.map((item: MediaItem) => (
                    <MediaCard
                      key={item.id}
                      item={item}
                      onSelect={(i) => openDetail(i.id)}
                      onQuickPlay={handleQuickPlay}
                      onContextMenu={(e, it) =>
                        setContextMenu({ x: e.clientX, y: e.clientY, item: it })
                      }
                      selectionMode={selectionMode}
                      selected={selectedIds.has(item.id)}
                      onToggleSelect={toggleSelectId}
                    />
                  ))}
                </div>
              )}
            </div>
          )}
        </main>
      </div>

      <AiAdvisorSidebar
        open={aiOpen}
        onClose={() => setAiOpen(false)}
        allItems={allItems}
        onSelectMedia={(id) => openDetail(id)}
        onPlayFile={handleQuickPlay}
        onOpenSettings={() => switchTab("settings")}
      />
      </div>

      <CommandSearch
        open={cmdOpen}
        onOpenChange={setCmdOpen}
        items={allItems}
        onSelect={(item) => openDetail(item.id)}
      />

      {/* Right-click Context Menu */}
      {contextMenu && (
        <MediaContextMenu
          x={contextMenu.x}
          y={contextMenu.y}
          item={contextMenu.item}
          selected={selectedIds.has(contextMenu.item.id)}
          onClose={() => setContextMenu(null)}
          onPlay={handleQuickPlay}
          onFixMatch={(it) => setFixMatchItem(it)}
          onChangePoster={(it) => setChangePosterItem(it)}
          onRematchAuto={(it) => handleRematchItems([it.id])}
          onSetStatus={async (it, status) => {
            await api.setWatchStatus(it.id, status);
            await refreshAllLists();
          }}
          onOpenExplorer={(path) => api.openInExplorer(path)}
          onApplyFolderPoster={async (it) => {
            const count = await api.applyFolderPosters([it.id]);
            setScanProgress({
              stage: "done",
              message:
                count > 0
                  ? `Folder icon updated for ${it.title}`
                  : `Skipped ${it.title} (no dedicated folder)`,
              current: 1,
              total: 1,
            });
            setTimeout(() => setScanProgress(null), 3500);
          }}
          onResetFolderPoster={async (it) => {
            await api.resetFolderPosters([it.id]);
            setScanProgress({
              stage: "done",
              message: `Reset folder icon for ${it.title}`,
              current: 1,
              total: 1,
            });
            setTimeout(() => setScanProgress(null), 3500);
          }}
          onToggleSelect={toggleSelectId}
          onRemoveFromLibrary={(it) => handleRemoveFromLibrary([it.id])}
        />
      )}

      {/* Fix Match Modal (opened from Context Menu) */}
      {fixMatchItem && (
        <FixMatchDialog
          open={true}
          onOpenChange={(open) => {
            if (!open) setFixMatchItem(null);
          }}
          mediaId={fixMatchItem.id}
          initialTitle={fixMatchItem.title}
          initialType={fixMatchItem.media_type}
          initialYear={fixMatchItem.year}
          onMatched={refreshAllLists}
        />
      )}

      {/* Import Specific Folder as Movie / TV Show */}
      <AddTitleFolderDialog
        open={addFolderOpen}
        onOpenChange={setAddFolderOpen}
        defaultType={tab === "tv" ? "tv" : "movie"}
        onImported={async (newId) => {
          await refreshAllLists();
          openDetail(newId);
        }}
      />

      {/* Change Poster Modal (opened from Context Menu) */}
      {changePosterItem && (
        <ChangePosterDialog
          item={changePosterItem}
          open={true}
          onOpenChange={(open) => {
            if (!open) setChangePosterItem(null);
          }}
          onUpdated={async () => {
            await refreshAllLists();
            await queryClient.invalidateQueries({
              queryKey: ["media-detail", changePosterItem.id],
            });
          }}
        />
      )}

      {/* Floating Multi-Action Bar */}
      {selectedIds.size > 0 && (
        <div
          onClick={(e) => e.stopPropagation()}
          className="fixed bottom-5 left-1/2 z-40 flex -translate-x-1/2 flex-wrap items-center gap-2 rounded-2xl border border-[hsl(var(--border))] bg-[hsl(var(--card))] px-4 py-2.5 shadow-[0_12px_32px_rgba(0,0,0,0.5)]"
        >
          <span className="mr-1 font-mono text-xs font-medium text-[hsl(var(--primary))] tabular-nums">
            {selectedIds.size} selected
          </span>
          <Button
            size="sm"
            variant="ghost"
            onClick={() => {
              const source = tab === "movie" || tab === "tv" ? filteredItems : allItems;
              setSelectedIds(new Set(source.map((i) => i.id)));
            }}
          >
            Select All
          </Button>
          <Button
            size="sm"
            variant="secondary"
            disabled={scanning}
            onClick={() => handleRematchItems(Array.from(selectedIds))}
          >
            <RefreshCw className="h-3.5 w-3.5" />
            Re-match
          </Button>
          <Button
            size="sm"
            variant="outline"
            onClick={async () => {
              const ids = Array.from(selectedIds);
              const count = await api.applyFolderPosters(ids);
              setScanProgress({
                stage: "done",
                message: `Updated folder icons for ${count} of ${ids.length} item(s)`,
                current: count,
                total: ids.length,
              });
              setTimeout(() => setScanProgress(null), 3500);
            }}
          >
            <FolderCheck className="h-3.5 w-3.5 text-[hsl(var(--primary))]" strokeWidth={1.5} />
            Folder Posters
          </Button>
          <Select
            size="sm"
            direction="up"
            value="placeholder"
            onChange={(e) => {
              const val = e.target.value;
              if (val !== "placeholder") {
                handleBulkWatchStatus(
                  val as
                    | "unwatched"
                    | "plan_to_watch"
                    | "watching"
                    | "watched"
                    | "rewatch",
                );
              }
            }}
          >
            <option value="placeholder">Set Status</option>
            <option value="plan_to_watch">Up Next</option>
            <option value="watching">Watching</option>
            <option value="watched">Watched</option>
            <option value="rewatch">To Rewatch</option>
            <option value="unwatched">Unwatched</option>
          </Select>
          <Button
            size="sm"
            variant="destructive"
            onClick={() => handleRemoveFromLibrary(Array.from(selectedIds))}
          >
            <Trash2 className="h-3.5 w-3.5" />
            Remove
          </Button>
          <Button size="sm" variant="ghost" onClick={clearSelection}>
            <X className="h-3.5 w-3.5" />
          </Button>
        </div>
      )}

      {/* Persistent Scan Progress Toast */}
      {scanProgress && (
        <div className="fixed bottom-5 right-5 z-50 w-80 rounded-2xl border border-[hsl(var(--border))] bg-[hsl(var(--card))] p-4 shadow-[0_12px_32px_rgba(0,0,0,0.5)]">
          <div className="flex items-start justify-between gap-2">
            <div className="flex items-center gap-2 text-xs font-medium">
              {scanProgress.stage === "done" ? (
                <span className="h-2 w-2 rounded-full bg-[#4cc38a]" />
              ) : scanProgress.stage === "error" ? (
                <span className="h-2 w-2 rounded-full bg-[#e5484d]" />
              ) : (
                <Loader2 className="h-3.5 w-3.5 animate-spin text-[hsl(var(--primary))]" />
              )}
              <span>
                {scanProgress.stage === "scanning"
                  ? "Scanning Folders"
                  : scanProgress.stage === "matching"
                    ? "Matching TMDB Metadata"
                    : scanProgress.stage === "done"
                      ? "Scan Complete"
                      : "Scan Notice"}
              </span>
            </div>
            {scanProgress.stage === "scanning" ||
            scanProgress.stage === "matching" ? (
              <button
                onClick={() => api.cancelScan()}
                className="shrink-0 rounded border border-red-500/40 bg-red-500/10 px-2 py-0.5 text-[11px] font-medium text-red-400 hover:bg-red-500/20 cursor-pointer"
              >
                Cancel
              </button>
            ) : (
              <button
                onClick={() => setScanProgress(null)}
                className="rounded p-0.5 text-[hsl(var(--muted-foreground))] hover:bg-[hsl(var(--accent))] hover:text-[hsl(var(--foreground))] cursor-pointer"
              >
                <X className="h-3.5 w-3.5" />
              </button>
            )}
          </div>

          <p className="mt-1.5 truncate text-xs text-[hsl(var(--muted-foreground))]">
            {scanProgress.message}
          </p>

          {scanProgress.stage === "matching" && scanProgress.total > 0 && (
            <div className="mt-2.5 h-1.5 w-full overflow-hidden rounded-full bg-[hsl(var(--secondary))]">
              <div
                className="h-full rounded-full bg-[hsl(var(--primary))] transition-[width] duration-300 ease-[cubic-bezier(0.22,1,0.36,1)]"
                style={{
                  width: `${Math.min(
                    100,
                    Math.round((scanProgress.current / scanProgress.total) * 100),
                  )}%`,
                }}
              />
            </div>
          )}
        </div>
      )}
    </div>
  );
}

export default App;
