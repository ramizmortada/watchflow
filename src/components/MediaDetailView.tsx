import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { open as openDialog } from "@tauri-apps/plugin-dialog";
import {
  Bell,
  BellRing,
  CalendarClock,
  Check,
  CheckCircle2,
  CheckSquare,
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
  LayoutList,
  ListPlus,
  Loader2,
  Pause,
  PenSquare,
  Play,
  Radio,
  RefreshCw,
  RotateCcw,
  Search,
  Square,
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
import {
  useStreamSession,
  withStreamTimeout,
} from "@/lib/useStreamSession";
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
  Screenshot,
  SubtitleOption,
  Tier,
  TmdbTvEpisode,
  TorrentItem,
  TorrentMetadataPreview,
  TrackStatus,
  UnifiedTorrentOption,
} from "@/types";
import { TIER_CONFIG } from "@/lib/tiers";
import { PlannedPriorityMenu, StatusMenu, TierMenu } from "@/components/ui/tier-badge";
import { EntryComposerDialog } from "@/components/EntryComposerDialog";
import { AddToListDialog } from "@/components/AddToListDialog";
import { MediaLogsSection } from "@/components/MediaLogsSection";
import { FileContextMenu } from "@/components/FileContextMenu";
import { PlayableCard } from "@/components/PlayableCard";
import { MediaDetailSkeleton } from "@/components/ui/skeleton";
import { Badge } from "@/components/ui/badge";
import { CardBadge, CardProgressBar } from "@/components/ui/card-badge";
import { Button } from "@/components/ui/button";
import { DeleteConfirmDialog } from "@/components/DeleteConfirmDialog";
import { FixMatchDialog } from "@/components/FixMatchDialog";
import { ChangePosterDialog } from "@/components/ChangePosterDialog";
import { AddDownloadDialog } from "@/components/AddDownloadDialog";
import { Input } from "@/components/ui/input";
import { SegmentedTabs } from "@/components/ui/segmented-tabs";
import { Select } from "@/components/ui/select";
import { showAppToast, Toast, useToast } from "@/components/ui/toast";
import { Tooltip } from "@/components/ui/tooltip";
import { cn, formatBytes, formatDuration, isTorrentPaused, resumeLabel } from "@/lib/utils";

type DownloadSortOption =
  | "seeds_desc"
  | "seeds_asc"
  | "size_desc"
  | "size_asc"
  | "quality_desc"
  | "quality_asc";

type TitleSectionTab =
  | "episodes"
  | "active"
  | "downloads"
  | "subtitles"
  | "screenshots"
  | "logs"
  | "lists";

/** Playback position of a screenshot card (`H:MM:SS` or `MM:SS`). */
function formatScreenshotPosition(ms: number): string {
  const total = Math.max(0, Math.floor((Number.isFinite(ms) ? ms : 0) / 1000));
  const hours = Math.floor(total / 3600);
  const minutes = Math.floor((total % 3600) / 60);
  const seconds = total % 60;
  const mm = hours > 0 ? String(minutes).padStart(2, "0") : String(minutes);
  const ss = String(seconds).padStart(2, "0");
  return hours > 0 ? `${hours}:${mm}:${ss}` : `${mm}:${ss}`;
}

/** Short local date + time label for a captured screenshot. */
function formatScreenshotDate(createdAt: string): string {
  const date = new Date(createdAt);
  if (Number.isNaN(date.getTime())) return "";
  return date.toLocaleString(undefined, {
    month: "short",
    day: "numeric",
    year: "numeric",
    hour: "numeric",
    minute: "2-digit",
  });
}

