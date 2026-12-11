import { Bookmark, Check, Eye, Film, Play, RotateCcw, Star, Tv } from "lucide-react";
import { localImageUrl } from "@/lib/api";
import type { MediaItem } from "@/types";
import { cn } from "@/lib/utils";

interface MediaCardProps {
  item: MediaItem;
  onSelect: (item: MediaItem) => void;
  onQuickPlay?: (filePath: string) => void;
  onContextMenu?: (e: React.MouseEvent, item: MediaItem) => void;
  selectionMode?: boolean;
  selected?: boolean;
  onToggleSelect?: (id: number) => void;
}

export function MediaCard({
  item,
  onSelect,
  onQuickPlay,
  onContextMenu,
  selectionMode = false,
  selected = false,
  onToggleSelect,
}: MediaCardProps) {
  const posterUrl = localImageUrl(item.poster_local_path);
  const playTarget =
    item.media_type === "tv"
      ? item.next_episode_file_path || item.primary_file_path
      : item.primary_file_path;

  function handleClick(e: React.MouseEvent) {
    e.stopPropagation();
    if ((e.ctrlKey || e.metaKey || selectionMode) && onToggleSelect) {
      e.preventDefault();
      onToggleSelect(item.id);
      return;
    }
    onSelect(item);
  }

  return (
    <div
      onClick={handleClick}
      onContextMenu={(e) => {
        if (onContextMenu) {
          e.preventDefault();
          onContextMenu(e, item);
        }
      }}
      className={cn(
        "group relative flex flex-col overflow-hidden rounded-xl border bg-[hsl(var(--card))] transition-colors duration-150 ease-[cubic-bezier(0.22,1,0.36,1)] cursor-pointer",
        selected
          ? "border-[hsl(var(--primary))] ring-2 ring-[hsl(var(--primary))]/40"
          : "border-[hsl(var(--border))] hover:border-white/20",
      )}
    >
      <div className="relative aspect-[2/3] w-full overflow-hidden isolate bg-[hsl(var(--card))]">
        {posterUrl ? (
          <img
            src={posterUrl}
            alt={item.title}
            loading="lazy"
            className="block h-full w-full object-cover"
          />
        ) : (
          <div className="flex h-full w-full flex-col items-center justify-center gap-2 p-4 text-center text-[hsl(var(--muted-foreground))]">
            {item.media_type === "tv" ? (
              <Tv className="h-10 w-10 opacity-40" />
            ) : (
              <Film className="h-10 w-10 opacity-40" />
            )}
            <span className="text-xs font-medium line-clamp-2">{item.title}</span>
          </div>
        )}

        {/* Top badges / selection checkbox */}
        <div className="absolute left-2 right-2 top-2 flex items-center justify-between gap-1">
          <div className="flex items-center gap-1">
            {(selectionMode || selected) && onToggleSelect && (
              <button
                onClick={(e) => {
                  e.stopPropagation();
                  onToggleSelect(item.id);
                }}
                className={cn(
                  "flex h-5 w-5 items-center justify-center rounded border cursor-pointer",
                  selected
                    ? "border-[hsl(var(--primary))] bg-[hsl(var(--primary))] text-[hsl(var(--primary-foreground))]"
                    : "border-white/60 bg-black/70 text-transparent hover:border-white",
                )}
              >
                <Check className="h-3.5 w-3.5 stroke-[3]" />
              </button>
            )}
            {item.resolution && (
              <span className="rounded bg-black/80 px-1.5 py-0.5 font-mono text-[10px] font-medium text-zinc-100 tabular-nums">
                {item.resolution}
              </span>
            )}
            {item.media_type === "tv" && (
              <span className="rounded bg-black/80 px-1.5 py-0.5 font-mono text-[10px] font-medium text-zinc-200">
                TV
              </span>
            )}
          </div>

          {item.watch_status === "watched" && (
            <span
              title="Watched"
              className="flex h-5 w-5 items-center justify-center rounded-full bg-[#4cc38a] text-zinc-950"
            >
              <Eye className="h-3 w-3" strokeWidth={2} />
            </span>
          )}
          {item.watch_status === "plan_to_watch" && (
            <span
              title="Up Next"
              className="flex h-5 w-5 items-center justify-center rounded-full bg-zinc-200 text-zinc-950"
            >
              <Bookmark className="h-3 w-3 fill-current" />
            </span>
          )}
          {item.watch_status === "rewatch" && (
            <span
              title="To Rewatch"
              className="flex h-5 w-5 items-center justify-center rounded-full bg-zinc-300 text-zinc-950"
            >
              <RotateCcw className="h-3 w-3" strokeWidth={2} />
            </span>
          )}
        </div>

        {/* Hover play overlay */}
        {!selectionMode && (
          <div className="absolute -inset-px flex items-center justify-center bg-black/45 opacity-0 transition-opacity duration-150 ease-[cubic-bezier(0.22,1,0.36,1)] group-hover:opacity-100">
            {playTarget && onQuickPlay && (
              <button
                onClick={(e) => {
                  e.stopPropagation();
                  onQuickPlay(playTarget);
                }}
                title={
                  item.next_episode_label
                    ? `Play ${item.next_episode_label}`
                    : "Play"
                }
                className="flex h-11 w-11 items-center justify-center rounded-full bg-[hsl(var(--primary))] text-[hsl(var(--primary-foreground))] shadow-[inset_0_1px_0_rgba(255,255,255,0.2)] transition-transform duration-150 active:scale-[0.96] cursor-pointer"
              >
                <Play className="h-5 w-5 fill-current ml-0.5" />
              </button>
            )}
          </div>
        )}

        {/* Bottom TV progress / rating */}
        <div className="absolute inset-x-0 -bottom-px bg-gradient-to-t from-black/90 via-black/40 to-transparent p-2.5 pt-8">
          <div className="flex items-center justify-between text-[11px] text-zinc-200 tabular-nums">
            {item.rating ? (
              <span className="inline-flex items-center gap-1 font-medium">
                <Star className="h-3 w-3 fill-zinc-200 text-zinc-200" />
                {item.rating.toFixed(1)}
              </span>
            ) : (
              <span />
            )}
            {item.media_type === "tv" && item.next_episode_label && (
              <span className="rounded bg-[hsl(var(--primary))] px-1.5 py-0.5 font-mono text-[10px] font-medium text-[hsl(var(--primary-foreground))]">
                {item.next_episode_label}
              </span>
            )}
          </div>
        </div>
      </div>

      <div className="flex flex-1 flex-col justify-between p-3">
        <div>
          <h3 className="text-sm font-medium leading-tight text-[hsl(var(--foreground))] line-clamp-1">
            {item.title}
          </h3>
          <p className="mt-1 text-xs text-[hsl(var(--muted-foreground))] line-clamp-1 tabular-nums">
            {[item.year, item.director].filter(Boolean).join(" · ") ||
              (item.media_type === "tv"
                ? `${item.watched_episodes}/${item.total_episodes} episodes`
                : "Local Video")}
          </p>
        </div>
      </div>
    </div>
  );
}
