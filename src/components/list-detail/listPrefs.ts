import type { ListGroupBy } from "@/types";

/**
 * Persisted list-view preferences: key, schema, defaults, sanitisation,
 * load and save.
 *
 * Alias-free at runtime (the `@/types` import is type-only and erased) so
 * `scripts/check-list-prefs.mjs` can load this file directly with
 * `node --experimental-strip-types`.
 */

export type ListSortBy = "order" | "rating" | "release" | "title" | "department";
export type ListSortOrder = "asc" | "desc";
export type ListPrefsViewMode = "grid" | "notes";

export interface ListPrefs {
  search: string;
  statusFilter: string;
  selectedGenres: string[];
  departmentFilter: string;
  sortBy: ListSortBy;
  sortOrder: ListSortOrder;
  groupBy: ListGroupBy;
  viewMode: ListPrefsViewMode;
}

const SORT_BY_VALUES: readonly ListSortBy[] = [
  "order",
  "rating",
  "release",
  "title",
  "department",
];
const GROUP_BY_VALUES: readonly ListGroupBy[] = [
  "none",
  "curator_tier",
  "status",
  "media_type",
  "decade",
  "department",
];

export const DEFAULT_LIST_PREFS: ListPrefs = {
  search: "",
  statusFilter: "all",
  selectedGenres: [],
  departmentFilter: "all",
  sortBy: "order",
  sortOrder: "asc",
  groupBy: "none",
  viewMode: "grid",
};

/** Fresh defaults (the genres array is not shared between callers). */
export function defaultListPrefs(): ListPrefs {
  return { ...DEFAULT_LIST_PREFS, selectedGenres: [] };
}

export function listPrefsKey(listId: number): string {
  return `watchflow_list_prefs_${listId}`;
}

/** Turn a parsed JSON value into a complete, valid prefs record. */
export function normalizeListPrefs(raw: unknown): ListPrefs {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return defaultListPrefs();
  const p = raw as Record<string, unknown>;
  const sortBy = SORT_BY_VALUES.includes(p.sortBy as ListSortBy)
    ? (p.sortBy as ListSortBy)
    : "order";
  const sortOrder: ListSortOrder =
    p.sortOrder === "asc" || p.sortOrder === "desc" ? p.sortOrder : "asc";
  const groupBy = GROUP_BY_VALUES.includes(p.groupBy as ListGroupBy)
    ? (p.groupBy as ListGroupBy)
    : "none";
  const viewMode: ListPrefsViewMode =
    p.viewMode === "grid" || p.viewMode === "notes" ? p.viewMode : "grid";
  return {
    search: typeof p.search === "string" ? p.search : "",
    statusFilter: typeof p.statusFilter === "string" ? p.statusFilter : "all",
    selectedGenres: Array.isArray(p.selectedGenres)
      ? p.selectedGenres.filter((g): g is string => typeof g === "string")
      : [],
    departmentFilter: typeof p.departmentFilter === "string" ? p.departmentFilter : "all",
    sortBy,
    sortOrder,
    groupBy,
    viewMode,
  };
}

/** Minimal storage surface the prefs record needs; lets checks inject a fake. */
export interface ListPrefsStorage {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
}

function defaultStorage(): ListPrefsStorage | null {
  try {
    return typeof localStorage === "undefined" ? null : localStorage;
  } catch {
    return null;
  }
}

export function loadListPrefs(
  listId: number,
  storage: ListPrefsStorage | null = defaultStorage(),
): ListPrefs {
  if (!storage) return defaultListPrefs();
  try {
    const raw = storage.getItem(listPrefsKey(listId));
    if (!raw) return defaultListPrefs();
    return normalizeListPrefs(JSON.parse(raw));
  } catch {
    return defaultListPrefs();
  }
}

export function saveListPrefs(
  listId: number,
  prefs: ListPrefs,
  storage: ListPrefsStorage | null = defaultStorage(),
): void {
  if (!storage) return;
  try {
    const payload: ListPrefs = {
      search: prefs.search,
      statusFilter: prefs.statusFilter,
      selectedGenres: prefs.selectedGenres,
      departmentFilter: prefs.departmentFilter,
      sortBy: prefs.sortBy,
      sortOrder: prefs.sortOrder,
      groupBy: prefs.groupBy,
      viewMode: prefs.viewMode,
    };
    storage.setItem(listPrefsKey(listId), JSON.stringify(payload));
  } catch {
    // ignore storage errors
  }
}

/** Clear filter/sort prefs while keeping grouping and view mode. */
export function resetListFilters(prefs: ListPrefs): ListPrefs {
  return {
    ...prefs,
    search: "",
    statusFilter: "all",
    selectedGenres: [],
    departmentFilter: "all",
    sortBy: "order",
    sortOrder: "asc",
  };
}
