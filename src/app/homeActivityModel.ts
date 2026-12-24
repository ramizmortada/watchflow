import type { CustomListSummary, DiaryEntryItem, MediaItem, WatchedEpisode } from "@/types";

/**
 * Pure selectors for the Home page's recent-activity sections.
 * No React, no DOM, no aliased runtime imports (loaded by check-home-activity.mjs).
 */

function dateValue(value: string | null | undefined): number {
  if (!value) return 0;
  const normalized = value.includes("T") ? value : value.replace(" ", "T");
  const ts = Date.parse(normalized);
  return Number.isFinite(ts) ? ts : 0;
}

/** Newest first by `getDate`, keeping the original order for ties. */
export function sortByDateDesc<T>(
  items: readonly T[],
  getDate: (item: T) => string | null | undefined,
): T[] {
  return items
    .map((item, index) => ({ item, index, at: dateValue(getDate(item)) }))
    .sort((a, b) => b.at - a.at || a.index - b.index)
    .map((entry) => entry.item);
}

export function isCompletedTitle(item: MediaItem): boolean {
  return item.track_status === "completed" || item.watch_status === "watched";
}

/** Recently completed movies and shows together (completed_at, then last watched). */
export function recentlyCompletedTitles(
  items: readonly MediaItem[],
  limit = 12,
): MediaItem[] {
  const completed = items.filter(isCompletedTitle);
  return sortByDateDesc(
    completed,
    (item) => item.completed_at ?? item.last_watched_at ?? item.updated_at ?? item.added_at,
  ).slice(0, limit);
}

/** Most recently watched shows that have ticked episodes, for episode history queries. */
export function recentlyWatchedShows(
  items: readonly MediaItem[],
  limit = 8,
): MediaItem[] {
  return sortByDateDesc(
    items.filter((item) => item.media_type === "tv" && item.watched_episodes > 0),
    (item) => item.last_watched_at ?? item.updated_at ?? item.added_at,
  ).slice(0, limit);
}

export interface EpisodeHistoryItem {
  key: string;
  mediaItemId: number;
  showTitle: string;
  posterLocalPath: string | null;
  seasonNumber: number;
  episodeNumber: number;
  episodeTitle: string | null;
  watchedAt: string;
}

export interface ShowEpisodeHistory {
  media: MediaItem;
  episodes: readonly WatchedEpisode[];
}

/** Flattens watched episodes across shows, newest first. */
export function recentWatchedEpisodes(
  history: readonly ShowEpisodeHistory[],
  limit = 10,
): EpisodeHistoryItem[] {
  const flattened: EpisodeHistoryItem[] = [];
  for (const { media, episodes } of history) {
    for (const ep of episodes) {
      flattened.push({
        key: `${media.id}-${ep.season_number}-${ep.episode_number}`,
        mediaItemId: media.id,
        showTitle: media.title,
        posterLocalPath: media.poster_local_path,
        seasonNumber: ep.season_number,
        episodeNumber: ep.episode_number,
        episodeTitle: ep.episode_title,
        watchedAt: ep.watched_at,
      });
    }
  }
  return sortByDateDesc(flattened, (ep) => ep.watchedAt).slice(0, limit);
}

/** Recent custom lists, newest updated first. */
export function recentLists(
  lists: readonly CustomListSummary[],
  limit = 4,
): CustomListSummary[] {
  return sortByDateDesc(lists, (list) => list.updated_at || list.created_at).slice(0, limit);
}

/** Recent reviews only (reviews can also be flagged via `entry_kind`). */
export function recentReviewItems(
  entries: readonly DiaryEntryItem[],
  limit = 4,
): DiaryEntryItem[] {
  return entries
    .filter((entry) => entry.is_review || entry.entry_kind === "review")
    .slice(0, limit);
}

export function episodeCode(seasonNumber: number, episodeNumber: number): string {
  const s = String(seasonNumber).padStart(2, "0");
  const e = String(episodeNumber).padStart(2, "0");
  return `S${s}E${e}`;
}

export function entryKindLabel(entry: {
  is_review: boolean;
  entry_kind: string;
}): string {
  if (entry.is_review || entry.entry_kind === "review") return "Review";
  if (entry.entry_kind === "note") return "Note";
  return "Log";
}
