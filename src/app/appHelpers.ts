import { CircleDashed, CloudRain, Compass, Flame, Sun } from "lucide-react";
import type { SortDirection, SortField } from "@/components/MediaTable";
import type { StorageFilter } from "@/components/ui/storage-filter-select";
import type { DiscoverDetailTarget, Tier } from "@/types";
import { normalizeGenreNames } from "@/lib/genres";

export type NavTab = "home" | "library" | "diary" | "entries" | "lists" | "stats" | "directors" | "discover" | "wishlist" | "downloads" | "settings";
export type MediaTypeFilter = "all" | "movie" | "tv";
export type ViewMode = "table" | "medium";

export const FILTERS_STORAGE_KEY = "watchflow_filters";

export interface SavedFilters {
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

export function loadSavedFilters(): SavedFilters {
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
    const savedSortBy =
      typeof parsed.sortBy === "string" && parsed.sortBy.includes(":")
        ? parsed.sortBy
        : watchStatus === "watched"
          ? "last_watched_at:desc"
          : "added_at:desc";
    // Type sorting was removed from the library UI; fall back to Date Added
    // for older saved preferences.
    const sortBy = (
      savedSortBy.startsWith("media_type:") ? "added_at:desc" : savedSortBy
    ) as `${SortField}:${SortDirection}`;
    const rawGenres = Array.isArray(parsed.genres)
      ? parsed.genres.filter((g): g is string => typeof g === "string")
      : typeof parsed.genre === "string" && parsed.genre !== "all"
        ? [parsed.genre]
        : [];
    const genres = normalizeGenreNames(rawGenres);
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
        if (p === "downloads" || p === "wishlist" || p === "custom") return p;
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

export type NavEntry = {
  tab: NavTab;
  selectedId: number | null;
  discoverDetailTarget: DiscoverDetailTarget | null;
  directorTarget: string | null;
  /** Open custom list when `tab === "lists"`; part of history so Back/Forward restore it. */
  selectedListId?: number | null;
  scrollTop?: number;
};

export type DownloadsTypeFilter =
  | "everything"
  | "movie"
  | "tv"
  | "game"
  | "program"
  | "other";

export const DOWNLOADS_TYPE_FILTERS: readonly DownloadsTypeFilter[] = [
  "everything",
  "movie",
  "tv",
  "game",
  "program",
  "other",
];

export function loadDownloadsTypeFilter(): DownloadsTypeFilter {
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

export const LAST_PAGE_KEY = "watchflow_last_page_v1";

export function loadLastPage(fallbackTab: NavTab): NavEntry {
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
export const MOOD_PAGES = [
  { id: "light", label: "Light", hint: "Effortless / Playful", Icon: Sun, color: "text-amber-300" },
  { id: "heavy", label: "Heavy", hint: "Emotional / Reflective", Icon: CloudRain, color: "text-blue-400" },
  { id: "intense", label: "Intense", hint: "Visceral / Adrenaline", Icon: Flame, color: "text-rose-400" },
  { id: "curious", label: "Curious", hint: "Mental / Investigative", Icon: Compass, color: "text-teal-400" },
  { id: "uncategorized", label: "Uncategorized", hint: "Needs mood sorting", Icon: CircleDashed, color: "text-[hsl(var(--muted-foreground))]" },
] as const;

