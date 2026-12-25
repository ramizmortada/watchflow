import {
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { listen } from "@tauri-apps/api/event";
import { open as openDialog } from "@tauri-apps/plugin-dialog";
import { Download, Film, Loader2, X } from "lucide-react";
import { api, localImageUrl } from "@/lib/api";
import { buildDiscoverDetailTarget } from "@/app/discoverTitleActions";
import { openInPlayer } from "@/lib/playback";
import { useStreamSession, withStreamTimeout } from "@/lib/useStreamSession";
import type { MediaItem, MetaCandidate, TorrentItem } from "@/types";
import { FixMatchDialog } from "@/components/FixMatchDialog";
import { Button } from "@/components/ui/button";
import { PaginationBar } from "@/components/ui/pagination-bar";
import { Toast, useToast } from "@/components/ui/toast";
import { DownloadsErrorBoundary } from "./downloads/DownloadsErrorBoundary";
import {
  autoScannedCompletedHashes,
  inProgressHashes,
  seasonEpisodeFromName,
  torrentTitleKey,
  type DownloadsViewProps,
} from "./downloads/downloadsViewHelpers";
import { isPausedState } from "./downloads/torrentState";
import { useDownloadsOverlay } from "./downloads/useDownloadsOverlay";
import { DOWNLOADS_PAGE_SIZE, paginateDownloads, selectDownloads } from "./downloads/downloadsSelector";
import { useDownloadsFilters } from "./downloads/useDownloadsFilters";
import { useDownloadsTableColumns } from "./downloads/useDownloadsTableColumns";
import DownloadsSelectionBar from "./downloads/DownloadsSelectionBar";
import DownloadsToolbar from "./downloads/DownloadsToolbar";
import DownloadsTable from "./downloads/DownloadsTable";
import DownloadsGrid from "./downloads/DownloadsGrid";
import {
  AddMagnetDialog,
  DeleteTorrentDialog,
  FixNonMediaDialog,
  SetLocationDialog,
} from "./downloads/DownloadsDialogs";
import {
  DownloadsContextMenu,
  DownloadsColumnMenu,
} from "./downloads/DownloadsMenus";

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
  const {
    stateFilter,
    setStateFilter,
    mediaTypeFilter,
    setMediaTypeFilter,
    selectedGenres,
    setSelectedGenres,
    selectedYear,
    setSelectedYear,
    sortBy,
    setSortBy,
    tableSort,
    setTableSort,
    tableColumns,
    setTableColumns,
    hiddenTableColumns,
    setHiddenTableColumns,
  } = useDownloadsFilters({ typeFilter });
  const {
    colMenuPos,
    setColMenuPos,
    visibleTableColumns,
    toggleTableColumnVisibility,
    dragCol,
    dragOverCol,
    suppressSortClickRef,
    startColumnPointerDrag,
    toggleTableSort,
  } = useDownloadsTableColumns({
    tableSort,
    setTableSort,
    tableColumns,
    setTableColumns,
    hiddenTableColumns,
    setHiddenTableColumns,
  });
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

  const [actionError, setActionError] = useState<string | null>(null);
  const { toast, showToast, setToast, dismissToast } = useToast(3500);
  const [startingStreamHash, setStartingStreamHash] = useState<string | null>(null);
  const [togglingTorrents, setTogglingTorrents] = useState<
    Record<string, "pausing" | "resuming">
  >({});
  const [bulkBusy, setBulkBusy] = useState(false);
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
      onOpenDiscoverDetail(
        buildDiscoverDetailTarget({
          tmdbId: item.tmdb_id,
          mediaType: item.media_type,
          title: item.title,
          year: item.year,
          posterSrc: localImageUrl(item.poster_local_path) ?? null,
          overview: null,
          director: item.director,
          genres: item.genres,
          runtime: item.runtime,
          inLibraryId: libItem?.id ?? item.media_item_id,
        }),
      );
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
    queryFn: () =>
      api.listMedia({ sort_by: "added_desc", include_untracked: true }),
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

  // Fix match dialog
  const [fixTarget, setFixTarget] = useState<TorrentItem | null>(null);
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

  const overlay = useDownloadsOverlay({
    torrents,
    refetchTorrents,
    queryClient,
    setActionError,
    setToast,
    streamSession,
    clearStream,
    fixTargetOpen: !!fixTarget,
  });
  const {
    selectionMode,
    setSelectionMode,
    selectedHashes,
    clearSelection,
    deselectAll,
    pruneSelection,
    toggleSelectHash,
    removeOne,
    removeTargets,
    removeSelected,
    relocateTargets,
    relocateSelected,
    deleteDialog,
    locationDialog,
  } = overlay;
  const activeDeleteTargets = deleteDialog.activeDeleteTargets;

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

  async function handleBulkResume() {
    const targets = paginatedTorrents.filter((t) => selectedHashes.has(t.hash));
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
    const targets = paginatedTorrents.filter((t) => selectedHashes.has(t.hash));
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
    setFixTitle(item.title);
    setFixNonMediaType(
      item.media_type === "game"
        ? "game"
        : item.media_type === "program"
          ? "program"
          : "other",
    );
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
      throw err;
    } finally {
      setFixClearing(false);
    }
  }

  /**
   * Applies a TMDB match from the shared Fix Match dialog to this download.
   * The backend updates the saved torrent match and any linked library row.
   */
  async function applyDownloadFix(candidate: MetaCandidate) {
    if (!fixTarget) return;
    if (candidate.tmdb_id == null) {
      throw new Error(
        "This result has no TMDB ID. Pick a TMDB result instead.",
      );
    }
    const item = fixTarget;
    await api.qbtFixMatch(item.hash, candidate.tmdb_id, candidate.media_type);
    await refetchTorrents();
    queryClient.invalidateQueries({ queryKey: ["media-list"] });
    queryClient.invalidateQueries({ queryKey: ["media-detail"] });
    queryClient.invalidateQueries({ queryKey: ["filter-options"] });
    showToast(`Matched "${item.title || item.name}"`);
    return libraryItemForTorrent(item)?.id;
  }

  const {
    statusCounts,
    genreOptions,
    availableYears,
    sortedTorrents,
    hasActiveFilters,
  } = selectDownloads(
    torrents,
    { mediaTypeFilter, stateFilter, selectedGenres, selectedYear, searchText },
    { sortBy, tableSort, viewMode },
  );

  function clearFilters() {
    setStateFilter("all");
    setMediaTypeFilter("everything");
    onTypeFilterChange?.("everything");
    setSelectedGenres([]);
    setSelectedYear("all");
    onSearchChange?.("");
  }

  const [page, setPage] = useState(1);
  const pageSize = DOWNLOADS_PAGE_SIZE;
  useEffect(() => {
    setPage(1);
  }, [searchText, stateFilter, mediaTypeFilter, selectedGenres, selectedYear, sortBy, tableSort]);
  const { totalPages, safePage, items: paginatedTorrents } = paginateDownloads(sortedTorrents, page);

  // Selection only refers to the current page: Select All and bulk actions
  // never include rows on other pages.
  useEffect(() => {
    if (selectionMode) pruneSelection(paginatedTorrents.map((t) => t.hash));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sortedTorrents, page, selectionMode]);

  const ctxSelected =
    ctxMenu !== null && selectionMode && selectedHashes.has(ctxMenu.item.hash);
  const ctxBulk = ctxSelected && ctxMenu !== null && selectedHashes.size > 1;
  const ctxTargets = ctxMenu
    ? ctxBulk
      ? paginatedTorrents.filter((t) => selectedHashes.has(t.hash))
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
        <DownloadsSelectionBar
          allVisibleSelected={overlay.allVisibleSelected(paginatedTorrents)}
          canSelectAll={paginatedTorrents.length > 0}
          bulkBusy={bulkBusy}
          selectedHashes={selectedHashes}
          actions={{
            clearSelection,
            deselectAll,
            selectAll: () => overlay.selectAllVisible(paginatedTorrents),
            bulkResume: handleBulkResume,
            bulkPause: handleBulkPause,
            recheck: handleRecheck,
            relocate: relocateSelected,
            remove: removeSelected,
          }}
        />
      )}

      {actionError && (
        <div className="rounded-xl border border-red-500/30 bg-red-500/10 px-4 py-2.5 text-xs text-red-300">
          {actionError}
        </div>
      )}

      <div className="space-y-4">
          {/* Toolbar */}
          <DownloadsToolbar
            appSettings={appSettings}
            availableYears={availableYears}
            clearSelection={clearSelection}
            engineLabel={engineLabel}
            genreOptions={genreOptions}
            isQbt={isQbt}
            onOpenSettings={onOpenSettings}
            onSearchChange={onSearchChange}
            openMagnetDialog={openMagnetDialog}
            queryClient={queryClient}
            refetchTorrents={refetchTorrents}
            rematching={rematching}
            searchText={searchText}
            selectedGenres={selectedGenres}
            selectedYear={selectedYear}
            selectionMode={selectionMode}
            setActionError={setActionError}
            setRematching={setRematching}
            setSelectedGenres={setSelectedGenres}
            setSelectedYear={setSelectedYear}
            setSelectionMode={setSelectionMode}
            setSortBy={setSortBy}
            setStateFilter={setStateFilter}
            showToast={showToast}
            sortBy={sortBy}
            stateFilter={stateFilter}
            statusCounts={statusCounts}
            torrentsFetching={torrentsFetching}
            updateViewMode={updateViewMode}
            viewMode={viewMode}
          />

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
            <DownloadsTable
              dragCol={dragCol}
              dragOverCol={dragOverCol}
              handlePauseResume={handlePauseResume}
              handleRecheck={handleRecheck}
              openTorrentTitlePage={openTorrentTitlePage}
              paginatedTorrents={paginatedTorrents}
              removeTorrent={removeOne}
              selectedHashes={selectedHashes}
              selectionMode={selectionMode}
              setColMenuPos={setColMenuPos}
              setCtxMenu={setCtxMenu}
              startColumnPointerDrag={startColumnPointerDrag}
              suppressSortClickRef={suppressSortClickRef}
              tableSort={tableSort}
              toggleSelectHash={toggleSelectHash}
              toggleTableSort={toggleTableSort}
              visibleTableColumns={visibleTableColumns}
            />
          ) : (
            <DownloadsGrid
              handleCancelStreamFor={handleCancelStreamFor}
              handlePauseResume={handlePauseResume}
              handleStreamCard={handleStreamCard}
              libraryItemForTorrent={libraryItemForTorrent}
              onOpenDirector={onOpenDirector}
              onOpenDiscoverDetail={onOpenDiscoverDetail}
              onOpenMedia={onOpenMedia}
              openFixMatch={openFixMatch}
              openTorrentTitlePage={openTorrentTitlePage}
              paginatedTorrents={paginatedTorrents}
              removeTorrent={removeOne}
              reopenLaunchedStream={reopenLaunchedStream}
              selectedGenres={selectedGenres}
              selectedHashes={selectedHashes}
              selectionMode={selectionMode}
              setCtxMenu={setCtxMenu}
              setSelectedGenres={setSelectedGenres}
              setSelectedYear={setSelectedYear}
              startingStreamHash={startingStreamHash}
              streamLaunchedHash={streamLaunchedHash}
              streamSession={streamSession}
              streamStatus={streamStatus}
              toggleSelectHash={toggleSelectHash}
              togglingTorrents={togglingTorrents}
            />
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
      <AddMagnetDialog
        addingMagnet={addingMagnet}
        folderForTorrentType={folderForTorrentType}
        folders={folders}
        handleAddMagnetSubmit={handleAddMagnetSubmit}
        handleBrowseMagnetPath={handleBrowseMagnetPath}
        isQbt={isQbt}
        magnetInput={magnetInput}
        magnetOpen={magnetOpen}
        magnetSavePath={magnetSavePath}
        magnetType={magnetType}
        setMagnetInput={setMagnetInput}
        setMagnetOpen={setMagnetOpen}
        setMagnetSavePath={setMagnetSavePath}
        setMagnetType={setMagnetType}
      />

      {/* Delete Torrent Dialog (Single or Bulk) */}
      <DeleteTorrentDialog
        activeDeleteTargets={activeDeleteTargets}
        anyDeleteInLibrary={deleteDialog.anyDeleteInLibrary}
        closeDeleteDialog={deleteDialog.closeDeleteDialog}
        deleteDialogOpen={deleteDialog.deleteDialogOpen}
        deleteOptions={{
          removeFromQbt: deleteDialog.removeFromQbt,
          removeFromLibrary: deleteDialog.removeFromLibrary,
          deleteFiles: deleteDialog.deleteFiles,
          onRemoveFromQbtChange: deleteDialog.setRemoveFromQbt,
          onRemoveFromLibraryChange: deleteDialog.setRemoveFromLibrary,
          onDeleteFilesChange: deleteDialog.setDeleteFiles,
          onSelectAll: deleteDialog.selectAllDeleteOptions,
        }}
        deleteTitleCount={deleteTitleCount}
        deleting={deleteDialog.deleting}
        engineLabel={engineLabel}
        handleConfirmDelete={deleteDialog.handleConfirmDelete}
      />

      {/* Media Fix Match Dialog (shared with library/detail pages) */}
      {fixTarget?.is_media && (
        <FixMatchDialog
          open={true}
          onOpenChange={(open) => {
            if (!open && !fixClearing) setFixTarget(null);
          }}
          mediaId={libraryItemForTorrent(fixTarget)?.id ?? null}
          initialTitle={fixTarget.title || fixTarget.name}
          initialType={fixTarget.media_type === "tv" ? "tv" : "movie"}
          initialYear={fixTarget.year}
          isCustomTitle
          applyCandidate={applyDownloadFix}
          onClearMatch={clearFixMatch}
          clearing={fixClearing}
          onMatched={() => setFixTarget(null)}
        />
      )}

      {/* Non-media Fix Match Dialog */}
      {fixTarget && !fixTarget.is_media && (
        <FixNonMediaDialog
          applyNonMediaFix={applyNonMediaFix}
          clearFixMatch={clearFixMatch}
          fixClearing={fixClearing}
          fixNonMediaType={fixNonMediaType}
          fixTarget={fixTarget}
          fixTitle={fixTitle}
          setFixNonMediaType={setFixNonMediaType}
          setFixTarget={setFixTarget}
          setFixTitle={setFixTitle}
        />
      )}

      {/* Card Right-Click Context Menu */}
      {ctxMenu && (
        <DownloadsContextMenu
          ctxBulk={ctxBulk}
          ctxCanOpenTitle={ctxCanOpenTitle}
          ctxMenu={ctxMenu}
          ctxMenuPos={ctxMenuPos}
          ctxMenuRef={ctxMenuRef}
          ctxOtherVersions={ctxOtherVersions}
          ctxSelected={ctxSelected}
          ctxTargets={ctxTargets}
          handleBulkPause={handleBulkPause}
          handleBulkResume={handleBulkResume}
          handlePauseResume={handlePauseResume}
          handleRecheck={handleRecheck}
          handleSetTorrentType={handleSetTorrentType}
          handleStreamCard={handleStreamCard}
          openFixMatch={openFixMatch}
          openTorrentTitlePage={openTorrentTitlePage}
          overlayActions={{ removeTargets, relocateTargets }}
          setCtxMenu={setCtxMenu}
          setToast={setToast}
          streamSession={streamSession}
          streamStatus={streamStatus}
          toggleSelectHash={toggleSelectHash}
        />
      )}

      {colMenuPos && (
        <DownloadsColumnMenu
          colMenuPos={colMenuPos}
          hiddenTableColumns={hiddenTableColumns}
          setColMenuPos={setColMenuPos}
          setHiddenTableColumns={setHiddenTableColumns}
          setTableColumns={setTableColumns}
          toggleTableColumnVisibility={toggleTableColumnVisibility}
        />
      )}

      <SetLocationDialog
        busy={locationDialog.busy}
        input={locationDialog.input}
        moveFiles={locationDialog.moveFiles}
        targets={locationDialog.targets}
        onCancel={locationDialog.close}
        onConfirm={locationDialog.confirm}
        onInputChange={locationDialog.setInput}
        onMoveFilesChange={locationDialog.setMoveFiles}
      />
    </div>
  );
}
