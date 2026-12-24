import type { LucideIcon } from "lucide-react";
import { Tooltip } from "@/components/ui/tooltip";
import { cn } from "@/lib/utils";

export interface SegmentedTabItem<T extends string> {
  id: T;
  label: string;
  Icon?: LucideIcon;
  count?: number;
  disabled?: boolean;
  /** Tooltip/title text when iconOnly (defaults to label). */
  title?: string;
}

export interface SegmentedTabsProps<T extends string> {
  items: readonly SegmentedTabItem<T>[];
  value: T;
  onChange: (value: T) => void;
  fullWidth?: boolean;
  /** Show only the icon in each tab (label is used for title/aria-label). */
  iconOnly?: boolean;
  ariaLabel?: string;
  className?: string;
}

export function SegmentedTabs<T extends string>({
  items,
  value,
  onChange,
  fullWidth = false,
  iconOnly = false,
  ariaLabel,
  className,
}: SegmentedTabsProps<T>) {
  return (
    <div
      role="tablist"
      aria-label={ariaLabel}
      className={cn(
        "h-9 items-center gap-0.5 rounded-lg border border-[hsl(var(--border))] bg-[hsl(var(--card))] p-1",
        fullWidth ? "flex w-full" : "inline-flex",
        className,
      )}
    >
      {items.map(({ id, label, Icon, count, disabled, title }) => {
        const active = value === id;
        const tip = title ?? label;
        const button = (
          <button
            key={id}
            type="button"
            role="tab"
            aria-selected={active}
            disabled={disabled}
            aria-label={iconOnly ? tip : undefined}
            onClick={() => onChange(id)}
            className={cn(
              "inline-flex h-7 items-center justify-center gap-1.5 rounded-md text-xs font-medium transition-colors duration-150 cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed",
              iconOnly ? "min-w-7 gap-0 px-0" : "px-3",
              fullWidth && "flex-1 min-w-0",
              active
                ? "bg-[hsl(var(--accent))] text-[hsl(var(--foreground))] shadow-sm"
                : "text-[hsl(var(--muted-foreground))] hover:text-[hsl(var(--foreground))]",
            )}
          >
            {Icon && <Icon className="h-3.5 w-3.5 shrink-0" strokeWidth={1.5} />}
            {!iconOnly && <span className="truncate">{label}</span>}
            {count !== undefined && (
              <span className="ml-0.5 font-mono text-[11px] opacity-70 tabular-nums">
                {count}
              </span>
            )}
          </button>
        );
        return iconOnly ? (
          <Tooltip key={id} content={tip} side="bottom" className={cn(fullWidth && "flex-1 min-w-0")}>
            {button}
          </Tooltip>
        ) : (
          button
        );
      })}
    </div>
  );
}
