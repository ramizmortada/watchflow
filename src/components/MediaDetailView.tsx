import { useEffect, useMemo, useRef, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import {
  Download,
  Film,
  Image as ImageIcon,
  Layers,
  LayoutList,
  ListPlus,
  PenSquare,
  Subtitles,
  Tv,
} from "lucide-react";
import { api, localImageUrl } from "@/lib/api";
import { rankByQuery } from "@/lib/fuzzy";
import { openInPlayer, type PlaybackMeta } from "@/lib/playback";
import { useTitleAvailability } from "@/lib/useTitleAvailability";
import { availabilityKeyId } from "@/lib/wishlistIdentity";
import {
  useStreamSession,
  withStreamTimeout,
} from "@/lib/useStreamSession";
import type { StorageAvailability } from "@/components/ui/storage-state-badge";
import type {
  DiscoverDetailTarget,
  MediaFile,
  PlaybackProgress,
  Screenshot,
  TmdbTvEpisode,
  TorrentItem,
  UnifiedTorrentOption,
} from "@/types";
import { MediaLogsSection } from "@/components/MediaLogsSection";
import { MediaDetailSkeleton } from "@/components/ui/skeleton";
import { Button } from "@/components/ui/button";
import { SegmentedTabs } from "@/components/ui/segmented-tabs";
import { showAppToast, Toast, useToast } from "@/components/ui/toast";
import { resumeLabel } from "@/lib/utils";
import { isTorrentPaused } from "@/components/downloads/torrentState";
import { HeroSection } from "./media-detail/HeroSection";
import { TitleDetailsEditor } from "./media-detail/TitleDetailsEditor";
import { TrailerDialog } from "./media-detail/TrailerDialog";
import { EpisodesTab } from "./media-detail/EpisodesTab";
import { ActiveDownloadsTab } from "./media-detail/ActiveDownloadsTab";
import { DownloadOptionsTab } from "./media-detail/DownloadOptionsTab";
import { createTitleLifecycle } from "./media-detail/titleLifecycle";
import {
  createStreamRowContext,
  qbtStreamKey,
  type DownloadOptionsStreamActions,
} from "./media-detail/streamRows";
import { SubtitlesTab } from "./media-detail/SubtitlesTab";
import { DetailDialogs } from "./media-detail/DetailDialogs";
import { EntryComposerDialog } from "@/components/EntryComposerDialog";
import { AddToListDialog } from "@/components/AddToListDialog";
import { FileContextMenu } from "@/components/FileContextMenu";
import { ScreenshotsSection } from "./media-detail/ScreenshotsSection";
import { useDownloadOptionsSection } from "./media-detail/useDownloadOptionsSection";
import {
  loadRememberedTitleTab,
  parseTorrentSeasonEpisode,
  sameLocalPath,
  saveRememberedTitleTab,
  type TitleSectionTab,
} from "./media-detail/helpers";
import { isCustomTitle } from "@/lib/titleMetadata";

/** Which file/episode the Subtitles tab (or picker) targets. */
export type SubtitleTarget = {
  filePath: string;
  label: string;
  season?: number | null;
  episode?: number | null;
};

/** Right-click menu state for a local file card. */
export type FileMenuState = {
  x: number;
  y: number;
  file: MediaFile;
} | null;

/** E4: a missing episode whose download options the player asked to open. */
export interface EpisodeDownloadTarget {
  mediaItemId: number;
  season: number;
  episode: number;
  /** Changes on every request so the same episode can be requested again. */
  nonce: number;
}

/** Opens a library title on its page and enters inline edit mode. */
export interface TitleEditRequest {
  id: number;
  /** Changes on every request so the same title can be requested again. */
  nonce: number;
}

interface MediaDetailViewProps {
  mediaId?: number | null;
  discoverTarget?: DiscoverDetailTarget | null;
  targetLogId?: number | null;
  /** E4: player playlist / next-episode "Find download" bridge. */
  downloadTarget?: EpisodeDownloadTarget | null;
  onDownloadTargetConsumed?: () => void;
  /** Context-menu "Edit Details": open inline editing for this title. */
  editRequest?: TitleEditRequest | null;
  onEditRequestConsumed?: () => void;
  onBack: () => void;
  /** Switches the open title page to another library id (Fix Match merge). */
  onOpenMedia: (mediaId: number) => void;
  onFilterByDirector: (director: string) => void;
  onFilterByGenre: (genre: string) => void;
  /** Opens Settings → Search Providers (yts) from the download options toolbar. */
  onOpenSettings: () => void;
}

export function MediaDetailView({
  mediaId,
  discoverTarget,
  targetLogId = null,
  downloadTarget = null,
  onDownloadTargetConsumed,
  editRequest = null,
  onEditRequestConsumed,
  onBack,
  onOpenMedia,
  onFilterByDirector,
  onFilterByGenre,
  onOpenSettings,
}: MediaDetailViewProps) {
  const queryClient = useQueryClient();
  const { data: qbtTorrents = [] } = useQuery({
    queryKey: ["qbt-torrents"],
    queryFn: api.qbtListTorrents,
    refetchInterval: 2500,
    retry: false,
  });
  const torrentLibraryId = useMemo(() => {
    if (!discoverTarget) return null;
    const match = qbtTorrents.find(
      (t) =>
        t.is_media &&
        t.media_item_id !== null &&
        ((discoverTarget.tmdbId > 0 &&
          t.tmdb_id === discoverTarget.tmdbId &&
          t.media_type === discoverTarget.mediaType) ||
          (t.media_type === discoverTarget.mediaType &&
            t.title.trim().toLowerCase() === discoverTarget.title.trim().toLowerCase())),
    );
    return match?.media_item_id ?? null;
  }, [qbtTorrents, discoverTarget]);
  const [trackedLibraryId, setTrackedLibraryId] = useState<number | null>(null);
  useEffect(() => {
    setTrackedLibraryId(null);
  }, [mediaId, discoverTarget?.tmdbId, discoverTarget?.mediaType]);
  const effectiveMediaId =
    mediaId ?? discoverTarget?.inLibraryId ?? trackedLibraryId ?? torrentLibraryId ?? null;
  const downloadSectionRef = useRef<HTMLDivElement>(null);
  const [activeSectionTab, setActiveSectionTab] = useState<TitleSectionTab>(
    mediaId !== null || discoverTarget?.inLibraryId != null || discoverTarget?.mediaType === "tv"
      ? "episodes"
      : "downloads",
  );
  const { data: mediaEntries = [], isLoading: mediaEntriesLoading } = useQuery({
    queryKey: ["media-entries", effectiveMediaId],
    queryFn: () => api.listEntriesForMedia(effectiveMediaId as number),
    enabled: effectiveMediaId !== null,
  });
  // Screenshots captured in the built-in player (D6); the tab only appears
  // when at least one exists for this title. Invalidated by player events.
  const { data: screenshots = [], isLoading: screenshotsLoading } = useQuery({
    queryKey: ["screenshots", effectiveMediaId],
    queryFn: () => api.listScreenshots(effectiveMediaId as number),
    enabled: effectiveMediaId !== null,
    staleTime: 10 * 1000,
  });
  const userPickedTabRef = useRef(false);
  const [activeStatusFilter, setActiveStatusFilter] = useState<"all" | "downloading" | "paused">(
    "all",
  );
  const [activeSeasonFilter, setActiveSeasonFilter] = useState<string>("all");
  const [activeSearchQuery, setActiveSearchQuery] = useState("");

  const [fixMatchOpen, setFixMatchOpen] = useState(false);
  const [editingDetails, setEditingDetails] = useState(false);
  const [changePosterOpen, setChangePosterOpen] = useState(false);
  const [trailerOpen, setTrailerOpen] = useState(false);
  const [logComposerOpen, setLogComposerOpen] = useState(false);
  const [addToListOpen, setAddToListOpen] = useState(false);
  const [activeSeason, setActiveSeason] = useState<number | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [showSubtitlesPicker, setShowSubtitlesPicker] = useState(false);
  const [subtitleTarget, setSubtitleTarget] = useState<SubtitleTarget | null>(null);
  const [subActiveLangTab, setSubActiveLangTab] = useState<string>("all");
  const [downloadingSubId, setDownloadingSubId] = useState<string | null>(null);
  const [savedSubPaths, setSavedSubPaths] = useState<Record<string, string>>({});
  const [subSearchTriggered, setSubSearchTriggered] = useState(false);
  const subtitleSectionRef = useRef<HTMLDivElement>(null);
  const autoSubAttemptedRef = useRef<number | null>(null);

  const [startingStreamKey, setStartingStreamKey] = useState<string | null>(null);
  const [togglingTorrents, setTogglingTorrents] = useState<
    Record<string, "pausing" | "resuming">
  >({});
  const [deleteTorrentTarget, setDeleteTorrentTarget] = useState<TorrentItem | null>(null);
  const [deletingTorrent, setDeletingTorrent] = useState(false);
  const [deleteLibraryOpen, setDeleteLibraryOpen] = useState(false);
  const [deletingLibrary, setDeletingLibrary] = useState(false);
  const [togglingNotify, setTogglingNotify] = useState(false);
  const [fileMenu, setFileMenu] = useState<FileMenuState>(null);
  const { toast: toastMessage, showToast, dismissToast } = useToast(3000);
  const {
    streamSession,
    streamStatus,
    setStreamError,
    launchedHash: streamLaunchedHash,
    beginStream,
    cancelStream,
    clearStream,
    nextStartTicket,
    isStartCurrent,
    abandonStart,
  } = useStreamSession({
    showToast,
    dismissToast,
    onLaunched: () => {
      queryClient.invalidateQueries({ queryKey: ["qbt-torrents"] });
    },
  });

  async function handleStreamOption(opt: UnifiedTorrentOption, key: string) {
    const streamSavePath = downloadOptions.addDialog.savePath.trim() || null;
    setStreamError(null);
    const ticket = nextStartTicket();
    setStartingStreamKey(key);
    const playback = streamPlaybackMeta(opt);
    try {
      if (opt.direct_url) {
        const session = await withStreamTimeout(
          api.startDirectStream({
            directUrl: opt.direct_url,
            headers: opt.headers ?? null,
            savePath: streamSavePath,
            title: title || opt.title,
            year,
            mediaType,
            tmdbId,
          }),
        );
        if (!isStartCurrent(ticket)) {
          // A newer click superseded this one. Never cancel by hash here:
          // a deduped start can return the same direct-download hash, and
          // cancelling it would pause the freshly-started download.
          return;
        }
        if (!session.hash) {
          // Untracked remote playback (e.g. encrypted HLS that cannot be saved
          // natively): playback stops when the player closes.
          await openInPlayer(
            {
              kind: "stream",
              url: session.stream_url,
              filePath: null,
              streamHash: null,
              remoteOnly: true,
            },
            {
              title: title || opt.title,
              ...(playback ?? {}),
              remoteOnly: true,
            },
          );
          showToast({ message: "Stream ready - launched player", variant: "success" });
          return;
        }
        beginStream(session, {
          title: opt.title,
          // A saved stream lives under its own direct download row, so the
          // session follows the `qbt-<hash>` convention shared by Active
          // Downloads and the matched Download Options row.
          key: qbtStreamKey(session.hash),
          playback,
          retry: () => {
            void handleStreamOption(opt, key);
          },
        });
        queryClient.invalidateQueries({ queryKey: ["qbt-torrents"] });
        return;
      }
      const session = await withStreamTimeout(
        api.startTorrentStream({
          magnet: opt.magnet,
          savePath: streamSavePath,
          torrentUrl: opt.torrent_url,
          hash: opt.hash,
          title: title || opt.title,
          year,
          resolution: opt.quality || null,
          tmdbId,
          mediaType,
        }),
      );
      if (!isStartCurrent(ticket)) return;
      beginStream(session, {
        title: opt.title,
        key: session.hash ? qbtStreamKey(session.hash) : key,
        playback,
        retry: () => {
          void handleStreamOption(opt, key);
        },
      });
      queryClient.invalidateQueries({ queryKey: ["qbt-torrents"] });
    } catch (e) {
      if (!isStartCurrent(ticket)) return;
      const msg = e instanceof Error ? e.message : String(e);
      setStreamError(msg);
      showToast({ message: msg, variant: "error", dismissible: true });
    } finally {
      if (isStartCurrent(ticket)) setStartingStreamKey(null);
    }
  }

  useEffect(() => {
    setEditingDetails(false);
    setActiveSeason(null);
    setShowSubtitlesPicker(false);
    setSubtitleTarget(null);
    setSubActiveLangTab("all");
    userPickedTabRef.current = Boolean(targetLogId);
    setActiveStatusFilter("all");
    setActiveSeasonFilter("all");
    setActiveSearchQuery("");
    // Restore the tab the user last opened on this title (e.g. Screenshots).
    const rememberedTab = targetLogId ? null : loadRememberedTitleTab(effectiveMediaId);
    setActiveSectionTab(
      targetLogId
        ? "logs"
        : rememberedTab ??
            (effectiveMediaId !== null || discoverTarget?.mediaType === "tv"
              ? "episodes"
              : "downloads"),
    );
  }, [effectiveMediaId, discoverTarget?.tmdbId, discoverTarget?.mediaType, targetLogId]);

  const { data, isLoading } = useQuery({
    queryKey: ["media-detail", effectiveMediaId],
    queryFn: () => api.getMediaDetail(effectiveMediaId!),
    enabled: effectiveMediaId !== null,
  });

  const item = data?.item ?? null;
  const files = data?.files ?? [];
  // Only local custom titles are editable; TMDB-matched titles keep their
  // provider metadata and can't be edited inline.
  const canEditDetails = isCustomTitle(item);

  // Context-menu "Edit Details": enter inline editing once per request, but
  // only for custom titles. The request is consumed either way.
  const handledEditNonceRef = useRef<number | null>(null);
  useEffect(() => {
    if (!editRequest) return;
    if (editRequest.id !== effectiveMediaId) return;
    if (isLoading) return;
    if (handledEditNonceRef.current === editRequest.nonce) return;
    handledEditNonceRef.current = editRequest.nonce;
    if (isCustomTitle(item)) setEditingDetails(true);
    onEditRequestConsumed?.();
    // onEditRequestConsumed is a callback; request fields, target id, load
    // state and item type are what matter.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [editRequest, effectiveMediaId, isLoading, item]);

  // E4: the built-in player asked to open an episode's download options.
  // Wait until the requested title's detail has loaded (so the reset effect
  // above has run and the season/episode filters exist), then jump once per
  // request (nonce) and tell the main window the target was consumed.
  const handledDownloadNonceRef = useRef<number | null>(null);
  useEffect(() => {
    if (!downloadTarget) return;
    if (downloadTarget.mediaItemId !== effectiveMediaId) return;
    if (isLoading) return;
    if (handledDownloadNonceRef.current === downloadTarget.nonce) return;
    handledDownloadNonceRef.current = downloadTarget.nonce;
    handleJumpToEpisodeDownload(downloadTarget.season, downloadTarget.episode);
    onDownloadTargetConsumed?.();
    // handleJumpToEpisodeDownload is redefined each render; the request fields
    // and load state are what matter here.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [downloadTarget, effectiveMediaId, isLoading]);

  const isInLibrary = Boolean(item);
  const mediaType = (item?.media_type ?? discoverTarget?.mediaType ?? "movie") as
    | "movie"
    | "tv";
  const tmdbId = item?.tmdb_id ?? discoverTarget?.tmdbId ?? null;
  const imdbId = item?.imdb_id ?? discoverTarget?.imdbId ?? null;
  // Availability/wishlist id: the TMDB id, or `-libraryId` for a local custom
  // title (matches the card/badge sentinel and the backend wishlist key).
  const hasTmdbId = tmdbId !== null && tmdbId > 0;
  const localTitleId = hasTmdbId ? null : effectiveMediaId;
  const availabilityId = availabilityKeyId(tmdbId, localTitleId);

  const { data: tmdbDetail } = useQuery({
    queryKey: ["metadata-title-detail", imdbId, tmdbId, mediaType],
    queryFn: () =>
      api.getMetadataTitleDetail(
        imdbId,
        tmdbId !== null && tmdbId > 0 ? tmdbId : null,
        mediaType,
      ),
    enabled:
      !isInLibrary &&
      (Boolean(imdbId) || (tmdbId !== null && tmdbId > 0)),
    staleTime: 10 * 60 * 1000,
  });

  // TMDB provides YouTube trailer keys; the button only appears when one is
  // found, so library and Discover titles get it when matched to TMDB.
  const { data: trailer } = useQuery({
    queryKey: ["title-trailer", tmdbId, mediaType],
    queryFn: () => api.getTitleTrailer(tmdbId!, mediaType),
    enabled: tmdbId !== null && tmdbId > 0,
    staleTime: 7 * 24 * 60 * 60 * 1000,
    retry: false,
  });

  const title = item?.title ?? tmdbDetail?.title ?? discoverTarget?.title ?? "";
  const year = item?.year ?? tmdbDetail?.year ?? discoverTarget?.year ?? null;
  const genres =
    item?.genres && item.genres.length > 0
      ? item.genres
      : tmdbDetail?.genres && tmdbDetail.genres.length > 0
        ? tmdbDetail.genres
        : (discoverTarget?.genres ?? []);
  const runtime = item?.runtime ?? tmdbDetail?.runtime ?? discoverTarget?.runtime ?? null;
  const director = item?.director ?? tmdbDetail?.director ?? discoverTarget?.director ?? null;
  const overview = item?.overview ?? tmdbDetail?.overview ?? discoverTarget?.overview ?? null;
  const rating = item?.rating ?? tmdbDetail?.rating ?? null;
  const castMembers =
    item?.cast_members && item.cast_members.length > 0
      ? item.cast_members
      : (tmdbDetail?.cast_members ?? []);
  const backdropUrl = item
    ? localImageUrl(item.backdrop_local_path) ?? localImageUrl(item.poster_local_path)
    : tmdbDetail?.backdrop_url ?? discoverTarget?.posterSrc ?? null;
  const posterUrl = item
    ? localImageUrl(item.poster_local_path)
    : tmdbDetail?.poster_url ?? discoverTarget?.posterSrc ?? null;
  const playTarget = item
    ? item.media_type === "tv"
      ? item.next_episode_file_path || item.primary_file_path
      : item.primary_file_path
    : null;

  // TMDB Seasons & Episodes for TV shows (both in library and in Discover/Wishlist)
  const { data: tmdbSeasons = [] } = useQuery({
    queryKey: ["tmdb-tv-seasons", tmdbId],
    queryFn: () => api.getTmdbTvSeasons(tmdbId!),
    enabled: mediaType === "tv" && tmdbId !== null && tmdbId > 0,
    staleTime: 10 * 60 * 1000,
  });

  const seasons = useMemo(() => {
    const set = new Set<number>();
    for (const s of tmdbSeasons) set.add(s.season_number);
    for (const f of files) set.add(f.season ?? 1);
    return Array.from(set).sort((a, b) => a - b);
  }, [tmdbSeasons, files]);

  // Show-page Next Episode (plan 1.4 / B6): a card at the top of the episode
  // list and the season the picker opens on. Keyed under ["media-detail", id]
  // so every existing invalidation refreshes it; the backend returns null
  // unless the show is Active, unpaused, and has a next unticked episode.
  const { data: nextEpisode = null } = useQuery({
    queryKey: ["media-detail", effectiveMediaId, "next-episode"],
    queryFn: () => api.getShowNextEpisode(effectiveMediaId as number),
    enabled:
      mediaType === "tv" &&
      effectiveMediaId !== null &&
      item?.track_status === "in_progress",
  });

  const nextEpisodeSeason =
    mediaType === "tv" &&
    nextEpisode &&
    seasons.includes(nextEpisode.season_number)
      ? nextEpisode.season_number
      : null;
  const currentSeason = activeSeason ?? nextEpisodeSeason ?? seasons[0] ?? 1;

  const { data: tmdbEpisodes = [], isLoading: loadingEpisodes } = useQuery({
    queryKey: ["tmdb-tv-season-episodes", tmdbId, currentSeason],
    queryFn: () => api.getTmdbTvSeasonEpisodes(tmdbId!, currentSeason),
    enabled: mediaType === "tv" && tmdbId !== null && tmdbId > 0 && currentSeason > 0,
    staleTime: 10 * 60 * 1000,
  });

  const { data: watchedEpisodes = [] } = useQuery({
    queryKey: ["watched-episodes", effectiveMediaId],
    queryFn: () => api.getWatchedEpisodes(effectiveMediaId!),
    enabled: mediaType === "tv" && effectiveMediaId !== null,
  });

  const watchedEpSet = useMemo(() => {
    const s = new Set<string>();
    for (const we of watchedEpisodes) {
      s.add(`${we.season_number}:${we.episode_number}`);
    }
    return s;
  }, [watchedEpisodes]);

  // Resumable paused bookmarks of this title: progress bars + play labels.
  // Keyed under ["media-detail", id, ...] so existing invalidations refresh it.
  const { data: titleBookmarks = [] } = useQuery({
    queryKey: ["media-detail", effectiveMediaId, "bookmarks"],
    queryFn: () => api.listTitleBookmarks(effectiveMediaId as number),
    enabled: effectiveMediaId !== null,
  });

  const bookmarkMap = useMemo(() => {
    const map = new Map<string, PlaybackProgress>();
    for (const b of titleBookmarks) {
      map.set(`${b.season_number}:${b.episode_number}`, b);
    }
    return map;
  }, [titleBookmarks]);

  function bookmarkProgressPct(bookmark: PlaybackProgress): number {
    const duration = bookmark.duration_ms;
    if (!duration || duration <= 0) return 0;
    return (bookmark.position_ms / duration) * 100;
  }

  function bookmarkLabel(bookmark: PlaybackProgress): string {
    return resumeLabel(bookmark.position_ms, bookmark.duration_ms);
  }

  // Wishlist state
  const { data: wishlist = [] } = useQuery({
    queryKey: ["want-to-download"],
    queryFn: api.listWantToDownload,
    staleTime: 30_000,
  });

  const localWishlistKey =
    localTitleId !== null ? `media:${localTitleId}` : null;
  const isInWishlist = useMemo(
    () =>
      wishlist.some(
        (w) =>
          w.media_type === mediaType &&
          ((tmdbId !== null && tmdbId > 0 && w.tmdb_id === tmdbId) ||
            (localWishlistKey !== null &&
              w.tmdb_id == null &&
              w.external_key === localWishlistKey)),
      ),
    [wishlist, tmdbId, localWishlistKey, mediaType],
  );

  const titleLifecycle = createTitleLifecycle({
    api,
    queryClient,
    showToast,
    showAppToast,
    clearStream,
    getStreamHash: () => streamSession?.session.hash,
    getEffectiveMediaId: () => effectiveMediaId,
    isInWishlist,
    onBack,
    setTrackedLibraryId,
    getDiscoverIdentity: () => ({
      tmdbId,
      imdbId,
      mediaType,
      title,
      year,
      overview,
      inLibraryId: localTitleId,
    }),
  });

  // Same storage-state badge shown on cards, so the detail page reports the
  // same Available / Notifying / On disk / Upcoming / Check availability state.
  const offDiskAvailability = useTitleAvailability({
    tmdbId: availabilityId,
    mediaType,
    title,
    year,
    enabled: !isInWishlist && (item === null || item.file_count === 0),
  });

  // Watched folders for Download save path
  const { data: folders = [] } = useQuery({
    queryKey: ["watched-folders"],
    queryFn: api.listFolders,
  });

  const { data: appSettings } = useQuery({
    queryKey: ["settings"],
    queryFn: api.getSettings,
    staleTime: 60_000,
  });

  const matchingTorrents = useMemo(() => {
    if (qbtTorrents.length === 0) return [];
    const matches = qbtTorrents.filter((t) => {
      if (!t.is_media) return false;
      if (tmdbId !== null && t.tmdb_id === tmdbId && t.media_type === mediaType) {
        return true;
      }
      return (
        t.media_type === mediaType &&
        t.title.trim().toLowerCase() === title.trim().toLowerCase() &&
        (year === null || t.year === null || t.year === year)
      );
    });
    return matches.sort((a, b) => Number(a.progress >= 1) - Number(b.progress >= 1));
  }, [qbtTorrents, tmdbId, mediaType, title, year]);

  const inProgressTorrents = useMemo(
    () => matchingTorrents.filter((t) => t.progress < 1),
    [matchingTorrents],
  );

  const activeTorrentSeasons = useMemo(() => {
    const set = new Set<number>();
    for (const t of inProgressTorrents) {
      const { season } = parseTorrentSeasonEpisode(t.name);
      if (season !== null) set.add(season);
    }
    return Array.from(set).sort((a, b) => a - b);
  }, [inProgressTorrents]);

  const filteredInProgressTorrents = useMemo(() => {
    const base = inProgressTorrents.filter((t) => {
      const paused = isTorrentPaused(t.state);
      if (activeStatusFilter === "downloading" && paused) return false;
      if (activeStatusFilter === "paused" && !paused) return false;
      if (activeSeasonFilter !== "all") {
        const { season } = parseTorrentSeasonEpisode(t.name);
        if (String(season ?? "") !== activeSeasonFilter) return false;
      }
      return true;
    });
    if (!activeSearchQuery.trim()) return base;
    return rankByQuery(base, activeSearchQuery, (t) => ({
      title: t.name,
      altTitles: t.title && t.title !== t.name ? [t.title] : [],
    })).map((r) => r.item);
  }, [inProgressTorrents, activeStatusFilter, activeSeasonFilter, activeSearchQuery]);

  const activeTorrent = useMemo(
    () => inProgressTorrents[0] ?? null,
    [inProgressTorrents],
  );

  useEffect(() => {
    setTogglingTorrents((prev) => {
      const keys = Object.keys(prev);
      if (keys.length === 0) return prev;
      let changed = false;
      const next = { ...prev };
      for (const hash of keys) {
        const torrent = qbtTorrents.find((t) => t.hash === hash);
        if (!torrent) {
          delete next[hash];
          changed = true;
          continue;
        }
        const paused = isTorrentPaused(torrent.state);
        if ((prev[hash] === "pausing" && paused) || (prev[hash] === "resuming" && !paused)) {
          delete next[hash];
          changed = true;
        }
      }
      return changed ? next : prev;
    });
  }, [qbtTorrents]);

  async function handleToggleActiveTorrent(torrent = activeTorrent) {
    if (!torrent) return;
    if (togglingTorrents[torrent.hash]) return;
    const isPaused = isTorrentPaused(torrent.state);
    const action: "pausing" | "resuming" = isPaused ? "resuming" : "pausing";
    setTogglingTorrents((prev) => ({ ...prev, [torrent.hash]: action }));
    try {
      if (isPaused) {
        await api.qbtResumeTorrents([torrent.hash]);
        showToast("Resumed download");
      } else {
        await api.qbtPauseTorrents([torrent.hash]);
        showToast("Paused download");
      }
      setTimeout(() => {
        queryClient.invalidateQueries({ queryKey: ["qbt-torrents"] });
      }, 600);
      setTimeout(() => {
        setTogglingTorrents((prev) => {
          if (!prev[torrent.hash]) return prev;
          const next = { ...prev };
          delete next[torrent.hash];
          return next;
        });
      }, 4000);
    } catch (e) {
      setTogglingTorrents((prev) => {
        if (!prev[torrent.hash]) return prev;
        const next = { ...prev };
        delete next[torrent.hash];
        return next;
      });
      showToast(e instanceof Error ? e.message : String(e));
    }
  }

  function handleOpenTorrentSubtitles(torrent: TorrentItem) {
    const filePath = torrent.content_path || torrent.save_path;
    if (!filePath) return;
    userPickedTabRef.current = true;
    setSubtitleTarget({ filePath, label: title || torrent.title || torrent.name });
    setShowSubtitlesPicker(true);
    setActiveSectionTab("subtitles");
    saveRememberedTitleTab(effectiveMediaId, "subtitles");
  }

  async function handleStreamActiveTorrent(torrent = activeTorrent) {
    if (!torrent) return;
    setStreamError(null);
    const key = qbtStreamKey(torrent.hash);
    const ticket = nextStartTicket();
    setStartingStreamKey(key);
    try {
      const session = await withStreamTimeout(
        api.streamExistingTorrent(
          torrent.hash,
          tmdbId ?? torrent.tmdb_id,
          mediaType,
        ),
      );
      if (!isStartCurrent(ticket)) return;
      beginStream(session, {
        title: torrent.title || torrent.name,
        key,
        playback: streamPlaybackMeta(seasonEpisodeFromName(torrent.name)),
        retry: () => {
          void handleStreamActiveTorrent(torrent);
        },
      });
      queryClient.invalidateQueries({ queryKey: ["qbt-torrents"] });
    } catch (e) {
      if (!isStartCurrent(ticket)) return;
      const msg = e instanceof Error ? e.message : String(e);
      setStreamError(msg);
      showToast({ message: msg, variant: "error", dismissible: true });
    } finally {
      if (isStartCurrent(ticket)) setStartingStreamKey(null);
    }
  }

  /** Cancel a pending start or a buffering session for one row. */
  function handleCancelStreamFor(key: string, starting: boolean) {
    if (starting) {
      abandonStart();
      setStartingStreamKey(null);
      showToast({ message: "Stopped waiting for stream", variant: "info", durationMs: 2500 });
      return;
    }
    if (streamSession?.key === key) void cancelStream();
  }

  /** Re-open the player for a stream that was already launched. */
  function reopenLaunchedStream() {
    if (!streamSession) return;
    void openInPlayer(
      {
        kind: "stream",
        url: streamSession.session.stream_url,
        filePath: streamStatus?.file_path ?? null,
        streamHash: streamSession.session.hash || null,
      },
      { title: streamSession.title, ...(streamSession.playback ?? {}) },
    ).catch((e) => setStreamError(e instanceof Error ? e.message : String(e)));
  }

  const configuredSubLanguages = useMemo(() => {
    const raw = appSettings?.subtitle_language || "Arabic,English";
    const list = raw
      .split(",")
      .map((s) => s.trim())
      .filter(Boolean);
    return list.length > 0 ? list : ["Arabic", "English"];
  }, [appSettings?.subtitle_language]);

  const effectiveSubLanguagesCsv = configuredSubLanguages.join(",");
  const activeTorrentSubPath = activeTorrent?.content_path || activeTorrent?.save_path || null;
  const activeSubFilePath =
    subtitleTarget?.filePath ??
    (mediaType === "movie" ? (playTarget ?? activeTorrentSubPath) : null);

  const subForceRefreshRef = useRef(false);
  const { data: cachedSubtitles = null } = useQuery({
    queryKey: [
      "subtitles-cache",
      item?.id ?? null,
      tmdbId,
      mediaType,
      activeSubFilePath,
      subtitleTarget?.season ?? null,
      subtitleTarget?.episode ?? null,
      effectiveSubLanguagesCsv,
    ],
    queryFn: () =>
      api.getCachedSubtitles({
        mediaId: item?.id ?? null,
        tmdbId,
        mediaType,
        filePath: activeSubFilePath!,
        season: subtitleTarget?.season ?? null,
        episode: subtitleTarget?.episode ?? null,
        language: effectiveSubLanguagesCsv,
      }),
    enabled: Boolean(activeSubFilePath),
    staleTime: 5 * 60 * 1000,
  });

  const {
    data: searchedSubtitleOptions,
    isFetching: loadingSubtitles,
    isError: subtitleError,
    error: subtitleErrorObj,
    refetch: refetchSubtitles,
  } = useQuery({
    queryKey: [
      "subtitles-search",
      item?.id ?? null,
      tmdbId,
      mediaType,
      activeSubFilePath,
      subtitleTarget?.season ?? null,
      subtitleTarget?.episode ?? null,
      effectiveSubLanguagesCsv,
    ],
    queryFn: async () => {
      const forceRefresh = subForceRefreshRef.current;
      subForceRefreshRef.current = false;
      const res = await api.searchSubtitles({
        mediaId: item?.id ?? null,
        tmdbId,
        mediaType,
        filePath: activeSubFilePath!,
        season: subtitleTarget?.season ?? null,
        episode: subtitleTarget?.episode ?? null,
        language: effectiveSubLanguagesCsv,
        forceRefresh,
      });
      queryClient.setQueryData(
        [
          "subtitles-cache",
          item?.id ?? null,
          tmdbId,
          mediaType,
          activeSubFilePath,
          subtitleTarget?.season ?? null,
          subtitleTarget?.episode ?? null,
          effectiveSubLanguagesCsv,
        ],
        res,
      );
      return res;
    },
    enabled: Boolean(activeSubFilePath && subSearchTriggered),
    staleTime: 5 * 60 * 1000,
  });

  const hasSubSearchResults = subSearchTriggered || cachedSubtitles !== null;
  const subtitleOptions = searchedSubtitleOptions ?? cachedSubtitles ?? [];

  const {
    data: downloadedSubtitles = {},
    refetch: refetchDownloadedSubtitles,
  } = useQuery({
    queryKey: ["downloaded-subtitles", activeSubFilePath],
    queryFn: () => api.listDownloadedSubtitles(activeSubFilePath!),
    enabled: Boolean((showSubtitlesPicker || activeSectionTab === "subtitles") && activeSubFilePath),
    staleTime: 10 * 1000,
  });

  const subtitleLanguageTabs = useMemo(() => {
    const counts = new Map<string, number>();
    for (const s of subtitleOptions) {
      counts.set(s.language, (counts.get(s.language) ?? 0) + 1);
    }
    const orderedLangs = Array.from(
      new Set([...configuredSubLanguages, ...Array.from(counts.keys())]),
    ).filter((l) => (counts.get(l) ?? 0) > 0 || configuredSubLanguages.includes(l));

    return [
      { id: "all", label: "All", count: subtitleOptions.length },
      ...orderedLangs.map((lang) => ({
        id: lang,
        label: lang,
        count: counts.get(lang) ?? 0,
      })),
    ];
  }, [subtitleOptions, configuredSubLanguages]);

  const filteredSubtitles = useMemo(() => {
    if (subActiveLangTab === "all") return subtitleOptions;
    return subtitleOptions.filter(
      (s) => s.language.toLowerCase() === subActiveLangTab.toLowerCase(),
    );
  }, [subtitleOptions, subActiveLangTab]);

  useEffect(() => {
    if (
      !item ||
      !playTarget ||
      mediaType !== "movie" ||
      item.has_subtitles ||
      !appSettings?.auto_download_subtitles ||
      subtitleOptions.length === 0 ||
      autoSubAttemptedRef.current === item.id
    ) {
      return;
    }
    autoSubAttemptedRef.current = item.id;
    const best = subtitleOptions[0];
    api
      .downloadSubtitle({
        mediaId: item.id,
        filePath: playTarget,
        downloadUrl: best.download_url,
        language: best.language,
      })
      .then(() => {
        refresh();
        showToast(`Auto-downloaded ${best.language} subtitle`);
      })
      .catch(() => {
        // silent fallback if auto-download fails
      });
  }, [item, playTarget, mediaType, appSettings?.auto_download_subtitles, subtitleOptions]);

  const { data: titleLists = [], isLoading: titleListsLoading } = useQuery({
    queryKey: ["lists-for-media", item?.id ?? 0],
    queryFn: () => api.getListsForMedia([item!.id]),
    enabled: Boolean(item?.id),
  });
  const includedLists = useMemo(
    () => titleLists.filter((l) => l.included_count > 0),
    [titleLists],
  );

  const downloadOptionsResetKey = `${effectiveMediaId ?? ""}|${discoverTarget?.tmdbId ?? ""}|${discoverTarget?.mediaType ?? ""}|${targetLogId ?? ""}`;
  const streamRows = createStreamRowContext({
    startingKey: startingStreamKey,
    session: streamSession,
    launchedHash: streamLaunchedHash,
    status: streamStatus,
  });
  const streamActions: DownloadOptionsStreamActions = {
    cancel: handleCancelStreamFor,
    reopenLaunched: reopenLaunchedStream,
    streamActiveTorrent: handleStreamActiveTorrent,
    streamOption: handleStreamOption,
  };
  const downloadOptions = useDownloadOptionsSection({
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
    itemId: item?.id ?? null,
    mediaType,
    qbtTorrents,
    queryClient,
    rating,
    resetKey: downloadOptionsResetKey,
    runtime,
    seasons,
    showToast,
    stream: {
      actions: streamActions,
      handleToggleActiveTorrent,
      rows: streamRows,
      togglingTorrents,
    },
    onDeleteTorrent: setDeleteTorrentTarget,
    onOpenSubtitles: handleOpenTorrentSubtitles,
    title,
    tmdbEpisodes,
    tmdbId: availabilityId,
    tmdbSeasons,
    year,
  });
  const {
    loadingTorrents,
    optionsCount,
    shouldFetchTorrents,
    submittedTorrentQuery,
    torrentError,
  } = downloadOptions.availability;

  // Title header badge: active download > on disk > Notifying >
  // Available (download options found) > Checking... > Not Available.
  // Cards intentionally keep showing "Check availability" for a cached miss.
  const detailDownloadMatch = useMemo(
    () => inProgressTorrents[0] ?? matchingTorrents[0] ?? null,
    [inProgressTorrents, matchingTorrents],
  );

  const detailAvailability = useMemo<StorageAvailability | undefined>(() => {
    if (isInWishlist) return undefined; // let the Notifying badge show
    const baseSearchActive = submittedTorrentQuery.trim() === "";
    if (shouldFetchTorrents && title.trim().length > 0 && baseSearchActive) {
      if (loadingTorrents) return "checking";
      if (optionsCount > 0) return "available";
      if (
        torrentError &&
        (offDiskAvailability === "available" ||
          offDiskAvailability === "upcoming" ||
          offDiskAvailability === "checking")
      ) {
        return offDiskAvailability;
      }
      return "unavailable";
    }
    if (offDiskAvailability === "not_available") return "unavailable";
    if (offDiskAvailability === "available") return "available";
    return offDiskAvailability;
  }, [
    isInWishlist,
    shouldFetchTorrents,
    title,
    submittedTorrentQuery,
    loadingTorrents,
    optionsCount,
    torrentError,
    offDiskAvailability,
  ]);

  const seasonProgressMap = useMemo(() => {
    const map = new Map<number, { downloaded: number; total: number }>();
    for (const s of seasons) {
      const tmdbS = tmdbSeasons.find((ts) => ts.season_number === s);
      const localCount = files.filter((f) => (f.season ?? 1) === s).length;
      const total = tmdbS && tmdbS.episode_count > 0 ? tmdbS.episode_count : localCount;
      map.set(s, { downloaded: localCount, total });
    }
    return map;
  }, [seasons, tmdbSeasons, files]);

  // Section tab availability and resolution. Kept above the loading early
  // return below so every hook runs in the same order while the title data is
  // still loading (a conditional hook here crashed the page on open).
  const hasEpisodesTab = mediaType === "tv" || (isInLibrary && files.length > 0);
  const hasSubtitlesTab = Boolean(activeSubFilePath);
  // A remembered/active tab stays available while its data is still loading,
  // so restoring it doesn't briefly flash the fallback tab.
  const hasScreenshotsTab =
    Boolean(item) &&
    (screenshots.length > 0 ||
      (screenshotsLoading && activeSectionTab === "screenshots"));
  // Entries and Lists tabs only appear when the title actually has content
  // (Entries stays visible when navigating straight to a specific entry).
  const hasLogsTab =
    Boolean(item) &&
    (mediaEntries.length > 0 ||
      targetLogId != null ||
      (mediaEntriesLoading && activeSectionTab === "logs"));
  const hasListsTab =
    Boolean(item) &&
    (includedLists.length > 0 ||
      (titleListsLoading && activeSectionTab === "lists"));
  const fallbackTab: "episodes" | "active" | "downloads" = hasEpisodesTab
    ? "episodes"
    : inProgressTorrents.length > 0
      ? "active"
      : "downloads";
  const resolvedSectionTab: TitleSectionTab =
    activeSectionTab === "episodes" && !hasEpisodesTab
      ? inProgressTorrents.length > 0
        ? "active"
        : "downloads"
      : activeSectionTab === "active" && inProgressTorrents.length === 0
        ? fallbackTab
        : activeSectionTab === "subtitles" && !hasSubtitlesTab
          ? fallbackTab
          : activeSectionTab === "screenshots" && !hasScreenshotsTab
            ? fallbackTab
            : activeSectionTab === "logs" && !hasLogsTab
              ? fallbackTab
              : activeSectionTab === "lists" && !hasListsTab
                ? fallbackTab
                : activeSectionTab;
  /** D8: reopens a screenshot's video in the built-in player at its timestamp. */
  const playScreenshotAt = (shot: Screenshot): boolean => {
    if (!Number.isFinite(shot.positionMs) || shot.positionMs < 0) return false;
    const target = resolveScreenshotSource(shot);
    if (!target) {
      showToast("The video for this screenshot is not available.");
      return false;
    }
    void openInPlayer({ kind: "local", path: target.path }, target.meta, {
      startAtMs: Math.round(shot.positionMs),
    })
      .then(() => refresh())
      .catch((err) => {
        showToast(err instanceof Error ? err.message : String(err));
      });
    return true;
  };

  if (effectiveMediaId !== null && (isLoading || !data)) {
    return <MediaDetailSkeleton />;
  }

  async function refresh() {
    await titleLifecycle.refresh();
  }

  async function ensureTrackedMediaId(): Promise<number | null> {
    return titleLifecycle.ensureTrackedMediaId();
  }

  async function handleToggleShowEpisode(
    seasonNumber: number,
    episodeNumber: number,
    episodeTitle?: string | null,
    epRuntime?: number | null,
  ) {
    const targetId = await ensureTrackedMediaId();
    if (targetId === null) return;
    if (watchedEpSet.has(`${seasonNumber}:${episodeNumber}`)) {
      await api.unmarkEpisodeWatched({
        mediaItemId: targetId,
        seasonNumber,
        episodeNumber,
      });
    } else {
      await api.markEpisodeWatched({
        mediaItemId: targetId,
        seasonNumber,
        episodeNumber,
        episodeTitle: episodeTitle ?? null,
        runtime: epRuntime ?? null,
      });
    }
    await queryClient.invalidateQueries({ queryKey: ["watched-episodes", targetId] });
    await queryClient.invalidateQueries({ queryKey: ["media-detail", targetId] });
    await queryClient.invalidateQueries({ queryKey: ["media-list"] });
  }

  async function handleMarkSeasonWatched(watched: boolean) {
    if (tmdbEpisodes.length === 0) return;
    const targetId = await ensureTrackedMediaId();
    if (targetId === null) return;
    await api.markSeasonWatched({
      mediaItemId: targetId,
      seasonNumber: currentSeason,
      episodes: tmdbEpisodes.map((ep) => ({
        episode_number: ep.episode_number,
        episode_title: ep.name,
        runtime: ep.runtime,
      })),
      watched,
    });
    await queryClient.invalidateQueries({ queryKey: ["watched-episodes", targetId] });
    await queryClient.invalidateQueries({ queryKey: ["media-detail", targetId] });
    await queryClient.invalidateQueries({ queryKey: ["media-list"] });
    showToast(
      watched
        ? `Marked Season ${currentSeason} as watched`
        : `Unmarked Season ${currentSeason}`,
    );
  }

  function localPlaybackMeta(file: MediaFile | null, ep?: TmdbTvEpisode): PlaybackMeta {
    if (!item) return { title: title || null };
    if (item.media_type === "movie") {
      return {
        title: item.title,
        mediaItemId: item.id,
        season: 0,
        episode: 0,
        fileId: file?.id ?? null,
        runtime: item.runtime ?? runtime ?? null,
      };
    }
    const season = ep?.season_number ?? file?.season ?? currentSeason;
    const episode = ep?.episode_number ?? file?.episode ?? null;
    if (episode == null) return { title: item.title };
    return {
      title: item.title,
      mediaItemId: item.id,
      season,
      episode,
      fileId: file?.id ?? null,
      episodeTitle: ep?.name ?? file?.episode_title ?? null,
      runtime: ep?.runtime ?? null,
    };
  }

  /** Best-effort SxxEyy / NxNN parse from a torrent name (for episode subtitle search). */
  function seasonEpisodeFromName(name: string): { season?: number; episode?: number } {
    const match = /\bs(\d{1,2})[\s._-]?e(\d{1,3})\b/i.exec(name)
      ?? /\b(\d{1,2})x(\d{1,3})\b/i.exec(name);
    if (!match) return {};
    const season = Number(match[1]);
    const episode = Number(match[2]);
    if (!Number.isFinite(season) || !Number.isFinite(episode)) return {};
    return { season, episode };
  }

  /**
   * Context passed to the player for a stream: movie library streams stay
   * tracked by media item; TV / discover streams stay untracked (no
   * `mediaItemId`) but still carry TMDB context for SubDL subtitle search.
   */
  function streamPlaybackMeta(
    opt?: { season?: number | null; episode?: number | null },
  ): PlaybackMeta | undefined {
    if (!item && !discoverTarget) return undefined;
    const displayTitle = item?.title ?? title ?? null;
    if (mediaType === "movie") {
      return {
        title: displayTitle,
        mediaItemId: item?.id ?? null,
        season: 0,
        episode: 0,
        fileId: null,
        runtime: item?.runtime ?? runtime ?? null,
        tmdbId: tmdbId ?? null,
        mediaType: "movie",
      };
    }
    const season = opt?.season ?? currentSeason;
    const episode = opt?.episode ?? null;
    return {
      title: displayTitle,
      mediaItemId: null,
      season,
      episode,
      fileId: null,
      runtime: null,
      tmdbId: tmdbId ?? null,
      mediaType: "tv",
    };
  }

  /**
   * D8: finds the video a screenshot came from so the context menu can reopen
   * it at the captured timestamp. Prefers the recorded source path (with the
   * stored playable context), then falls back to the title's local files by
   * file id, season/episode, movie primary file or the only file.
   */
  function resolveScreenshotSource(
    shot: Screenshot,
  ): { path: string; meta: PlaybackMeta } | null {
    if (!item) return null;
    const findFileByPath = (path: string | null | undefined) =>
      path ? (files.find((f) => sameLocalPath(f.file_path, path)) ?? null) : null;
    const sourcePath = shot.sourcePath?.trim();
    if (sourcePath) {
      const file = findFileByPath(sourcePath);
      return {
        path: sourcePath,
        meta: {
          title: item.title,
          mediaItemId: shot.mediaItemId ?? item.id,
          season: shot.season ?? file?.season ?? 0,
          episode: shot.episode ?? file?.episode ?? 0,
          fileId: shot.fileId ?? file?.id ?? null,
          episodeTitle: shot.episodeTitle ?? file?.episode_title ?? null,
          runtime: shot.runtime ?? item.runtime ?? runtime ?? null,
        },
      };
    }
    if (shot.fileId != null) {
      const file = files.find((f) => f.id === shot.fileId) ?? null;
      if (file) return { path: file.file_path, meta: localPlaybackMeta(file) };
    }
    if (shot.season != null && shot.episode != null) {
      const file =
        files.find(
          (f) => (f.season ?? 1) === shot.season && f.episode === shot.episode,
        ) ?? null;
      if (file) return { path: file.file_path, meta: localPlaybackMeta(file) };
    }
    if (item.media_type === "movie") {
      const file = findFileByPath(item.primary_file_path) ?? files[0] ?? null;
      const path = file?.file_path ?? item.primary_file_path ?? null;
      if (path) return { path, meta: localPlaybackMeta(file) };
    }
    if (files.length === 1) {
      const file = files[0];
      return { path: file.file_path, meta: localPlaybackMeta(file) };
    }
    return null;
  }


  async function handlePlay(path: string, meta?: PlaybackMeta) {
    setActionError(null);
    try {
      await openInPlayer({ kind: "local", path }, meta);
      await refresh();
    } catch (err) {
      setActionError(String(err));
    }
  }

  async function handleToggleEpisode(fileId: number, watched: boolean) {
    await api.setFileWatched(fileId, !watched);
    await refresh();
  }

  async function handleShowFileInExplorer(path: string) {
    try {
      await api.openInExplorer(path);
    } catch (err) {
      showToast(err instanceof Error ? err.message : String(err));
    }
  }

  async function handleUnlinkFile(file: MediaFile) {
    try {
      await api.unlinkMediaFile(file.id);
      showToast(`Unlinked ${file.file_name} from this title`);
      await refresh();
    } catch (err) {
      showToast(err instanceof Error ? err.message : String(err));
    }
  }

  async function handleToggleNotify() {
    if (availabilityId === null) return;
    setTogglingNotify(true);
    try {
      await titleLifecycle.toggleNotify();
    } finally {
      setTogglingNotify(false);
    }
  }

  function handleJumpToEpisodeDownload(seasonNum: number, episodeNum: number) {
    downloadOptions.selectEpisodeDownload(seasonNum, episodeNum);
    userPickedTabRef.current = true;
    setActiveSectionTab("downloads");
    saveRememberedTitleTab(effectiveMediaId, "downloads");
    requestAnimationFrame(() => {
      downloadSectionRef.current?.scrollIntoView({ behavior: "smooth", block: "start" });
    });
  }

  const seasonFiles: MediaFile[] =
    mediaType === "tv"
      ? files.filter((f) => (f.season ?? 1) === currentSeason)
      : files;

  const resolutionRank = (res: string | null) => {
    if (!res) return 0;
    const r = res.toLowerCase();
    if (r === "4k" || r === "2160p" || r === "uhd") return 4;
    if (r === "1080p") return 3;
    if (r === "720p") return 2;
    if (r === "480p") return 1;
    return 0;
  };

  const matchedFileIds = new Set<number>();
  const mergedEpisodes = tmdbEpisodes.flatMap((ep) => {
    const epFiles = seasonFiles
      .filter((f) => f.episode === ep.episode_number)
      .sort((a, b) => resolutionRank(b.resolution) - resolutionRank(a.resolution));
    if (epFiles.length === 0) {
      return [{ ep, file: null as MediaFile | null }];
    }
    epFiles.forEach((f) => matchedFileIds.add(f.id));
    return epFiles.map((file) => ({ ep, file }));
  });
  const extraLocalFiles = seasonFiles
    .filter((f) => !matchedFileIds.has(f.id))
    .sort((a, b) => (a.episode ?? 9999) - (b.episode ?? 9999));


  const diskDeleteNames = [
    ...files.map((f) => f.file_name),
    ...matchingTorrents.map((t) => `${t.name} (torrent)`),
  ];

  return (
    <div className="pb-12">
      {/* Hero with backdrop */}
      <div className="space-y-6 p-6">
      {editingDetails && item && canEditDetails ? (
        <TitleDetailsEditor
          key={item.id}
          item={item}
          credits={data?.credits ?? []}
          mediaType={mediaType}
          posterUrl={posterUrl}
          onCancel={() => setEditingDetails(false)}
          onSaved={async () => {
            await Promise.all([
              queryClient.invalidateQueries({ queryKey: ["media-list"] }),
              queryClient.invalidateQueries({ queryKey: ["filter-options"] }),
              queryClient.invalidateQueries({ queryKey: ["media-detail", item.id] }),
              queryClient.invalidateQueries({ queryKey: ["person"] }),
              queryClient.invalidateQueries({ queryKey: ["local-people-search"] }),
              queryClient.invalidateQueries({ queryKey: ["director-avatars"] }),
              queryClient.invalidateQueries({ queryKey: ["media-entries", item.id] }),
              queryClient.invalidateQueries({ queryKey: ["diary"] }),
              queryClient.invalidateQueries({ queryKey: ["entries"] }),
              queryClient.invalidateQueries({ queryKey: ["unified-diary"] }),
              queryClient.invalidateQueries({ queryKey: ["all-entries"] }),
              queryClient.invalidateQueries({ queryKey: ["custom-lists"] }),
              queryClient.invalidateQueries({ queryKey: ["custom-list-detail"] }),
              queryClient.invalidateQueries({ queryKey: ["lists-for-media"] }),
            ]);
            await refresh();
            setEditingDetails(false);
            showToast({ message: "Title details saved.", variant: "success" });
          }}
          onPosterChanged={async () => {
            await Promise.all([
              queryClient.invalidateQueries({ queryKey: ["custom-lists"] }),
              queryClient.invalidateQueries({ queryKey: ["custom-list-detail"] }),
              queryClient.invalidateQueries({ queryKey: ["lists-for-media"] }),
              queryClient.invalidateQueries({ queryKey: ["media-list"] }),
              queryClient.invalidateQueries({ queryKey: ["media-detail", item.id] }),
              queryClient.invalidateQueries({ queryKey: ["person"] }),
            ]);
            await refresh();
          }}
        />
      ) : (
      <HeroSection
        actionError={actionError}
        activeSectionTab={activeSectionTab}
        activeTorrent={activeTorrent}
        activeTorrentSubPath={activeTorrentSubPath}
        appSettings={appSettings}
        backdropUrl={backdropUrl}
        castMembers={castMembers}
        detailAvailability={detailAvailability}
        detailDownloadMatch={detailDownloadMatch}
        director={director}
        downloadSectionRef={downloadSectionRef}
        effectiveMediaId={effectiveMediaId}
        genres={genres}
        handleToggleNotify={handleToggleNotify}
        isInLibrary={isInLibrary}
        isInWishlist={isInWishlist}
        item={item}
        lifecycle={titleLifecycle}
        mediaType={mediaType}
        notifyEnabled={availabilityId !== null}
        onFilterByDirector={onFilterByDirector}
        onFilterByGenre={onFilterByGenre}
        onEditDetails={() => setEditingDetails(true)}
        onPlayTrailer={() => setTrailerOpen(true)}
        overview={overview}
        playTarget={playTarget}
        posterUrl={posterUrl}
        rating={rating}
        runtime={runtime}
        setActiveSectionTab={setActiveSectionTab}
        setAddToListOpen={setAddToListOpen}
        setChangePosterOpen={setChangePosterOpen}
        setDeleteLibraryOpen={setDeleteLibraryOpen}
        setDeleteTorrentTarget={setDeleteTorrentTarget}
        setFixMatchOpen={setFixMatchOpen}
        setLogComposerOpen={setLogComposerOpen}
        setShowDownloadOptions={downloadOptions.setShowDownloadOptions}
        setShowSubtitlesPicker={setShowSubtitlesPicker}
        setSubtitleTarget={setSubtitleTarget}
        showSubtitlesPicker={showSubtitlesPicker}
        title={title}
        tmdbId={hasTmdbId ? tmdbId : null}
        togglingNotify={togglingNotify}
        trailerAvailable={Boolean(trailer)}
        userPickedTabRef={userPickedTabRef}
        year={year}
      />
      )}

      <TrailerDialog
        trailer={trailer ?? null}
        title={title}
        open={trailerOpen}
        onOpenChange={setTrailerOpen}
      />

      {/* Section Tabs */}
      <div className="flex flex-wrap items-center justify-between gap-3 pb-3">
        <SegmentedTabs
          ariaLabel="Title sections"
          value={resolvedSectionTab}
          onChange={(next) => {
            userPickedTabRef.current = true;
            if (next === "downloads") downloadOptions.setShowDownloadOptions(true);
            if (next === "subtitles") setShowSubtitlesPicker(true);
            setActiveSectionTab(next);
            saveRememberedTitleTab(effectiveMediaId, next);
          }}
          items={[
            ...(hasEpisodesTab
              ? [
                  {
                    id: "episodes" as const,
                    label: mediaType === "tv" ? "Episodes" : "Local Files",
                    Icon: mediaType === "tv" ? Tv : Film,
                    count: files.length > 0 ? files.length : undefined,
                  },
                ]
              : []),
            ...(inProgressTorrents.length > 0
              ? [
                  {
                    id: "active" as const,
                    label: "Active Downloads",
                    Icon: Download,
                    count: inProgressTorrents.length,
                  },
                ]
              : []),
            {
              id: "downloads" as const,
              label: "Download Options",
              Icon: Layers,
              count: optionsCount > 0 ? optionsCount : undefined,
            },
            ...(hasSubtitlesTab
              ? [
                  {
                    id: "subtitles" as const,
                    label: "Subtitles",
                    Icon: Subtitles,
                    count: subtitleOptions.length > 0 ? subtitleOptions.length : undefined,
                  },
                ]
              : []),
            ...(hasScreenshotsTab
              ? [
                  {
                    id: "screenshots" as const,
                    label: "Screenshots",
                    Icon: ImageIcon,
                    count: screenshots.length,
                  },
                ]
              : []),
            ...(hasLogsTab
              ? [
                  {
                    id: "logs" as const,
                    label: "Entries",
                    Icon: LayoutList,
                    count: mediaEntries.length > 0 ? mediaEntries.length : undefined,
                  },
                ]
              : []),
            ...(hasListsTab
              ? [
                  {
                    id: "lists" as const,
                    label: "Lists",
                    Icon: ListPlus,
                    count: includedLists.length,
                  },
                ]
              : []),
          ]}
        />
      </div>

      {/* Episodes (TV Shows — merged TMDB + Local Disk) OR Local Video Files (Library Movies) */}
      {resolvedSectionTab === "episodes" && hasEpisodesTab && (
        <EpisodesTab
          backdropUrl={backdropUrl}
          bookmarkLabel={bookmarkLabel}
          bookmarkMap={bookmarkMap}
          bookmarkProgressPct={bookmarkProgressPct}
          currentSeason={currentSeason}
          effectiveMediaId={effectiveMediaId}
          extraLocalFiles={extraLocalFiles}
          handleJumpToEpisodeDownload={handleJumpToEpisodeDownload}
          handleMarkSeasonWatched={handleMarkSeasonWatched}
          handlePlay={handlePlay}
          handleToggleEpisode={handleToggleEpisode}
          handleToggleShowEpisode={handleToggleShowEpisode}
          item={item}
          loadingEpisodes={loadingEpisodes}
          localPlaybackMeta={localPlaybackMeta}
          mediaType={mediaType}
          mergedEpisodes={mergedEpisodes}
          nextEpisode={nextEpisode}
          runtime={runtime}
          seasonFiles={seasonFiles}
          seasonProgressMap={seasonProgressMap}
          seasons={seasons}
          setActiveSeason={setActiveSeason}
          setActiveSectionTab={setActiveSectionTab}
          setFileMenu={setFileMenu}
          setShowSubtitlesPicker={setShowSubtitlesPicker}
          setSubtitleTarget={setSubtitleTarget}
          showToast={showToast}
          title={title}
          tmdbEpisodes={tmdbEpisodes}
          userPickedTabRef={userPickedTabRef}
          watchedEpSet={watchedEpSet}
        />
      )}

      {/* Active Downloads Section (Table View with Filters) */}
      {resolvedSectionTab === "active" && inProgressTorrents.length > 0 && (
        <ActiveDownloadsTab
          activeSearchQuery={activeSearchQuery}
          activeSeasonFilter={activeSeasonFilter}
          activeStatusFilter={activeStatusFilter}
          activeTorrentSeasons={activeTorrentSeasons}
          effectiveMediaId={effectiveMediaId}
          filteredInProgressTorrents={filteredInProgressTorrents}
          handleToggleActiveTorrent={handleToggleActiveTorrent}
          inProgressTorrents={inProgressTorrents}
          mediaType={mediaType}
          runtime={runtime}
          setActiveSearchQuery={setActiveSearchQuery}
          setActiveSeasonFilter={setActiveSeasonFilter}
          setActiveSectionTab={setActiveSectionTab}
          setActiveStatusFilter={setActiveStatusFilter}
          setDeleteTorrentTarget={setDeleteTorrentTarget}
          setShowSubtitlesPicker={setShowSubtitlesPicker}
          setSubtitleTarget={setSubtitleTarget}
          streamActions={streamActions}
          streamRows={streamRows}
          title={title}
          togglingTorrents={togglingTorrents}
          userPickedTabRef={userPickedTabRef}
        />
      )}

      {/* Unified Download Options Section */}
      {resolvedSectionTab === "downloads" && (
        <DownloadOptionsTab {...downloadOptions.tab} onOpenSettings={onOpenSettings} />
      )}

      {resolvedSectionTab === "subtitles" && activeSubFilePath && (
        <SubtitlesTab
          activeSubFilePath={activeSubFilePath}
          configuredSubLanguages={configuredSubLanguages}
          downloadedSubtitles={downloadedSubtitles}
          downloadingSubId={downloadingSubId}
          filteredSubtitles={filteredSubtitles}
          hasSubSearchResults={hasSubSearchResults}
          item={item}
          loadingSubtitles={loadingSubtitles}
          refetchDownloadedSubtitles={refetchDownloadedSubtitles}
          refetchSubtitles={refetchSubtitles}
          refresh={refresh}
          savedSubPaths={savedSubPaths}
          setDownloadingSubId={setDownloadingSubId}
          setSavedSubPaths={setSavedSubPaths}
          setSubActiveLangTab={setSubActiveLangTab}
          setSubSearchTriggered={setSubSearchTriggered}
          showToast={showToast}
          subActiveLangTab={subActiveLangTab}
          subForceRefreshRef={subForceRefreshRef}
          subSearchTriggered={subSearchTriggered}
          subtitleError={subtitleError}
          subtitleErrorObj={subtitleErrorObj}
          subtitleLanguageTabs={subtitleLanguageTabs}
          subtitleSectionRef={subtitleSectionRef}
          subtitleTarget={subtitleTarget}
        />
      )}

      <DetailDialogs
        {...downloadOptions.addDialog}
        changePosterOpen={changePosterOpen}
        deleteLibraryOpen={deleteLibraryOpen}
        deleteTorrentTarget={deleteTorrentTarget}
        deletingLibrary={deletingLibrary}
        deletingTorrent={deletingTorrent}
        diskDeleteNames={diskDeleteNames}
        fixMatchOpen={fixMatchOpen}
        folders={folders}
        item={item}
        lifecycle={titleLifecycle}
        onOpenMedia={onOpenMedia}
        onStartEditing={() => setEditingDetails(true)}
        matchingTorrents={matchingTorrents}
        setChangePosterOpen={setChangePosterOpen}
        setDeleteLibraryOpen={setDeleteLibraryOpen}
        setDeleteTorrentTarget={setDeleteTorrentTarget}
        setDeletingLibrary={setDeletingLibrary}
        setDeletingTorrent={setDeletingTorrent}
        setFixMatchOpen={setFixMatchOpen}
        title={title}
      />

      <ScreenshotsSection
        active={resolvedSectionTab === "screenshots"}
        canResolveSource={(shot) => resolveScreenshotSource(shot) !== null}
        item={item}
        mediaId={effectiveMediaId}
        onPlayAt={playScreenshotAt}
        screenshots={screenshots}
        showToast={showToast}
      />

      {resolvedSectionTab === "logs" && item && (
        mediaEntries.length > 0 ? (
          <MediaLogsSection
            mediaItemId={item.id}
            mediaType={item.media_type === "tv" ? "tv" : "movie"}
            title={item.title}
            year={item.year}
            posterLocalPath={item.poster_local_path}
            currentStatus={item.track_status}
            currentTier={item.tier}
            targetLogId={targetLogId}
            onChanged={() => refresh()}
          />
        ) : (
          <div className="rounded-xl border border-dashed border-[hsl(var(--border))] bg-[hsl(var(--card))]/50 p-8 text-center space-y-3">
            <p className="text-sm text-[hsl(var(--muted-foreground))]">
              No logs or reviews yet for this title.
            </p>
            <Button
              size="sm"
              variant="outline"
              onClick={() => setLogComposerOpen(true)}
            >
              <PenSquare className="h-3.5 w-3.5" />
              Add Entry
            </Button>
          </div>
        )
      )}

      {resolvedSectionTab === "lists" && item && (
        <div className="space-y-4">
          <div className="flex items-center justify-between">
            <h2 className="text-base font-medium text-[hsl(var(--foreground))]">
              Lists ({includedLists.length})
            </h2>
            <Button
              type="button"
              size="sm"
              variant="outline"
              onClick={() => setAddToListOpen(true)}
            >
              <ListPlus className="h-3.5 w-3.5 text-sky-400" />
              Manage Lists
            </Button>
          </div>
          {includedLists.length === 0 ? (
            <div className="flex flex-col items-center justify-center rounded-xl border border-dashed border-[hsl(var(--border))] bg-[hsl(var(--card))]/30 py-12 text-center">
              <p className="text-sm font-medium text-[hsl(var(--foreground))]">
                Not in any lists yet
              </p>
              <p className="mt-1 text-xs text-[hsl(var(--muted-foreground))]">
                Add this title to a custom list to organize it.
              </p>
              <Button
                type="button"
                size="sm"
                variant="outline"
                className="mt-3"
                onClick={() => setAddToListOpen(true)}
              >
                <ListPlus className="h-3.5 w-3.5 text-sky-400" />
                Add to List
              </Button>
            </div>
          ) : (
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3">
              {includedLists.map((l) => (
                <div
                  key={l.list_id}
                  className="flex items-center justify-between rounded-xl border border-[hsl(var(--border))] bg-[hsl(var(--card))]/60 px-4 py-3"
                >
                  <div className="min-w-0">
                    <p className="truncate text-sm font-medium text-[hsl(var(--foreground))]">
                      {l.name}
                    </p>
                    <p className="text-[11px] text-[hsl(var(--muted-foreground))]">
                      {l.list_mode === "ranked" ? "Ranked · " : ""}
                      {l.item_count} {l.item_count === 1 ? "title" : "titles"}
                    </p>
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      )}

      </div>

      {item && (
        <EntryComposerDialog
          open={logComposerOpen}
          onOpenChange={setLogComposerOpen}
          target={{
            mediaItemId: item.id,
            mediaType: item.media_type === "tv" ? "tv" : "movie",
            title: item.title,
            year: item.year,
            posterLocalPath: item.poster_local_path,
            currentStatus: item.track_status,
            currentTier: item.tier,
          }}
          onSaved={(outcome) => {
            refresh();
            // A Completed TV entry shows its own Undo toast (from the
            // composer); otherwise confirm the save here.
            if (!outcome?.can_undo) showToast("Entry saved to Diary");
          }}
        />
      )}

      <AddToListDialog
        open={addToListOpen}
        onOpenChange={setAddToListOpen}
        items={
          item
            ? [{ media_item_id: item.id, title: item.title }]
            : tmdbId !== null
              ? [
                  {
                    tmdb_id: tmdbId,
                    media_type: mediaType,
                    title,
                    year,
                    overview,
                  },
                ]
              : []
        }
        titleLabel={item?.title ?? title}
        onChanged={(msg) => msg && showToast(msg)}
      />

      {fileMenu && (
        <FileContextMenu
          x={fileMenu.x}
          y={fileMenu.y}
          fileName={fileMenu.file.file_name}
          onClose={() => setFileMenu(null)}
          onPlay={() =>
            void handlePlay(
              fileMenu.file.file_path,
              localPlaybackMeta(fileMenu.file),
            )
          }
          onShowInExplorer={() =>
            void handleShowFileInExplorer(fileMenu.file.file_path)
          }
          onUnlink={() => void handleUnlinkFile(fileMenu.file)}
        />
      )}

      <Toast message={toastMessage} />
    </div>
  );
}
