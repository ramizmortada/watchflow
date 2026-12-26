import type React from "react";
import { useEffect, useState } from "react";
import {
  Bell,
  BellRing,
  Check,
  Download,
  Film,
  Library,
  Loader2,
  Play,
  Tv,
} from "lucide-react";
import { localImageUrl } from "@/lib/api";
import {
  libraryPlayLabel,
  libraryPlayTarget,
  type QuickPlayContext,
} from "@/lib/playback";
import { isItemUntracked } from "@/lib/mediaStatus";
import { useTitleAvailability } from "@/lib/useTitleAvailability";
import {
  availabilityKeyId,
  localMediaIdFromExternalKey,
} from "@/lib/wishlistIdentity";
import type {
  DiscoverItem,
  MediaItem,
  PlannedPriority,
  Tier,
  TorrentItem,
  TrackStatus,
  WantToDownloadItem,
} from "@/types";
import { Button } from "@/components/ui/button";
import { CardBadge } from "@/components/ui/card-badge";
import { MediaTypeBadge } from "@/components/ui/media-type-badge";
import {
  StorageStateBadge,
  type StorageAvailability,
} from "@/components/ui/storage-state-badge";
import { TrackStatusIconBadge } from "@/components/ui/tier-badge";
import { SELECTION_CARD_RING, selectionCheckClasses } from "@/components/ui/selection-check";
import { Tooltip } from "@/components/ui/tooltip";
import { cn, formatDuration } from "@/lib/utils";

/**
 * Normalized card model. Every source (library, Discover, Notifying list)
 * is adapted into this so the single card renders consistent badges and
 * storage state everywhere.
 */
export interface CardMedia {
  libraryId: number | null;
  tmdbId: number | null;
  imdbId?: string | null;
  mediaType: "movie" | "tv";
  title: string;
  year: number | null;
  director: string | null;
  genres: string[];
  runtime: number | null;
  posterUrl: string | null;
  onDisk: boolean;
  inWishlist: boolean;
  trackStatus: TrackStatus | null;
  wantToWatch: boolean;
  plannedPriority: PlannedPriority | null;
  tier: Tier | null;
  untracked: boolean;
  watchedEpisodes?: number;
  totalEpisodes?: number;
  nextEpisodeLabel?: string | null;
  playTarget?: string | null;
  /** Tooltip for the play button: Resume · time left / Play again / Play SxEy / Play. */
  playLabel?: string | null;
}

export function mediaFromLibraryItem(
  item: MediaItem,
  opts?: { inWishlist?: boolean },
): CardMedia {
  const trackStatus: TrackStatus =
    item.track_status ??
    (item.watch_status === "watched"
      ? "completed"
      : item.watch_status === "watching"
        ? "in_progress"
        : "none");
  return {
    libraryId: item.id,
    tmdbId: item.tmdb_id,
    imdbId: item.imdb_id ?? null,
    mediaType: item.media_type,
    title: item.title,
    year: item.year,
    director: item.director,
    genres: item.genres,
    runtime: item.runtime,
    posterUrl: localImageUrl(item.poster_local_path),
    onDisk: item.file_count > 0,
    inWishlist: Boolean(opts?.inWishlist),
    trackStatus,
    wantToWatch: Boolean(item.want_to_watch),
    plannedPriority: item.planned_priority ?? null,
    tier: item.tier ?? null,
    untracked: isItemUntracked(item),
    watchedEpisodes: item.watched_episodes,
    totalEpisodes: item.total_episodes,
    nextEpisodeLabel: item.next_episode_label,
    playTarget: libraryPlayTarget(item),
    playLabel: libraryPlayLabel(item),
  };
}

