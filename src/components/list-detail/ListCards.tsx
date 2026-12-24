import type * as React from "react";
import { useSortable } from "@dnd-kit/sortable";
import { CSS } from "@dnd-kit/utilities";
import { X } from "lucide-react";

import { cn } from "@/lib/utils";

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
          aria-label="Remove from list"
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
