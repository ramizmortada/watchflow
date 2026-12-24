import { useMemo } from "react";
import { useQueries, useQuery } from "@tanstack/react-query";
import { Film, Tv } from "lucide-react";
import { api, localImageUrl } from "@/lib/api";
import { formatShareDate } from "@/lib/shareImage";
import type { MediaItem } from "@/types";
import { Button } from "@/components/ui/button";
import { EntryCard } from "@/components/EntryCard";
import { ListSummaryCard } from "@/components/ListSummaryCard";
import { cn } from "@/lib/utils";
import {
  episodeCode,
  recentLists,
  recentReviewItems,
  recentWatchedEpisodes,
  recentlyWatchedShows,
  type EpisodeHistoryItem,
} from "@/app/homeActivityModel";

const RECENT_EPISODE_SHOWS = 8;
const RECENT_EPISODES_LIMIT = 8;
const RECENT_LISTS_LIMIT = 4;
const RECENT_REVIEWS_LIMIT = 4;

export interface HomeActivityProps {
  allItems: MediaItem[];
  onOpenDetail: (mediaItemId: number, entryId?: number) => void;
  onOpenList: (listId: number) => void;
  onOpenLists: () => void;
  onOpenEntries: () => void;
}

function SectionHeader({
  title,
  actionLabel,
  onAction,
}: {
  title: string;
  actionLabel: string;
  onAction: () => void;
}) {
  return (
    <div className="flex items-center justify-between">
      <h2 className="text-sm font-medium text-[hsl(var(--foreground))]">{title}</h2>
      <Button variant="ghost" size="sm" onClick={onAction}>
        {actionLabel}
      </Button>
    </div>
  );
}

function PosterThumb({
  path,
  title,
  mediaType,
  className,
}: {
  path: string | null;
  title: string;
  mediaType?: "movie" | "tv";
  className?: string;
}) {
  const url = localImageUrl(path);
  if (url) {
    return (
      <img
        src={url}
        alt={title}
        loading="lazy"
        className={cn("h-full w-full object-cover", className)}
      />
    );
  }
  const Icon = mediaType === "tv" ? Tv : Film;
  return (
    <div
      className={cn(
        "flex h-full w-full items-center justify-center text-[hsl(var(--muted-foreground))]",
        className,
      )}
    >
      <Icon className="h-4 w-4" />
    </div>
  );
}

function EpisodeRow({
  episode,
  onOpen,
}: {
  episode: EpisodeHistoryItem;
  onOpen: () => void;
}) {
  return (
    <button
      type="button"
      onClick={onOpen}
      className="flex w-full items-center gap-3 rounded-xl border border-[hsl(var(--border))] bg-[hsl(var(--card))]/60 p-2.5 text-left transition-colors hover:border-white/20 cursor-pointer"
    >
      <div className="h-14 w-10 shrink-0 overflow-hidden rounded-md border border-[hsl(var(--border))] bg-[hsl(var(--background))]">
        <PosterThumb path={episode.posterLocalPath} title={episode.showTitle} mediaType="tv" />
      </div>
      <div className="min-w-0 flex-1">
        <div className="flex items-center gap-1.5">
          <span className="truncate text-sm font-medium text-[hsl(var(--foreground))]">
            {episode.showTitle}
          </span>
          <span className="shrink-0 rounded border border-[hsl(var(--border))] bg-[hsl(var(--background))] px-1.5 py-0.5 font-mono text-[10px] font-medium text-[hsl(var(--muted-foreground))]">
            {episodeCode(episode.seasonNumber, episode.episodeNumber)}
          </span>
        </div>
        <p className="mt-0.5 truncate text-xs text-[hsl(var(--muted-foreground))]">
          {episode.episodeTitle || `Episode ${episode.episodeNumber}`}
        </p>
      </div>
      <span className="shrink-0 font-mono text-[11px] tabular-nums text-[hsl(var(--muted-foreground))]">
        {formatShareDate(episode.watchedAt.slice(0, 10), "day")}
      </span>
    </button>
  );
}

export function HomeActivity({
  allItems,
  onOpenDetail,
  onOpenList,
  onOpenLists,
  onOpenEntries,
}: HomeActivityProps) {
  const { data: lists = [] } = useQuery({
    queryKey: ["custom-lists"],
    queryFn: () => api.listCustomLists(),
  });
  const { data: entries = [] } = useQuery({
    queryKey: ["entries", "all", "all", "all", "all", "newest"],
    queryFn: () =>
      api.listAllEntries({
        media_type: "all",
        entry_type: "all",
        status: undefined,
        tier: "all",
        sort_by: "newest",
      }),
  });

  const recentListItems = useMemo(
    () => recentLists(lists, RECENT_LISTS_LIMIT),
    [lists],
  );
  const recentReviews = useMemo(
    () => recentReviewItems(entries, RECENT_REVIEWS_LIMIT),
    [entries],
  );

  // Recently watched episodes: fetch per-show histories for the most recently
  // watched shows with ticked episodes (reuses each show's watched-episodes cache).
  const episodeShows = useMemo(
    () => recentlyWatchedShows(allItems, RECENT_EPISODE_SHOWS),
    [allItems],
  );
  const episodeQueries = useQueries({
    queries: episodeShows.map((show) => ({
      queryKey: ["watched-episodes", show.id],
      queryFn: () => api.getWatchedEpisodes(show.id),
    })),
  });
  // Cheap flatten/sort over at most RECENT_EPISODE_SHOWS shows, so it runs on
  // each render without needing a hand-rolled dependency list for useQueries.
  const recentEpisodes = recentWatchedEpisodes(
    episodeShows.map((media, idx) => ({
      media,
      episodes: episodeQueries[idx]?.data ?? [],
    })),
    RECENT_EPISODES_LIMIT,
  );

  if (recentEpisodes.length === 0 && recentListItems.length === 0 && recentReviews.length === 0) {
    return null;
  }

  return (
    <div className="space-y-8">
      {recentEpisodes.length > 0 && (
        <section className="space-y-3">
          <h2 className="text-sm font-medium text-[hsl(var(--foreground))]">
            Recently Watched Episodes
          </h2>
          <div className="grid grid-cols-1 gap-2 lg:grid-cols-2">
            {recentEpisodes.map((episode) => (
              <EpisodeRow
                key={episode.key}
                episode={episode}
                onOpen={() => onOpenDetail(episode.mediaItemId)}
              />
            ))}
          </div>
        </section>
      )}

      {recentListItems.length > 0 && (
        <section className="space-y-3">
          <SectionHeader
            title="Recent Lists"
            actionLabel="View all"
            onAction={onOpenLists}
          />
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4">
            {recentListItems.map((list) => (
              <ListSummaryCard key={list.id} list={list} onOpen={onOpenList} />
            ))}
          </div>
        </section>
      )}

      {recentReviews.length > 0 && (
        <section className="space-y-3">
          <SectionHeader
            title="Recent Reviews"
            actionLabel="View all"
            onAction={onOpenEntries}
          />
          <div className="columns-1 gap-4 space-y-4 md:columns-2 xl:columns-3">
            {recentReviews.map((entry) => (
              <EntryCard
                key={entry.id}
                item={entry}
                onOpen={onOpenDetail}
                clampBody
              />
            ))}
          </div>
        </section>
      )}
    </div>
  );
}
