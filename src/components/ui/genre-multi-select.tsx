import * as React from "react";
import { Check, ChevronDown, Tag } from "lucide-react";
import { cn } from "@/lib/utils";

export interface GenreOption {
  name: string;
  count: number;
}

export interface GenreMultiSelectProps {
  selected: string[];
  onChange: (next: string[]) => void;
  options: GenreOption[];
  align?: "left" | "right";
  className?: string;
  title?: string;
  allLabel?: string;
  emptyLabel?: string;
  hideCounts?: boolean;
  icon?: React.ReactNode;
}

export function GenreMultiSelect({
  selected,
  onChange,
  options,
  align = "right",
  className,
  title = "Genres",
  allLabel = "All Genres",
  emptyLabel = "No genres available",
  hideCounts = false,
  icon,
}: GenreMultiSelectProps) {
  const [isOpen, setIsOpen] = React.useState(false);
  const popoverRef = React.useRef<HTMLDivElement>(null);

  React.useEffect(() => {
    if (!isOpen) return;
    const onDown = (e: MouseEvent) => {
      if (popoverRef.current && !popoverRef.current.contains(e.target as Node)) {
        setIsOpen(false);
      }
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setIsOpen(false);
    };
    window.addEventListener("mousedown", onDown);
    window.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener("mousedown", onDown);
      window.removeEventListener("keydown", onKey);
    };
  }, [isOpen]);

  const selectedKeys = React.useMemo(
    () => new Set(selected.map((s) => s.toLowerCase())),
    [selected],
  );

  const displayLabel = React.useMemo(() => {
    if (selected.length === 0) return allLabel;
    if (selected.length === 1) return selected[0];
    return `${selected[0]} +${selected.length - 1}`;
  }, [selected, allLabel]);

  function toggleGenre(name: string) {
    const key = name.toLowerCase();
    if (selectedKeys.has(key)) {
      onChange(selected.filter((g) => g.toLowerCase() !== key));
    } else {
      onChange([...selected, name]);
    }
  }

  return (
    <div ref={popoverRef} className={cn("relative inline-block", className)}>
      <button
        type="button"
        onClick={() => setIsOpen((o) => !o)}
        className={cn(
          "inline-flex h-8 items-center gap-1.5 rounded-lg border border-[hsl(var(--border))] bg-[hsl(var(--card))] px-2.5 text-xs font-medium text-[hsl(var(--foreground))] transition-colors hover:border-white/15 hover:bg-[hsl(var(--accent))]/50 cursor-pointer",
          selected.length > 0 && "border-[hsl(var(--primary))]/50",
        )}
      >
        {icon ?? <Tag className="h-3.5 w-3.5 text-[hsl(var(--muted-foreground))]" strokeWidth={1.5} />}
        <span className="max-w-[140px] truncate">{displayLabel}</span>
        <ChevronDown className="h-3.5 w-3.5 text-[hsl(var(--muted-foreground))]" />
      </button>

      {isOpen && (
        <div
          className={cn(
            "absolute z-50 mt-1.5 w-60 rounded-xl border border-[hsl(var(--border))] bg-[hsl(var(--popover))] p-2 shadow-xl",
            align === "left" ? "left-0" : "right-0",
          )}
        >
          <div className="mb-1.5 flex items-center justify-between px-1.5 py-1">
            <span className="text-[11px] font-semibold uppercase tracking-wider text-[hsl(var(--muted-foreground))]">
              {title}
            </span>
            {selected.length > 0 && (
              <button
                type="button"
                onClick={() => onChange([])}
                className="text-[11px] font-medium text-[hsl(var(--primary))] hover:underline cursor-pointer"
              >
                Clear ({selected.length})
              </button>
            )}
          </div>
          <div className="max-h-64 space-y-0.5 overflow-y-auto pr-0.5">
            {options.length === 0 ? (
              <p className="px-2 py-3 text-center text-xs text-[hsl(var(--muted-foreground))]">
                {emptyLabel}
              </p>
            ) : (
              options.map(({ name, count }) => {
                const isSelected = selectedKeys.has(name.toLowerCase());
                return (
                  <button
                    key={name}
                    type="button"
                    onClick={() => toggleGenre(name)}
                    className={cn(
                      "flex w-full items-center justify-between rounded-lg px-2 py-1.5 text-xs transition-colors cursor-pointer",
                      isSelected
                        ? "bg-[hsl(var(--accent))] text-[hsl(var(--foreground))] font-medium"
                        : "text-[hsl(var(--muted-foreground))] hover:bg-[hsl(var(--accent))]/50 hover:text-[hsl(var(--foreground))]",
                    )}
                  >
                    <span className="flex items-center gap-2 truncate">
                      <span
                        className={cn(
                          "flex h-3.5 w-3.5 shrink-0 items-center justify-center rounded border",
                          isSelected
                            ? "border-[hsl(var(--primary))] bg-[hsl(var(--primary))] text-[hsl(var(--primary-foreground))]"
                            : "border-[hsl(var(--border))]",
                        )}
                      >
                        {isSelected && <Check className="h-2.5 w-2.5" strokeWidth={2.5} />}
                      </span>
                      <span className="truncate">{name}</span>
                    </span>
                    {!hideCounts && (
                      <span className="ml-2 font-mono text-[11px] opacity-70 tabular-nums">
                        {count}
                      </span>
                    )}
                  </button>
                );
              })
            )}
          </div>
        </div>
      )}
    </div>
  );
}
