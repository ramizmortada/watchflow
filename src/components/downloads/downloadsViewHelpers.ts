import type { DiscoverDetailTarget, TorrentItem } from "@/types";
import { formatBytes } from "@/lib/utils";
import type { MediaTypeFilter } from "./downloadsFilters";
import { isCheckingState, isNotStarted, isPausedState } from "./torrentState";

export interface DownloadsViewProps {
  mediaType?: "all" | "movie" | "tv";
  /** Download type filter controlled by the main header. */
  typeFilter?: MediaTypeFilter;
  onTypeFilterChange?: (value: MediaTypeFilter) => void;
  searchText: string;
  onSearchChange?: (q: string) => void;
  onOpenSettings: () => void;
  onOpenMedia?: (mediaId: number) => void;
  onOpenDiscoverDetail?: (target: DiscoverDetailTarget) => void;
  onOpenYts?: () => void;
  onOpenDirector?: (director: string) => void;
}

/** Canonical title key shared by multiple torrent versions of the same title. */
export function torrentTitleKey(t: TorrentItem): string | null {
  if (t.media_item_id != null) return `media:${t.media_item_id}`;
  if (t.is_media && t.tmdb_id != null) return `tmdb:${t.media_type}:${t.tmdb_id}`;
  return null;
}

/** Best-effort SxxEyy / NxNN parse from a torrent name (for episode subtitle search). */
export function seasonEpisodeFromName(name: string): { season?: number; episode?: number } {
  const match = /\bs(\d{1,2})[\s._-]?e(\d{1,3})\b/i.exec(name)
    ?? /\b(\d{1,2})x(\d{1,3})\b/i.exec(name);
  if (!match) return {};
  const season = Number(match[1]);
  const episode = Number(match[2]);
  if (!Number.isFinite(season) || !Number.isFinite(episode)) return {};
  return { season, episode };
}

// Track torrents seen below 100% so we only auto-scan when an active download finishes
export const inProgressHashes = new Set<string>();
export const autoScannedCompletedHashes = new Set<string>();

export function formatSpeed(bytesPerSec: number): string {
  if (!bytesPerSec || bytesPerSec <= 0) return "";
  return `${formatBytes(bytesPerSec)}/s`;
}

export function formatEta(secs: number): string {
  if (!secs || secs < 0 || secs >= 8640000) return "";
  if (secs < 60) return `${secs}s`;
  if (secs < 3600) return `${Math.floor(secs / 60)}m ${secs % 60}s`;
  const h = Math.floor(secs / 3600);
  const m = Math.floor((secs % 3600) / 60);
  return `${h}h ${m}m`;
}

export function stateLabel(item: TorrentItem): { text: string; tone: string } {
  if (isCheckingState(item.state)) {
    return {
      text: "Checking",
      tone: "bg-violet-500 text-white border-violet-400/50",
    };
  }
  if (item.progress >= 1) {
    if (isPausedState(item.state)) {
      return { text: "Completed", tone: "bg-emerald-500 text-zinc-950 border-emerald-400/50" };
    }
    return { text: "Seeding", tone: "bg-emerald-500 text-zinc-950 border-emerald-400/50" };
  }
  if (isNotStarted(item)) {
    return { text: "Not Started", tone: "bg-zinc-600 text-zinc-100 border-zinc-500/50" };
  }
  if (isPausedState(item.state)) {
    return { text: "Paused", tone: "bg-amber-400 text-zinc-950 border-amber-300/50" };
  }
  if (item.state === "stalledDL") {
    return { text: "Stalled", tone: "bg-zinc-700 text-zinc-200 border-zinc-600/50" };
  }
  if (item.state === "metaDL") {
    return { text: "Metadata", tone: "bg-sky-400 text-zinc-950 border-sky-300/50" };
  }
  if (item.state === "error" || item.state === "missingFiles") {
    return { text: "Error", tone: "bg-red-500 text-white border-red-400/50" };
  }
  return { text: "Downloading", tone: "bg-sky-500 text-zinc-950 border-sky-400/50" };
}
