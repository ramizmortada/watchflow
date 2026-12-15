import type { LucideIcon } from "lucide-react";
import { cn } from "@/lib/utils";

export interface SegmentedTabItem<T extends string> {
  id: T;
  label: string;
  Icon?: LucideIcon;
  count?: number;
  disabled?: boolean;
}

export interface SegmentedTabsProps<T extends string> {
  items: readonly SegmentedTabItem<T>[];
  value: T;
  onChange: (value: T) => void;
  fullWidth?: boolean;
  ariaLabel?: string;
  className?: string;
}

export function SegmentedTabs<T extends string>({
  items,
  value,
  onChange,
  fullWidth = false,
  ariaLabel,
  className,
}: SegmentedTabsProps<T>) {
  return (
    <div
      role="tablist"
      aria-label={ariaLabel}
      className={cn(
        "h-9 items-center rounded-lg border border-[hsl(var(--border))] bg-[hsl(var(--card))] p-1",
        fullWidth ? "flex w-full" : "inline-flex",
        className,
      )}
    >
      {items.map(({ id, label, Icon, count, disabled }) => {
        const active = value === id;
        return (
          <button
            key={id}
            type="button"
            role="tab"
            aria-selected={active}
            disabled={disabled}
            onClick={() => onChange(id)}
            className={cn(
              "inline-flex h-full items-center justify-center gap-1.5 rounded-md px-3 text-xs font-medium transition-colors duration-150 cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed",
              fullWidth && "flex-1 min-w-0",
              active
                ? "bg-[hsl(var(--accent))] text-[hsl(var(--foreground))] shadow-sm"
                : "text-[hsl(var(--muted-foreground))] hover:text-[hsl(var(--foreground))]",
            )}
          >
            {Icon && <Icon className="h-3.5 w-3.5 shrink-0" strokeWidth={1.5} />}
            <span className="truncate">{label}</span>
            {count !== undefined && (
              <span className="ml-0.5 font-mono text-[11px] opacity-70 tabular-nums">
                {count}
              </span>
            )}
          </button>
        );
      })}
    </div>
  );
}