export function mediaFromDiscoverItem(item: DiscoverItem): CardMedia {
  return {
    libraryId: item.in_library_id ?? null,
    tmdbId: item.tmdb_id,
    imdbId: item.imdb_id ?? null,
    mediaType: item.media_type === "tv" ? "tv" : "movie",
    title: item.title,
    year: item.year,
    director: item.director,
    genres: item.genres,
    runtime: item.runtime,
    posterUrl: localImageUrl(item.poster_local_path ?? null) ?? item.poster_url,
    onDisk: Boolean(item.on_disk),
    inWishlist: Boolean(item.in_wishlist),
    trackStatus: item.track_status ?? "none",
    wantToWatch: Boolean(item.want_to_watch),
    plannedPriority: item.planned_priority ?? null,
    tier: item.tier ?? null,
    untracked: Boolean(
      item.on_disk &&
        (!item.track_status || item.track_status === "none") &&
        !item.want_to_watch &&
        !item.tier,
    ),
  };
}

export function mediaFromWishlistItem(item: WantToDownloadItem): CardMedia {
  return {
    libraryId: localMediaIdFromExternalKey(item.external_key),
    tmdbId: item.tmdb_id,
    mediaType: item.media_type === "tv" ? "tv" : "movie",
    title: item.title,
    year: item.year,
    director: item.director,
    genres: item.genres ?? [],
    runtime: item.runtime,
    posterUrl: localImageUrl(item.poster_local_path),
    onDisk: false,
    // The Notifying list is already "notifying" as a whole; showing the
    // actionable state (Available / Upcoming / Check availability) is more useful.
    inWishlist: false,
    trackStatus: "none",
    wantToWatch: false,
    plannedPriority: null,
    tier: null,
    untracked: false,
  };
}

export interface MediaCardProps {
  media: CardMedia;
  downloadMatch?: TorrentItem;
  /** Availability already known by the caller (YTS results, Notifying list). */
  availabilityOverride?: StorageAvailability;
  dimWatched?: boolean;
  selectionMode?: boolean;
  selected?: boolean;
  /** Ranked-list order number, shown above the runtime chip on the poster. */
  rankNumber?: number;
  onToggleSelect?: (shiftKey?: boolean) => void;
  onSelect: () => void;
  /** Shows an "Open in Library" footer button on on-disk titles (Discover, director, YTS pages). */
  onOpenLibrary?: () => void;
  onQuickPlay?: (filePath: string, context?: QuickPlayContext) => void;
  onContextMenu?: (e: React.MouseEvent) => void;
  onSelectYear?: (year: number) => void;
  onSelectDirector?: (director: string) => void;
  onToggleGenre?: (genre: string) => void;
  selectedGenres?: string[];
  onToggleWishlist?: () => void;
  isTogglingWishlist?: boolean;
  /** Custom footer content (e.g. the Notifying list's remove button). */
  footer?: React.ReactNode;
  className?: string;
}

/**
 * The single media card used by the library grid, home shelves, Discover,
 * director pages, YTS search, and the Notifying list.
 */