/** Normalizes a local path for "same video" checks (Windows, either slash). */
function sameLocalPath(a: string | null | undefined, b: string | null | undefined): boolean {
  if (!a || !b) return false;
  const norm = (value: string) =>
    value.trim().replace(/\//g, "\\").replace(/\\+$/, "").toLowerCase();
  return norm(a) === norm(b);
}

/** How the title page's screenshot grid is ordered (D7). */
type ScreenshotSort = "taken" | "position";

/** Sorted copy of a title's screenshots: newest capture first, or by video time. */
function sortScreenshots(shots: readonly Screenshot[], sort: ScreenshotSort): Screenshot[] {
  const copy = [...shots];
  if (sort === "position") {
    copy.sort(
      (a, b) =>
        a.positionMs - b.positionMs ||
        b.createdAt.localeCompare(a.createdAt) ||
        b.id - a.id,
    );
  } else {
    copy.sort((a, b) => b.createdAt.localeCompare(a.createdAt) || b.id - a.id);
  }
  return copy;
}

/**
 * Right-click menu for a screenshot card / preview (D7/D8). Replaces the
 * browser menu with "Open in location" (reveal the PNG in Explorer), "Open in
 * player at <time>" when the video and timestamp are known, and "Delete" for
 * the screenshot (or every selected screenshot when multi-selecting).
 */
function ScreenshotContextMenu({
  x,
  y,
  onPlayAt,
  playAtLabel,
  onOpenLocation,
  onDelete,
  deleteLabel,
  onClose,
}: {
  x: number;
  y: number;
  onPlayAt?: (() => void) | null;
  playAtLabel?: string | null;
  onOpenLocation: () => void;
  onDelete?: (() => void) | null;
  deleteLabel?: string | null;
  onClose: () => void;
}) {
  const menuRef = useRef<HTMLDivElement>(null);
  const [pos, setPos] = useState({ left: x, top: y });

  useLayoutEffect(() => {
    const el = menuRef.current;
    if (!el) return;
    const rect = el.getBoundingClientRect();
    const margin = 12;
    const maxW = window.innerWidth - margin;
    const maxH = window.innerHeight - margin;
    let left = x;
    let top = y;
    if (left + rect.width > maxW) left = Math.max(margin, maxW - rect.width);
    if (top + rect.height > maxH) top = Math.max(margin, maxH - rect.height);
    setPos({ left, top });
  }, [x, y]);

  const closeRef = useRef(onClose);
  closeRef.current = onClose;
  useEffect(() => {
    const close = () => closeRef.current();
    window.addEventListener("click", close);
    window.addEventListener("contextmenu", close);
    window.addEventListener("blur", close);
    window.addEventListener("resize", close);
    window.addEventListener("scroll", close, true);
    return () => {
      window.removeEventListener("click", close);
      window.removeEventListener("contextmenu", close);
      window.removeEventListener("blur", close);
      window.removeEventListener("resize", close);
      window.removeEventListener("scroll", close, true);
    };
  }, []);

  return (
    <div
      ref={menuRef}
      style={{ left: pos.left, top: pos.top }}
      onClick={(event) => event.stopPropagation()}
      onContextMenu={(event) => event.preventDefault()}
      className="fixed z-[120] min-w-[11rem] rounded-xl border border-[hsl(var(--border))] bg-[hsl(var(--card))] p-1.5 shadow-[0_18px_48px_rgba(0,0,0,0.65)]"
    >
      {onPlayAt && playAtLabel && (
        <>
          <button
            type="button"
            onClick={() => {
              onPlayAt();
              onClose();
            }}
            className="flex w-full cursor-pointer items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-xs font-medium text-[hsl(var(--foreground))] transition-colors hover:bg-white/[0.06] focus-visible:outline-none"
          >
            <Play className="h-3.5 w-3.5 text-[hsl(var(--muted-foreground))]" strokeWidth={1.75} />
            {playAtLabel}
          </button>
          <div className="mx-1.5 my-1 h-px bg-[hsl(var(--border))]" />
        </>
      )}
      <button
        type="button"
        onClick={() => {
          onOpenLocation();
          onClose();
        }}
        className="flex w-full cursor-pointer items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-xs font-medium text-[hsl(var(--foreground))] transition-colors hover:bg-white/[0.06] focus-visible:outline-none"
      >
        <FolderOpen className="h-3.5 w-3.5 text-[hsl(var(--muted-foreground))]" strokeWidth={1.75} />
        Open in location
      </button>
      {onDelete && deleteLabel && (
        <>
          <div className="mx-1.5 my-1 h-px bg-[hsl(var(--border))]" />
          <button
            type="button"
            onClick={() => {
              onDelete();
              onClose();
            }}
            className="flex w-full cursor-pointer items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-xs font-medium text-red-300 transition-colors hover:bg-red-500/10 focus-visible:outline-none"
          >
            <Trash2 className="h-3.5 w-3.5" strokeWidth={1.75} />
            {deleteLabel}
          </button>
        </>
      )}
    </div>
  );
}

const DOWNLOAD_OPTIONS_PREFS_KEY = "watchflow_download_options_prefs";

const TITLE_TAB_STORAGE_PREFIX = "watchflow_title_tab_v1:";

const TITLE_SECTION_TABS: readonly TitleSectionTab[] = [
  "episodes",
  "active",
  "downloads",
  "subtitles",
  "screenshots",
  "logs",
  "lists",
];

/** Last section tab the user opened on a title (remembered per media id). */
function loadRememberedTitleTab(mediaId: number | null): TitleSectionTab | null {
  if (mediaId === null) return null;
  try {
    const raw = localStorage.getItem(`${TITLE_TAB_STORAGE_PREFIX}${mediaId}`);
    return raw && (TITLE_SECTION_TABS as readonly string[]).includes(raw)
      ? (raw as TitleSectionTab)
      : null;
  } catch {
    return null;
  }
}

function saveRememberedTitleTab(mediaId: number | null, tab: TitleSectionTab): void {
  if (mediaId === null) return;
  try {
    localStorage.setItem(`${TITLE_TAB_STORAGE_PREFIX}${mediaId}`, tab);
  } catch {
    // ignore storage failures (private mode, quota)
  }
}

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

/**
 * Mirrors the backend `canonical_url` so a direct option row can be matched to
 * its active download even when the link came from another Akwam mirror or
 * carries different tracking params.
 */
function canonicalDirectUrl(raw: string): string {
  const trimmed = raw.trim();
  try {
    const u = new URL(trimmed);
    const params: [string, string][] = [];
    u.searchParams.forEach((value, key) => {
      const k = key.toLowerCase();
      if (k.startsWith("utm_") || k === "fbclid" || k === "gclid" || k === "ref" || k === "spm") {
        return;
      }
      params.push([key, value]);
    });
    params.sort(([ak, av], [bk, bv]) =>
      ak < bk ? -1 : ak > bk ? 1 : av < bv ? -1 : av > bv ? 1 : 0,
    );
    const query = params.map(([k, v]) => `${k}=${v}`).join("&");
    // URL already lowercases the scheme/host and drops default ports.
    return `${u.protocol}//${u.host}${u.pathname}${query ? `?${query}` : ""}`;
  } catch {
    return trimmed.toLowerCase();
  }
}

/** Mirrors the backend `sanitize_file_name` for direct download output names. */
function sanitizeDirectName(raw: string): string {
  const cleaned = raw.replace(/[<>:"/\\|?*]/g, "_").trim();
  return cleaned || "video";
}

function directDownloadFileName(item: TorrentItem): string {
  const path = item.content_path || item.name || "";
  const parts = path.split(/[\\/]/);
  return (parts[parts.length - 1] || "").toLowerCase();
}

function splitDirectFileName(name: string): [string, string] {
  const i = name.lastIndexOf(".");
  if (i <= 0 || i === name.length - 1) return [name, ""];
  return [name.slice(0, i), name.slice(i + 1)];
}

/**
 * Mirrors the backend `original_file_name`: the source file's own name from a
 * direct URL (last path segment, percent decoded, sanitized; HLS playlists
 * become `.mp4`). Options of different qualities have different file names,
 * so matching on it keeps 480p/720p rows apart.
 */
function optionSourceFileName(raw: string): string {
  const trimmed = raw.trim();
  let pathname = trimmed;
  try {
    pathname = new URL(trimmed).pathname;
  } catch {
    pathname = trimmed.split(/[?#]/)[0] || "";
  }
  const segs = pathname.split("/");
  // A trailing slash means a directory, not a file.
  const last = segs[segs.length - 1] || "";
  if (!last) return "";
  let decoded = last;
  try {
    decoded = decodeURIComponent(last);
  } catch {
    // keep the encoded segment
  }
  const cleaned = sanitizeDirectName(decoded.trim());
  if (cleaned.toLowerCase().endsWith(".m3u8")) {
    const stem = cleaned.slice(0, -5).replace(/\.+$/, "").trim();
    return stem ? `${stem}.mp4`.toLowerCase() : "";
  }
  if (!cleaned.includes(".") || cleaned.endsWith(".")) {
    const stem = cleaned.replace(/\.+$/, "").trim();
    return stem ? `${stem}.mp4`.toLowerCase() : "";
  }
  return cleaned.toLowerCase();
}

/**
 * Akwam direct options have no hash, so resolve the active/paused/finished
 * download row by canonical URL, falling back to the source file name the
 * download was saved under (covers re-resolved mirror links).
 */
function findDirectDownload(
  opt: UnifiedTorrentOption,
  torrents: readonly TorrentItem[],
  mediaType: string,
): TorrentItem | undefined {
  if (!opt.direct_url) return undefined;
  const directs = torrents.filter(
    (t) => t.hash.toLowerCase().startsWith("direct-") && t.media_type === mediaType,
  );
  if (directs.length === 0) return undefined;
  const wanted = canonicalDirectUrl(opt.direct_url);
  const byUrl = directs.find((t) => t.url && canonicalDirectUrl(t.url) === wanted);
  if (byUrl) return byUrl;
  const wantedFile = optionSourceFileName(opt.direct_url);
  if (!wantedFile) return undefined;
  const [wantStem, wantExt] = splitDirectFileName(wantedFile);
  const extMatches = (ext: string) =>
    ext === wantExt || (wantExt === "mp4" && ext === "ts");
  return directs.find((t) => {
    const file = directDownloadFileName(t);
    const [stem, ext] = splitDirectFileName(file);
    if (!extMatches(ext)) return false;
    if (stem === wantStem) return true;
    // Duplicate names are saved as "<stem> (2).ext", "<stem> (3).ext", …
    if (!stem.startsWith(`${wantStem} (`) || !stem.endsWith(")")) return false;
    const middle = stem.slice(wantStem.length + 2, -1);
    return middle.length > 0 && /^\d+$/.test(middle);
  });
}

function FileThumbnail({
  fileId,
  filePath,
  fallbackUrl,
  onPlay,
  playLabel,
}: {
  fileId: number;
  filePath: string;
  fallbackUrl: string | null;
  onPlay: () => void;
  /** Tooltip: Resume · time left / Play again / Play (defaults to Play Video). */
  playLabel?: string | null;
}) {
  const { data: thumbPath } = useQuery({
    queryKey: ["file-thumb", fileId],
    queryFn: () => api.getFileThumbnail(fileId, filePath),
    staleTime: Infinity,
  });

  const src = localImageUrl(thumbPath ?? null) ?? fallbackUrl;

  return (
    <Tooltip content={playLabel ?? "Play Video"} side="top" className="flex w-full">
      <button
        type="button"
        onClick={onPlay}
        className="group/thumb relative block aspect-video w-full overflow-hidden bg-zinc-900 cursor-pointer"
      >
        {src ? (
          <img
            src={src}
            alt=""
            loading="lazy"
            className="absolute inset-0 h-full w-full object-cover"
          />
        ) : (
          <Film className="h-6 w-6 text-[hsl(var(--muted-foreground))] opacity-40" strokeWidth={1.5} />
        )}
        <div className="absolute inset-0 flex items-center justify-center bg-black/30 opacity-80 transition-opacity duration-150 group-hover/thumb:bg-black/50 group-hover/thumb:opacity-100">
          <div className="flex h-10 w-10 items-center justify-center rounded-full bg-[hsl(var(--primary))] text-[hsl(var(--primary-foreground))] shadow-[inset_0_1px_0_rgba(255,255,255,0.2)] transition-transform duration-150 group-active/thumb:scale-[0.96]">
            <Play className="h-4 w-4 fill-current ml-0.5" />
          </div>
        </div>
      </button>
    </Tooltip>
  );
}

/** E4: a missing episode whose download options the player asked to open. */
export interface EpisodeDownloadTarget {
  mediaItemId: number;
  season: number;
  episode: number;
  /** Changes on every request so the same episode can be requested again. */
  nonce: number;
}

interface MediaDetailViewProps {
  mediaId?: number | null;
  discoverTarget?: DiscoverDetailTarget | null;
  targetLogId?: number | null;
  /** E4: player playlist / next-episode "Find download" bridge. */
  downloadTarget?: EpisodeDownloadTarget | null;
  onDownloadTargetConsumed?: () => void;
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
  downloadTarget = null,
  onDownloadTargetConsumed,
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
  const [screenshotSort, setScreenshotSort] = useState<ScreenshotSort>("taken");
  const sortedScreenshots = useMemo(
    () => sortScreenshots(screenshots, screenshotSort),
    [screenshots, screenshotSort],
  );
  const [lightboxScreenshot, setLightboxScreenshot] = useState<Screenshot | null>(null);
  const [screenshotMenu, setScreenshotMenu] = useState<{
    x: number;
    y: number;
    shot: Screenshot;
  } | null>(null);
  // D8: multi-select + delete for screenshots.
  const [selectedScreenshots, setSelectedScreenshots] = useState<Set<number>>(
    () => new Set(),
  );
  const [screenshotSelectMode, setScreenshotSelectMode] = useState(false);
  const [screenshotDeleteIds, setScreenshotDeleteIds] = useState<number[] | null>(null);
  const [deletingScreenshots, setDeletingScreenshots] = useState(false);
  /** Checkboxes show once select mode is on or at least one card is selected. */
  const selectingScreenshots = screenshotSelectMode || selectedScreenshots.size > 0;
  useEffect(() => {
    setLightboxScreenshot(null);
    setScreenshotMenu(null);
    setSelectedScreenshots(new Set());
    setScreenshotSelectMode(false);
    setScreenshotDeleteIds(null);
  }, [effectiveMediaId]);
  // Drop ids that no longer exist (e.g. after a delete or a new capture).
  useEffect(() => {
    setSelectedScreenshots((prev) => {
      if (prev.size === 0) return prev;
      const alive = new Set(screenshots.map((shot) => shot.id));
      const next = new Set<number>();
      prev.forEach((id) => {
        if (alive.has(id)) next.add(id);
      });
      return next.size === prev.size ? prev : next;
    });
  }, [screenshots]);
  useEffect(() => {
    if (!lightboxScreenshot && !screenshotMenu && !selectingScreenshots) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      // The delete confirmation dialog handles its own Esc.
      if (screenshotDeleteIds !== null) return;
      event.stopPropagation();
      // Esc closes the context menu first, then the large preview, then
      // leaves screenshot selection.
      if (screenshotMenu) {
        setScreenshotMenu(null);
      } else if (lightboxScreenshot) {
        setLightboxScreenshot(null);
      } else {
        setScreenshotSelectMode(false);
        setSelectedScreenshots(new Set());
      }
    };
    window.addEventListener("keydown", onKeyDown, true);
    return () => window.removeEventListener("keydown", onKeyDown, true);
  }, [
    lightboxScreenshot,
    screenshotMenu,
    selectingScreenshots,
    screenshotDeleteIds,
  ]);
  /** Shows a screenshot's PNG in File Explorer (D7 context menu). */
  const openScreenshotLocation = (shot: Screenshot) => {
    void api.openInExplorer(shot.filePath).catch((err) => {
      showToast(err instanceof Error ? err.message : String(err));
    });
  };
  const clearScreenshotSelection = () => {
    setScreenshotSelectMode(false);
    setSelectedScreenshots(new Set());
  };
  const toggleScreenshotSelected = (id: number) => {
    setSelectedScreenshots((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };
  /**
   * Ids a context-menu action targets: every selected card when the clicked
   * card is part of the selection, otherwise just the clicked card.
   */
  const screenshotTargetIds = (shot: Screenshot): number[] =>
    selectedScreenshots.has(shot.id) && selectedScreenshots.size > 0
      ? Array.from(selectedScreenshots)
      : [shot.id];
  /** Opens the confirm dialog for deleting the given screenshots. */
  const requestDeleteScreenshots = (ids: number[]) => {
    if (ids.length === 0) return;
    setScreenshotMenu(null);
    setLightboxScreenshot(null);
    setScreenshotDeleteIds(ids);
  };
  const confirmDeleteScreenshots = async () => {
    const ids = screenshotDeleteIds ?? [];
    if (ids.length === 0) return;
    setDeletingScreenshots(true);
    try {
      const result = await api.deleteScreenshots(ids);
      setScreenshotDeleteIds(null);
      setLightboxScreenshot((prev) =>
        prev && ids.includes(prev.id) ? null : prev,
      );
      const remainingSelection = Array.from(selectedScreenshots).filter(
        (id) => !ids.includes(id),
      );
      setSelectedScreenshots(new Set(remainingSelection));
      if (remainingSelection.length === 0) setScreenshotSelectMode(false);
      await queryClient.invalidateQueries({
        queryKey: ["screenshots", effectiveMediaId],
      });
      if (result.failed > 0) {
        showToast(
          result.deleted > 0
            ? `Deleted ${result.deleted} screenshot${result.deleted === 1 ? "" : "s"}; ${result.failed} could not be removed.`
            : `Could not delete ${result.failed} screenshot${result.failed === 1 ? "" : "s"}.`,
        );
      } else {
        showToast(
          `Deleted ${result.deleted} screenshot${result.deleted === 1 ? "" : "s"}`,
        );
      }
    } catch (err) {
      showToast(err instanceof Error ? err.message : String(err));
    } finally {
      setDeletingScreenshots(false);
    }
  };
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
  const [startingStreamKey, setStartingStreamKey] = useState<string | null>(null);
  const [togglingTorrents, setTogglingTorrents] = useState<
    Record<string, "pausing" | "resuming">
  >({});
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
  const { toast: toastMessage, showToast, dismissToast } = useToast(3000);
  const {
    streamSession,
    streamStatus,
    streamError,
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
            savePath: savePath.trim() ? savePath.trim() : null,
            title: title || opt.title,
            year,
            mediaType,
            tmdbId,
          }),
        );
        if (!isStartCurrent(ticket)) {
          if (session.hash) void api.cancelStream(session.hash).catch(() => {});
          return;
        }
        if (!session.hash) {
          await openInPlayer(
            { kind: "stream", url: session.stream_url, filePath: null },
            { title: title || opt.title, ...(playback ?? {}) },
          );
          showToast({ message: "Stream ready - launched player", variant: "success" });
          return;
        }
        beginStream(session, {
          title: opt.title,
          key,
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
          savePath: savePath.trim() ? savePath.trim() : null,
          torrentUrl: opt.torrent_url,
          hash: opt.hash,
          title: title || opt.title,
          year,
          resolution: opt.quality || null,
          tmdbId,
          mediaType,
        }),
      );
      if (!isStartCurrent(ticket)) {
        if (session.hash) void api.cancelStream(session.hash).catch(() => {});
        return;
      }
      beginStream(session, {
        title: opt.title,
        key,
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
      if (!isStartCurrent(ticket)) {
        if (session.hash) void api.cancelStream(session.hash).catch(() => {});
        return;
      }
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
  // Leaving the Screenshots tab drops any active screenshot selection.
  useEffect(() => {
    if (resolvedSectionTab === "screenshots") return;
    setSelectedScreenshots((prev) => (prev.size === 0 ? prev : new Set()));
    setScreenshotSelectMode(false);
  }, [resolvedSectionTab]);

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

  /** D8: reopens a screenshot's video in the built-in player at its timestamp. */
  const openScreenshotAt = (shot: Screenshot) => {
    if (!Number.isFinite(shot.positionMs) || shot.positionMs < 0) return;
    const target = resolveScreenshotSource(shot);
    if (!target) {
      showToast("The video for this screenshot is not available.");
      return;
    }
    setScreenshotMenu(null);
    setLightboxScreenshot(null);
    void openInPlayer({ kind: "local", path: target.path }, target.meta, {
      startAtMs: Math.round(shot.positionMs),
    })
      .then(() => refresh())
      .catch((err) => {
        showToast(err instanceof Error ? err.message : String(err));
      });
  };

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
    saveRememberedTitleTab(effectiveMediaId, "downloads");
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

  const allScreenshotsSelected =
    sortedScreenshots.length > 0 &&
    sortedScreenshots.every((shot) => selectedScreenshots.has(shot.id));

  const diskDeleteNames = [
    ...files.map((f) => f.file_name),
    ...matchingTorrents.map((t) => `${t.name} (torrent)`),
  ];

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
                            saveRememberedTitleTab(effectiveMediaId, "subtitles");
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
                        saveRememberedTitleTab(effectiveMediaId, "downloads");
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
                        hasTrackingData={Boolean(
                          item.track_status !== "none" ||
                            item.want_to_watch ||
                            item.tier ||
                            item.is_favorite ||
                            item.planned_priority,
                        )}
                        inProgressLabel="Watching"
                        onChange={async (
                          next: TrackStatus,
                          options?: { wantToWatch?: boolean },
                        ) => {
                          try {
                            if (next === "none") {
                              // "Clear Tracking" is the full untrack reset:
                              // status, want-to-watch, priority, favorite,
                              // tier, ticks, file flags and resume progress.
                              // Diary entries stay as snapshots.
                              await api.clearMediaTracking(item.id);
                              showAppToast("Tracking cleared");
                              const stillExists = await api
                                .getMediaDetail(item.id)
                                .then(() => true)
                                .catch(() => false);
                              if (!stillExists) {
                                await queryClient.invalidateQueries({
                                  queryKey: ["media-list"],
                                });
                                await queryClient.invalidateQueries({
                                  queryKey: ["filter-options"],
                                });
                                onBack();
                                return;
                              }
                              await refresh();
                              return;
                            }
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
                          try {
                            // Rating a title implies Completed; a TV show
                            // ticks its remaining episodes and offers Undo.
                            const outcome = await api.setMediaTier(item.id, next);
                            await refresh();
                            if (outcome.can_undo && next) {
                              const count = outcome.added_episodes.length;
                              showToast({
                                message: `Rated ${
                                  TIER_CONFIG[next].label
                                } - Marked Completed, ${count} ${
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
                          } catch (err) {
                            showToast(
                              err instanceof Error ? err.message : String(err),
                            );
                          }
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
                          inProgressLabel="Watching"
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

      {/* Section Tabs - D7: the Screenshots tab drops the rule under the tabs. */}
      <div
        className={cn(
          "flex flex-wrap items-center justify-between gap-3 pb-3",
          resolvedSectionTab !== "screenshots" && "border-b border-[hsl(var(--border))]",
        )}
      >
        <SegmentedTabs
          ariaLabel="Title sections"
          value={resolvedSectionTab}
          onChange={(next) => {
            userPickedTabRef.current = true;
            if (next === "downloads") setShowDownloadOptions(true);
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
        <div className="space-y-4">
          {mediaType === "tv" && nextEpisode && (() => {
            const ep = nextEpisode;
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
            const markWatched = () => {
              void handleToggleShowEpisode(
                ep.season_number,
                ep.episode_number,
                epName,
                runtimeMins,
              ).catch((err) => {
                showToast(err instanceof Error ? err.message : String(err));
              });
            };
            return (
              <PlayableCard
                variant="detail"
                mediaType="tv"
                title={item?.title ?? title ?? ""}
                seasonNumber={ep.season_number}
                episodeNumber={ep.episode_number}
                episodeTitle={epName}
                stillUrl={still}
                onDisk={onDisk}
                runtimeLabel={runtimeMins ? formatDuration(runtimeMins) : null}
                highlightLabel="Next Episode"
                onPlay={playOrFind}
                onMarkWatched={markWatched}
              />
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
                          />
                          <Tooltip
                            content={epWatched ? "Mark Unwatched" : "Mark Watched"}
                            side="top"
                            className="absolute left-2 top-2 z-10"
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
                                "flex h-6 w-6 items-center justify-center rounded transition-colors cursor-pointer",
                                epWatched
                                  ? "bg-[hsl(var(--primary))] text-[hsl(var(--primary-foreground))]"
                                  : "bg-black/80 text-zinc-200 hover:bg-black/95 hover:text-white",
                              )}
                            >
                              <Eye className="h-3.5 w-3.5" />
                            </button>
                          </Tooltip>
                          <CardBadge className="pointer-events-none absolute right-2 top-2 z-10">
                            {epCode}
                          </CardBadge>
                          {(file.resolution || file.has_subtitles) && (
                            <div className="pointer-events-none absolute bottom-2 left-2 z-10 flex items-center gap-1">
                              {file.resolution && (
                                <CardBadge>{file.resolution}</CardBadge>
                              )}
                              {file.has_subtitles && (
                                <CardBadge tone="success">SRT</CardBadge>
                              )}
                            </div>
                          )}
                          {durationText && (
                            <CardBadge className="pointer-events-none absolute bottom-2 right-2 z-10">
                              {durationText}
                            </CardBadge>
                          )}
                        </div>
                        <CardProgressBar
                          percent={
                            epBookmark
                              ? bookmarkProgressPct(epBookmark)
                              : epWatched
                                ? 100
                                : 0
                          }
                        />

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
                                  saveRememberedTitleTab(effectiveMediaId, "subtitles");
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
                          className="absolute left-2 top-2 z-10"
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
                              "flex h-6 w-6 items-center justify-center rounded transition-colors cursor-pointer",
                              epWatched
                                ? "bg-[hsl(var(--primary))] text-[hsl(var(--primary-foreground))]"
                                : "bg-black/80 text-zinc-200 hover:bg-black/95 hover:text-white",
                            )}
                          >
                            <Eye className="h-3.5 w-3.5" />
                          </button>
                        </Tooltip>
                        <CardBadge className="pointer-events-none absolute right-2 top-2 z-10">
                          {epCode}
                        </CardBadge>
                        {epDuration && (
                          <CardBadge className="pointer-events-none absolute bottom-2 right-2 z-10">
                            {epDuration}
                          </CardBadge>
                        )}
                      </div>
                      <CardProgressBar percent={epWatched ? 100 : 0} />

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
                      />
                      <Tooltip
                        content={file.watched ? "Mark Unwatched" : "Mark Watched"}
                        side="top"
                        className="absolute left-2 top-2 z-10"
                      >
                        <button
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation();
                            handleToggleEpisode(file.id, file.watched);
                          }}
                          className={cn(
                            "flex h-6 w-6 items-center justify-center rounded transition-colors cursor-pointer",
                            file.watched
                              ? "bg-[hsl(var(--primary))] text-[hsl(var(--primary-foreground))]"
                              : "bg-black/80 text-zinc-200 hover:bg-black/95 hover:text-white",
                          )}
                        >
                          <Eye className="h-3.5 w-3.5" />
                        </button>
                      </Tooltip>
                      {file.season !== null && file.episode !== null && (
                        <CardBadge className="pointer-events-none absolute right-2 top-2 z-10">
                          S{String(file.season).padStart(2, "0")}E
                          {String(file.episode).padStart(2, "0")}
                        </CardBadge>
                      )}
                      {(file.resolution || file.has_subtitles) && (
                        <div className="pointer-events-none absolute bottom-2 left-2 z-10 flex items-center gap-1">
                          {file.resolution && (
                            <CardBadge>{file.resolution}</CardBadge>
                          )}
                          {file.has_subtitles && (
                            <CardBadge tone="success">SRT</CardBadge>
                          )}
                        </div>
                      )}
                      {durationText && (
                        <CardBadge className="pointer-events-none absolute bottom-2 right-2 z-10">
                          {durationText}
                        </CardBadge>
                      )}
                    </div>
                    <CardProgressBar
                      percent={
                        fileBookmark
                          ? bookmarkProgressPct(fileBookmark)
                          : file.watched
                            ? 100
                            : 0
                      }
                    />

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
                    const streamLaunchedThis =
                      isStreamingThis && streamSession
                        ? streamLaunchedHash === streamSession.session.hash
                        : false;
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
                                  if (isStreamingThis && streamLaunchedThis) {
                                    reopenLaunchedStream();
                                  } else if (!isStreamingThis) {
                                    handleStreamActiveTorrent(t);
                                  }
                                }}
                              >
                                {isStartingThis || (isStreamingThis && !streamLaunchedThis) ? (
                                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                                ) : (
                                  <Radio className="h-3.5 w-3.5" />
                                )}
                                {isStreamingThis && !streamLaunchedThis && streamStatus
                                  ? `${Math.round(streamStatus.progress_pct)}%`
                                  : "Stream"}
                              </Button>
                            </Tooltip>
                            {(isStartingThis || (isStreamingThis && !streamLaunchedThis)) && (
                              <Tooltip content="Cancel stream" side="top">
                                <Button
                                  type="button"
                                  size="sm"
                                  variant="ghost"
                                  className="h-7 px-2 text-red-400 hover:text-red-300"
                                  onClick={() =>
                                    handleCancelStreamFor(`qbt-${t.hash}`, isStartingThis)
                                  }
                                >
                                  <X className="h-3.5 w-3.5" />
                                </Button>
                              </Tooltip>
                            )}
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
                                    saveRememberedTitleTab(effectiveMediaId, "subtitles");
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
                    : opt.direct_url
                      ? findDirectDownload(opt, qbtTorrents, mediaType)
                      : undefined;
                  const matchedPaused = matchedTorrent
                    ? ["pauseddl", "pausedup", "stoppeddl", "stoppedup"].includes(
                        matchedTorrent.state.toLowerCase(),
                      )
                    : false;
                  const rowKey = `${opt.source}-${opt.hash || (opt.direct_url ? `url:${opt.direct_url}` : idx)}-${opt.title}`;
                  const optionStreamKey = matchedTorrent
                    ? `qbt-${matchedTorrent.hash}`
                    : rowKey;
                  const isStreamingOption = streamSession?.key === optionStreamKey;
                  const isStartingOption =
                    startingStreamKey === rowKey ||
                    (matchedTorrent
                      ? startingStreamKey === `qbt-${matchedTorrent.hash}`
                      : false);
                  const optionStreamLaunched =
                    isStreamingOption && streamSession
                      ? streamLaunchedHash === streamSession.session.hash
                      : false;
                  const optionStreamBusy =
                    isStartingOption || (isStreamingOption && !optionStreamLaunched);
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
                          disabled={isStartingOption}
                          onClick={(e) => {
                            e.stopPropagation();
                            if (isStreamingOption) {
                              if (optionStreamLaunched) reopenLaunchedStream();
                              return;
                            }
                            if (matchedTorrent) {
                              handleStreamActiveTorrent(matchedTorrent);
                            } else {
                              handleStreamOption(opt, rowKey);
                            }
                          }}
                        >
                          {optionStreamBusy ? (
                            <>
                              <Loader2 className="h-3.5 w-3.5 animate-spin" />
                              {optionStreamLaunched ? "Streaming" : "Buffering"}
                            </>
                          ) : (
                            <>
                              <Play className="h-3.5 w-3.5" /> Stream
                            </>
                          )}
                        </Button>
                        {optionStreamBusy && (
                          <Tooltip content="Cancel stream" side="top">
                            <Button
                              type="button"
                              size="sm"
                              variant="ghost"
                              className="h-7 px-2 text-red-400 hover:text-red-300"
                              onClick={(e) => {
                                e.stopPropagation();
                                handleCancelStreamFor(optionStreamKey, isStartingOption);
                              }}
                            >
                              <X className="h-3.5 w-3.5" />
                            </Button>
                          </Tooltip>
                        )}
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
        open={screenshotDeleteIds !== null}
        busy={deletingScreenshots}
        title={
          (screenshotDeleteIds?.length ?? 0) > 1
            ? `Delete ${screenshotDeleteIds?.length} screenshots`
            : "Delete screenshot"
        }
        description="This permanently removes the PNG file from disk and from this title's Screenshots tab."
        deleteFilesLabel={
          (screenshotDeleteIds?.length ?? 0) > 1
            ? `Delete ${screenshotDeleteIds?.length} Screenshots`
            : "Delete Screenshot"
        }
        onOpenChange={(open) => {
          if (!open && !deletingScreenshots) setScreenshotDeleteIds(null);
        }}
        onDeleteFiles={() => void confirmDeleteScreenshots()}
      />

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
              clearStream();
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
              clearStream();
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
        title={`What should happen to "${title}"?`}
        untrackLabel="Clear Tracking"
        untrackDescription="Reset status, rating, progress and other tracking. The title and files stay in your library."
        deleteFilesLabel={
          diskDeleteNames.length > 0 ? "Delete from Disk" : undefined
        }
        deleteFilesDescription={
          diskDeleteNames.length > 0
            ? `Permanently delete the ${diskDeleteNames.length} ${
                diskDeleteNames.length === 1 ? "item" : "items"
              } below. Tracking is not changed.`
            : undefined
        }
        deleteFilesDetail={diskDeleteNames}
        onOpenChange={setDeleteLibraryOpen}
        onUntrack={async () => {
          if (!item) return;
          setDeletingLibrary(true);
          try {
            await api.clearMediaTracking(item.id);
            const stillExists = await api
              .getMediaDetail(item.id)
              .then(() => true)
              .catch(() => false);
            setDeleteLibraryOpen(false);
            showAppToast("Tracking cleared");
            if (!stillExists) {
              await queryClient.invalidateQueries({ queryKey: ["media-list"] });
              await queryClient.invalidateQueries({ queryKey: ["filter-options"] });
              onBack();
            } else {
              await refresh();
            }
          } catch (err) {
            showToast(err instanceof Error ? err.message : String(err));
          } finally {
            setDeletingLibrary(false);
          }
        }}
        onDeleteFiles={
          diskDeleteNames.length > 0
            ? async () => {
                if (!item) return;
                setDeletingLibrary(true);
                try {
                  if (matchingTorrents.length > 0) {
                    await api.qbtDeleteTorrents(
                      matchingTorrents.map((t) => t.hash),
                      true,
                    );
                  }
                  const result = await api.deleteMediaFromDisk([item.id]);
                  await queryClient.invalidateQueries({ queryKey: ["media-list"] });
                  await queryClient.invalidateQueries({ queryKey: ["filter-options"] });
                  await queryClient.invalidateQueries({ queryKey: ["qbt-torrents"] });
                  await queryClient.invalidateQueries({
                    queryKey: ["media-detail", item.id],
                  });
                  await queryClient.invalidateQueries({ queryKey: ["diary"] });
                  await queryClient.invalidateQueries({ queryKey: ["entries"] });
                  await queryClient.invalidateQueries({ queryKey: ["unified-diary"] });
                  await queryClient.invalidateQueries({ queryKey: ["all-entries"] });
                  setDeleteLibraryOpen(false);
                  if (result.failed.length > 0) {
                    showAppToast({
                      message: `Deleted files from disk, but ${result.failed.length} file(s) could not be deleted: ${result.failed[0]}`,
                      variant: "error",
                      durationMs: 8000,
                    });
                  } else {
                    showAppToast(
                      `Deleted ${result.deleted_files} file${
                        result.deleted_files === 1 ? "" : "s"
                      } from disk`,
                    );
                  }
                  // Delete from Disk is files-only: the title and its tracking
                  // stay unless it had nothing else on it.
                  const stillExists = await api
                    .getMediaDetail(item.id)
                    .then(() => true)
                    .catch(() => false);
                  if (!stillExists) {
                    await queryClient.invalidateQueries({ queryKey: ["media-list"] });
                    onBack();
                  } else {
                    await refresh();
                  }
                } catch (err) {
                  showToast(err instanceof Error ? err.message : String(err));
                } finally {
                  setDeletingLibrary(false);
                }
              }
            : undefined
        }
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

      {resolvedSectionTab === "screenshots" && item && screenshots.length > 0 && (
        <div
          className="space-y-3"
          onContextMenu={(event) => event.preventDefault()}
        >
          <div className="flex flex-wrap items-center justify-between gap-2">
            <Tooltip
              content={selectingScreenshots ? "Done selecting" : "Select screenshots"}
              side="top"
            >
              <Button
                type="button"
                size="icon"
                variant={selectingScreenshots ? "secondary" : "outline"}
                className={cn(
                  "h-8 w-8",
                  selectingScreenshots && "border-emerald-400/60 text-emerald-300",
                )}
                aria-label={
                  selectingScreenshots
                    ? "Done selecting screenshots"
                    : "Select screenshots"
                }
                aria-pressed={selectingScreenshots}
                onClick={() => {
                  if (selectingScreenshots) clearScreenshotSelection();
                  else setScreenshotSelectMode(true);
                }}
              >
                <CheckSquare className="h-4 w-4" />
              </Button>
            </Tooltip>
            <SegmentedTabs
              ariaLabel="Sort screenshots"
              value={screenshotSort}
              onChange={setScreenshotSort}
              items={[
                { id: "taken" as const, label: "Latest taken", Icon: CalendarClock },
                { id: "position" as const, label: "Video time", Icon: Clock },
              ]}
            />
          </div>
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4">
            {sortedScreenshots.map((shot) => {
              const src = localImageUrl(shot.filePath);
              if (!src) return null;
              const timeLabel = formatScreenshotPosition(shot.positionMs);
              const selected = selectedScreenshots.has(shot.id);
              return (
                <Tooltip
                  key={shot.id}
                  content={
                    selectingScreenshots
                      ? selected
                        ? "Deselect screenshot"
                        : "Select screenshot"
                      : `View screenshot at ${timeLabel}`
                  }
                  side="top"
                  className="flex w-full"
                >
                  <div className="group relative w-full">
                  <button
                    type="button"
                    onClick={() => {
                      if (selectingScreenshots) toggleScreenshotSelected(shot.id);
                      else setLightboxScreenshot(shot);
                    }}
                    onContextMenu={(event) => {
                      event.preventDefault();
                      event.stopPropagation();
                      setScreenshotMenu({ x: event.clientX, y: event.clientY, shot });
                    }}
                    aria-pressed={selectingScreenshots ? selected : undefined}
                    className={cn(
                      "w-full cursor-pointer overflow-hidden rounded-xl border bg-[hsl(var(--card))] text-left transition-colors focus-visible:outline-none",
                      selected
                        ? "border-emerald-400/70"
                        : "border-[hsl(var(--border))] hover:border-white/20",
                    )}
                  >
                  <div className="relative aspect-video overflow-hidden bg-black">
                    <img
                      src={src}
                      alt={`Screenshot at ${timeLabel}`}
                      loading="lazy"
                      draggable={false}
                      className="h-full w-full object-cover transition-transform duration-300 group-hover:scale-[1.03]"
                    />
                  </div>
                  <div className="flex items-center justify-between gap-2 px-3 py-2">
                    <span className="inline-flex shrink-0 items-center gap-1.5 text-xs font-medium tabular-nums text-[hsl(var(--foreground))]">
                      <Clock className="h-3.5 w-3.5 text-[hsl(var(--muted-foreground))]" />
                      {timeLabel}
                    </span>
                    <span className="truncate text-[11px] text-[hsl(var(--muted-foreground))]">
                      {formatScreenshotDate(shot.createdAt)}
                    </span>
                  </div>
                  </button>
                  <button
                    type="button"
                    onClick={(event) => {
                      event.stopPropagation();
                      setScreenshotSelectMode(true);
                      toggleScreenshotSelected(shot.id);
                    }}
                    aria-label={
                      selected
                        ? `Deselect screenshot at ${timeLabel}`
                        : `Select screenshot at ${timeLabel}`
                    }
                    aria-pressed={selected}
                    className={cn(
                      "absolute left-2 top-2 z-10 inline-flex h-6 w-6 cursor-pointer items-center justify-center rounded-md border transition-all focus-visible:outline-none",
                      selected
                        ? "border-emerald-400 bg-emerald-500 text-zinc-950"
                        : "border-white/40 bg-black/60 text-transparent hover:border-white/80 hover:text-white/70",
                      selectingScreenshots
                        ? "opacity-100"
                        : "opacity-0 group-hover:opacity-100 focus-visible:opacity-100",
                    )}
                  >
                    <Check className="h-3.5 w-3.5" strokeWidth={2.5} />
                  </button>
                  </div>
                </Tooltip>
              );
            })}
          </div>

          {/* Floating selection bar (same pattern as the library / downloads bars) */}
          {selectingScreenshots && (
            <div
              data-selection-bar
              onClick={(event) => event.stopPropagation()}
              className="fixed bottom-5 left-1/2 z-40 flex max-w-[95vw] -translate-x-1/2 flex-nowrap items-center gap-1.5 overflow-visible whitespace-nowrap rounded-2xl border border-[hsl(var(--border))] bg-[hsl(var(--card))] px-2.5 py-1.5 shadow-[0_12px_32px_rgba(0,0,0,0.5)]"
            >
              <span className="inline-flex h-7 min-w-7 items-center justify-center gap-1 rounded-full bg-[hsl(var(--primary))]/15 px-2 font-mono text-xs font-semibold text-[hsl(var(--primary))] tabular-nums">
                {selectedScreenshots.size}
              </span>
              <Tooltip
                content={allScreenshotsSelected ? "Deselect All" : "Select All"}
                side="top"
              >
                <Button
                  type="button"
                  size="icon"
                  variant="outline"
                  className="h-8 w-8"
                  aria-label={
                    allScreenshotsSelected
                      ? "Deselect all screenshots"
                      : "Select all screenshots"
                  }
                  onClick={() =>
                    setSelectedScreenshots(
                      allScreenshotsSelected
                        ? new Set()
                        : new Set(sortedScreenshots.map((shot) => shot.id)),
                    )
                  }
                >
                  {allScreenshotsSelected ? (
                    <CheckSquare className="h-3.5 w-3.5 text-emerald-400" />
                  ) : (
                    <Square className="h-3.5 w-3.5" />
                  )}
                </Button>
              </Tooltip>
              <Tooltip
                content={
                  selectedScreenshots.size > 1
                    ? `Delete ${selectedScreenshots.size} screenshots`
                    : "Delete screenshot"
                }
                side="top"
              >
                <Button
                  type="button"
                  size="icon"
                  variant="destructive"
                  className="h-8 w-8"
                  aria-label="Delete selected screenshots"
                  disabled={selectedScreenshots.size === 0}
                  onClick={() =>
                    requestDeleteScreenshots(Array.from(selectedScreenshots))
                  }
                >
                  <Trash2 className="h-3.5 w-3.5" />
                </Button>
              </Tooltip>
              <Tooltip content="Exit Selection" side="top">
                <Button
                  type="button"
                  size="icon"
                  variant="ghost"
                  className="h-8 w-8"
                  aria-label="Exit selection"
                  onClick={clearScreenshotSelection}
                >
                  <X className="h-3.5 w-3.5" />
                </Button>
              </Tooltip>
            </div>
          )}
        </div>
      )}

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

      {lightboxScreenshot &&
        (() => {
          const src = localImageUrl(lightboxScreenshot.filePath);
          const timeLabel = formatScreenshotPosition(lightboxScreenshot.positionMs);
          return (
            <div
              role="dialog"
              aria-modal="true"
              aria-label="Screenshot preview"
              className="fixed inset-0 z-[100] flex items-center justify-center bg-black/70 p-6 backdrop-blur-sm"
              onClick={() => {
                setLightboxScreenshot(null);
                setScreenshotMenu(null);
              }}
              onContextMenu={(event) => event.preventDefault()}
            >
              {/* D7: a compact preview card (not a near-fullscreen image). */}
              <div
                className="relative flex w-fit max-w-[min(760px,92vw)] flex-col rounded-2xl border border-white/10 bg-[#111113] p-3 shadow-2xl"
                onClick={(event) => event.stopPropagation()}
                onContextMenu={(event) => {
                  event.preventDefault();
                  event.stopPropagation();
                  setScreenshotMenu({
                    x: event.clientX,
                    y: event.clientY,
                    shot: lightboxScreenshot,
                  });
                }}
              >
                {src ? (
                  <img
                    src={src}
                    alt={`Screenshot at ${timeLabel}`}
                    draggable={false}
                    className="max-h-[min(62vh,520px)] max-w-full rounded-xl object-contain"
                  />
                ) : null}
                <div className="flex items-center justify-between gap-3 px-1 pt-2.5">
                  <p className="truncate text-xs tabular-nums text-zinc-300">
                    {timeLabel} - {formatScreenshotDate(lightboxScreenshot.createdAt)}
                  </p>
                  <Tooltip content="Close (Esc)" side="top">
                    <button
                      type="button"
                      onClick={() => setLightboxScreenshot(null)}
                      aria-label="Close screenshot"
                      className="inline-flex h-7 w-7 shrink-0 cursor-pointer items-center justify-center rounded-md text-zinc-300 transition-colors hover:bg-white/10 hover:text-white focus-visible:outline-none"
                    >
                      <X className="h-4 w-4" strokeWidth={1.75} />
                    </button>
                  </Tooltip>
                </div>
              </div>
            </div>
          );
        })()}

      {screenshotMenu &&
        (() => {
          const shot = screenshotMenu.shot;
          const hasTimestamp = Number.isFinite(shot.positionMs) && shot.positionMs >= 0;
          const canPlayAt = hasTimestamp && resolveScreenshotSource(shot) !== null;
          const deleteIds = screenshotTargetIds(shot);
          return (
            <ScreenshotContextMenu
              x={screenshotMenu.x}
              y={screenshotMenu.y}
              onPlayAt={canPlayAt ? () => openScreenshotAt(shot) : null}
              playAtLabel={
                canPlayAt
                  ? `Open in player at ${formatScreenshotPosition(shot.positionMs)}`
                  : null
              }
              onOpenLocation={() => openScreenshotLocation(shot)}
              onDelete={() => requestDeleteScreenshots(deleteIds)}
              deleteLabel={
                deleteIds.length > 1
                  ? `Delete ${deleteIds.length} screenshots`
                  : "Delete screenshot"
              }
              onClose={() => setScreenshotMenu(null)}
            />
          );
        })()}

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
