import type { MouseEvent } from "react";
import { Copy, Film, ListOrdered, Trash2, Users } from "lucide-react";
import { Tooltip } from "@/components/ui/tooltip";
import { TagList } from "@/components/ui/tag-chip";
import {
  SELECTION_CARD_RING,
  SelectionCheck,
} from "@/components/ui/selection-check";
import { localImageUrl } from "@/lib/api";
import type { CustomListSummary } from "@/types";
import { cn } from "@/lib/utils";

function resolvePosterSrc(raw: string | null) {
  if (!raw) return undefined;
  if (raw.startsWith("http://") || raw.startsWith("https://")) return raw;
  return localImageUrl(raw) ?? undefined;
}

export interface ListSummaryCardProps {
  list: CustomListSummary;
  onOpen: (listId: number) => void;
  /** Hover actions are only rendered where the card supports managing lists. */
  onDuplicate?: (e: MouseEvent, list: CustomListSummary) => void;
  onDelete?: (e: MouseEvent, list: CustomListSummary) => void;
  /** When provided, list tags become buttons that filter by that tag. */
  onTagClick?: (tag: string) => void;
  /** Active tag filter for highlighting matching chips. */
  selectedTags?: string[];
  /** Multi-select support: clicks toggle selection instead of opening. */
  selectionMode?: boolean;
  selected?: boolean;
  onToggleSelect?: (shiftKey: boolean) => void;
}

/**
 * Custom List card shared by the Lists page and Home's Recent Lists section.
 */
export function ListSummaryCard({
  list,
  onOpen,
  onDuplicate,
  onDelete,
  onTagClick,
  selectedTags,
  selectionMode = false,
  selected = false,
  onToggleSelect,
}: ListSummaryCardProps) {
  const isPerson = list.list_type === "person";
  const hasActions = Boolean(onDuplicate || onDelete);
  const activate = (shiftKey: boolean) => {
    if (selectionMode) onToggleSelect?.(shiftKey);
    else onOpen(list.id);
  };
  return (
    <div
      data-selection-surface=""
      onClick={(e) => activate(e.shiftKey)}
      role="button"
      tabIndex={0}
      aria-selected={selectionMode ? selected : undefined}
      onKeyDown={(e) => {
        if (e.key === "Enter" || e.key === " ") {
          e.preventDefault();
          activate(e.shiftKey);
        }
      }}
      className={cn(
        "group relative flex cursor-pointer flex-col overflow-hidden rounded-xl border bg-[hsl(var(--card))]/60 transition-all",
        selectionMode
          ? selected
            ? cn(SELECTION_CARD_RING, "bg-emerald-500/[0.06]")
            : "border-[hsl(var(--border))] hover:border-emerald-400/40 hover:bg-[hsl(var(--card))]"
          : "border-[hsl(var(--border))] hover:border-emerald-500/40 hover:bg-[hsl(var(--card))]",
      )}
    >
      {/* 4-poster collage */}
      <div className="relative grid h-36 grid-cols-4 gap-0.5 bg-[hsl(var(--background))]/70 overflow-hidden">
        {selectionMode && (
          <SelectionCheck
            checked={selected}
            className="absolute right-2 top-2 z-10"
          />
        )}
        {[0, 1, 2, 3].map((slot) => {
          const src = resolvePosterSrc(list.preview_posters[slot] ?? null);
          return (
            <div
              key={slot}
              className="relative h-full w-full overflow-hidden bg-[hsl(var(--muted))]/25"
            >
              {src ? (
                <img
                  src={src}
                  alt=""
                  className="h-full w-full object-cover transition-transform duration-300 group-hover:scale-105"
                  loading="lazy"
                />
              ) : (
                <div className="flex h-full w-full items-center justify-center text-[hsl(var(--muted-foreground))]/20">
                  {isPerson ? (
                    <Users className="h-4 w-4" />
                  ) : (
                    <Film className="h-4 w-4" />
                  )}
                </div>
              )}
            </div>
          );
        })}
        <div className="pointer-events-none absolute inset-x-0 bottom-0 h-10 bg-gradient-to-t from-[hsl(var(--card))] to-transparent" />
      </div>

      {/* Body */}
      <div className="flex flex-1 flex-col justify-between gap-2 p-3.5">
        <div>
          <div className="flex items-start justify-between gap-2">
            <h3 className="line-clamp-1 text-sm font-semibold text-[hsl(var(--foreground))] group-hover:text-emerald-300 transition-colors">
              {list.name}
            </h3>
            <div className="flex shrink-0 items-center gap-1">
              {isPerson && (
                <span className="inline-flex items-center gap-1 rounded-full border border-sky-500/30 bg-sky-500/10 px-2 py-0.5 text-[10px] font-medium text-sky-300">
                  <Users className="h-2.5 w-2.5" />
                  Artists
                </span>
              )}
              {list.list_mode === "ranked" && (
                <span className="inline-flex items-center gap-1 rounded-full border border-amber-500/30 bg-amber-500/10 px-2 py-0.5 text-[10px] font-medium text-amber-300">
                  <ListOrdered className="h-2.5 w-2.5" />
                  Ranked
                </span>
              )}
            </div>
          </div>
          {list.description && (
            <p className="mt-1 line-clamp-2 text-xs text-[hsl(var(--muted-foreground))]">
              {list.description}
            </p>
          )}
          <TagList
            tags={list.tags}
            onTagClick={selectionMode ? undefined : onTagClick}
            selected={selectedTags}
            stopPropagation
            onTagKeyDown={(e) => e.stopPropagation()}
            titleFor={(tag, active) =>
              active
                ? `Remove tag filter "${tag}"`
                : `Filter lists tagged "${tag}"`
            }
            className="mt-2"
          />
        </div>

        <div className="flex items-center justify-between pt-1 text-[11px] text-[hsl(var(--muted-foreground))]">
          <span>
            {list.item_count}{" "}
            {isPerson
              ? list.item_count === 1
                ? "artist"
                : "artists"
              : list.item_count === 1
                ? "title"
                : "titles"}
          </span>
          {hasActions && (
            <div
              aria-hidden={selectionMode || undefined}
              className={cn(
                "flex items-center gap-1 transition-opacity",
                selectionMode
                  ? "invisible pointer-events-none"
                  : "opacity-0 group-hover:opacity-100",
              )}
            >
              {onDuplicate && (
                <Tooltip content="Duplicate list" side="top">
                  <button
                    type="button"
                    aria-label={`Duplicate list ${list.name}`}
                    tabIndex={selectionMode ? -1 : undefined}
                    onClick={(e) => {
                      e.stopPropagation();
                      onDuplicate(e, list);
                    }}
                    className="rounded p-1 hover:bg-[hsl(var(--accent))] hover:text-[hsl(var(--foreground))] cursor-pointer"
                  >
                    <Copy className="h-3.5 w-3.5" />
                  </button>
                </Tooltip>
              )}
              {onDelete && (
                <Tooltip content="Delete list" side="top">
                  <button
                    type="button"
                    aria-label={`Delete list ${list.name}`}
                    tabIndex={selectionMode ? -1 : undefined}
                    onClick={(e) => {
                      e.stopPropagation();
                      onDelete(e, list);
                    }}
                    className="rounded p-1 hover:bg-red-500/15 hover:text-red-400 cursor-pointer"
                  >
                    <Trash2 className="h-3.5 w-3.5" />
                  </button>
                </Tooltip>
              )}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
