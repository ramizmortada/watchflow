import type { QueryClient } from "@tanstack/react-query";
import type { ToastContent, ToastOptions } from "@/components/ui/toast";
import type {
  PlannedPriority,
  Tier,
  TorrentItem,
  TrackStatus,
} from "@/types";
import { TIER_CONFIG } from "../../lib/tiers.ts";

/**
 * Pure title-lifecycle intents for MediaDetailView (S4).
 * No React, no DOM, no aliased runtime imports: loaded directly by the
 * `node --experimental-strip-types` check harness.
 */

// ----- query keys and invalidation sets -----------------------------------

export type TitleQueryKey = readonly unknown[];

export const MEDIA_LIST_KEY = ["media-list"] as const;
export const FILTER_OPTIONS_KEY = ["filter-options"] as const;
export const TITLE_AVAILABILITY_KEY = ["title-availability"] as const;
export const WANT_TO_DOWNLOAD_KEY = ["want-to-download"] as const;
export const DISCOVER_MEDIA_KEY = ["discover-media"] as const;
export const QBT_TORRENTS_KEY = ["qbt-torrents"] as const;
export const DIARY_KEY = ["diary"] as const;
export const ENTRIES_KEY = ["entries"] as const;
export const UNIFIED_DIARY_KEY = ["unified-diary"] as const;
export const ALL_ENTRIES_KEY = ["all-entries"] as const;

export function mediaDetailKey(mediaId: number): readonly ["media-detail", number] {
  return ["media-detail", mediaId] as const;
}

export function watchedEpisodesKey(
  mediaId: number,
): readonly ["watched-episodes", number] {
  return ["watched-episodes", mediaId] as const;
}

export function titleAvailabilityKey(
  mediaType: "movie" | "tv",
  tmdbId: number,
): readonly ["title-availability", "movie" | "tv", number] {
  return ["title-availability", mediaType, tmdbId] as const;
}

/** Invalidation order for `refresh()`: detail/watched, then the shared lists. */
export function titleRefreshKeys(mediaId: number | null): TitleQueryKey[] {
  const keys: TitleQueryKey[] = [];
  if (mediaId !== null) {
    keys.push(mediaDetailKey(mediaId), watchedEpisodesKey(mediaId));
  }
  keys.push(MEDIA_LIST_KEY, FILTER_OPTIONS_KEY);
  return keys;
}

/** Invalidation when clearing tracking removed the title entirely. */
export function clearTrackingGoneKeys(): TitleQueryKey[] {
  return [MEDIA_LIST_KEY, FILTER_OPTIONS_KEY];
}

/** Awaitable invalidations after disk delete, in their original order. */
export function diskDeleteKeys(mediaId: number): TitleQueryKey[] {
  return [
    MEDIA_LIST_KEY,
    FILTER_OPTIONS_KEY,
    QBT_TORRENTS_KEY,
    mediaDetailKey(mediaId),
    DIARY_KEY,
    ENTRIES_KEY,
    UNIFIED_DIARY_KEY,
    ALL_ENTRIES_KEY,
  ];
}

/** Invalidation when disk delete removed the title entirely. */
export function diskDeleteGoneKeys(): TitleQueryKey[] {
  return [MEDIA_LIST_KEY];
}

/** Awaitable invalidations after deleting a custom title. */
export function customTitleDeleteKeys(mediaId: number): TitleQueryKey[] {
  return [
    MEDIA_LIST_KEY,
    FILTER_OPTIONS_KEY,
    mediaDetailKey(mediaId),
    ["person"],
    ["local-people-search"],
    ["director-avatars"],
    DIARY_KEY,
    ENTRIES_KEY,
    UNIFIED_DIARY_KEY,
    ALL_ENTRIES_KEY,
  ];
}

/**
 * Awaitable invalidations after removing a title from the library. Files stay
 * on disk; diary entries survive as detached snapshots unless the caller also
 * deleted them, so every entry and credit-backed view refreshes either way.
 */
