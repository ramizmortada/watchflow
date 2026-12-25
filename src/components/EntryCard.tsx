import type { ReactNode } from "react";
import {
  CheckCheck,
  Film,
  Pause,
  Play,
  RotateCcw,
  Tv,
  XCircle,
} from "lucide-react";
import { localImageUrl } from "@/lib/api";
import { getStatusLabel } from "@/lib/mediaStatus";
import type { DiaryEntryItem, TrackStatus } from "@/types";
import { TierBadge } from "@/components/ui/tier-badge";
import { TagList } from "@/components/ui/tag-chip";
import {
  SELECTION_CARD_RING,
  SelectionCheck,
} from "@/components/ui/selection-check";
import { cn } from "@/lib/utils";

function StatusChip({ status, mediaType }: { status: TrackStatus; mediaType: "movie" | "tv" }) {
  const Icon =
    status === "completed"
      ? CheckCheck
      : status === "in_progress"
        ? Play
        : status === "on_hold"
          ? Pause
          : status === "dropped"
            ? XCircle
            : null;
  const color =
    status === "completed"
      ? "text-emerald-400 border-emerald-500/25 bg-emerald-500/10"
      : status === "in_progress"
        ? "text-sky-400 border-sky-500/25 bg-sky-500/10"
        : status === "on_hold"
          ? "text-violet-400 border-violet-500/25 bg-violet-500/10"
          : status === "dropped"
            ? "text-rose-400 border-rose-500/25 bg-rose-500/10"
            : "text-[hsl(var(--muted-foreground))] border-[hsl(var(--border))] bg-[hsl(var(--background))]";
  return (
    <span className={`inline-flex items-center gap-1 rounded-md border px-1.5 py-0.5 text-[10px] font-medium ${color}`}>
      {Icon && <Icon className="h-2.5 w-2.5 shrink-0" />}
      {getStatusLabel(status, mediaType)}
    </span>
  );
}

export interface EntryCardProps {
  item: DiaryEntryItem;
  onOpen: (mediaItemId: number, entryId?: number) => void;
  /** Hover actions (share/edit/delete) rendered top-right when provided. */
  actions?: ReactNode;
  /** When provided, tags become buttons that toggle the tag filter. */
  onTagClick?: (tag: string) => void;
  /** Active tag filter for highlighting matching chips. */
  selectedTags?: string[];
  /** Clamp long review bodies on compact surfaces like Home. */
  clampBody?: boolean;
  /** Multi-select support: clicks toggle selection instead of opening. */
  selectionMode?: boolean;
  selected?: boolean;
  onToggleSelect?: (shiftKey: boolean) => void;
}

/**
 * Diary entry card shared by the Entries page and Home's Recent Reviews section.
 */
export function EntryCard({
  item,
  onOpen,
  actions,
  onTagClick,
  selectedTags,
  clampBody = false,
  selectionMode = false,
  selected = false,
  onToggleSelect,
}: EntryCardProps) {
  const posterUrl = localImageUrl(item.poster_local_path);
  const hasBody = Boolean(item.body && item.body.trim().length > 0);
  const open = () => {
    if (item.media_exists) onOpen(item.media_item_id, item.id);
  };
  const activate = (shiftKey: boolean) => {
    if (selectionMode) onToggleSelect?.(shiftKey);
    else open();
  };
  return (
    <article
      data-selection-surface=""
      onClick={(e) => activate(e.shiftKey)}
      aria-selected={selectionMode ? selected : undefined}
      className={cn(
        "break-inside-avoid group relative flex gap-3.5 rounded-xl border bg-[hsl(var(--card))] p-3.5 transition-colors",
        selectionMode
          ? selected
            ? cn("cursor-pointer bg-emerald-500/[0.06]", SELECTION_CARD_RING)
            : "cursor-pointer border-[hsl(var(--border))] hover:border-emerald-400/40"
          : item.media_exists
            ? "cursor-pointer border-[hsl(var(--border))] hover:border-white/20"
            : "cursor-default border-[hsl(var(--border))] hover:border-white/20",
      )}
    >
      {selectionMode && (
        <SelectionCheck
          checked={selected}
          className="absolute right-2.5 top-2.5 z-10"
        />
      )}
      <button
        type="button"
        onClick={(e) => {
          e.stopPropagation();
          activate(e.shiftKey);
        }}
        className={`h-20 w-14 shrink-0 overflow-hidden rounded-md border border-[hsl(var(--border))] bg-[hsl(var(--background))] ${
          selectionMode || item.media_exists ? "cursor-pointer" : "cursor-default"
        }`}
      >
        {posterUrl ? (
          <img
            src={posterUrl}
            alt={item.title}
            className="h-full w-full object-cover"
          />
        ) : item.media_type === "tv" ? (
          <div className="flex h-full w-full items-center justify-center text-[hsl(var(--muted-foreground))]">
            <Tv className="h-5 w-5" />
          </div>
        ) : (
          <div className="flex h-full w-full items-center justify-center text-[hsl(var(--muted-foreground))]">
            <Film className="h-5 w-5" />
          </div>
        )}
      </button>

      <div className="flex min-w-0 flex-1 flex-col gap-1.5">
        <div className="flex items-start justify-between gap-2">
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-1.5">
              <button
                type="button"
                onClick={(e) => {
                  e.stopPropagation();
                  activate(e.shiftKey);
                }}
                className={`truncate text-sm font-medium text-[hsl(var(--foreground))] ${
                  selectionMode
                    ? "cursor-pointer"
                    : item.media_exists
                      ? "hover:underline cursor-pointer"
                      : "cursor-default"
                }`}
              >
                {item.title}
              </button>
              {item.year != null && item.year > 0 && (
                <span className="font-mono text-xs text-[hsl(var(--muted-foreground))] tabular-nums">
                  {item.year}
                </span>
              )}
            </div>
            <p className="mt-0.5 font-mono text-[11px] text-[hsl(var(--muted-foreground))] tabular-nums">
              {item.logged_date ?? "Undated"}
            </p>
          </div>

          {actions && !selectionMode && (
            <div className="flex shrink-0 items-center gap-1 opacity-0 transition-opacity group-hover:opacity-100">
              {actions}
            </div>
          )}
        </div>

        <div className="flex flex-wrap items-center gap-1.5">
          {item.status && (
            <StatusChip status={item.status} mediaType={item.media_type} />
          )}
          {item.tier && <TierBadge tier={item.tier} compact />}
          {item.is_rewatch && (
            <span className="inline-flex items-center gap-1 rounded-md border border-sky-500/25 bg-sky-500/10 px-1.5 py-0.5 text-[10px] font-medium text-sky-400">
              <RotateCcw className="h-2.5 w-2.5" />
              Rewatch
            </span>
          )}
        </div>

        {hasBody && (
          <p
            className={cn(
              "mt-0.5 whitespace-pre-wrap text-xs leading-relaxed text-[hsl(var(--foreground))]/90",
              clampBody && "line-clamp-2",
            )}
          >
            {item.body}
          </p>
        )}

        <TagList
          tags={item.tags}
          onTagClick={onTagClick}
          selected={selectedTags}
          stopPropagation
          titleFor={(tag, active) =>
            active
              ? `Remove tag filter "${tag}"`
              : `Filter entries by "${tag}"`
          }
        />
      </div>
    </article>
  );
}
