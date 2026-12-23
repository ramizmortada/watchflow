import type {
  TmdbTvEpisode,
  TmdbTvSeason,
  UnifiedTorrentOption,
} from "@/types";

/**
 * Pure download-options rules for MediaDetailView (S2).
 * No React, no DOM, no aliased runtime imports: loaded directly by the
 * `node --experimental-strip-types` check harness.
 */

export type DownloadSortOption =
  | "seeds_desc"
  | "seeds_asc"
  | "size_desc"
  | "size_asc"
  | "quality_desc"
  | "quality_asc";

export const DOWNLOAD_SORT_OPTIONS: { value: DownloadSortOption; label: string }[] = [
  { value: "seeds_desc", label: "Most Seeds" },
  { value: "seeds_asc", label: "Fewest Seeds" },
  { value: "size_desc", label: "Largest Size" },
  { value: "size_asc", label: "Smallest Size" },
  { value: "quality_desc", label: "Highest Quality" },
  { value: "quality_asc", label: "Lowest Quality" },
];

export interface SavedDownloadOptionPrefs {
  provider: string;
  quality: string;
  sortBy: DownloadSortOption;
}

export const DEFAULT_DOWNLOAD_OPTION_PREFS: SavedDownloadOptionPrefs = {
  provider: "all",
  quality: "all",
  sortBy: "seeds_desc",
};

export const DOWNLOAD_OPTIONS_PREFS_KEY = "watchflow_download_options_prefs";

export function parseDownloadOptionPrefs(raw: string | null): SavedDownloadOptionPrefs {
  if (!raw) return DEFAULT_DOWNLOAD_OPTION_PREFS;
  try {
    const parsed = JSON.parse(raw) as Partial<SavedDownloadOptionPrefs>;
    const validSort = DOWNLOAD_SORT_OPTIONS.some((o) => o.value === parsed.sortBy);
    return {
      provider:
        typeof parsed.provider === "string" && parsed.provider
          ? parsed.provider
          : "all",
      quality:
        typeof parsed.quality === "string" && parsed.quality
          ? parsed.quality
          : "all",
      sortBy: validSort
        ? (parsed.sortBy as DownloadSortOption)
        : "seeds_desc",
    };
  } catch {
    return DEFAULT_DOWNLOAD_OPTION_PREFS;
  }
}

export function loadDownloadOptionPrefs(): SavedDownloadOptionPrefs {
  if (typeof localStorage === "undefined") return DEFAULT_DOWNLOAD_OPTION_PREFS;
  try {
    return parseDownloadOptionPrefs(localStorage.getItem(DOWNLOAD_OPTIONS_PREFS_KEY));
  } catch {
    return DEFAULT_DOWNLOAD_OPTION_PREFS;
  }
}

export function saveDownloadOptionPrefs(prefs: SavedDownloadOptionPrefs): void {
  if (typeof localStorage === "undefined") return;
  try {
    localStorage.setItem(
      DOWNLOAD_OPTIONS_PREFS_KEY,
      JSON.stringify({
        provider: prefs.provider,
        quality: prefs.quality,
        sortBy: prefs.sortBy,
      }),
    );
  } catch {
    // ignore storage failures (private mode, quota)
  }
}

/** Parses formatter output like "345.2 MB" / "2.00 GB" / "512 KB" into bytes. */
export function parseSizeToBytes(size: string | null | undefined): number {
  if (!size) return 0;
  const match = size
    .trim()
    .match(/^([\d.,]+)\s*(B|KB|MB|GB|TB|PB)?$/i);
  if (!match) return 0;
  const value = Number(match[1].replace(",", "."));
  if (!Number.isFinite(value)) return 0;
  const unit = (match[2] ?? "B").toUpperCase();
  const factors: Record<string, number> = {
    B: 1,
    KB: 1024,
    MB: 1024 ** 2,
    GB: 1024 ** 3,
    TB: 1024 ** 4,
    PB: 1024 ** 5,
  };
  return value * (factors[unit] ?? 1);
}

