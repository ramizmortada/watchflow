import type * as React from "react";
import { useDroppable } from "@dnd-kit/core";
import { useSortable } from "@dnd-kit/sortable";
import { CSS } from "@dnd-kit/utilities";
import { Check, Users, X } from "lucide-react";

import { cn, formatProfession } from "@/lib/utils";
import type { CustomListPersonView } from "@/types";

export function DroppableTierBucket({
  id,
  children,
}: {
  id: string;
  children: React.ReactNode;
}) {
  const { setNodeRef, isOver } = useDroppable({ id });
  return (
    <div
      ref={setNodeRef}
      className={cn(
        "rounded-2xl transition-colors",
        isOver && "bg-emerald-500/[0.06]",
      )}
    >
      {children}
    </div>
  );
}

export function SortableMediaWrapper({
  id,
  disabled,
  rankNumber,
  justDraggedRef,
  onRemove,
  children,
}: {
  id: string;
  disabled: boolean;
  rankNumber?: number;
  justDraggedRef?: React.MutableRefObject<boolean>;
  onRemove?: () => void;
  children: React.ReactNode;
}) {
  const {
    attributes,
    listeners,
    setNodeRef,
    transform,
    transition,
    isDragging,
  } = useSortable({ id, disabled });

  const style: React.CSSProperties = {
    transform: CSS.Translate.toString(transform),
    transition: isDragging ? "none" : transition || undefined,
    zIndex: isDragging ? 50 : undefined,
  };

  return (
    <div
      ref={setNodeRef}
      style={style}
      {...(disabled ? {} : attributes)}
      {...(disabled ? {} : listeners)}
      onClickCapture={(e) => {
        if (justDraggedRef?.current) {
          e.preventDefault();
          e.stopPropagation();
        }
      }}
      className={cn(
        "group/listcard relative touch-pan-y select-none",
        !disabled && "cursor-grab active:cursor-grabbing",
        isDragging && "!transition-none opacity-25",
      )}
    >
      {rankNumber !== undefined && (
        <div className="pointer-events-none absolute left-2 top-2 z-20 rounded-md bg-black/80 px-1.5 py-0.5 font-mono text-[11px] font-bold text-amber-300 shadow">
          #{rankNumber}
        </div>
      )}
      {onRemove && (
        <button
          type="button"
          title="Remove from list"
          onPointerDown={(e) => e.stopPropagation()}
          onClick={(e) => {
            e.stopPropagation();
            onRemove();
          }}
          className="absolute right-2 top-2 z-30 flex h-6 w-6 items-center justify-center rounded-full bg-black/75 text-white/80 opacity-0 shadow transition-opacity group-hover/listcard:opacity-100 hover:bg-rose-500 hover:text-white cursor-pointer"
        >
          <X className="h-3.5 w-3.5" />
        </button>
      )}
      {children}
    </div>
  );
}

export function ArtistListCard({
  person,
  selectionMode,
  selected,
  onToggleSelect,
  onOpen,
}: {
  person: CustomListPersonView;
  selectionMode: boolean;
  selected: boolean;
  onToggleSelect: (shiftKey: boolean) => void;
  onOpen: () => void;
}) {
  return (
    <div
      role="button"
      tabIndex={0}
      onClick={(e) => {
        if (selectionMode) {
          onToggleSelect(e.shiftKey);
        } else {
          onOpen();
        }
      }}
      onKeyDown={(e) => {
        if (e.key === "Enter" || e.key === " ") {
          e.preventDefault();
          if (selectionMode) onToggleSelect(e.shiftKey);
          else onOpen();
        }
      }}
      className={cn(
        "group relative flex flex-col overflow-hidden rounded-xl border bg-[hsl(var(--card))]/70 transition-all cursor-pointer",
        selected
          ? "border-emerald-500 ring-2 ring-emerald-500/40"
          : "border-[hsl(var(--border))] hover:border-white/25 hover:bg-[hsl(var(--card))]",
      )}
    >
      <div className="relative aspect-[2/3] w-full overflow-hidden bg-[hsl(var(--muted))]/30">
        {person.profile_url ? (
          <img
            src={person.profile_url}
            alt={person.name}
            className="h-full w-full object-cover transition-transform duration-300 group-hover:scale-105"
            loading="lazy"
          />
        ) : (
          <div className="flex h-full w-full items-center justify-center text-[hsl(var(--muted-foreground))]/30">
            <Users className="h-8 w-8" />
          </div>
        )}
        {selectionMode && (
          <span
            className={cn(
              "absolute right-2 top-2 z-20 flex h-5 w-5 items-center justify-center rounded-full border",
              selected
                ? "border-emerald-400 bg-emerald-500 text-black"
                : "border-white/40 bg-black/60 text-transparent",
            )}
          >
            <Check className="h-3 w-3" strokeWidth={2.5} />
          </span>
        )}
      </div>
      <div className="p-2.5 space-y-0.5">
        <p className="truncate text-xs font-semibold text-[hsl(var(--foreground))]">
          {person.name}
        </p>
        {formatProfession(person.department) && (
          <p className="truncate text-[10px] text-[hsl(var(--muted-foreground))]">
            {formatProfession(person.department)}
          </p>
        )}
      </div>
    </div>
  );
}
