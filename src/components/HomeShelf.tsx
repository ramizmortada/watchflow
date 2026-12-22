import { useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Film, Play, Tv, X } from "lucide-react";
import { api, localImageUrl } from "@/lib/api";
import type { QuickPlayContext } from "@/lib/playback";
import type { NextEpisodeCard, ShelfCard } from "@/types";
import { showAppToast } from "@/components/ui/toast";
import { episodeTag, timeLeftLabel } from "@/lib/utils";

interface HomeShelfProps {
  onQuickPlay: (filePath: string, context?: QuickPlayContext) => void;
  onOpenDetail: (mediaItemId: number) => void;
}

function progressPercent(positionMs: number, durationMs: number | null): number {
  if (!durationMs || durationMs <= 0) return 0;
  return Math.max(0, Math.min(100, (positionMs / durationMs) * 100));
}

function ShelfSection({
  title,
  children,
}: {
  title: string;
  children: React.ReactNode;
}) {
  return (
    <section className="space-y-3">
      <h2 className="text-sm font-medium text-[hsl(var(--foreground))]">
        {title}
      </h2>
      <div className="flex gap-3 overflow-x-auto pb-1">{children}</div>
    </section>
  );
}

function Still({
  backdropPath,
  posterPath,
  mediaType,
}: {
  backdropPath: string | null;
  posterPath: string | null;
  mediaType: "movie" | "tv";
}) {
  const src = localImageUrl(backdropPath) ?? localImageUrl(posterPath);
  if (src) {
    return (
      <img
        src={src}
        alt=""
        loading="lazy"
        decoding="async"
        className="h-full w-full object-cover"
      />
    );
  }
  return (
    <div className="flex h-full w-full items-center justify-center text-[hsl(var(--muted-foreground))]">
      {mediaType === "tv" ? (
        <Tv className="h-8 w-8 opacity-40" />
      ) : (
        <Film className="h-8 w-8 opacity-40" />
      )}
    </div>
  );
}

function PausedCard({
  card,
  dismissing,
  onOpen,
  onDismiss,
}: {
  card: ShelfCard;
  dismissing: boolean;
  onOpen: () => void;
  onDismiss: () => void;
}) {
  const tag = episodeTag(card.media_type, card.season_number, card.episode_number);
  const left = timeLeftLabel(card.position_ms, card.duration_ms);
  const label = left ? `${tag} \u00b7 ${left}` : tag;
  const pct = progressPercent(card.position_ms, card.duration_ms);
  const tooltip = card.episode_title
    ? `${card.title} \u2014 ${card.episode_title}`
    : card.title;

  return (
    <div className="group relative w-60 shrink-0">
      <button
        type="button"
        onClick={onOpen}
        title={tooltip}
        className="flex w-full cursor-pointer flex-col overflow-hidden rounded-xl border border-[hsl(var(--border))] bg-[hsl(var(--card))] text-left transition-colors hover:border-white/20 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[hsl(var(--primary))]"
      >
        <div className="relative aspect-video w-full overflow-hidden bg-zinc-900">
          <Still
            backdropPath={card.backdrop_local_path}
            posterPath={card.poster_local_path}
            mediaType={card.media_type}
          />
          <div className="absolute inset-0 flex items-center justify-center bg-black/25 opacity-0 transition-opacity duration-150 group-hover:opacity-100">
            <span className="flex h-9 w-9 items-center justify-center rounded-full bg-[hsl(var(--primary))] text-[hsl(var(--primary-foreground))]">
              <Play className="ml-0.5 h-4 w-4 fill-current" />
            </span>
          </div>
          {pct > 0 && (
            <div className="pointer-events-none absolute inset-x-0 bottom-0 h-1 bg-black/60">
              <div
                className="h-full bg-[hsl(var(--primary))]"
                style={{ width: `${pct}%` }}
              />
            </div>
          )}
        </div>
        <div className="min-w-0 p-2.5">
          <p className="truncate text-xs font-medium text-[hsl(var(--foreground))]">
            {card.title}
          </p>
          <p className="mt-0.5 truncate text-[11px] tabular-nums text-[hsl(var(--muted-foreground))]">
            {label}
          </p>
        </div>
      </button>
      <button
        type="button"
        aria-label="Remove bookmark"
        title="Remove bookmark"
        disabled={dismissing}
        onClick={(e) => {
          e.stopPropagation();
          onDismiss();
        }}
        className="absolute right-1.5 top-1.5 z-10 flex h-6 w-6 cursor-pointer items-center justify-center rounded-full bg-black/70 text-zinc-200 backdrop-blur-sm transition-colors hover:bg-black/90 hover:text-white disabled:opacity-50"
      >
        <X className="h-3.5 w-3.5" />
      </button>
    </div>
  );
}