/** Higher is better; unknown qualities rank lowest. */
export function qualityRank(quality: string | null | undefined): number {
  const normalized = (quality ?? "").trim().toLowerCase();
  if (!normalized) return 0;
  if (normalized.includes("2160") || normalized.includes("4k")) return 2160;
  const match = normalized.match(/(\d{3,4})p/);
  if (match) return Number(match[1]);
  if (normalized.includes("cam") || normalized.includes("ts")) return 1;
  return 0;
}

export interface ShouldFetchTorrentOptionsInput {
  activeSectionTab: string;
  filesCount: number;
  isInLibrary: boolean;
  mediaType: "movie" | "tv";
  showDownloadOptions: boolean;
}

/** Auto-open for non-library, off-disk, or default downloads tab. */
export function shouldFetchTorrentOptions(input: ShouldFetchTorrentOptionsInput): boolean {
  return (
    !input.isInLibrary ||
    input.showDownloadOptions ||
    input.activeSectionTab === "downloads" ||
    (input.activeSectionTab === "episodes" &&
      input.mediaType !== "tv" &&
      input.filesCount === 0)
  );
}

/**
 * Dedupe key for a torrent option. Direct links from Akwam carry no hash:
 * dedupe them by source, quality, size and a host-independent URL path so
 * mirror copies collapse into one row instead of offering the same file twice.
 */
export function optionDedupKey(o: UnifiedTorrentOption): string {
  if (o.direct_url) {
    let path = o.direct_url.toLowerCase();
    try {
      path = new URL(o.direct_url).pathname.replace(/^\/+|\/+$/g, "");
    } catch {
      // keep the raw URL as the path
    }
    return [
      "direct",
      o.source,
      (o.quality || "").trim().toLowerCase(),
      (o.size || "").trim().toLowerCase(),
      path,
    ].join("|");
  }
  return o.hash || o.magnet || o.torrent_url || o.title;
}

/** Merge targeted results into base results, dedupe, order by seeds desc. */
export function mergeTorrentOptions(
  baseOptions: readonly UnifiedTorrentOption[],
  targetedOptions: readonly UnifiedTorrentOption[],
): UnifiedTorrentOption[] {
  const merged = [...baseOptions];
  const seen = new Set(merged.map(optionDedupKey));
  for (const o of targetedOptions) {
    const k = optionDedupKey(o);
    if (!seen.has(k)) {
      seen.add(k);
      merged.push(o);
    }
  }
  return merged.sort((a, b) => b.seeds - a.seeds);
}

/** Whether a found option should flip the shared title-availability cache. */
export function shouldMarkTitleAvailable(input: {
  optionsCount: number;
  submittedTorrentQuery: string;
  tmdbId: number | null;
}): boolean {
  return (
    input.tmdbId !== null &&
    input.submittedTorrentQuery.trim() === "" &&
    input.optionsCount > 0
  );
}

export function maxTmdbSeasonOf(tmdbSeasons: readonly TmdbTvSeason[]): number | null {
  const nums = tmdbSeasons.map((s) => s.season_number).filter((n) => n > 0);
  return nums.length > 0 ? Math.max(...nums) : null;
}

export function torrentSeasonsFor(
  options: readonly UnifiedTorrentOption[],
  seasons: readonly number[],
  mediaType: "movie" | "tv",
  maxTmdbSeason: number | null,
): number[] {
  if (mediaType !== "tv") return [];
  const set = new Set<number>();
  for (const s of seasons) set.add(s);
  for (const o of options) {
    if (
      o.season != null &&
      o.season > 0 &&
      (maxTmdbSeason === null || o.season <= maxTmdbSeason)
    ) {
      set.add(o.season);
    }
  }
  return Array.from(set).sort((a, b) => a - b);
}

export interface TorrentEpisodeFilterInput {
  currentSeason: number;
  mediaType: "movie" | "tv";
  selectedProvider: string;
  tmdbEpisodes: readonly TmdbTvEpisode[];
  torrentSeasonFilter: string;
}

