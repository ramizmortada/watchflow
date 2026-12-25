import type { ToastContent } from "@/components/ui/toast";
import type { EntryComposerTarget } from "@/components/EntryComposerDialog";
import type {
  DiscoverDetailTarget,
  DiscoverItem,
  ListMediaInput,
  MediaItem,
  PlannedPriority,
  Tier,
  TrackStatus,
  TrackStatusOutcome,
  WantToDownloadItem,
} from "@/types";
import { TIER_CONFIG } from "../lib/tiers.ts";
import { localMediaIdFromExternalKey } from "../lib/wishlistIdentity.ts";

/**
 * Discover/TMDB title resolution and tracking actions (A5).
 * No React, no DOM, no aliased runtime imports: loaded directly by the
 * `node --experimental-strip-types` check harness.
 */

export type DiscoverMediaType = "movie" | "tv";

export interface DiscoverTitleIdentity {
  tmdbId: number | null;
  imdbId: string | null;
  mediaType: DiscoverMediaType;
  title: string;
  year: number | null;
  overview: string | null;
}

export interface DiscoverLibraryRef extends DiscoverTitleIdentity {
  inLibraryId?: number | null;
}

export interface TrackDiscoverParams {
  tmdbId?: number | null;
  imdbId?: string | null;
  mediaType: DiscoverMediaType;
  title: string;
  year?: number | null;
  overview?: string | null;
  status?: TrackStatus;
  wantToWatch?: boolean;
  plannedPriority?: PlannedPriority;
  tier?: Tier;
  toggleFav?: boolean;
}

export interface DiscoverTitleSeed {
  status?: TrackStatus;
  wantToWatch?: boolean;
  plannedPriority?: PlannedPriority;
  tier?: Tier;
  toggleFav?: boolean;
}

export interface DiscoverDetailSource {
  tmdbId: number | null;
  imdbId?: string | null;
  mediaType: string;
  title: string;
  year: number | null;
  posterSrc: string | null;
  overview: string | null;
  director?: string | null;
  genres?: string[];
  runtime?: number | null;
  inLibraryId?: number | null;
}

export interface MediaMenuModel {
  /** Positive row id, or an explicit `in_library_id` not in the loaded list; null otherwise. */
  libraryId: number | null;
  /** Resolved library row only. */
  libraryItem: MediaItem | null;
  discoverItem: DiscoverItem | null;
  identity: DiscoverTitleIdentity;
  director: string | null;
  genres: string[];
  runtime: number | null;
  trackStatus?: TrackStatus;
  wantToWatch: boolean;
  plannedPriority: PlannedPriority | null;
  tier: Tier | null;
  isFavorite: boolean;
  watchStatus: MediaItem["watch_status"];
  posterLocalPath: string | null;
  fileCount: number;
}

export interface ContextMenuRequest {
  x: number;
  y: number;
  item: MediaItem | null;
  discoverItem?: DiscoverItem;
}

export interface TitleActionTarget {
  libraryId: number | null;
  identity: DiscoverTitleIdentity;
  posterLocalPath: string | null;
  trackStatus: TrackStatus | undefined;
  tier: Tier | null;
}

export interface DiscoverTitleActionsApi {
  trackDiscoverTitle: (params: TrackDiscoverParams) => Promise<number>;
  setMediaStatus: (mediaId: number, status: TrackStatus) => Promise<unknown>;
  setPlannedPriority: (
    mediaId: number,
    priority: PlannedPriority | null,
  ) => Promise<unknown>;
  toggleWantToWatch: (mediaId: number) => Promise<unknown>;
  setMediaTier: (mediaId: number, tier: Tier | null) => Promise<TrackStatusOutcome>;
  undoManualCompletion: (mediaId: number) => Promise<unknown>;
  toggleFavorite: (mediaId: number) => Promise<unknown>;
  clearMediaTracking: (mediaId: number) => Promise<unknown>;
}

export interface DiscoverTitleActionsDeps {
  api: DiscoverTitleActionsApi;
  refresh: () => Promise<void>;
  showAppToast: (input: ToastContent) => void;
}

