import type { TorrentItem } from "@/types";
import type {
  MediaTypeFilter,
  SortOption,
  StateFilter,
  TableSort,
} from "./downloadsFilters";
import { rankByQuery, scoreFields } from "../../lib/fuzzy.ts";
import {
  isDownloadingState,
  isNotStarted,
  isResumablePaused,
} from "./torrentState.ts";

/**
 * Pure download list selector: type/status/facet matching, facet counts,
 * sorting (table sort + standard sort + fuzzy relevance) and paging.
 *
 * Alias-free (type-only imports from `@/types` and `./downloadsFilters` are
 * erased) so `scripts/check-downloads-selector.mjs` can load it directly with
 * `node --experimental-strip-types`.
 */

export const DOWNLOADS_PAGE_SIZE = 36;

export interface DownloadFacetState {
  mediaTypeFilter: MediaTypeFilter;
  stateFilter: StateFilter;
  selectedGenres: string[];
  selectedYear: string;
  searchText: string;
}

export interface DownloadSortState {
  sortBy: SortOption;
  tableSort: TableSort;
  viewMode: "grid" | "table";
}

export interface StatusCounts {
  all: number;
  downloading: number;
  paused: number;
  queued: number;
  completed: number;
}

export interface GenreOption {
  name: string;
  count: number;
}

export type FacetExclude = "type" | "status" | "genre" | "none";

export interface DownloadsSelection {
  statusCounts: StatusCounts;
  genreOptions: GenreOption[];
  availableYears: number[];
  filteredTorrents: TorrentItem[];
  sortedTorrents: TorrentItem[];
  hasActiveFilters: boolean;
}

export interface DownloadsPageWindow {
  totalPages: number;
  safePage: number;
  items: TorrentItem[];
}

/** Fields a torrent row is searched on: display title, with the raw name as fallback. */
export function torrentFuzzyFields(t: TorrentItem) {
  return {
    title: t.title || t.name,
    altTitles: t.title && t.name && t.name !== t.title ? [t.name] : [],
  };
}

export function matchesType(t: TorrentItem, filter: MediaTypeFilter): boolean {
  if (filter === "movie") return t.is_media && t.media_type !== "tv";
  if (filter === "tv") return t.is_media && t.media_type === "tv";
  if (filter === "game") return !t.is_media && t.media_type === "game";
  if (filter === "program") return !t.is_media && t.media_type !== "game" && t.media_type !== "other";
  if (filter === "other") return !t.is_media && t.media_type === "other";
  return true;
}

export function matchesStatus(t: TorrentItem, filter: StateFilter): boolean {
  if (filter === "downloading") return t.progress < 1 && isDownloadingState(t.state);
  if (filter === "paused") return isResumablePaused(t);
  if (filter === "queued") return isNotStarted(t);
  if (filter === "completed") return t.progress >= 1;
  return true;
}

export function matchesFacetFilters(
  t: TorrentItem,
  exclude: FacetExclude,
  state: DownloadFacetState,
): boolean {
  const { mediaTypeFilter, stateFilter, selectedGenres, selectedYear, searchText } = state;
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

export function statusCounts(torrents: TorrentItem[], state: DownloadFacetState): StatusCounts {
  const statusPool = torrents.filter((t) => matchesFacetFilters(t, "status", state));
  return {
    all: statusPool.length,
    downloading: statusPool.filter((t) => matchesStatus(t, "downloading")).length,
    paused: statusPool.filter((t) => matchesStatus(t, "paused")).length,
    queued: statusPool.filter((t) => matchesStatus(t, "queued")).length,
    completed: statusPool.filter((t) => matchesStatus(t, "completed")).length,
  };
}

export function genreOptions(torrents: TorrentItem[], state: DownloadFacetState): GenreOption[] {
  const genrePool = torrents.filter((t) => matchesFacetFilters(t, "genre", state));
  return Array.from(
    genrePool
      .flatMap((t) => t.genres)
      .reduce((acc, g) => acc.set(g, (acc.get(g) ?? 0) + 1), new Map<string, number>()),
  )
    .map(([name, count]) => ({ name, count }))
    .sort((a, b) => b.count - a.count || a.name.localeCompare(b.name));
}

export function availableYears(torrents: TorrentItem[], state: DownloadFacetState): number[] {
  return Array.from(
    new Set(
      torrents
        .filter((t) => matchesFacetFilters(t, "none", state))
        .map((t) => t.year)
        .filter((y): y is number => y !== null && y > 0),
    ),
  ).sort((a, b) => b - a);
}

export function filterDownloads(torrents: TorrentItem[], state: DownloadFacetState): TorrentItem[] {
  return torrents.filter((t) => matchesFacetFilters(t, "none", state));
}

export function hasActiveFilters(state: DownloadFacetState): boolean {
  return (
    state.stateFilter !== "all" ||
    state.mediaTypeFilter !== "everything" ||
    state.selectedGenres.length > 0 ||
    state.selectedYear !== "all" ||
    state.searchText.trim().length > 0
  );
}

export function statusOrder(item: TorrentItem): number {
  if (item.progress < 1 && isDownloadingState(item.state)) return 0;
  if (isResumablePaused(item)) return 1;
  if (isNotStarted(item)) return 2;
  if (item.progress >= 1) return 3;
  return 4;
}

export function typeOrder(item: TorrentItem): number {
  if (item.is_media && item.media_type !== "tv") return 0;
  if (item.is_media && item.media_type === "tv") return 1;
  if (!item.is_media && item.media_type === "game") return 2;
  return 3;
}

export function sortDownloads(
  torrents: TorrentItem[],
  searchText: string,
  sort: DownloadSortState,
): TorrentItem[] {
  const { sortBy, tableSort, viewMode } = sort;
  const baseSorted = [...torrents].sort((a, b) => {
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
  return searchText.trim()
    ? rankByQuery(baseSorted, searchText, torrentFuzzyFields).map((r) => r.item)
    : baseSorted;
}

export function selectDownloads(
  torrents: TorrentItem[],
  facetState: DownloadFacetState,
  sortState: DownloadSortState,
): DownloadsSelection {
  const filteredTorrents = filterDownloads(torrents, facetState);
  return {
    statusCounts: statusCounts(torrents, facetState),
    genreOptions: genreOptions(torrents, facetState),
    availableYears: availableYears(torrents, facetState),
    filteredTorrents,
    sortedTorrents: sortDownloads(filteredTorrents, facetState.searchText, sortState),
    hasActiveFilters: hasActiveFilters(facetState),
  };
}

export function paginateDownloads(
  sortedTorrents: TorrentItem[],
  page: number,
  pageSize: number = DOWNLOADS_PAGE_SIZE,
): DownloadsPageWindow {
  const totalPages = Math.max(1, Math.ceil(sortedTorrents.length / pageSize));
  const safePage = Math.min(page, totalPages);
  return {
    totalPages,
    safePage,
    items: sortedTorrents.slice((safePage - 1) * pageSize, safePage * pageSize),
  };
}
