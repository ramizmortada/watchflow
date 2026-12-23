import { useEffect, useMemo, useState } from "react";
import type { Dispatch, RefObject, SetStateAction } from "react";
import { useQuery, type QueryClient } from "@tanstack/react-query";
import { open as openDialog } from "@tauri-apps/plugin-dialog";

import { api } from "@/lib/api";
import { withStreamTimeout, type ActiveStreamSession } from "@/lib/useStreamSession";
import type { ToastContent } from "@/components/ui/toast";
import type {
  MediaFile,
  TmdbTvEpisode,
  TmdbTvSeason,
  TorrentItem,
  TorrentMetadataPreview,
  UnifiedTorrentOption,
  WatchedFolder,
} from "@/types";
import type { TitleSectionTab } from "./helpers";
import type { DownloadOptionsTabProps } from "./DownloadOptionsTab";
import {
  availableProvidersFor,
  episodeTorrentCountsFor,
  filterAndSortTorrentOptions,
  filterBySeasonEpisode,
  hasActiveTorrentFiltersFor,
  hasSeasonPacksFor,
  loadDownloadOptionPrefs,
  maxTmdbSeasonOf,
  mergeTorrentOptions,
  providerCountsFor,
  qualityCountsFor,
  qualitySelectOptionsFor,
  saveDownloadOptionPrefs,
  seasonTorrentCountsFor,
  selectedFileSubset,
  shouldFetchTorrentOptions,
  shouldMarkTitleAvailable,
  torrentEpisodesFor,
  torrentSeasonsFor,
  type DownloadSortOption,
  type SavedDownloadOptionPrefs,
} from "./downloadOptionsRules";

/** Stream/query collaborators the section tab calls back into. */
export interface DownloadOptionsStreamOutcomes {
  handleCancelStreamFor: (key: string, starting: boolean) => void;
  handleStreamActiveTorrent: (torrent?: TorrentItem) => void;
  handleStreamOption: (opt: UnifiedTorrentOption, key: string) => void;
  handleToggleActiveTorrent: (torrent?: TorrentItem) => void;
  reopenLaunchedStream: () => void;
  setStreamError: Dispatch<SetStateAction<string | null>>;
  startingStreamKey: string | null;
  streamError: string | null;
  streamLaunchedHash: string | null;
  streamSession: ActiveStreamSession | null;
  togglingTorrents: Record<string, "pausing" | "resuming">;
}

export interface DownloadOptionsSectionParams {
  // Title identity
  director: string | null;
  genres: string[];
  imdbId: string | null;
  isInWishlist: boolean;
  itemId: number | null;
  mediaType: "movie" | "tv";
  rating: number | null;
  runtime: number | null;
  title: string;
  tmdbId: number | null;
  year: number | null;
  // Season / library context
  activeSectionTab: TitleSectionTab;
  currentSeason: number;
  files: MediaFile[];
  folders: WatchedFolder[];
  isInLibrary: boolean;
  seasons: number[];
  tmdbEpisodes: TmdbTvEpisode[];
  tmdbSeasons: TmdbTvSeason[];
  // qBittorrent rows
  qbtTorrents: TorrentItem[];
  // Outcomes / collaborators
  downloadSectionRef: RefObject<HTMLDivElement | null>;
  queryClient: QueryClient;
  resetKey: string;
  showToast: (input: ToastContent) => void;
  stream: DownloadOptionsStreamOutcomes;
}

