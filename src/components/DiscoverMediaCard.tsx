import {
  Bell,
  BellRing,
  Download,
  Film,
  HardDrive,
  Loader2,
  Tv,
} from "lucide-react";
import type { DiscoverItem, TorrentItem } from "@/types";
import { Button } from "@/components/ui/button";
import { MediaTypeBadge } from "@/components/ui/media-type-badge";
import { TrackStatusIconBadge } from "@/components/ui/tier-badge";
import { Tooltip } from "@/components/ui/tooltip";
import { cn, formatDuration } from "@/lib/utils";

export interface DiscoverMediaCardProps {
  item: DiscoverItem;
  downloadMatch?: TorrentItem;
  isAvailable?: boolean;
  isChecking?: boolean;
  isTogglingWishlist?: boolean;
  selectedGenres?: string[];
  selectedYear?: string;
  onOpenDetail: () => void;
  onOpenLibrary: (mediaId: number) => void;
  onOpenDirector?: (director: string) => void;
  onSelectYear?: (year: number) => void;
  onToggleGenre?: (genre: string) => void;
  onToggleWishlist?: () => void;
  onContextMenu?: (e: React.MouseEvent) => void;
}

export function DiscoverMediaCard({
  item,
  downloadMatch,
  isAvailable = false,
  isChecking = false,
  isTogglingWishlist = false,
  selectedGenres = [],
  selectedYear = "all",
  onOpenDetail,
  onOpenLibrary: _onOpenLibrary,
  onOpenDirector,
  onSelectYear,
  onToggleGenre,
  onToggleWishlist,
  onContextMenu,
}: DiscoverMediaCardProps) {
  return (
    <div
      onContextMenu={(e) => {
        if (onContextMenu) {
          e.preventDefault();
          onContextMenu(e);
        }
      }}
      className={cn(
        "group relative flex select-none flex-col overflow-hidden rounded-xl border bg-[hsl(var(--card))] transition-[colors,opacity] duration-150 ease-[cubic-bezier(0.22,1,0.36,1)]",
        item.on_disk && (!item.track_status || item.track_status === "none") && !item.want_to_watch && !item.tier
          ? "border-dashed border-white/25 hover:border-white/40"
          : "border-[hsl(var(--border))] hover:border-white/20",
      )}
    >
      <div
        className="relative aspect-[2/3] w-full cursor-pointer overflow-hidden isolate bg-[hsl(var(--card))]"
        onClick={onOpenDetail}
      >
        {item.poster_url ? (
          <img
            src={item.poster_url}
            alt={item.title}
            className="block h-full w-full object-cover"
            loading="lazy"
          />
        ) : (
          <div className="flex h-full w-full flex-col items-center justify-center gap-2 p-4 text-center text-[hsl(var(--muted-foreground))]">
            {item.media_type === "tv" ? (
              <Tv className="h-10 w-10 opacity-40" />
            ) : (
              <Film className="h-10 w-10 opacity-40" />
            )}
            <span className="line-clamp-2 text-xs font-medium">
              {item.title}
            </span>
          </div>
        )}

        <div className="absolute inset-x-2 top-2 flex items-center justify-between gap-1">
          <div className="flex items-center gap-1">
            <MediaTypeBadge
              mediaType={item.media_type === "tv" ? "tv" : "movie"}
            />
            <TrackStatusIconBadge
              status={item.track_status}
              wantToWatch={item.want_to_watch}
              plannedPriority={item.planned_priority}
              tier={item.tier}
              untracked={Boolean(item.on_disk && (!item.track_status || item.track_status === "none") && !item.want_to_watch && !item.tier)}
              mediaType={item.media_type === "tv" ? "tv" : "movie"}
            />
          </div>

          <div className="flex items-center gap-1">
            {downloadMatch ? (
              <Tooltip
                content={`In Downloads (${Math.round(downloadMatch.progress * 100)}%)`}
                side="top"
              >
                <span
                  className={cn(
                    "inline-flex h-5 items-center gap-1 rounded px-1.5 font-mono text-[10px] font-medium leading-none tabular-nums",
                    downloadMatch.progress >= 1
                      ? "bg-emerald-500 text-zinc-950"
                      : "bg-sky-500 text-zinc-950",
                  )}
                >
                  <Download className="h-3 w-3 shrink-0" strokeWidth={1.75} />
                  <span className="leading-none">
                    {downloadMatch.progress >= 1
                      ? "Downloaded"
                      : `In Downloads ${Math.round(downloadMatch.progress * 100)}%`}
                  </span>
                </span>
              </Tooltip>
            ) : item.in_wishlist && !item.on_disk ? (
              <span className="inline-flex h-5 items-center gap-1 rounded bg-sky-500 px-1.5 font-mono text-[10px] font-medium leading-none text-zinc-950">
                <BellRing className="h-3 w-3 shrink-0" strokeWidth={1.75} />
                <span className="leading-none">Notifying</span>
              </span>
            ) : null}
          </div>
        </div>

        {/* Bottom disk & runtime bar (unified with MediaCard) */}
        <div className="absolute inset-x-0 -bottom-px bg-gradient-to-t from-black/90 via-black/45 to-transparent p-2.5 pt-8">
          <div className="flex items-center justify-between gap-1 text-[10px] text-zinc-200 tabular-nums">
            <div className="flex items-center gap-1">
              {item.on_disk ? (
                <span className="inline-flex items-center gap-1 rounded bg-zinc-900/90 border border-emerald-500/35 px-1.5 py-0.5 font-medium text-emerald-300">
                  <HardDrive className="h-2.5 w-2.5" />
                  On disk
                </span>
              ) : (
                <span className="inline-flex items-center gap-1 rounded bg-zinc-900/90 border border-white/15 px-1.5 py-0.5 font-medium text-zinc-300">
                  <HardDrive className="h-2.5 w-2.5 opacity-70" />
                  Not on disk
                </span>
              )}
            </div>
            <div className="flex items-center gap-1">
              {item.runtime != null && item.runtime > 0 && (
                <span className="rounded bg-black/80 px-1.5 py-0.5 font-mono text-[10px] font-medium text-zinc-100">
                  {formatDuration(item.runtime)}
                </span>
              )}
            </div>
          </div>
        </div>
      </div>

      <div className="flex flex-1 flex-col justify-between p-3 space-y-2.5">
        <div>
          <h3
            onClick={onOpenDetail}
            className="cursor-pointer text-sm font-medium leading-tight text-[hsl(var(--foreground))] line-clamp-1 hover:text-[hsl(var(--primary))]"
            title={item.title}
          >
            {item.title}
          </h3>
          <p className="mt-1 flex items-center gap-1 text-xs text-[hsl(var(--muted-foreground))] truncate tabular-nums">
            {item.year !== null && item.year > 0 ? (
              onSelectYear ? (
                <Tooltip content={`Filter by ${item.year}`} side="top">
                  <button
                    type="button"
                    onClick={(e) => {
                      e.stopPropagation();
                      onSelectYear(item.year!);
                    }}
                    className={cn(
                      "shrink-0 hover:text-[hsl(var(--foreground))] hover:underline cursor-pointer",
                      selectedYear === String(item.year) &&
                        "font-medium text-[hsl(var(--primary))]",
                    )}
                  >
                    {item.year}
                  </button>
                </Tooltip>
              ) : (
                <span className="shrink-0">{item.year}</span>
              )
            ) : (
              <span>Upcoming</span>
            )}
            {item.director && (
              <>
                <span className="shrink-0">·</span>
                {onOpenDirector ? (
                  <span className="flex min-w-0 items-center truncate">
                    {item.director
                      .split(",")
                      .map((d) => d.trim())
                      .filter(Boolean)
                      .map((dir, i) => (
                        <span key={dir} className="inline-flex min-w-0 items-center">
                          {i > 0 && <span className="mr-1 shrink-0">,</span>}
                          <Tooltip content={`View ${dir}`} side="top" className="min-w-0">
                            <button
                              type="button"
                              onClick={(e) => {
                                e.stopPropagation();
                                onOpenDirector(dir);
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
                  <span className="min-w-0 truncate">{item.director}</span>
                )}
              </>
            )}
          </p>
          {item.genres.length > 0 && (
            <div className="mt-2 flex flex-wrap gap-1">
              {item.genres.slice(0, 3).map((g) =>
                onToggleGenre ? (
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

        {!item.on_disk && onToggleWishlist && (
          <div className="flex items-center border-t border-[hsl(var(--border))] pt-2">
            {isAvailable ? (
              <Button
                type="button"
                size="sm"
                variant="outline"
                className="h-7 w-full px-2 text-[11px]"
                onClick={(e) => {
                  e.stopPropagation();
                  onOpenDetail();
                }}
              >
                <Download className="h-3 w-3" />
                Download
              </Button>
            ) : isChecking ? (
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
                variant={item.in_wishlist ? "secondary" : "outline"}
                className="h-7 w-full px-2 text-[11px]"
                disabled={isTogglingWishlist}
                onClick={(e) => {
                  e.stopPropagation();
                  onToggleWishlist();
                }}
              >
                {isTogglingWishlist ? (
                  <Loader2 className="h-3 w-3 animate-spin" />
                ) : item.in_wishlist ? (
                  <BellRing className="h-3 w-3 text-sky-400" />
                ) : (
                  <Bell className="h-3 w-3" />
                )}
                <span>{item.in_wishlist ? "Notifying" : "Notify Me"}</span>
              </Button>
            )}
          </div>
        )}
      </div>
    </div>
  );
}
