import type { DiscoverDetailTarget } from "@/types";

export type SearchTab = "library" | "movie" | "tv" | "person" | "all";

export const SEARCH_TABS: SearchTab[] = ["all", "library", "movie", "tv", "person"];

export type RecentTarget =
  | {
      kind: "library";
      id: number;
      title: string;
      year: number | null;
      mediaType: "movie" | "tv";
      posterLocalPath: string | null;
    }
  | {
      kind: "discover";
      target: DiscoverDetailTarget;
    }
  | {
      kind: "person";
      name: string;
    };

export interface RecentSearch {
  tab: SearchTab;
  query: string;
  /** The title/person page opened from the search, when there was one. */
  target?: RecentTarget;
}

/** Minimal storage surface the history needs; lets checks inject a fake. */
export interface RecentsStorage {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
}

const RECENT_SEARCHES_KEY = "watchflow_cmd_recent_searches";
const MAX_RECENT_SEARCHES = 6;

function defaultStorage(): RecentsStorage | null {
  try {
    return typeof localStorage === "undefined" ? null : localStorage;
  } catch {
    return null;
  }
}

/** Identity used for de-duplicating recents: the opened page wins over the query text. */
export function recentKey(entry: RecentSearch): string {
  const target = entry.target;
  if (target?.kind === "library") return `library:${target.id}`;
  if (target?.kind === "discover") {
    return `discover:${target.target.mediaType}:${target.target.tmdbId}`;
  }
  if (target?.kind === "person") return `person:${target.name.trim().toLowerCase()}`;
  return `query:${entry.query.trim().toLowerCase()}`;
}

function parseRecentTarget(raw: unknown): RecentTarget | undefined {
  if (!raw || typeof raw !== "object") return undefined;
  const t = raw as Record<string, unknown>;
  if (t.kind === "library" && typeof t.id === "number" && typeof t.title === "string") {
    return {
      kind: "library",
      id: t.id,
      title: t.title,
      year: typeof t.year === "number" ? t.year : null,
      mediaType: t.mediaType === "tv" ? "tv" : "movie",
      posterLocalPath: typeof t.posterLocalPath === "string" ? t.posterLocalPath : null,
    };
  }
  if (t.kind === "discover" && t.target && typeof t.target === "object") {
    const d = t.target as Record<string, unknown>;
    if (
      typeof d.tmdbId === "number" &&
      (d.mediaType === "movie" || d.mediaType === "tv") &&
      typeof d.title === "string"
    ) {
      return {
        kind: "discover",
        target: {
          tmdbId: d.tmdbId,
          mediaType: d.mediaType,
          title: d.title,
          year: typeof d.year === "number" ? d.year : null,
          posterSrc: typeof d.posterSrc === "string" ? d.posterSrc : null,
          overview: typeof d.overview === "string" ? d.overview : null,
          director: typeof d.director === "string" ? d.director : null,
          genres: Array.isArray(d.genres)
            ? d.genres.filter((g): g is string => typeof g === "string")
            : [],
          runtime: typeof d.runtime === "number" ? d.runtime : null,
          inLibraryId: typeof d.inLibraryId === "number" ? d.inLibraryId : null,
        },
      };
    }
  }
  if (t.kind === "person" && typeof t.name === "string" && t.name.trim()) {
    return { kind: "person", name: t.name.trim() };
  }
  return undefined;
}

function parseRecentSearch(entry: unknown): RecentSearch | null {
  if (!entry || typeof entry !== "object") return null;
  const e = entry as { tab?: unknown; query?: unknown; target?: unknown };
  const tab =
    typeof e.tab === "string" && (SEARCH_TABS as string[]).includes(e.tab)
      ? (e.tab as SearchTab)
      : "library";
  const query = typeof e.query === "string" ? e.query.trim() : "";
  const target = parseRecentTarget(e.target);
  if (!query && !target) return null;
  return target ? { tab, query, target } : { tab, query };
}

export function loadRecentSearches(storage: RecentsStorage | null = defaultStorage()): RecentSearch[] {
  if (!storage) return [];
  try {
    const raw = storage.getItem(RECENT_SEARCHES_KEY);
    if (!raw) return [];
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    const out: RecentSearch[] = [];
    const seen = new Set<string>();
    for (const entry of parsed) {
      const recent = parseRecentSearch(entry);
      if (!recent) continue;
      const key = recentKey(recent);
      if (seen.has(key)) continue;
      seen.add(key);
      out.push(recent);
      if (out.length >= MAX_RECENT_SEARCHES) break;
    }
    return out;
  } catch {
    return [];
  }
}

export function saveRecentSearches(
  list: RecentSearch[],
  storage: RecentsStorage | null = defaultStorage(),
) {
  if (!storage) return;
  try {
    storage.setItem(RECENT_SEARCHES_KEY, JSON.stringify(list));
  } catch {
    // Storage unavailable or full - history simply stays in memory.
  }
}

/** Add an entry to the top of the history, de-duplicated by `recentKey` and capped. */
export function recordRecentSearch(list: RecentSearch[], entry: RecentSearch): RecentSearch[] {
  const query = entry.query.trim();
  if (!query && !entry.target) return list;
  const nextEntry: RecentSearch = { tab: entry.tab, query, target: entry.target };
  const key = recentKey(nextEntry);
  return [nextEntry, ...list.filter((r) => recentKey(r) !== key)].slice(0, MAX_RECENT_SEARCHES);
}

export function removeRecentSearch(list: RecentSearch[], key: string): RecentSearch[] {
  return list.filter((r) => recentKey(r) !== key);
}