export interface DownloadOptionsSectionResult {
  /** Ready-to-spread props for `DownloadOptionsTab`. */
  tab: DownloadOptionsTabProps;
  /** Ready-to-spread add-download slice for `DetailDialogs`. */
  addDialog: {
    addError: string | null;
    handleAddTorrent: (paused: boolean) => Promise<void>;
    handleBrowseFolder: () => Promise<void>;
    optionPreview: TorrentMetadataPreview | null;
    optionPreviewLoading: boolean;
    savePath: string;
    selectedFileIndices: number[] | null;
    selectedOption: UnifiedTorrentOption | null;
    setSavePath: Dispatch<SetStateAction<string>>;
    setSelectedFileIndices: Dispatch<SetStateAction<number[] | null>>;
    setSelectedOption: Dispatch<SetStateAction<UnifiedTorrentOption | null>>;
  };
  /** Inputs the parent's title-availability badge derives from. */
  availability: {
    loadingTorrents: boolean;
    optionsCount: number;
    shouldFetchTorrents: boolean;
    submittedTorrentQuery: string;
    torrentError: boolean;
  };
  /** Show the download-options search inside an already-in-library title. */
  setShowDownloadOptions: Dispatch<SetStateAction<boolean>>;
  /** Focus a specific episode's downloads (filters + selection reset). */
  selectEpisodeDownload: (seasonNum: number, episodeNum: number) => void;
}

/**
 * Owns the MediaDetail download-options section: filter/search/selection/prefs
 * state, torrent queries, merge/count/sort derivation via the pure rules module,
 * and the Add-Download handoff. The parent passes title identity, season
 * context, qbt rows and outcomes.
 */