export interface DiscoverTitleActions {
  setTrackStatus: (target: TitleActionTarget, status: TrackStatus) => Promise<void>;
  toggleWantToWatch: (target: TitleActionTarget) => Promise<void>;
  setPlannedPriority: (
    target: TitleActionTarget,
    priority: PlannedPriority | null,
  ) => Promise<void>;
  setTier: (target: TitleActionTarget, tier: Tier | null) => Promise<void>;
  toggleFavorite: (target: TitleActionTarget) => Promise<void>;
  clearTracking: (target: TitleActionTarget) => Promise<void>;
  logEntry: (target: TitleActionTarget) => Promise<EntryComposerTarget>;
  addToListTarget: (target: TitleActionTarget) => {
    items: ListMediaInput[];
    titleLabel?: string;
  };
}

// ----- identity and target builders ---------------------------------------

export function discoverIdentityFromItem(item: DiscoverItem): DiscoverTitleIdentity {
  return {
    tmdbId: item.tmdb_id,
    imdbId: item.imdb_id ?? null,
    mediaType: item.media_type,
    title: item.title,
    year: item.year,
    overview: item.overview,
  };
}

export function discoverIdentityFromTarget(
  target: Pick<
    DiscoverDetailTarget,
    "tmdbId" | "imdbId" | "mediaType" | "title" | "year" | "overview"
  >,
): DiscoverTitleIdentity {
  return {
    tmdbId: target.tmdbId,
    imdbId: target.imdbId ?? null,
    mediaType: target.mediaType,
    title: target.title,
    year: target.year,
    overview: target.overview,
  };
}

export function discoverIdentityFromMediaItem(item: MediaItem): DiscoverTitleIdentity {
  return {
    tmdbId: item.tmdb_id ?? 0,
    imdbId: item.imdb_id ?? null,
    mediaType: item.media_type === "tv" ? "tv" : "movie",
    title: item.title,
    year: item.year,
    overview: item.overview,
  };
}

export function discoverLibraryRefFromItem(item: DiscoverItem): DiscoverLibraryRef {
  return {
    ...discoverIdentityFromItem(item),
    inLibraryId: item.in_library_id,
  };
}

export function discoverLibraryRefFromTarget(
  target: Pick<
    DiscoverDetailTarget,
    "tmdbId" | "imdbId" | "mediaType" | "title" | "year" | "overview" | "inLibraryId"
  >,
): DiscoverLibraryRef {
  return {
    ...discoverIdentityFromTarget(target),
    inLibraryId: target.inLibraryId,
  };
}

export function buildDiscoverDetailTarget(
  source: DiscoverDetailSource,
): DiscoverDetailTarget {
  return {
    tmdbId: source.tmdbId ?? 0,
    imdbId: source.imdbId ?? null,
    mediaType: source.mediaType === "tv" ? "tv" : "movie",
    title: source.title,
    year: source.year,
    posterSrc: source.posterSrc,
    overview: source.overview,
    director: source.director ?? null,
    genres: source.genres ?? [],
    runtime: source.runtime ?? null,
    inLibraryId: source.inLibraryId ?? null,
  };
}

export function discoverDetailTargetFromItem(
  item: DiscoverItem,
  overrides?: { director?: string | null },
): DiscoverDetailTarget {
  return buildDiscoverDetailTarget({
    tmdbId: item.tmdb_id,
    imdbId: item.imdb_id ?? null,
    mediaType: item.media_type,
    title: item.title,
    year: item.year,
    posterSrc: item.poster_url,
    overview: item.overview,
    director:
      overrides?.director !== undefined ? overrides.director : item.director,
    genres: item.genres,
    runtime: item.runtime,
    inLibraryId: item.in_library_id,
  });
}

export function discoverDetailTargetFromWishlistItem(
  item: WantToDownloadItem,
  posterSrc: string | null,
): DiscoverDetailTarget {
  return buildDiscoverDetailTarget({
    tmdbId: item.tmdb_id,
    imdbId: item.imdb_id ?? null,
    mediaType: item.media_type,
    title: item.title,
    year: item.year,
    posterSrc,
    overview: item.overview,
    director: item.director,
    genres: item.genres,
    runtime: item.runtime,
    // Local custom-title wishlist rows point back at their library row.
    inLibraryId: localMediaIdFromExternalKey(item.external_key),
  });
}

