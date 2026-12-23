import {
  Suspense,
  lazy,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { listen } from "@tauri-apps/api/event";
import { getVersion } from "@tauri-apps/api/app";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { check, type Update } from "@tauri-apps/plugin-updater";
import { api } from "@/lib/api";
import {
  openInPlayer,
  type PlaybackMeta,
  type QuickPlayContext,
} from "@/lib/playback";
import {
  isItemUntracked,
  isPlannedItem,
  isRevisitItem,
  matchesStatusFilter,
} from "@/lib/mediaStatus";
import { TIER_CONFIG } from "@/lib/tiers";
import { scoreFields } from "@/lib/fuzzy";
import { mediaFuzzyFields } from "@/lib/search";
import {
  getGitHubDownloadStats,
  type GitHubDownloadStats,
} from "@/lib/github";
import type {
  DiscoverDetailTarget,
  DiscoverItem,
  ListMediaInput,
  MediaItem,
  MediaQuery,
  ScanProgress,
  ScanResult,
  Tier,
  TrackStatus,
} from "@/types";
import { ToastHost, showAppToast } from "@/components/ui/toast";
import { collectVisibleAvailabilityTargets } from "@/lib/visibleAvailability";
import { runPageAvailabilityRecheck } from "@/lib/useTitleAvailability";
import { isKeyCaptureActive } from "@/lib/ui/keyCapture";
import type { StorageFilter } from "@/components/ui/storage-filter-select";
import { MediaGridSkeleton, SettingsSkeleton } from "@/components/ui/skeleton";
import {
  sortMediaItems,
  type SortDirection,
  type SortField,
} from "@/components/MediaTable";
const MediaDetailView = lazy(() =>
  import("@/components/MediaDetailView").then((m) => ({ default: m.MediaDetailView })),
);
import type { EpisodeDownloadTarget } from "@/components/MediaDetailView";
const SettingsView = lazy(() =>
  import("@/components/SettingsView").then((m) => ({ default: m.SettingsView })),
);
const CommandSearch = lazy(() =>
  import("@/components/CommandSearch").then((m) => ({ default: m.CommandSearch })),
);
import { ListsView } from "@/components/ListsView";
import { ListDetailView } from "@/components/ListDetailView";
import { StatsView } from "@/components/StatsView";
const EntryComposerDialog = lazy(() =>
  import("@/components/EntryComposerDialog").then((m) => ({ default: m.EntryComposerDialog })),
);
const AiAdvisorSidebar = lazy(() =>
  import("@/components/AiAdvisorSidebar").then((m) => ({ default: m.AiAdvisorSidebar })),
);
const DownloadsView = lazy(() =>
  import("@/components/DownloadsView").then((m) => ({ default: m.DownloadsView })),
);
const DiscoverView = lazy(() =>
  import("@/components/DiscoverView").then((m) => ({ default: m.DiscoverView })),
);
const DirectorView = lazy(() =>
  import("@/components/DirectorView").then((m) => ({ default: m.DirectorView })),
);
const DirectorsView = lazy(() =>
  import("@/components/DirectorsView").then((m) => ({ default: m.DirectorsView })),
);
const WantToDownloadView = lazy(() =>
  import("@/components/WantToDownloadView").then((m) => ({ default: m.WantToDownloadView })),
);
const DiaryView = lazy(() =>
  import("@/components/DiaryView").then((m) => ({ default: m.DiaryView })),
);
const EntriesView = lazy(() =>
  import("@/components/EntriesView").then((m) => ({ default: m.EntriesView })),
);
import type { EntryComposerTarget } from "@/components/EntryComposerDialog";
import { cn } from "@/lib/utils";
import PlayerWindow from "@/components/player/PlayerWindow";
import PlayerChromeOverlay from "@/components/player/PlayerChromeOverlay";
import {
  TMDB_COUNTRY_OPTIONS,
  TMDB_LANGUAGE_OPTIONS,
  countryLabel,
  languageLabel,
} from "@/lib/tmdbFacets";
import { AppTitleBar } from "@/app/AppTitleBar";
import { AppSidebar } from "@/app/AppSidebar";
import { AppTopBar } from "@/app/AppTopBar";
import { HomePage } from "@/app/HomePage";
import { LibraryPage } from "@/app/LibraryPage";
import { AppContextMenu } from "@/app/AppContextMenu";
import {
  AppDialogs,
  AddToListPrompt,
  UpdateAvailableDialog,
  DeleteDiskDialog,
} from "@/app/AppDialogs";
import { FloatingActionBar } from "@/app/FloatingActionBar";
import { ScanProgressToast } from "@/app/ScanProgressToast";
import {
  FILTERS_STORAGE_KEY,
  LAST_PAGE_KEY,
  loadDownloadsTypeFilter,
  loadLastPage,
  loadSavedFilters,
  type DownloadsTypeFilter,
  type MediaTypeFilter,
  type NavEntry,
  type NavTab,
  type SavedFilters,
  type ViewMode,
} from "@/app/appHelpers";

export function App() {
  const queryClient = useQueryClient();
  const initialFilters = useMemo(() => loadSavedFilters(), []);
  const initialPage = useMemo(() => loadLastPage(initialFilters.tab), [initialFilters.tab]);

  const [tab, setTab] = useState<NavTab>(initialPage.tab);
  const [mediaTypeFilter, setMediaTypeFilter] = useState<MediaTypeFilter>(
    initialFilters.mediaTypeFilter,
  );
  // The sidebar Movies / Shows entries open the plain library page for that
  // type without touching the header media-type filter.
  const [libraryType, setLibraryType] = useState<MediaTypeFilter>(
    initialFilters.libraryType,
  );
  const [selectedId, setSelectedId] = useState<number | null>(initialPage.selectedId);
  const [targetLogId, setTargetLogId] = useState<number | null>(null);
  const [discoverDetailTarget, setDiscoverDetailTarget] =
    useState<DiscoverDetailTarget | null>(initialPage.discoverDetailTarget);
  const [directorTarget, setDirectorTarget] = useState<string | null>(initialPage.directorTarget);
  const [navHistory, setNavHistory] = useState<NavEntry[]>(() => {
    if (
      initialPage.selectedId !== null ||
      initialPage.discoverDetailTarget !== null ||
      initialPage.directorTarget !== null
    ) {
      return [
        {
          tab: initialPage.tab,
          selectedId: null,
          discoverDetailTarget: null,
          directorTarget: null,
          scrollTop: 0,
        },
        initialPage,
      ];
    }
    return [initialPage];
  });
  const [navIndex, setNavIndex] = useState(() =>
    initialPage.selectedId !== null ||
    initialPage.discoverDetailTarget !== null ||
    initialPage.directorTarget !== null
      ? 1
      : 0,
  );
  const [notifOpen, setNotifOpen] = useState(false);
  const [checkingNotifications, setCheckingNotifications] = useState(false);
  const notifRef = useRef<HTMLDivElement>(null);
  const [profileMenuOpen, setProfileMenuOpen] = useState(false);
  const [addProfileOpen, setAddProfileOpen] = useState(false);
  const [onboardingOpen, setOnboardingOpen] = useState(false);
  const [switchingProfile, setSwitchingProfile] = useState(false);
  const profileMenuRef = useRef<HTMLDivElement>(null);
  const mainRef = useRef<HTMLElement>(null);
  const scrollPositionsRef = useRef<Record<string, number>>({});
  type SettingsFocusSection = "torrents" | "yts" | "controls";
  const [settingsSection, setSettingsSection] = useState<SettingsFocusSection | null>(null);
  const [selectedListId, setSelectedListId] = useState<number | null>(null);
  const { data: customListsForHeader = [] } = useQuery({
    queryKey: ["custom-lists"],
    queryFn: () => api.listCustomLists(),
    enabled: tab === "lists",
  });
  const activeListSummary = useMemo(
    () =>
      selectedListId !== null
        ? customListsForHeader.find((l) => l.id === selectedListId) ?? null
        : null,
    [customListsForHeader, selectedListId],
  );
  const [addToListTarget, setAddToListTarget] = useState<{
    items: ListMediaInput[];
    titleLabel?: string;
  } | null>(null);
  const [diskDeleteTarget, setDiskDeleteTarget] = useState<{
    ids: number[];
    title: string;
    description: string;
    fileNames: string[];
  } | null>(null);
  const [downloadsSearch, setDownloadsSearch] = useState("");
  const [downloadsTypeFilter, setDownloadsTypeFilter] = useState<DownloadsTypeFilter>(
    loadDownloadsTypeFilter,
  );
  const [wishlistSearch, setWishlistSearch] = useState("");
  const [discoverQuery, setDiscoverQuery] = useState("");
  const [discoverSubmitted, setDiscoverSubmitted] = useState("");
  const [viewMode, setViewMode] = useState<ViewMode>(() => {
    const saved = localStorage.getItem("watchflow_card_size");
    return saved === "table" ? "table" : "medium";
  });
  const [dimWatched, setDimWatched] = useState<boolean>(() => {
    return localStorage.getItem("watchflow_dim_watched") === "true";
  });

  function toggleDimWatched() {
    setDimWatched((prev) => {
      const next = !prev;
      localStorage.setItem("watchflow_dim_watched", String(next));
      return next;
    });
  }

  function updateViewMode(mode: ViewMode) {
    setViewMode(mode);
    localStorage.setItem("watchflow_card_size", mode);
  }

  const [cmdOpen, setCmdOpen] = useState(false);
  const [scanTarget, setScanTarget] = useState<"movie" | "tv" | "all" | null>(null);
  const scanning = scanTarget !== null;
  const [scanProgress, setScanProgress] = useState<ScanProgress | null>(null);
  const [selectionMode, setSelectionMode] = useState(false);
  const [selectedIds, setSelectedIds] = useState<Set<number>>(new Set());
  const [bulkBusy, setBulkBusy] = useState(false);
  const lastSelectedIdRef = useRef<number | null>(null);
  const [contextMenu, setContextMenu] = useState<{
    x: number;
    y: number;
    item: MediaItem;
    discoverItem?: DiscoverItem;
  } | null>(null);

  function openDiscoverContextMenu(e: React.MouseEvent, dItem: DiscoverItem) {
    const found = dItem.in_library_id
      ? allItems.find((i) => i.id === dItem.in_library_id)
      : undefined;
    if (found) {
      setContextMenu({ x: e.clientX, y: e.clientY, item: found, discoverItem: dItem });
      return;
    }
    const now = new Date().toISOString();
    const synthetic: MediaItem = {
      id: dItem.in_library_id ?? 0,
      tmdb_id: dItem.tmdb_id,
      media_type: dItem.media_type,
      title: dItem.title,
      original_title: null,
      year: dItem.year,
      overview: dItem.overview,
      genres: dItem.genres,
      director: dItem.director,
      cast_members: [],
      keywords: [],
      runtime: dItem.runtime,
      rating: null,
      poster_local_path: null,
      backdrop_local_path: null,
      watch_status: "untracked",
      mood: "uncategorized",
      mood_locked: false,
      external_id: String(dItem.tmdb_id),
      track_status: dItem.track_status ?? "none",
      want_to_watch: Boolean(dItem.want_to_watch || dItem.track_status === "planned"),
      planned_priority: dItem.planned_priority ?? null,
      is_favorite: dItem.tier === "favorite",
      tier: dItem.tier ?? null,
      added_at: now,
      completed_at: null,
      updated_at: now,
      last_watched_at: null,
      total_episodes_meta: null,
      file_count: 0,
      has_subtitles: false,
      primary_file_path: null,
      resolution: null,
      watched_episodes: 0,
      total_episodes: 0,
      next_episode_id: null,
      next_episode_label: null,
      next_episode_file_path: null,
    };
    setContextMenu({ x: e.clientX, y: e.clientY, item: synthetic, discoverItem: dItem });
  }
  const [fixMatchItem, setFixMatchItem] = useState<MediaItem | null>(null);
  const [changePosterItem, setChangePosterItem] = useState<MediaItem | null>(null);
  const [logTarget, setLogTarget] = useState<EntryComposerTarget | null>(null);
  const [globalLogOpen, setGlobalLogOpen] = useState(false);
  const [addFolderOpen, setAddFolderOpen] = useState(false);
  const [externalTorrentSource, setExternalTorrentSource] = useState<string | null>(null);
  const [, setExternalTorrentQueue] = useState<string[]>([]);
  const [aiOpen, setAiOpen] = useState(false);
  const [filtersPopoverOpen, setFiltersPopoverOpen] = useState(false);
  const filtersPopoverRef = useRef<HTMLDivElement>(null);
  const [aiMoodTrigger, setAiMoodTrigger] = useState<{
    ids: number[];
    seq: number;
  } | null>(null);

  useEffect(() => {
    if (!filtersPopoverOpen) return;
    const onDown = (e: MouseEvent) => {
      if (
        filtersPopoverRef.current &&
        !filtersPopoverRef.current.contains(e.target as Node)
      ) {
        setFiltersPopoverOpen(false);
      }
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setFiltersPopoverOpen(false);
    };
    window.addEventListener("mousedown", onDown);
    window.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener("mousedown", onDown);
      window.removeEventListener("keydown", onKey);
    };
  }, [filtersPopoverOpen]);

  // Same column counts as before on wide screens (xl keeps 6), but fewer
  // columns at small/medium widths so cards stay readable next to the sidebar.
  const gridClass = aiOpen
    ? "grid grid-cols-2 gap-4 md:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4"
    : "grid grid-cols-2 gap-4 md:grid-cols-3 lg:grid-cols-4 xl:grid-cols-6";
  const [appVersion, setAppVersion] = useState("");
  const [downloadStats, setDownloadStats] = useState<GitHubDownloadStats | null>(null);
  const [isMaximized, setIsMaximized] = useState(false);
  const [availableUpdate, setAvailableUpdate] = useState<Update | null>(null);
  const [checkingUpdate, setCheckingUpdate] = useState(false);
  const [updateUpToDateFlash, setUpdateUpToDateFlash] = useState(false);
  const [updateDialogOpen, setUpdateDialogOpen] = useState(false);
  const [installingUpdate, setInstallingUpdate] = useState(false);
  const [updateError, setUpdateError] = useState<string | null>(null);

  // Filters
  const [search, setSearch] = useState(initialFilters.search);
  const [genres, setGenres] = useState<string[]>(initialFilters.genres);
  const [year, setYear] = useState<string>(initialFilters.year);
  const [watchStatus, setWatchStatus] = useState(initialFilters.watchStatus);
  const [moodWatchStatus, setMoodWatchStatus] = useState(initialFilters.moodWatchStatus);
  const [mood, setMood] = useState(initialFilters.mood);
  const [libraryPresence, setLibraryPresence] = useState<StorageFilter>(
    initialFilters.libraryPresence,
  );
  const [tierFilter, setTierFilter] = useState<"all" | Tier | "unrated">(
    initialFilters.tierFilter,
  );
  const [languageFilter, setLanguageFilter] = useState<string>(initialFilters.language);
  const [countryFilter, setCountryFilter] = useState<string>(initialFilters.country);
  const showInlineStatusFilter = mood !== "all" || (tab === "library" && watchStatus === "all");
  const effectiveWatchStatus = showInlineStatusFilter ? moodWatchStatus : watchStatus;
  // Plain library pages (Movies / Shows / Library in the sidebar) take their
  // media type from the sidebar; every other page uses the header filter.
  const isLibraryTypePage =
    tab === "library" && watchStatus === "all" && mood === "all";
  const libraryMediaTypeFilter: MediaTypeFilter = isLibraryTypePage
    ? libraryType
    : tab === "library"
      ? mediaTypeFilter
      : "all";
  const [sidebarSections, setSidebarSections] = useState<{
    moodsOpen: boolean;
    libraryOpen: boolean;
    priorityOpen: boolean;
    tiersOpen: boolean;
  }>(() => {
    try {
      const raw = localStorage.getItem("watchflow_sidebar_sections");
      if (raw) {
        const parsed = JSON.parse(raw);
        return {
          moodsOpen: parsed.moodsOpen ?? true,
          libraryOpen: parsed.libraryOpen ?? true,
          priorityOpen: parsed.priorityOpen ?? true,
          tiersOpen: parsed.tiersOpen ?? true,
        };
      }
    } catch {
      // ignore
    }
    return { moodsOpen: true, libraryOpen: true, priorityOpen: true, tiersOpen: true };
  });
  const moodsOpen = sidebarSections.moodsOpen;
  const libraryOpen = sidebarSections.libraryOpen;
  const priorityOpen = sidebarSections.priorityOpen;
  const tiersOpen = sidebarSections.tiersOpen;
  const setMoodsOpen = (updater: boolean | ((prev: boolean) => boolean)) =>
    setSidebarSections((s) => ({
      ...s,
      moodsOpen: typeof updater === "function" ? updater(s.moodsOpen) : updater,
    }));
  const setLibraryOpen = (updater: boolean | ((prev: boolean) => boolean)) =>
    setSidebarSections((s) => ({
      ...s,
      libraryOpen: typeof updater === "function" ? updater(s.libraryOpen) : updater,
    }));
  const setPriorityOpen = (updater: boolean | ((prev: boolean) => boolean)) =>
    setSidebarSections((s) => ({
      ...s,
      priorityOpen: typeof updater === "function" ? updater(s.priorityOpen) : updater,
    }));
  const setTiersOpen = (updater: boolean | ((prev: boolean) => boolean)) =>
    setSidebarSections((s) => ({
      ...s,
      tiersOpen: typeof updater === "function" ? updater(s.tiersOpen) : updater,
    }));

  useEffect(() => {
    try {
      localStorage.setItem("watchflow_sidebar_sections", JSON.stringify(sidebarSections));
    } catch {
      // ignore
    }
  }, [sidebarSections]);
  const [sortBy, setSortBy] = useState<`${SortField}:${SortDirection}`>(initialFilters.sortBy);

  useEffect(() => {
    const payload: SavedFilters = {
      tab:
        tab === "settings" ||
        tab === "downloads" ||
        tab === "discover" ||
        tab === "diary" ||
        tab === "entries" ||
        tab === "wishlist"
          ? "home"
          : tab,
      mediaTypeFilter,
      libraryType,
      search,
      genres,
      director: "all",
      year,
      watchStatus,
      moodWatchStatus,
      mood,
      libraryPresence,
      tierFilter,
      sortBy,
      language: languageFilter,
      country: countryFilter,
    };
    try {
      localStorage.setItem(FILTERS_STORAGE_KEY, JSON.stringify(payload));
    } catch {
      // ignore storage quota errors
    }
  }, [tab, mediaTypeFilter, libraryType, search, genres, year, watchStatus, moodWatchStatus, mood, libraryPresence, tierFilter, sortBy, languageFilter, countryFilter]);

  const [sortField, sortDir] = sortBy.split(":") as [SortField, SortDirection];

  const activeQuery: MediaQuery = useMemo(() => {
    const isDecade = /^\d{4}s$/.test(year);
    const isSingleYear = /^\d{4}$/.test(year);
    let trackStatusFilter: MediaQuery["track_status"] = undefined;
    let plannedPriorityFilter: MediaQuery["planned_priority"] = undefined;
    let effectiveTier: MediaQuery["tier"] = tierFilter !== "all" ? tierFilter : undefined;
    // "In downloads" and "Notifying" are filtered client-side below, so the
    // backend query only narrows by on-disk / not-on-disk.
    let presenceQuery: MediaQuery["library_presence"] =
      libraryPresence === "on_disk"
        ? "in_library"
        : libraryPresence === "not_on_disk"
          ? "not_in_library"
          : undefined;

    if (effectiveWatchStatus === "planned" || effectiveWatchStatus === "to_watch") {
      trackStatusFilter = "planned";
    } else if (effectiveWatchStatus === "prio_up_next") {
      trackStatusFilter = "planned";
      plannedPriorityFilter = "up_next";
    } else if (effectiveWatchStatus === "prio_high") {
      trackStatusFilter = "planned";
      plannedPriorityFilter = "high";
    } else if (effectiveWatchStatus === "prio_normal") {
      trackStatusFilter = "planned";
      plannedPriorityFilter = "normal";
    } else if (effectiveWatchStatus === "tier_unrated") {
      effectiveTier = "unrated";
    } else if (effectiveWatchStatus.startsWith("tier_")) {
      effectiveTier = effectiveWatchStatus.slice(5) as Tier;
    } else if (
      effectiveWatchStatus === "in_progress" ||
      effectiveWatchStatus === "watching"
    ) {
      trackStatusFilter = "in_progress";
    } else if (effectiveWatchStatus === "revisit") {
      trackStatusFilter = "revisit";
    } else if (
      effectiveWatchStatus === "completed" ||
      effectiveWatchStatus === "watched"
    ) {
      trackStatusFilter = "completed";
    } else if (effectiveWatchStatus === "on_hold") {
      trackStatusFilter = "on_hold";
    } else if (effectiveWatchStatus === "dropped") {
      trackStatusFilter = "dropped";
    } else if (effectiveWatchStatus === "untracked") {
      presenceQuery = "untracked";
    }

    return {
      media_type: libraryMediaTypeFilter,
      search: search.trim() || undefined,
      genres: genres.length > 0 ? genres : undefined,
      year: isSingleYear ? Number(year) : undefined,
      decade: isDecade ? Number(year.slice(0, 4)) : undefined,
      track_status: trackStatusFilter,
      planned_priority: plannedPriorityFilter,
      mood: mood !== "all" ? mood : undefined,
      library_presence: presenceQuery,
      tier: effectiveTier,
      sort_by: "added_desc",
      language: languageFilter !== "all" ? languageFilter : undefined,
      country: countryFilter !== "all" ? countryFilter : undefined,
    };
  }, [libraryMediaTypeFilter, search, genres, year, effectiveWatchStatus, mood, libraryPresence, tierFilter, languageFilter, countryFilter]);

  const { data: allItems = [], isLoading } = useQuery({
    queryKey: ["media-list", "all-unfiltered"],
    queryFn: () => api.listMedia({ sort_by: "added_desc" }),
  });

  const { data: qbtTorrents = [] } = useQuery({
    queryKey: ["qbt-torrents"],
    queryFn: api.qbtListTorrents,
    retry: false,
  });

  const { data: wishlistItems = [] } = useQuery({
    queryKey: ["want-to-download"],
    queryFn: api.listWantToDownload,
    retry: false,
  });

  const wishlistKeySet = useMemo(() => {
    const s = new Set<string>();
    for (const w of wishlistItems) {
      s.add(`${w.media_type}:${w.tmdb_id}`);
    }
    return s;
  }, [wishlistItems]);

  const languageSelectOptions = useMemo(() => {
    const opts = [...TMDB_LANGUAGE_OPTIONS];
    const known = new Set(opts.map((o) => o.value));
    for (const item of allItems) {
      const code = item.original_language;
      if (code && !known.has(code)) {
        known.add(code);
        opts.push({ value: code, label: languageLabel(code) });
      }
    }
    return opts;
  }, [allItems]);

  const countrySelectOptions = useMemo(() => {
    const opts = [...TMDB_COUNTRY_OPTIONS];
    const known = new Set(opts.map((o) => o.value));
    for (const item of allItems) {
      for (const code of item.origin_country ?? []) {
        if (code && !known.has(code)) {
          known.add(code);
          opts.push({ value: code, label: countryLabel(code) });
        }
      }
    }
    return opts;
  }, [allItems]);

  const findDownloadForItem = (item: MediaItem) =>
    qbtTorrents.find(
      (t) =>
        t.is_media &&
        ((t.media_item_id != null && t.media_item_id === item.id) ||
          (item.tmdb_id != null &&
            t.tmdb_id === item.tmdb_id &&
            t.media_type === item.media_type)),
    );

  useQuery({
    queryKey: ["want-to-download-refresh"],
    queryFn: async () => {
      const updated = await api.refreshWishlistAvailability();
      queryClient.setQueryData(["want-to-download"], updated);
      return updated;
    },
    refetchInterval: 30 * 60 * 1000,
    refetchOnWindowFocus: false,
    retry: false,
  });

  const availableNotifications = useMemo(
    () => wishlistItems.filter((item) => item.is_available && !item.notified_cleared),
    [wishlistItems],
  );
  const unreadNotifications = useMemo(
    () => availableNotifications.filter((item) => !item.notified_read),
    [availableNotifications],
  );

  useEffect(() => {
    if (!notifOpen) return;
    const onMouseDown = (e: MouseEvent) => {
      if (notifRef.current && !notifRef.current.contains(e.target as Node)) {
        setNotifOpen(false);
      }
    };
    window.addEventListener("mousedown", onMouseDown);
    return () => window.removeEventListener("mousedown", onMouseDown);
  }, [notifOpen]);

  const { data: profilesManifest } = useQuery({
    queryKey: ["profiles"],
    queryFn: api.listProfiles,
    staleTime: 60_000,
  });

  const activeProfile = useMemo(() => {
    if (!profilesManifest) return null;
    return (
      profilesManifest.profiles.find((p) => p.id === profilesManifest.active_profile_id) ??
      profilesManifest.profiles[0] ??
      null
    );
  }, [profilesManifest]);

  useEffect(() => {
    if (!profileMenuOpen) return;
    const onMouseDown = (e: MouseEvent) => {
      if (profileMenuRef.current && !profileMenuRef.current.contains(e.target as Node)) {
        setProfileMenuOpen(false);
      }
    };
    window.addEventListener("mousedown", onMouseDown);
    return () => window.removeEventListener("mousedown", onMouseDown);
  }, [profileMenuOpen]);

  async function runProfileTransition(action: () => Promise<unknown>) {
    setSwitchingProfile(true);
    try {
      await action();
      setSelectedId(null);
      setTargetLogId(null);
      setDiscoverDetailTarget(null);
      setDirectorTarget(null);
      clearSelection();
      queryClient.clear();
      await queryClient.prefetchQuery({
        queryKey: ["profiles"],
        queryFn: api.listProfiles,
      });
    } finally {
      window.setTimeout(() => setSwitchingProfile(false), 180);
    }
  }

  async function handleSwitchProfile(profileId: string) {
    setProfileMenuOpen(false);
    if (profileId === profilesManifest?.active_profile_id) return;
    await runProfileTransition(() => api.switchProfile(profileId));
  }

  async function handleCreateProfile(name: string, copyCurrent: boolean) {
    setProfileMenuOpen(false);
    await runProfileTransition(() => api.createProfile(name, copyCurrent, true));
  }

  const autoScannedCompletedHashesRef = useRef<Set<string>>(new Set());

  useEffect(() => {
    let shouldScan = false;
    for (const t of qbtTorrents) {
      if (!t.is_media || t.progress < 1 || t.media_item_id !== null) continue;
      const hash = t.hash.toLowerCase();
      if (!autoScannedCompletedHashesRef.current.has(hash)) {
        autoScannedCompletedHashesRef.current.add(hash);
        shouldScan = true;
      }
    }
    if (shouldScan) {
      handleScan(undefined, { silent: true })
        .then(() => {
          queryClient.invalidateQueries({ queryKey: ["media-detail"] });
          queryClient.invalidateQueries({ queryKey: ["qbt-torrents"] });
        })
        .catch(() => {});
    }
  }, [qbtTorrents, queryClient]);

  useEffect(() => {
    const unlistenSync = listen("qbt-library-synced", () => {
      queryClient.invalidateQueries({ queryKey: ["media-list"] });
      queryClient.invalidateQueries({ queryKey: ["media-detail"] });
      queryClient.invalidateQueries({ queryKey: ["filter-options"] });
    });
    return () => {
      unlistenSync.then((fn) => fn());
    };
  }, [queryClient]);

  const incompleteTorrentPrefixes = useMemo(
    () =>
      qbtTorrents
        .filter((t) => t.is_media && t.progress < 1)
        .flatMap((t) => {
          const out: string[] = [];
          if (t.content_path) {
            out.push(t.content_path.toLowerCase().replace(/[\\/]+$/, ""));
          }
          if (t.save_path && t.name) {
            const sp = t.save_path.toLowerCase().replace(/[\\/]+$/, "");
            const nm = t.name.toLowerCase();
            out.push(`${sp}\\${nm}`);
            out.push(`${sp}/${nm}`);
          }
          return out;
        }),
    [qbtTorrents],
  );

  const searchableItems = useMemo(() => {
    if (incompleteTorrentPrefixes.length === 0) return allItems;
    return allItems.filter((item) => {
      // A title with its own tracking/watched state is a real library entry,
      // even if its torrent is still under 100% (e.g. seeding a partial
      // selection). Only hide untracked rows that come from an incomplete
      // torrent's files.
      const hasTracking =
        (item.track_status != null && item.track_status !== "none") ||
        item.watch_status !== "untracked" ||
        Boolean(item.is_favorite) ||
        Boolean(item.want_to_watch) ||
        item.tier != null;
      if (hasTracking) return true;
      const p = item.primary_file_path?.toLowerCase().replace(/[\\/]+$/, "");
      if (!p) return true;
      return !incompleteTorrentPrefixes.some(
        (pref) => p === pref || p.startsWith(`${pref}\\`) || p.startsWith(`${pref}/`),
      );
    });
  }, [allItems, incompleteTorrentPrefixes]);

  const { data: folders = [], isSuccess: foldersLoaded } = useQuery({
    queryKey: ["folders"],
    queryFn: api.listFolders,
  });

  const { data: settings } = useQuery({
    queryKey: ["settings"],
    queryFn: api.getSettings,
  });

  function markOnboardingCompleted(profileId: string) {
    try {
      localStorage.setItem(`watchflow_onboarding_done_${profileId}`, "1");
    } catch {
      // ignore storage errors
    }
  }

  useEffect(() => {
    if (!activeProfile || isLoading || !foldersLoaded) return;
    if (folders.length > 0 || allItems.length > 0) return;
    try {
      if (localStorage.getItem(`watchflow_onboarding_done_${activeProfile.id}`) === "1") {
        return;
      }
    } catch {
      // ignore storage errors
    }
    setOnboardingOpen(true);
  }, [activeProfile, isLoading, foldersLoaded, folders.length, allItems.length]);

  // Fuzzy relevance scores for the active search, computed once and shared by
  // the list filter, the facet pool and the relevance sort.
  const searchScoreById = useMemo(() => {
    const searchQuery = activeQuery.search?.trim() ?? "";
    if (!searchQuery) return null;
    const scores = new Map<number, number>();
    for (const item of allItems) {
      scores.set(item.id, scoreFields(searchQuery, mediaFuzzyFields(item)));
    }
    return scores;
  }, [allItems, activeQuery.search]);

  const filteredItems = useMemo(() => {
    // Priority views (Up Next / High / Someday) include completed titles queued
    // for a revisit, matching the sidebar priority counts.
    const includeRevisitInPlanned = Boolean(
      activeQuery.track_status === "planned" &&
        activeQuery.planned_priority &&
        activeQuery.planned_priority !== "all",
    );
    return allItems.filter((item) => {
      if (
        activeQuery.media_type &&
        activeQuery.media_type !== "all" &&
        item.media_type !== activeQuery.media_type
      ) {
        return false;
      }
      if (activeQuery.library_presence) {
        if (activeQuery.library_presence === "in_library" && item.file_count === 0) return false;
        if (activeQuery.library_presence === "not_in_library" && item.file_count > 0) return false;
        if (activeQuery.library_presence === "untracked" && !isItemUntracked(item)) return false;
      }
      if (
        activeQuery.track_status &&
        activeQuery.track_status !== "all" &&
        !matchesStatusFilter(item, activeQuery.track_status, { includeRevisitInPlanned })
      ) {
        return false;
      }
      if (activeQuery.planned_priority && activeQuery.planned_priority !== "all") {
        const effective = item.planned_priority ?? "normal";
        if (effective !== activeQuery.planned_priority) return false;
      }
      if (activeQuery.tier && activeQuery.tier !== "all") {
        if (activeQuery.tier === "unrated") {
          if (item.tier != null) return false;
        } else if (item.tier !== activeQuery.tier) {
          return false;
        }
      }
      if (activeQuery.mood && activeQuery.mood !== "all" && item.mood !== activeQuery.mood) {
        return false;
      }
      if (activeQuery.year != null && item.year !== activeQuery.year) {
        return false;
      }
      if (activeQuery.decade != null) {
        if (item.year == null || item.year < activeQuery.decade || item.year > activeQuery.decade + 9) {
          return false;
        }
      }
      if (activeQuery.genres && activeQuery.genres.length > 0) {
        const itemGenresLc = item.genres.map((g) => g.toLowerCase());
        for (const req of activeQuery.genres) {
          if (!itemGenresLc.includes(req.toLowerCase())) return false;
        }
      }
      if (activeQuery.language && item.original_language !== activeQuery.language) {
        return false;
      }
      if (
        activeQuery.country &&
        !(item.origin_country ?? []).includes(activeQuery.country)
      ) {
        return false;
      }
      if (searchScoreById && (searchScoreById.get(item.id) ?? 0) <= 0) {
        return false;
      }
      return true;
    });
  }, [allItems, activeQuery, searchScoreById]);

  const presenceFilteredItems = useMemo(() => {
    if (libraryPresence === "downloads") {
      return filteredItems.filter((item) => Boolean(findDownloadForItem(item)));
    }
    if (libraryPresence === "wishlist") {
      return filteredItems.filter(
        (item) =>
          item.tmdb_id != null &&
          wishlistKeySet.has(`${item.media_type}:${item.tmdb_id}`),
      );
    }
    return filteredItems;
  }, [filteredItems, libraryPresence, qbtTorrents, wishlistKeySet]);

  const sortedItems = useMemo(() => {
    // The user's chosen sort always builds the base order; an active search
    // then ranks by relevance with that order as the stable tie-breaker.
    const base = sortMediaItems(presenceFilteredItems, sortField, sortDir);
    if (!searchScoreById) return base;
    return base
      .map((item) => ({ item, score: searchScoreById.get(item.id) ?? 0 }))
      .sort((a, b) => b.score - a.score)
      .map((entry) => entry.item);
  }, [presenceFilteredItems, sortField, sortDir, searchScoreById]);

  const [page, setPage] = useState(1);
  const pageSize = 36;

  useEffect(() => {
    setPage(1);
  }, [tab, libraryMediaTypeFilter, search, genres, year, effectiveWatchStatus, mood, libraryPresence, tierFilter, languageFilter, countryFilter, sortField, sortDir]);

  const totalPages = Math.max(1, Math.ceil(sortedItems.length / pageSize));
  const safePage = Math.min(page, totalPages);
  const paginatedItems = useMemo(() => {
    const start = (safePage - 1) * pageSize;
    return sortedItems.slice(start, start + pageSize);
  }, [sortedItems, safePage, pageSize]);

  // Faceted filter options: only show values available in the current view & active filters
  const filterOptions = useMemo(() => {
    const basePool = allItems.filter((item) => {
      if (libraryMediaTypeFilter !== "all" && item.media_type !== libraryMediaTypeFilter) {
        return false;
      }
      if (activeQuery.track_status) {
        const includeRevisitInPlanned = Boolean(
          activeQuery.track_status === "planned" &&
            activeQuery.planned_priority &&
            activeQuery.planned_priority !== "all",
        );
        if (
          !matchesStatusFilter(item, activeQuery.track_status, {
            includeRevisitInPlanned,
          })
        ) {
          return false;
        }
      }
      if (activeQuery.planned_priority) {
        const pp = item.planned_priority ?? "normal";
        if (pp !== activeQuery.planned_priority) return false;
      }
      if (activeQuery.tier) {
        if (activeQuery.tier === "unrated") {
          if (item.tier) return false;
        } else if (item.tier !== activeQuery.tier) {
          return false;
        }
      }
      if (activeQuery.library_presence === "in_library" && item.file_count === 0) {
        return false;
      }
      if (activeQuery.library_presence === "not_in_library" && item.file_count > 0) {
        return false;
      }
      if (activeQuery.library_presence === "untracked" && !isItemUntracked(item)) {
        return false;
      }
      if (mood !== "all" && item.mood !== mood) {
        return false;
      }
      if (languageFilter !== "all" && item.original_language !== languageFilter) {
        return false;
      }
      if (
        countryFilter !== "all" &&
        !(item.origin_country ?? []).includes(countryFilter)
      ) {
        return false;
      }
      if (searchScoreById && (searchScoreById.get(item.id) ?? 0) <= 0) {
        return false;
      }
      return true;
    });

    const matchesOthers = (
      item: MediaItem,
      exclude: "genre" | "year",
    ) => {
      if (
        exclude !== "genre" &&
        genres.length > 0 &&
        !genres.every((g) => item.genres.includes(g))
      ) {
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
      return true;
    };

    const genreCounts = new Map<string, number>();
    const yearSet = new Set<number>();

    for (const item of basePool) {
      if (
        matchesOthers(item, "genre") &&
        (genres.length === 0 || genres.every((g) => item.genres.includes(g)))
      ) {
        for (const g of item.genres) {
          genreCounts.set(g, (genreCounts.get(g) ?? 0) + 1);
        }
      }
      if (matchesOthers(item, "year") && item.year !== null) {
        yearSet.add(item.year);
      }
    }

    return {
      genres: Array.from(genreCounts.entries())
        .map(([name, count]) => ({ name, count }))
        .sort((a, b) => a.name.localeCompare(b.name)),
      years: Array.from(yearSet).sort((a, b) => b - a),
    };
  }, [allItems, libraryMediaTypeFilter, activeQuery, mood, searchScoreById, genres, year, languageFilter, countryFilter]);

  // Listen for external magnet: links or .torrent files (cold start & warm launch)
  useEffect(() => {
    const enqueue = (items: string[]) => {
      if (!items || items.length === 0) return;
      setExternalTorrentSource((current) => {
        if (!current) {
          const [first, ...rest] = items;
          if (rest.length > 0) {
            setExternalTorrentQueue((prev) => [...prev, ...rest]);
          }
          return first;
        }
        setExternalTorrentQueue((prev) => [...prev, ...items]);
        return current;
      });
    };

    api
      .takePendingExternalTorrents()
      .then((pending) => enqueue(pending))
      .catch(() => {});

    const unlistenPromise = listen<string[]>("external-torrent-received", (event) => {
      enqueue(event.payload);
    });

    return () => {
      void unlistenPromise.then((fn) => fn());
    };
  }, []);

  // Listen for live scan progress events across all tabs
  useEffect(() => {
    let dismissTimer: ReturnType<typeof setTimeout> | null = null;
    const unlistenPromise = listen<ScanProgress>("scan-progress", (event) => {
      const p = event.payload;
      if (silentScanRef.current) {
        if (p.stage === "scanning") {
          return;
        }
        if (p.stage === "done") {
          queryClient.invalidateQueries({ queryKey: ["media-list"] });
          queryClient.invalidateQueries({ queryKey: ["filter-options"] });
          const nothingChanged =
            p.total === 0 && p.message.includes("(0 new, 0 matched on TMDB)");
          if (nothingChanged) {
            setScanProgress(null);
            return;
          }
        }
      }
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
  const silentScanRef = useRef(false);

  // Fetch app version, track window maximize state, and silently check for updates once on startup
  useEffect(() => {
    const win = getCurrentWindow();
    win.isMaximized().then(setIsMaximized).catch(() => {});
    const unlistenResize = win.onResized(() => {
      win.isMaximized().then(setIsMaximized).catch(() => {});
    });

    getVersion().then(setAppVersion).catch(() => {});
    getGitHubDownloadStats().then(setDownloadStats).catch(() => {});
    check()
      .then((upd) => {
        if (upd) {
          setAvailableUpdate(upd);
          setUpdateDialogOpen(true);
        }
      })
      .catch(() => {});

    return () => {
      unlistenResize.then((u) => u()).catch(() => {});
    };
  }, []);

  // Auto-scan once on startup when watched folders are loaded
  useEffect(() => {
    if (!hasAutoScannedRef.current && folders.length > 0) {
      hasAutoScannedRef.current = true;
      handleScan(undefined, { silent: true });
    }
  }, [folders.length]);

  // Refresh when background language/country backfill finishes
  useEffect(() => {
    const unlistenPromise = listen("library-facets-updated", () => {
      queryClient.invalidateQueries({ queryKey: ["media-list"] });
      queryClient.invalidateQueries({ queryKey: ["want-to-download"] });
    });
    return () => {
      unlistenPromise.then((u) => u());
    };
  }, [queryClient]);

  // Listen for filesystem changes in watched folders
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | null = null;
    const unlistenPromise = listen("library-fs-changed", () => {
      if (timer) clearTimeout(timer);
      timer = setTimeout(() => {
        handleScan(undefined, { silent: true });
      }, 2000);
    });
    return () => {
      if (timer) clearTimeout(timer);
      unlistenPromise.then((u) => u());
    };
  }, [queryClient]);

  // The built-in player writes bookmarks / completions from its own window:
  // refresh the library when it changes something, open the global entry
  // composer in this window when the completion toast asks for "Log entry",
  // and open a title's page when the player header title is clicked (D7).
  const openTitleRef = useRef<(id: number) => void>(() => {});
  // E3: the player's Shortcuts panel asks the main window to open
  // Settings → Controls so bindings can be edited there.
  const openSettingsRef = useRef<(section?: SettingsFocusSection) => void>(() => {});
  // E4: a player playlist / countdown "Find download" request for a missing
  // episode; MediaDetailView jumps to that episode's download options once.
  const [detailDownloadTarget, setDetailDownloadTarget] =
    useState<EpisodeDownloadTarget | null>(null);
  const downloadNonceRef = useRef(0);
  useEffect(() => {
    const unlistenChanged = listen("player://library-changed", () => {
      queryClient.invalidateQueries();
    });
    const unlistenOpenTitle = listen<{ mediaItemId: number }>(
      "player://open-title",
      (event) => {
        const mediaItemId = event.payload?.mediaItemId;
        if (mediaItemId == null) return;
        openTitleRef.current(mediaItemId);
      },
    );
    const unlistenLog = listen<{ mediaItemId: number }>(
      "player://log-entry",
      (event) => {
        const mediaItemId = event.payload?.mediaItemId;
        if (mediaItemId == null) return;
        api
          .getMediaDetail(mediaItemId)
          .then((detail) => {
            const it = detail.item;
            setLogTarget({
              mediaItemId: it.id,
              mediaType: it.media_type === "tv" ? "tv" : "movie",
              title: it.title,
              year: it.year,
              posterLocalPath: it.poster_local_path,
              currentStatus: it.track_status,
              currentTier: it.tier,
            });
            setGlobalLogOpen(true);
          })
          .catch(() => {});
      },
    );
    // E4: the player's playlist / countdown "Find download" opens this title's
    // download options pre-filtered to that season and episode.
    const unlistenEpisodeDownload = listen<{
      mediaItemId?: number;
      season?: number;
      episode?: number;
    }>("player://open-episode-download", (event) => {
      const { mediaItemId, season, episode } = event.payload ?? {};
      if (mediaItemId == null || season == null || episode == null) return;
      void api.focusMainWindow().catch(() => {});
      openTitleRef.current(mediaItemId);
      downloadNonceRef.current += 1;
      setDetailDownloadTarget({
        mediaItemId,
        season,
        episode,
        nonce: downloadNonceRef.current,
      });
    });
    const unlistenOpenSettings = listen<{ section?: string }>(
      "player://open-settings",
      (event) => {
        const section = event.payload?.section;
        if (section === "torrents" || section === "yts" || section === "controls") {
          openSettingsRef.current(section);
        } else {
          openSettingsRef.current();
        }
      },
    );
    // Closing the player while streaming stops playback only: the download
    // keeps going (or stays paused) in Downloads.
    const unlistenStreamClosed = listen<{ paused?: boolean }>(
      "player://stream-closed",
      (event) => {
        showAppToast(
          event.payload?.paused
            ? "Download stays paused in Downloads"
            : "Download continues in Downloads",
        );
      },
    );
    return () => {
      unlistenChanged.then((fn) => fn());
      unlistenLog.then((fn) => fn());
      unlistenOpenTitle.then((fn) => fn());
      unlistenOpenSettings.then((fn) => fn());
      unlistenEpisodeDownload.then((fn) => fn());
      unlistenStreamClosed.then((fn) => fn());
    };
  }, [queryClient]);

  const toWatchItems = useMemo(
    () =>
      allItems
        .filter((i) => i.want_to_watch || i.track_status === "planned")
        .slice(0, 12),
    [allItems],
  );

  const rewatchItems = useMemo(
    () =>
      allItems
        .filter(
          (i) =>
            (i.want_to_watch || i.track_status === "planned") &&
            i.planned_priority === "up_next",
        )
        .slice(0, 12),
    [allItems],
  );

  const recentlyAdded = useMemo(() => allItems.slice(0, 12), [allItems]);

  const sidebarCounts = useMemo(() => {
    const counts = {
      all: 0,
      planned: 0,
      favorites: 0,
      in_progress: 0,
      completed: 0,
      revisit: 0,
      on_hold: 0,
      dropped: 0,
      untracked: 0,
    };
    for (const item of allItems) {
      if (libraryMediaTypeFilter !== "all" && item.media_type !== libraryMediaTypeFilter) {
        continue;
      }
      counts.all += 1;
      const ts = item.track_status ?? "none";
      if (isPlannedItem(item)) counts.planned += 1;
      if (item.is_favorite || item.tier === "favorite") counts.favorites += 1;
      if (ts === "in_progress") counts.in_progress += 1;
      if (isRevisitItem(item)) counts.revisit += 1;
      else if (ts === "completed") counts.completed += 1;
      if (ts === "on_hold") counts.on_hold += 1;
      if (ts === "dropped") counts.dropped += 1;
      if (isItemUntracked(item)) counts.untracked += 1;
    }
    return counts;
  }, [allItems, libraryMediaTypeFilter]);

  const priorityCounts = useMemo(() => {
    const counts = {
      up_next: 0,
      high: 0,
      normal: 0,
    };
    for (const item of allItems) {
      if (libraryMediaTypeFilter !== "all" && item.media_type !== libraryMediaTypeFilter) {
        continue;
      }
      if (!item.want_to_watch && item.track_status !== "planned") continue;
      if (item.planned_priority === "up_next") counts.up_next += 1;
      else if (item.planned_priority === "high") counts.high += 1;
      else counts.normal += 1;
    }
    return counts;
  }, [allItems, libraryMediaTypeFilter]);

  const tierCounts = useMemo(() => {
    const counts: Record<Tier | "unrated", number> = {
      favorite: 0,
      loved: 0,
      liked: 0,
      mixed: 0,
      disliked: 0,
      unrated: 0,
    };
    for (const item of allItems) {
      if (libraryMediaTypeFilter !== "all" && item.media_type !== libraryMediaTypeFilter) {
        continue;
      }
      if (item.tier && item.tier in counts) {
        counts[item.tier] += 1;
      } else {
        counts.unrated += 1;
      }
    }
    return counts;
  }, [allItems, libraryMediaTypeFilter]);

  const moodCounts = useMemo(() => {
    const counts = {
      all: 0,
      light: 0,
      heavy: 0,
      intense: 0,
      curious: 0,
      uncategorized: 0,
    };
    for (const item of allItems) {
      if (libraryMediaTypeFilter !== "all" && item.media_type !== libraryMediaTypeFilter) {
        continue;
      }
      counts.all += 1;
      if (item.mood in counts) {
        counts[item.mood as keyof typeof counts] += 1;
      } else {
        counts.uncategorized += 1;
      }
    }
    return counts;
  }, [allItems, libraryMediaTypeFilter]);

  const hasActiveFilters =
    search !== "" ||
    genres.length > 0 ||
    year !== "all" ||
    libraryPresence !== "all" ||
    tierFilter !== "all" ||
    languageFilter !== "all" ||
    countryFilter !== "all" ||
    (showInlineStatusFilter && moodWatchStatus !== "all");

  function clearFilters() {
    setSearch("");
    setGenres([]);
    setYear("all");
    setLibraryPresence("all");
    setTierFilter("all");
    setLanguageFilter("all");
    setCountryFilter("all");
    if (showInlineStatusFilter) {
      setMoodWatchStatus("all");
    }
  }

  async function handleScan(
    mediaType?: "movie" | "tv",
    options?: { silent?: boolean }
  ): Promise<ScanResult | null> {
    if (scanning) return null;
    const silent = Boolean(options?.silent);
    silentScanRef.current = silent;
    setScanTarget(mediaType ?? "all");
    if (!silent) {
      setScanProgress({
        stage: "scanning",
        message:
          mediaType === "movie"
            ? "Scanning movie folders..."
            : mediaType === "tv"
              ? "Scanning show folders..."
              : "Starting library scan...",
        current: 0,
        total: 0,
      });
    }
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
      silentScanRef.current = false;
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

  async function handleQuickPlay(filePath: string, context?: QuickPlayContext) {
    let meta: PlaybackMeta | undefined;
    if (context?.libraryId != null) {
      try {
        const detail = await api.getMediaDetail(context.libraryId);
        const item = detail.item;
        const file = detail.files.find((f) => f.file_path === filePath) ?? null;
        if (item.media_type === "movie") {
          meta = {
            title: item.title,
            mediaItemId: item.id,
            season: 0,
            episode: 0,
            fileId: file?.id ?? null,
            runtime: item.runtime,
          };
        } else if (file && file.episode != null) {
          meta = {
            title: item.title,
            mediaItemId: item.id,
            season: file.season ?? 1,
            episode: file.episode,
            fileId: file.id,
            episodeTitle: file.episode_title,
            runtime: item.runtime,
          };
        }
        // TV file not found in the title: leave the playback untracked.
      } catch {
        // Fall back to an untracked playback.
      }
    }
    await openInPlayer({ kind: "local", path: filePath }, meta);
    await queryClient.invalidateQueries({ queryKey: ["media-list"] });
  }

  function toggleSelectId(id: number, shiftKey?: boolean) {
    const prevAnchor = lastSelectedIdRef.current;
    if (shiftKey && prevAnchor !== null && tab === "library") {
      const startIdx = paginatedItems.findIndex((i) => i.id === prevAnchor);
      const endIdx = paginatedItems.findIndex((i) => i.id === id);
      if (startIdx !== -1 && endIdx !== -1) {
        const [lo, hi] = startIdx <= endIdx ? [startIdx, endIdx] : [endIdx, startIdx];
        const rangeIds = paginatedItems.slice(lo, hi + 1).map((i) => i.id);
        setSelectedIds((prev) => {
          const next = new Set(prev);
          for (const rid of rangeIds) next.add(rid);
          if (next.size > 0) setSelectionMode(true);
          return next;
        });
        lastSelectedIdRef.current = id;
        return;
      }
    }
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
    lastSelectedIdRef.current = id;
  }

  function clearSelection() {
    setSelectedIds(new Set());
    setSelectionMode(false);
    lastSelectedIdRef.current = null;
  }

  async function refreshAllLists() {
    await queryClient.invalidateQueries({ queryKey: ["media-list"] });
    await queryClient.invalidateQueries({ queryKey: ["filter-options"] });
  }

  async function runBulkInChunks<T>(
    items: T[],
    fn: (item: T) => Promise<unknown>,
    chunkSize = 8,
  ) {
    for (let i = 0; i < items.length; i += chunkSize) {
      await Promise.all(items.slice(i, i + chunkSize).map(fn));
    }
  }

  function showBulkFeedback(message: string, total: number, isError = false) {
    setScanProgress({
      stage: isError ? "error" : "done",
      message,
      current: total,
      total,
    });
    if (!isError) {
      setTimeout(() => setScanProgress(null), 3000);
    }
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
    if (bulkBusy || ids.length === 0) return;
    setBulkBusy(true);
    try {
      await api.removeMediaItems(ids, true);
      setSelectedIds((prev) => {
        const next = new Set(prev);
        for (const id of ids) next.delete(id);
        if (next.size === 0) setSelectionMode(false);
        return next;
      });
      await refreshAllLists();
      await queryClient.invalidateQueries({ queryKey: ["ignored-paths"] });
      showBulkFeedback(
        `Hidden ${ids.length} title(s) from library (files kept)`,
        ids.length,
      );
    } catch (err) {
      showBulkFeedback(String(err), ids.length, true);
    } finally {
      setBulkBusy(false);
    }
  }

  async function openDiskDeleteConfirm(
    targets: { id: number; title: string }[],
  ) {
    if (targets.length === 0) return;
    const names: string[] = [];
    for (const t of targets) {
      try {
        const detail = await api.getMediaDetail(t.id);
        names.push(...detail.files.map((f) => f.file_name));
      } catch {
        // Title may already be gone; the dialog still cleans up the row.
      }
    }
    const title =
      targets.length === 1
        ? `Delete "${targets[0].title}" from disk?`
        : `Delete files for ${targets.length} titles from disk?`;
    setDiskDeleteTarget({
      ids: targets.map((t) => t.id),
      title,
      description: `Permanently delete the ${names.length} ${
        names.length === 1 ? "file" : "files"
      } below. Tracking is not changed.`,
      fileNames: names,
    });
  }

  async function handleDeleteFromDisk(ids: number[]) {
    if (bulkBusy || ids.length === 0) return;
    setBulkBusy(true);
    try {
      const result = await api.deleteMediaFromDisk(ids);
      setSelectedIds((prev) => {
        const next = new Set(prev);
        for (const id of ids) next.delete(id);
        if (next.size === 0) setSelectionMode(false);
        return next;
      });
      setDiskDeleteTarget(null);
      await refreshAllLists();
      await queryClient.invalidateQueries({ queryKey: ["qbt-torrents"] });
      await queryClient.invalidateQueries({ queryKey: ["media-detail"] });
      await queryClient.invalidateQueries({ queryKey: ["diary"] });
      await queryClient.invalidateQueries({ queryKey: ["entries"] });
      await queryClient.invalidateQueries({ queryKey: ["unified-diary"] });
      await queryClient.invalidateQueries({ queryKey: ["all-entries"] });
      await queryClient.invalidateQueries({ queryKey: ["ignored-paths"] });
      if (result.failed.length > 0) {
        showAppToast({
          message: `Deleted files from disk, but ${result.failed.length} file(s) could not be deleted: ${result.failed[0]}`,
          variant: "error",
          durationMs: 8000,
        });
      } else {
        showAppToast(
          `Deleted ${result.deleted_files} file${
            result.deleted_files === 1 ? "" : "s"
          } from disk`,
        );
      }
    } catch (err) {
      showBulkFeedback(String(err), ids.length, true);
    } finally {
      setBulkBusy(false);
    }
  }

  async function handleBulkClearTracking(ids: number[]) {
    if (bulkBusy || ids.length === 0) return;
    setBulkBusy(true);
    try {
      await runBulkInChunks(ids, (id) => api.clearMediaTracking(id));
      setSelectedIds((prev) => {
        const next = new Set(prev);
        for (const id of ids) next.delete(id);
        if (next.size === 0) setSelectionMode(false);
        return next;
      });
      await refreshAllLists();
      showBulkFeedback(`Cleared tracking for ${ids.length} title(s)`, ids.length);
    } catch (err) {
      showBulkFeedback(String(err), ids.length, true);
    } finally {
      setBulkBusy(false);
    }
  }

  async function handleBulkTrackStatus(status: TrackStatus | "revisit") {
    const ids = Array.from(selectedIds);
    if (bulkBusy || ids.length === 0) return;
    setBulkBusy(true);
    try {
      await runBulkInChunks(ids, (id) => {
        if (status === "revisit") {
          return api.setMediaStatus(id, "completed", { wantToWatch: true });
        }
        if (status === "completed") {
          return api.setMediaStatus(id, "completed", { wantToWatch: false });
        }
        return api.setMediaStatus(id, status);
      });
      await refreshAllLists();
      const label =
        status === "in_progress"
          ? "Active"
          : status === "completed"
            ? "Completed"
            : status === "revisit"
              ? "To Revisit"
              : status === "on_hold"
                ? "On Hold"
                : status === "dropped"
                  ? "Dropped"
                  : "Cleared status";
      showBulkFeedback(`${label} for ${ids.length} title(s)`, ids.length);
    } catch (err) {
      showBulkFeedback(String(err), ids.length, true);
    } finally {
      setBulkBusy(false);
    }
  }

  async function handleBulkPlannedPriority(
    priority: "up_next" | "high" | "normal" | "remove",
  ) {
    const ids = Array.from(selectedIds);
    if (bulkBusy || ids.length === 0) return;
    setBulkBusy(true);
    try {
      if (priority === "remove") {
        await runBulkInChunks(ids, (id) => api.setPlannedPriority(id, null));
        await refreshAllLists();
        showBulkFeedback(`Removed ${ids.length} title(s) from Planned`, ids.length);
      } else {
        await runBulkInChunks(ids, (id) =>
          api.setMediaStatus(id, "planned", {
            wantToWatch: true,
            plannedPriority: priority,
          }),
        );
        await refreshAllLists();
        showBulkFeedback(`Updated Planned priority for ${ids.length} title(s)`, ids.length);
      }
    } catch (err) {
      showBulkFeedback(String(err), ids.length, true);
    } finally {
      setBulkBusy(false);
    }
  }

  async function handleBulkTier(tier: Tier | "clear") {
    const ids = Array.from(selectedIds);
    if (bulkBusy || ids.length === 0) return;
    setBulkBusy(true);
    try {
      const nextTier = tier === "clear" ? null : tier;
      // Applying a tier implies Completed for every title that was not
      // already Completed, so count those for the feedback message.
      let completedCount = 0;
      await runBulkInChunks(ids, async (id) => {
        const outcome = await api.setMediaTier(id, nextTier);
        if (
          outcome.status === "completed" &&
          outcome.previous_status !== "completed"
        ) {
          completedCount += 1;
        }
      });
      await refreshAllLists();
      showBulkFeedback(
        nextTier
          ? `Set tier to ${TIER_CONFIG[nextTier].label} for ${ids.length} title(s)${
              completedCount > 0
                ? ` - ${completedCount} marked Completed`
                : ""
            }`
          : `Cleared rating for ${ids.length} title(s)`,
        ids.length,
      );
    } catch (err) {
      showBulkFeedback(String(err), ids.length, true);
    } finally {
      setBulkBusy(false);
    }
  }

  function handleRandomPick() {
    const pool = filteredItems.filter((i) => i.watch_status !== "watched");
    const source = pool.length > 0 ? pool : filteredItems;
    if (source.length === 0) return;
    const pick = source[Math.floor(Math.random() * source.length)];
    openDetail(pick.id);
  }

  useEffect(() => {
    try {
      localStorage.setItem(
        LAST_PAGE_KEY,
        JSON.stringify({
          tab,
          selectedId,
          discoverDetailTarget,
          directorTarget,
        }),
      );
    } catch {
      // ignore storage errors
    }
  }, [tab, selectedId, discoverDetailTarget, directorTarget]);

  function pushNav(next: NavEntry) {
    const currentScroll = mainRef.current?.scrollTop ?? 0;
    setSelectedId(next.selectedId);
    setDiscoverDetailTarget(next.discoverDetailTarget);
    setDirectorTarget(next.directorTarget);
    setTab(next.tab);
    setNavHistory((prev) => {
      const cur = prev[navIndex];
      if (
        cur &&
        cur.tab === next.tab &&
        cur.selectedId === next.selectedId &&
        cur.directorTarget === next.directorTarget &&
        cur.discoverDetailTarget?.tmdbId === next.discoverDetailTarget?.tmdbId &&
        cur.discoverDetailTarget?.imdbId === next.discoverDetailTarget?.imdbId &&
        cur.discoverDetailTarget?.mediaType === next.discoverDetailTarget?.mediaType
      ) {
        return prev;
      }
      const trimmed = prev.slice(0, navIndex + 1).map((entry, idx) =>
        idx === navIndex ? { ...entry, scrollTop: currentScroll } : entry,
      );
      trimmed.push({ ...next, scrollTop: next.scrollTop ?? 0 });
      if (trimmed.length > 50) trimmed.shift();
      setNavIndex(trimmed.length - 1);
      return trimmed;
    });
  }

  function applyNavEntry(entry: NavEntry) {
    setTargetLogId(null);
    setSelectedId(entry.selectedId);
    setDiscoverDetailTarget(entry.discoverDetailTarget);
    setDirectorTarget(entry.directorTarget);
    setTab(entry.tab);
    const targetScroll = entry.scrollTop ?? 0;
    requestAnimationFrame(() => {
      if (mainRef.current) mainRef.current.scrollTop = targetScroll;
      setTimeout(() => {
        if (mainRef.current && targetScroll > 0) {
          mainRef.current.scrollTop = targetScroll;
        }
      }, 40);
    });
  }

  function goBack() {
    if (navIndex > 0) {
      const currentScroll = mainRef.current?.scrollTop ?? 0;
      const nextIdx = navIndex - 1;
      const targetEntry = navHistory[nextIdx];
      setNavHistory((prev) =>
        prev.map((entry, idx) =>
          idx === navIndex ? { ...entry, scrollTop: currentScroll } : entry,
        ),
      );
      setNavIndex(nextIdx);
      applyNavEntry(targetEntry);
      return;
    }
    if (selectedId !== null || discoverDetailTarget !== null || directorTarget !== null) {
      setSelectedId(null);
      setDiscoverDetailTarget(null);
      setDirectorTarget(null);
    }
  }

  function goForward() {
    if (navIndex < navHistory.length - 1) {
      const currentScroll = mainRef.current?.scrollTop ?? 0;
      const nextIdx = navIndex + 1;
      const targetEntry = navHistory[nextIdx];
      setNavHistory((prev) =>
        prev.map((entry, idx) =>
          idx === navIndex ? { ...entry, scrollTop: currentScroll } : entry,
        ),
      );
      setNavIndex(nextIdx);
      applyNavEntry(targetEntry);
    }
  }

  function openDetail(id: number, logId?: number) {
    setTargetLogId(logId ?? null);
    if (mainRef.current) {
      const key = `${tab}:${mediaTypeFilter}:${libraryType}:${watchStatus}`;
      scrollPositionsRef.current[key] = mainRef.current.scrollTop;
    }
    pushNav({
      tab,
      selectedId: id,
      discoverDetailTarget: null,
      directorTarget: null,
    });
    requestAnimationFrame(() => {
      if (mainRef.current) mainRef.current.scrollTop = 0;
    });
  }

  /** D7: opens a title page requested by the built-in player (header title). */
  function openTitleFromPlayer(id: number) {
    setTargetLogId(null);
    if (mainRef.current) {
      const key = `${tab}:${mediaTypeFilter}:${libraryType}:${watchStatus}`;
      scrollPositionsRef.current[key] = mainRef.current.scrollTop;
    }
    pushNav({
      tab: "library",
      selectedId: id,
      discoverDetailTarget: null,
      directorTarget: null,
    });
    requestAnimationFrame(() => {
      if (mainRef.current) mainRef.current.scrollTop = 0;
    });
  }
  openTitleRef.current = openTitleFromPlayer;

  function openDiscoverDetail(target: DiscoverDetailTarget) {
    setTargetLogId(null);
    const resolvedLibraryId =
      target.inLibraryId ??
      allItems.find(
        (i) =>
          i.media_type === target.mediaType &&
          ((target.tmdbId > 0 && i.tmdb_id === target.tmdbId) ||
            (Boolean(target.imdbId) &&
              i.imdb_id?.toLowerCase() === target.imdbId?.toLowerCase())),
      )?.id ??
      null;
    pushNav({
      tab,
      selectedId: null,
      discoverDetailTarget:
        resolvedLibraryId !== null && target.inLibraryId == null
          ? { ...target, inLibraryId: resolvedLibraryId }
          : target,
      directorTarget: null,
    });
    requestAnimationFrame(() => {
      if (mainRef.current) mainRef.current.scrollTop = 0;
    });
  }

  function openDirectorPage(dir: string) {
    pushNav({
      tab,
      selectedId: null,
      discoverDetailTarget: null,
      directorTarget: dir,
    });
    requestAnimationFrame(() => {
      if (mainRef.current) mainRef.current.scrollTop = 0;
    });
  }

  function switchTab(nextTab: NavTab, nextStatus?: string, nextMood?: string) {
    if (mainRef.current && selectedId === null && !discoverDetailTarget && !directorTarget) {
      const prevKey = `${tab}:${mediaTypeFilter}:${libraryType}:${watchStatus}:${mood}`;
      scrollPositionsRef.current[prevKey] = mainRef.current.scrollTop;
    }
    if (selectionMode || selectedIds.size > 0) {
      clearSelection();
    }
    pushNav({
      tab: nextTab,
      selectedId: null,
      discoverDetailTarget: null,
      directorTarget: null,
    });
    if (nextStatus !== undefined) {
      setWatchStatus(nextStatus);
      if (nextStatus === "watched" && watchStatus !== "watched") {
        setSortBy("last_watched_at:desc");
      } else if (
        (nextStatus === "to_watch" || nextStatus === "untracked") &&
        sortBy.startsWith("last_watched_at:")
      ) {
        setSortBy("added_at:desc");
      }
    }
    if (nextMood !== undefined) {
      setMood(nextMood);
    }
    const targetStatus = nextStatus ?? watchStatus;
    const targetMood = nextMood ?? mood;
    const nextKey = `${nextTab}:${mediaTypeFilter}:${libraryType}:${targetStatus}:${targetMood}`;
    const saved = scrollPositionsRef.current[nextKey] ?? 0;
    requestAnimationFrame(() => {
      if (mainRef.current) mainRef.current.scrollTop = saved;
    });
  }

  // E3: opens Settings at a specific section when the built-in player asks.
  function openSettingsFromPlayer(section?: SettingsFocusSection) {
    setSettingsSection(section ?? null);
    switchTab("settings");
  }
  openSettingsRef.current = openSettingsFromPlayer;

  // Support Alt+Left / Alt+Right and selection shortcuts
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      // The Settings shortcut recorder (D2) owns every key while it is active.
      if (isKeyCaptureActive()) return;
      if (e.altKey && e.key === "ArrowLeft") {
        e.preventDefault();
        goBack();
      }
      if (e.altKey && e.key === "ArrowRight") {
        e.preventDefault();
        goForward();
      }
      if (e.key === "Escape" && selectionMode) {
        clearSelection();
      }
      if (
        (e.ctrlKey || e.metaKey) &&
        (e.key.toLowerCase() === "a" || e.code === "KeyA") &&
        tab === "library" &&
        selectedId === null
      ) {
        const active = document.activeElement;
        const isTyping =
          active instanceof HTMLInputElement ||
          active instanceof HTMLTextAreaElement ||
          active instanceof HTMLSelectElement ||
          (active instanceof HTMLElement && active.isContentEditable);
        if (!isTyping) {
          e.preventDefault();
          e.stopPropagation();
          window.getSelection()?.removeAllRanges();
          if (filteredItems.length > 0) {
            setSelectionMode(true);
            setSelectedIds(new Set(filteredItems.map((i) => i.id)));
          }
        }
      }
    };
    const onMouseUp = (e: MouseEvent) => {
      if (e.button === 3) {
        e.preventDefault();
        goBack();
      } else if (e.button === 4) {
        e.preventDefault();
        goForward();
      }
    };
    window.addEventListener("keydown", onKeyDown, true);
    window.addEventListener("mouseup", onMouseUp);
    return () => {
      window.removeEventListener("keydown", onKeyDown, true);
      window.removeEventListener("mouseup", onMouseUp);
    };
  }, [selectedId, tab, watchStatus, selectionMode, filteredItems, navIndex, navHistory]);

  function filterByYear(y: number) {
    setSelectedId(null);
    if (tab !== "library") {
      setTab("library");
      setMediaTypeFilter("all");
      setLibraryType("all");
      setWatchStatus("all");
    }
    setYear(String(y));
  }

  function filterByDirector(dir: string) {
    openDirectorPage(dir);
  }

  const [refreshingPage, setRefreshingPage] = useState(false);


  /**
   * Queues an availability recheck for every card on the active page that
   * currently needs checking (skipping cards already on disk, available,
   * notifying, or downloading) and updates badges live without reloading.
   */
  async function handleRefreshPage() {
    if (refreshingPage) return;
    const targets = collectVisibleAvailabilityTargets();
    if (targets.length === 0) return;
    setRefreshingPage(true);
    try {
      await runPageAvailabilityRecheck(targets, queryClient);
    } finally {
      setRefreshingPage(false);
    }
  }

  function filterByGenre(g: string) {
    setSelectedId(null);
    if (tab !== "library") {
      setTab("library");
      setMediaTypeFilter("all");
      setLibraryType("all");
      setWatchStatus("all");
    }
    setGenres([g]);
  }

  function openGenreFilter(g: string) {
    setSelectedId(null);
    setTab("library");
    setMediaTypeFilter("all");
    setLibraryType("all");
    setWatchStatus("all");
    setGenres([g]);
  }

  const appWindow = getCurrentWindow();

  return (
    <div className="flex h-screen flex-col overflow-hidden bg-[hsl(var(--background))] text-[hsl(var(--foreground))]">
      {/* Custom Frameless Window Titlebar */}
      <AppTitleBar
        appVersion={appVersion}
        downloadStats={downloadStats}
        profilesManifest={profilesManifest}
        activeProfile={activeProfile}
        profileMenuOpen={profileMenuOpen}
        setProfileMenuOpen={setProfileMenuOpen}
        profileMenuRef={profileMenuRef}
        handleSwitchProfile={handleSwitchProfile}
        setAddProfileOpen={setAddProfileOpen}
        availableUpdate={availableUpdate}
        setUpdateDialogOpen={setUpdateDialogOpen}
        checkingUpdate={checkingUpdate}
        setCheckingUpdate={setCheckingUpdate}
        setUpdateUpToDateFlash={setUpdateUpToDateFlash}
        updateUpToDateFlash={updateUpToDateFlash}
        setAvailableUpdate={setAvailableUpdate}
        appWindow={appWindow}
        isMaximized={isMaximized}
      />

      <div className="flex flex-1 overflow-hidden">
        {/* Sidebar */}
      <AppSidebar
        allItems={allItems}
        unreadNotifications={unreadNotifications}
        tab={tab}
        selectedId={selectedId}
        switchTab={switchTab}
        setCmdOpen={setCmdOpen}
        setLogTarget={setLogTarget}
        setGlobalLogOpen={setGlobalLogOpen}
        priorityCounts={priorityCounts}
        priorityOpen={priorityOpen}
        setPriorityOpen={setPriorityOpen}
        sidebarCounts={sidebarCounts}
        libraryOpen={libraryOpen}
        setLibraryOpen={setLibraryOpen}
        mood={mood}
        watchStatus={watchStatus}
        setLibraryType={setLibraryType}
        isLibraryTypePage={isLibraryTypePage}
        libraryType={libraryType}
        directorTarget={directorTarget}
        libraryMediaTypeFilter={libraryMediaTypeFilter}
        setSelectedListId={setSelectedListId}
        tierCounts={tierCounts}
        tiersOpen={tiersOpen}
        setTiersOpen={setTiersOpen}
        settings={settings}
        moodsOpen={moodsOpen}
        setMoodsOpen={setMoodsOpen}
        moodCounts={moodCounts}
      />

      {/* Main Content */}
      <div className="flex flex-1 flex-col overflow-hidden">
        {/* Top Bar */}
      <AppTopBar
        navIndex={navIndex}
        goBack={goBack}
        goForward={goForward}
        navHistory={navHistory}
        refreshingPage={refreshingPage}
        handleRefreshPage={handleRefreshPage}
        selectedId={selectedId}
        discoverDetailTarget={discoverDetailTarget}
        directorTarget={directorTarget}
        tab={tab}
        selectedListId={selectedListId}
        activeListSummary={activeListSummary}
        watchStatus={watchStatus}
        mood={mood}
        libraryType={libraryType}
        downloadsTypeFilter={downloadsTypeFilter}
        setDownloadsTypeFilter={setDownloadsTypeFilter}
        mediaTypeFilter={mediaTypeFilter}
        setMediaTypeFilter={setMediaTypeFilter}
        allItems={allItems}
        filteredItems={filteredItems}
        setAddFolderOpen={setAddFolderOpen}
        handleRandomPick={handleRandomPick}
        notifRef={notifRef}
        notifOpen={notifOpen}
        setNotifOpen={setNotifOpen}
        unreadNotifications={unreadNotifications}
        checkingNotifications={checkingNotifications}
        setCheckingNotifications={setCheckingNotifications}
        queryClient={queryClient}
        availableNotifications={availableNotifications}
        openDiscoverDetail={openDiscoverDetail}
        aiOpen={aiOpen}
        setAiOpen={setAiOpen}
        switchTab={switchTab}
      />

        {/* Scrollable Body */}
        <main
          ref={mainRef}
          onClick={() => {
            if (selectionMode) clearSelection();
          }}
          className={cn(
            "relative z-20 flex-1",
            directorTarget === null && selectedId === null && tab === "library" && viewMode === "table"
              ? "flex flex-col overflow-hidden p-6"
              : directorTarget === null && selectedId === null && discoverDetailTarget === null && tab === "settings"
                ? "flex overflow-hidden"
                : selectedId !== null || discoverDetailTarget !== null
                  ? "overflow-y-auto scroll-gutter-stable"
                  : "overflow-y-auto scroll-gutter-stable p-6",
          )}
        >
          <Suspense
            fallback={
              tab === "settings" ? (
                <SettingsSkeleton />
              ) : (
                <MediaGridSkeleton count={12} showSectionTitle />
              )
            }
          >
          {selectedId !== null || discoverDetailTarget !== null ? (
            <MediaDetailView
              mediaId={selectedId}
              discoverTarget={discoverDetailTarget}
              targetLogId={targetLogId}
              downloadTarget={detailDownloadTarget}
              onDownloadTargetConsumed={() => setDetailDownloadTarget(null)}
              onBack={goBack}
              onFilterByDirector={openDirectorPage}
              onFilterByGenre={openGenreFilter}
            />
          ) : directorTarget !== null ? (
            <DirectorView
              directorName={directorTarget}
              mediaType={mediaTypeFilter}
              onBack={goBack}
              onOpenMedia={(id) => openDetail(id)}
              onOpenDiscoverDetail={openDiscoverDetail}
              onLibraryContextMenu={(e, mediaId) => {
                const found = allItems.find((i) => i.id === mediaId);
                if (found) setContextMenu({ x: e.clientX, y: e.clientY, item: found });
              }}
              onDiscoverContextMenu={openDiscoverContextMenu}
            />
          ) : tab === "discover" ? (
            <DiscoverView
              mediaType={mediaTypeFilter}
              query={discoverQuery}
              onQueryChange={setDiscoverQuery}
              submittedQuery={discoverSubmitted}
              onSubmitQuery={(q) => setDiscoverSubmitted(q)}
              onOpenSettings={() => {
                setSettingsSection("yts");
                switchTab("settings");
              }}
              onOpenMedia={(id) => openDetail(id)}
              onOpenDiscoverDetail={openDiscoverDetail}
              onOpenDirector={openDirectorPage}
              onLibraryContextMenu={(e, mediaId) => {
                const found = allItems.find((i) => i.id === mediaId);
                if (found) setContextMenu({ x: e.clientX, y: e.clientY, item: found });
              }}
              onDiscoverContextMenu={openDiscoverContextMenu}
            />
          ) : tab === "diary" ? (
            <DiaryView
              mediaType={mediaTypeFilter}
              onOpenDetail={(id, entryId) => openDetail(id, entryId)}
            />
          ) : tab === "entries" ? (
            <EntriesView
              mediaType={mediaTypeFilter}
              onOpenDetail={(id, entryId) => openDetail(id, entryId)}
            />
          ) : tab === "lists" ? (
            selectedListId !== null ? (
              <ListDetailView
                listId={selectedListId}
                mediaType={mediaTypeFilter}
                onBack={() => setSelectedListId(null)}
                onOpenTitle={(id) => openDetail(id)}
                onOpenPerson={(name) => openDirectorPage(name)}
                onOpenList={(id) => setSelectedListId(id)}
                onQuickPlay={handleQuickPlay}
                findDownloadForItem={findDownloadForItem}
                onContextMenu={(e, item) =>
                  setContextMenu({ x: e.clientX, y: e.clientY, item })
                }
                wishlistKeySet={wishlistKeySet}
              />
            ) : (
              <ListsView
                onOpenList={(id) => setSelectedListId(id)}
                onOpenImportIntoList={() => {
                  switchTab("settings");
                }}
              />
            )
          ) : tab === "stats" ? (
            <StatsView
              mediaType={mediaTypeFilter}
              onOpenStatus={(status) => {
                setSelectedId(null);
                setWatchStatus(status);
                setTab("library");
              }}
              onOpenTier={(t) => {
                setSelectedId(null);
                setTierFilter(t);
                setWatchStatus("all");
                setTab("library");
              }}
              onOpenGenre={(g) => openGenreFilter(g)}
              onOpenDirector={(d) => openDirectorPage(d)}
            />
          ) : tab === "wishlist" ? (
            <WantToDownloadView
              mediaType={mediaTypeFilter}
              searchText={wishlistSearch}
              onSearchChange={setWishlistSearch}
              onOpenDetail={(id) => openDetail(id)}
              onOpenDiscoverDetail={openDiscoverDetail}
              onOpenDirector={openDirectorPage}
              onLibraryContextMenu={(e, tmdbId, mt) => {
                const found = allItems.find((i) => i.tmdb_id === tmdbId && i.media_type === mt);
                if (found) {
                  setContextMenu({ x: e.clientX, y: e.clientY, item: found });
                  return true;
                }
                return false;
              }}
            />
          ) : tab === "downloads" ? (
            <DownloadsView
              mediaType={mediaTypeFilter}
              typeFilter={downloadsTypeFilter}
              onTypeFilterChange={setDownloadsTypeFilter}
              searchText={downloadsSearch}
              onSearchChange={setDownloadsSearch}
              onOpenSettings={() => {
                setSettingsSection("torrents");
                switchTab("settings");
              }}
              onOpenMedia={(id) => openDetail(id)}
              onOpenDiscoverDetail={openDiscoverDetail}
              onOpenYts={() => switchTab("discover")}
              onOpenDirector={openDirectorPage}
            />
          ) : tab === "settings" ? (
            <SettingsView
              scanTarget={scanTarget}
              onStartScan={handleScan}
              onRematchUnmatched={handleRematchUnmatched}
              focusSection={settingsSection}
              onFocusedSection={() => setSettingsSection(null)}
              onProfileChanged={runProfileTransition}
              onOpenAddProfile={() => setAddProfileOpen(true)}
              onOpenOnboarding={() => setOnboardingOpen(true)}
            />
          ) : tab === "directors" ? (
            <DirectorsView
              items={allItems}
              mediaType="all"
              onOpenDirector={openDirectorPage}
            />
          ) : null}
          </Suspense>
          {selectedId === null &&
          discoverDetailTarget === null &&
          directorTarget === null &&
          tab === "home" ? (
      <HomePage
        isLoading={isLoading}
        allItems={allItems}
        folders={folders}
        setTab={setTab}
        scanning={scanning}
        handleScan={handleScan}
        settings={settings}
        aiOpen={aiOpen}
        handleQuickPlay={handleQuickPlay}
        openDetail={openDetail}
        toWatchItems={toWatchItems}
        rewatchItems={rewatchItems}
        recentlyAdded={recentlyAdded}
        gridClass={gridClass}
        wishlistKeySet={wishlistKeySet}
        findDownloadForItem={findDownloadForItem}
        setContextMenu={setContextMenu}
        filterByYear={filterByYear}
        filterByDirector={filterByDirector}
        filterByGenre={filterByGenre}
        selectionMode={selectionMode}
        selectedIds={selectedIds}
        toggleSelectId={toggleSelectId}
        setLibraryType={setLibraryType}
        switchTab={switchTab}
      />
          ) : selectedId === null &&
            discoverDetailTarget === null &&
            directorTarget === null &&
            tab === "library" ? (
      <LibraryPage
        viewMode={viewMode}
        search={search}
        setSearch={setSearch}
        hasActiveFilters={hasActiveFilters}
        clearFilters={clearFilters}
        updateViewMode={updateViewMode}
        setLibraryType={setLibraryType}
        setMediaTypeFilter={setMediaTypeFilter}
        dimWatched={dimWatched}
        toggleDimWatched={toggleDimWatched}
        selectionMode={selectionMode}
        clearSelection={clearSelection}
        setSelectionMode={setSelectionMode}
        aiOpen={aiOpen}
        showInlineStatusFilter={showInlineStatusFilter}
        moodWatchStatus={moodWatchStatus}
        setMoodWatchStatus={setMoodWatchStatus}
        libraryPresence={libraryPresence}
        setLibraryPresence={setLibraryPresence}
        tierFilter={tierFilter}
        setTierFilter={setTierFilter}
        genres={genres}
        setGenres={setGenres}
        filterOptions={filterOptions}
        year={year}
        setYear={setYear}
        languageFilter={languageFilter}
        setLanguageFilter={setLanguageFilter}
        languageSelectOptions={languageSelectOptions}
        countryFilter={countryFilter}
        setCountryFilter={setCountryFilter}
        countrySelectOptions={countrySelectOptions}
        sortBy={sortBy}
        setSortBy={setSortBy}
        effectiveWatchStatus={effectiveWatchStatus}
        libraryMediaTypeFilter={libraryMediaTypeFilter}
        filtersPopoverRef={filtersPopoverRef}
        filtersPopoverOpen={filtersPopoverOpen}
        setFiltersPopoverOpen={setFiltersPopoverOpen}
        isLoading={isLoading}
        sortedItems={sortedItems}
        paginatedItems={paginatedItems}
        sortField={sortField}
        sortDir={sortDir}
        openDetail={openDetail}
        handleQuickPlay={handleQuickPlay}
        setContextMenu={setContextMenu}
        selectedIds={selectedIds}
        toggleSelectId={toggleSelectId}
        isLibraryTypePage={isLibraryTypePage}
        switchTab={switchTab}
        filterByYear={filterByYear}
        filterByDirector={filterByDirector}
        filterByGenre={filterByGenre}
        gridClass={gridClass}
        wishlistKeySet={wishlistKeySet}
        findDownloadForItem={findDownloadForItem}
        safePage={safePage}
        totalPages={totalPages}
        pageSize={pageSize}
        setPage={setPage}
      />
          ) : null}
        </main>
      </div>

      <Suspense fallback={null}>
        <AiAdvisorSidebar
          open={aiOpen}
          onClose={() => setAiOpen(false)}
          allItems={allItems}
          hasApiKey={Boolean(settings?.gemini_api_key?.trim())}
          onSelectMedia={(id) => openDetail(id)}
          onPlayFile={handleQuickPlay}
          onOpenSettings={() => switchTab("settings")}
          selectedIds={Array.from(selectedIds)}
          aiMoodTrigger={aiMoodTrigger}
          onMoodsApplied={async (count) => {
            await refreshAllLists();
            setScanProgress({
              stage: "done",
              message: `Applied ${count} AI mood update${count === 1 ? "" : "s"}`,
              current: count,
              total: count,
            });
            setTimeout(() => setScanProgress(null), 4000);
          }}
        />
      </Suspense>
      </div>

      <Suspense fallback={null}>
        <CommandSearch
          open={cmdOpen}
          onOpenChange={setCmdOpen}
          items={searchableItems}
          onSelect={(item) => openDetail(item.id)}
          onOpenDiscoverDetail={openDiscoverDetail}
          onOpenDirector={openDirectorPage}
        />
      </Suspense>

      {/* Right-click Context Menu */}
      <AppContextMenu
        contextMenu={contextMenu}
        handleQuickPlay={handleQuickPlay}
        setFixMatchItem={setFixMatchItem}
        setChangePosterItem={setChangePosterItem}
        handleRematchItems={handleRematchItems}
        refreshAllLists={refreshAllLists}
        setLogTarget={setLogTarget}
        setAddToListTarget={setAddToListTarget}
        tab={tab}
        selectedListId={selectedListId}
        queryClient={queryClient}
        selectedIds={selectedIds}
        openDiscoverDetail={openDiscoverDetail}
        openDirectorPage={openDirectorPage}
        settings={settings}
        setScanProgress={setScanProgress}
        toggleSelectId={toggleSelectId}
        handleRemoveFromLibrary={handleRemoveFromLibrary}
        openDiskDeleteConfirm={openDiskDeleteConfirm}
        setContextMenu={setContextMenu}
      />

      <AppDialogs
        fixMatchItem={fixMatchItem}
        setFixMatchItem={setFixMatchItem}
        refreshAllLists={refreshAllLists}
        addFolderOpen={addFolderOpen}
        setAddFolderOpen={setAddFolderOpen}
        tab={tab}
        libraryMediaTypeFilter={libraryMediaTypeFilter}
        mediaTypeFilter={mediaTypeFilter}
        openDetail={openDetail}
        externalTorrentSource={externalTorrentSource}
        setExternalTorrentSource={setExternalTorrentSource}
        setExternalTorrentQueue={setExternalTorrentQueue}
        queryClient={queryClient}
        switchTab={switchTab}
        logTarget={logTarget}
        globalLogOpen={globalLogOpen}
        setLogTarget={setLogTarget}
        setGlobalLogOpen={setGlobalLogOpen}
        changePosterItem={changePosterItem}
        setChangePosterItem={setChangePosterItem}
        EntryComposerDialog={EntryComposerDialog}
        addProfileOpen={addProfileOpen}
        setAddProfileOpen={setAddProfileOpen}
        activeProfile={activeProfile}
        handleCreateProfile={handleCreateProfile}
        onboardingOpen={onboardingOpen}
        setOnboardingOpen={setOnboardingOpen}
        settings={settings}
        folders={folders}
        handleScan={handleScan}
        markOnboardingCompleted={markOnboardingCompleted}
        switchingProfile={switchingProfile}
      />

      {/* Floating Multi-Action Bar */}
      <FloatingActionBar
        selectionMode={selectionMode}
        tab={tab}
        filteredItems={filteredItems}
        allItems={allItems}
        selectedIds={selectedIds}
        bulkBusy={bulkBusy}
        setSelectedIds={setSelectedIds}
        lastSelectedIdRef={lastSelectedIdRef}
        scanning={scanning}
        handleRematchItems={handleRematchItems}
        scanProgress={scanProgress}
        setScanProgress={setScanProgress}
        handleBulkTrackStatus={handleBulkTrackStatus}
        handleBulkPlannedPriority={handleBulkPlannedPriority}
        handleBulkTier={handleBulkTier}
        settings={settings}
        setAiOpen={setAiOpen}
        setAiMoodTrigger={setAiMoodTrigger}
        setAddToListTarget={setAddToListTarget}
        handleBulkClearTracking={handleBulkClearTracking}
        handleRemoveFromLibrary={handleRemoveFromLibrary}
        openDiskDeleteConfirm={openDiskDeleteConfirm}
        clearSelection={clearSelection}
      />

      {/* Persistent Scan Progress Toast */}
      <AddToListPrompt
        addToListTarget={addToListTarget}
        setAddToListTarget={setAddToListTarget}
        setSelectedId={setSelectedId}
        setDiscoverDetailTarget={setDiscoverDetailTarget}
        setDirectorTarget={setDirectorTarget}
        setSelectedListId={setSelectedListId}
        switchTab={switchTab}
      />
      <ScanProgressToast
        scanProgress={scanProgress}
        setScanProgress={setScanProgress}
      />
      {/* Update Available Dialog */}
      <UpdateAvailableDialog
        availableUpdate={availableUpdate}
        updateDialogOpen={updateDialogOpen}
        setUpdateDialogOpen={setUpdateDialogOpen}
        installingUpdate={installingUpdate}
        setInstallingUpdate={setInstallingUpdate}
        updateError={updateError}
        setUpdateError={setUpdateError}
      />
      <DeleteDiskDialog
        diskDeleteTarget={diskDeleteTarget}
        setDiskDeleteTarget={setDiskDeleteTarget}
        bulkBusy={bulkBusy}
        handleDeleteFromDisk={handleDeleteFromDisk}
      />
      <ToastHost />
    </div>
  );
}

/**
 * Routes on the Tauri window label: the dedicated `player` window renders the
 * player shell, the two transparent fullscreen chrome overlay windows render
 * only their bar (Round 5), and every other window renders the main app.
 */
function WindowRouter() {
  const label = getCurrentWindow().label;
  if (label === "player") return <PlayerWindow />;
  if (label === "player-chrome-header") return <PlayerChromeOverlay role="header" />;
  if (label === "player-chrome-footer") return <PlayerChromeOverlay role="footer" />;
  return <App />;
}

export default WindowRouter;
