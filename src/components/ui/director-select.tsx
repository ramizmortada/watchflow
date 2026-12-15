import * as React from "react";
import { Check, ChevronDown, User } from "lucide-react";
import { Tooltip } from "@/components/ui/tooltip";
import { cn } from "@/lib/utils";

export interface DirectorOption {
  name: string;
  count: number;
}

export interface DirectorSelectProps {
  value: string; // "all" | director name
  onChange: (value: string) => void;
  options: DirectorOption[];
  className?: string;
}

export function DirectorSelect({
  value,
  onChange,
  options,
  className,
}: DirectorSelectProps) {
  const [isOpen, setIsOpen] = React.useState(false);
  const [sortBy, setSortBy] = React.useState<"name" | "count">("name");
  const popoverRef = React.useRef<HTMLDivElement>(null);

  const sortedOptions = React.useMemo(() => {
    const copy = [...options];
    if (sortBy === "count") {
      copy.sort((a, b) => b.count - a.count || a.name.localeCompare(b.name));
    } else {
      copy.sort((a, b) => a.name.localeCompare(b.name));
    }
    return copy;
  }, [options, sortBy]);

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

  const displayLabel = value === "all" ? "All Directors" : value;

  return (
    <div ref={popoverRef} className={cn("relative inline-block", className)}>
      <button
        type="button"
        onClick={() => setIsOpen((o) => !o)}
        className={cn(
          "inline-flex h-8 items-center gap-1.5 rounded-lg border border-[hsl(var(--border))] bg-[hsl(var(--card))] px-2.5 text-xs font-medium text-[hsl(var(--foreground))] transition-colors hover:border-white/15 hover:bg-[hsl(var(--accent))]/50 cursor-pointer",
          value !== "all" && "border-[hsl(var(--primary))]/50",
        )}
      >
        <User className="h-3.5 w-3.5 text-[hsl(var(--muted-foreground))]" strokeWidth={1.5} />
        <span className="max-w-[130px] truncate">{displayLabel}</span>
        <ChevronDown className="h-3.5 w-3.5 text-[hsl(var(--muted-foreground))]" />
      </button>

      {isOpen && (
        <div className="absolute right-0 z-50 mt-1.5 w-64 rounded-xl border border-[hsl(var(--border))] bg-[hsl(var(--popover))] p-2 shadow-xl">
          <div className="mb-1.5 flex items-center justify-between px-1.5 py-1">
            <span className="text-[11px] font-semibold uppercase tracking-wider text-[hsl(var(--muted-foreground))]">
              Directors
            </span>
            <div className="flex items-center gap-2">
              <Tooltip
                content={sortBy === "name" ? "Sort by title count" : "Sort alphabetically"}
                side="top"
              >
                <button
                  type="button"
                  onClick={() => setSortBy((s) => (s === "name" ? "count" : "name"))}
                  className="rounded border border-[hsl(var(--border))] px-1.5 py-0.5 text-[10px] font-medium text-[hsl(var(--muted-foreground))] hover:bg-[hsl(var(--accent))]/50 hover:text-[hsl(var(--foreground))] cursor-pointer"
                >
                  {sortBy === "name" ? "A–Z" : "Count"}
                </button>
              </Tooltip>
              {value !== "all" && (
                <button
                  type="button"
                  onClick={() => {
                    onChange("all");
                    setIsOpen(false);
                  }}
                  className="text-[11px] font-medium text-[hsl(var(--primary))] hover:underline cursor-pointer"
                >
                  Reset
                </button>
              )}
            </div>
          </div>
          <div className="max-h-64 space-y-0.5 overflow-y-auto pr-0.5">
            <button
              type="button"
              onClick={() => {
                onChange("all");
                setIsOpen(false);
              }}
              className={cn(
                "flex w-full items-center justify-between rounded-lg px-2 py-1.5 text-xs transition-colors cursor-pointer",
                value === "all"
                  ? "bg-[hsl(var(--accent))] text-[hsl(var(--foreground))] font-medium"
                  : "text-[hsl(var(--muted-foreground))] hover:bg-[hsl(var(--accent))]/50 hover:text-[hsl(var(--foreground))]",
              )}
            >
              <span>All Directors</span>
              {value === "all" && (
                <Check className="h-3.5 w-3.5 text-[hsl(var(--primary))]" strokeWidth={2} />
              )}
            </button>

            {sortedOptions.map(({ name, count }) => {
              const isSelected = value === name;
              return (
                <button
                  key={name}
                  type="button"
                  onClick={() => {
                    onChange(name);
                    setIsOpen(false);
                  }}
                  className={cn(
                    "flex w-full items-center justify-between rounded-lg px-2 py-1.5 text-xs transition-colors cursor-pointer",
                    isSelected
                      ? "bg-[hsl(var(--accent))] text-[hsl(var(--foreground))] font-medium"
                      : "text-[hsl(var(--muted-foreground))] hover:bg-[hsl(var(--accent))]/50 hover:text-[hsl(var(--foreground))]",
                  )}
                >
                  <span className="truncate">{name}</span>
                  <span className="ml-2 font-mono text-[11px] opacity-70 tabular-nums">
                    {count}
                  </span>
                </button>
              );
            })}
          </div>
        </div>
      )}
    </div>
  );
}