export function removeFromLibraryKeys(mediaId: number): TitleQueryKey[] {
  return [
    MEDIA_LIST_KEY,
    FILTER_OPTIONS_KEY,
    mediaDetailKey(mediaId),
    ["ignored-paths"],
    ["person"],
    ["local-people-search"],
    ["director-avatars"],
    ["media-entries", mediaId],
    DIARY_KEY,
    ENTRIES_KEY,
    UNIFIED_DIARY_KEY,
    ALL_ENTRIES_KEY,
    ["custom-lists"],
    ["custom-list-detail"],
    ["lists-for-media"],
    WANT_TO_DOWNLOAD_KEY,
    TITLE_AVAILABILITY_KEY,
    DISCOVER_MEDIA_KEY,
  ];
}

/**
 * Awaitable invalidations after a Fix Match. The chosen match can fold the
 * title into another library row (when the same provider id already exists),
 * so both the old and the surviving id get their detail/watched/entry keys
 * refreshed, and every credit- and link-backed view refreshes too so the
 * change shows up in entries, diary, people and related lists.
 */
export function fixMatchAppliedKeys(
  mediaId: number,
  finalMediaId?: number | null,
): TitleQueryKey[] {
  const ids = [mediaId];
  if (finalMediaId != null && finalMediaId !== mediaId) ids.push(finalMediaId);
  const keys: TitleQueryKey[] = [MEDIA_LIST_KEY, FILTER_OPTIONS_KEY];
  for (const id of ids) {
    keys.push(mediaDetailKey(id), watchedEpisodesKey(id), ["media-entries", id]);
  }
  keys.push(
    ["person"],
    ["local-people-search"],
    ["director-avatars"],
    DIARY_KEY,
    ENTRIES_KEY,
    UNIFIED_DIARY_KEY,
    ALL_ENTRIES_KEY,
    ["custom-lists"],
    ["custom-list-detail"],
    ["lists-for-media"],
    WANT_TO_DOWNLOAD_KEY,
    TITLE_AVAILABILITY_KEY,
    DISCOVER_MEDIA_KEY,
  );
  return keys;
}

/** Invalidation after tracking a Discover title (new library id). */
export function discoverTrackKeys(newId: number): TitleQueryKey[] {
  return [MEDIA_LIST_KEY, TITLE_AVAILABILITY_KEY, mediaDetailKey(newId)];
}

/** Invalidation after toggling the Notify (want-to-download) flag. */
export function notifyKeys(): TitleQueryKey[] {
  return [WANT_TO_DOWNLOAD_KEY, TITLE_AVAILABILITY_KEY, DISCOVER_MEDIA_KEY];
}

/** Invalidation after `ensureTrackedMediaId` creates a library row. */
export function ensureTrackedKeys(): TitleQueryKey[] {
  return [MEDIA_LIST_KEY, TITLE_AVAILABILITY_KEY];
}

/** Awaitable invalidation of each key in order (shared by callers outside). */
export async function invalidateKeys(
  queryClient: QueryClient,
  keys: readonly TitleQueryKey[],
): Promise<void> {
  for (const key of keys) {
    await queryClient.invalidateQueries({ queryKey: key });
  }
}

// ----- copy, messages and outcome builders --------------------------------

export const TRACKING_CLEARED_MESSAGE = "Tracking cleared";
export const REMOVED_FROM_LIBRARY_MESSAGE = "Removed from library";
export const REMOVED_FROM_LIBRARY_ENTRIES_MESSAGE =
  "Removed from library and deleted related entries";
export const CUSTOM_TITLE_DELETED_MESSAGE = "Custom movie deleted";
export const TORRENT_KEEP_FILES_MESSAGE =
  "Removed from Downloads (files kept)";
export const TORRENT_DELETE_FILES_MESSAGE =
  "Deleted torrent and downloaded files";
export const NOTIFY_REMOVED_MESSAGE = "Removed from Notifying";
export const UNDO_TOAST_DURATION_MS = 8000;

