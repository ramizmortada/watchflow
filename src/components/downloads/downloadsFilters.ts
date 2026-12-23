export type StateFilter = "all" | "downloading" | "paused" | "queued" | "completed";
export type MediaTypeFilter = "everything" | "movie" | "tv" | "game" | "program" | "other";
export type SortOption = "added_desc" | "status" | "type" | "progress_desc" | "size_desc" | "title_asc";
export type TableSortCol = "title" | "type" | "status" | "progress" | "size" | "speed" | "eta" | "seeds" | "peers";

export type TableSort = { col: TableSortCol; dir: "asc" | "desc" } | null;

export const DEFAULT_TABLE_COLUMNS: TableSortCol[] = [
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

const DOWNLOADS_FILTERS_KEY = "watchflow_downloads_filters";

export interface SavedDownloadsFilters {
  stateFilter: StateFilter;
  mediaTypeFilter: MediaTypeFilter;
  genres: string[];
  year: string;
  sortBy: SortOption;
  tableSort: TableSort;
  tableColumns: TableSortCol[];
  hiddenTableColumns: TableSortCol[];
}

/** Minimal storage surface the filters record needs; lets checks inject a fake. */
export interface FiltersStorage {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
}

function defaultStorage(): FiltersStorage | null {
  try {
    return typeof localStorage === "undefined" ? null : localStorage;
  } catch {
    return null;
  }
}

function defaultFilters(): SavedDownloadsFilters {
  return {
    stateFilter: "all",
    mediaTypeFilter: "everything",
    genres: [],
    year: "all",
    sortBy: "added_desc",
    tableSort: null,
    tableColumns: DEFAULT_TABLE_COLUMNS,
    hiddenTableColumns: [],
  };
}

export function normalizeTableColumns(raw: unknown): TableSortCol[] {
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

/** Turn a parsed JSON value into a valid filter record, filling missing fields with defaults. */
export function normalizeSavedDownloadsFilters(raw: unknown): SavedDownloadsFilters {
  const defaults = defaultFilters();
  if (!raw || typeof raw !== "object") return defaults;
  const p = raw as Partial<SavedDownloadsFilters>;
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
}

export function loadSavedDownloadsFilters(
  storage: FiltersStorage | null = defaultStorage(),
): SavedDownloadsFilters {
  if (!storage) return defaultFilters();
  try {
    const raw = storage.getItem(DOWNLOADS_FILTERS_KEY);
    if (!raw) return defaultFilters();
    return normalizeSavedDownloadsFilters(JSON.parse(raw));
  } catch {
    return defaultFilters();
  }
}

export function saveSavedDownloadsFilters(
  filters: SavedDownloadsFilters,
  storage: FiltersStorage | null = defaultStorage(),
) {
  if (!storage) return;
  try {
    storage.setItem(DOWNLOADS_FILTERS_KEY, JSON.stringify(filters));
  } catch {
    // ignore storage errors
  }
}
