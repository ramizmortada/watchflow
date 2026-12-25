import type { DiscoverItem, WantToDownloadItem } from "../types";

/**
 * Local custom-title wishlist rows have no TMDB id. They are keyed by
 * `media:{library_id}` (same as the backend) and use `-library_id` as an
 * availability sentinel in the TMDB-keyed availability APIs.
 */
export function localMediaIdFromExternalKey(
  externalKey: string | null | undefined,
): number | null {
  const match = /^media:(\d+)$/.exec((externalKey ?? "").trim());
  if (!match) return null;
  const id = Number(match[1]);
  return Number.isFinite(id) && id > 0 ? id : null;
}

/** Stable list key for a Notifying row (TMDB or local custom title). */
export function wishlistItemKey(
  item: Pick<WantToDownloadItem, "tmdb_id" | "external_key" | "id" | "media_type">,
): string {
  return `${item.tmdb_id ?? item.external_key ?? item.id}-${item.media_type}`;
}

/** Positive TMDB id, or `-libraryId` sentinel for local custom titles. */
export function availabilityKeyId(
  tmdbId: number | null | undefined,
  libraryId?: number | null,
): number | null {
  if (tmdbId != null && tmdbId > 0) return tmdbId;
  if (libraryId != null && libraryId > 0) return -libraryId;
  return null;
}

/** Toggle-state key shared by Discover/director cards and their handlers. */
export function discoverWishlistToggleKey(
  item: Pick<DiscoverItem, "media_type" | "tmdb_id" | "in_library_id">,
): string {
  const id =
    item.tmdb_id > 0
      ? `${item.tmdb_id}`
      : item.in_library_id != null
        ? `lib-${item.in_library_id}`
        : `${item.tmdb_id}`;
  return `${item.media_type}-${id}`;
}