// ----- library-row resolution (one rule) ----------------------------------

export function findDiscoverLibraryRow(
  ref: DiscoverLibraryRef,
  items: readonly MediaItem[],
): MediaItem | undefined {
  if (ref.inLibraryId != null) {
    return items.find((i) => i.id === ref.inLibraryId);
  }
  if (ref.imdbId) {
    const imdb = ref.imdbId.toLowerCase();
    return items.find((i) => {
      if (i.media_type !== ref.mediaType) return false;
      const candidate = i.imdb_id;
      return typeof candidate === "string" && candidate.toLowerCase() === imdb;
    });
  }
  if (ref.tmdbId != null && ref.tmdbId > 0) {
    return items.find(
      (i) => i.media_type === ref.mediaType && i.tmdb_id === ref.tmdbId,
    );
  }
  return undefined;
}

export function resolveDiscoverLibraryId(
  ref: DiscoverLibraryRef,
  items: readonly MediaItem[],
): number | null {
  return ref.inLibraryId ?? findDiscoverLibraryRow(ref, items)?.id ?? null;
}

// ----- menu models --------------------------------------------------------

export function mediaMenuModelFromLibrary(
  item: MediaItem,
  discoverItem?: DiscoverItem,
): MediaMenuModel {
  return {
    libraryId: item.id,
    libraryItem: item,
    discoverItem: discoverItem ?? null,
    identity: discoverIdentityFromMediaItem(item),
    director: item.director,
    genres: item.genres,
    runtime: item.runtime,
    trackStatus: item.track_status,
    wantToWatch: Boolean(item.want_to_watch),
    plannedPriority: item.planned_priority ?? null,
    tier: item.tier ?? null,
    isFavorite: Boolean(item.is_favorite),
    watchStatus: item.watch_status,
    posterLocalPath: item.poster_local_path,
    fileCount: item.file_count,
  };
}

export function mediaMenuModelFromDiscover(
  item: DiscoverItem,
  items: readonly MediaItem[],
): MediaMenuModel {
  const row = findDiscoverLibraryRow(discoverLibraryRefFromItem(item), items);
  if (row) {
    return mediaMenuModelFromLibrary(row, item);
  }
  return {
    libraryId: item.in_library_id ?? null,
    libraryItem: null,
    discoverItem: item,
    identity: discoverIdentityFromItem(item),
    director: item.director,
    genres: item.genres,
    runtime: item.runtime,
    trackStatus: item.track_status ?? "none",
    wantToWatch: Boolean(item.want_to_watch || item.track_status === "planned"),
    plannedPriority: item.planned_priority ?? null,
    tier: item.tier ?? null,
    isFavorite: item.tier === "favorite",
    watchStatus: "untracked",
    posterLocalPath: null,
    fileCount: 0,
  };
}

export function mediaMenuModelFromRequest(
  request: ContextMenuRequest,
  items: readonly MediaItem[],
): MediaMenuModel | null {
  if (request.item) {
    return mediaMenuModelFromLibrary(request.item, request.discoverItem);
  }
  if (request.discoverItem) {
    return mediaMenuModelFromDiscover(request.discoverItem, items);
  }
  return null;
}

// ----- track payloads and actions -----------------------------------------

export function discoverTrackParams(
  identity: DiscoverTitleIdentity,
  seed: DiscoverTitleSeed = {},
): TrackDiscoverParams {
  const params: TrackDiscoverParams = {
    tmdbId: identity.tmdbId,
    imdbId: identity.imdbId,
    mediaType: identity.mediaType,
    title: identity.title,
    year: identity.year,
    overview: identity.overview,
  };
  if (seed.status !== undefined) params.status = seed.status;
  if (seed.wantToWatch !== undefined) params.wantToWatch = seed.wantToWatch;
  if (seed.plannedPriority !== undefined) {
    params.plannedPriority = seed.plannedPriority;
  }
  if (seed.tier !== undefined) params.tier = seed.tier;
  if (seed.toggleFav !== undefined) params.toggleFav = seed.toggleFav;
  return params;
}

