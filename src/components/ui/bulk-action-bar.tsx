import { useContext, type ReactNode } from "react";
import { CheckSquare, Loader2, Square, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Tooltip } from "@/components/ui/tooltip";
import { PaginationFooterContext } from "@/components/ui/pagination-bar";
import { SELECTION_SURFACE_ATTRS } from "@/lib/selectionDismiss";
import { cn } from "@/lib/utils";

interface BulkActionBarProps {
  count: number;
  allSelected: boolean;
  canSelectAll?: boolean;
  onSelectAll: () => void;
  onClearSelection: () => void;
  onExit: () => void;
  busy?: boolean;
  children: ReactNode;
}

/**
 * Floating action bar shared by every selection mode page. Mirrors the
 * library action bar: numeric count badge, select-all icon toggle, icon-only
 * actions with tooltips, and a ghost exit button.
 */
export function BulkActionBar({
  count,
  allSelected,
  canSelectAll = true,
  onSelectAll,
  onClearSelection,
  onExit,
  busy = false,
  children,
}: BulkActionBarProps) {
  const allLabel = allSelected ? "Deselect All" : "Select All";
  const footerActive = useContext(PaginationFooterContext)?.footerActive ?? false;
  return (
    <div
      {...SELECTION_SURFACE_ATTRS}
      role="region"
      aria-label="Bulk actions"
      data-selection-bar
      onClick={(e) => e.stopPropagation()}
      className={cn(
        "fixed left-1/2 z-40 flex max-w-[95vw] -translate-x-1/2 flex-nowrap items-center gap-1.5 overflow-visible whitespace-nowrap rounded-2xl border border-[hsl(var(--border))] bg-[hsl(var(--card))] px-2.5 py-1.5 shadow-[0_12px_32px_rgba(0,0,0,0.5)] transition-[bottom] duration-200",
        footerActive ? "bottom-[3.75rem]" : "bottom-5",
      )}
    >
      <span className="inline-flex h-7 min-w-7 items-center justify-center gap-1 rounded-full bg-[hsl(var(--primary))]/15 px-2 font-mono text-xs font-semibold text-[hsl(var(--primary))] tabular-nums">
        {busy && <Loader2 className="h-3 w-3 animate-spin" />}
        {count}
      </span>
      <Tooltip content={allLabel} side="top">
        <Button
          type="button"
          size="icon"
          variant="ghost"
          className="h-8 w-8"
          aria-label={allLabel}
          disabled={busy || (!allSelected && !canSelectAll)}
          onClick={allSelected ? onClearSelection : onSelectAll}
        >
          {allSelected ? (
            <Square className="h-3.5 w-3.5" />
          ) : (
            <CheckSquare className="h-3.5 w-3.5" />
          )}
        </Button>
      </Tooltip>
      {children}
      <Tooltip content="Exit Selection" side="top">
        <Button
          type="button"
          size="icon"
          variant="ghost"
          className="h-8 w-8"
          aria-label="Exit Selection"
          disabled={busy}
          onClick={onExit}
        >
          <X className="h-3.5 w-3.5" />
        </Button>
      </Tooltip>
    </div>
  );
}
