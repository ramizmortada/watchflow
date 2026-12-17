import * as React from "react";
import { Calendar, ChevronDown, ChevronLeft, ChevronRight } from "lucide-react";
import { Tooltip } from "@/components/ui/tooltip";
import { cn } from "@/lib/utils";

export interface YearDecadePickerProps {
  value: string; // "all" | "2020s" | "2024"
  onChange: (value: string) => void;
  availableYears?: number[];
  align?: "left" | "right";
  className?: string;
}

export function YearDecadePicker({
  value,
  onChange,
  availableYears,
  align = "right",
  className,
}: YearDecadePickerProps) {
  const [isOpen, setIsOpen] = React.useState(false);
  const popoverRef = React.useRef<HTMLDivElement>(null);

  const availableSet = React.useMemo(
    () => (availableYears ? new Set(availableYears) : null),
    [availableYears],
  );

  const defaultDecade = React.useMemo(() => {
    if (value && /^\d{4}/.test(value)) {
      return Math.floor(parseInt(value.slice(0, 4), 10) / 10) * 10;
    }
    if (availableYears && availableYears.length > 0) {
      return Math.floor(availableYears[0] / 10) * 10;
    }
    return Math.floor(new Date().getFullYear() / 10) * 10;
  }, [value, availableYears]);

  const [viewDecade, setViewDecade] = React.useState(defaultDecade);

  React.useEffect(() => {
    if (value && /^\d{4}/.test(value)) {
      setViewDecade(Math.floor(parseInt(value.slice(0, 4), 10) / 10) * 10);
    }
  }, [value]);

  React.useEffect(() => {
    if (!isOpen) return;
    const onDown = (e: MouseEvent) => {
      if (
        popoverRef.current &&
        !popoverRef.current.contains(e.target as Node)
      ) {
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

  const yearsInDecade = React.useMemo(
    () => Array.from({ length: 10 }, (_, i) => viewDecade + i),
    [viewDecade],
  );

  const decadeHasMatches = React.useMemo(() => {
    if (!availableSet) return true;
    return yearsInDecade.some((yr) => availableSet.has(yr));
  }, [availableSet, yearsInDecade]);

  const displayLabel = React.useMemo(() => {
    if (!value || value === "all") return "All Years";
    if (/^\d{4}s$/.test(value)) return `${value} Decade`;
    return value;
  }, [value]);

  return (
    <div ref={popoverRef} className={cn("relative inline-block", className)}>
      <button
        type="button"
        onClick={() => setIsOpen((v) => !v)}
        className={cn(
          "flex h-8 items-center justify-between gap-2 rounded-lg border border-[hsl(var(--border))] bg-[hsl(var(--card))] px-2.5 text-xs font-medium text-[hsl(var(--foreground))] transition-colors duration-150 hover:bg-[hsl(var(--accent))] cursor-pointer tabular-nums",
        )}
      >
        <span className="flex items-center gap-1.5 truncate">
          <Calendar className="h-3.5 w-3.5 shrink-0 text-[hsl(var(--muted-foreground))]" />
          <span className="truncate">{displayLabel}</span>
        </span>
        <ChevronDown
          className={cn(
            "h-3.5 w-3.5 shrink-0 text-[hsl(var(--muted-foreground))] transition-transform duration-150",
            isOpen && "rotate-180",
          )}
        />
      </button>

      {isOpen && (
        <div
          className={cn(
            "absolute top-full z-50 mt-1.5 w-72 rounded-xl border border-[hsl(var(--border))] bg-[hsl(var(--card))] p-3 shadow-[0_8px_24px_rgba(0,0,0,0.45)] tabular-nums",
            align === "left" ? "left-0" : "right-0",
          )}
        >
          {/* Decade Header Navigation */}
          <div className="mb-2.5 flex items-center justify-between border-b border-[hsl(var(--border))] pb-2">
            <Tooltip content="Previous decade" side="top">
              <button
                type="button"
                onClick={() => setViewDecade((d) => d - 10)}
                className="flex h-7 w-7 items-center justify-center rounded-lg border border-[hsl(var(--border))] bg-[hsl(var(--background))] text-[hsl(var(--muted-foreground))] hover:bg-[hsl(var(--accent))] hover:text-[hsl(var(--foreground))] cursor-pointer"
              >
                <ChevronLeft className="h-4 w-4" />
              </button>
            </Tooltip>

            <span className="text-xs font-medium text-[hsl(var(--foreground))]">
              {viewDecade}s ({viewDecade}–{viewDecade + 9})
            </span>

            <Tooltip content="Next decade" side="top">
              <button
                type="button"
                onClick={() => setViewDecade((d) => d + 10)}
                className="flex h-7 w-7 items-center justify-center rounded-lg border border-[hsl(var(--border))] bg-[hsl(var(--background))] text-[hsl(var(--muted-foreground))] hover:bg-[hsl(var(--accent))] hover:text-[hsl(var(--foreground))] cursor-pointer"
              >
                <ChevronRight className="h-4 w-4" />
              </button>
            </Tooltip>
          </div>

          {/* Quick Actions */}
          <div className="mb-2.5 grid grid-cols-2 gap-2">
            <button
              type="button"
              onClick={() => {
                onChange("all");
                setIsOpen(false);
              }}
              className={cn(
                "h-7 rounded-lg border text-xs font-medium transition-colors cursor-pointer",
                value === "all"
                  ? "border-[hsl(var(--border))] bg-[hsl(var(--accent))] text-[hsl(var(--foreground))] font-semibold"
                  : "border-[hsl(var(--border))] bg-[hsl(var(--background))] text-[hsl(var(--muted-foreground))] hover:bg-[hsl(var(--accent))] hover:text-[hsl(var(--foreground))]",
              )}
            >
              All Years
            </button>

            <button
              type="button"
              disabled={!decadeHasMatches}
              onClick={() => {
                onChange(`${viewDecade}s`);
                setIsOpen(false);
              }}
              className={cn(
                "h-7 rounded-lg border text-xs font-medium transition-colors cursor-pointer disabled:opacity-35 disabled:pointer-events-none",
                value === `${viewDecade}s`
                  ? "border-[hsl(var(--border))] bg-[hsl(var(--accent))] text-[hsl(var(--foreground))] font-semibold"
                  : "border-[hsl(var(--border))] bg-[hsl(var(--background))] text-[hsl(var(--muted-foreground))] hover:bg-[hsl(var(--accent))] hover:text-[hsl(var(--foreground))]",
              )}
            >
              Entire {viewDecade}s
            </button>
          </div>

          {/* 10 Years Grid */}
          <div className="grid grid-cols-5 gap-1.5">
            {yearsInDecade.map((yr) => {
              const yrStr = String(yr);
              const isSelected = value === yrStr;
              const isAvailable = !availableSet || availableSet.has(yr);
              return (
                <button
                  key={yr}
                  type="button"
                  disabled={!isAvailable}
                  onClick={() => {
                    onChange(yrStr);
                    setIsOpen(false);
                  }}
                  className={cn(
                    "h-7 rounded-md text-xs font-medium tabular-nums transition-colors cursor-pointer disabled:opacity-25 disabled:pointer-events-none",
                    isSelected
                      ? "bg-[hsl(var(--accent))] text-[hsl(var(--foreground))] font-semibold ring-1 ring-[hsl(var(--border))]"
                      : "text-[hsl(var(--muted-foreground))] hover:bg-[hsl(var(--accent))] hover:text-[hsl(var(--foreground))]",
                  )}
                >
                  {yr}
                </button>
              );
            })}
          </div>
        </div>
      )}
    </div>
  );
}
