import { useEffect, useMemo } from "react";
import { useQuery, type QueryClient } from "@tanstack/react-query";

import { api } from "@/lib/api";
import type {
  MediaFile,
  TmdbTvEpisode,
  TmdbTvSeason,
  UnifiedTorrentOption,
} from "@/types";
import {
  parseSizeToBytes,
  qualityRank,
  type DownloadSortOption,
  type TitleSectionTab,
} from "./helpers";

export interface DownloadOptionsParams {
  activeSectionTab: TitleSectionTab;
  currentSeason: number;
  downloadSortBy: DownloadSortOption;
  files: MediaFile[];
  imdbId: string | null;
  isInLibrary: boolean;
  mediaType: "movie" | "tv";
  queryClient: QueryClient;
  seasons: number[];
  selectedProvider: string;
  selectedQuality: string;
  showDownloadOptions: boolean;
  submittedTorrentQuery: string;
  title: string;
  tmdbEpisodes: TmdbTvEpisode[];
  tmdbId: number | null;
  tmdbSeasons: TmdbTvSeason[];
  torrentEpisodeFilter: string;
  torrentSeasonFilter: string;
  year: number | null;
}

export interface DownloadOptionsResult {
  shouldFetchTorrents: boolean;
  targetSeasonNum: number | null;
  options: UnifiedTorrentOption[];
  loadingTorrents: boolean;
  refetchTorrents: () => void;
  torrentSeasons: number[];
  torrentEpisodes: number[];
  hasSeasonPacks: boolean;
  seasonTorrentCounts: Map<number, number>;
  episodeTorrentCounts: Map<number, number>;
  providerCounts: Record<string, number>;
  availableProviders: string[];
  qualityCounts: [string, number][];
  qualitySelectOptions: { value: string; count: number }[];
  filteredOptions: UnifiedTorrentOption[];
  hasActiveTorrentFilters: boolean;
  torrentError: boolean;
  torrentErrorObj: Error | null;
}

/**
 * Torrent download-options queries and derived filters for `MediaDetailView`.
 * Calls hooks unconditionally in the same order as the original inline block;
 * all state stays owned by the parent component.
 */