function NextEpisodeCardView({
  card,
  onOpen,
}: {
  card: NextEpisodeCard;
  onOpen: () => void;
}) {
  const epCode = episodeTag("tv", card.season_number, card.episode_number);
  const tooltip = card.episode_title
    ? `${card.title} \u2014 ${card.episode_title}`
    : card.title;

  return (
    <div className="group relative w-60 shrink-0">
      <button
        type="button"
        onClick={onOpen}
        title={tooltip}
        className="flex w-full cursor-pointer flex-col overflow-hidden rounded-xl border border-[hsl(var(--border))] bg-[hsl(var(--card))] text-left transition-colors hover:border-white/20 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[hsl(var(--primary))]"
      >
        <div className="relative aspect-video w-full overflow-hidden bg-zinc-900">
          <Still
            backdropPath={card.backdrop_local_path}
            posterPath={card.poster_local_path}
            mediaType="tv"
          />
          <span className="pointer-events-none absolute left-1.5 top-1.5 rounded bg-black/75 px-1.5 py-0.5 text-[10px] font-medium text-zinc-100 backdrop-blur-sm">
            Next Episode
          </span>
          <div className="absolute inset-0 flex items-center justify-center bg-black/25 opacity-0 transition-opacity duration-150 group-hover:opacity-100">
            <span className="flex h-9 w-9 items-center justify-center rounded-full bg-[hsl(var(--primary))] text-[hsl(var(--primary-foreground))]">
              <Play className="ml-0.5 h-4 w-4 fill-current" />
            </span>
          </div>
        </div>
        <div className="min-w-0 p-2.5">
          <p className="truncate text-xs font-medium text-[hsl(var(--foreground))]">
            {card.title}
          </p>
          <p className="mt-0.5 truncate text-[11px] tabular-nums text-[hsl(var(--muted-foreground))]">
            Next Episode {"\u00b7"} {epCode}
          </p>
        </div>
      </button>
    </div>
  );
}

/**
 * Home shelf at the top of the home view (plan 1.6): Continue Watching,
 * Next Episode, Continue Rewatching. Sections are hidden when empty. Paused
 * cards resume their bookmark; clicking plays the local file or opens the
 * title page when it is not on disk. X clears only the bookmark.
 */
export function HomeShelf({ onQuickPlay, onOpenDetail }: HomeShelfProps) {
  const queryClient = useQueryClient();
  const [dismissing, setDismissing] = useState<string | null>(null);

  const { data: shelf } = useQuery({
    // Prefix ["media-list", ...] so every existing ["media-list"] invalidation
    // refreshes the shelf as well.
    queryKey: ["media-list", "home-shelf"],
    queryFn: api.listHomeShelf,
  });

  if (!shelf) return null;
  const { continue_watching, next_episode, continue_rewatching } = shelf;
  if (
    continue_watching.length === 0 &&
    next_episode.length === 0 &&
    continue_rewatching.length === 0
  ) {
    return null;
  }

  async function handleDismiss(card: ShelfCard) {
    const key = `${card.media_item_id}:${card.season_number}:${card.episode_number}`;
    setDismissing(key);
    try {
      await api.dismissBookmark({
        mediaItemId: card.media_item_id,
        seasonNumber: card.season_number,
        episodeNumber: card.episode_number,
      });
      await queryClient.invalidateQueries({ queryKey: ["media-list"] });
      await queryClient.invalidateQueries({ queryKey: ["media-detail"] });
    } catch (err) {
      showAppToast(err instanceof Error ? err.message : String(err));
    } finally {
      setDismissing(null);
    }
  }

  function playOrOpen(
    filePath: string | null,
    mediaItemId: number,
    mediaType: "movie" | "tv",
  ) {
    if (filePath) {
      onQuickPlay(filePath, { libraryId: mediaItemId, mediaType });
    } else {
      onOpenDetail(mediaItemId);
    }
  }

  function renderPaused(card: ShelfCard) {
    const key = `${card.media_item_id}:${card.season_number}:${card.episode_number}`;
    return (
      <PausedCard
        key={key}
        card={card}
        dismissing={dismissing === key}
        onOpen={() => playOrOpen(card.file_path, card.media_item_id, card.media_type)}
        onDismiss={() => handleDismiss(card)}
      />
    );
  }

  return (
    <div className="space-y-6">
      {continue_watching.length > 0 && (
        <ShelfSection title="Continue Watching">
          {continue_watching.map(renderPaused)}
        </ShelfSection>
      )}
      {next_episode.length > 0 && (
        <ShelfSection title="Next Episode">
          {next_episode.map((card) => (
            <NextEpisodeCardView
              key={`${card.media_item_id}:${card.season_number}:${card.episode_number}`}
              card={card}
              onOpen={() => playOrOpen(card.file_path, card.media_item_id, "tv")}
            />
          ))}
        </ShelfSection>
      )}
      {continue_rewatching.length > 0 && (
        <ShelfSection title="Continue Rewatching">
          {continue_rewatching.map(renderPaused)}
        </ShelfSection>
      )}
    </div>
  );
}