export async function ensureTrackedId(
  api: Pick<DiscoverTitleActionsApi, "trackDiscoverTitle">,
  target: { libraryId: number | null; identity: DiscoverTitleIdentity },
  seed: DiscoverTitleSeed = {},
): Promise<number> {
  if (target.libraryId != null) return target.libraryId;
  const identity = target.identity;
  if ((identity.tmdbId == null || identity.tmdbId <= 0) && !identity.imdbId) {
    throw new Error("Missing metadata ID");
  }
  return api.trackDiscoverTitle(discoverTrackParams(identity, seed));
}

export function titleActionTargetFromModel(model: MediaMenuModel): TitleActionTarget {
  return {
    libraryId: model.libraryId,
    identity: model.identity,
    posterLocalPath: model.posterLocalPath,
    trackStatus: model.trackStatus,
    tier: model.tier,
  };
}

export function createDiscoverTitleActions({
  api,
  refresh,
  showAppToast,
}: DiscoverTitleActionsDeps): DiscoverTitleActions {
  function trackDiscover(target: TitleActionTarget, seed?: DiscoverTitleSeed) {
    return api.trackDiscoverTitle(discoverTrackParams(target.identity, seed));
  }

  return {
    async setTrackStatus(target, status) {
      if (target.libraryId != null) {
        await api.setMediaStatus(target.libraryId, status);
      } else {
        await trackDiscover(target, { status });
      }
      await refresh();
    },

    async toggleWantToWatch(target) {
      if (target.libraryId != null) {
        await api.toggleWantToWatch(target.libraryId);
      } else {
        await trackDiscover(target, { wantToWatch: true, status: "planned" });
      }
      await refresh();
    },

    async setPlannedPriority(target, priority) {
      if (target.libraryId != null) {
        await api.setPlannedPriority(target.libraryId, priority);
      } else if (priority) {
        await trackDiscover(target, {
          wantToWatch: true,
          status: "planned",
          plannedPriority: priority,
        });
      }
      await refresh();
    },

    async setTier(target, tier) {
      const libraryId = target.libraryId;
      if (libraryId != null) {
        const outcome = await api.setMediaTier(libraryId, tier);
        await refresh();
        if (outcome.can_undo && tier) {
          const count = outcome.added_episodes.length;
          showAppToast({
            message: `Rated ${TIER_CONFIG[tier].label} - Marked Completed, ${count} ${
              count === 1 ? "episode" : "episodes"
            } ticked`,
            actionLabel: "Undo",
            durationMs: 8000,
            onAction: async () => {
              try {
                await api.undoManualCompletion(libraryId);
                await refresh();
              } catch {
                // Toast is gone; the next refresh shows the actual state.
              }
            },
          });
        }
        return;
      }
      if (tier) {
        await trackDiscover(target, { status: "completed", tier });
      }
      await refresh();
    },

    async toggleFavorite(target) {
      if (target.libraryId != null) {
        await api.toggleFavorite(target.libraryId);
        await refresh();
      }
    },

    async clearTracking(target) {
      if (target.libraryId != null) {
        await api.clearMediaTracking(target.libraryId);
        await refresh();
        showAppToast("Tracking cleared");
      }
    },

    async logEntry(target) {
      let targetId = target.libraryId;
      if (targetId == null) {
        targetId = await trackDiscover(target);
        await refresh();
      }
      return {
        mediaItemId: targetId,
        mediaType: target.identity.mediaType === "tv" ? "tv" : "movie",
        title: target.identity.title,
        year: target.identity.year,
        posterLocalPath: target.posterLocalPath,
        currentStatus: target.trackStatus,
        currentTier: target.tier,
      };
    },

    addToListTarget(target) {
      const identity = target.identity;
      if (target.libraryId != null) {
        return {
          items: [{ media_item_id: target.libraryId, title: identity.title }],
          titleLabel: identity.title,
        };
      }
      return {
        items: [
          {
            tmdb_id: identity.tmdbId,
            media_type: identity.mediaType,
            title: identity.title,
            year: identity.year,
            overview: identity.overview,
          },
        ],
        titleLabel: identity.title,
      };
    },
  };
}