export function errorText(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

export function manualCompleteUndoMessage(addedCount: number): string {
  return `Marked Completed — ${addedCount} ${
    addedCount === 1 ? "episode" : "episodes"
  } ticked`;
}

export function rateUndoMessage(tierLabel: string, addedCount: number): string {
  return `Rated ${tierLabel} - Marked Completed, ${addedCount} ${
    addedCount === 1 ? "episode" : "episodes"
  } ticked`;
}

export function torrentRemovalMessage(deleteFiles: boolean): string {
  return deleteFiles
    ? TORRENT_DELETE_FILES_MESSAGE
    : TORRENT_KEEP_FILES_MESSAGE;
}

export function removeFromLibraryMessage(deleteEntries: boolean): string {
  return deleteEntries
    ? REMOVED_FROM_LIBRARY_ENTRIES_MESSAGE
    : REMOVED_FROM_LIBRARY_MESSAGE;
}

export function notifyToggleMessage(
  wasNotifying: boolean,
  mediaType: "movie" | "tv",
): string {
  if (wasNotifying) return NOTIFY_REMOVED_MESSAGE;
  return mediaType === "tv"
    ? "Added to Notifying — you will be notified for new episodes"
    : "Added to Notifying — you will be notified when available";
}

export interface DiskDeleteResult {
  deleted_files: number;
  failed: string[];
}

export function diskDeleteToast(result: DiskDeleteResult): ToastContent {
  if (result.failed.length > 0) {
    const toast: ToastOptions = {
      message: `Deleted files from disk, but ${result.failed.length} file(s) could not be deleted: ${result.failed[0]}`,
      variant: "error",
      durationMs: 8000,
    };
    return toast;
  }
  return `Deleted ${result.deleted_files} file${
    result.deleted_files === 1 ? "" : "s"
  } from disk`;
}

// ----- pure policies -------------------------------------------------------

export function shouldUpdateMood(
  currentMood: string,
  nextMood: string,
): boolean {
  return nextMood !== currentMood;
}

/** Matches the stream hash against the lowercased torrent hash as before. */
export function shouldClearStreamForTorrent(
  sessionHash: string | undefined,
  targetHash: string,
): boolean {
  return sessionHash === targetHash.toLowerCase();
}

/**
 * Old download-options mark-available effect: write the cache only when it is
 * not already true, then fire the backend mark without waiting.
 */
export function markTitleAvailableIfNeeded(
  queryClient: Pick<QueryClient, "getQueryData" | "setQueryData">,
  api: Pick<TitleLifecycleApi, "markTitleAvailable">,
  mediaType: "movie" | "tv",
  tmdbId: number,
): void {
  const key = titleAvailabilityKey(mediaType, tmdbId);
  if (queryClient.getQueryData<boolean>(key) !== true) {
    queryClient.setQueryData(key, true);
  }
  void api.markTitleAvailable(mediaType, tmdbId).catch(() => {});
}

// ----- lifecycle api + intents ---------------------------------------------

export interface TitleStatusOptions {
  wantToWatch?: boolean;
  plannedPriority?: PlannedPriority | null;
}

export interface TitleStatusOutcome {
  added_episodes: readonly unknown[];
  can_undo: boolean;
}

export interface TitleDiscoverIdentity {
  tmdbId: number | null;
  imdbId: string | null;
  mediaType: "movie" | "tv";
  title: string;
  year: number | null;
  overview: string | null;
  /** Library row id for a local custom title (no TMDB id). */
  inLibraryId?: number | null;
}

export interface TrackDiscoverParams {
  tmdbId?: number | null;
  imdbId?: string | null;
  mediaType: "movie" | "tv";
  title: string;
  year?: number | null;
  overview?: string | null;
  status?: TrackStatus;
  wantToWatch?: boolean;
  plannedPriority?: PlannedPriority;
  tier?: Tier;
}

export interface TitleLifecycleApi {
  clearMediaTracking(mediaId: number): Promise<unknown>;
  getMediaDetail(mediaId: number): Promise<unknown>;
  completeTitleManually(
    mediaId: number,
    options?: TitleStatusOptions,
  ): Promise<TitleStatusOutcome>;
  undoManualCompletion(mediaId: number): Promise<unknown>;
  setMediaStatus(
    mediaId: number,
    status: TrackStatus,
    options?: TitleStatusOptions,
  ): Promise<unknown>;
  toggleWantToWatch(
    mediaId: number,
    plannedPriority?: PlannedPriority | null,
  ): Promise<unknown>;
  setPlannedPriority(
    mediaId: number,
    priority: PlannedPriority | null,
  ): Promise<unknown>;
  setMediaTier(mediaId: number, tier: Tier | null): Promise<TitleStatusOutcome>;
  setMood(mediaId: number, mood: string): Promise<unknown>;
  trackDiscoverTitle(params: TrackDiscoverParams): Promise<number>;
  qbtDeleteTorrents(hashes: string[], deleteFiles: boolean): Promise<unknown>;
  deleteMediaFromDisk(mediaIds: number[]): Promise<DiskDeleteResult>;
  deleteCustomTitle(mediaId: number): Promise<unknown>;
  removeMediaItems(
    mediaIds: number[],
    ignoreFiles?: boolean,
    deleteEntries?: boolean,
  ): Promise<unknown>;
  addWantToDownload(params: {
    tmdbId: number;
    mediaType: "movie" | "tv";
    title: string;
    year?: number | null;
    overview?: string | null;
  }): Promise<unknown>;
  removeWantToDownload(
    tmdbId: number,
    mediaType: "movie" | "tv",
  ): Promise<unknown>;
  addLocalTitleWantToDownload(mediaId: number): Promise<unknown>;
  removeLocalTitleWantToDownload(
    mediaId: number,
    mediaType: "movie" | "tv",
  ): Promise<unknown>;
  markTitleAvailable(
    mediaType: "movie" | "tv",
    tmdbId: number,
  ): Promise<unknown>;
}

export interface TitleLifecycleDeps {
  api: TitleLifecycleApi;
  queryClient: QueryClient;
  showToast: (input: ToastContent) => void;
  showAppToast: (input: ToastContent) => void;
  clearStream: () => void;
  getStreamHash: () => string | undefined;
  getEffectiveMediaId: () => number | null;
  isInWishlist: boolean;
  onBack: () => void;
  setTrackedLibraryId: (id: number) => void;
  getDiscoverIdentity: () => TitleDiscoverIdentity;
}

/** Intents invoked by `HeroSection`. */
export interface HeroTitleLifecycle {
  setTitleStatus(
    mediaId: number,
    next: TrackStatus,
    options?: TitleStatusOptions,
  ): Promise<void>;
  setPlannedPriority(
    mediaId: number,
    priority: PlannedPriority | null,
  ): Promise<void>;
  setTier(mediaId: number, tier: Tier | null): Promise<void>;
  setMood(
    mediaId: number,
    currentMood: string,
    nextMood: string,
  ): Promise<void>;
  trackDiscoverStatus(
    next: TrackStatus,
    options?: TitleStatusOptions,
  ): Promise<void>;
  trackDiscoverPlanned(priority: PlannedPriority | null): Promise<void>;
  trackDiscoverTier(tier: Tier | null): Promise<void>;
}

/** Intents invoked by `DetailDialogs`. */
export interface DetailDialogsLifecycle {
  refresh(): Promise<void>;
  removeFromLibrary(
    mediaId: number,
    deleteEntries: boolean,
    closeDialog: () => void,
  ): Promise<void>;
  removeTorrent(
    target: TorrentItem,
    deleteFiles: boolean,
    closeDialog: () => void,
  ): Promise<void>;
  deleteFromDisk(
    mediaId: number,
    matchingTorrents: TorrentItem[],
    closeDialog: () => void,
  ): Promise<void>;
  deleteCustomTitle(mediaId: number, closeDialog: () => void): Promise<void>;
}

export interface TitleLifecycle extends HeroTitleLifecycle, DetailDialogsLifecycle {
  refresh(): Promise<void>;
  ensureTrackedMediaId(): Promise<number | null>;
  toggleNotify(): Promise<void>;
}

export function createTitleLifecycle(
  deps: TitleLifecycleDeps,
): TitleLifecycle {
  const {
    api,
    queryClient,
    showToast,
    showAppToast,
    clearStream,
    getStreamHash,
    getEffectiveMediaId,
    isInWishlist,
    onBack,
    setTrackedLibraryId,
    getDiscoverIdentity,
  } = deps;

  async function refresh(): Promise<void> {
    await invalidateKeys(queryClient, titleRefreshKeys(getEffectiveMediaId()));
  }

  async function mediaStillExists(mediaId: number): Promise<boolean> {
    return api
      .getMediaDetail(mediaId)
      .then(() => true)
      .catch(() => false);
  }

  async function undoManualCompletion(mediaId: number): Promise<void> {
    try {
      await api.undoManualCompletion(mediaId);
      await refresh();
    } catch (err) {
      showToast(errorText(err));
    }
  }

  function showUndoToast(message: string, mediaId: number): void {
    showToast({
      message,
      actionLabel: "Undo",
      durationMs: UNDO_TOAST_DURATION_MS,
      onAction: async () => {
        await undoManualCompletion(mediaId);
      },
    });
  }

  async function setTitleStatus(
    mediaId: number,
    next: TrackStatus,
    options?: TitleStatusOptions,
  ): Promise<void> {
    try {
      if (next === "none") {
        // "Clear Tracking" is the full untrack reset: status, want-to-watch,
        // priority, favorite, tier, ticks, file flags and resume progress.
        // Diary entries stay as snapshots.
        await api.clearMediaTracking(mediaId);
        showAppToast(TRACKING_CLEARED_MESSAGE);
        const stillExists = await mediaStillExists(mediaId);
        if (!stillExists) {
          await invalidateKeys(queryClient, clearTrackingGoneKeys());
          onBack();
          return;
        }
        await refresh();
        return;
      }
      if (next === "completed") {
        // User-initiated Completed ticks the remaining episodes of a TV show
        // and offers Undo.
        const outcome = await api.completeTitleManually(mediaId, options);
        await refresh();
        if (outcome.can_undo) {
          const count = outcome.added_episodes.length;
          showUndoToast(manualCompleteUndoMessage(count), mediaId);
        }
      } else {
        await api.setMediaStatus(mediaId, next, options);
        await refresh();
      }
    } catch (err) {
      showToast(errorText(err));
    }
  }

  async function removeFromLibrary(
    mediaId: number,
    deleteEntries: boolean,
    closeDialog: () => void,
  ): Promise<void> {
    try {
      await api.removeMediaItems([mediaId], true, deleteEntries);
      await invalidateKeys(queryClient, removeFromLibraryKeys(mediaId));
      closeDialog();
      showAppToast(removeFromLibraryMessage(deleteEntries));
      onBack();
    } catch (err) {
      showToast(errorText(err));
    }
  }

  async function setPlannedPriority(
    mediaId: number,
    priority: PlannedPriority | null,
  ): Promise<void> {
    if (priority === null) {
      await api.toggleWantToWatch(mediaId, null);
    } else {
      await api.setPlannedPriority(mediaId, priority);
    }
    await refresh();
  }

  async function setTier(mediaId: number, next: Tier | null): Promise<void> {
    try {
      // Rating a title implies Completed; a TV show ticks its remaining
      // episodes and offers Undo.
      const outcome = await api.setMediaTier(mediaId, next);
      await refresh();
      if (outcome.can_undo && next) {
        const count = outcome.added_episodes.length;
        showUndoToast(rateUndoMessage(TIER_CONFIG[next].label, count), mediaId);
      }
    } catch (err) {
      showToast(errorText(err));
    }
  }

  async function setMood(
    mediaId: number,
    currentMood: string,
    nextMood: string,
  ): Promise<void> {
    if (!shouldUpdateMood(currentMood, nextMood)) return;
    await api.setMood(mediaId, nextMood);
    await refresh();
  }

  async function trackDiscover(
    params: Omit<TrackDiscoverParams, "tmdbId" | "imdbId" | "mediaType" | "title" | "year" | "overview">,
  ): Promise<void> {
    const identity = getDiscoverIdentity();
    if (identity.tmdbId === null) return;
    const newId = await api.trackDiscoverTitle({
      tmdbId: identity.tmdbId,
      imdbId: identity.imdbId,
      mediaType: identity.mediaType,
      title: identity.title,
      year: identity.year,
      overview: identity.overview,
      ...params,
    });
    setTrackedLibraryId(newId);
    await invalidateKeys(queryClient, discoverTrackKeys(newId));
  }

  async function trackDiscoverStatus(
    next: TrackStatus,
    options?: TitleStatusOptions,
  ): Promise<void> {
    if (next === "none") return;
    await trackDiscover({
      status: next,
      wantToWatch: options?.wantToWatch ?? false,
    });
  }

  async function trackDiscoverPlanned(
    priority: PlannedPriority | null,
  ): Promise<void> {
    if (priority === null) return;
    await trackDiscover({
      wantToWatch: true,
      status: "planned",
      plannedPriority: priority,
    });
  }

  async function trackDiscoverTier(next: Tier | null): Promise<void> {
    if (next === null) return;
    await trackDiscover({
      status: "completed",
      tier: next,
    });
  }

  async function toggleNotify(): Promise<void> {
    const identity = getDiscoverIdentity();
    const tmdbId = identity.tmdbId;
    const localId =
      tmdbId !== null && tmdbId > 0 ? null : (identity.inLibraryId ?? null);
    if (tmdbId !== null && tmdbId > 0) {
      try {
        if (isInWishlist) {
          await api.removeWantToDownload(tmdbId, identity.mediaType);
          showToast(NOTIFY_REMOVED_MESSAGE);
        } else {
          await api.addWantToDownload({
            tmdbId,
            mediaType: identity.mediaType,
            title: identity.title,
            year: identity.year,
            overview: identity.overview,
          });
          showToast(notifyToggleMessage(false, identity.mediaType));
        }
        await invalidateKeys(queryClient, notifyKeys());
      } catch (err) {
        showToast(errorText(err));
      }
      return;
    }
    // Local custom titles notify through their library row id.
    if (localId === null) return;
    try {
      if (isInWishlist) {
        await api.removeLocalTitleWantToDownload(localId, identity.mediaType);
        showToast(NOTIFY_REMOVED_MESSAGE);
      } else {
        await api.addLocalTitleWantToDownload(localId);
        showToast(notifyToggleMessage(false, identity.mediaType));
      }
      await invalidateKeys(queryClient, notifyKeys());
    } catch (err) {
      showToast(errorText(err));
    }
  }

  async function ensureTrackedMediaId(): Promise<number | null> {
    const effectiveMediaId = getEffectiveMediaId();
    if (effectiveMediaId !== null) return effectiveMediaId;
    const identity = getDiscoverIdentity();
    if ((identity.tmdbId === null || identity.tmdbId <= 0) && !identity.imdbId) {
      return null;
    }
    const id = await api.trackDiscoverTitle({
      tmdbId: identity.tmdbId,
      imdbId: identity.imdbId,
      mediaType: identity.mediaType,
      title: identity.title,
      year: identity.year,
      overview: identity.overview,
    });
    await invalidateKeys(queryClient, ensureTrackedKeys());
    return id;
  }

  async function removeTorrent(
    target: TorrentItem,
    deleteFiles: boolean,
    closeDialog: () => void,
  ): Promise<void> {
    try {
      await api.qbtDeleteTorrents([target.hash], deleteFiles);
      if (shouldClearStreamForTorrent(getStreamHash(), target.hash)) {
        clearStream();
      }
      closeDialog();
      void queryClient.invalidateQueries({ queryKey: QBT_TORRENTS_KEY });
      showToast(torrentRemovalMessage(deleteFiles));
    } catch (err) {
      showToast(errorText(err));
    }
  }

  async function deleteFromDisk(
    mediaId: number,
    matchingTorrents: TorrentItem[],
    closeDialog: () => void,
  ): Promise<void> {
    try {
      if (matchingTorrents.length > 0) {
        await api.qbtDeleteTorrents(
          matchingTorrents.map((t) => t.hash),
          true,
        );
      }
      const result = await api.deleteMediaFromDisk([mediaId]);
      await invalidateKeys(queryClient, diskDeleteKeys(mediaId));
      closeDialog();
      showAppToast(diskDeleteToast(result));
      // Delete from Disk is files-only: the title and its tracking stay
      // unless it had nothing else on it.
      const stillExists = await mediaStillExists(mediaId);
      if (!stillExists) {
        await invalidateKeys(queryClient, diskDeleteGoneKeys());
        onBack();
      } else {
        await refresh();
      }
    } catch (err) {
      showToast(errorText(err));
    }
  }

  async function deleteCustomTitle(
    mediaId: number,
    closeDialog: () => void,
  ): Promise<void> {
    try {
      await api.deleteCustomTitle(mediaId);
      await invalidateKeys(queryClient, customTitleDeleteKeys(mediaId));
      closeDialog();
      showAppToast(CUSTOM_TITLE_DELETED_MESSAGE);
      onBack();
    } catch (err) {
      showToast(errorText(err));
    }
  }

  return {
    refresh,
    ensureTrackedMediaId,
    toggleNotify,
    setTitleStatus,
    removeFromLibrary,
    setPlannedPriority,
    setTier,
    setMood,
    trackDiscoverStatus,
    trackDiscoverPlanned,
    trackDiscoverTier,
    removeTorrent,
    deleteFromDisk,
    deleteCustomTitle,
  };
}
