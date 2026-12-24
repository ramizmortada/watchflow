import type { MediaItem, ScanProgress } from "@/types";
import type { EntryComposerTarget } from "@/components/EntryComposerDialog";

/**
 * Pure event policy for App-level listeners (A4): event-driven query keys and
 * invalidation order, scan-progress actions (silent-scan rules and throttling),
 * player payload parsing, and the entry-composer target built from a detail
 * item. No React or DOM; only type-only aliased imports, erased by Node
 * strip-types, so the module loads directly in the check harness.
 */

export type QueryKey = readonly unknown[];

export const MEDIA_LIST_KEY = ["media-list"] as const;
export const FILTER_OPTIONS_KEY = ["filter-options"] as const;
export const MEDIA_DETAIL_KEY = ["media-detail"] as const;
export const WANT_TO_DOWNLOAD_KEY = ["want-to-download"] as const;
export const QBT_TORRENTS_KEY = ["qbt-torrents"] as const;

export const LIBRARY_FS_DEBOUNCE_MS = 2000;
export const SILENT_SCAN_NOTHING_CHANGED_FRAGMENT =
  "(0 new, 0 matched on TMDB)";

export type SettingsFocusSection = "torrents" | "yts" | "controls";

/** Invalidation after scan progress / scan completion. */
export function scanProgressRefreshKeys(): QueryKey[] {
  return [MEDIA_LIST_KEY, FILTER_OPTIONS_KEY];
}

/** Invalidation when background language/country backfill finishes. */
export function libraryFacetsRefreshKeys(): QueryKey[] {
  return [MEDIA_LIST_KEY, WANT_TO_DOWNLOAD_KEY];
}

/** Invalidation when qBittorrent finishes syncing the library. */
export function qbtLibrarySyncedRefreshKeys(): QueryKey[] {
  return [MEDIA_LIST_KEY, MEDIA_DETAIL_KEY, FILTER_OPTIONS_KEY];
}

/** Invalidation after a torrent-completion silent auto-scan resolves. */
export function qbtAutoScanRefreshKeys(): QueryKey[] {
  return [MEDIA_DETAIL_KEY, QBT_TORRENTS_KEY];
}

export type ScanProgressAction =
  | { type: "invalidate"; keys: QueryKey[] }
  | { type: "show"; notice: ScanProgress }
  | { type: "clear" };

/**
 * Ordered effects of one `scan-progress` payload. Silent scanning is ignored;
 * silent done invalidates then clears only for the nothing-changed payload;
 * matching invalidates every fourth update (including the first); done
 * invalidates after showing. Exact ordering and counts match the old listener.
 */
export function scanProgressActions(
  progress: ScanProgress,
  silent: boolean,
): ScanProgressAction[] {
  const actions: ScanProgressAction[] = [];

  if (silent) {
    if (progress.stage === "scanning") {
      return actions;
    }
    if (progress.stage === "done") {
      actions.push({ type: "invalidate", keys: scanProgressRefreshKeys() });
      const nothingChanged =
        progress.total === 0 &&
        progress.message.includes(SILENT_SCAN_NOTHING_CHANGED_FRAGMENT);
      if (nothingChanged) {
        actions.push({ type: "clear" });
        return actions;
      }
    }
  }

  actions.push({ type: "show", notice: progress });
  if (
    progress.stage === "matching" &&
    (progress.current === 0 || progress.current % 4 === 0)
  ) {
    actions.push({ type: "invalidate", keys: scanProgressRefreshKeys() });
  }
  if (progress.stage === "done") {
    actions.push({ type: "invalidate", keys: scanProgressRefreshKeys() });
  }
  return actions;
}

export function playerOpenTitleId(
  payload: { mediaItemId?: number | null } | null | undefined,
): number | null {
  const mediaItemId = payload?.mediaItemId;
  return mediaItemId == null ? null : mediaItemId;
}

export function playerSettingsSection(
  payload: { section?: string | null } | null | undefined,
): SettingsFocusSection | undefined {
  const section = payload?.section;
  return section === "torrents" || section === "yts" || section === "controls"
    ? section
    : undefined;
}

export interface EpisodeDownloadRequest {
  mediaItemId: number;
  season: number;
  episode: number;
}

export function playerEpisodeDownloadRequest(
  payload:
    | {
        mediaItemId?: number | null;
        season?: number | null;
        episode?: number | null;
      }
    | null
    | undefined,
): EpisodeDownloadRequest | null {
  const { mediaItemId, season, episode } = payload ?? {};
  if (mediaItemId == null || season == null || episode == null) return null;
  return { mediaItemId, season, episode };
}

export function playerStreamClosedMessage(paused: boolean | undefined): string {
  return paused
    ? "Download stays paused in Downloads"
    : "Download continues in Downloads";
}

export function entryComposerTargetFromMedia(
  item: MediaItem,
): EntryComposerTarget {
  return {
    mediaItemId: item.id,
    mediaType: item.media_type === "tv" ? "tv" : "movie",
    title: item.title,
    year: item.year,
    posterLocalPath: item.poster_local_path,
    currentStatus: item.track_status,
    currentTier: item.tier,
  };
}