export function useDownloadOptions(params: DownloadOptionsParams): DownloadOptionsResult {
  const {
    activeSectionTab,
    currentSeason,
    downloadSortBy,
    files,
    imdbId,
    isInLibrary,
    mediaType,
    queryClient,
    seasons,
    selectedProvider,
    selectedQuality,
    showDownloadOptions,
    submittedTorrentQuery,
    title,
    tmdbEpisodes,
    tmdbId,
    tmdbSeasons,
    torrentEpisodeFilter,
    torrentSeasonFilter,
    year,
  } = params;

  // Torrent search options (auto-open for non-library, off-disk, or default downloads tab)
  const shouldFetchTorrents =
    !isInLibrary ||
    showDownloadOptions ||
    activeSectionTab === "downloads" ||
    (activeSectionTab === "episodes" &&
      mediaType !== "tv" &&
      files.length === 0);

  const {
    data: baseOptions = [],
    isLoading: loadingBaseTorrents,
    isFetching: fetchingBaseTorrents,
    isError: torrentError,
    error: torrentErrorObj,
    refetch: refetchBaseTorrents,
  } = useQuery({
    queryKey: [
      "torrent-search-detail",
      tmdbId ?? 0,
      imdbId ?? "",
      mediaType,
      title,
      year,
      submittedTorrentQuery,
    ],
    queryFn: () =>
      api.searchTorrentsForTitle({
        tmdbId: tmdbId ?? 0,
        imdbId,
        mediaType,
        title,
        year,
        customQuery: submittedTorrentQuery.trim() || null,
      }),
    enabled: shouldFetchTorrents && title.trim().length > 0,
    staleTime: 30 * 60 * 1000,
    gcTime: 60 * 60 * 1000,
    refetchOnWindowFocus: false,
    refetchOnMount: false,
  });

  const targetSeasonNum =
    torrentSeasonFilter !== "all" ? Number(torrentSeasonFilter) : null;
  const targetEpisodeNum =
    torrentEpisodeFilter !== "all" && torrentEpisodeFilter !== "pack"
      ? Number(torrentEpisodeFilter)
      : null;

  const {
    data: targetedOptions = [],
    isLoading: loadingTargetedTorrents,
    isFetching: fetchingTargetedTorrents,
    refetch: refetchTargetedTorrents,
  } = useQuery({
    queryKey: [
      "torrent-search-episode",
      tmdbId ?? 0,
      mediaType,
      title,
      year,
      targetSeasonNum,
      targetEpisodeNum,
    ],
    queryFn: () =>
      api.searchTorrentsForTitle({
        tmdbId: tmdbId ?? 0,
        imdbId,
        mediaType,
        title,
        year,
        season: targetSeasonNum,
        episode: targetEpisodeNum,
      }),
    enabled:
      shouldFetchTorrents &&
      mediaType === "tv" &&
      title.trim().length > 0 &&
      targetSeasonNum !== null,
    staleTime: 30 * 60 * 1000,
    gcTime: 60 * 60 * 1000,
    refetchOnWindowFocus: false,
    refetchOnMount: false,
  });

  const options = useMemo(() => {
    // Direct links from Akwam carry no hash: dedupe them by source, quality,
    // size and a host-independent URL path so mirror copies collapse into one
    // row instead of offering the same file twice.
    const optionKey = (o: UnifiedTorrentOption) => {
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
    };
    const merged = [...baseOptions];
    const seen = new Set(merged.map(optionKey));
    for (const o of targetedOptions) {
      const k = optionKey(o);
      if (!seen.has(k)) {
        seen.add(k);
        merged.push(o);
      }
    }
    return merged.sort((a, b) => b.seeds - a.seeds);
  }, [baseOptions, targetedOptions]);

  // When the detail search finds downloadable options, flip the shared
  // availability result so the badge (and cards) match what the page shows
  // instead of keeping an older "Check availability" cached answer.
  useEffect(() => {
    if (
      tmdbId === null ||
      submittedTorrentQuery.trim() !== "" ||
      options.length === 0
    ) {
      return;
    }
    const key = ["title-availability", mediaType, tmdbId] as const;
    if (queryClient.getQueryData<boolean>(key) !== true) {
      queryClient.setQueryData(key, true);
    }
    void api.markTitleAvailable(mediaType, tmdbId).catch(() => {});
  }, [options.length, tmdbId, mediaType, submittedTorrentQuery, queryClient]);

  const loadingTorrents =
    loadingBaseTorrents ||
    fetchingBaseTorrents ||
    (targetSeasonNum !== null && (loadingTargetedTorrents || fetchingTargetedTorrents));

  const refetchTorrents = () => {
    void refetchBaseTorrents({ cancelRefetch: true });
    if (targetSeasonNum !== null) {
      void refetchTargetedTorrents({ cancelRefetch: true });
    }
  };

  const maxTmdbSeason = useMemo(() => {
    const nums = tmdbSeasons.map((s) => s.season_number).filter((n) => n > 0);
    return nums.length > 0 ? Math.max(...nums) : null;
  }, [tmdbSeasons]);

  const torrentSeasons = useMemo(() => {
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
  }, [options, seasons, mediaType, maxTmdbSeason]);

  const torrentEpisodes = useMemo(() => {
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
  }, [options, mediaType, selectedProvider, torrentSeasonFilter, currentSeason, tmdbEpisodes]);

  const hasSeasonPacks = useMemo(() => {
    if (mediaType !== "tv") return false;
    return options.some(
      (o) =>
        (selectedProvider === "all" || o.source === selectedProvider) &&
        (torrentSeasonFilter === "all" || o.season === Number(torrentSeasonFilter)) &&
        o.season != null &&
        o.episode == null,
    );
  }, [options, mediaType, selectedProvider, torrentSeasonFilter]);

  const seasonTorrentCounts = useMemo(() => {
    const map = new Map<number, number>();
    for (const o of options) {
      if (o.season != null) {
        map.set(o.season, (map.get(o.season) ?? 0) + 1);
      }
    }
    return map;
  }, [options]);

  const episodeTorrentCounts = useMemo(() => {
    const map = new Map<number, number>();
    for (const o of options) {
      if (torrentSeasonFilter !== "all" && o.season !== Number(torrentSeasonFilter)) continue;
      if (o.episode != null) {
        map.set(o.episode, (map.get(o.episode) ?? 0) + 1);
      }
    }
    return map;
  }, [options, torrentSeasonFilter]);

  const seasonEpisodeFiltered = useMemo(() => {
    let list = options;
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
  }, [options, torrentSeasonFilter, torrentEpisodeFilter]);

  const providerCounts = useMemo(() => {
    const counts: Record<string, number> = {
      all: seasonEpisodeFiltered.length,
    };
    for (const o of seasonEpisodeFiltered) {
      counts[o.source] = (counts[o.source] ?? 0) + 1;
    }
    return counts;
  }, [seasonEpisodeFiltered]);

  const availableProviders = useMemo(() => {
    const keys = Object.keys(providerCounts).filter(
      (k) => k !== "all" && ((providerCounts[k] ?? 0) > 0 || selectedProvider === k),
    );
    if (selectedProvider !== "all" && !keys.includes(selectedProvider)) {
      keys.push(selectedProvider);
    }
    return keys.sort((a, b) => (providerCounts[b] ?? 0) - (providerCounts[a] ?? 0) || a.localeCompare(b));
  }, [providerCounts, selectedProvider]);

  const qualityCounts = useMemo(() => {
    const counts = new Map<string, number>();
    for (const o of seasonEpisodeFiltered) {
      const q = o.quality?.trim();
      if (!q) continue;
      counts.set(q, (counts.get(q) ?? 0) + 1);
    }
    const order = ["2160p", "4k", "1080p", "720p", "480p", "360p"];
    return Array.from(counts.entries()).sort((a, b) => {
      const ia = order.indexOf(a[0].toLowerCase());
      const ib = order.indexOf(b[0].toLowerCase());
      if (ia !== -1 && ib !== -1) return ia - ib;
      if (ia !== -1) return -1;
      if (ib !== -1) return 1;
      return b[1] - a[1];
    });
  }, [seasonEpisodeFiltered]);

  const qualitySelectOptions = useMemo(() => {
    const entries = qualityCounts.map(([q, count]) => ({ value: q, count }));
    if (
      selectedQuality !== "all" &&
      !entries.some((e) => e.value.toLowerCase() === selectedQuality.toLowerCase())
    ) {
      entries.push({ value: selectedQuality, count: 0 });
    }
    return entries;
  }, [qualityCounts, selectedQuality]);

  const filteredOptions = useMemo(() => {
    let base = seasonEpisodeFiltered;
    if (selectedProvider !== "all") {
      base = base.filter((o) => o.source === selectedProvider);
    }
    if (selectedQuality !== "all") {
      base = base.filter(
        (o) =>
          o.quality.trim().toLowerCase() === selectedQuality.toLowerCase(),
      );
    }
    const list = [...base];
    const bySeedsDesc = (a: UnifiedTorrentOption, b: UnifiedTorrentOption) =>
      b.seeds - a.seeds;
    switch (downloadSortBy) {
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
  }, [seasonEpisodeFiltered, selectedProvider, selectedQuality, downloadSortBy]);

  const hasActiveTorrentFilters =
    selectedProvider !== "all" ||
    selectedQuality !== "all" ||
    torrentSeasonFilter !== "all" ||
    torrentEpisodeFilter !== "all";
  return {
    shouldFetchTorrents,
    targetSeasonNum,
    options,
    loadingTorrents,
    refetchTorrents,
    torrentSeasons,
    torrentEpisodes,
    hasSeasonPacks,
    seasonTorrentCounts,
    episodeTorrentCounts,
    providerCounts,
    availableProviders,
    qualityCounts,
    qualitySelectOptions,
    filteredOptions,
    hasActiveTorrentFilters,
    torrentError,
    torrentErrorObj,
  };
}