export function torrentEpisodesFor(
  options: readonly UnifiedTorrentOption[],
  input: TorrentEpisodeFilterInput,
): number[] {
  const { mediaType, selectedProvider, torrentSeasonFilter, currentSeason, tmdbEpisodes } = input;
  if (mediaType !== "tv") return [];
  const set = new Set<number>();
  if (torrentSeasonFilter !== "all" && Number(torrentSeasonFilter) === currentSeason) {
    for (const ep of tmdbEpisodes) set.add(ep.episode_number);
  }
  for (const o of options) {
    if (selectedProvider !== "all" && o.source !== selectedProvider) continue;
    if (torrentSeasonFilter !== "all" && o.season !== Number(torrentSeasonFilter)) continue;
    if (o.episode != null) set.add(o.episode);
  }
  return Array.from(set).sort((a, b) => a - b);
}

export function hasSeasonPacksFor(
  options: readonly UnifiedTorrentOption[],
  input: {
    mediaType: "movie" | "tv";
    selectedProvider: string;
    torrentSeasonFilter: string;
  },
): boolean {
  const { mediaType, selectedProvider, torrentSeasonFilter } = input;
  if (mediaType !== "tv") return false;
  return options.some(
    (o) =>
      (selectedProvider === "all" || o.source === selectedProvider) &&
      (torrentSeasonFilter === "all" || o.season === Number(torrentSeasonFilter)) &&
      o.season != null &&
      o.episode == null,
  );
}

export function seasonTorrentCountsFor(
  options: readonly UnifiedTorrentOption[],
): Map<number, number> {
  const map = new Map<number, number>();
  for (const o of options) {
    if (o.season != null) {
      map.set(o.season, (map.get(o.season) ?? 0) + 1);
    }
  }
  return map;
}

export function episodeTorrentCountsFor(
  options: readonly UnifiedTorrentOption[],
  torrentSeasonFilter: string,
): Map<number, number> {
  const map = new Map<number, number>();
  for (const o of options) {
    if (torrentSeasonFilter !== "all" && o.season !== Number(torrentSeasonFilter)) continue;
    if (o.episode != null) {
      map.set(o.episode, (map.get(o.episode) ?? 0) + 1);
    }
  }
  return map;
}

export function filterBySeasonEpisode(
  options: readonly UnifiedTorrentOption[],
  torrentSeasonFilter: string,
  torrentEpisodeFilter: string,
): UnifiedTorrentOption[] {
  let list = [...options];
  if (torrentSeasonFilter !== "all") {
    const sNum = Number(torrentSeasonFilter);
    list = list.filter((o) => o.season === sNum);
  }
  if (torrentEpisodeFilter === "pack") {
    list = list.filter((o) => o.season != null && o.episode == null);
  } else if (torrentEpisodeFilter !== "all") {
    const eNum = Number(torrentEpisodeFilter);
    list = list.filter((o) => o.episode === eNum);
  }
  return list;
}

export function providerCountsFor(
  options: readonly UnifiedTorrentOption[],
): Record<string, number> {
  const counts: Record<string, number> = { all: options.length };
  for (const o of options) {
    counts[o.source] = (counts[o.source] ?? 0) + 1;
  }
  return counts;
}

export function availableProvidersFor(
  providerCounts: Record<string, number>,
  selectedProvider: string,
): string[] {
  const keys = Object.keys(providerCounts).filter(
    (k) => k !== "all" && ((providerCounts[k] ?? 0) > 0 || selectedProvider === k),
  );
  if (selectedProvider !== "all" && !keys.includes(selectedProvider)) {
    keys.push(selectedProvider);
  }
  return keys.sort(
    (a, b) => (providerCounts[b] ?? 0) - (providerCounts[a] ?? 0) || a.localeCompare(b),
  );
}

const QUALITY_COUNT_ORDER = ["2160p", "4k", "1080p", "720p", "480p", "360p"];