export function useDownloadOptionsSection(
  params: DownloadOptionsSectionParams,
): DownloadOptionsSectionResult {
  const {
    activeSectionTab,
    currentSeason,
    director,
    downloadSectionRef,
    files,
    folders,
    genres,
    imdbId,
    isInLibrary,
    isInWishlist,
    itemId,
    mediaType,
    qbtTorrents,
    queryClient,
    rating,
    resetKey,
    runtime,
    seasons,
    showToast,
    stream,
    title,
    tmdbEpisodes,
    tmdbId,
    tmdbSeasons,
    year,
  } = params;

  // ----- state: prefs + search/filters + selection + add-download dialog ----
  const [initialDownloadPrefs] = useState<SavedDownloadOptionPrefs>(() =>
    loadDownloadOptionPrefs(),
  );
  const [selectedProvider, setSelectedProvider] = useState<string>(
    initialDownloadPrefs.provider,
  );
  const [selectedQuality, setSelectedQuality] = useState<string>(
    initialDownloadPrefs.quality,
  );
  const [downloadSortBy, setDownloadSortBy] = useState<DownloadSortOption>(
    initialDownloadPrefs.sortBy,
  );
  useEffect(() => {
    saveDownloadOptionPrefs({
      provider: selectedProvider,
      quality: selectedQuality,
      sortBy: downloadSortBy,
    });
  }, [selectedProvider, selectedQuality, downloadSortBy]);

  const [showDownloadOptions, setShowDownloadOptions] = useState(false);
  const [customTorrentQuery, setCustomTorrentQuery] = useState("");
  const [submittedTorrentQuery, setSubmittedTorrentQuery] = useState("");
  const [torrentSeasonFilter, setTorrentSeasonFilter] = useState<string>("all");
  const [torrentEpisodeFilter, setTorrentEpisodeFilter] = useState<string>("all");
  const [selectedOption, setSelectedOption] = useState<UnifiedTorrentOption | null>(null);
  const [selectedFileIndices, setSelectedFileIndices] = useState<number[] | null>(null);
  const [optionPreview, setOptionPreview] = useState<TorrentMetadataPreview | null>(null);
  const [optionPreviewLoading, setOptionPreviewLoading] = useState(false);
  const [savePath, setSavePath] = useState("");
  const [addError, setAddError] = useState<string | null>(null);

  useEffect(() => {
    setOptionPreview(null);
    setSelectedFileIndices(null);
    setOptionPreviewLoading(false);
  }, [selectedOption]);

  // Reset per-title section state when the title changes.
  useEffect(() => {
    setCustomTorrentQuery("");
    setSubmittedTorrentQuery("");
    setTorrentSeasonFilter("all");
    setTorrentEpisodeFilter("all");
    setSelectedOption(null);
    setAddError(null);
    setShowDownloadOptions(false);
  }, [resetKey]);

  // Default download save path: existing show folder, else watched folder.
  useEffect(() => {
    if (folders.length === 0) return;
    // If TV show already has files in library, default to that show's folder
    if (mediaType === "tv" && files.length > 0) {
      const samplePath = files[0].file_path;
      const sep = samplePath.includes("\\") ? "\\" : "/";
      const parts = samplePath.split(/[\\/]/);
      parts.pop(); // remove filename
      const parent = parts[parts.length - 1] ?? "";
      if (/^(season\s*\d+|s\d{1,2})$/i.test(parent.trim())) {
        parts.pop();
      }
      const existingShowDir = parts.join(sep);
      if (existingShowDir) {
        setSavePath((prev) => prev || existingShowDir);
        return;
      }
    }
    const desiredHint = mediaType === "tv" ? "tv" : "movie";
    const matched = folders.find((f) => f.media_hint === desiredHint) ?? folders[0];
    if (matched) {
      if (mediaType === "tv" && title.trim()) {
        const cleanTitle = title.replace(/[<>:"/\\|?*]+/g, "").trim();
        const sep = matched.path.includes("\\") ? "\\" : "/";
        const folderName = year ? `${cleanTitle} (${year})` : cleanTitle;
        const base = matched.path.replace(/[\\/]+$/, "");
        setSavePath((prev) => prev || `${base}${sep}${folderName}`);
      } else {
        setSavePath((prev) => prev || matched.path);
      }
    }
  }, [folders, mediaType, files, title, year]);

  // ----- torrent queries -----------------------------------------------------
  const shouldFetchTorrents = shouldFetchTorrentOptions({
    activeSectionTab,
    filesCount: files.length,
    isInLibrary,
    mediaType,
    showDownloadOptions,
  });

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

  // ----- derivation via the pure rules --------------------------------------
  const options = useMemo(
    () => mergeTorrentOptions(baseOptions, targetedOptions),
    [baseOptions, targetedOptions],
  );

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

  const maxTmdbSeason = useMemo(() => maxTmdbSeasonOf(tmdbSeasons), [tmdbSeasons]);

  const torrentSeasons = useMemo(
    () => torrentSeasonsFor(options, seasons, mediaType, maxTmdbSeason),
    [options, seasons, mediaType, maxTmdbSeason],
  );

  const torrentEpisodes = useMemo(
    () =>
      torrentEpisodesFor(options, {
        currentSeason,
        mediaType,
        selectedProvider,
        tmdbEpisodes,
        torrentSeasonFilter,
      }),
    [options, mediaType, selectedProvider, torrentSeasonFilter, currentSeason, tmdbEpisodes],
  );

  const hasSeasonPacks = useMemo(
    () => hasSeasonPacksFor(options, { mediaType, selectedProvider, torrentSeasonFilter }),
    [options, mediaType, selectedProvider, torrentSeasonFilter],
  );

  const seasonTorrentCounts = useMemo(() => seasonTorrentCountsFor(options), [options]);

  const episodeTorrentCounts = useMemo(
    () => episodeTorrentCountsFor(options, torrentSeasonFilter),
    [options, torrentSeasonFilter],
  );

  const seasonEpisodeFiltered = useMemo(
    () => filterBySeasonEpisode(options, torrentSeasonFilter, torrentEpisodeFilter),
    [options, torrentSeasonFilter, torrentEpisodeFilter],
  );

  const providerCounts = useMemo(
    () => providerCountsFor(seasonEpisodeFiltered),
    [seasonEpisodeFiltered],
  );

  const availableProviders = useMemo(
    () => availableProvidersFor(providerCounts, selectedProvider),
    [providerCounts, selectedProvider],
  );

  const qualityCounts = useMemo(
    () => qualityCountsFor(seasonEpisodeFiltered),
    [seasonEpisodeFiltered],
  );

  const qualitySelectOptions = useMemo(
    () => qualitySelectOptionsFor(qualityCounts, selectedQuality),
    [qualityCounts, selectedQuality],
  );

  const filteredOptions = useMemo(
    () =>
      filterAndSortTorrentOptions(seasonEpisodeFiltered, {
        selectedProvider,
        selectedQuality,
        sortBy: downloadSortBy,
      }),
    [seasonEpisodeFiltered, selectedProvider, selectedQuality, downloadSortBy],
  );

  const hasActiveTorrentFilters = hasActiveTorrentFiltersFor({
    selectedProvider,
    selectedQuality,
    torrentSeasonFilter,
    torrentEpisodeFilter,
  });

  // Explicit write effect (out of the pure derivation): when the detail search
  // finds downloadable options, flip the shared availability result so the
  // badge (and cards) match what the page shows instead of keeping an older
  // "Check availability" cached answer.
  const shouldMarkAvailable = shouldMarkTitleAvailable({
    optionsCount: options.length,
    submittedTorrentQuery,
    tmdbId,
  });
  useEffect(() => {
    if (!shouldMarkAvailable || tmdbId === null) return;
    const key = ["title-availability", mediaType, tmdbId] as const;
    if (queryClient.getQueryData<boolean>(key) !== true) {
      queryClient.setQueryData(key, true);
    }
    void api.markTitleAvailable(mediaType, tmdbId).catch(() => {});
  }, [shouldMarkAvailable, tmdbId, mediaType, queryClient]);

  // ----- actions -------------------------------------------------------------
  const selectEpisodeDownload = (seasonNum: number, episodeNum: number) => {
    setTorrentSeasonFilter(String(seasonNum));
    setTorrentEpisodeFilter(String(episodeNum));
    setSelectedOption(null);
    setShowDownloadOptions(true);
  };

  async function handleBrowseFolder() {
    const selected = await openDialog({ directory: true, multiple: false });
    if (typeof selected === "string" && selected) {
      setSavePath(selected);
    }
  }

  async function handleAddTorrent(paused: boolean) {
    if (!selectedOption) return;
    const option = selectedOption;
    const targetSavePath = savePath.trim() || undefined;
    if (option.direct_url) {
      setSelectedOption(null);
      setAddError(null);
      try {
        const outPath = await withStreamTimeout(
          api.downloadDirectMedia({
            directUrl: option.direct_url,
            headers: option.headers ?? null,
            savePath: targetSavePath ?? null,
            title: title || option.title,
            year,
            mediaType,
            tmdbId,
          }),
        );
        queryClient.invalidateQueries({ queryKey: ["qbt-torrents"] });
        showToast(`Downloading to ${outPath}`);
      } catch (e) {
        setAddError(e instanceof Error ? e.message : String(e));
      }
      return;
    }
    const optimisticHash = (option.hash || `pending-${Date.now()}`).toLowerCase();

    // Optimistic update: close modal, show Active Download card, and toast immediately
    const previousTorrents = queryClient.getQueryData<TorrentItem[]>(["qbt-torrents"]);
    const optimisticItem: TorrentItem = {
      hash: optimisticHash,
      name: option.title,
      size: 0,
      progress: 0,
      dlspeed: 0,
      upspeed: 0,
      eta: 8640000,
      state: paused ? "pausedDL" : "metaDL",
      num_seeds: option.seeds,
      num_leechs: option.peers,
      save_path: targetSavePath ?? "",
      content_path: "",
      added_on: Math.floor(Date.now() / 1000),
      category: mediaType === "tv" ? "tv" : "movies",
      title,
      year,
      director,
      genres,
      media_type: mediaType,
      tmdb_id: tmdbId,
      poster_local_path: null,
      rating,
      runtime,
      resolution: option.quality || null,
      is_media: true,
      media_item_id: itemId,
    };

    queryClient.setQueryData<TorrentItem[]>(["qbt-torrents"], (old = []) => {
      if (old.some((t) => t.hash.toLowerCase() === optimisticHash)) return old;
      return [optimisticItem, ...old];
    });
    setSelectedOption(null);
    setAddError(null);
    showToast(
      paused
        ? `Added "${title}" (Paused) to Downloads`
        : `Started downloading "${title}"`,
    );

    const onlyFilesParam = selectedFileSubset(
      optionPreview ? optionPreview.files.length : null,
      selectedFileIndices,
    );

    try {
      await api.qbtAddMagnet(option.magnet, targetSavePath, paused, {
        category: mediaType === "tv" ? "tv" : "movies",
        torrentUrl: option.torrent_url ?? undefined,
        hash: option.hash ?? undefined,
        title,
        year: year ?? undefined,
        resolution: option.quality ?? undefined,
        tmdbId: tmdbId ?? undefined,
        mediaType,
        onlyFiles: onlyFilesParam,
      });
      if (mediaType === "movie" && isInWishlist && tmdbId) {
        api.removeWantToDownload(tmdbId, "movie").catch(() => {});
      }
      queryClient.invalidateQueries({ queryKey: ["qbt-torrents"] });
      queryClient.invalidateQueries({ queryKey: ["want-to-download"] });
      queryClient.invalidateQueries({ queryKey: ["title-availability"] });
      queryClient.invalidateQueries({ queryKey: ["discover-media"] });
    } catch (err) {
      if (previousTorrents) {
        queryClient.setQueryData(["qbt-torrents"], previousTorrents);
      } else {
        queryClient.invalidateQueries({ queryKey: ["qbt-torrents"] });
      }
      showToast(err instanceof Error ? err.message : String(err));
    }
  }

  const tab: DownloadOptionsTabProps = {
    availableProviders,
    customTorrentQuery,
    downloadSectionRef,
    downloadSortBy,
    episodeTorrentCounts,
    filteredOptions,
    handleCancelStreamFor: stream.handleCancelStreamFor,
    handleStreamActiveTorrent: stream.handleStreamActiveTorrent,
    handleStreamOption: stream.handleStreamOption,
    handleToggleActiveTorrent: stream.handleToggleActiveTorrent,
    hasActiveTorrentFilters,
    hasSeasonPacks,
    loadingTorrents,
    mediaType,
    options,
    providerCounts,
    qbtTorrents,
    qualityCounts,
    qualitySelectOptions,
    refetchTorrents,
    reopenLaunchedStream: stream.reopenLaunchedStream,
    seasonTorrentCounts,
    selectedOption,
    selectedProvider,
    selectedQuality,
    setAddError,
    setCustomTorrentQuery,
    setDownloadSortBy,
    setSelectedOption,
    setSelectedProvider,
    setSelectedQuality,
    setShowDownloadOptions,
    setStreamError: stream.setStreamError,
    setSubmittedTorrentQuery,
    setTorrentEpisodeFilter,
    setTorrentSeasonFilter,
    shouldFetchTorrents,
    startingStreamKey: stream.startingStreamKey,
    streamError: stream.streamError,
    streamLaunchedHash: stream.streamLaunchedHash,
    streamSession: stream.streamSession,
    targetSeasonNum,
    title,
    togglingTorrents: stream.togglingTorrents,
    torrentEpisodeFilter,
    torrentEpisodes,
    torrentError,
    torrentErrorObj,
    torrentSeasonFilter,
    torrentSeasons,
  };

  return {
    tab,
    addDialog: {
      addError,
      handleAddTorrent,
      handleBrowseFolder,
      optionPreview,
      optionPreviewLoading,
      savePath,
      selectedFileIndices,
      selectedOption,
      setSavePath,
      setSelectedFileIndices,
      setSelectedOption,
    },
    availability: {
      loadingTorrents,
      optionsCount: options.length,
      shouldFetchTorrents,
      submittedTorrentQuery,
      torrentError,
    },
    setShowDownloadOptions,
    selectEpisodeDownload,
  };
}
