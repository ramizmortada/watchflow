import { ChevronLeft, ChevronRight } from "lucide-react";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";

interface PaginationBarProps {
  page: number;
  totalPages: number;
  totalItems: number;
  pageSize?: number;
  itemCountOnPage?: number;
  onPageChange: (page: number) => void;
  className?: string;
}

export function PaginationBar({
  page,
  totalPages,
  totalItems,
  pageSize = 36,
  itemCountOnPage,
  onPageChange,
  className,
}: PaginationBarProps) {
  if (totalPages <= 1 || totalItems <= 0) return null;

  const safePage = Math.min(Math.max(1, page), totalPages);
  const start = (safePage - 1) * pageSize + 1;
  const end =
    itemCountOnPage != null
      ? Math.min(start + Math.max(0, itemCountOnPage - 1), totalItems)
      : Math.min(safePage * pageSize, totalItems);

  return (
    <div
      className={cn(
        "flex flex-wrap items-center justify-between gap-3 rounded-xl border border-[hsl(var(--border))] bg-[hsl(var(--card))] px-4 py-2.5 text-xs text-[hsl(var(--muted-foreground))]",
        className,
      )}
    >
      <span className="tabular-nums">
        Showing {start.toLocaleString()}–{end.toLocaleString()} of{" "}
        {totalItems.toLocaleString()}
      </span>

      <div className="flex items-center gap-2">
        <Button
          variant="secondary"
          size="sm"
          disabled={safePage <= 1}
          onClick={() => onPageChange(Math.max(1, safePage - 1))}
          className="gap-1 px-2.5"
        >
          <ChevronLeft className="h-3.5 w-3.5" />
          Prev
        </Button>

        <span className="px-1.5 font-medium text-[hsl(var(--foreground))] tabular-nums">
          Page {safePage} of {totalPages}
        </span>

        <Button
          variant="secondary"
          size="sm"
          disabled={safePage >= totalPages}
          onClick={() => onPageChange(Math.min(totalPages, safePage + 1))}
          className="gap-1 px-2.5"
        >
          Next
          <ChevronRight className="h-3.5 w-3.5" />
        </Button>
      </div>
    </div>
  );
}
