import { useEffect, useMemo, useRef, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { open as openDialog } from "@tauri-apps/plugin-dialog";
import {
  Bell,
  BellRing,
  BookOpen,
  Check,
  CheckCircle2,
  CircleDashed,
  Clock,
  CloudRain,
  Compass,
  Download,
  Eye,
  Film,
  Flame,
  FolderOpen,
  HardDrive,
  Image as ImageIcon,
  Layers,
  ListPlus,
  Loader2,
  Pause,
  PenSquare,
  Play,
  Radio,
  RefreshCw,
  RotateCcw,
  Search,
  Star,
  Subtitles,
  Sun,
  Trash2,
  Tv,
  Users,
  Wrench,
  X,
} from "lucide-react";
import { api, localImageUrl } from "@/lib/api";
import { openInPlayer, type PlaybackMeta } from "@/lib/playback";
import { useTitleAvailability } from "@/lib/useTitleAvailability";
import { MediaTypeBadge } from "@/components/ui/media-type-badge";
import {
  StorageStateBadge,
  type StorageAvailability,
} from "@/components/ui/storage-state-badge";
import type {
  DiscoverDetailTarget,
  MediaFile,
  PlaybackProgress,
  PlannedPriority,
  StreamBufferStatus,
  StreamSession,
  SubtitleOption,
  Tier,
  TmdbTvEpisode,
  TorrentItem,
  TorrentMetadataPreview,
  TrackStatus,
  UnifiedTorrentOption,
} from "@/types";
import { PlannedPriorityMenu, StatusMenu, TierMenu } from "@/components/ui/tier-badge";
import { EntryComposerDialog } from "@/components/EntryComposerDialog";
import { AddToListDialog } from "@/components/AddToListDialog";
import { MediaLogsSection } from "@/components/MediaLogsSection";
import { FileContextMenu } from "@/components/FileContextMenu";
import { MediaDetailSkeleton } from "@/components/ui/skeleton";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { DeleteConfirmDialog } from "@/components/DeleteConfirmDialog";
import { FixMatchDialog } from "@/components/FixMatchDialog";
import { ChangePosterDialog } from "@/components/ChangePosterDialog";
import { AddDownloadDialog } from "@/components/AddDownloadDialog";
import { Input } from "@/components/ui/input";
import { SegmentedTabs } from "@/components/ui/segmented-tabs";
import { Select } from "@/components/ui/select";
import { Toast, useToast } from "@/components/ui/toast";
import { Tooltip } from "@/components/ui/tooltip";
import { cn, formatBytes, formatDuration, isTorrentPaused, resumeLabel } from "@/lib/utils";

type DownloadSortOption =
  | "seeds_desc"
  | "seeds_asc"
  | "size_desc"
  | "size_asc"
  | "quality_desc"
  | "quality_asc";

const DOWNLOAD_OPTIONS_PREFS_KEY = "watchflow_download_options_prefs";

const DOWNLOAD_SORT_OPTIONS: { value: DownloadSortOption; label: string }[] = [
  { value: "seeds_desc", label: "Most Seeds" },
  { value: "seeds_asc", label: "Fewest Seeds" },
  { value: "size_desc", label: "Largest Size" },
  { value: "size_asc", label: "Smallest Size" },
  { value: "quality_desc", label: "Highest Quality" },
  { value: "quality_asc", label: "Lowest Quality" },
];

interface SavedDownloadOptionPrefs {
  provider: string;
  quality: string;
  sortBy: DownloadSortOption;
}

const DEFAULT_DOWNLOAD_OPTION_PREFS: SavedDownloadOptionPrefs = {
  provider: "all",
  quality: "all",
  sortBy: "seeds_desc",
};

function loadDownloadOptionPrefs(): SavedDownloadOptionPrefs {
  try {
    const raw = localStorage.getItem(DOWNLOAD_OPTIONS_PREFS_KEY);
    if (!raw) return DEFAULT_DOWNLOAD_OPTION_PREFS;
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

/** Parses formatter output like "345.2 MB" / "2.00 GB" / "512 KB" into bytes. */
function parseSizeToBytes(size: string | null | undefined): number {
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
function qualityRank(quality: string | null | undefined): number {
  const normalized = (quality ?? "").trim().toLowerCase();
  if (!normalized) return 0;
  if (normalized.includes("2160") || normalized.includes("4k")) return 2160;
  const match = normalized.match(/(\d{3,4})p/);
  if (match) return Number(match[1]);
  if (normalized.includes("cam") || normalized.includes("ts")) return 1;
  return 0;
}

function extractMagnetName(magnet: string): string | null {
  if (!magnet || !magnet.toLowerCase().startsWith("magnet:?")) return null;
  try {
    const qs = magnet.slice("magnet:?".length);
    const dn = new URLSearchParams(qs).get("dn");
    return dn && dn.trim() ? dn.trim() : null;
  } catch {
    return null;
  }
}

function getOptionDisplayName(opt: UnifiedTorrentOption, previewName?: string | null): string {
  if (previewName && previewName.trim()) return previewName.trim();
  const dn = extractMagnetName(opt.magnet);
  if (dn) return dn;
  const parts = [opt.title];
  if (opt.quality && !opt.title.toLowerCase().includes(opt.quality.toLowerCase())) {
    parts.push(`[${opt.quality}]`);
  }
  if (opt.torrent_type && !opt.title.toLowerCase().includes(opt.torrent_type.toLowerCase())) {
    parts.push(`[${opt.torrent_type}]`);
  }
  return parts.join(" ");
}

function formatFileDuration(secs: number | null): string {
  if (!secs || secs <= 0) return "";
  const totalMins = Math.round(secs / 60);
  if (totalMins < 1) return "<1m";
  return formatDuration(totalMins);
}

function parseTorrentSeasonEpisode(name: string): { season: number | null; episode: number | null } {
  const sxxExx = name.match(/S(\d{1,2})\s*E(\d{1,2})/i);
  if (sxxExx) {
    return { season: Number(sxxExx[1]), episode: Number(sxxExx[2]) };
  }
  const nxn = name.match(/\b(\d{1,2})x(\d{1,2})\b/i);
  if (nxn) {
    return { season: Number(nxn[1]), episode: Number(nxn[2]) };
  }
  const seasonOnly = name.match(/\b(?:S(\d{1,2})|Season\s*(\d{1,2}))\b/i);
  if (seasonOnly) {
    return { season: Number(seasonOnly[1] ?? seasonOnly[2]), episode: null };
  }
  return { season: null, episode: null };
}

function providerBadge(source: string) {
  const s = source.toLowerCase();
  if (s === "yts") return "border-emerald-500/30 bg-emerald-500/15 text-emerald-300";
  if (s === "eztv") return "border-sky-500/30 bg-sky-500/15 text-sky-300";
  if (s === "apibay") return "border-cyan-500/30 bg-cyan-500/15 text-cyan-300";
  if (s === "torznab") return "border-violet-500/30 bg-violet-500/15 text-violet-300";
  if (s === "akwam") return "border-orange-500/30 bg-orange-500/15 text-orange-300";
  if (s === "stremio" || s.startsWith("stremio:")) return "border-fuchsia-500/30 bg-fuchsia-500/15 text-fuchsia-300";
  return "border-amber-500/30 bg-amber-500/15 text-amber-300";
}

function providerLabel(source: string) {
  if (source.toLowerCase().startsWith("stremio:")) {
    return source.slice("stremio:".length).trim() || "Stremio";
  }
  const s = source.toLowerCase();
  if (s === "yts") return "YTS";
  if (s === "eztv") return "EZTV";
  if (s === "apibay") return "APIBay";
  if (s === "torznab") return "Torznab";
  if (s === "akwam") return "Akwam";
  if (s === "stremio") return "Stremio";
  if (s === "qbt") return "qBittorrent";
  return source.toUpperCase();
}

function FileThumbnail({
  fileId,
  filePath,
  fallbackUrl,
  onPlay,
  playLabel,
  progressPct,
}: {
  fileId: number;
  filePath: string;
  fallbackUrl: string | null;
  onPlay: () => void;
  /** Tooltip: Resume · time left / Play again / Play (defaults to Play Video). */
  playLabel?: string | null;
  /** Progress bar percent (0-100) shown along the bottom when paused. */
  progressPct?: number | null;
}) {
  const { data: thumbPath } = useQuery({
    queryKey: ["file-thumb", fileId],
    queryFn: () => api.getFileThumbnail(fileId, filePath),
    staleTime: Infinity,
  });

  const src = localImageUrl(thumbPath ?? null) ?? fallbackUrl;
  const barPct =
    progressPct == null ? 0 : Math.max(0, Math.min(100, progressPct));

  return (
    <Tooltip content={playLabel ?? "Play Video"} side="top" className="w-full">
      <button
        type="button"
        onClick={onPlay}
        className="group/thumb relative aspect-video w-full overflow-hidden bg-zinc-900 flex items-center justify-center cursor-pointer"
      >
        {src ? (
          <img
            src={src}
            alt=""
            loading="lazy"
            className="h-full w-full object-cover"
          />
        ) : (
          <Film className="h-6 w-6 text-[hsl(var(--muted-foreground))] opacity-40" strokeWidth={1.5} />
        )}
        <div className="absolute inset-0 flex items-center justify-center bg-black/30 opacity-80 transition-opacity duration-150 group-hover/thumb:bg-black/50 group-hover/thumb:opacity-100">
          <div className="flex h-10 w-10 items-center justify-center rounded-full bg-[hsl(var(--primary))] text-[hsl(var(--primary-foreground))] shadow-[inset_0_1px_0_rgba(255,255,255,0.2)] transition-transform duration-150 group-active/thumb:scale-[0.96]">
            <Play className="h-4 w-4 fill-current ml-0.5" />
          </div>
        </div>
        {barPct > 0 && (
          <div className="pointer-events-none absolute inset-x-0 bottom-0 h-1 bg-black/60">
            <div
              className="h-full bg-[hsl(var(--primary))]"
              style={{ width: `${barPct}%` }}
            />
          </div>
        )}
      </button>
    </Tooltip>
  );
}

interface MediaDetailViewProps {
  mediaId?: number | null;
  discoverTarget?: DiscoverDetailTarget | null;
  targetLogId?: number | null;
  onBack: () => void;
  onFilterByDirector: (director: string) => void;
  onFilterByGenre: (genre: string) => void;
}

const DETAIL_MOOD_TABS = [
  {
    id: "light" as const,
    label: "Light",
    hint: "Effortless / Playful",
    Icon: Sun,
    activeClass: "border-amber-400/30 bg-amber-400/15 text-amber-300",
  },
  {
    id: "heavy" as const,
    label: "Heavy",
    hint: "Emotional / Reflective",
    Icon: CloudRain,
    activeClass: "border-blue-400/30 bg-blue-400/15 text-blue-400",
  },
  {
    id: "intense" as const,
    label: "Intense",
    hint: "Visceral / Adrenaline",
    Icon: Flame,
    activeClass: "border-rose-400/30 bg-rose-400/15 text-rose-400",
  },
  {
    id: "curious" as const,
    label: "Curious",
    hint: "Mental / Investigative",
    Icon: Compass,
    activeClass: "border-teal-400/30 bg-teal-400/15 text-teal-400",
  },
  {
    id: "uncategorized" as const,
    label: "Uncategorized",
    hint: "Needs mood sorting",
    Icon: CircleDashed,
    activeClass: "border-white/15 bg-white/10 text-[hsl(var(--foreground))]",
  },
];

export function MediaDetailView({
  mediaId,
  discoverTarget,
  targetLogId = null,
  onBack,
  onFilterByDirector,
  onFilterByGenre,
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
  const [activeSectionTab, setActiveSectionTab] = useState<
    "episodes" | "active" | "downloads" | "subtitles" | "logs" | "lists"
  >(
    mediaId !== null || discoverTarget?.inLibraryId != null || discoverTarget?.mediaType === "tv"
      ? "episodes"
      : "downloads",
  );
  const { data: mediaEntries = [] } = useQuery({
    queryKey: ["media-entries", effectiveMediaId],
    queryFn: () => api.listEntriesForMedia(effectiveMediaId as number),
    enabled: effectiveMediaId !== null,
  });
  const userPickedTabRef = useRef(false);
  const [activeStatusFilter, setActiveStatusFilter] = useState<"all" | "downloading" | "paused">(
    "all",
  );
  const [activeSeasonFilter, setActiveSeasonFilter] = useState<string>("all");
  const [activeSearchQuery, setActiveSearchQuery] = useState("");

  const [fixMatchOpen, setFixMatchOpen] = useState(false);
  const [changePosterOpen, setChangePosterOpen] = useState(false);
  const [logComposerOpen, setLogComposerOpen] = useState(false);
  const [addToListOpen, setAddToListOpen] = useState(false);
  const [activeSeason, setActiveSeason] = useState<number | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [showDownloadOptions, setShowDownloadOptions] = useState(false);
  const [showSubtitlesPicker, setShowSubtitlesPicker] = useState(false);
  const [subtitleTarget, setSubtitleTarget] = useState<{
    filePath: string;
    label: string;
    season?: number | null;
    episode?: number | null;
  } | null>(null);
  const [subActiveLangTab, setSubActiveLangTab] = useState<string>("all");
  const [downloadingSubId, setDownloadingSubId] = useState<string | null>(null);
  const [savedSubPaths, setSavedSubPaths] = useState<Record<string, string>>({});
  const subtitleSectionRef = useRef<HTMLDivElement>(null);
  const autoSubAttemptedRef = useRef<number | null>(null);

  // Download options state (provider/quality/sort persist across titles)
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
    try {
      localStorage.setItem(
        DOWNLOAD_OPTIONS_PREFS_KEY,
        JSON.stringify({
          provider: selectedProvider,
          quality: selectedQuality,
          sortBy: downloadSortBy,
        }),
      );
    } catch {
      // ignore storage failures (private mode, quota)
    }
  }, [selectedProvider, selectedQuality, downloadSortBy]);
  const [customTorrentQuery, setCustomTorrentQuery] = useState("");
  const [submittedTorrentQuery, setSubmittedTorrentQuery] = useState("");
  const [torrentSeasonFilter, setTorrentSeasonFilter] = useState<string>("all");
  const [torrentEpisodeFilter, setTorrentEpisodeFilter] = useState<string>("all");
  const [selectedOption, setSelectedOption] = useState<UnifiedTorrentOption | null>(null);
  const [selectedFileIndices, setSelectedFileIndices] = useState<number[] | null>(null);
  const [subSearchTriggered, setSubSearchTriggered] = useState(false);
  const [optionPreview, setOptionPreview] = useState<TorrentMetadataPreview | null>(null);
  const [optionPreviewLoading, setOptionPreviewLoading] = useState(false);

  useEffect(() => {
    setOptionPreview(null);
    setSelectedFileIndices(null);
    const url = selectedOption?.torrent_url?.trim();
    if (!selectedOption || !url) {
      setOptionPreviewLoading(false);
      return;
    }
    let cancelled = false;
    setOptionPreviewLoading(true);
    api
      .ytsPreviewTorrent(url)
      .then((res) => {
        if (!cancelled) {
          setOptionPreview(res);
          setSelectedFileIndices(res.files.map((_, i) => i));
        }
      })
      .catch(() => {
        if (!cancelled) setOptionPreview(null);
      })
      .finally(() => {
        if (!cancelled) setOptionPreviewLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [selectedOption]);
  const [savePath, setSavePath] = useState("");
  const [addError, setAddError] = useState<string | null>(null);
  const [streamSession, setStreamSession] = useState<{
    session: StreamSession;
    title: string;
    key: string;
    /** Library context for movie streams (null / undefined = untracked). */
    playback?: PlaybackMeta | null;
  } | null>(null);
  const [streamStatus, setStreamStatus] = useState<StreamBufferStatus | null>(null);
  const [startingStreamKey, setStartingStreamKey] = useState<string | null>(null);
  const [togglingTorrents, setTogglingTorrents] = useState<
    Record<string, "pausing" | "resuming">
  >({});
  const [streamError, setStreamError] = useState<string | null>(null);
  const streamLaunchedRef = useRef<string | null>(null);
  const [deleteTorrentTarget, setDeleteTorrentTarget] = useState<TorrentItem | null>(null);
  const [deletingTorrent, setDeletingTorrent] = useState(false);
  const [deleteLibraryOpen, setDeleteLibraryOpen] = useState(false);
  const [deletingLibrary, setDeletingLibrary] = useState(false);
  const [togglingNotify, setTogglingNotify] = useState(false);
  const [fileMenu, setFileMenu] = useState<{
    x: number;
    y: number;
    file: MediaFile;
  } | null>(null);
  const { toast: toastMessage, showToast } = useToast(3000);

  useEffect(() => {
    if (!streamSession) return;
    let cancelled = false;
    const poll = async () => {
      try {
        const st = await api.getStreamBufferStatus(streamSession.session.hash);
        if (cancelled) return;
        setStreamStatus(st);
        if (st.ready && streamLaunchedRef.current !== streamSession.session.hash) {
          streamLaunchedRef.current = streamSession.session.hash;
          try {
            await openInPlayer(
              {
                kind: "stream",
                url: streamSession.session.stream_url,
                filePath: st.file_path,
              },
              {
                title: streamSession.title,
                ...(streamSession.playback ?? {}),
              },
            );
            showToast("Stream ready — launched player");
          } catch (e) {
            setStreamError(e instanceof Error ? e.message : String(e));
          }
        }
      } catch (e) {
        if (!cancelled) {
          setStreamError(e instanceof Error ? e.message : String(e));
        }
      }
    };
    poll();
    const timer = setInterval(poll, 1000);
    return () => {
      cancelled = true;
      clearInterval(timer);
    };
  }, [streamSession]);

  async function handleStreamOption(opt: UnifiedTorrentOption, key: string) {
    setStreamError(null);
    setStartingStreamKey(key);
    try {
      if (opt.direct_url) {
        const session = await api.startDirectStream({
          directUrl: opt.direct_url,
          headers: opt.headers ?? null,
          savePath: savePath.trim() ? savePath.trim() : null,
          title: title || opt.title,
          year,
          mediaType,
        });
        if (!session.hash) {
          await openInPlayer(
            { kind: "stream", url: session.stream_url, filePath: null },
            { title: title || opt.title, ...(streamPlaybackMeta() ?? {}) },
          );
          showToast("Stream ready - launched player");
          return;
        }
        streamLaunchedRef.current = null;
        setStreamStatus(null);
        setStreamSession({
          session,
          title: opt.title,
          key,
          playback: streamPlaybackMeta(),
        });
        queryClient.invalidateQueries({ queryKey: ["qbt-torrents"] });
        return;
      }
      const session = await api.startTorrentStream({
        magnet: opt.magnet,
        savePath: savePath.trim() ? savePath.trim() : null,
        torrentUrl: opt.torrent_url,
        hash: opt.hash,
        title: title || opt.title,
        year,
        resolution: opt.quality || null,
        tmdbId,
        mediaType,
      });
      streamLaunchedRef.current = null;
      setStreamStatus(null);
      setStreamSession({
        session,
        title: opt.title,
        key,
        playback: streamPlaybackMeta(),
      });
      queryClient.invalidateQueries({ queryKey: ["qbt-torrents"] });
    } catch (e) {
      setStreamError(e instanceof Error ? e.message : String(e));
    } finally {
      setStartingStreamKey(null);
    }
  }

  useEffect(() => {
    setActiveSeason(null);
    setCustomTorrentQuery("");
    setSubmittedTorrentQuery("");
    setTorrentSeasonFilter("all");
    setTorrentEpisodeFilter("all");
    setSelectedOption(null);
    setAddError(null);
    setShowDownloadOptions(false);
    setShowSubtitlesPicker(false);
    setSubtitleTarget(null);
    setSubActiveLangTab("all");
    userPickedTabRef.current = Boolean(targetLogId);
    setActiveStatusFilter("all");
    setActiveSeasonFilter("all");
    setActiveSearchQuery("");
    setActiveSectionTab(
      targetLogId
        ? "logs"
        : effectiveMediaId !== null || discoverTarget?.mediaType === "tv"
          ? "episodes"
          : "downloads",
    );
  }, [effectiveMediaId, discoverTarget?.tmdbId, discoverTarget?.mediaType, targetLogId]);

  const { data, isLoading } = useQuery({
    queryKey: ["media-detail", effectiveMediaId],
    queryFn: () => api.getMediaDetail(effectiveMediaId!),
    enabled: effectiveMediaId !== null,
  });

  const item = data?.item ?? null;
  const files = data?.files ?? [];

  const isInLibrary = Boolean(item);
  const mediaType = (item?.media_type ?? discoverTarget?.mediaType ?? "movie") as
    | "movie"
    | "tv";
  const tmdbId = item?.tmdb_id ?? discoverTarget?.tmdbId ?? null;

  const { data: tmdbDetail } = useQuery({
    queryKey: ["tmdb-title-detail", tmdbId, mediaType],
    queryFn: () => api.getTmdbTitleDetail(tmdbId!, mediaType),
    enabled: !isInLibrary && tmdbId !== null && tmdbId > 0,
    staleTime: 10 * 60 * 1000,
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

  const isInWishlist = useMemo(
    () =>
      tmdbId !== null &&
      wishlist.some((w) => w.tmdb_id === tmdbId && w.media_type === mediaType),
    [wishlist, tmdbId, mediaType],
  );

  // Same storage-state badge shown on cards, so the detail page reports the
  // same Available / Notifying / On disk / Upcoming / Check availability state.
  const offDiskAvailability = useTitleAvailability({
    tmdbId,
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
    const q = activeSearchQuery.trim().toLowerCase();
    return inProgressTorrents.filter((t) => {
      const paused = isTorrentPaused(t.state);
      if (activeStatusFilter === "downloading" && paused) return false;
      if (activeStatusFilter === "paused" && !paused) return false;
      if (activeSeasonFilter !== "all") {
        const { season } = parseTorrentSeasonEpisode(t.name);
        if (String(season ?? "") !== activeSeasonFilter) return false;
      }
      if (q && !t.name.toLowerCase().includes(q)) return false;
      return true;
    });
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

  async function handleStreamActiveTorrent(torrent = activeTorrent) {
    if (!torrent) return;
    setStreamError(null);
    const key = `qbt-${torrent.hash}`;
    setStartingStreamKey(key);
    try {
      const session = await api.streamExistingTorrent(
        torrent.hash,
        tmdbId ?? torrent.tmdb_id,
        mediaType,
      );
      streamLaunchedRef.current = null;
      setStreamStatus(null);
      setStreamSession({
        session,
        title: torrent.title || torrent.name,
        key,
        playback: streamPlaybackMeta(),
      });
      queryClient.invalidateQueries({ queryKey: ["qbt-torrents"] });
    } catch (e) {
      setStreamError(e instanceof Error ? e.message : String(e));
    } finally {
      setStartingStreamKey(null);
    }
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

  const { data: titleLists = [] } = useQuery({
    queryKey: ["lists-for-media", item?.id ?? 0],
    queryFn: () => api.getListsForMedia([item!.id]),
    enabled: Boolean(item?.id),
  });
  const includedLists = useMemo(
    () => titleLists.filter((l) => l.included_count > 0),
    [titleLists],
  );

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
      mediaType,
      title,
      year,
      submittedTorrentQuery,
    ],
    queryFn: () =>
      api.searchTorrentsForTitle({
        tmdbId: tmdbId ?? 0,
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
    const merged = [...baseOptions];
    const seen = new Set(merged.map((o) => o.hash || o.magnet || o.direct_url || o.title));
    for (const o of targetedOptions) {
      const k = o.hash || o.magnet || o.direct_url || o.title;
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
      if (options.length > 0) return "available";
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
    options.length,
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

  if (effectiveMediaId !== null && (isLoading || !data)) {
    return <MediaDetailSkeleton />;
  }

  async function refresh() {
    if (effectiveMediaId !== null) {
      await queryClient.invalidateQueries({ queryKey: ["media-detail", effectiveMediaId] });
      await queryClient.invalidateQueries({ queryKey: ["watched-episodes", effectiveMediaId] });
    }
    await queryClient.invalidateQueries({ queryKey: ["media-list"] });
    await queryClient.invalidateQueries({ queryKey: ["filter-options"] });
  }

  async function ensureTrackedMediaId(): Promise<number | null> {
    if (effectiveMediaId !== null) return effectiveMediaId;
    if (tmdbId === null) return null;
    const id = await api.trackDiscoverTitle({
      tmdbId,
      mediaType,
      title,
      year,
      overview,
    });
    await queryClient.invalidateQueries({ queryKey: ["media-list"] });
    await queryClient.invalidateQueries({ queryKey: ["title-availability"] });
    return id;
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

  /** Movie streams are tracked by media item; TV streams stay untracked for now. */
  function streamPlaybackMeta(): PlaybackMeta | undefined {
    if (!item || item.media_type !== "movie") return undefined;
    return {
      title: item.title,
      mediaItemId: item.id,
      season: 0,
      episode: 0,
      fileId: null,
      runtime: item.runtime ?? runtime ?? null,
    };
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
    if (!tmdbId) return;
    setTogglingNotify(true);
    try {
      if (isInWishlist) {
        await api.removeWantToDownload(tmdbId, mediaType);
        showToast("Removed from Notifying");
      } else {
        await api.addWantToDownload({
          tmdbId,
          mediaType,
          title,
          year,
          overview,
        });
        showToast(
          mediaType === "tv"
            ? "Added to Notifying — you will be notified for new episodes"
            : "Added to Notifying — you will be notified when available",
        );
      }
      await queryClient.invalidateQueries({ queryKey: ["want-to-download"] });
      await queryClient.invalidateQueries({ queryKey: ["title-availability"] });
      await queryClient.invalidateQueries({ queryKey: ["discover-media"] });
    } catch (err) {
      showToast(err instanceof Error ? err.message : String(err));
    } finally {
      setTogglingNotify(false);
    }
  }

  function handleJumpToEpisodeDownload(seasonNum: number, episodeNum: number) {
    setTorrentSeasonFilter(String(seasonNum));
    setTorrentEpisodeFilter(String(episodeNum));
    setSelectedOption(null);
    setShowDownloadOptions(true);
    userPickedTabRef.current = true;
    setActiveSectionTab("downloads");
    requestAnimationFrame(() => {
      downloadSectionRef.current?.scrollIntoView({ behavior: "smooth", block: "start" });
    });
  }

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
        const outPath = await api.downloadDirectMedia({
          directUrl: option.direct_url,
          headers: option.headers ?? null,
          savePath: targetSavePath ?? null,
          title: title || option.title,
          year,
          mediaType,
        });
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
      media_item_id: item?.id ?? null,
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

    const onlyFilesParam =
      optionPreview &&
      selectedFileIndices &&
      selectedFileIndices.length > 0 &&
      selectedFileIndices.length < optionPreview.files.length
        ? selectedFileIndices
        : undefined;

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

  const hasEpisodesTab = mediaType === "tv" || (isInLibrary && files.length > 0);
  const hasSubtitlesTab = Boolean(activeSubFilePath);
  const hasLogsTab = Boolean(item);
  const resolvedSectionTab: "episodes" | "active" | "downloads" | "subtitles" | "logs" | "lists" =
    activeSectionTab === "episodes" && !hasEpisodesTab
      ? inProgressTorrents.length > 0
        ? "active"
        : "downloads"
      : activeSectionTab === "active" && inProgressTorrents.length === 0
        ? hasEpisodesTab
          ? "episodes"
          : "downloads"
        : activeSectionTab === "subtitles" && !hasSubtitlesTab
          ? hasEpisodesTab
            ? "episodes"
            : inProgressTorrents.length > 0
              ? "active"
              : "downloads"
          : activeSectionTab === "logs" && !hasLogsTab
            ? hasEpisodesTab
              ? "episodes"
              : "downloads"
            : activeSectionTab;

  return (
    <div className="pb-12">
      {/* Hero with backdrop */}
      <div className="space-y-6 p-6">
      <div
        className="relative z-20 rounded-2xl border border-[hsl(var(--border))] bg-[hsl(var(--card))]"
      >
        <div className="pointer-events-none absolute inset-0 overflow-hidden rounded-2xl">
          {backdropUrl && (
            <img
              src={backdropUrl}
              alt=""
              className={cn(
                "absolute inset-0 h-full w-full object-cover",
                item?.backdrop_local_path ? "opacity-25 blur-[2px]" : "opacity-20 blur-md scale-105",
              )}
            />
          )}
          <div className="absolute inset-0 bg-gradient-to-t from-[hsl(var(--card))] via-[hsl(var(--card))]/80 to-transparent" />
        </div>

        <div className="relative z-10 p-6 md:p-8">
          <div className="flex flex-col gap-6 md:flex-row">
            {/* Poster */}
            <div className="aspect-[2/3] w-44 shrink-0 self-start overflow-hidden rounded-xl border border-[hsl(var(--border))] bg-zinc-900 shadow-2xl">
              {posterUrl ? (
                <img
                  src={posterUrl}
                  alt={title}
                  className="h-full w-full object-cover"
                />
              ) : (
                <div className="flex h-full w-full items-center justify-center text-xs text-[hsl(var(--muted-foreground))]">
                  {mediaType === "tv" ? (
                    <Tv className="h-10 w-10 opacity-40" />
                  ) : (
                    <Film className="h-10 w-10 opacity-40" />
                  )}
                </div>
              )}
            </div>

            {/* Metadata */}
            <div className="flex-1 space-y-4">
              <div>
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex flex-wrap items-center gap-2">
                    <MediaTypeBadge mediaType={mediaType} className="h-6 w-6" />
                    <StorageStateBadge
                      onDisk={Boolean(item && item.file_count > 0)}
                      notifying={isInWishlist}
                      downloadMatch={detailDownloadMatch ?? undefined}
                      availability={detailAvailability}
                      className="h-6 gap-1.5 px-2.5 text-[11px]"
                    />
                    {item?.resolution && (
                      <Badge variant="secondary">{item.resolution}</Badge>
                    )}
                    {item?.has_subtitles && (
                      <Badge variant="success">
                        <Subtitles className="h-3 w-3" /> Subtitles
                      </Badge>
                    )}
                    {item?.watch_status === "watched" && (
                      <Badge variant="success">
                        <Eye className="h-3.5 w-3.5" /> Watched
                      </Badge>
                    )}
                    {item?.watch_status === "rewatch" && (
                      <Badge variant="secondary">
                        <RotateCcw className="h-3 w-3" /> To Rewatch
                      </Badge>
                    )}
                  </div>

                  <div className="flex flex-wrap items-center gap-2">
                    {(playTarget || activeTorrentSubPath) && (
                      <Button
                        variant="outline"
                        size="sm"
                        onClick={() => api.openInExplorer((playTarget ?? activeTorrentSubPath)!)}
                      >
                        <FolderOpen className="h-3.5 w-3.5" />
                        Show in Explorer
                      </Button>
                    )}
                    {isInLibrary && item && (
                      <>
                        <Button
                          variant="outline"
                          size="sm"
                          onClick={() => setFixMatchOpen(true)}
                        >
                          <Wrench className="h-3.5 w-3.5" />
                          Fix Match
                        </Button>
                        <Button
                          variant="outline"
                          size="sm"
                          onClick={() => setChangePosterOpen(true)}
                        >
                          <ImageIcon className="h-3.5 w-3.5" />
                          Change Poster
                        </Button>
                      </>
                    )}
                    {(playTarget || activeTorrentSubPath) && mediaType === "movie" && (
                      <Button
                        variant={showSubtitlesPicker ? "secondary" : "outline"}
                        size="sm"
                        onClick={() => {
                          const subFile = playTarget ?? activeTorrentSubPath!;
                          if (!showSubtitlesPicker) {
                            setSubtitleTarget({
                              filePath: subFile,
                              label: title,
                            });
                            setShowSubtitlesPicker(true);
                            userPickedTabRef.current = true;
                            setActiveSectionTab("subtitles");
                          } else {
                            setShowSubtitlesPicker(false);
                          }
                        }}
                      >
                        <Subtitles className="h-3.5 w-3.5" />
                        Subtitles
                      </Button>
                    )}
                    <Button
                      variant={activeSectionTab === "downloads" ? "secondary" : "outline"}
                      size="sm"
                      onClick={() => {
                        userPickedTabRef.current = true;
                        setShowDownloadOptions(true);
                        setActiveSectionTab("downloads");
                        setTimeout(() => {
                          downloadSectionRef.current?.scrollIntoView({
                            behavior: "smooth",
                            block: "start",
                          });
                        }, 50);
                      }}
                    >
                      <Download className="h-3.5 w-3.5" />
                      {!item && !playTarget ? "Stream / Download" : "Download Options"}
                    </Button>
                    {(isInLibrary && item) || activeTorrent ? (
                      <Button
                        variant="outline"
                        size="sm"
                        className="text-red-400 hover:border-red-500/40 hover:bg-red-500/10 hover:text-red-300"
                        onClick={() => {
                          if (isInLibrary && item) {
                            setDeleteLibraryOpen(true);
                          } else if (activeTorrent) {
                            setDeleteTorrentTarget(activeTorrent);
                          }
                        }}
                      >
                        <Trash2 className="h-3.5 w-3.5" />
                        Delete
                      </Button>
                    ) : null}
                  </div>
                </div>

                <h1 className="mt-3 text-3xl font-medium tracking-tight tabular-nums">
                  {title}{" "}
                  {year && (
                    <span className="font-normal text-[hsl(var(--muted-foreground))]">
                      ({year})
                    </span>
                  )}
                </h1>
              </div>

              <div className="flex flex-wrap items-center gap-4 text-sm text-[hsl(var(--muted-foreground))] tabular-nums">
                {rating && (
                  <span className="inline-flex items-center gap-1.5 font-medium text-[hsl(var(--foreground))]">
                    <Star className="h-4 w-4 fill-[hsl(var(--primary))] text-[hsl(var(--primary))]" />
                    {rating.toFixed(1)}
                  </span>
                )}
                {runtime && runtime > 0 && (
                  <span className="inline-flex items-center gap-1.5">
                    <Clock className="h-4 w-4" />
                    {formatDuration(runtime)}
                  </span>
                )}
                {director && (
                  <span className="inline-flex flex-wrap items-center gap-1">
                    <span>Director:</span>
                    {director
                      .split(",")
                      .map((d) => d.trim())
                      .filter(Boolean)
                      .map((dir, i) => (
                        <span key={dir} className="inline-flex items-center">
                          {i > 0 && <span className="mr-1">,</span>}
                          <button
                            type="button"
                            onClick={() => onFilterByDirector(dir)}
                            className="font-medium text-[hsl(var(--foreground))] hover:text-[hsl(var(--primary))] underline-offset-4 hover:underline cursor-pointer"
                          >
                            {dir}
                          </button>
                        </span>
                      ))}
                  </span>
                )}
              </div>

              {genres.length > 0 && (
                <div className="flex flex-wrap gap-1.5">
                  {genres.map((g) =>
                    isInLibrary ? (
                      <button
                        key={g}
                        onClick={() => onFilterByGenre(g)}
                        className="rounded-md border border-[hsl(var(--border))] bg-[hsl(var(--background))]/70 px-2.5 py-1 text-xs hover:border-[hsl(var(--primary))]/50 hover:text-[hsl(var(--primary))] cursor-pointer"
                      >
                        {g}
                      </button>
                    ) : (
                      <span
                        key={g}
                        className="rounded-md border border-[hsl(var(--border))] bg-[hsl(var(--background))]/70 px-2.5 py-1 text-xs"
                      >
                        {g}
                      </span>
                    ),
                  )}
                </div>
              )}

              {overview && (
                <p className="max-w-3xl text-sm leading-relaxed text-zinc-300">
                  {overview}
                </p>
              )}

              {castMembers.length > 0 && (
                <p className="flex flex-wrap items-center gap-1 text-xs text-[hsl(var(--muted-foreground))]">
                  <span className="font-medium text-zinc-300">Cast:</span>
                  {castMembers.map((member, i) => (
                    <span key={member} className="inline-flex items-center">
                      {i > 0 && <span className="mr-1">,</span>}
                      <button
                        type="button"
                        onClick={() => onFilterByDirector(member)}
                        className="font-medium text-zinc-200 hover:text-[hsl(var(--primary))] underline-offset-4 hover:underline cursor-pointer"
                      >
                        {member}
                      </button>
                    </span>
                  ))}
                </p>
              )}

              {/* Actions */}
              <div className="flex flex-col gap-2.5 pt-2">
                <div className="flex flex-wrap items-center gap-2">
                  {item ? (
                    <>
                      <StatusMenu
                        value={item.track_status}
                        mediaType={item.media_type}
                        wantToWatch={Boolean(item.want_to_watch)}
                        onChange={async (
                          next: TrackStatus,
                          options?: { wantToWatch?: boolean },
                        ) => {
                          try {
                            if (next === "completed") {
                              // User-initiated Completed ticks the remaining
                              // episodes of a TV show and offers Undo.
                              const outcome = await api.completeTitleManually(
                                item.id,
                                options,
                              );
                              await refresh();
                              if (outcome.can_undo) {
                                const count = outcome.added_episodes.length;
                                showToast({
                                  message: `Marked Completed — ${count} ${
                                    count === 1 ? "episode" : "episodes"
                                  } ticked`,
                                  actionLabel: "Undo",
                                  durationMs: 8000,
                                  onAction: async () => {
                                    try {
                                      await api.undoManualCompletion(item.id);
                                      await refresh();
                                    } catch (err) {
                                      showToast(
                                        err instanceof Error
                                          ? err.message
                                          : String(err),
                                      );
                                    }
                                  },
                                });
                              }
                            } else {
                              await api.setMediaStatus(item.id, next, options);
                              await refresh();
                            }
                          } catch (err) {
                            showToast(
                              err instanceof Error ? err.message : String(err),
                            );
                          }
                        }}
                      />

                      <PlannedPriorityMenu
                        isPlanned={Boolean(item.want_to_watch || item.track_status === "planned")}
                        priority={item.planned_priority}
                        onSelect={async (prio: PlannedPriority | null) => {
                          if (prio === null) {
                            await api.toggleWantToWatch(item.id, null);
                          } else {
                            await api.setPlannedPriority(item.id, prio);
                          }
                          await refresh();
                        }}
                      />

                      <TierMenu
                        value={item.tier ?? null}
                        onChange={async (next: Tier | null) => {
                          await api.setMediaTier(item.id, next);
                          await refresh();
                        }}
                      />

                      <Button
                        variant="outline"
                        size="default"
                        className="h-9 gap-1.5 border-emerald-500/30 bg-emerald-500/10 px-3 text-xs font-medium text-emerald-300 hover:bg-emerald-500/20"
                        onClick={() => setLogComposerOpen(true)}
                      >
                        <PenSquare className="h-3.5 w-3.5" />
                        Add Entry
                      </Button>

                      <Button
                        variant="outline"
                        size="default"
                        className="h-9 gap-1.5 px-3 text-xs font-medium"
                        onClick={() => setAddToListOpen(true)}
                      >
                        <ListPlus className="h-3.5 w-3.5 text-sky-400" />
                        Add to List
                      </Button>

                      {appSettings?.show_mood_filter && (
                        <Select
                          value={item.mood}
                          onChange={async (e) => {
                            const next = e.target.value;
                            if (next === item.mood) return;
                            await api.setMood(item.id, next);
                            await refresh();
                          }}
                          className="w-44"
                          icons={{
                            light: <Sun className="h-3.5 w-3.5 text-amber-300" />,
                            heavy: <CloudRain className="h-3.5 w-3.5 text-blue-400" />,
                            intense: <Flame className="h-3.5 w-3.5 text-rose-400" />,
                            curious: <Compass className="h-3.5 w-3.5 text-teal-400" />,
                            uncategorized: <CircleDashed className="h-3.5 w-3.5 text-zinc-400" />,
                          }}
                        >
                          {DETAIL_MOOD_TABS.map(({ id, label }) => (
                            <option key={id} value={id}>
                              {label}
                            </option>
                          ))}
                        </Select>
                      )}
                    </>
                  ) : (
                    tmdbId !== null && (
                      <>
                        <StatusMenu
                          value="none"
                          mediaType={mediaType}
                          onChange={async (
                            next: TrackStatus,
                            options?: { wantToWatch?: boolean },
                          ) => {
                            if (next === "none") return;
                            const newId = await api.trackDiscoverTitle({
                              tmdbId,
                              mediaType,
                              title,
                              year,
                              overview,
                              status: next,
                              wantToWatch: options?.wantToWatch ?? false,
                            });
                            setTrackedLibraryId(newId);
                            await queryClient.invalidateQueries({ queryKey: ["media-list"] });
                            await queryClient.invalidateQueries({ queryKey: ["title-availability"] });
                            await queryClient.invalidateQueries({ queryKey: ["media-detail", newId] });
                          }}
                        />

                        <PlannedPriorityMenu
                          isPlanned={false}
                          priority={null}
                          onSelect={async (prio: PlannedPriority | null) => {
                            if (prio === null) return;
                            const newId = await api.trackDiscoverTitle({
                              tmdbId,
                              mediaType,
                              title,
                              year,
                              overview,
                              wantToWatch: true,
                              status: "planned",
                              plannedPriority: prio,
                            });
                            setTrackedLibraryId(newId);
                            await queryClient.invalidateQueries({ queryKey: ["media-list"] });
                            await queryClient.invalidateQueries({ queryKey: ["title-availability"] });
                            await queryClient.invalidateQueries({ queryKey: ["media-detail", newId] });
                          }}
                        />

                        <TierMenu
                          value={null}
                          onChange={async (next: Tier | null) => {
                            if (next === null) return;
                            const newId = await api.trackDiscoverTitle({
                              tmdbId,
                              mediaType,
                              title,
                              year,
                              overview,
                              status: "completed",
                              tier: next,
                            });
                            setTrackedLibraryId(newId);
                            await queryClient.invalidateQueries({ queryKey: ["media-list"] });
                            await queryClient.invalidateQueries({ queryKey: ["title-availability"] });
                            await queryClient.invalidateQueries({ queryKey: ["media-detail", newId] });
                          }}
                        />

                        <Button
                          variant="outline"
                          size="default"
                          className="h-9 gap-1.5 px-3 text-xs font-medium"
                          onClick={() => setAddToListOpen(true)}
                        >
                          <ListPlus className="h-3.5 w-3.5 text-sky-400" />
                          Add to List
                        </Button>
                      </>
                    )
                  )}

                  {tmdbId !== null && (mediaType === "tv" || !item || item.file_count === 0) && (
                    <Button
                      variant={isInWishlist ? "secondary" : "outline"}
                      size="default"
                      className="h-9 px-4"
                      disabled={togglingNotify}
                      onClick={handleToggleNotify}
                    >
                      {togglingNotify ? (
                        <Loader2 className="h-4 w-4 animate-spin" />
                      ) : isInWishlist ? (
                        <BellRing className="h-4 w-4 text-sky-400" />
                      ) : (
                        <Bell className="h-4 w-4" />
                      )}
                      {mediaType === "tv"
                        ? isInWishlist
                          ? "Notifying for New Episodes"
                          : "Notify for New Episodes"
                        : isInWishlist
                          ? "Notifying When Available"
                          : "Notify Me"}
                    </Button>
                  )}
                </div>

              </div>

              {actionError && (
                <p className="rounded-lg border border-red-500/30 bg-red-500/10 px-3 py-2 text-xs text-red-400">
                  {actionError}
                </p>
              )}
            </div>
          </div>
        </div>
      </div>

      {/* Section Tabs */}
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-[hsl(var(--border))] pb-3">
        <SegmentedTabs
          ariaLabel="Title sections"
          value={resolvedSectionTab}
          onChange={(next) => {
            userPickedTabRef.current = true;
            if (next === "downloads") setShowDownloadOptions(true);
            if (next === "subtitles") setShowSubtitlesPicker(true);
            setActiveSectionTab(next);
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
              count: options.length > 0 ? options.length : undefined,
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
            ...(hasLogsTab
              ? [
                  {
                    id: "logs" as const,
                    label: "Logs & Reviews",
                    Icon: BookOpen,
                    count: mediaEntries.length > 0 ? mediaEntries.length : undefined,
                  },
                ]
              : []),
            ...(hasLogsTab
              ? [
                  {
                    id: "lists" as const,
                    label: "Lists",
                    Icon: ListPlus,
                    count: includedLists.length > 0 ? includedLists.length : undefined,
                  },
                ]
              : []),
          ]}
        />
      </div>

      {/* Episodes (TV Shows — merged TMDB + Local Disk) OR Local Video Files (Library Movies) */}
      {resolvedSectionTab === "episodes" && hasEpisodesTab && (
        <div className="space-y-4">
          {mediaType === "tv" && nextEpisode && (() => {
            const ep = nextEpisode;
            const epCode = `S${String(ep.season_number).padStart(2, "0")}E${String(
              ep.episode_number,
            ).padStart(2, "0")}`;
            const tmdbEp =
              currentSeason === ep.season_number
                ? tmdbEpisodes.find((e) => e.episode_number === ep.episode_number)
                : undefined;
            const epName = ep.episode_title ?? tmdbEp?.name ?? null;
            const runtimeMins = ep.runtime ?? tmdbEp?.runtime ?? null;
            const still = ep.season_number === currentSeason ? tmdbEp?.still_url ?? backdropUrl : backdropUrl;
            const onDisk = Boolean(ep.file_path);
            const playOrFind = () => {
              if (ep.file_path) {
                void handlePlay(ep.file_path, {
                  title: item?.title ?? title ?? null,
                  mediaItemId: ep.media_item_id,
                  season: ep.season_number,
                  episode: ep.episode_number,
                  fileId: ep.file_id,
                  episodeTitle: epName,
                  runtime: runtimeMins,
                });
              } else {
                handleJumpToEpisodeDownload(ep.season_number, ep.episode_number);
              }
            };
            return (
              <div className="flex flex-col gap-4 rounded-xl border border-[hsl(var(--border))] bg-[hsl(var(--card))] p-3 sm:flex-row sm:items-center">
                <button
                  type="button"
                  onClick={playOrFind}
                  className="group/next relative aspect-video w-full shrink-0 cursor-pointer overflow-hidden rounded-lg bg-zinc-900 sm:w-60"
                >
                  {still ? (
                    <img
                      src={still}
                      alt=""
                      loading="lazy"
                      className="h-full w-full object-cover"
                    />
                  ) : (
                    <div className="flex h-full w-full items-center justify-center text-[hsl(var(--muted-foreground))]">
                      <Tv className="h-8 w-8 opacity-40" />
                    </div>
                  )}
                  <span className="pointer-events-none absolute left-2 top-2 rounded bg-black/75 px-1.5 py-0.5 text-[10px] font-medium text-zinc-100 backdrop-blur-sm">
                    Next Episode
                  </span>
                  <div className="absolute inset-0 flex items-center justify-center bg-black/20 opacity-0 transition-opacity duration-150 group-hover/next:bg-black/45 group-hover/next:opacity-100">
                    <span className="flex h-10 w-10 items-center justify-center rounded-full bg-[hsl(var(--primary))] text-[hsl(var(--primary-foreground))]">
                      {onDisk ? (
                        <Play className="ml-0.5 h-4 w-4 fill-current" />
                      ) : (
                        <Download className="h-4 w-4" />
                      )}
                    </span>
                  </div>
                </button>
                <div className="min-w-0 flex-1 space-y-1">
                  <div className="flex flex-wrap items-baseline gap-x-2 gap-y-0.5">
                    <span className="font-mono text-xs tabular-nums text-[hsl(var(--muted-foreground))]">
                      {epCode}
                    </span>
                    <p className="min-w-0 truncate text-sm font-medium">
                      {epName ?? "Next Episode"}
                    </p>
                  </div>
                  <p className="text-xs text-[hsl(var(--muted-foreground))]">
                    {[
                      runtimeMins ? formatDuration(runtimeMins) : null,
                      onDisk ? "On disk" : "Not on disk",
                    ]
                      .filter(Boolean)
                      .join(" · ")}
                  </p>
                </div>
                <div className="flex shrink-0 items-center gap-2">
                  <Button
                    type="button"
                    size="sm"
                    className="gap-1.5"
                    onClick={playOrFind}
                  >
                    {onDisk ? (
                      <Play className="h-3.5 w-3.5 fill-current" />
                    ) : (
                      <Download className="h-3.5 w-3.5" />
                    )}
                    {onDisk ? `Play ${epCode}` : `Download ${epCode}`}
                  </Button>
                </div>
              </div>
            );
          })()}

          <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
            <div className="flex items-center gap-2.5">
              <h2 className="text-base font-medium">
                {mediaType === "tv" ? "Episodes" : "Local Video Files"}
              </h2>
              {mediaType === "tv" && (() => {
                const prog = seasonProgressMap.get(currentSeason);
                if (!prog || prog.total === 0) return null;
                const complete = prog.downloaded >= prog.total;
                const partial = prog.downloaded > 0 && !complete;
                return (
                  <Badge
                    variant={complete ? "success" : "secondary"}
                    className={cn(
                      partial && "border-amber-500/30 bg-amber-500/15 text-amber-300",
                    )}
                  >
                    {complete ? (
                      <CheckCircle2 className="h-3 w-3" />
                    ) : partial ? (
                      <CircleDashed className="h-3 w-3" />
                    ) : null}
                    {prog.downloaded}/{prog.total} Downloaded
                  </Badge>
                );
              })()}
            </div>

            {mediaType === "tv" && seasons.length > 0 && (
              <SegmentedTabs
                ariaLabel="Seasons"
                className="flex-wrap min-h-9 h-auto py-1"
                value={String(currentSeason)}
                onChange={(val) => setActiveSeason(Number(val))}
                items={seasons.map((s) => {
                  const prog = seasonProgressMap.get(s);
                  const complete = prog && prog.total > 0 && prog.downloaded >= prog.total;
                  const partial = prog && prog.downloaded > 0 && !complete;
                  return {
                    id: String(s),
                    label: `S${String(s).padStart(2, "0")}`,
                    Icon: complete
                      ? CheckCircle2
                      : partial
                        ? CircleDashed
                        : undefined,
                    count: prog && prog.downloaded > 0 ? prog.downloaded : undefined,
                  };
                })}
              />
            )}
            {mediaType === "tv" && tmdbEpisodes.length > 0 && (() => {
              const seasonWatchedCount = tmdbEpisodes.filter((ep) =>
                watchedEpSet.has(`${currentSeason}:${ep.episode_number}`),
              ).length;
              const allSeasonWatched = seasonWatchedCount >= tmdbEpisodes.length;
              return (
                <div className="flex items-center gap-2">
                  <span className="font-mono text-xs text-[hsl(var(--muted-foreground))] tabular-nums">
                    {seasonWatchedCount}/{tmdbEpisodes.length} watched
                  </span>
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    className="h-7 gap-1.5 text-xs"
                    onClick={() => handleMarkSeasonWatched(!allSeasonWatched)}
                  >
                    <Eye className="h-3.5 w-3.5" />
                    {allSeasonWatched ? "Unmark Season" : "Mark Season Watched"}
                  </Button>
                </div>
              );
            })()}
          </div>

          {mediaType === "tv" && loadingEpisodes && tmdbEpisodes.length === 0 && extraLocalFiles.length === 0 ? (
            <div className="flex items-center justify-center gap-2 py-10 text-sm text-[hsl(var(--muted-foreground))]">
              <Loader2 className="h-4 w-4 animate-spin" />
              Loading Season {currentSeason} episodes...
            </div>
          ) : (
            <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4">
              {mediaType === "tv" &&
                mergedEpisodes.map(({ ep, file }) => {
                  const epCode = `S${String(ep.season_number).padStart(2, "0")}E${String(
                    ep.episode_number,
                  ).padStart(2, "0")}`;

                  const epWatched = watchedEpSet.has(
                    `${ep.season_number}:${ep.episode_number}`,
                  );
                  const epBookmark =
                    bookmarkMap.get(
                      `${ep.season_number}:${ep.episode_number}`,
                    ) ?? null;

                  if (file) {
                    const cardTitle = file.episode_title || ep.name || file.file_name;
                    const showSubtitle = cardTitle !== file.file_name;
                    const durationText =
                      formatFileDuration(file.duration_secs) ||
                      (ep.runtime ? formatDuration(ep.runtime) : "") ||
                      (runtime ? formatDuration(runtime) : "");

                    return (
                      <div
                        key={`ep-${ep.episode_number}-file-${file.id}`}
                        onContextMenu={(e) => {
                          e.preventDefault();
                          e.stopPropagation();
                          setFileMenu({
                            x: e.clientX,
                            y: e.clientY,
                            file,
                          });
                        }}
                        className={cn(
                          "group flex flex-col overflow-hidden rounded-xl border border-[hsl(var(--border))] bg-[hsl(var(--background))] transition-[border-color,opacity] duration-150 hover:border-white/20",
                          epWatched && "opacity-55 hover:opacity-95",
                        )}
                      >
                        <div className="relative">
                          <FileThumbnail
                            fileId={file.id}
                            filePath={file.file_path}
                            fallbackUrl={ep.still_url ?? backdropUrl}
                            onPlay={() =>
                              handlePlay(file.file_path, localPlaybackMeta(file, ep))
                            }
                            playLabel={
                              epBookmark
                                ? bookmarkLabel(epBookmark)
                                : epWatched
                                  ? "Play again"
                                  : "Play"
                            }
                            progressPct={
                              epBookmark
                                ? bookmarkProgressPct(epBookmark)
                                : null
                            }
                          />
                          <Tooltip
                            content={epWatched ? "Mark Unwatched" : "Mark Watched"}
                            side="top"
                          >
                            <button
                              type="button"
                              onClick={(e) => {
                                e.stopPropagation();
                                handleToggleShowEpisode(
                                  ep.season_number,
                                  ep.episode_number,
                                  ep.name,
                                  ep.runtime,
                                );
                              }}
                              className={cn(
                                "absolute left-2 top-2 z-10 flex h-7 w-7 items-center justify-center rounded-md border backdrop-blur-sm transition-colors cursor-pointer",
                                epWatched
                                  ? "border-emerald-400/50 bg-emerald-500/25 text-emerald-300"
                                  : "border-white/15 bg-black/60 text-zinc-300 hover:bg-black/80 hover:text-white",
                              )}
                            >
                              <Eye className="h-3.5 w-3.5" />
                            </button>
                          </Tooltip>
                          <Badge
                            variant="outline"
                            className="pointer-events-none absolute right-2 top-2 z-10 border-white/15 bg-black/70 text-white backdrop-blur-sm"
                          >
                            {epCode}
                          </Badge>
                          {(file.resolution || file.has_subtitles) && (
                            <div className="pointer-events-none absolute bottom-2 left-2 z-10 flex items-center gap-1">
                              {file.resolution && (
                                <Badge
                                  variant="outline"
                                  className="border-white/15 bg-black/70 px-1.5 py-0 text-[10px] text-white backdrop-blur-sm"
                                >
                                  {file.resolution}
                                </Badge>
                              )}
                              {file.has_subtitles && (
                                <Badge
                                  variant="success"
                                  className="bg-black/70 px-1.5 py-0 text-[10px] backdrop-blur-sm"
                                >
                                  SRT
                                </Badge>
                              )}
                            </div>
                          )}
                          {durationText && (
                            <Badge
                              variant="outline"
                              className="pointer-events-none absolute bottom-2 right-2 z-10 gap-1 border-white/15 bg-black/70 px-1.5 py-0 font-mono text-[10px] text-white backdrop-blur-sm tabular-nums"
                            >
                              <Clock className="h-2.5 w-2.5" />
                              {durationText}
                            </Badge>
                          )}
                        </div>

                        <div className="flex min-w-0 flex-1 items-center justify-between gap-2 p-3">
                          <div className="min-w-0 flex-1">
                            <p className="truncate text-sm font-medium" title={cardTitle}>
                              {cardTitle}
                            </p>
                            {showSubtitle && (
                              <span
                                className="block truncate text-[11px] text-[hsl(var(--muted-foreground))]"
                                title={file.file_name}
                              >
                                {file.file_name}
                              </span>
                            )}
                          </div>
                          {item && (
                            <Tooltip content="Find Subtitles" side="top">
                              <button
                                type="button"
                                onClick={(e) => {
                                  e.stopPropagation();
                                  setSubtitleTarget({
                                    filePath: file.file_path,
                                    label: epCode,
                                    season: ep.season_number,
                                    episode: ep.episode_number,
                                  });
                                  setShowSubtitlesPicker(true);
                                  userPickedTabRef.current = true;
                                  setActiveSectionTab("subtitles");
                                }}
                                className="inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-md border border-[hsl(var(--border))] bg-[hsl(var(--card))] text-[hsl(var(--muted-foreground))] transition hover:text-[hsl(var(--foreground))] cursor-pointer"
                              >
                                <Subtitles className="h-3.5 w-3.5" />
                              </button>
                            </Tooltip>
                          )}
                        </div>
                      </div>
                    );
                  }

                  // Episode not downloaded yet — show Download button
                  const epDuration = ep.runtime
                    ? formatDuration(ep.runtime)
                    : runtime
                      ? formatDuration(runtime)
                      : "";
                  return (
                    <div
                      key={`ep-${ep.season_number}-${ep.episode_number}`}
                      onClick={() =>
                        handleJumpToEpisodeDownload(ep.season_number, ep.episode_number)
                      }
                      className={cn(
                        "group flex cursor-pointer flex-col overflow-hidden rounded-xl border border-[hsl(var(--border))] bg-[hsl(var(--background))]/70 transition hover:border-white/20",
                        epWatched && "opacity-55 hover:opacity-95",
                      )}
                    >
                      <div className="relative aspect-video w-full overflow-hidden bg-zinc-900">
                        {ep.still_url || backdropUrl ? (
                          <img
                            src={ep.still_url ?? backdropUrl!}
                            alt={ep.name}
                            loading="lazy"
                            className="h-full w-full object-cover opacity-75 transition duration-200 group-hover:opacity-100"
                          />
                        ) : (
                          <div className="flex h-full w-full items-center justify-center text-zinc-600">
                            <Tv className="h-7 w-7 opacity-40" />
                          </div>
                        )}
                        <div className="absolute inset-0 flex items-center justify-center bg-black/35 opacity-0 transition-opacity group-hover:opacity-100">
                          <span className="inline-flex items-center gap-1.5 rounded-full bg-emerald-500 px-3 py-1.5 text-xs font-semibold text-zinc-950 shadow">
                            <Download className="h-3.5 w-3.5" />
                            Download {epCode}
                          </span>
                        </div>
                        <Tooltip
                          content={epWatched ? "Mark Unwatched" : "Mark Watched"}
                          side="top"
                        >
                          <button
                            type="button"
                            onClick={(e) => {
                              e.stopPropagation();
                              handleToggleShowEpisode(
                                ep.season_number,
                                ep.episode_number,
                                ep.name,
                                ep.runtime,
                              );
                            }}
                            className={cn(
                              "absolute left-2 top-2 z-10 flex h-7 w-7 items-center justify-center rounded-md border backdrop-blur-sm transition-colors cursor-pointer",
                              epWatched
                                ? "border-emerald-400/50 bg-emerald-500/25 text-emerald-300"
                                : "border-white/15 bg-black/60 text-zinc-300 hover:bg-black/80 hover:text-white",
                            )}
                          >
                            <Eye className="h-3.5 w-3.5" />
                          </button>
                        </Tooltip>
                        <Badge
                          variant="outline"
                          className="pointer-events-none absolute right-2 top-2 z-10 border-white/15 bg-black/70 text-white backdrop-blur-sm"
                        >
                          {epCode}
                        </Badge>
                        {epDuration && (
                          <Badge
                            variant="outline"
                            className="pointer-events-none absolute bottom-2 right-2 z-10 gap-1 border-white/15 bg-black/70 px-1.5 py-0 font-mono text-[10px] text-white backdrop-blur-sm tabular-nums"
                          >
                            <Clock className="h-2.5 w-2.5" />
                            {epDuration}
                          </Badge>
                        )}
                      </div>

                      <div className="flex min-w-0 flex-1 items-center justify-between gap-2 p-3">
                        <div className="min-w-0 flex-1">
                          <p className="truncate text-sm font-medium" title={ep.name}>
                            {ep.name}
                          </p>
                          {ep.air_date && (
                            <span className="text-[11px] text-[hsl(var(--muted-foreground))] tabular-nums">
                              {ep.air_date}
                            </span>
                          )}
                        </div>
                        <Button
                          type="button"
                          size="sm"
                          variant="outline"
                          className="h-7 shrink-0 px-2 text-[11px]"
                          onClick={(e) => {
                            e.stopPropagation();
                            handleJumpToEpisodeDownload(ep.season_number, ep.episode_number);
                          }}
                        >
                          <Download className="h-3 w-3" />
                          Download
                        </Button>
                      </div>
                    </div>
                  );
                })}

              {(mediaType === "tv" ? extraLocalFiles : seasonFiles).map((file) => {
                const cardTitle =
                  mediaType === "movie"
                    ? title
                    : file.episode_title || file.file_name;
                const showSubtitle = cardTitle !== file.file_name;
                const durationText =
                  formatFileDuration(file.duration_secs) ||
                  (mediaType === "tv" && runtime ? formatDuration(runtime) : "");
                // Paused bookmark for this card (movie "0:0"; TV by S/E).
                const fileBookmark = !item
                  ? null
                  : mediaType === "movie"
                    ? (bookmarkMap.get("0:0") ?? null)
                    : file.episode != null
                      ? (bookmarkMap.get(
                          `${file.season ?? currentSeason}:${file.episode}`,
                        ) ?? null)
                      : null;
                return (
                  <div
                    key={file.id}
                    onContextMenu={(e) => {
                      e.preventDefault();
                      e.stopPropagation();
                      setFileMenu({
                        x: e.clientX,
                        y: e.clientY,
                        file,
                      });
                    }}
                    className={cn(
                      "group flex flex-col overflow-hidden rounded-xl border border-[hsl(var(--border))] bg-[hsl(var(--background))] transition-[border-color,opacity] duration-150 hover:border-white/20",
                      file.watched && "opacity-55 hover:opacity-95",
                    )}
                  >
                    <div className="relative">
                      <FileThumbnail
                        fileId={file.id}
                        filePath={file.file_path}
                        fallbackUrl={backdropUrl}
                        onPlay={() =>
                          handlePlay(file.file_path, localPlaybackMeta(file))
                        }
                        playLabel={
                          fileBookmark
                            ? bookmarkLabel(fileBookmark)
                            : file.watched
                              ? "Play again"
                              : "Play"
                        }
                        progressPct={
                          fileBookmark
                            ? bookmarkProgressPct(fileBookmark)
                            : null
                        }
                      />
                      <Tooltip
                        content={file.watched ? "Mark Unwatched" : "Mark Watched"}
                        side="top"
                      >
                        <button
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation();
                            handleToggleEpisode(file.id, file.watched);
                          }}
                          className={cn(
                            "absolute left-2 top-2 z-10 flex h-7 w-7 items-center justify-center rounded-md border backdrop-blur-sm transition-colors cursor-pointer",
                            file.watched
                              ? "border-emerald-400/50 bg-emerald-500/25 text-emerald-300"
                              : "border-white/15 bg-black/60 text-zinc-300 hover:bg-black/80 hover:text-white",
                          )}
                        >
                          <Eye className="h-3.5 w-3.5" />
                        </button>
                      </Tooltip>
                      {file.season !== null && file.episode !== null && (
                        <Badge
                          variant="outline"
                          className="pointer-events-none absolute right-2 top-2 z-10 border-white/15 bg-black/70 text-white backdrop-blur-sm"
                        >
                          S{String(file.season).padStart(2, "0")}E
                          {String(file.episode).padStart(2, "0")}
                        </Badge>
                      )}
                      {(file.resolution || file.has_subtitles) && (
                        <div className="pointer-events-none absolute bottom-2 left-2 z-10 flex items-center gap-1">
                          {file.resolution && (
                            <Badge
                              variant="outline"
                              className="border-white/15 bg-black/70 px-1.5 py-0 text-[10px] text-white backdrop-blur-sm"
                            >
                              {file.resolution}
                            </Badge>
                          )}
                          {file.has_subtitles && (
                            <Badge
                              variant="success"
                              className="bg-black/70 px-1.5 py-0 text-[10px] backdrop-blur-sm"
                            >
                              SRT
                            </Badge>
                          )}
                        </div>
                      )}
                      {durationText && (
                        <Badge
                          variant="outline"
                          className="pointer-events-none absolute bottom-2 right-2 z-10 gap-1 border-white/15 bg-black/70 px-1.5 py-0 font-mono text-[10px] text-white backdrop-blur-sm tabular-nums"
                        >
                          <Clock className="h-2.5 w-2.5" />
                          {durationText}
                        </Badge>
                      )}
                    </div>

                    <div className="flex min-w-0 flex-1 flex-col justify-center gap-1 p-3">
                      <p className="truncate text-sm font-medium" title={cardTitle}>
                        {cardTitle}
                      </p>
                      {showSubtitle && (
                        <span
                          className="truncate text-[11px] text-[hsl(var(--muted-foreground))]"
                          title={file.file_name}
                        >
                          {file.file_name}
                        </span>
                      )}
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      )}

      {/* Active Downloads Section (Table View with Filters) */}
      {resolvedSectionTab === "active" && inProgressTorrents.length > 0 && (
        <div className="space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div>
              <h2 className="text-base font-medium text-[hsl(var(--foreground))]">
                Active Downloads ({inProgressTorrents.length})
              </h2>
              <p className="text-xs text-[hsl(var(--muted-foreground))]">
                Manage active transfers or stream directly while downloading.
              </p>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <Select
                size="sm"
                value={activeStatusFilter}
                onChange={(e) =>
                  setActiveStatusFilter(e.target.value as "all" | "downloading" | "paused")
                }
                className="w-36"
              >
                <option value="all">All Statuses</option>
                <option value="downloading">Downloading</option>
                <option value="paused">Paused</option>
              </Select>
              {mediaType === "tv" && activeTorrentSeasons.length > 0 && (
                <Select
                  size="sm"
                  value={activeSeasonFilter}
                  onChange={(e) => setActiveSeasonFilter(e.target.value)}
                  className="w-36"
                >
                  <option value="all">All Seasons</option>
                  {activeTorrentSeasons.map((s) => (
                    <option key={s} value={String(s)}>
                      Season {s}
                    </option>
                  ))}
                </Select>
              )}
              <div className="relative w-52">
                <Search className="pointer-events-none absolute left-2.5 top-2 h-3.5 w-3.5 text-[hsl(var(--muted-foreground))]" />
                <Input
                  value={activeSearchQuery}
                  onChange={(e) => setActiveSearchQuery(e.target.value)}
                  placeholder="Filter downloads..."
                  className="h-8 pl-8 text-xs"
                />
              </div>
            </div>
          </div>

          <div className="overflow-x-auto rounded-xl border border-[hsl(var(--border))] bg-[hsl(var(--card))]">
            <table className="w-full text-left text-sm">
              <thead className="border-b border-[hsl(var(--border))] bg-[hsl(var(--background))]/50 text-xs text-[hsl(var(--muted-foreground))]">
                <tr>
                  <th className="px-4 py-2.5 font-medium">Episode / File</th>
                  <th className="px-3 py-2.5 font-medium">Quality</th>
                  <th className="px-3 py-2.5 font-medium">Size</th>
                  <th className="px-3 py-2.5 font-medium">Duration</th>
                  <th className="px-3 py-2.5 font-medium w-56">Progress</th>
                  <th className="px-4 py-2.5 text-right font-medium">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[hsl(var(--border))]">
                {filteredInProgressTorrents.length === 0 ? (
                  <tr>
                    <td
                      colSpan={6}
                      className="px-4 py-8 text-center text-xs text-[hsl(var(--muted-foreground))]"
                    >
                      No active downloads match the current filters.
                    </td>
                  </tr>
                ) : (
                  filteredInProgressTorrents.map((t) => {
                    const pct = Math.round(t.progress * 100);
                    const isPaused = isTorrentPaused(t.state);
                    const isStreamingThis = streamSession?.key === `qbt-${t.hash}`;
                    const isStartingThis = startingStreamKey === `qbt-${t.hash}`;
                    const fileTarget = t.content_path || t.save_path;
                    const { season, episode } = parseTorrentSeasonEpisode(t.name);
                    const epBadge =
                      season !== null && episode !== null
                        ? `S${String(season).padStart(2, "0")}E${String(episode).padStart(2, "0")}`
                        : season !== null
                          ? `Season ${season}`
                          : null;
                    return (
                      <tr
                        key={t.hash}
                        className="transition-colors hover:bg-[hsl(var(--background))]/40"
                      >
                        <td className="px-4 py-3">
                          <div className="flex items-center gap-2">
                            {epBadge && (
                              <Badge variant="outline" className="shrink-0 tabular-nums">
                                {epBadge}
                              </Badge>
                            )}
                            <span
                              className="max-w-md truncate text-xs font-medium text-[hsl(var(--foreground))]"
                              title={t.name}
                            >
                              {t.name}
                            </span>
                          </div>
                          <div className="mt-0.5 text-[11px] text-[hsl(var(--muted-foreground))] tabular-nums">
                            {t.num_seeds > 0 ? `${t.num_seeds} seeds` : t.state}
                          </div>
                        </td>
                        <td className="px-3 py-3">
                          {t.resolution ? (
                            <Badge variant="secondary">{t.resolution}</Badge>
                          ) : (
                            <span className="text-xs text-[hsl(var(--muted-foreground))]">—</span>
                          )}
                        </td>
                        <td className="px-3 py-3 text-xs text-[hsl(var(--muted-foreground))] tabular-nums whitespace-nowrap">
                          {t.size > 0 ? formatBytes(t.size) : "—"}
                        </td>
                        <td className="px-3 py-3 text-xs text-[hsl(var(--muted-foreground))] tabular-nums whitespace-nowrap">
                          {t.runtime && t.runtime > 0
                            ? formatDuration(t.runtime)
                            : runtime && runtime > 0
                              ? formatDuration(runtime)
                              : "—"}
                        </td>
                        <td className="px-3 py-3">
                          <div className="space-y-1.5">
                            <div className="flex items-center justify-between text-[11px] tabular-nums">
                              <span className="font-medium text-[hsl(var(--foreground))]">
                                {pct}%
                              </span>
                              <span className="text-[hsl(var(--muted-foreground))]">
                                {!isPaused && t.dlspeed > 0
                                  ? `${formatBytes(t.dlspeed)}/s`
                                  : isPaused
                                    ? "Paused"
                                    : "Stalled"}
                              </span>
                            </div>
                            <div className="h-1.5 w-full overflow-hidden rounded-full bg-white/10">
                              <div
                                className={cn(
                                  "h-full rounded-full transition-all duration-300",
                                  isPaused ? "bg-amber-400" : "bg-sky-400",
                                )}
                                style={{ width: `${Math.min(100, Math.max(0, pct))}%` }}
                              />
                            </div>
                          </div>
                        </td>
                        <td className="px-4 py-3">
                          <div className="flex items-center justify-end gap-1.5">
                            <Tooltip content={isStreamingThis ? "Open Stream Player" : "Stream"} side="top">
                              <Button
                                type="button"
                                size="sm"
                                disabled={isStartingThis}
                                onClick={() => {
                                  if (isStreamingThis && streamStatus?.ready && streamSession) {
                                    openInPlayer(
                                      {
                                        kind: "stream",
                                        url: streamSession.session.stream_url,
                                        filePath: streamStatus.file_path,
                                      },
                                      {
                                        title: streamSession.title,
                                        ...(streamSession.playback ?? {}),
                                      },
                                    ).catch((e) =>
                                      setStreamError(e instanceof Error ? e.message : String(e)),
                                    );
                                  } else {
                                    handleStreamActiveTorrent(t);
                                  }
                                }}
                              >
                                {isStartingThis || (isStreamingThis && !streamStatus?.ready) ? (
                                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                                ) : (
                                  <Radio className="h-3.5 w-3.5" />
                                )}
                                {isStreamingThis && !streamStatus?.ready && streamStatus
                                  ? `${Math.round(streamStatus.progress_pct)}%`
                                  : "Stream"}
                              </Button>
                            </Tooltip>
                            <Button
                              type="button"
                              size="sm"
                              variant="outline"
                              disabled={Boolean(togglingTorrents[t.hash])}
                              onClick={() => handleToggleActiveTorrent(t)}
                            >
                              {togglingTorrents[t.hash] ? (
                                <>
                                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                                  {togglingTorrents[t.hash] === "resuming"
                                    ? "Resuming..."
                                    : "Pausing..."}
                                </>
                              ) : isPaused ? (
                                <>
                                  <Download className="h-3.5 w-3.5" />
                                  Resume
                                </>
                              ) : (
                                <>
                                  <Pause className="h-3.5 w-3.5" />
                                  Pause
                                </>
                              )}
                            </Button>
                            {mediaType === "movie" && fileTarget && (
                              <Tooltip content="Subtitles" side="top">
                                <Button
                                  type="button"
                                  size="sm"
                                  variant="outline"
                                  onClick={() => {
                                    setSubtitleTarget({
                                      filePath: fileTarget,
                                      label: title,
                                    });
                                    setShowSubtitlesPicker(true);
                                    userPickedTabRef.current = true;
                                    setActiveSectionTab("subtitles");
                                  }}
                                >
                                  <Subtitles className="h-3.5 w-3.5" />
                                </Button>
                              </Tooltip>
                            )}
                            {fileTarget && (
                              <Tooltip content="Show in Explorer" side="top">
                                <Button
                                  type="button"
                                  size="sm"
                                  variant="outline"
                                  onClick={() => api.openInExplorer(fileTarget)}
                                >
                                  <FolderOpen className="h-3.5 w-3.5" />
                                </Button>
                              </Tooltip>
                            )}
                            <Tooltip content="Delete Download" side="top">
                              <Button
                                type="button"
                                size="sm"
                                variant="outline"
                                className="text-red-400 hover:border-red-500/40 hover:bg-red-500/10 hover:text-red-300"
                                onClick={() => setDeleteTorrentTarget(t)}
                              >
                                <Trash2 className="h-3.5 w-3.5" />
                              </Button>
                            </Tooltip>
                          </div>
                        </td>
                      </tr>
                    );
                  })
                )}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* Unified Download Options Section */}
      {resolvedSectionTab === "downloads" && !shouldFetchTorrents && (
        <div className="flex flex-col items-center justify-center rounded-xl border border-dashed border-[hsl(var(--border))] bg-[hsl(var(--card))]/30 py-12 text-center">
          <p className="text-xs text-[hsl(var(--muted-foreground))]">
            This title is already in your library. Search indexers for additional download options?
          </p>
          <Button
            type="button"
            size="sm"
            variant="outline"
            className="mt-3 gap-2"
            onClick={() => setShowDownloadOptions(true)}
          >
            <Search className="h-3.5 w-3.5" />
            Search for Download Options
          </Button>
        </div>
      )}
      {resolvedSectionTab === "downloads" && shouldFetchTorrents && (
        <div
          ref={downloadSectionRef}
          className="space-y-4"
        >
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[hsl(var(--border))] pb-4">
            {/* Left: Search */}
            <form
              onSubmit={(e) => {
                e.preventDefault();
                setSubmittedTorrentQuery(customTorrentQuery.trim());
              }}
              className="flex items-center gap-1.5"
            >
              <div className="relative w-56">
                <Search className="pointer-events-none absolute left-2.5 top-2 h-3.5 w-3.5 text-[hsl(var(--muted-foreground))]" />
                <Input
                  value={customTorrentQuery}
                  onChange={(e) => setCustomTorrentQuery(e.target.value)}
                  placeholder={`Search "${title}"...`}
                  className={cn(
                    "h-8 text-xs",
                    customTorrentQuery ? "pl-8 pr-7" : "pl-8",
                  )}
                />
                {customTorrentQuery && (
                  <button
                    type="button"
                    onClick={() => {
                      setCustomTorrentQuery("");
                      setSubmittedTorrentQuery("");
                    }}
                    className="absolute right-1.5 top-1.5 rounded p-0.5 text-[hsl(var(--muted-foreground))] hover:bg-[hsl(var(--accent))] hover:text-[hsl(var(--foreground))] cursor-pointer"
                    aria-label="Clear custom search"
                  >
                    <X className="h-3.5 w-3.5" />
                  </button>
                )}
              </div>
              <Button type="submit" size="sm" variant="secondary" className="h-8">
                Search
              </Button>
            </form>

            {/* Right: Filters, view toggle, refresh */}
            <div className="flex flex-wrap items-center gap-2">
              {(!loadingTorrents || targetSeasonNum !== null) && (options.length > 0 || mediaType === "tv") && (
                <>
                  <Select
                    size="sm"
                    value={downloadSortBy}
                    onChange={(e) =>
                      setDownloadSortBy(e.target.value as DownloadSortOption)
                    }
                    className="w-48"
                  >
                    {DOWNLOAD_SORT_OPTIONS.map((o) => (
                      <option key={o.value} value={o.value}>
                        Sort: {o.label}
                      </option>
                    ))}
                  </Select>

                  <Select
                    size="sm"
                    value={selectedProvider}
                    onChange={(e) => setSelectedProvider(e.target.value)}
                    className="w-44"
                    icons={{
                      all: <Layers className="h-3.5 w-3.5 text-[hsl(var(--muted-foreground))]" />,
                    }}
                  >
                    <option value="all">
                      All Providers ({providerCounts.all ?? 0})
                    </option>
                    {availableProviders.map((p) => (
                      <option key={p} value={p}>
                        {providerLabel(p)} ({providerCounts[p] ?? 0})
                      </option>
                    ))}
                  </Select>

                  {(qualityCounts.length > 0 || selectedQuality !== "all") && (
                    <Select
                      size="sm"
                      value={selectedQuality}
                      onChange={(e) => setSelectedQuality(e.target.value)}
                      className="w-36"
                    >
                      <option value="all">All Qualities</option>
                      {qualitySelectOptions.map(({ value, count }) => (
                        <option key={value} value={value}>
                          {value} ({count})
                        </option>
                      ))}
                    </Select>
                  )}

                  {mediaType === "tv" && torrentSeasons.length > 0 && (
                    <Select
                      size="sm"
                      value={torrentSeasonFilter}
                      onChange={(e) => {
                        setTorrentSeasonFilter(e.target.value);
                        setTorrentEpisodeFilter("all");
                      }}
                      className="w-36"
                    >
                      <option value="all">All Seasons ({options.length})</option>
                      {torrentSeasons.map((s) => (
                        <option key={s} value={String(s)}>
                          Season {s} ({seasonTorrentCounts.get(s) ?? 0})
                        </option>
                      ))}
                    </Select>
                  )}

                  {mediaType === "tv" && (torrentEpisodes.length > 0 || hasSeasonPacks) && (
                    <Select
                      size="sm"
                      value={torrentEpisodeFilter}
                      onChange={(e) => {
                        setTorrentEpisodeFilter(e.target.value);
                      }}
                      className="w-40"
                    >
                      <option value="all">All Episodes</option>
                      {hasSeasonPacks && (
                        <option value="pack">Season Packs</option>
                      )}
                      {torrentEpisodes.map((ep) => (
                        <option key={ep} value={String(ep)}>
                          Episode {String(ep).padStart(2, "0")} ({episodeTorrentCounts.get(ep) ?? 0})
                        </option>
                      ))}
                    </Select>
                  )}

                  {hasActiveTorrentFilters && (
                    <Button
                      type="button"
                      size="sm"
                      variant="ghost"
                      onClick={() => {
                        setSelectedProvider("all");
                        setSelectedQuality("all");
                        setTorrentSeasonFilter("all");
                        setTorrentEpisodeFilter("all");
                      }}
                    >
                      Reset
                    </Button>
                  )}
                </>
              )}

              <Tooltip content="Refresh Sources" side="bottom">
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  className="h-8 w-8 p-0"
                  onClick={() => refetchTorrents()}
                  disabled={loadingTorrents}
                  aria-label="Refresh Sources"
                >
                  {loadingTorrents ? (
                    <Loader2 className="h-3.5 w-3.5 animate-spin" />
                  ) : (
                    <RefreshCw className="h-3.5 w-3.5" />
                  )}
                </Button>
              </Tooltip>
            </div>
          </div>

          {streamError && (
            <div className="mt-4 flex items-center justify-between gap-3 rounded-xl border border-red-500/30 bg-red-500/10 px-4 py-3 text-xs text-red-300">
              <span>{streamError}</span>
              <Button
                type="button"
                size="sm"
                variant="ghost"
                onClick={() => setStreamError(null)}
              >
                Dismiss
              </Button>
            </div>
          )}

          <div className="mt-4">
            {loadingTorrents ? (
              <div className="flex items-center justify-center gap-2 py-12 text-sm text-[hsl(var(--muted-foreground))]">
                <Loader2 className="h-4 w-4 animate-spin text-[hsl(var(--primary))]" />
                Searching YTS, EZTV, and qBittorrent plugins...
              </div>
            ) : torrentError ? (
              <div className="rounded-xl border border-red-500/30 bg-red-500/10 p-4 text-sm text-red-300">
                Failed to search torrents:{" "}
                {torrentErrorObj instanceof Error
                  ? torrentErrorObj.message
                  : String(torrentErrorObj)}
              </div>
            ) : filteredOptions.length === 0 ? (
              <div className="space-y-3 rounded-xl border border-[hsl(var(--border))] bg-[hsl(var(--background))]/40 p-8 text-center">
                <div>
                  <p className="text-sm font-medium text-[hsl(var(--foreground))]">
                    {hasActiveTorrentFilters && options.length > 0
                      ? "No torrents match the selected filters"
                      : "No torrent downloads found yet"}
                  </p>
                  <p className="mt-1 text-xs text-[hsl(var(--muted-foreground))]">
                    {hasActiveTorrentFilters && options.length > 0
                      ? "Switch back to All Seasons / All Episodes or reset filters to see available releases."
                      : "Use Notify Me above and Watchflow will notify you as soon as a release becomes available."}
                  </p>
                </div>
                {hasActiveTorrentFilters && options.length > 0 && (
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    onClick={() => {
                      setSelectedProvider("all");
                      setSelectedQuality("all");
                      setTorrentSeasonFilter("all");
                      setTorrentEpisodeFilter("all");
                    }}
                  >
                    Show All Torrents ({options.length})
                  </Button>
                )}
              </div>
            ) : (
              <div className="space-y-2">
                {filteredOptions.map((opt, idx) => {
                  const isSelected =
                    selectedOption?.magnet === opt.magnet &&
                    selectedOption?.title === opt.title;
                  const matchedTorrent = opt.hash
                    ? qbtTorrents.find(
                        (t) => t.hash.toLowerCase() === opt.hash.toLowerCase(),
                      )
                    : undefined;
                  const matchedPaused = matchedTorrent
                    ? ["pauseddl", "pausedup", "stoppeddl", "stoppedup"].includes(
                        matchedTorrent.state.toLowerCase(),
                      )
                    : false;
                  const rowKey = `${opt.source}-${opt.hash ?? idx}-${opt.title}`;
                  return (
                    <div
                      key={rowKey}
                      onClick={() => {
                        if (matchedTorrent) return;
                        setSelectedOption(opt);
                        setAddError(null);
                      }}
                      className={cn(
                        "flex flex-wrap items-center justify-between gap-3 rounded-xl border p-3.5 transition",
                        !matchedTorrent && "cursor-pointer",
                        matchedTorrent
                          ? "border-sky-500/40 bg-sky-500/[0.06]"
                          : isSelected
                            ? "border-emerald-500/50 bg-emerald-500/10"
                            : "border-[hsl(var(--border))] bg-[hsl(var(--background))]/40 hover:border-white/20 hover:bg-white/[0.04]",
                      )}
                    >
                      <div className="min-w-0 flex-1 space-y-1">
                        <div className="flex flex-wrap items-center gap-2">
                          <span
                            className={cn(
                              "rounded border px-1.5 py-0.5 text-[10px] font-semibold",
                              providerBadge(opt.source),
                            )}
                          >
                            {providerLabel(opt.source)}
                          </span>
                          {opt.quality && (
                            <Badge variant="secondary">{opt.quality}</Badge>
                          )}
                          {opt.torrent_type && (
                            <span className="text-xs text-[hsl(var(--muted-foreground))]">
                              {opt.torrent_type}
                            </span>
                          )}
                          {opt.season != null && (
                            <Badge variant="secondary">
                              S{String(opt.season).padStart(2, "0")}
                              {opt.episode != null
                                ? `E${String(opt.episode).padStart(2, "0")}`
                                : " Complete"}
                            </Badge>
                          )}
                          {matchedTorrent && (
                            <span className="rounded border border-sky-500/40 bg-sky-500/15 px-1.5 py-0.5 font-mono text-[10px] font-semibold text-sky-300">
                              {matchedTorrent.progress >= 1
                                ? "Downloaded"
                                : matchedPaused
                                  ? `Paused ${Math.round(matchedTorrent.progress * 100)}%`
                                  : `Downloading ${Math.round(matchedTorrent.progress * 100)}%`}
                            </span>
                          )}
                        </div>
                        <div
                          className="truncate text-sm font-medium text-[hsl(var(--foreground))]"
                          title={getOptionDisplayName(opt)}
                        >
                          {getOptionDisplayName(opt)}
                        </div>
                      </div>

                      <div className="flex items-center gap-4 text-xs text-[hsl(var(--muted-foreground))]">
                        {opt.size && (
                          <span className="inline-flex items-center gap-1">
                            <HardDrive className="h-3.5 w-3.5" />
                            {opt.size}
                          </span>
                        )}
                        <span className="inline-flex items-center gap-1 text-emerald-300">
                          <Users className="h-3.5 w-3.5" />
                          {opt.seeds}
                        </span>
                        <Button
                          type="button"
                          size="sm"
                          variant="outline"
                          disabled={startingStreamKey === rowKey}
                          onClick={(e) => {
                            e.stopPropagation();
                            if (matchedTorrent) {
                              handleStreamActiveTorrent(matchedTorrent);
                            } else {
                              handleStreamOption(opt, rowKey);
                            }
                          }}
                        >
                          {startingStreamKey === rowKey ||
                          streamSession?.key === rowKey ||
                          (matchedTorrent &&
                            streamSession?.key === `qbt-${matchedTorrent.hash}`) ? (
                            <>
                              <Loader2 className="h-3.5 w-3.5 animate-spin" />
                              {streamLaunchedRef.current ===
                              streamSession?.session.hash
                                ? "Streaming"
                                : "Buffering"}
                            </>
                          ) : (
                            <>
                              <Play className="h-3.5 w-3.5" /> Stream
                            </>
                          )}
                        </Button>
                        {matchedTorrent ? (
                          matchedTorrent.progress < 1 ? (
                            <Button
                              type="button"
                              size="sm"
                              variant="secondary"
                              disabled={Boolean(togglingTorrents[matchedTorrent.hash])}
                              onClick={(e) => {
                                e.stopPropagation();
                                handleToggleActiveTorrent(matchedTorrent);
                              }}
                            >
                              {togglingTorrents[matchedTorrent.hash] ? (
                                <>
                                  <Loader2 className="h-3.5 w-3.5 animate-spin" />{" "}
                                  {togglingTorrents[matchedTorrent.hash] === "resuming"
                                    ? "Resuming..."
                                    : "Pausing..."}
                                </>
                              ) : matchedPaused ? (
                                <>
                                  <Download className="h-3.5 w-3.5" /> Resume
                                </>
                              ) : (
                                <>
                                  <Pause className="h-3.5 w-3.5" /> Pause
                                </>
                              )}
                            </Button>
                          ) : (
                            <Button type="button" size="sm" variant="secondary" disabled>
                              <Check className="h-3.5 w-3.5" /> Downloaded
                            </Button>
                          )
                        ) : (
                          <Button
                            type="button"
                            size="sm"
                            variant="outline"
                            onClick={(e) => {
                              e.stopPropagation();
                              setSelectedOption(opt);
                              setAddError(null);
                            }}
                          >
                            <Download className="h-3.5 w-3.5" /> Download
                          </Button>
                        )}
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        </div>
      )}

      {resolvedSectionTab === "subtitles" && activeSubFilePath && (
        <div
          ref={subtitleSectionRef}
          className="space-y-4"
        >
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div>
              <h2 className="text-base font-medium text-[hsl(var(--foreground))]">
                Subtitles{subtitleTarget ? ` · ${subtitleTarget.label}` : ""}
              </h2>
              <p className="text-xs text-[hsl(var(--muted-foreground))]">
                Powered by SubDL. Languages are configured in Settings.
              </p>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <SegmentedTabs
                ariaLabel="Subtitle Languages"
                value={subActiveLangTab}
                onChange={(val) => setSubActiveLangTab(val)}
                items={subtitleLanguageTabs}
              />
              <Button
                type="button"
                variant={hasSubSearchResults ? "outline" : "default"}
                size="sm"
                onClick={() => {
                  if (!subSearchTriggered) {
                    subForceRefreshRef.current = hasSubSearchResults;
                    setSubSearchTriggered(true);
                  } else {
                    subForceRefreshRef.current = true;
                    refetchSubtitles();
                  }
                }}
                disabled={loadingSubtitles}
              >
                {loadingSubtitles ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                ) : hasSubSearchResults ? (
                  <RefreshCw className="h-3.5 w-3.5" />
                ) : (
                  <Search className="h-3.5 w-3.5" />
                )}
                {hasSubSearchResults ? "Refresh SubDL" : "Search SubDL"}
              </Button>
            </div>
          </div>

          {/* Local subtitles already next to this file */}
          <div className="space-y-2">
            <h3 className="text-xs font-medium text-[hsl(var(--muted-foreground))]">
              Local Subtitles
            </h3>
            {Object.keys(downloadedSubtitles).length === 0 ? (
              <div className="rounded-xl border border-[hsl(var(--border))] bg-[hsl(var(--background))]/40 px-4 py-3 text-xs text-[hsl(var(--muted-foreground))]">
                No local subtitle files found next to this video.
              </div>
            ) : (
              <div className="space-y-2">
                {Object.entries(downloadedSubtitles).map(([lang, filePath]) => (
                  <div
                    key={`${lang}-${filePath}`}
                    className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-sky-500/30 bg-sky-500/[0.06] px-3.5 py-2.5"
                  >
                    <div className="min-w-0 flex-1 space-y-0.5">
                      <div className="flex items-center gap-2">
                        <Badge variant="secondary" className="capitalize">{lang}</Badge>
                        <Badge variant="outline" className="border-sky-500/40 bg-sky-500/15 text-sky-300">
                          Local
                        </Badge>
                      </div>
                      <div className="truncate font-mono text-xs text-[hsl(var(--foreground))]" title={filePath}>
                        {filePath.split(/[/\\]/).pop()}
                      </div>
                    </div>
                    <Button
                      type="button"
                      size="sm"
                      variant="outline"
                      onClick={() => api.openInExplorer(filePath)}
                    >
                      <FolderOpen className="h-3.5 w-3.5" />
                      Show in Folder
                    </Button>
                  </div>
                ))}
              </div>
            )}
          </div>

          <div className="mt-4 space-y-2">
            <h3 className="text-xs font-medium text-[hsl(var(--muted-foreground))]">
              Online Search (SubDL)
            </h3>
            {!hasSubSearchResults ? (
              <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-dashed border-[hsl(var(--border))] bg-[hsl(var(--background))]/40 p-5">
                <p className="text-xs text-[hsl(var(--muted-foreground))]">
                  Click <strong>Search SubDL</strong> to check for new subtitles online.
                </p>
                <Button
                  type="button"
                  size="sm"
                  onClick={() => setSubSearchTriggered(true)}
                >
                  <Search className="h-3.5 w-3.5" />
                  Search SubDL
                </Button>
              </div>
            ) : loadingSubtitles ? (
              <div className="flex items-center justify-center gap-2 py-8 text-sm text-[hsl(var(--muted-foreground))]">
                <Loader2 className="h-4 w-4 animate-spin text-[hsl(var(--primary))]" />
                Searching SubDL...
              </div>
            ) : subtitleError ? (
              <div className="rounded-xl border border-red-500/30 bg-red-500/10 p-4 text-sm text-red-300">
                {subtitleErrorObj instanceof Error
                  ? subtitleErrorObj.message
                  : String(subtitleErrorObj)}
              </div>
            ) : filteredSubtitles.length === 0 ? (
              <div className="rounded-xl border border-[hsl(var(--border))] bg-[hsl(var(--background))]/40 p-6 text-center text-xs text-[hsl(var(--muted-foreground))]">
                No subtitles found for{" "}
                {subActiveLangTab === "all"
                  ? configuredSubLanguages.join(" / ")
                  : subActiveLangTab}
                .
              </div>
            ) : (
              <div className="space-y-2">
                {filteredSubtitles.map((sub: SubtitleOption, idx: number) => {
                  const downloadedPath =
                    savedSubPaths[sub.id] ??
                    downloadedSubtitles[sub.language.toLowerCase()] ??
                    null;
                  const isDownloaded = Boolean(downloadedPath);
                  return (
                  <div
                    key={sub.id}
                    className={cn(
                      "flex flex-wrap items-center justify-between gap-3 rounded-xl border p-3 transition",
                      isDownloaded
                        ? "border-sky-500/35 bg-sky-500/[0.06]"
                        : idx === 0
                          ? "border-emerald-500/35 bg-emerald-500/[0.06]"
                          : "border-[hsl(var(--border))] bg-[hsl(var(--background))]/40",
                    )}
                  >
                    <div className="min-w-0 flex-1 space-y-1">
                      <div className="flex flex-wrap items-center gap-2">
                        <Badge variant="secondary">{sub.language}</Badge>
                        {isDownloaded && (
                          <Badge variant="outline" className="border-sky-500/40 bg-sky-500/15 text-sky-300">
                            Downloaded
                          </Badge>
                        )}
                        {idx === 0 && !isDownloaded && (
                          <Badge variant="success">Best Match</Badge>
                        )}
                        {sub.is_hi && (
                          <Badge variant="outline">HI</Badge>
                        )}
                      </div>
                      <div className="truncate text-sm font-medium text-[hsl(var(--foreground))]">
                        {sub.release_name}
                      </div>
                    </div>

                    {isDownloaded && downloadedPath ? (
                      <Button
                        type="button"
                        size="sm"
                        variant="outline"
                        onClick={() => api.openInExplorer(downloadedPath)}
                      >
                        <FolderOpen className="h-3.5 w-3.5" />
                        Show in Folder
                      </Button>
                    ) : (
                    <Button
                      type="button"
                      size="sm"
                      variant={idx === 0 ? "default" : "outline"}
                      disabled={downloadingSubId !== null}
                      onClick={async () => {
                        setDownloadingSubId(sub.id);
                        try {
                          const saved = await api.downloadSubtitle({
                            mediaId: item?.id ?? null,
                            filePath: activeSubFilePath,
                            downloadUrl: sub.download_url,
                            language: sub.language,
                            season: subtitleTarget?.season ?? null,
                            episode: subtitleTarget?.episode ?? null,
                          });
                          setSavedSubPaths((prev) => ({ ...prev, [sub.id]: saved }));
                          await Promise.all([refresh(), refetchDownloadedSubtitles()]);
                          showToast(`Saved subtitle: ${saved.split(/[\\/]/).pop()}`);
                        } catch (err) {
                          showToast(err instanceof Error ? err.message : String(err));
                        } finally {
                          setDownloadingSubId(null);
                        }
                      }}
                    >
                      {downloadingSubId === sub.id ? (
                        <Loader2 className="h-3.5 w-3.5 animate-spin" />
                      ) : (
                        <Download className="h-3.5 w-3.5" />
                      )}
                      Download
                    </Button>
                    )}
                  </div>
                  );
                })}
              </div>
            )}
          </div>
        </div>
      )}

      {item && (
        <>
          <FixMatchDialog
            open={fixMatchOpen}
            onOpenChange={setFixMatchOpen}
            mediaId={item.id}
            initialTitle={item.title}
            initialType={item.media_type}
            initialYear={item.year}
            onMatched={refresh}
          />
          <ChangePosterDialog
            item={item}
            open={changePosterOpen}
            onOpenChange={setChangePosterOpen}
            onUpdated={refresh}
          />
        </>
      )}

      <DeleteConfirmDialog
        open={Boolean(deleteTorrentTarget)}
        busy={deletingTorrent}
        title="Remove Download"
        description={`Choose what to remove for ${deleteTorrentTarget?.name ?? "this download"}.`}
        keepFilesLabel="Remove from Downloads Only (Keep Files)"
        deleteFilesLabel="Delete Torrent & Files from Disk"
        onOpenChange={(o) => !o && setDeleteTorrentTarget(null)}
        onKeepFiles={async () => {
          if (!deleteTorrentTarget) return;
          setDeletingTorrent(true);
          try {
            await api.qbtDeleteTorrents([deleteTorrentTarget.hash], false);
            if (streamSession?.session.hash === deleteTorrentTarget.hash.toLowerCase()) {
              setStreamSession(null);
              setStreamStatus(null);
            }
            setDeleteTorrentTarget(null);
            queryClient.invalidateQueries({ queryKey: ["qbt-torrents"] });
            showToast("Removed from Downloads (files kept)");
          } catch (err) {
            showToast(err instanceof Error ? err.message : String(err));
          } finally {
            setDeletingTorrent(false);
          }
        }}
        onDeleteFiles={async () => {
          if (!deleteTorrentTarget) return;
          setDeletingTorrent(true);
          try {
            await api.qbtDeleteTorrents([deleteTorrentTarget.hash], true);
            if (streamSession?.session.hash === deleteTorrentTarget.hash.toLowerCase()) {
              setStreamSession(null);
              setStreamStatus(null);
            }
            setDeleteTorrentTarget(null);
            queryClient.invalidateQueries({ queryKey: ["qbt-torrents"] });
            showToast("Deleted torrent and downloaded files");
          } catch (err) {
            showToast(err instanceof Error ? err.message : String(err));
          } finally {
            setDeletingTorrent(false);
          }
        }}
      />

      <DeleteConfirmDialog
        open={deleteLibraryOpen}
        busy={deletingLibrary}
        title={`Remove "${title}"`}
        description="Choose whether to remove this title from your Watchflow library only or also delete its files from disk."
        keepFilesLabel="Remove from Library Only (Keep Files)"
        deleteFilesLabel="Delete Files from Disk & Library"
        onOpenChange={setDeleteLibraryOpen}
        onKeepFiles={async () => {
          if (!item) return;
          setDeletingLibrary(true);
          try {
            await api.removeMediaItems([item.id], true);
            await queryClient.invalidateQueries({ queryKey: ["media-list"] });
            await queryClient.invalidateQueries({ queryKey: ["filter-options"] });
            setDeleteLibraryOpen(false);
            onBack();
          } catch (err) {
            showToast(err instanceof Error ? err.message : String(err));
          } finally {
            setDeletingLibrary(false);
          }
        }}
        onDeleteFiles={async () => {
          if (!item) return;
          setDeletingLibrary(true);
          try {
            if (matchingTorrents.length > 0) {
              await api.qbtDeleteTorrents(
                matchingTorrents.map((t) => t.hash),
                true,
              );
            }
            await api.removeMediaItems([item.id], false);
            await queryClient.invalidateQueries({ queryKey: ["media-list"] });
            await queryClient.invalidateQueries({ queryKey: ["filter-options"] });
            await queryClient.invalidateQueries({ queryKey: ["qbt-torrents"] });
            setDeleteLibraryOpen(false);
            onBack();
          } catch (err) {
            showToast(err instanceof Error ? err.message : String(err));
          } finally {
            setDeletingLibrary(false);
          }
        }}
      />

      <AddDownloadDialog
        open={Boolean(selectedOption)}
        onClose={() => setSelectedOption(null)}
        title={
          selectedOption
            ? getOptionDisplayName(selectedOption, optionPreview?.name)
            : ""
        }
        metaLine={
          selectedOption
            ? [
                providerLabel(selectedOption.source),
                selectedOption.quality,
                selectedOption.torrent_type,
                optionPreview?.total_size
                  ? formatBytes(optionPreview.total_size)
                  : selectedOption.size,
                `${selectedOption.seeds} seeds`,
              ]
                .filter(Boolean)
                .join(" · ")
            : null
        }
        preview={optionPreview}
        previewLoading={optionPreviewLoading}
        isMagnet={!selectedOption?.torrent_url}
        selectedFileIndices={selectedFileIndices}
        onSelectedFileIndicesChange={setSelectedFileIndices}
        folders={folders}
        savePath={savePath}
        onSavePathChange={setSavePath}
        onBrowseFolder={handleBrowseFolder}
        error={addError}
        onStartDownload={() => handleAddTorrent(false)}
        onAddPaused={() => handleAddTorrent(true)}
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