export function MediaCard({
  media,
  downloadMatch,
  availabilityOverride,
  dimWatched = false,
  selectionMode = false,
  selected = false,
  rankNumber,
  onToggleSelect,
  onSelect,
  onOpenLibrary,
  onQuickPlay,
  onContextMenu,
  onSelectYear,
  onSelectDirector,
  onToggleGenre,
  selectedGenres = [],
  onToggleWishlist,
  isTogglingWishlist = false,
  footer,
  className,
}: MediaCardProps) {
  const isCompleted = media.trackStatus === "completed";

  // Custom titles have no TMDB id; use the local library id sentinel so each
  // one is checked and cached individually instead of sharing a `0` key.
  const availabilityId = availabilityKeyId(media.tmdbId, media.libraryId);
  const availability = useTitleAvailability({
    tmdbId: availabilityId,
    imdbId: media.imdbId,
    mediaType: media.mediaType,
    title: media.title,
    year: media.year,
    enabled: !media.onDisk && !media.inWishlist && !downloadMatch,
    override: availabilityOverride,
  });

  function handleClick(e: React.MouseEvent) {
    if ((e.ctrlKey || e.metaKey || e.shiftKey || selectionMode) && onToggleSelect) {
      e.preventDefault();
      e.stopPropagation();
      onToggleSelect(e.shiftKey);
      return;
    }
    onSelect();
  }

  const [posterFailed, setPosterFailed] = useState(false);
  useEffect(() => {
    setPosterFailed(false);
  }, [media.posterUrl]);

  const hasYear = media.year !== null && media.year > 0;
  const needsAvailabilityCheck =
    availabilityId != null &&
    !media.onDisk &&
    !media.inWishlist &&
    !downloadMatch &&
    (availability === "not_available" || availability === undefined);
  const metaFallback =
    media.tmdbId == null
      ? media.mediaType === "tv"
        ? `${media.watchedEpisodes ?? 0}/${media.totalEpisodes ?? 0} episodes`
        : "Local Video"
      : "TBA";

  return (
    <div
      data-availability-card="true"
      data-availability-needs-check={needsAvailabilityCheck ? "true" : "false"}
      data-availability-tmdb-id={availabilityId ?? ""}
      data-availability-imdb-id={media.imdbId ?? ""}
      data-availability-media-type={media.mediaType}
      data-availability-title={media.title}
      data-availability-year={hasYear ? media.year : ""}
      data-selection-surface=""
      onClick={handleClick}
      onContextMenu={(e) => {
        if (onContextMenu) {
          e.preventDefault();
          onContextMenu(e);
        }
      }}
      className={cn(
        "group relative flex select-none flex-col overflow-hidden rounded-xl border bg-[hsl(var(--card))] transition-[colors,opacity] duration-150 ease-[cubic-bezier(0.22,1,0.36,1)] cursor-pointer",
        selected
          ? SELECTION_CARD_RING
          : media.untracked && media.onDisk
            ? "border-dashed border-white/25 hover:border-white/40"
            : "border-[hsl(var(--border))] hover:border-white/20",
        dimWatched && isCompleted && "opacity-45 hover:opacity-100",
        className,
      )}
    >
      <div className="relative aspect-[2/3] w-full overflow-hidden isolate bg-[hsl(var(--card))]">
        {media.posterUrl && !posterFailed ? (
          <img
            src={media.posterUrl}
            alt={media.title}
            loading="lazy"
            decoding="async"
            onError={() => setPosterFailed(true)}
            className="block h-full w-full object-cover"
          />
        ) : (
          <div className="flex h-full w-full flex-col items-center justify-center gap-2 p-4 text-center text-[hsl(var(--muted-foreground))]">
            {media.mediaType === "tv" ? (
              <Tv className="h-10 w-10 opacity-40" />
            ) : (
              <Film className="h-10 w-10 opacity-40" />
            )}
            <span className="line-clamp-2 text-xs font-medium">
              {media.title}
            </span>
          </div>
        )}

        {/* Top badges / selection checkbox */}
        <div className="absolute inset-x-2 top-2 flex items-center justify-between gap-1">
          <div className="flex items-center gap-1">
            {(selectionMode || selected) && onToggleSelect && (
              <button
                type="button"
                onClick={(e) => {
                  e.stopPropagation();
                  onToggleSelect(e.shiftKey);
                }}
                className={cn(
                  selectionCheckClasses(selected),
                  "h-5 w-5 cursor-pointer",
                )}
              >
                <Check className="h-3 w-3" strokeWidth={2.5} />
              </button>
            )}
            <MediaTypeBadge mediaType={media.mediaType} />
            <TrackStatusIconBadge
              status={media.trackStatus}
              wantToWatch={media.wantToWatch}
              plannedPriority={media.plannedPriority}
              tier={media.tier}
              untracked={media.untracked}
              mediaType={media.mediaType}
            />
          </div>
          {media.mediaType === "tv" && (media.totalEpisodes ?? 0) > 0 && (
            <CardBadge className="shrink-0">
              {media.watchedEpisodes ?? 0}/{media.totalEpisodes}
            </CardBadge>
          )}
        </div>

        {/* Hover play overlay (only when the title has something playable) */}
        {!selectionMode && media.playTarget && onQuickPlay && (
          <div className="absolute -inset-px flex items-center justify-center bg-black/45 opacity-0 transition-opacity duration-150 ease-[cubic-bezier(0.22,1,0.36,1)] group-hover:opacity-100">
            <Tooltip
              content={
                media.playLabel ??
                (media.nextEpisodeLabel
                  ? `Play ${media.nextEpisodeLabel}`
                  : "Play")
              }
              side="top"
            >
              <button
                type="button"
                onClick={(e) => {
                  e.stopPropagation();
                  onQuickPlay(media.playTarget as string, {
                    libraryId: media.libraryId,
                    mediaType: media.mediaType,
                  });
                }}
                className="flex h-11 w-11 items-center justify-center rounded-full bg-[hsl(var(--primary))] text-[hsl(var(--primary-foreground))] shadow-[inset_0_1px_0_rgba(255,255,255,0.2)] transition-transform duration-150 active:scale-[0.96] cursor-pointer"
              >
                <Play className="h-5 w-5 fill-current ml-0.5" />
              </button>
            </Tooltip>
          </div>
        )}

        {/* Ranked-list order number: sits above the runtime chip so it stays
            clear of the type/status icons (top-left) and the remove button /
            episode count (top-right). */}
        {rankNumber !== undefined && (
          <div className="pointer-events-none absolute bottom-9 left-2.5 z-20 rounded-md bg-black/80 px-1.5 py-0.5 font-mono text-[11px] font-bold text-amber-300 shadow">
            #{rankNumber}
          </div>
        )}

        {/* Bottom runtime / TV progress (left) & intelligent storage state (right) */}
        <div className="absolute inset-x-0 -bottom-px bg-gradient-to-t from-black/90 via-black/45 to-transparent p-2.5 pt-8">
          <div className="flex items-center justify-between gap-1 text-[10px] text-zinc-200 tabular-nums">
            <div className="flex min-w-0 items-center gap-1">
              {media.mediaType === "tv" && media.nextEpisodeLabel && (
                <CardBadge tone="primary" className="min-w-0">
                  <span className="truncate">{media.nextEpisodeLabel}</span>
                </CardBadge>
              )}
              {media.runtime != null && media.runtime > 0 && (
                <CardBadge className="shrink-0">
                  {formatDuration(media.runtime)}
                </CardBadge>
              )}
            </div>
            <StorageStateBadge
              onDisk={media.onDisk}
              notifying={media.inWishlist}
              downloadMatch={downloadMatch}
              availability={availability}
              className="shrink-0 text-[10px]"
            />
          </div>
        </div>
      </div>

      <div className="flex flex-1 flex-col justify-between p-3 space-y-2.5">
        <div>
          <Tooltip content={media.title} side="top" className="block" multiline>
            <h3 className="cursor-pointer text-sm font-medium leading-tight text-[hsl(var(--foreground))] line-clamp-1 hover:text-[hsl(var(--primary))]">
              {media.title}
            </h3>
          </Tooltip>
          <p className="mt-1 flex items-center gap-1 text-xs text-[hsl(var(--muted-foreground))] truncate tabular-nums">
            {hasYear ? (
              !selectionMode && onSelectYear ? (
                <Tooltip content={`Filter by ${media.year}`} side="top">
                  <button
                    type="button"
                    onClick={(e) => {
                      if (e.ctrlKey || e.metaKey) return;
                      e.stopPropagation();
                      onSelectYear(media.year as number);
                    }}
                    className="shrink-0 hover:text-[hsl(var(--foreground))] hover:underline cursor-pointer"
                  >
                    {media.year}
                  </button>
                </Tooltip>
              ) : (
                <span className="shrink-0">{media.year}</span>
              )
            ) : (
              <span className="shrink-0">{metaFallback}</span>
            )}
            {media.director && (
              <>
                {hasYear && <span className="shrink-0">·</span>}
                {!selectionMode && onSelectDirector ? (
                  <span className="flex min-w-0 items-center truncate">
                    {media.director
                      .split(",")
                      .map((d) => d.trim())
                      .filter(Boolean)
                      .map((dir, i) => (
                        <span
                          key={dir}
                          className="inline-flex min-w-0 items-center"
                        >
                          {i > 0 && <span className="mr-1 shrink-0">,</span>}
                          <Tooltip
                            content={`View ${dir}`}
                            side="top"
                            className="min-w-0"
                          >
                            <button
                              type="button"
                              onClick={(e) => {
                                if (e.ctrlKey || e.metaKey) return;
                                e.stopPropagation();
                                onSelectDirector(dir);
                              }}
                              className="truncate text-left hover:text-[hsl(var(--foreground))] hover:underline cursor-pointer"
                            >
                              {dir}
                            </button>
                          </Tooltip>
                        </span>
                      ))}
                  </span>
                ) : (
                  <span className="min-w-0 truncate">{media.director}</span>
                )}
              </>
            )}
          </p>
          {media.genres.length > 0 && (
            <div className="mt-2 flex flex-wrap gap-1">
              {media.genres.slice(0, 3).map((g) =>
                !selectionMode && onToggleGenre ? (
                  <Tooltip key={g} content={`Filter by ${g}`} side="top">
                    <button
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation();
                        onToggleGenre(g);
                      }}
                      className={cn(
                        "rounded-md border px-1.5 py-0.5 text-[10px] font-medium transition-colors cursor-pointer",
                        selectedGenres.includes(g)
                          ? "border-[hsl(var(--primary))]/60 bg-[hsl(var(--primary))]/15 text-[hsl(var(--primary))]"
                          : "border-[hsl(var(--border))] bg-[hsl(var(--background))]/70 text-[hsl(var(--muted-foreground))] hover:text-[hsl(var(--foreground))]",
                      )}
                    >
                      {g}
                    </button>
                  </Tooltip>
                ) : (
                  <span
                    key={g}
                    className="rounded-md border border-[hsl(var(--border))] bg-[hsl(var(--background))]/70 px-1.5 py-0.5 text-[10px] font-medium text-[hsl(var(--muted-foreground))]"
                  >
                    {g}
                  </span>
                ),
              )}
            </div>
          )}
        </div>

        {footer ? (
          <div
            className="border-t border-[hsl(var(--border))] pt-2"
            onClick={(e) => e.stopPropagation()}
          >
            {footer}
          </div>
        ) : media.onDisk && onOpenLibrary ? (
          <div className="flex items-center border-t border-[hsl(var(--border))] pt-2">
            <Button
              type="button"
              size="sm"
              variant="outline"
              className="h-7 w-full px-2 text-[11px]"
              onClick={(e) => {
                e.stopPropagation();
                onOpenLibrary();
              }}
            >
              <Library className="h-3 w-3" />
              Open in Library
            </Button>
          </div>
        ) : !media.onDisk && onToggleWishlist ? (
          <div className="flex items-center border-t border-[hsl(var(--border))] pt-2">
            {availability === "available" ? (
              <Button
                type="button"
                size="sm"
                variant="outline"
                className="h-7 w-full px-2 text-[11px]"
                onClick={(e) => {
                  e.stopPropagation();
                  onSelect();
                }}
              >
                <Download className="h-3 w-3" />
                Download
              </Button>
            ) : availability === "checking" ? (
              <Button
                type="button"
                size="sm"
                variant="outline"
                className="h-7 w-full px-2 text-[11px]"
                disabled
              >
                <Loader2 className="h-3 w-3 animate-spin" />
                <span>Checking...</span>
              </Button>
            ) : (
              <Button
                type="button"
                size="sm"
                variant={media.inWishlist ? "secondary" : "outline"}
                className="h-7 w-full px-2 text-[11px]"
                disabled={isTogglingWishlist}
                onClick={(e) => {
                  e.stopPropagation();
                  onToggleWishlist();
                }}
              >
                {isTogglingWishlist ? (
                  <Loader2 className="h-3 w-3 animate-spin" />
                ) : media.inWishlist ? (
                  <BellRing className="h-3 w-3 text-sky-400" />
                ) : (
                  <Bell className="h-3 w-3" />
                )}
                <span>{media.inWishlist ? "Notifying" : "Notify Me"}</span>
              </Button>
            )}
          </div>
        ) : null}
      </div>
    </div>
  );
}
