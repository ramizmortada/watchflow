import { CircleDashed, CloudRain, Compass, Flame, Sun } from "lucide-react";
import { formatDuration } from "@/lib/utils";
import type { Screenshot, TorrentItem, UnifiedTorrentOption } from "@/types";

export type DownloadSortOption =
  | "seeds_desc"
  | "seeds_asc"
  | "size_desc"
  | "size_asc"
  | "quality_desc"
  | "quality_asc";

export type TitleSectionTab =
  | "episodes"
  | "active"
  | "downloads"
  | "subtitles"
  | "screenshots"
  | "logs"
  | "lists";

/** Playback position of a screenshot card (`H:MM:SS` or `MM:SS`). */
export function formatScreenshotPosition(ms: number): string {
  const total = Math.max(0, Math.floor((Number.isFinite(ms) ? ms : 0) / 1000));
  const hours = Math.floor(total / 3600);
  const minutes = Math.floor((total % 3600) / 60);
  const seconds = total % 60;
  const mm = hours > 0 ? String(minutes).padStart(2, "0") : String(minutes);
  const ss = String(seconds).padStart(2, "0");
  return hours > 0 ? `${hours}:${mm}:${ss}` : `${mm}:${ss}`;
}

/** Short local date + time label for a captured screenshot. */
export function formatScreenshotDate(createdAt: string): string {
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
export function sameLocalPath(a: string | null | undefined, b: string | null | undefined): boolean {
  if (!a || !b) return false;
  const norm = (value: string) =>
    value.trim().replace(/\//g, "\\").replace(/\\+$/, "").toLowerCase();
  return norm(a) === norm(b);
}

/** How the title page's screenshot grid is ordered (D7). */
export type ScreenshotSort = "taken" | "position";

/** Sorted copy of a title's screenshots: newest capture first, or by video time. */
export function sortScreenshots(shots: readonly Screenshot[], sort: ScreenshotSort): Screenshot[] {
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

export const DOWNLOAD_OPTIONS_PREFS_KEY = "watchflow_download_options_prefs";

export const TITLE_TAB_STORAGE_PREFIX = "watchflow_title_tab_v1:";

export const TITLE_SECTION_TABS: readonly TitleSectionTab[] = [
  "episodes",
  "active",
  "downloads",
  "subtitles",
  "screenshots",
  "logs",
  "lists",
];

/** Last section tab the user opened on a title (remembered per media id). */
export function loadRememberedTitleTab(mediaId: number | null): TitleSectionTab | null {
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

export function saveRememberedTitleTab(mediaId: number | null, tab: TitleSectionTab): void {
  if (mediaId === null) return;
  try {
    localStorage.setItem(`${TITLE_TAB_STORAGE_PREFIX}${mediaId}`, tab);
  } catch {
    // ignore storage failures (private mode, quota)
  }
}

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

export function loadDownloadOptionPrefs(): SavedDownloadOptionPrefs {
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

export function extractMagnetName(magnet: string): string | null {
  if (!magnet || !magnet.toLowerCase().startsWith("magnet:?")) return null;
  try {
    const qs = magnet.slice("magnet:?".length);
    const dn = new URLSearchParams(qs).get("dn");
    return dn && dn.trim() ? dn.trim() : null;
  } catch {
    return null;
  }
}

export function getOptionDisplayName(opt: UnifiedTorrentOption, previewName?: string | null): string {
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

export function formatFileDuration(secs: number | null): string {
  if (!secs || secs <= 0) return "";
  const totalMins = Math.round(secs / 60);
  if (totalMins < 1) return "<1m";
  return formatDuration(totalMins);
}

export function parseTorrentSeasonEpisode(name: string): { season: number | null; episode: number | null } {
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

export function providerBadge(source: string) {
  const s = source.toLowerCase();
  if (s === "torznab") return "border-violet-500/30 bg-violet-500/15 text-violet-300";
  if (s === "stremio" || s.startsWith("stremio:")) return "border-fuchsia-500/30 bg-fuchsia-500/15 text-fuchsia-300";
  return "border-amber-500/30 bg-amber-500/15 text-amber-300";
}

export function providerLabel(source: string) {
  if (source.toLowerCase().startsWith("stremio:")) {
    return source.slice("stremio:".length).trim() || "Stremio";
  }
  const s = source.toLowerCase();
  if (s === "torznab") return "Torznab";
  if (s === "stremio") return "Stremio";
  if (s === "qbt") return "qBittorrent";
  return source.toUpperCase();
}

/**
 * Mirrors the backend `canonical_url` so a direct option row can be matched to
 * its active download even when the link came from another Akwam mirror or
 * carries different tracking params.
 */
export function canonicalDirectUrl(raw: string): string {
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
export function sanitizeDirectName(raw: string): string {
  const cleaned = raw.replace(/[<>:"/\\|?*]/g, "_").trim();
  return cleaned || "video";
}

export function directDownloadFileName(item: TorrentItem): string {
  const path = item.content_path || item.name || "";
  const parts = path.split(/[\\/]/);
  return (parts[parts.length - 1] || "").toLowerCase();
}

export function splitDirectFileName(name: string): [string, string] {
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
export function optionSourceFileName(raw: string): string {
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
export function findDirectDownload(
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

export const DETAIL_MOOD_TABS = [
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
