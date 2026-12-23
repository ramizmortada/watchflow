import {
  Suspense,
  lazy,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { listen } from "@tauri-apps/api/event";
import { getVersion } from "@tauri-apps/api/app";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { openUrl } from "@tauri-apps/plugin-opener";
import { check, type Update } from "@tauri-apps/plugin-updater";
import {
  AppWindow,
  BarChart3,
  Bell,
  Bookmark,
  CalendarDays,
  Check,
  CheckCheck,
  CheckCircle2,
  CheckSquare,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  CircleDashed,
  CloudRain,
  Compass,
  Copy,
  Download,
  Eye,
  EyeOff,
  Film,
  Flame,
  FolderCheck,
  FolderOpen,
  FolderPlus,
  Gamepad2,
  Home as HomeIcon,
  Layers,
  LayoutGrid,
  LayoutList,
  Library,
  ListPlus,
  Loader2,
  MessageSquare,
  Minus,
  Pause,
  PauseCircle,
  Play,
  Plus,
  RefreshCw,
  RotateCcw,
  Search,
  Settings,
  Dices,
  SlidersHorizontal,
  Sparkles,
  Square,
  Star,
  Sun,
  Table2,
  Trash,
  Trash2,
  Tv,
  User,
  UserPlus,
  Users,
  X,
  XCircle,
} from "lucide-react";
import { api, localImageUrl } from "@/lib/api";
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
import { PlannedPriorityIcon, TierFilterSelect, TierIcon } from "@/components/ui/tier-badge";
import { TIERS, TIER_CONFIG } from "@/lib/tiers";
import { scoreFields } from "@/lib/fuzzy";
import { mediaFuzzyFields } from "@/lib/search";
import {
  GITHUB_RELEASES_URL,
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
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Select } from "@/components/ui/select";
import { Tooltip } from "@/components/ui/tooltip";
import { ToastHost, showAppToast } from "@/components/ui/toast";
import { collectVisibleAvailabilityTargets } from "@/lib/visibleAvailability";
import { runPageAvailabilityRecheck } from "@/lib/useTitleAvailability";
import { isKeyCaptureActive } from "@/lib/ui/keyCapture";
import { PaginationBar } from "@/components/ui/pagination-bar";
import { YearDecadePicker } from "@/components/ui/year-decade-picker";
import { GenreMultiSelect } from "@/components/ui/genre-multi-select";
import { StatusFilterSelect } from "@/components/ui/status-filter-select";
import { FacetCombobox } from "@/components/ui/facet-combobox";
import {
  StorageFilterSelect,
  type StorageFilter,
} from "@/components/ui/storage-filter-select";
import { MediaCard, mediaFromLibraryItem } from "@/components/MediaCard";
import { HomeShelf } from "@/components/HomeShelf";
import { MediaGridSkeleton, SettingsSkeleton } from "@/components/ui/skeleton";
import {
  MediaTable,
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
import { MediaContextMenu } from "@/components/MediaContextMenu";
import { FixMatchDialog } from "@/components/FixMatchDialog";
import { AddTitleFolderDialog } from "@/components/AddTitleFolderDialog";
import { AddProfileDialog } from "@/components/AddProfileDialog";
import { OnboardingDialog } from "@/components/OnboardingDialog";
import { AddExternalTorrentDialog } from "@/components/AddExternalTorrentDialog";
import { ListsView } from "@/components/ListsView";
import { ListDetailView } from "@/components/ListDetailView";
import { AddToListDialog } from "@/components/AddToListDialog";
import { StatsView } from "@/components/StatsView";
import { ChangePosterDialog } from "@/components/ChangePosterDialog";
import { DeleteConfirmDialog } from "@/components/DeleteConfirmDialog";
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

type NavTab = "home" | "library" | "diary" | "entries" | "lists" | "stats" | "directors" | "discover" | "wishlist" | "downloads" | "settings";
type MediaTypeFilter = "all" | "movie" | "tv";
type ViewMode = "table" | "medium";

const FILTERS_STORAGE_KEY = "watchflow_filters";

interface SavedFilters {
  tab: NavTab;
  /** Header All / Movies / Shows filter — shared by every page that shows it. */
  mediaTypeFilter: MediaTypeFilter;
  /** Sidebar Movies / Shows library page type — separate from the header filter. */
  libraryType: MediaTypeFilter;
  search: string;
  genres: string[];
  director: string;
  year: string;
  watchStatus: string;
  moodWatchStatus: string;
  mood: string;
  libraryPresence: StorageFilter;
  tierFilter: "all" | Tier | "unrated";
  sortBy: `${SortField}:${SortDirection}`;
  language: string;
  country: string;
}

function loadSavedFilters(): SavedFilters {
  const defaults: SavedFilters = {
    tab: "home",
    mediaTypeFilter: "all",
    libraryType: "all",
    search: "",
    genres: [],
    director: "all",
    year: "all",
    watchStatus: "all",
    moodWatchStatus: "all",
    mood: "all",
    libraryPresence: "all",
    tierFilter: "all",
    sortBy: "added_at:desc",
    language: "all",
    country: "all",
  };
  try {
    const raw = localStorage.getItem(FILTERS_STORAGE_KEY);
    if (!raw) return defaults;
    const parsed = JSON.parse(raw) as Partial<SavedFilters> & { genre?: string };
    const tab: NavTab = parsed.tab === "library" ? "library" : "home";
    const mediaTypeFilter: MediaTypeFilter =
      parsed.mediaTypeFilter === "movie" || parsed.mediaTypeFilter === "tv"
        ? parsed.mediaTypeFilter
        : "all";
    const libraryType: MediaTypeFilter =
      parsed.libraryType === "movie" || parsed.libraryType === "tv"
        ? parsed.libraryType
        : "all";
    const rawStatus = typeof parsed.watchStatus === "string" ? parsed.watchStatus : "all";
    const watchStatus = rawStatus === "up_next" ? "to_watch" : rawStatus;
    const moodWatchStatus =
      typeof parsed.moodWatchStatus === "string" ? parsed.moodWatchStatus : "all";
    const sortBy =
      typeof parsed.sortBy === "string" && parsed.sortBy.includes(":")
        ? (parsed.sortBy as `${SortField}:${SortDirection}`)
        : watchStatus === "watched"
          ? "last_watched_at:desc"
          : "added_at:desc";
    const genres = Array.isArray(parsed.genres)
      ? parsed.genres.filter((g): g is string => typeof g === "string")
      : typeof parsed.genre === "string" && parsed.genre !== "all"
        ? [parsed.genre]
        : [];
    return {
      tab,
      mediaTypeFilter,
      libraryType,
      search: typeof parsed.search === "string" ? parsed.search : "",
      genres,
      director: typeof parsed.director === "string" ? parsed.director : "all",
      year: typeof parsed.year === "string" ? parsed.year : "all",
      watchStatus,
      moodWatchStatus,
      mood: typeof parsed.mood === "string" ? parsed.mood : "all",
      // Old saved values used the backend library_presence names.
      libraryPresence: (() => {
        const p = parsed.libraryPresence as string | undefined;
        if (p === "on_disk" || p === "in_library") return "on_disk";
        if (p === "not_on_disk" || p === "not_in_library") return "not_on_disk";
        if (p === "downloads" || p === "wishlist") return p;
        return "all";
      })(),
      tierFilter:
        parsed.tierFilter === "favorite" ||
        parsed.tierFilter === "loved" ||
        parsed.tierFilter === "liked" ||
        parsed.tierFilter === "mixed" ||
        parsed.tierFilter === "disliked" ||
        parsed.tierFilter === "unrated"
          ? parsed.tierFilter
          : "all",
      sortBy,
      language: typeof parsed.language === "string" ? parsed.language : "all",
      country: typeof parsed.country === "string" ? parsed.country : "all",
    };
  } catch {
    return defaults;
  }
}

type NavEntry = {
  tab: NavTab;
  selectedId: number | null;
  discoverDetailTarget: DiscoverDetailTarget | null;
  directorTarget: string | null;
  scrollTop?: number;
};

type DownloadsTypeFilter =
  | "everything"
  | "movie"
  | "tv"
  | "game"
  | "program"
  | "other";

const DOWNLOADS_TYPE_FILTERS: readonly DownloadsTypeFilter[] = [
  "everything",
  "movie",
  "tv",
  "game",
  "program",
  "other",
];

function loadDownloadsTypeFilter(): DownloadsTypeFilter {
  try {
    const raw = localStorage.getItem("watchflow_downloads_filters");
    if (!raw) return "everything";
    const v = (JSON.parse(raw) as { mediaTypeFilter?: unknown }).mediaTypeFilter;
    if (typeof v === "string" && (DOWNLOADS_TYPE_FILTERS as readonly string[]).includes(v)) {
      return v as DownloadsTypeFilter;
    }
  } catch {
    // ignore storage errors
  }
  return "everything";
}

const LAST_PAGE_KEY = "watchflow_last_page_v1";

function loadLastPage(fallbackTab: NavTab): NavEntry {
  try {
    const raw = localStorage.getItem(LAST_PAGE_KEY);
    if (!raw) {
      return { tab: fallbackTab, selectedId: null, discoverDetailTarget: null, directorTarget: null };
    }
    const parsed = JSON.parse(raw) as Partial<NavEntry>;
    const validTabs: NavTab[] = ["home", "library", "lists", "stats", "directors", "discover", "wishlist", "downloads", "settings"];
    const tab = parsed.tab && validTabs.includes(parsed.tab) ? parsed.tab : fallbackTab;
    const selectedId = typeof parsed.selectedId === "number" ? parsed.selectedId : null;
    const directorTarget = typeof parsed.directorTarget === "string" && parsed.directorTarget.trim() ? parsed.directorTarget : null;
    const discoverDetailTarget =
      parsed.discoverDetailTarget &&
      typeof parsed.discoverDetailTarget.tmdbId === "number" &&
      (parsed.discoverDetailTarget.mediaType === "movie" || parsed.discoverDetailTarget.mediaType === "tv") &&
      typeof parsed.discoverDetailTarget.title === "string"
        ? parsed.discoverDetailTarget
        : null;
    return {
      tab,
      selectedId,
      discoverDetailTarget,
      directorTarget,
      scrollTop: typeof parsed.scrollTop === "number" ? parsed.scrollTop : 0,
    };
  } catch {
    return { tab: fallbackTab, selectedId: null, discoverDetailTarget: null, directorTarget: null };
  }
}

/** Mood pages: shared by the sidebar list and the header page pill. */
const MOOD_PAGES = [
  { id: "light", label: "Light", hint: "Effortless / Playful", Icon: Sun, color: "text-amber-300" },
  { id: "heavy", label: "Heavy", hint: "Emotional / Reflective", Icon: CloudRain, color: "text-blue-400" },
  { id: "intense", label: "Intense", hint: "Visceral / Adrenaline", Icon: Flame, color: "text-rose-400" },
  { id: "curious", label: "Curious", hint: "Mental / Investigative", Icon: Compass, color: "text-teal-400" },
  { id: "uncategorized", label: "Uncategorized", hint: "Needs mood sorting", Icon: CircleDashed, color: "text-[hsl(var(--muted-foreground))]" },
] as const;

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
      <div
        data-tauri-drag-region
        className="flex h-10 shrink-0 select-none items-center justify-between gap-4 border-b border-[hsl(var(--border))] bg-[hsl(var(--sidebar))] pl-4 pr-2"
      >
        <div
          data-tauri-drag-region
          className="flex min-w-0 items-center gap-3"
        >
          <img
            src="/full-logo.svg"
            alt="Watchflow"
            draggable={false}
            data-tauri-drag-region
            className="h-4 w-auto shrink-0 select-none"
          />
          {(appVersion || downloadStats) && (
            <div className="inline-flex h-6 shrink-0 items-center overflow-hidden rounded-md border border-[hsl(var(--border))] bg-white/[0.03] text-[11px] leading-none text-[hsl(var(--muted-foreground))]">
              {appVersion && (
                <span
                  data-tauri-drag-region
                  className="flex h-full items-center px-2.5 font-mono font-medium tabular-nums"
                >
                  v{appVersion}
                </span>
              )}
              {appVersion && downloadStats && (
                <span
                  aria-hidden="true"
                  className="h-3.5 w-px shrink-0 bg-[hsl(var(--border))]"
                />
              )}
              {downloadStats && (
                <Tooltip
                  content={`${downloadStats.installers.toLocaleString()} installer downloads across ${downloadStats.releases} GitHub releases`}
                  side="bottom"
                  className="h-full"
                >
                  <button
                    type="button"
                    onClick={() => openUrl(GITHUB_RELEASES_URL).catch(() => {})}
                    aria-label="Open GitHub releases"
                    className="inline-flex h-full items-center gap-1.5 px-2 font-mono font-medium transition-colors hover:bg-white/[0.06] hover:text-[hsl(var(--foreground))] cursor-pointer"
                  >
                    <Download className="h-3 w-3 shrink-0" strokeWidth={1.75} />
                    <span className="tabular-nums">
                      {downloadStats.installers.toLocaleString()}
                    </span>
                  </button>
                </Tooltip>
              )}
            </div>
          )}
        </div>

        <div className="flex shrink-0 items-center gap-2.5">
          {profilesManifest && (
            <div ref={profileMenuRef} className="relative">
              <button
                type="button"
                onClick={() => setProfileMenuOpen((v) => !v)}
                className="inline-flex h-6 shrink-0 items-center gap-1.5 rounded-full border border-[hsl(var(--border))] bg-white/[0.03] px-2.5 text-[11px] leading-none text-[hsl(var(--muted-foreground))] transition-colors hover:bg-white/[0.07] hover:text-[hsl(var(--foreground))] cursor-pointer"
                title="Switch profile"
              >
                <Users className="h-3 w-3 shrink-0" strokeWidth={1.75} />
                <span className="max-w-[110px] truncate font-medium text-[hsl(var(--foreground))]">
                  {activeProfile?.name ?? "Default"}
                </span>
                <ChevronDown className="h-3 w-3 shrink-0 opacity-70" />
              </button>

              {profileMenuOpen && (
                <div className="absolute right-0 top-full z-50 mt-1.5 w-56 overflow-hidden rounded-xl border border-[hsl(var(--border))] bg-[hsl(var(--card))] shadow-xl">
                  <div className="border-b border-[hsl(var(--border))] px-3 py-2 text-[10px] font-semibold uppercase tracking-wider text-[hsl(var(--muted-foreground))]">
                    Profiles
                  </div>
                  <div className="max-h-60 overflow-y-auto py-1">
                    {profilesManifest.profiles.map((p) => {
                      const isActive = p.id === profilesManifest.active_profile_id;
                      return (
                        <button
                          key={p.id}
                          type="button"
                          onClick={() => handleSwitchProfile(p.id)}
                          className={cn(
                            "flex w-full items-center justify-between gap-2 px-3 py-1.5 text-left text-xs transition-colors cursor-pointer",
                            isActive
                              ? "bg-white/[0.06] font-medium text-[hsl(var(--foreground))]"
                              : "text-[hsl(var(--muted-foreground))] hover:bg-white/[0.04] hover:text-[hsl(var(--foreground))]",
                          )}
                        >
                          <span className="truncate">{p.name}</span>
                          {isActive && <Check className="h-3.5 w-3.5 shrink-0 text-emerald-400" />}
                        </button>
                      );
                    })}
                  </div>
                  <div className="border-t border-[hsl(var(--border))] p-1">
                    <button
                      type="button"
                      onClick={() => {
                        setProfileMenuOpen(false);
                        setAddProfileOpen(true);
                      }}
                      className="flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-xs font-medium text-[hsl(var(--foreground))] transition-colors hover:bg-white/[0.06] cursor-pointer"
                    >
                      <UserPlus className="h-3.5 w-3.5 text-emerald-400" />
                      Add Profile
                    </button>
                  </div>
                </div>
              )}
            </div>
          )}

          {availableUpdate ? (
            <button
              type="button"
              onClick={() => setUpdateDialogOpen(true)}
              className="inline-flex h-6 shrink-0 items-center gap-1.5 rounded-full border border-[hsl(var(--primary))]/25 bg-[hsl(var(--primary))]/15 px-2.5 text-[11px] font-medium leading-none text-[hsl(var(--primary))] hover:bg-[hsl(var(--primary))]/25 cursor-pointer"
            >
              <Download className="h-3 w-3 shrink-0" strokeWidth={1.75} />
              Update v{availableUpdate.version}
            </button>
          ) : (
            <button
              type="button"
              disabled={checkingUpdate}
              onClick={async () => {
                setCheckingUpdate(true);
                setUpdateUpToDateFlash(false);
                try {
                  const upd = await check();
                  if (upd) {
                    setAvailableUpdate(upd);
                    setUpdateDialogOpen(true);
                  } else {
                    setUpdateUpToDateFlash(true);
                    setTimeout(() => setUpdateUpToDateFlash(false), 3000);
                  }
                } catch {
                  setUpdateUpToDateFlash(true);
                  setTimeout(() => setUpdateUpToDateFlash(false), 3000);
                } finally {
                  setCheckingUpdate(false);
                }
              }}
              className="inline-flex h-6 shrink-0 items-center gap-1.5 rounded-full border border-[hsl(var(--border))] bg-white/[0.03] px-2.5 text-[11px] leading-none text-[hsl(var(--muted-foreground))] transition-colors hover:bg-white/[0.07] hover:text-[hsl(var(--foreground))] disabled:opacity-60 cursor-pointer"
            >
              {checkingUpdate ? (
                <>
                  <Loader2 className="h-3 w-3 animate-spin shrink-0" />
                  Checking...
                </>
              ) : updateUpToDateFlash ? (
                <>
                  <span className="h-1.5 w-1.5 rounded-full bg-[#4cc38a]" />
                  Up to date
                </>
              ) : (
                <>
                  <RefreshCw className="h-3 w-3 shrink-0" strokeWidth={1.75} />
                  Check for update
                </>
              )}
            </button>
          )}
          <div className="flex items-center gap-0.5">
            <Tooltip content="Minimize" side="bottom">
              <button
                type="button"
                aria-label="Minimize"
                onClick={() => appWindow.minimize()}
                className="flex h-7 w-9 items-center justify-center rounded-md text-[hsl(var(--muted-foreground))] hover:bg-[hsl(var(--accent))] hover:text-[hsl(var(--foreground))] cursor-pointer"
              >
                <Minus className="h-3.5 w-3.5" />
              </button>
            </Tooltip>
            <Tooltip content={isMaximized ? "Restore" : "Maximize"} side="bottom">
              <button
                type="button"
                aria-label={isMaximized ? "Restore" : "Maximize"}
                onClick={() => appWindow.toggleMaximize()}
                className="flex h-7 w-9 items-center justify-center rounded-md text-[hsl(var(--muted-foreground))] hover:bg-[hsl(var(--accent))] hover:text-[hsl(var(--foreground))] cursor-pointer"
              >
                {isMaximized ? (
                  <Copy className="h-3 w-3 -scale-x-100" />
                ) : (
                  <Square className="h-3 w-3" />
                )}
              </button>
            </Tooltip>
            <Tooltip content="Close" side="bottom">
              <button
                type="button"
                aria-label="Close"
                onClick={() => appWindow.close()}
                className="flex h-7 w-9 items-center justify-center rounded-md text-[hsl(var(--muted-foreground))] hover:bg-red-500/80 hover:text-white cursor-pointer"
              >
                <X className="h-3.5 w-3.5" />
              </button>
            </Tooltip>
          </div>
        </div>
      </div>

      <div className="flex flex-1 overflow-hidden">
        {/* Sidebar */}
        <aside className="flex w-[272px] shrink-0 flex-col border-r border-[hsl(var(--border))] bg-[hsl(var(--sidebar))]">
          {/* Sidebar Quick Search + Add Entry (+) */}
          <div className="flex h-16 shrink-0 items-center gap-2 border-b border-[hsl(var(--border))] px-3">
            <button
              type="button"
              onClick={() => setCmdOpen(true)}
              className="flex h-9 min-w-0 flex-1 items-center justify-between rounded-lg border border-[hsl(var(--border))] bg-[hsl(var(--card))] px-3 text-sm text-[hsl(var(--muted-foreground))] transition-colors duration-150 hover:border-white/15 hover:text-[hsl(var(--foreground))] cursor-pointer"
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
            <Tooltip content="Add Entry (Log / Review)" side="bottom">
              <Button
                type="button"
                size="icon"
                aria-label="Add Entry"
                className="h-9 w-[45px] shrink-0"
                onClick={() => {
                  setLogTarget(null);
                  setGlobalLogOpen(true);
                }}
              >
                <Plus className="h-4 w-4" />
              </Button>
            </Tooltip>
          </div>

          {/* Utility Icon Row: Home, Discover, Notifying, Downloads, Settings */}
          <div className="grid h-16 shrink-0 grid-cols-5 items-center gap-1.5 border-b border-[hsl(var(--border))] px-3">
            {(
              [
                {
                  id: "home" as const,
                  label: "Home",
                  Icon: HomeIcon,
                  badge: 0,
                  highlight: false,
                },
                {
                  id: "discover" as const,
                  label: "Discover",
                  Icon: Compass,
                  badge: 0,
                  highlight: false,
                },
                {
                  id: "wishlist" as const,
                  label: "Notifying",
                  Icon: Bell,
                  badge: unreadNotifications.length,
                  highlight: unreadNotifications.length > 0,
                },
                {
                  id: "downloads" as const,
                  label: "Downloads",
                  Icon: Download,
                  badge: 0,
                  highlight: false,
                },
                {
                  id: "settings" as const,
                  label: "Settings",
                  Icon: Settings,
                  badge: 0,
                  highlight: false,
                },
              ] as const
            ).map(({ id, label, Icon, badge, highlight }) => {
              const active = tab === id && selectedId === null;
              return (
                <Tooltip key={id} content={label} side="bottom">
                  <button
                    type="button"
                    aria-label={label}
                    onClick={() => switchTab(id)}
                    className={cn(
                      "relative flex h-9 w-full items-center justify-center rounded-lg border transition-colors duration-150 cursor-pointer",
                      active
                        ? "border-white/15 bg-gradient-to-b from-white/[0.08] to-white/[0.03] text-[hsl(var(--foreground))] shadow-[inset_0_1px_0_rgba(255,255,255,0.06)]"
                        : "border-[hsl(var(--border))] bg-[hsl(var(--card))]/50 text-[hsl(var(--muted-foreground))] hover:border-white/15 hover:bg-[hsl(var(--accent))]/50 hover:text-[hsl(var(--foreground))]",
                    )}
                  >
                    <Icon className="h-4 w-4 shrink-0" strokeWidth={1.5} />
                    {badge > 0 && (
                      <span
                        className={cn(
                          "absolute right-1.5 top-1 flex h-3.5 min-w-3.5 items-center justify-center rounded-full px-1 font-mono text-[9px] font-semibold leading-none tabular-nums",
                          highlight
                            ? "bg-sky-500 text-zinc-950"
                            : "bg-white/15 text-[hsl(var(--foreground))]",
                        )}
                      >
                        {badge > 99 ? "99+" : badge}
                      </span>
                    )}
                  </button>
                </Tooltip>
              );
            })}
          </div>

          <nav className="flex-1 overflow-y-auto px-3 py-4 [scrollbar-gutter:stable]">
              {/* Priority */}
            <div className="space-y-0.5">
                <button
                  type="button"
                  onClick={() => setPriorityOpen((o) => !o)}
                  className="flex w-full items-center justify-between px-3 py-1 text-[11px] font-semibold uppercase tracking-wider text-[hsl(var(--muted-foreground))] hover:text-[hsl(var(--foreground))] cursor-pointer"
                >
                  <span>Priority</span>
                  {priorityOpen ? (
                    <ChevronDown className="h-3.5 w-3.5" />
                  ) : (
                    <ChevronRight className="h-3.5 w-3.5" />
                  )}
                </button>
                {priorityOpen && (
                  <div className="space-y-0.5">
                    {(
                      [
                        { id: "prio_up_next", prio: "up_next", label: "Up Next", count: priorityCounts.up_next, color: "text-amber-400" },
                        { id: "prio_high", prio: "high", label: "High Priority", count: priorityCounts.high, color: "text-amber-400" },
                        { id: "prio_normal", prio: "normal", label: "Someday", count: priorityCounts.normal, color: "text-amber-400" },
                      ] as const
                    ).map(({ id, prio, label, count, color }) => (
                      <button
                        key={id}
                        onClick={() => switchTab("library", id, "all")}
                        className={cn(
                          "flex h-9 w-full items-center justify-between rounded-lg border px-3 text-sm font-medium transition-colors duration-150 cursor-pointer",
                          tab === "library" && watchStatus === id && mood === "all" && selectedId === null
                            ? "border-white/[0.06] bg-gradient-to-b from-white/[0.06] to-white/[0.02] text-[hsl(var(--foreground))] shadow-[inset_0_1px_0_rgba(255,255,255,0.06)]"
                            : "border-transparent text-[hsl(var(--muted-foreground))] hover:bg-[hsl(var(--accent))]/50 hover:text-[hsl(var(--foreground))]",
                        )}
                      >
                        <span className="flex items-center gap-2.5">
                          <PlannedPriorityIcon priority={prio} className={cn("h-4 w-4 shrink-0", color)} />
                          <span>{label}</span>
                        </span>
                        <span className="font-mono text-xs text-[hsl(var(--muted-foreground))] tabular-nums">
                          {count}
                        </span>
                      </button>
                    ))}
                  </div>
                )}
              </div>

            {/* Status */}
            <div className="space-y-0.5 pt-3">
              <button
                type="button"
                onClick={() => setLibraryOpen((o) => !o)}
                className="flex w-full items-center justify-between px-3 py-1 text-[11px] font-semibold uppercase tracking-wider text-[hsl(var(--muted-foreground))] hover:text-[hsl(var(--foreground))] cursor-pointer"
              >
                <span>Status</span>
                {libraryOpen ? (
                  <ChevronDown className="h-3.5 w-3.5" />
                ) : (
                  <ChevronRight className="h-3.5 w-3.5" />
                )}
              </button>
              {libraryOpen && (
                <div className="space-y-0.5">
                {(
                  [
                    { id: "planned", label: "Planned", Icon: Bookmark, color: "text-amber-400" },
                    { id: "in_progress", label: "Active", Icon: Play, color: "text-sky-400" },
                    { id: "completed", label: "Completed", Icon: CheckCheck, color: "text-[#4cc38a]" },
                    { id: "revisit", label: "To Revisit", Icon: RotateCcw, color: "text-teal-400" },
                    { id: "on_hold", label: "On Hold", Icon: PauseCircle, color: "text-violet-400" },
                    { id: "dropped", label: "Dropped", Icon: XCircle, color: "text-rose-400/80" },
                    { id: "untracked", label: "Untracked", Icon: CircleDashed, color: "text-[hsl(var(--muted-foreground))]" },
                  ] as const
                ).map(({ id, label, Icon, color }) => (
                  <button
                    key={id}
                    onClick={() => switchTab("library", id, "all")}
                    className={cn(
                      "flex h-9 w-full items-center justify-between rounded-lg border px-3 text-sm font-medium transition-colors duration-150 cursor-pointer",
                      tab === "library" && watchStatus === id && mood === "all" && selectedId === null
                        ? "border-white/[0.06] bg-gradient-to-b from-white/[0.06] to-white/[0.02] text-[hsl(var(--foreground))] shadow-[inset_0_1px_0_rgba(255,255,255,0.06)]"
                        : "border-transparent text-[hsl(var(--muted-foreground))] hover:bg-[hsl(var(--accent))]/50 hover:text-[hsl(var(--foreground))]",
                    )}
                  >
                    <span className="flex items-center gap-2.5">
                      <Icon className={cn("h-4 w-4 shrink-0", color)} strokeWidth={1.5} />
                      <span>{label}</span>
                    </span>
                    <span className="font-mono text-xs text-[hsl(var(--muted-foreground))] tabular-nums">
                      {sidebarCounts[id]}
                    </span>
                  </button>
                ))}
                </div>
              )}
            </div>

            {/* Library (Movies, Shows, Directors, Diary, Entries) */}
            <div className="space-y-0.5 pt-3">
              <div className="px-3 py-1 text-[11px] font-semibold uppercase tracking-wider text-[hsl(var(--muted-foreground))]">
                Library
              </div>
              <button
                onClick={() => {
                  setLibraryType("movie");
                  switchTab("library", "all", "all");
                }}
                className={cn(
                  "flex h-9 w-full items-center justify-between rounded-lg border px-3 text-sm font-medium transition-colors duration-150 cursor-pointer",
                  isLibraryTypePage && libraryType === "movie" && selectedId === null
                    ? "border-white/[0.06] bg-gradient-to-b from-white/[0.06] to-white/[0.02] text-[hsl(var(--foreground))] shadow-[inset_0_1px_0_rgba(255,255,255,0.06)]"
                    : "border-transparent text-[hsl(var(--muted-foreground))] hover:bg-[hsl(var(--accent))]/50 hover:text-[hsl(var(--foreground))]",
                )}
              >
                <span className="flex items-center gap-2.5">
                  <Film className="h-4 w-4 shrink-0" strokeWidth={1.5} />
                  <span>Movies</span>
                </span>
                <span className="font-mono text-xs text-[hsl(var(--muted-foreground))] tabular-nums">
                  {allItems.filter((i) => i.media_type === "movie").length}
                </span>
              </button>

              <button
                onClick={() => {
                  setLibraryType("tv");
                  switchTab("library", "all", "all");
                }}
                className={cn(
                  "flex h-9 w-full items-center justify-between rounded-lg border px-3 text-sm font-medium transition-colors duration-150 cursor-pointer",
                  isLibraryTypePage && libraryType === "tv" && selectedId === null
                    ? "border-white/[0.06] bg-gradient-to-b from-white/[0.06] to-white/[0.02] text-[hsl(var(--foreground))] shadow-[inset_0_1px_0_rgba(255,255,255,0.06)]"
                    : "border-transparent text-[hsl(var(--muted-foreground))] hover:bg-[hsl(var(--accent))]/50 hover:text-[hsl(var(--foreground))]",
                )}
              >
                <span className="flex items-center gap-2.5">
                  <Tv className="h-4 w-4 shrink-0" strokeWidth={1.5} />
                  <span>Shows</span>
                </span>
                <span className="font-mono text-xs text-[hsl(var(--muted-foreground))] tabular-nums">
                  {allItems.filter((i) => i.media_type === "tv").length}
                </span>
              </button>

              <button
                onClick={() => switchTab("directors")}
                className={cn(
                  "flex h-9 w-full items-center justify-between rounded-lg border px-3 text-sm font-medium transition-colors duration-150 cursor-pointer",
                  tab === "directors" && selectedId === null && directorTarget === null
                    ? "border-white/[0.06] bg-gradient-to-b from-white/[0.06] to-white/[0.02] text-[hsl(var(--foreground))] shadow-[inset_0_1px_0_rgba(255,255,255,0.06)]"
                    : "border-transparent text-[hsl(var(--muted-foreground))] hover:bg-[hsl(var(--accent))]/50 hover:text-[hsl(var(--foreground))]",
                )}
              >
                <span className="flex items-center gap-2.5">
                  <User className="h-4 w-4 shrink-0" strokeWidth={1.5} />
                  <span>Directors</span>
                </span>
                <span className="font-mono text-xs text-[hsl(var(--muted-foreground))] tabular-nums">
                  {(() => {
                    const s = new Set<string>();
                    for (const i of allItems) {
                      if (libraryMediaTypeFilter !== "all" && i.media_type !== libraryMediaTypeFilter) continue;
                      if (!i.director) continue;
                      for (const d of i.director.split(",")) {
                        const t = d.trim();
                        if (t) s.add(t);
                      }
                    }
                    return s.size;
                  })()}
                </span>
              </button>

              <button
                onClick={() => switchTab("diary")}
                className={cn(
                  "flex h-9 w-full items-center gap-2.5 rounded-lg border px-3 text-sm font-medium transition-colors duration-150 cursor-pointer",
                  tab === "diary" && selectedId === null
                    ? "border-white/[0.06] bg-gradient-to-b from-white/[0.06] to-white/[0.02] text-[hsl(var(--foreground))] shadow-[inset_0_1px_0_rgba(255,255,255,0.06)]"
                    : "border-transparent text-[hsl(var(--muted-foreground))] hover:bg-[hsl(var(--accent))]/50 hover:text-[hsl(var(--foreground))]",
                )}
              >
                <CalendarDays className="h-4 w-4 shrink-0 text-emerald-400" strokeWidth={1.5} />
                <span>Diary</span>
              </button>

              <button
                onClick={() => switchTab("entries")}
                className={cn(
                  "flex h-9 w-full items-center gap-2.5 rounded-lg border px-3 text-sm font-medium transition-colors duration-150 cursor-pointer",
                  tab === "entries" && selectedId === null
                    ? "border-white/[0.06] bg-gradient-to-b from-white/[0.06] to-white/[0.02] text-[hsl(var(--foreground))] shadow-[inset_0_1px_0_rgba(255,255,255,0.06)]"
                    : "border-transparent text-[hsl(var(--muted-foreground))] hover:bg-[hsl(var(--accent))]/50 hover:text-[hsl(var(--foreground))]",
                )}
              >
                <LayoutList className="h-4 w-4 shrink-0 text-sky-400" strokeWidth={1.5} />
                <span>Entries</span>
              </button>

              <button
                onClick={() => {
                  setSelectedListId(null);
                  switchTab("lists");
                }}
                className={cn(
                  "flex h-9 w-full items-center gap-2.5 rounded-lg border px-3 text-sm font-medium transition-colors duration-150 cursor-pointer",
                  tab === "lists" && selectedId === null
                    ? "border-white/[0.06] bg-gradient-to-b from-white/[0.06] to-white/[0.02] text-[hsl(var(--foreground))] shadow-[inset_0_1px_0_rgba(255,255,255,0.06)]"
                    : "border-transparent text-[hsl(var(--muted-foreground))] hover:bg-[hsl(var(--accent))]/50 hover:text-[hsl(var(--foreground))]",
                )}
              >
                <ListPlus className="h-4 w-4 shrink-0 text-amber-400" strokeWidth={1.5} />
                <span>Lists</span>
              </button>

              <button
                onClick={() => switchTab("stats")}
                className={cn(
                  "flex h-9 w-full items-center gap-2.5 rounded-lg border px-3 text-sm font-medium transition-colors duration-150 cursor-pointer",
                  tab === "stats" && selectedId === null
                    ? "border-white/[0.06] bg-gradient-to-b from-white/[0.06] to-white/[0.02] text-[hsl(var(--foreground))] shadow-[inset_0_1px_0_rgba(255,255,255,0.06)]"
                    : "border-transparent text-[hsl(var(--muted-foreground))] hover:bg-[hsl(var(--accent))]/50 hover:text-[hsl(var(--foreground))]",
                )}
              >
                <BarChart3 className="h-4 w-4 shrink-0 text-violet-400" strokeWidth={1.5} />
                <span>Stats</span>
              </button>
            </div>

            <div className="space-y-0.5">
              {/* Tiers */}
              <div className="space-y-0.5 pt-3">
                <button
                  type="button"
                  onClick={() => setTiersOpen((o) => !o)}
                  className="flex w-full items-center justify-between px-3 py-1 text-[11px] font-semibold uppercase tracking-wider text-[hsl(var(--muted-foreground))] hover:text-[hsl(var(--foreground))] cursor-pointer"
                >
                  <span>Tiers</span>
                  {tiersOpen ? (
                    <ChevronDown className="h-3.5 w-3.5" />
                  ) : (
                    <ChevronRight className="h-3.5 w-3.5" />
                  )}
                </button>
                {tiersOpen && (
                  <div className="space-y-0.5">
                    {TIERS.map((tierKey) => {
                      const cfg = TIER_CONFIG[tierKey];
                      const id = `tier_${tierKey}`;
                      return (
                        <button
                          key={tierKey}
                          onClick={() => switchTab("library", id, "all")}
                          className={cn(
                            "flex h-9 w-full items-center justify-between rounded-lg border px-3 text-sm font-medium transition-colors duration-150 cursor-pointer",
                            tab === "library" && watchStatus === id && mood === "all" && selectedId === null
                              ? "border-white/[0.06] bg-gradient-to-b from-white/[0.06] to-white/[0.02] text-[hsl(var(--foreground))] shadow-[inset_0_1px_0_rgba(255,255,255,0.06)]"
                              : "border-transparent text-[hsl(var(--muted-foreground))] hover:bg-[hsl(var(--accent))]/50 hover:text-[hsl(var(--foreground))]",
                          )}
                        >
                          <span className="flex items-center gap-2.5">
                            <TierIcon tier={tierKey} className="h-3.5 w-3.5 shrink-0" />
                            <span>{cfg.label}</span>
                          </span>
                          <span className="font-mono text-xs text-[hsl(var(--muted-foreground))] tabular-nums">
                            {tierCounts[tierKey]}
                          </span>
                        </button>
                      );
                    })}
                    <button
                      onClick={() => switchTab("library", "tier_unrated", "all")}
                      className={cn(
                        "flex h-9 w-full items-center justify-between rounded-lg border px-3 text-sm font-medium transition-colors duration-150 cursor-pointer",
                        tab === "library" && watchStatus === "tier_unrated" && mood === "all" && selectedId === null
                          ? "border-white/[0.06] bg-gradient-to-b from-white/[0.06] to-white/[0.02] text-[hsl(var(--foreground))] shadow-[inset_0_1px_0_rgba(255,255,255,0.06)]"
                          : "border-transparent text-[hsl(var(--muted-foreground))] hover:bg-[hsl(var(--accent))]/50 hover:text-[hsl(var(--foreground))]",
                      )}
                    >
                      <span className="flex items-center gap-2.5">
                        <CircleDashed className="h-3.5 w-3.5 shrink-0 text-[hsl(var(--muted-foreground))]" strokeWidth={1.5} />
                        <span>Unrated</span>
                      </span>
                      <span className="font-mono text-xs text-[hsl(var(--muted-foreground))] tabular-nums">
                        {tierCounts.unrated}
                      </span>
                    </button>
                  </div>
                )}
              </div>

              {/* Moods (optional, hidden unless enabled in Settings) */}
              {settings?.show_mood_filter && (
              <div className="space-y-0.5 pt-3">
                <button
                  type="button"
                  onClick={() => setMoodsOpen((o) => !o)}
                  className="flex w-full items-center justify-between px-3 py-1 text-[11px] font-semibold uppercase tracking-wider text-[hsl(var(--muted-foreground))] hover:text-[hsl(var(--foreground))] cursor-pointer"
                >
                  <span>Moods</span>
                  {moodsOpen ? (
                    <ChevronDown className="h-3.5 w-3.5" />
                  ) : (
                    <ChevronRight className="h-3.5 w-3.5" />
                  )}
                </button>
                {moodsOpen &&
                  MOOD_PAGES.map(({ id, label, hint, Icon, color }) => {
                    const active = tab === "library" && mood === id && selectedId === null;
                    return (
                      <Tooltip key={id} content={hint} side="right" className="w-full">
                        <button
                          onClick={() => switchTab("library", undefined, active ? "all" : id)}
                          className={cn(
                            "flex h-9 w-full items-center justify-between rounded-lg border px-3 text-sm font-medium transition-colors duration-150 cursor-pointer",
                            active
                              ? "border-white/[0.06] bg-gradient-to-b from-white/[0.06] to-white/[0.02] text-[hsl(var(--foreground))] shadow-[inset_0_1px_0_rgba(255,255,255,0.06)]"
                              : "border-transparent text-[hsl(var(--muted-foreground))] hover:bg-[hsl(var(--accent))]/50 hover:text-[hsl(var(--foreground))]",
                          )}
                        >
                          <span className="flex items-center gap-2.5">
                            <Icon className={cn("h-4 w-4 shrink-0", color)} strokeWidth={1.5} />
                            <span>{label}</span>
                          </span>
                          <span className="font-mono text-xs text-[hsl(var(--muted-foreground))] tabular-nums">
                            {moodCounts[id]}
                          </span>
                        </button>
                      </Tooltip>
                    );
                  })}
              </div>
              )}
            </div>
          </nav>
        </aside>

      {/* Main Content */}
      <div className="flex flex-1 flex-col overflow-hidden">
        {/* Top Bar */}
        <header className="flex h-16 shrink-0 items-center justify-between gap-4 border-b border-[hsl(var(--border))] px-6">
          <div className="flex flex-1 min-w-0 items-center gap-3">
            <div className="flex shrink-0 items-center gap-1">
              <Tooltip content="Back" side="bottom">
                <Button
                  type="button"
                  variant="outline"
                  size="icon"
                  disabled={navIndex <= 0}
                  onClick={goBack}
                  aria-label="Back"
                >
                  <ChevronLeft className="h-4 w-4" strokeWidth={1.5} />
                </Button>
              </Tooltip>
              <Tooltip content="Forward" side="bottom">
                <Button
                  type="button"
                  variant="outline"
                  size="icon"
                  disabled={navIndex >= navHistory.length - 1}
                  onClick={goForward}
                  aria-label="Forward"
                >
                  <ChevronRight className="h-4 w-4" strokeWidth={1.5} />
                </Button>
              </Tooltip>
              <Tooltip
                content="Check availability for unchecked titles on this page"
                side="bottom"
              >
                <Button
                  type="button"
                  variant="outline"
                  size="icon"
                  disabled={refreshingPage}
                  onClick={handleRefreshPage}
                  aria-label="Check availability for unchecked titles on this page"
                >
                  <RefreshCw
                    className={cn("h-4 w-4", refreshingPage && "animate-spin")}
                    strokeWidth={1.5}
                  />
                </Button>
              </Tooltip>
            </div>
            {/* F1: current page name pill — same style as the title / person / list
                pills below; those replace it whenever one of them is active. */}
            {selectedId === null &&
              !discoverDetailTarget &&
              directorTarget === null &&
              !(tab === "lists" && selectedListId !== null && activeListSummary) && (() => {
                const muted = "text-[hsl(var(--muted-foreground))]";
                const mutedIcon = "h-3.5 w-3.5 shrink-0 text-[hsl(var(--muted-foreground))]";
                // Library filter pages (status, priority, tier) name the filter
                // in the pill instead of "Movies / Shows / Library", regardless
                // of mediaTypeFilter.
                const libraryPages: Record<string, { label: string; icon: ReactNode }> = {
                  planned: {
                    label: "Planned",
                    icon: <Bookmark className="h-3.5 w-3.5 shrink-0 text-amber-400" strokeWidth={1.5} />,
                  },
                  in_progress: {
                    label: "Active",
                    icon: <Play className="h-3.5 w-3.5 shrink-0 text-sky-400" strokeWidth={1.5} />,
                  },
                  completed: {
                    label: "Completed",
                    icon: <CheckCheck className="h-3.5 w-3.5 shrink-0 text-[#4cc38a]" strokeWidth={1.5} />,
                  },
                  revisit: {
                    label: "To Revisit",
                    icon: <RotateCcw className="h-3.5 w-3.5 shrink-0 text-teal-400" strokeWidth={1.5} />,
                  },
                  on_hold: {
                    label: "On Hold",
                    icon: <PauseCircle className="h-3.5 w-3.5 shrink-0 text-violet-400" strokeWidth={1.5} />,
                  },
                  dropped: {
                    label: "Dropped",
                    icon: <XCircle className="h-3.5 w-3.5 shrink-0 text-rose-400/80" strokeWidth={1.5} />,
                  },
                  untracked: {
                    label: "Untracked",
                    icon: <CircleDashed className={mutedIcon} strokeWidth={1.5} />,
                  },
                  prio_up_next: {
                    label: "Up Next",
                    icon: (
                      <PlannedPriorityIcon
                        priority="up_next"
                        className="h-3.5 w-3.5 shrink-0 text-amber-400"
                      />
                    ),
                  },
                  prio_high: {
                    label: "High Priority",
                    icon: (
                      <PlannedPriorityIcon
                        priority="high"
                        className="h-3.5 w-3.5 shrink-0 text-amber-400"
                      />
                    ),
                  },
                  prio_normal: {
                    label: "Someday",
                    icon: (
                      <PlannedPriorityIcon
                        priority="normal"
                        className="h-3.5 w-3.5 shrink-0 text-amber-400"
                      />
                    ),
                  },
                  tier_unrated: {
                    label: "Unrated",
                    icon: <CircleDashed className={mutedIcon} strokeWidth={1.5} />,
                  },
                };
                for (const tierKey of TIERS) {
                  libraryPages[`tier_${tierKey}`] = {
                    label: TIER_CONFIG[tierKey].label,
                    icon: <TierIcon tier={tierKey} className="h-3.5 w-3.5 shrink-0" />,
                  };
                }
                const libraryPage =
                  tab === "library" && watchStatus !== "all"
                    ? libraryPages[watchStatus]
                    : undefined;
                // Mood pages name the mood in the pill (same style as the
                // filter pages above); mood takes precedence over a stale
                // watchStatus filter that is not applied while a mood is active.
                const moodPage =
                  tab === "library" && mood !== "all"
                    ? (() => {
                        const def = MOOD_PAGES.find((m) => m.id === mood);
                        return def
                          ? {
                              label: def.label,
                              icon: (
                                <def.Icon
                                  className={cn("h-3.5 w-3.5 shrink-0", def.color)}
                                  strokeWidth={1.5}
                                />
                              ),
                            }
                          : undefined;
                      })()
                    : undefined;
                const page: { label: string; icon: ReactNode } =
                  moodPage ??
                  libraryPage ??
                  (tab === "home"
                    ? { label: "Home", icon: <HomeIcon className={cn("h-3.5 w-3.5 shrink-0", muted)} /> }
                    : tab === "discover"
                      ? { label: "Discover", icon: <Compass className={cn("h-3.5 w-3.5 shrink-0", muted)} /> }
                      : tab === "wishlist"
                        ? { label: "Notifying", icon: <Bell className={cn("h-3.5 w-3.5 shrink-0", muted)} /> }
                        : tab === "downloads"
                          ? { label: "Downloads", icon: <Download className={cn("h-3.5 w-3.5 shrink-0", muted)} /> }
                          : tab === "settings"
                            ? { label: "Settings", icon: <Settings className={cn("h-3.5 w-3.5 shrink-0", muted)} /> }
                            : tab === "directors"
                              ? { label: "Directors", icon: <User className={cn("h-3.5 w-3.5 shrink-0", muted)} /> }
                              : tab === "diary"
                                ? {
                                    label: "Diary",
                                    icon: <CalendarDays className="h-3.5 w-3.5 shrink-0 text-emerald-400" />,
                                  }
                                : tab === "entries"
                                  ? {
                                      label: "Entries",
                                      icon: <LayoutList className="h-3.5 w-3.5 shrink-0 text-sky-400" />,
                                    }
                                  : tab === "lists"
                                    ? {
                                        label: "Lists",
                                        icon: <ListPlus className="h-3.5 w-3.5 shrink-0 text-amber-400" />,
                                      }
                                    : tab === "stats"
                                      ? {
                                          label: "Stats",
                                          icon: <BarChart3 className="h-3.5 w-3.5 shrink-0 text-violet-400" />,
                                        }
                                      : libraryType === "movie"
                                        ? { label: "Movies", icon: <Film className={cn("h-3.5 w-3.5 shrink-0", muted)} /> }
                                        : libraryType === "tv"
                                          ? { label: "Shows", icon: <Tv className={cn("h-3.5 w-3.5 shrink-0", muted)} /> }
                                          : { label: "Library", icon: <Library className={cn("h-3.5 w-3.5 shrink-0", muted)} /> });
                return (
                  <div className="flex min-w-0 items-center gap-2 rounded-lg border border-[hsl(var(--border))] bg-[hsl(var(--card))]/70 px-3 py-1.5">
                    {page.icon}
                    <span className="truncate text-sm font-medium text-[hsl(var(--foreground))]">
                      {page.label}
                    </span>
                  </div>
                );
              })()}
            {selectedId === null &&
              !discoverDetailTarget &&
              directorTarget === null &&
              tab === "downloads" && (
                <div
                  role="group"
                  aria-label="Download type"
                  className="inline-flex h-9 shrink-0 items-center gap-0.5 rounded-lg border border-[hsl(var(--border))] bg-[hsl(var(--card))] p-1"
                >
                  {(
                    [
                      { id: "everything", label: "All Types", Icon: Layers, color: "text-[hsl(var(--muted-foreground))]" },
                      { id: "movie", label: "Movies", Icon: Film, color: "text-amber-400" },
                      { id: "tv", label: "TV Shows", Icon: Tv, color: "text-sky-400" },
                      { id: "game", label: "Games", Icon: Gamepad2, color: "text-violet-400" },
                      { id: "program", label: "Programs", Icon: AppWindow, color: "text-zinc-300" },
                      { id: "other", label: "Others", Icon: FolderOpen, color: "text-amber-400" },
                    ] as const
                  ).map(({ id, label, Icon, color }) => {
                    const active = downloadsTypeFilter === id;
                    return (
                      <Tooltip key={id} content={label} side="bottom">
                        <button
                          type="button"
                          title={label}
                          aria-label={label}
                          aria-pressed={active}
                          onClick={() => setDownloadsTypeFilter(id)}
                          className={cn(
                            "inline-flex h-7 w-8 items-center justify-center rounded-md transition-colors duration-150 cursor-pointer",
                            active
                              ? "bg-[hsl(var(--accent))] text-[hsl(var(--foreground))] shadow-sm"
                              : "hover:bg-[hsl(var(--accent))]/50",
                          )}
                        >
                          <Icon className={cn("h-3.5 w-3.5", color)} strokeWidth={1.5} />
                        </button>
                      </Tooltip>
                    );
                  })}
                </div>
              )}
            {selectedId === null &&
              !discoverDetailTarget &&
              tab !== "home" &&
              tab !== "directors" &&
              directorTarget === null &&
              tab !== "settings" &&
              tab !== "downloads" &&
              !(tab === "library" && watchStatus === "all" && mood === "all") && (
                <div
                  role="group"
                  aria-label="Media type"
                  className="inline-flex h-9 shrink-0 items-center gap-0.5 rounded-lg border border-[hsl(var(--border))] bg-[hsl(var(--card))] p-1"
                >
                  {(
                    [
                      { id: "all", label: "All", Icon: Library },
                      { id: "movie", label: "Movies", Icon: Film },
                      { id: "tv", label: "Shows", Icon: Tv },
                    ] as const
                  ).map(({ id, label, Icon }) => {
                    const active = mediaTypeFilter === id;
                    return (
                      <Tooltip key={id} content={label} side="bottom">
                        <button
                          type="button"
                          title={label}
                          aria-label={label}
                          aria-pressed={active}
                          onClick={() => setMediaTypeFilter(id)}
                          className={cn(
                            "inline-flex h-7 w-8 items-center justify-center rounded-md transition-colors duration-150 cursor-pointer",
                            active
                              ? "bg-[hsl(var(--accent))] text-[hsl(var(--foreground))] shadow-sm"
                              : "text-[hsl(var(--muted-foreground))] hover:text-[hsl(var(--foreground))]",
                          )}
                        >
                          <Icon className="h-3.5 w-3.5" strokeWidth={1.5} />
                        </button>
                      </Tooltip>
                    );
                  })}
                </div>
              )}
            {selectedId === null && discoverDetailTarget === null && directorTarget !== null && (
              <div className="flex min-w-0 items-center gap-2 rounded-lg border border-[hsl(var(--border))] bg-[hsl(var(--card))]/70 px-3 py-1.5">
                <User className="h-3.5 w-3.5 shrink-0 text-[hsl(var(--muted-foreground))]" />
                <span className="truncate text-sm font-medium text-[hsl(var(--foreground))]">
                  {directorTarget}
                </span>
              </div>
            )}
            {selectedId === null &&
              discoverDetailTarget === null &&
              directorTarget === null &&
              tab === "lists" &&
              selectedListId !== null &&
              activeListSummary && (
                <div className="flex min-w-0 items-center gap-2 rounded-lg border border-[hsl(var(--border))] bg-[hsl(var(--card))]/70 px-3 py-1.5">
                  <ListPlus className="h-3.5 w-3.5 shrink-0 text-amber-400" />
                  <span className="truncate text-sm font-medium text-[hsl(var(--foreground))]">
                    {activeListSummary.name}
                  </span>
                </div>
              )}
            {(selectedId !== null || discoverDetailTarget !== null) && (() => {
              const detailItem =
                selectedId !== null ? allItems.find((i) => i.id === selectedId) ?? null : null;
              const detailTitle = detailItem?.title ?? discoverDetailTarget?.title ?? null;
              const detailYear = detailItem?.year ?? discoverDetailTarget?.year ?? null;
              const detailType = detailItem?.media_type ?? discoverDetailTarget?.mediaType ?? null;
              if (!detailTitle) return null;
              return (
                <div className="flex min-w-0 items-center gap-2 rounded-lg border border-[hsl(var(--border))] bg-[hsl(var(--card))]/70 px-3 py-1.5">
                  {detailType === "tv" ? (
                    <Tv className="h-3.5 w-3.5 shrink-0 text-[hsl(var(--muted-foreground))]" />
                  ) : (
                    <Film className="h-3.5 w-3.5 shrink-0 text-[hsl(var(--muted-foreground))]" />
                  )}
                  <span className="truncate text-sm font-medium text-[hsl(var(--foreground))]">
                    {detailTitle}
                  </span>
                  {detailYear && (
                    <span className="shrink-0 text-xs text-[hsl(var(--muted-foreground))] tabular-nums">
                      ({detailYear})
                    </span>
                  )}
                </div>
              );
            })()}
          </div>

          <div className="flex items-center gap-2">
            <Tooltip content="Scan a specific folder as one Movie or Show" side="bottom">
              <Button
                variant="outline"
                onClick={() => setAddFolderOpen(true)}
              >
                <FolderPlus className="h-4 w-4" strokeWidth={1.5} />
                Import Title Folder
              </Button>
            </Tooltip>
            {filteredItems.length > 0 && tab !== "settings" && (
              <Button variant="outline" onClick={handleRandomPick}>
                <Dices className="h-4 w-4" strokeWidth={1.5} />
                Pick Something
              </Button>
            )}
            <div ref={notifRef} className="relative">
              <Tooltip content="Release Notifications" side="bottom">
                <Button
                  variant={notifOpen ? "secondary" : "outline"}
                  size="icon"
                  onClick={() => setNotifOpen((v) => !v)}
                  aria-label="Release Notifications"
                  className="relative"
                >
                  <Bell className="h-4 w-4" strokeWidth={1.5} />
                  {unreadNotifications.length > 0 && (
                    <span className="absolute -right-1 -top-1 flex h-4 min-w-[16px] items-center justify-center rounded-full bg-emerald-500 px-1 text-[10px] font-bold text-zinc-950">
                      {unreadNotifications.length > 9 ? "9+" : unreadNotifications.length}
                    </span>
                  )}
                </Button>
              </Tooltip>

              {notifOpen && (
                <div className="absolute right-0 top-11 z-50 w-80 overflow-hidden rounded-xl border border-[hsl(var(--border))] bg-[hsl(var(--popover))] shadow-2xl">
                  <div className="flex items-center justify-between border-b border-[hsl(var(--border))] px-3.5 py-2.5">
                    <span className="text-xs font-semibold text-[hsl(var(--foreground))]">
                      Notifications
                    </span>
                    <div className="flex items-center gap-2">
                      <button
                        type="button"
                        disabled={checkingNotifications}
                        onClick={async () => {
                          setCheckingNotifications(true);
                          try {
                            const updated = await api.refreshWishlistAvailability();
                            queryClient.setQueryData(["want-to-download"], updated);
                          } finally {
                            setCheckingNotifications(false);
                          }
                        }}
                        className="inline-flex items-center gap-1 text-[11px] text-zinc-400 hover:text-zinc-100 disabled:opacity-50"
                      >
                        <RefreshCw
                          className={cn("h-3 w-3", checkingNotifications && "animate-spin")}
                        />
                        Check
                      </button>
                      {unreadNotifications.length > 0 && (
                        <button
                          type="button"
                          onClick={async () => {
                            await api.markWishlistNotificationRead();
                            await queryClient.invalidateQueries({
                              queryKey: ["want-to-download"],
                            });
                          }}
                          className="text-[11px] text-emerald-400 hover:text-emerald-300 cursor-pointer"
                        >
                          Mark all read
                        </button>
                      )}
                      {availableNotifications.length > 0 && (
                        <button
                          type="button"
                          onClick={async () => {
                            await api.clearWishlistNotification();
                            await queryClient.invalidateQueries({
                              queryKey: ["want-to-download"],
                            });
                          }}
                          className="text-[11px] text-zinc-400 hover:text-zinc-100 cursor-pointer"
                        >
                          Clear all
                        </button>
                      )}
                    </div>
                  </div>

                  <div className="max-h-80 overflow-y-auto divide-y divide-[hsl(var(--border))]">
                    {availableNotifications.length === 0 ? (
                      <div className="px-4 py-8 text-center text-xs text-[hsl(var(--muted-foreground))]">
                        No available releases yet. Titles in Notifying will appear here when torrents are found.
                      </div>
                    ) : (
                      availableNotifications.map((item) => {
                        const posterSrc = localImageUrl(item.poster_local_path);
                        return (
                          <div
                            key={`${item.tmdb_id}-${item.media_type}`}
                            className="group flex w-full items-center gap-1 pr-2 transition hover:bg-white/[0.05]"
                          >
                            <button
                              type="button"
                              onClick={async () => {
                                setNotifOpen(false);
                                if (!item.notified_read) {
                                  await api.markWishlistNotificationRead(
                                    item.tmdb_id ?? undefined,
                                    item.media_type,
                                  );
                                  queryClient.invalidateQueries({
                                    queryKey: ["want-to-download"],
                                  });
                                }
                                openDiscoverDetail({
                                  tmdbId: item.tmdb_id ?? 0,
                                  imdbId: item.imdb_id ?? null,
                                  mediaType: item.media_type === "tv" ? "tv" : "movie",
                                  title: item.title,
                                  year: item.year,
                                  posterSrc,
                                  overview: item.overview,
                                  director: item.director,
                                  genres: item.genres,
                                  runtime: item.runtime,
                                });
                              }}
                              className="flex min-w-0 flex-1 items-center gap-3 px-3.5 py-2.5 text-left cursor-pointer"
                            >
                              <div className="h-12 w-8 shrink-0 overflow-hidden rounded bg-zinc-900">
                                {posterSrc ? (
                                  <img
                                    src={posterSrc}
                                    alt={item.title}
                                    className="h-full w-full object-cover"
                                  />
                                ) : (
                                  <div className="flex h-full w-full items-center justify-center text-zinc-600">
                                    <Film className="h-4 w-4" />
                                  </div>
                                )}
                              </div>
                              <div className="min-w-0 flex-1">
                                <div className="flex items-center gap-1.5">
                                  <span className="truncate text-xs font-semibold text-zinc-100">
                                    {item.title}
                                  </span>
                                  {!item.notified_read && (
                                    <span className="h-1.5 w-1.5 shrink-0 rounded-full bg-emerald-400" />
                                  )}
                                </div>
                                <div className="mt-0.5 text-[11px] text-emerald-400">
                                  {item.media_type === "tv" && item.latest_release_label
                                    ? `New release: ${item.latest_release_label}`
                                    : "Available to download"}
                                  {item.year ? ` Â· ${item.year}` : ""}
                                </div>
                              </div>
                            </button>
                            <Tooltip content="Clear notification" side="left">
                              <button
                                type="button"
                                aria-label={`Clear notification for ${item.title}`}
                                onClick={async (e) => {
                                  e.stopPropagation();
                                  await api.clearWishlistNotification(
                                    item.tmdb_id ?? undefined,
                                    item.media_type,
                                  );
                                  await queryClient.invalidateQueries({
                                    queryKey: ["want-to-download"],
                                  });
                                }}
                                className="rounded p-1 text-zinc-500 opacity-0 transition hover:bg-white/10 hover:text-zinc-200 group-hover:opacity-100 cursor-pointer"
                              >
                                <X className="h-3.5 w-3.5" />
                              </button>
                            </Tooltip>
                          </div>
                        );
                      })
                    )}
                  </div>
                  <div className="border-t border-[hsl(var(--border))] px-3.5 py-2">
                    <button
                      type="button"
                      onClick={() => {
                        setNotifOpen(false);
                        switchTab("wishlist");
                      }}
                      className="flex w-full items-center justify-center rounded-md py-1 text-xs font-medium text-[hsl(var(--muted-foreground))] transition-colors hover:bg-white/[0.05] hover:text-[hsl(var(--foreground))] cursor-pointer"
                    >
                      See All
                    </button>
                  </div>
                </div>
              )}
            </div>

            <Tooltip content="AI Companion" side="bottom">
              <Button
                variant={aiOpen ? "secondary" : "outline"}
                size="icon"
                onClick={() => setAiOpen((v) => !v)}
                aria-label="Toggle AI Companion"
              >
                <MessageSquare className="h-4 w-4" strokeWidth={1.5} />
              </Button>
            </Tooltip>
          </div>
        </header>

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
            <div className="space-y-8 pb-12">
              {isLoading && allItems.length === 0 ? (
                <MediaGridSkeleton count={12} showSectionTitle />
              ) : allItems.length === 0 ? (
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
                            Add Movie or Show folders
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
                        <CheckCircle2 className="mt-0.5 h-5 w-5 shrink-0 text-[#4cc38a]" strokeWidth={1.5} />
                        <div>
                          <div className="text-sm font-medium">
                            Metadata ready{" "}
                            <span className="text-xs font-normal text-[hsl(var(--muted-foreground))]">
                              (Optional: Add TMDB key)
                            </span>
                          </div>
                          <p className="text-xs text-[hsl(var(--muted-foreground))]">
                            Posters, ratings, cast, and summaries work out of the box via Cinemeta.{" "}
                            <button
                              type="button"
                              onClick={() => openUrl("https://www.themoviedb.org/settings/api")}
                              className="text-[hsl(var(--primary))] hover:underline cursor-pointer"
                            >
                              Optionally get a free TMDB key
                            </button>
                            {" "}for extra facets and keywords.
                          </p>
                        </div>
                      </div>
                      <Button
                        size="sm"
                        variant="outline"
                        onClick={() => setTab("settings")}
                      >
                        {settings?.tmdb_api_key && settings?.use_custom_tmdb_key ? "TMDB Active" : "Optional"}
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
                  <HomeShelf
                    compact={aiOpen}
                    onQuickPlay={handleQuickPlay}
                    onOpenDetail={openDetail}
                  />

                  {toWatchItems.length > 0 && (
                    <section className="space-y-3">
                      <h2 className="text-sm font-medium text-[hsl(var(--foreground))]">
                        To Watch
                      </h2>
                      <div className={gridClass}>
                        {toWatchItems.map((item) => (
                          <MediaCard
                            key={item.id}
                            media={mediaFromLibraryItem(item, {
                              inWishlist:
                                item.tmdb_id != null &&
                                wishlistKeySet.has(`${item.media_type}:${item.tmdb_id}`),
                            })}
                            downloadMatch={findDownloadForItem(item)}
                            onSelect={() => openDetail(item.id)}
                            onQuickPlay={handleQuickPlay}
                            onContextMenu={(e) =>
                              setContextMenu({ x: e.clientX, y: e.clientY, item })
                            }
                            onSelectYear={filterByYear}
                            onSelectDirector={filterByDirector}
                            onToggleGenre={filterByGenre}
                            selectionMode={selectionMode}
                            selected={selectedIds.has(item.id)}
                            onToggleSelect={(shiftKey) => toggleSelectId(item.id, shiftKey)}
                          />
                        ))}
                      </div>
                    </section>
                  )}

                  {rewatchItems.length > 0 && (
                    <section className="space-y-3">
                      <h2 className="text-sm font-medium text-[hsl(var(--foreground))]">
                        Up Next
                      </h2>
                      <div className={gridClass}>
                        {rewatchItems.map((item) => (
                          <MediaCard
                            key={item.id}
                            media={mediaFromLibraryItem(item, {
                              inWishlist:
                                item.tmdb_id != null &&
                                wishlistKeySet.has(`${item.media_type}:${item.tmdb_id}`),
                            })}
                            downloadMatch={findDownloadForItem(item)}
                            onSelect={() => openDetail(item.id)}
                            onQuickPlay={handleQuickPlay}
                            onContextMenu={(e) =>
                              setContextMenu({ x: e.clientX, y: e.clientY, item })
                            }
                            onSelectYear={filterByYear}
                            onSelectDirector={filterByDirector}
                            onToggleGenre={filterByGenre}
                            selectionMode={selectionMode}
                            selected={selectedIds.has(item.id)}
                            onToggleSelect={(shiftKey) => toggleSelectId(item.id, shiftKey)}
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
                        onClick={() => {
                          setLibraryType("all");
                          switchTab("library", "all");
                        }}
                      >
                        Browse All
                      </Button>
                    </div>
                    <div className={gridClass}>
                      {recentlyAdded.map((item) => (
                        <MediaCard
                          key={item.id}
                          media={mediaFromLibraryItem(item, {
                            inWishlist:
                              item.tmdb_id != null &&
                              wishlistKeySet.has(`${item.media_type}:${item.tmdb_id}`),
                          })}
                          downloadMatch={findDownloadForItem(item)}
                          onSelect={() => openDetail(item.id)}
                          onQuickPlay={handleQuickPlay}
                          onContextMenu={(e) =>
                            setContextMenu({ x: e.clientX, y: e.clientY, item })
                          }
                          onSelectYear={filterByYear}
                          onSelectDirector={filterByDirector}
                          onToggleGenre={filterByGenre}
                          selectionMode={selectionMode}
                          selected={selectedIds.has(item.id)}
                          onToggleSelect={(shiftKey) => toggleSelectId(item.id, shiftKey)}
                        />
                      ))}
                    </div>
                  </section>
                </>
              )}
            </div>
          ) : selectedId === null &&
            discoverDetailTarget === null &&
            directorTarget === null &&
            tab === "library" ? (
            /* Unified Library View */
            <div
              className={cn(
                viewMode === "table"
                  ? "flex min-h-0 flex-1 flex-col gap-3"
                  : "space-y-5",
              )}
            >
              <div
                className={cn(
                  "flex h-16 flex-nowrap items-center justify-between gap-2 -mx-6 -mt-6 border-b border-[hsl(var(--border))] px-6",
                  viewMode === "table"
                    ? "shrink-0 bg-[hsl(var(--background))]"
                    : "sticky -top-6 z-30 bg-[hsl(var(--background))]/95 backdrop-blur-md",
                )}
              >
                {/* Contextual Library Search */}
                <div className="relative w-64 shrink-0">
                  <Search className="pointer-events-none absolute left-2.5 top-2 h-4 w-4 text-[hsl(var(--muted-foreground))]" />
                  <Input
                    value={search}
                    onChange={(e) => setSearch(e.target.value)}
                    placeholder="Filter library"
                    className={cn("h-8 text-xs", search ? "pl-8 pr-7" : "pl-8")}
                  />
                  {search && (
                    <Tooltip
                      content="Clear search"
                      side="bottom"
                      className="absolute right-1.5 top-1.5"
                    >
                      <button
                        type="button"
                        onClick={() => setSearch("")}
                        className="rounded p-0.5 text-[hsl(var(--muted-foreground))] hover:bg-[hsl(var(--accent))] hover:text-[hsl(var(--foreground))] cursor-pointer"
                      >
                        <X className="h-3.5 w-3.5" />
                      </button>
                    </Tooltip>
                  )}
                </div>

                {/* Filter Bar */}
                <div className="flex min-w-0 flex-1 flex-nowrap items-center justify-end gap-1.5 [&>*]:shrink-0">
                  {hasActiveFilters && (
                    <Tooltip content="Clear filters" side="bottom">
                      <Button
                        variant="ghost"
                        size="sm"
                        aria-label="Clear filters"
                        className="h-8 w-8 p-0"
                        onClick={clearFilters}
                      >
                        <X className="h-3.5 w-3.5" />
                      </Button>
                    </Tooltip>
                  )}

                  {/* View Mode Toggle */}
                  <div className="inline-flex h-8 items-center rounded-lg border border-[hsl(var(--border))] bg-[hsl(var(--card))] p-0.5">
                    {(
                      [
                        { id: "table", label: "Table View", Icon: Table2 },
                        { id: "medium", label: "Posters", Icon: LayoutGrid },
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
                  <Tooltip
                    content={
                      dimWatched
                        ? "Show watched titles at full brightness"
                        : "Dim watched titles"
                    }
                    side="bottom"
                  >
                    <Button
                      variant={dimWatched ? "secondary" : "outline"}
                      size="sm"
                      onClick={toggleDimWatched}
                      className="px-2.5"
                    >
                      {dimWatched ? (
                        <EyeOff className="h-3.5 w-3.5 text-[#4cc38a]" />
                      ) : (
                        <Eye className="h-3.5 w-3.5" />
                      )}
                    </Button>
                  </Tooltip>
                  <Tooltip
                    content={selectionMode ? "Done selecting" : "Select titles"}
                    side="bottom"
                  >
                    <Button
                      variant={selectionMode ? "secondary" : "outline"}
                      size="sm"
                      aria-label={selectionMode ? "Done selecting" : "Select titles"}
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
                  {/* Inline Filters on wide screens when AI sidebar is closed */}
                  <div
                    className={cn(
                      "items-center gap-1.5",
                      aiOpen ? "hidden" : "hidden 2xl:flex",
                    )}
                  >
                    {showInlineStatusFilter && (
                      <StatusFilterSelect
                        value={moodWatchStatus}
                        onChange={setMoodWatchStatus}
                      />
                    )}
                    <StorageFilterSelect
                      value={libraryPresence}
                      onChange={setLibraryPresence}
                    />
                    <TierFilterSelect
                      value={tierFilter}
                      onChange={setTierFilter}
                    />
                    <GenreMultiSelect
                      selected={genres}
                      onChange={setGenres}
                      options={filterOptions.genres}
                    />
                    <YearDecadePicker
                      value={year}
                      onChange={setYear}
                      availableYears={filterOptions.years}
                    />
                    <FacetCombobox
                      value={languageFilter}
                      onChange={setLanguageFilter}
                      options={languageSelectOptions}
                      allLabel="All Languages"
                      searchPlaceholder="Search languages..."
                      popoverClassName="w-56"
                      className="w-32"
                    />
                    <FacetCombobox
                      value={countryFilter}
                      onChange={setCountryFilter}
                      options={countrySelectOptions}
                      allLabel="All Countries"
                      searchPlaceholder="Search countries..."
                      showFlags
                      popoverClassName="w-64"
                      className="w-36"
                    />
                  </div>

                  <Select
                    size="sm"
                    align="right"
                    menuClassName="max-h-none overflow-visible"
                    value={sortBy}
                    onChange={(e) =>
                      setSortBy(e.target.value as `${SortField}:${SortDirection}`)
                    }
                  >
                    <option value="added_at:desc">Recently Added</option>
                    <option value="added_at:asc">Oldest Added</option>
                    <option value="year:desc">Release Year (Newest)</option>
                    <option value="year:asc">Release Year (Oldest)</option>
                    <option value="title:asc">Title (Aâ€“Z)</option>
                    <option value="title:desc">Title (Zâ€“A)</option>
                    <option value="director:asc">Director (Aâ€“Z)</option>
                    <option value="director:desc">Director (Zâ€“A)</option>
                    {(effectiveWatchStatus === "to_watch" ||
                      effectiveWatchStatus === "planned" ||
                      effectiveWatchStatus === "revisit" ||
                      effectiveWatchStatus.startsWith("prio_")) && (
                      <option value="planned_priority:asc">Priority (Up Next First)</option>
                    )}
                    {effectiveWatchStatus !== "to_watch" &&
                      effectiveWatchStatus !== "untracked" && (
                        <>
                          <option value="last_watched_at:desc">Last Watched (Newest)</option>
                          <option value="last_watched_at:asc">Last Watched (Oldest)</option>
                        </>
                      )}
                    {effectiveWatchStatus === "all" && (
                      <option value="watch_status:asc">Status</option>
                    )}
                    {libraryMediaTypeFilter === "all" && (
                      <>
                        <option value="media_type:asc">Type (Movies â†’ TV)</option>
                        <option value="media_type:desc">Type (TV â†’ Movies)</option>
                      </>
                    )}
                  </Select>

                  {/* Collapsed Filters Popover on far right when AI sidebar is open or window is narrower */}
                  {(() => {
                    const collapsedFilterCount =
                      (showInlineStatusFilter && moodWatchStatus !== "all" ? 1 : 0) +
                      (libraryPresence !== "all" ? 1 : 0) +
                      (tierFilter !== "all" ? 1 : 0) +
                      (genres.length > 0 ? 1 : 0) +
                      (year !== "all" ? 1 : 0) +
                      (languageFilter !== "all" ? 1 : 0) +
                      (countryFilter !== "all" ? 1 : 0);
                    return (
                      <div
                        ref={filtersPopoverRef}
                        className={cn(
                          "relative",
                          aiOpen ? "inline-block" : "inline-block 2xl:hidden",
                        )}
                      >
                        <Tooltip content="Filter library" side="bottom">
                          <Button
                            variant={collapsedFilterCount > 0 ? "secondary" : "outline"}
                            size="sm"
                            onClick={() => setFiltersPopoverOpen((o) => !o)}
                          >
                            <SlidersHorizontal className="h-3.5 w-3.5" />
                            <span>Filters</span>
                            {collapsedFilterCount > 0 && (
                              <span className="rounded-full bg-[hsl(var(--primary))]/20 px-1.5 font-mono text-[10px] font-semibold text-[hsl(var(--primary))] tabular-nums">
                                {collapsedFilterCount}
                              </span>
                            )}
                          </Button>
                        </Tooltip>
                        {filtersPopoverOpen && (
                          <div className="absolute right-0 z-50 mt-1.5 w-72 rounded-xl border border-[hsl(var(--border))] bg-[hsl(var(--popover))] p-3 shadow-xl space-y-2.5">
                            <div className="flex items-center justify-between">
                              <span className="text-[11px] font-semibold uppercase tracking-wider text-[hsl(var(--muted-foreground))]">
                                Filters
                              </span>
                              {collapsedFilterCount > 0 && (
                                <button
                                  type="button"
                                  onClick={clearFilters}
                                  className="text-[11px] font-medium text-[hsl(var(--primary))] hover:underline cursor-pointer"
                                >
                                  Clear all
                                </button>
                              )}
                            </div>
                            <div className="grid grid-cols-[64px_1fr] items-center gap-2">
                              {showInlineStatusFilter && (
                                <>
                                  <span className="text-xs text-[hsl(var(--muted-foreground))]">
                                    Status
                                  </span>
                                  <StatusFilterSelect
                                    value={moodWatchStatus}
                                    onChange={setMoodWatchStatus}
                                    className="w-full"
                                  />
                                </>
                              )}
                              <span className="text-xs text-[hsl(var(--muted-foreground))]">
                                Storage
                              </span>
                              <StorageFilterSelect
                                value={libraryPresence}
                                onChange={setLibraryPresence}
                                className="w-full"
                              />
                              <span className="text-xs text-[hsl(var(--muted-foreground))]">
                                Tier
                              </span>
                              <TierFilterSelect
                                value={tierFilter}
                                onChange={setTierFilter}
                                className="w-full"
                              />
                              <span className="text-xs text-[hsl(var(--muted-foreground))]">
                                Genres
                              </span>
                              <GenreMultiSelect
                                selected={genres}
                                onChange={setGenres}
                                options={filterOptions.genres}
                                className="w-full"
                              />
                              <span className="text-xs text-[hsl(var(--muted-foreground))]">
                                Year
                              </span>
                              <YearDecadePicker
                                value={year}
                                onChange={setYear}
                                availableYears={filterOptions.years}
                                className="w-full"
                              />
                              <span className="text-xs text-[hsl(var(--muted-foreground))]">
                                Language
                              </span>
                              <FacetCombobox
                                value={languageFilter}
                                onChange={setLanguageFilter}
                                options={languageSelectOptions}
                                allLabel="All Languages"
                                searchPlaceholder="Search languages..."
                                align="right"
                                className="w-full"
                                popoverClassName="w-60"
                              />
                              <span className="text-xs text-[hsl(var(--muted-foreground))]">
                                Country
                              </span>
                              <FacetCombobox
                                value={countryFilter}
                                onChange={setCountryFilter}
                                options={countrySelectOptions}
                                allLabel="All Countries"
                                searchPlaceholder="Search countries..."
                                showFlags
                                align="right"
                                className="w-full"
                                popoverClassName="w-64"
                              />
                            </div>
                          </div>
                        )}
                      </div>
                    );
                  })()}
                </div>
              </div>

              {isLoading ? (
                <MediaGridSkeleton count={18} />
              ) : sortedItems.length === 0 ? (
                <div className="rounded-2xl border border-dashed border-[hsl(var(--border))] py-16 text-center text-sm text-[hsl(var(--muted-foreground))]">
                  <p>No items match your current filters</p>
                  {hasActiveFilters && (
                    <Button
                      variant="outline"
                      size="sm"
                      onClick={clearFilters}
                      className="mt-3"
                    >
                      <X className="h-3.5 w-3.5" />
                      Clear filters
                    </Button>
                  )}
                </div>
              ) : viewMode === "table" ? (
                <MediaTable
                  items={paginatedItems}
                  sortField={sortField}
                  sortDir={sortDir}
                  onSortChange={(f, d) => setSortBy(`${f}:${d}`)}
                  onSelect={(i) => openDetail(i.id)}
                  onQuickPlay={handleQuickPlay}
                  onContextMenu={(e, it) =>
                    setContextMenu({ x: e.clientX, y: e.clientY, item: it })
                  }
                  selectionMode={selectionMode}
                  selectedIds={selectedIds}
                  onToggleSelect={toggleSelectId}
                  hideTypeColumn={libraryMediaTypeFilter !== "all"}
                  hideStatusColumn={effectiveWatchStatus !== "all"}
                  hideLastWatchedColumn={
                    effectiveWatchStatus === "to_watch" ||
                    effectiveWatchStatus === "untracked"
                  }
                  dimWatched={dimWatched}
                  onSelectMediaType={(type) => {
                    if (isLibraryTypePage) setLibraryType(type);
                    else setMediaTypeFilter(type);
                  }}
                  onSelectStatus={(status) => switchTab("library", status)}
                  onSelectYear={filterByYear}
                  onSelectDirector={filterByDirector}
                  onSelectGenre={filterByGenre}
                />
              ) : (
                <div className={gridClass}>
                  {paginatedItems.map((item: MediaItem) => (
                    <MediaCard
                      key={item.id}
                      media={mediaFromLibraryItem(item, {
                        inWishlist:
                          item.tmdb_id != null &&
                          wishlistKeySet.has(`${item.media_type}:${item.tmdb_id}`),
                      })}
                      downloadMatch={findDownloadForItem(item)}
                      onSelect={() => openDetail(item.id)}
                      onQuickPlay={handleQuickPlay}
                      onContextMenu={(e) =>
                        setContextMenu({ x: e.clientX, y: e.clientY, item })
                      }
                      onSelectYear={filterByYear}
                      onSelectDirector={filterByDirector}
                      onToggleGenre={filterByGenre}
                      selectionMode={selectionMode}
                      selected={selectedIds.has(item.id)}
                      onToggleSelect={(shiftKey) => toggleSelectId(item.id, shiftKey)}
                      dimWatched={dimWatched}
                    />
                  ))}
                </div>
              )}

              {!isLoading && sortedItems.length > 0 && (
                <PaginationBar
                  page={safePage}
                  totalPages={totalPages}
                  totalItems={sortedItems.length}
                  pageSize={pageSize}
                  onPageChange={setPage}
                  className={viewMode === "table" ? "mt-0 shrink-0" : "mt-4"}
                />
              )}
            </div>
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
          onSetTrackStatus={async (it, status) => {
            if (it.id > 0) {
              await api.setMediaStatus(it.id, status);
            } else if (contextMenu.discoverItem) {
              const d = contextMenu.discoverItem;
              await api.trackDiscoverTitle({
                tmdbId: d.tmdb_id,
                mediaType: d.media_type,
                title: d.title,
                year: d.year,
                overview: d.overview,
                status,
              });
            }
            await refreshAllLists();
          }}
          onToggleWantToWatch={async (it) => {
            if (it.id > 0) {
              await api.toggleWantToWatch(it.id);
            } else if (contextMenu.discoverItem) {
              const d = contextMenu.discoverItem;
              await api.trackDiscoverTitle({
                tmdbId: d.tmdb_id,
                mediaType: d.media_type,
                title: d.title,
                year: d.year,
                overview: d.overview,
                wantToWatch: true,
                status: "planned",
              });
            }
            await refreshAllLists();
          }}
          onSetPlannedPriority={async (it, prio) => {
            if (it.id > 0) {
              await api.setPlannedPriority(it.id, prio);
            } else if (contextMenu.discoverItem && prio) {
              const d = contextMenu.discoverItem;
              await api.trackDiscoverTitle({
                tmdbId: d.tmdb_id,
                mediaType: d.media_type,
                title: d.title,
                year: d.year,
                overview: d.overview,
                wantToWatch: true,
                status: "planned",
                plannedPriority: prio,
              });
            }
            await refreshAllLists();
          }}
          onSetTier={async (it, tier) => {
            if (it.id > 0) {
              const outcome = await api.setMediaTier(it.id, tier);
              await refreshAllLists();
              if (outcome.can_undo && tier) {
                const count = outcome.added_episodes.length;
                showAppToast({
                  message: `Rated ${
                    TIER_CONFIG[tier].label
                  } - Marked Completed, ${count} ${
                    count === 1 ? "episode" : "episodes"
                  } ticked`,
                  actionLabel: "Undo",
                  durationMs: 8000,
                  onAction: async () => {
                    try {
                      await api.undoManualCompletion(it.id);
                      await refreshAllLists();
                    } catch {
                      // Toast is gone; the next refresh shows the actual state.
                    }
                  },
                });
              }
              return;
            } else if (contextMenu.discoverItem && tier) {
              const d = contextMenu.discoverItem;
              await api.trackDiscoverTitle({
                tmdbId: d.tmdb_id,
                mediaType: d.media_type,
                title: d.title,
                year: d.year,
                overview: d.overview,
                status: "completed",
                tier,
              });
            }
            await refreshAllLists();
          }}
          onToggleFavorite={async (it) => {
            if (it.id > 0) {
              await api.toggleFavorite(it.id);
              await refreshAllLists();
            }
          }}
          onClearTracking={async (it) => {
            if (it.id > 0) {
              await api.clearMediaTracking(it.id);
              await refreshAllLists();
              showAppToast("Tracking cleared");
            }
          }}
          onLogEntry={async (it) => {
            let targetId = it.id;
            if (targetId <= 0 && contextMenu.discoverItem) {
              const d = contextMenu.discoverItem;
              targetId = await api.trackDiscoverTitle({
                tmdbId: d.tmdb_id,
                mediaType: d.media_type,
                title: d.title,
                year: d.year,
                overview: d.overview,
              });
              await refreshAllLists();
            }
            setLogTarget({
              mediaItemId: targetId,
              mediaType: it.media_type === "tv" ? "tv" : "movie",
              title: it.title,
              year: it.year,
              posterLocalPath: it.poster_local_path,
              currentStatus: it.track_status,
              currentTier: it.tier,
            });
          }}
          onAddToList={(it) => {
            if (it.id > 0) {
              setAddToListTarget({
                items: [{ media_item_id: it.id, title: it.title }],
                titleLabel: it.title,
              });
            } else if (contextMenu.discoverItem) {
              const d = contextMenu.discoverItem;
              setAddToListTarget({
                items: [
                  {
                    tmdb_id: d.tmdb_id,
                    media_type: d.media_type,
                    title: d.title,
                    year: d.year,
                    overview: d.overview,
                  },
                ],
                titleLabel: d.title,
              });
            }
          }}
          onRemoveFromList={
            tab === "lists" && selectedListId !== null
              ? async (it) => {
                  await api.removeItemsFromList(selectedListId, [it.id]);
                  await Promise.all([
                    queryClient.invalidateQueries({
                      queryKey: ["custom-list-detail", selectedListId],
                    }),
                    queryClient.invalidateQueries({ queryKey: ["custom-lists"] }),
                    queryClient.invalidateQueries({ queryKey: ["lists-for-media"] }),
                  ]);
                }
              : undefined
          }
          onOpenDetail={
            contextMenu.discoverItem
              ? () => {
                  const d = contextMenu.discoverItem!;
                  openDiscoverDetail({
                    tmdbId: d.tmdb_id,
                    mediaType: d.media_type,
                    title: d.title,
                    year: d.year,
                    overview: d.overview,
                    posterSrc: d.poster_url,
                    director: d.director,
                    genres: d.genres,
                    runtime: d.runtime,
                    inLibraryId: d.in_library_id,
                  });
                }
              : undefined
          }
          onOpenDirector={(dir) => openDirectorPage(dir)}
          inWishlist={contextMenu.discoverItem?.in_wishlist}
          onToggleWishlist={
            contextMenu.discoverItem && !contextMenu.discoverItem.on_disk
              ? async () => {
                  const d = contextMenu.discoverItem!;
                  if (d.in_wishlist) {
                    await api.removeWantToDownload(d.tmdb_id, d.media_type);
                  } else {
                    await api.addWantToDownload({
                      tmdbId: d.tmdb_id,
                      mediaType: d.media_type,
                      title: d.title,
                      year: d.year,
                      overview: d.overview,
                    });
                  }
                  await queryClient.invalidateQueries({ queryKey: ["want-to-download"] });
                  await queryClient.invalidateQueries({ queryKey: ["tmdb-discover"] });
                  await queryClient.invalidateQueries({ queryKey: ["tmdb-person"] });
                }
              : undefined
          }
          showMoodFilter={Boolean(settings?.show_mood_filter)}
          onSetMood={async (it, nextMood) => {
            await api.setMood(it.id, nextMood);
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
          onDeleteFromDisk={(it) =>
            void openDiskDeleteConfirm([{ id: it.id, title: it.title }])
          }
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

      {/* Import Specific Folder as Movie / Show */}
      <AddTitleFolderDialog
        open={addFolderOpen}
        onOpenChange={setAddFolderOpen}
        defaultType={
          (tab === "library" ? libraryMediaTypeFilter : mediaTypeFilter) === "tv"
            ? "tv"
            : "movie"
        }
        onImported={async (newId) => {
          await refreshAllLists();
          openDetail(newId);
        }}
      />

      {/* Add External Magnet Link or .torrent File */}
      <AddExternalTorrentDialog
        source={externalTorrentSource}
        onClose={() => {
          setExternalTorrentSource(null);
          setExternalTorrentQueue((prev) => {
            if (prev.length === 0) return prev;
            const [next, ...rest] = prev;
            setExternalTorrentSource(next);
            return rest;
          });
        }}
        onAdded={async (mode) => {
          await queryClient.invalidateQueries({ queryKey: ["qbt-torrents"] });
          if (mode === "download" || mode === "stream") {
            switchTab("downloads");
          }
        }}
      />

      {/* Change Poster Modal (opened from Context Menu) */}
      <Suspense fallback={null}>
        <EntryComposerDialog
          open={logTarget !== null || globalLogOpen}
          onOpenChange={(o) => {
            if (!o) {
              setLogTarget(null);
              setGlobalLogOpen(false);
            }
          }}
          target={logTarget}
          onSaved={() => refreshAllLists()}
        />
      </Suspense>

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

      <AddProfileDialog
        open={addProfileOpen}
        onOpenChange={setAddProfileOpen}
        activeProfileName={activeProfile?.name}
        onCreate={handleCreateProfile}
      />

      <OnboardingDialog
        open={onboardingOpen}
        onOpenChange={setOnboardingOpen}
        activeProfile={activeProfile}
        settings={settings ?? null}
        folders={folders}
        onStartScan={handleScan}
        onMarkCompleted={markOnboardingCompleted}
      />

      {switchingProfile && (
        <div className="pointer-events-none fixed inset-0 z-[100] flex items-center justify-center bg-black/40 backdrop-blur-[2px] animate-in fade-in duration-150">
          <div className="flex items-center gap-2 rounded-full border border-white/15 bg-[hsl(var(--card))] px-4 py-2 text-xs font-medium text-[hsl(var(--foreground))] shadow-lg">
            <Loader2 className="h-3.5 w-3.5 animate-spin text-emerald-400" />
            Switching profile...
          </div>
        </div>
      )}

      {/* Floating Multi-Action Bar */}
      {selectionMode && (() => {
        const selectAllSource = tab === "library" ? filteredItems : allItems;
        const allSourceSelected =
          selectAllSource.length > 0 &&
          selectAllSource.every((item) => selectedIds.has(item.id));
        const hasSelectedFiles = allItems.some(
          (item) => selectedIds.has(item.id) && item.file_count > 0,
        );
        return (
          <div
            onClick={(e) => e.stopPropagation()}
            className="fixed bottom-5 left-1/2 z-40 flex max-w-[95vw] -translate-x-1/2 flex-nowrap items-center gap-1.5 overflow-visible whitespace-nowrap rounded-2xl border border-[hsl(var(--border))] bg-[hsl(var(--card))] px-2.5 py-1.5 shadow-[0_12px_32px_rgba(0,0,0,0.5)]"
          >
            <span className="inline-flex h-7 min-w-7 items-center justify-center gap-1 rounded-full bg-[hsl(var(--primary))]/15 px-2 font-mono text-xs font-semibold text-[hsl(var(--primary))] tabular-nums">
              {bulkBusy && <Loader2 className="h-3 w-3 animate-spin" />}
              {selectedIds.size}
            </span>
            <Tooltip content={allSourceSelected ? "Deselect All" : "Select All"} side="top">
              <Button
                size="icon"
                variant="ghost"
                className="h-8 w-8"
                aria-label={allSourceSelected ? "Deselect All" : "Select All"}
                disabled={bulkBusy || selectAllSource.length === 0}
                onClick={() => {
                  if (allSourceSelected) {
                    setSelectedIds(new Set());
                    lastSelectedIdRef.current = null;
                  } else {
                    setSelectedIds(new Set(selectAllSource.map((i) => i.id)));
                  }
                }}
              >
                {allSourceSelected ? (
                  <Square className="h-3.5 w-3.5" />
                ) : (
                  <CheckSquare className="h-3.5 w-3.5" />
                )}
              </Button>
            </Tooltip>
            <Tooltip content="Re-match metadata" side="top">
              <Button
                size="icon"
                variant="secondary"
                className="h-8 w-8"
                aria-label="Re-match metadata"
                disabled={bulkBusy || selectedIds.size === 0 || scanning}
                onClick={() => handleRematchItems(Array.from(selectedIds))}
              >
                <RefreshCw className="h-3.5 w-3.5" />
              </Button>
            </Tooltip>
            <Tooltip content="Apply Folder Posters" side="top">
              <Button
                size="icon"
                variant="outline"
                className="h-8 w-8"
                aria-label="Apply Folder Posters"
                disabled={
                  bulkBusy ||
                  selectedIds.size === 0 ||
                  scanProgress?.stage === "applying_posters"
                }
                onClick={async () => {
                  const ids = Array.from(selectedIds);
                  await api.applyFolderPosters(ids);
                }}
              >
                {scanProgress?.stage === "applying_posters" ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin text-[hsl(var(--primary))]" />
                ) : (
                  <FolderCheck className="h-3.5 w-3.5 text-[hsl(var(--primary))]" strokeWidth={1.5} />
                )}
              </Button>
            </Tooltip>
            <Tooltip content="Reset Folder Posters" side="top">
              <Button
                size="icon"
                variant="outline"
                className="h-8 w-8"
                aria-label="Reset Folder Posters"
                disabled={
                  bulkBusy ||
                  selectedIds.size === 0 ||
                  scanProgress?.stage === "applying_posters"
                }
                onClick={async () => {
                  const ids = Array.from(selectedIds);
                  const count = await api.resetFolderPosters(ids);
                  setScanProgress({
                    stage: "done",
                    message: `Reset folder posters for ${count} of ${ids.length} item(s)`,
                    current: count,
                    total: ids.length,
                  });
                  setTimeout(() => setScanProgress(null), 3500);
                }}
              >
                <RotateCcw className="h-3.5 w-3.5" />
              </Button>
            </Tooltip>
            <Tooltip content="Set Status" side="top">
              <Select
                size="sm"
                direction="up"
                iconOnly
                disabled={bulkBusy || selectedIds.size === 0}
                value="placeholder"
                icons={{
                  placeholder: <Plus className="h-3.5 w-3.5 text-[hsl(var(--foreground))]" strokeWidth={1.75} />,
                  in_progress: <Play className="h-3.5 w-3.5 fill-sky-400 text-sky-400" strokeWidth={1.75} />,
                  completed: <CheckCheck className="h-3.5 w-3.5 text-[#4cc38a]" strokeWidth={1.75} />,
                  revisit: <RotateCcw className="h-3.5 w-3.5 text-teal-400" strokeWidth={1.75} />,
                  on_hold: <Pause className="h-3.5 w-3.5 text-violet-400" strokeWidth={1.75} />,
                  dropped: <XCircle className="h-3.5 w-3.5 text-rose-400" strokeWidth={1.75} />,
                  none: <CircleDashed className="h-3.5 w-3.5 text-[hsl(var(--muted-foreground))]" strokeWidth={1.75} />,
                }}
                onChange={(e) => {
                  const val = e.target.value;
                  if (val !== "placeholder") {
                    handleBulkTrackStatus(val as TrackStatus | "revisit");
                  }
                }}
              >
                <option value="placeholder">Set Status</option>
                <option value="in_progress">Active</option>
                <option value="completed">Watched / Completed</option>
                <option value="revisit">To Revisit</option>
                <option value="on_hold">On Hold</option>
                <option value="dropped">Dropped</option>
                <option value="none">Clear Status</option>
              </Select>
            </Tooltip>
            <Tooltip content="Add to Planned" side="top">
              <Select
                size="sm"
                direction="up"
                iconOnly
                disabled={bulkBusy || selectedIds.size === 0}
                value="placeholder"
                icons={{
                  placeholder: <Bookmark className="h-3.5 w-3.5 text-amber-400" strokeWidth={1.75} />,
                  up_next: <PlannedPriorityIcon priority="up_next" className="h-3.5 w-3.5 text-amber-400" />,
                  high: <PlannedPriorityIcon priority="high" className="h-3.5 w-3.5 text-amber-400" />,
                  normal: <PlannedPriorityIcon priority="normal" className="h-3.5 w-3.5 text-amber-400" />,
                  remove: <X className="h-3.5 w-3.5 text-rose-400" />,
                }}
                onChange={(e) => {
                  const val = e.target.value;
                  if (val !== "placeholder") {
                    handleBulkPlannedPriority(
                      val as "up_next" | "high" | "normal" | "remove",
                    );
                  }
                }}
              >
                <option value="placeholder">Add to Planned</option>
                <option value="up_next">Up Next</option>
                <option value="high">High Priority</option>
                <option value="normal">Someday</option>
                <option value="remove">Remove from Planned</option>
              </Select>
            </Tooltip>
            <Tooltip content="Set Tier" side="top">
              <Select
                size="sm"
                direction="up"
                iconOnly
                disabled={bulkBusy || selectedIds.size === 0}
                value="placeholder"
                icons={{
                  placeholder: <Star className="h-3.5 w-3.5 text-amber-400" strokeWidth={1.75} />,
                  favorite: <TierIcon tier="favorite" className="h-3.5 w-3.5" />,
                  loved: <TierIcon tier="loved" className="h-3.5 w-3.5" />,
                  liked: <TierIcon tier="liked" className="h-3.5 w-3.5" />,
                  mixed: <TierIcon tier="mixed" className="h-3.5 w-3.5" />,
                  disliked: <TierIcon tier="disliked" className="h-3.5 w-3.5" />,
                  clear: <X className="h-3.5 w-3.5 text-[hsl(var(--muted-foreground))]" />,
                }}
                onChange={(e) => {
                  const val = e.target.value;
                  if (val !== "placeholder") {
                    handleBulkTier(val as Tier | "clear");
                  }
                }}
              >
                <option value="placeholder">Set Tier</option>
                {TIERS.map((tier) => (
                  <option key={tier} value={tier}>
                    {TIER_CONFIG[tier].label}
                  </option>
                ))}
                <option value="clear">Clear Rating</option>
              </Select>
            </Tooltip>
            {Boolean(settings?.show_mood_filter) && (
              <Tooltip content="Categorize selected titles with AI Companion" side="top">
                <Button
                  size="icon"
                  variant="outline"
                  className="h-8 w-8"
                  aria-label="Categorize with AI Moods"
                  disabled={bulkBusy || selectedIds.size === 0}
                  onClick={() => {
                    setAiOpen(true);
                    setAiMoodTrigger({
                      ids: Array.from(selectedIds),
                      seq: Date.now(),
                    });
                  }}
                >
                  <Sparkles className="h-3.5 w-3.5 text-[hsl(var(--primary))]" />
                </Button>
              </Tooltip>
            )}
            <Tooltip content="Add to List" side="top">
              <Button
                size="icon"
                variant="outline"
                className="h-8 w-8"
                aria-label="Add to List"
                disabled={bulkBusy || selectedIds.size === 0}
                onClick={() => {
                  const chosen = allItems
                    .filter((i) => selectedIds.has(i.id))
                    .map((i) => ({ media_item_id: i.id, title: i.title }));
                  if (chosen.length > 0) {
                    setAddToListTarget({ items: chosen });
                  }
                }}
              >
                <ListPlus className="h-3.5 w-3.5 text-sky-400" />
              </Button>
            </Tooltip>
            <Tooltip content="Clear Tracking" side="top">
              <Button
                size="icon"
                variant="outline"
                className="h-8 w-8"
                aria-label="Clear Tracking"
                disabled={bulkBusy || selectedIds.size === 0}
                onClick={() => handleBulkClearTracking(Array.from(selectedIds))}
              >
                <Trash2 className="h-3.5 w-3.5 text-rose-400" />
              </Button>
            </Tooltip>
            {hasSelectedFiles && (
              <Tooltip content="Hide from Library (Keep Files)" side="top">
                <Button
                  size="icon"
                  variant="destructive"
                  className="h-8 w-8"
                  aria-label="Hide from Library (Keep Files)"
                  disabled={bulkBusy || selectedIds.size === 0}
                  onClick={() => handleRemoveFromLibrary(Array.from(selectedIds))}
                >
                  <EyeOff className="h-3.5 w-3.5" />
                </Button>
              </Tooltip>
            )}
            {hasSelectedFiles && (
              <Tooltip content="Delete from Disk" side="top">
                <Button
                  size="icon"
                  variant="destructive"
                  className="h-8 w-8"
                  aria-label="Delete from Disk"
                  disabled={bulkBusy || selectedIds.size === 0}
                  onClick={() => {
                    const targets = allItems
                      .filter(
                        (item) =>
                          selectedIds.has(item.id) && item.file_count > 0,
                      )
                      .map((item) => ({ id: item.id, title: item.title }));
                    void openDiskDeleteConfirm(targets);
                  }}
                >
                  <Trash className="h-3.5 w-3.5" />
                </Button>
              </Tooltip>
            )}
            <Tooltip content="Exit Selection" side="top">
              <Button
                size="icon"
                variant="ghost"
                className="h-8 w-8"
                aria-label="Exit Selection"
                disabled={bulkBusy}
                onClick={clearSelection}
              >
                <X className="h-3.5 w-3.5" />
              </Button>
            </Tooltip>
          </div>
        );
      })()}

      {/* Persistent Scan Progress Toast */}
      <AddToListDialog
        open={Boolean(addToListTarget)}
        onOpenChange={(o) => !o && setAddToListTarget(null)}
        items={addToListTarget?.items ?? []}
        titleLabel={addToListTarget?.titleLabel}
        onOpenList={(listId) => {
          setSelectedId(null);
          setDiscoverDetailTarget(null);
          setDirectorTarget(null);
          setSelectedListId(listId);
          switchTab("lists");
        }}
      />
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
                    : scanProgress.stage === "applying_posters"
                      ? "Applying Folder Posters"
                      : scanProgress.stage === "done"
                        ? "Complete"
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

          {(scanProgress.stage === "matching" || scanProgress.stage === "applying_posters") &&
            scanProgress.total > 0 && (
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
      {/* Update Available Dialog */}
      {availableUpdate && (
        <Dialog open={updateDialogOpen} onOpenChange={setUpdateDialogOpen}>
          <DialogContent onClose={() => setUpdateDialogOpen(false)}>
            <DialogHeader>
              <DialogTitle>Update Available (v{availableUpdate.version})</DialogTitle>
              <DialogDescription>
                A new version of Watchflow is ready to download and install.
              </DialogDescription>
            </DialogHeader>
            {availableUpdate.body && (
              <div className="mb-4 max-h-40 overflow-y-auto rounded-lg border border-[hsl(var(--border))] bg-[hsl(var(--background))] p-3 text-xs text-[hsl(var(--muted-foreground))] whitespace-pre-wrap">
                {availableUpdate.body}
              </div>
            )}
            {updateError && (
              <p className="mb-4 text-xs text-red-400">{updateError}</p>
            )}
            <div className="flex items-center justify-end gap-2">
              <Button
                variant="outline"
                disabled={installingUpdate}
                onClick={() => setUpdateDialogOpen(false)}
              >
                Later
              </Button>
              <Button
                disabled={installingUpdate}
                onClick={async () => {
                  setInstallingUpdate(true);
                  setUpdateError(null);
                  try {
                    const { installAppUpdate } = await import("./lib/api");
                    await installAppUpdate(availableUpdate);
                  } catch (err) {
                    setUpdateError(`Update failed: ${String(err)}`);
                    setInstallingUpdate(false);
                  }
                }}
              >
                {installingUpdate ? (
                  <Loader2 className="h-4 w-4 animate-spin" />
                ) : (
                  <Download className="h-4 w-4" />
                )}
                {installingUpdate ? "Installing..." : "Update Now"}
              </Button>
            </div>
          </DialogContent>
        </Dialog>
      )}
      <DeleteConfirmDialog
        open={Boolean(diskDeleteTarget)}
        busy={bulkBusy}
        title={diskDeleteTarget?.title ?? ""}
        description={diskDeleteTarget?.description ?? ""}
        deleteFilesLabel="Delete from Disk"
        deleteFilesDetail={diskDeleteTarget?.fileNames}
        onOpenChange={(open) => {
          if (!open && !bulkBusy) setDiskDeleteTarget(null);
        }}
        onDeleteFiles={() => {
          if (diskDeleteTarget) {
            void handleDeleteFromDisk(diskDeleteTarget.ids);
          }
        }}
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