export function qualityCountsFor(
  options: readonly UnifiedTorrentOption[],
): [string, number][] {
  const counts = new Map<string, number>();
  for (const o of options) {
    const q = o.quality?.trim();
    if (!q) continue;
    counts.set(q, (counts.get(q) ?? 0) + 1);
  }
  return Array.from(counts.entries()).sort((a, b) => {
    const ia = QUALITY_COUNT_ORDER.indexOf(a[0].toLowerCase());
    const ib = QUALITY_COUNT_ORDER.indexOf(b[0].toLowerCase());
    if (ia !== -1 && ib !== -1) return ia - ib;
    if (ia !== -1) return -1;
    if (ib !== -1) return 1;
    return b[1] - a[1];
  });
}

export function qualitySelectOptionsFor(
  qualityCounts: readonly (readonly [string, number])[],
  selectedQuality: string,
): { value: string; count: number }[] {
  const entries = qualityCounts.map(([q, count]) => ({ value: q, count }));
  if (
    selectedQuality !== "all" &&
    !entries.some((e) => e.value.toLowerCase() === selectedQuality.toLowerCase())
  ) {
    entries.push({ value: selectedQuality, count: 0 });
  }
  return entries;
}

export interface TorrentFilterSortInput {
  selectedProvider: string;
  selectedQuality: string;
  sortBy: DownloadSortOption;
}

export function filterAndSortTorrentOptions(
  seasonEpisodeFiltered: readonly UnifiedTorrentOption[],
  filters: TorrentFilterSortInput,
): UnifiedTorrentOption[] {
  let base = [...seasonEpisodeFiltered];
  if (filters.selectedProvider !== "all") {
    base = base.filter((o) => o.source === filters.selectedProvider);
  }
  if (filters.selectedQuality !== "all") {
    base = base.filter(
      (o) => o.quality.trim().toLowerCase() === filters.selectedQuality.toLowerCase(),
    );
  }
  const list = [...base];
  const bySeedsDesc = (a: UnifiedTorrentOption, b: UnifiedTorrentOption) =>
    b.seeds - a.seeds;
  switch (filters.sortBy) {
    case "seeds_asc":
      list.sort((a, b) => a.seeds - b.seeds || bySeedsDesc(a, b));
      break;
    case "size_desc":
      list.sort(
        (a, b) =>
          parseSizeToBytes(b.size) - parseSizeToBytes(a.size) ||
          bySeedsDesc(a, b),
      );
      break;
    case "size_asc":
      list.sort(
        (a, b) =>
          parseSizeToBytes(a.size) - parseSizeToBytes(b.size) ||
          bySeedsDesc(a, b),
      );
      break;
    case "quality_desc":
      list.sort(
        (a, b) =>
          qualityRank(b.quality) - qualityRank(a.quality) ||
          parseSizeToBytes(b.size) - parseSizeToBytes(a.size) ||
          bySeedsDesc(a, b),
      );
      break;
    case "quality_asc":
      list.sort(
        (a, b) =>
          qualityRank(a.quality) - qualityRank(b.quality) ||
          parseSizeToBytes(a.size) - parseSizeToBytes(b.size) ||
          bySeedsDesc(a, b),
      );
      break;
    default:
      list.sort(bySeedsDesc);
  }
  return list;
}

export function hasActiveTorrentFiltersFor(input: {
  selectedProvider: string;
  selectedQuality: string;
  torrentEpisodeFilter: string;
  torrentSeasonFilter: string;
}): boolean {
  return (
    input.selectedProvider !== "all" ||
    input.selectedQuality !== "all" ||
    input.torrentSeasonFilter !== "all" ||
    input.torrentEpisodeFilter !== "all"
  );
}

/**
 * When the user unchecked some files in the Add Download dialog, pass only
 * that subset; otherwise let qBittorrent add every file.
 */
export function selectedFileSubset(
  previewFileCount: number | null | undefined,
  selectedFileIndices: number[] | null,
): number[] | undefined {
  if (previewFileCount == null || !selectedFileIndices) return undefined;
  return selectedFileIndices.length > 0 && selectedFileIndices.length < previewFileCount
    ? selectedFileIndices
    : undefined;
}
