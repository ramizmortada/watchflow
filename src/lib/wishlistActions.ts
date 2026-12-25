import { api } from "./api";
import type { DiscoverItem, WantToDownloadItem } from "../types";
import { localMediaIdFromExternalKey } from "./wishlistIdentity";

type DiscoverWishlistTarget = Pick<
  DiscoverItem,
  | "tmdb_id"
  | "in_library_id"
  | "media_type"
  | "title"
  | "year"
  | "overview"
  | "in_wishlist"
>;

/**
 * Adds/removes a Discover or director-page item from Notifying. Local custom
 * titles (no TMDB id) go through the library-id wishlist commands instead of
 * the TMDB-keyed ones.
 */
export async function toggleDiscoverItemWishlist(
  item: DiscoverWishlistTarget,
): Promise<void> {
  const localId = item.tmdb_id > 0 ? null : (item.in_library_id ?? null);
  if (item.in_wishlist) {
    if (localId != null) {
      await api.removeLocalTitleWantToDownload(localId, item.media_type);
    } else {
      await api.removeWantToDownload(item.tmdb_id, item.media_type);
    }
    return;
  }
  if (localId != null) {
    await api.addLocalTitleWantToDownload(localId);
  } else {
    await api.addWantToDownload({
      tmdbId: item.tmdb_id,
      mediaType: item.media_type,
      title: item.title,
      year: item.year,
      overview: item.overview,
    });
  }
}

/** Removes a Notifying row, whether it is TMDB-keyed or a local custom title. */
export async function removeWishlistItem(
  item: Pick<WantToDownloadItem, "tmdb_id" | "external_key" | "media_type">,
): Promise<void> {
  if (item.tmdb_id != null) {
    await api.removeWantToDownload(item.tmdb_id, item.media_type);
    return;
  }
  const localId = localMediaIdFromExternalKey(item.external_key);
  if (localId != null) {
    await api.removeLocalTitleWantToDownload(localId, item.media_type);
  }
}
