import {
  ArrowUpRight,
  Download,
  Eye,
  Film,
  Play,
  Tv,
  X,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { CardBadge, CardProgressBar } from "@/components/ui/card-badge";
import { StorageStateBadge } from "@/components/ui/storage-state-badge";
import { Tooltip } from "@/components/ui/tooltip";
import { cn, episodeTag } from "@/lib/utils";

export interface PlayableCardProps {
  /** shelf = two-column home-shelf tile; detail = half-width show-page Next Episode card. */
  variant: "shelf" | "detail";
  /** Shelf variant: match the compact library grid used when the AI panel is open. */
  compact?: boolean;
  mediaType: "movie" | "tv";
  /** Series or movie title. */
  title: string;
  seasonNumber: number;
  episodeNumber: number;
  episodeTitle?: string | null;
  /** 16:9 still/backdrop URL. */
  stillUrl: string | null;
  onDisk: boolean;
  /** Runtime label (e.g. "42m"). Detail variant only. */
  runtimeLabel?: string | null;
  /** Paused bookmark percent (0-100); rendered above the title. */
  progressPct?: number | null;
  /** Watched state: full progress bar. Detail variant only. */
  watched?: boolean;
  /** Thumbnail chip, e.g. "Next Episode". */
  highlightLabel?: string | null;
  /** Shelf variant meta line under the title (e.g. "S01E02 · 12m left"). */
  metaLabel?: string | null;
  /** Shelf variant primary button label (e.g. "Resume" for paused cards). */
  playLabel?: string;
  /** Primary action: play / resume (detail: Download when not on disk). */
  onPlay: () => void;
  onMarkWatched: () => void;
  marking?: boolean;
  /** Shelf variant: open the title page. */
  onOpenTitle?: () => void;
  /** Shelf variant, paused cards: clear the bookmark only. */
  onDismiss?: () => void;
  dismissing?: boolean;
}

function Still({
  src,
  mediaType,
}: {
  src: string | null;
  mediaType: "movie" | "tv";
}) {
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

/**
 * One playable card shared by the home shelf (Continue Watching, Next
 * Episode, Continue Rewatching) and the show-page Next Episode card.
 */
export function PlayableCard({
  variant,
  compact = false,
  mediaType,
  title,
  seasonNumber,
  episodeNumber,
  episodeTitle,
  stillUrl,
  onDisk,
  runtimeLabel,
  progressPct,
  watched = false,
  highlightLabel,
  metaLabel,
  playLabel = "Play",
  onPlay,
  onMarkWatched,
  marking = false,
  onOpenTitle,
  onDismiss,
  dismissing = false,
}: PlayableCardProps) {
  const epCode = episodeTag(mediaType, seasonNumber, episodeNumber);
  const barPct = watched ? 100 : (progressPct ?? 0);
  const markLabel =
    mediaType === "tv" ? `Mark ${epCode} as watched` : "Mark as watched";
  const markTooltip =
    mediaType === "tv" ? `Mark ${epCode} as watched` : "Mark as watched";
  const tooltip = episodeTitle ? `${title} — ${episodeTitle}` : title;

  if (variant === "detail") {
    const primaryLabel = onDisk ? `Play ${epCode}` : `Download ${epCode}`;
    return (
      <div className="overflow-hidden rounded-xl border border-[hsl(var(--border))] bg-gradient-to-br from-[hsl(var(--card))] via-[hsl(var(--card))] to-emerald-500/[0.07] lg:w-1/2">
        <div className="flex flex-col gap-4 p-4 sm:flex-row sm:items-stretch">
          <div className="relative aspect-video w-full shrink-0 overflow-hidden rounded-lg bg-zinc-900 sm:w-64 lg:w-72">
            <button
              type="button"
              onClick={onPlay}
              title={primaryLabel}
              className="group/thumb absolute inset-0 block w-full cursor-pointer"
            >
              <Still src={stillUrl} mediaType={mediaType} />
              {highlightLabel && (
                <CardBadge
                  tone="primary"
                  className="pointer-events-none absolute left-2 top-2 z-10"
                >
                  {highlightLabel}
                </CardBadge>
              )}
              <div className="absolute inset-0 flex items-center justify-center bg-black/20 opacity-0 transition-opacity duration-150 group-hover/thumb:bg-black/45 group-hover/thumb:opacity-100">
                <span className="flex h-11 w-11 items-center justify-center rounded-full bg-[hsl(var(--primary))] text-[hsl(var(--primary-foreground))]">
                  {onDisk ? (
                    <Play className="ml-0.5 h-5 w-5 fill-current" />
                  ) : (
                    <Download className="h-5 w-5" />
                  )}
                </span>
              </div>
            </button>
            <StorageStateBadge
              onDisk={onDisk}
              className="pointer-events-none absolute bottom-2 left-2 z-10 text-[10px]"
            />
          </div>
          <div className="flex min-w-0 flex-1 flex-col justify-between gap-4 sm:py-1.5">
            <div className="min-w-0 space-y-2">
              <div className="flex min-w-0 items-center gap-2">
                <CardBadge tone="muted" className="shrink-0">
                  {epCode}
                </CardBadge>
                <p className="min-w-0 truncate text-base font-medium">
                  {episodeTitle ?? "Next Episode"}
                </p>
              </div>
              {runtimeLabel && (
                <p className="text-xs text-[hsl(var(--muted-foreground))]">
                  {runtimeLabel}
                </p>
              )}
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <Button
                type="button"
                size="sm"
                className="h-8 gap-1.5 px-3"
                onClick={onPlay}
              >
                {onDisk ? (
                  <Play className="h-3.5 w-3.5 fill-current" />
                ) : (
                  <Download className="h-3.5 w-3.5" />
                )}
                {primaryLabel}
              </Button>
              <Button
                type="button"
                size="sm"
                variant="outline"
                className="h-8 gap-1.5 px-3"
                disabled={marking}
                onClick={onMarkWatched}
              >
                <Eye className="h-3.5 w-3.5" />
                Mark as Watched
              </Button>
            </div>
          </div>
        </div>
      </div>
    );
  }

  // Shelf tile — spans exactly two columns of the library grid (gap-4):
  // 2W/n - gap*(n-2)/n for n columns, matching App.tsx's gridClass.
  const shelfWidthClass = compact
    ? "w-full sm:w-full md:w-[calc(66.667%_-_0.333rem)] lg:w-[calc(66.667%_-_0.333rem)] xl:w-[calc(50%_-_0.5rem)]"
    : "w-full sm:w-[calc(66.667%_-_0.333rem)] md:w-[calc(50%_-_0.5rem)] lg:w-[calc(40%_-_0.6rem)] xl:w-[calc(33.333%_-_0.667rem)]";

  return (
    <div className={cn("group relative max-w-full shrink-0", shelfWidthClass)}>
      <div className="flex w-full flex-col overflow-hidden rounded-xl border border-[hsl(var(--border))] bg-[hsl(var(--card))] transition-colors hover:border-white/20">
        <div className="relative aspect-video w-full overflow-hidden bg-zinc-900">
          <button
            type="button"
            onClick={onPlay}
            aria-label={
              onDisk ? `${playLabel} ${epCode}` : `Open ${title}`
            }
            title={onDisk ? tooltip : `Open ${title}`}
            className="group/thumb absolute inset-0 block w-full cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-[hsl(var(--primary))]"
          >
            <Still src={stillUrl} mediaType={mediaType} />
            {highlightLabel && (
              <CardBadge
                tone="primary"
                className="pointer-events-none absolute left-2 top-2 z-10"
              >
                {highlightLabel}
              </CardBadge>
            )}
            <div className="absolute inset-0 flex items-center justify-center bg-black/25 opacity-0 transition-opacity duration-150 group-hover/thumb:opacity-100">
              <span className="flex h-11 w-11 items-center justify-center rounded-full bg-[hsl(var(--primary))] text-[hsl(var(--primary-foreground))]">
                {onDisk ? (
                  <Play className="ml-0.5 h-5 w-5 fill-current" />
                ) : (
                  <ArrowUpRight className="h-5 w-5" />
                )}
              </span>
            </div>
          </button>
          {onDismiss && (
            <button
              type="button"
              aria-label="Remove bookmark"
              title="Remove bookmark"
              disabled={dismissing}
              onClick={(e) => {
                e.stopPropagation();
                onDismiss();
              }}
              className="absolute right-2 top-2 z-10 flex h-7 w-7 cursor-pointer items-center justify-center rounded-full bg-black/70 text-zinc-200 backdrop-blur-sm transition-colors hover:bg-black/90 hover:text-white disabled:opacity-50"
            >
              <X className="h-4 w-4" />
            </button>
          )}
        </div>
        <CardProgressBar percent={barPct} />
        <div className="min-w-0 space-y-3 p-3">
          <button
            type="button"
            onClick={onOpenTitle}
            disabled={!onOpenTitle}
            title={tooltip}
            className="block w-full cursor-pointer text-left focus-visible:outline-none"
          >
            <p className="truncate text-sm font-medium text-[hsl(var(--foreground))] hover:text-[hsl(var(--primary))]">
              {title}
            </p>
            {metaLabel && (
              <p className="mt-1 truncate text-xs tabular-nums text-[hsl(var(--muted-foreground))]">
                {metaLabel}
              </p>
            )}
          </button>
          <div className="flex items-center gap-2">
            <Button
              type="button"
              size="sm"
              className="h-8 flex-1 gap-1.5 px-3 text-xs"
              onClick={onPlay}
            >
              {onDisk ? (
                <Play className="h-3.5 w-3.5 fill-current" />
              ) : (
                <ArrowUpRight className="h-3.5 w-3.5" />
              )}
              {playLabel}
            </Button>
            <Tooltip content={markTooltip} side="top">
              <Button
                type="button"
                size="sm"
                variant="outline"
                aria-label={markLabel}
                disabled={marking}
                onClick={onMarkWatched}
                className="h-8 w-8 shrink-0 px-0"
              >
                <Eye className="h-4 w-4" />
              </Button>
            </Tooltip>
            {onOpenTitle && (
              <Tooltip content="Open title page" side="top">
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  aria-label="Open title page"
                  onClick={onOpenTitle}
                  className="h-8 w-8 shrink-0 px-0"
                >
                  <ArrowUpRight className="h-4 w-4" />
                </Button>
              </Tooltip>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
