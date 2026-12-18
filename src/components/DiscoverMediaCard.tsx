import {
  Bell,
  BellRing,
  Download,
  Film,
  Library,
  Loader2,
  Tv,
} from "lucide-react";
import type { DiscoverItem, TorrentItem } from "@/types";
import { Button } from "@/components/ui/button";
import { MediaTypeBadge } from "@/components/ui/media-type-badge";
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
  onOpenLibrary,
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
        "group flex flex-col overflow-hidden rounded-xl border transition-colors",
        item.in_library_id
          ? "border-emerald-500/35 bg-emerald-500/[0.06]"
          : "border-[hsl(var(--border))] bg-[hsl(var(--card))] hover:border-white/20",
      )}
    >
      <div
        className="relative aspect-[2/3] w-full cursor-pointer overflow-hidden bg-zinc-900"
        onClick={onOpenDetail}
      >
        {item.poster_url ? (
          <img
            src={item.poster_url}
            alt={item.title}
            className="h-full w-full object-cover transition-transform duration-300 group-hover:scale-[1.03]"
            loading="lazy"
          />
        ) : (
          <div className="flex h-full w-full flex-col items-center justify-center gap-2 p-3 text-center text-[hsl(var(--muted-foreground))]">
            {item.media_type === "tv" ? (
              <Tv className="h-8 w-8 opacity-40" />
            ) : (
              <Film className="h-8 w-8 opacity-40" />
            )}
            <span className="line-clamp-3 text-[11px] leading-tight">
              {item.title}
            </span>
          </div>
        )}

        <div className="absolute inset-x-2 top-2 flex items-start justify-between gap-1">
          <div className="flex items-center gap-1">
            <MediaTypeBadge
              mediaType={item.media_type === "tv" ? "tv" : "movie"}
            />
            {item.runtime && item.runtime > 0 ? (
              <span className="inline-flex h-5 items-center rounded bg-black/80 px-1.5 font-mono text-[10px] font-medium leading-none text-zinc-100 tabular-nums">
                {formatDuration(item.runtime)}
              </span>
            ) : null}
          </div>

          {item.in_library_id ? (
            <Tooltip content="Open in Library" side="top">
              <button
                type="button"
                onClick={(e) => {
                  e.stopPropagation();
                  onOpenLibrary(item.in_library_id!);
                }}
                className="inline-flex h-5 items-center gap-1 rounded bg-emerald-500 px-1.5 font-mono text-[10px] font-medium leading-none text-zinc-950 hover:bg-emerald-400 cursor-pointer"
              >
                <Library className="h-3 w-3 shrink-0" strokeWidth={1.75} />
                <span className="leading-none">In Library</span>
              </button>
            </Tooltip>
          ) : downloadMatch ? (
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
          ) : item.in_wishlist ? (
            <span className="inline-flex h-5 items-center gap-1 rounded bg-sky-500 px-1.5 font-mono text-[10px] font-medium leading-none text-zinc-950">
              <BellRing className="h-3 w-3 shrink-0" strokeWidth={1.75} />
              <span className="leading-none">Notifying</span>
            </span>
          ) : null}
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

        <div className="flex items-center border-t border-[hsl(var(--border))] pt-2">
          {item.in_library_id ? (
            <Button
              type="button"
              size="sm"
              variant="outline"
              className="h-7 w-full border-emerald-500/40 px-2 text-[11px] text-emerald-300"
              onClick={(e) => {
                e.stopPropagation();
                onOpenLibrary(item.in_library_id!);
              }}
            >
              <Library className="h-3 w-3" />
              Open in Library
            </Button>
          ) : isAvailable || !onToggleWishlist ? (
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
      </div>
    </div>
  );
}
