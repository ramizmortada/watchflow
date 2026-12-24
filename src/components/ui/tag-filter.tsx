import { useEffect, useMemo, useRef, useState } from "react";
import { Check, ChevronDown, Search, Settings2, Tag } from "lucide-react";
import { cn } from "@/lib/utils";
import type { TagOption } from "@/lib/tags";

interface TagFilterProps {
  selected: string[];
  onChange: (next: string[]) => void;
  options: TagOption[];
  align?: "left" | "right";
  className?: string;
  title?: string;
  allLabel?: string;
  emptyLabel?: string;
  /** Shows a "Manage tags…" action at the bottom of the popover. */
  onManage?: () => void;
}

export function TagFilter({
  selected,
  onChange,
  options,
  align = "right",
  className,
  title = "Tags",
  allLabel = "All Tags",
  emptyLabel = "No tags yet",
  onManage,
}: TagFilterProps) {
  const [isOpen, setIsOpen] = useState(false);
  const [query, setQuery] = useState("");
  const popoverRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!isOpen) return;
    const onDown = (e: MouseEvent) => {
      if (popoverRef.current && !popoverRef.current.contains(e.target as Node)) {
        setIsOpen(false);
      }
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        setIsOpen(false);
        setQuery("");
      }
    };
    window.addEventListener("mousedown", onDown);
    window.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener("mousedown", onDown);
      window.removeEventListener("keydown", onKey);
    };
  }, [isOpen]);

  const selectedKeys = useMemo(
    () => new Set(selected.map((s) => s.toLowerCase())),
    [selected],
  );

  const displayLabel = useMemo(() => {
    if (selected.length === 0) return allLabel;
    if (selected.length === 1) return selected[0];
    return `${selected[0]} +${selected.length - 1}`;
  }, [selected, allLabel]);

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return options;
    return options.filter((option) => option.name.toLowerCase().includes(q));
  }, [options, query]);

  function toggleTag(name: string) {
    const key = name.toLowerCase();
    if (selectedKeys.has(key)) {
      onChange(selected.filter((s) => s.toLowerCase() !== key));
    } else {
      onChange([...selected, name]);
    }
  }

  return (
    <div ref={popoverRef} className={cn("relative inline-block", className)}>
      <button
        type="button"
        onClick={() => setIsOpen((o) => !o)}
        aria-expanded={isOpen}
        className={cn(
          "inline-flex h-8 items-center gap-1.5 rounded-lg border border-[hsl(var(--border))] bg-[hsl(var(--card))] px-2.5 text-xs font-medium text-[hsl(var(--foreground))] transition-colors hover:border-white/15 hover:bg-[hsl(var(--accent))]/50 cursor-pointer",
          selected.length > 0 &&
            "border-[hsl(var(--foreground))]/20 bg-[hsl(var(--accent))]/60",
        )}
      >
        <Tag
          className="h-3.5 w-3.5 text-[hsl(var(--muted-foreground))]"
          strokeWidth={1.5}
        />
        <span className="max-w-[140px] truncate">{displayLabel}</span>
        <ChevronDown className="h-3.5 w-3.5 text-[hsl(var(--muted-foreground))]" />
      </button>

      {isOpen && (
        <div
          className={cn(
            "absolute z-50 mt-1.5 w-64 rounded-xl border border-[hsl(var(--border))] bg-[hsl(var(--popover))] p-2 shadow-xl",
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
                className="text-[11px] font-medium text-[hsl(var(--muted-foreground))] transition-colors hover:text-[hsl(var(--foreground))] cursor-pointer"
              >
                Clear ({selected.length})
              </button>
            )}
          </div>

          {options.length > 5 && (
            <div className="relative mb-1.5">
              <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-[hsl(var(--muted-foreground))]" />
              <input
                autoFocus
                type="text"
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                placeholder="Search tags"
                className="h-8 w-full rounded-lg border border-[hsl(var(--border))] bg-[hsl(var(--background))] pl-8 pr-2.5 text-xs text-[hsl(var(--foreground))] placeholder:text-[hsl(var(--muted-foreground))] transition-colors focus:border-[hsl(var(--muted-foreground))]/40 focus:outline-none"
              />
            </div>
          )}

          <div className="max-h-64 space-y-0.5 overflow-y-auto pr-0.5">
            {options.length === 0 ? (
              <p className="px-2 py-3 text-center text-xs text-[hsl(var(--muted-foreground))]">
                {emptyLabel}
              </p>
            ) : filtered.length === 0 ? (
              <p className="px-2 py-3 text-center text-xs text-[hsl(var(--muted-foreground))]">
                No tags match &ldquo;{query.trim()}&rdquo;
              </p>
            ) : (
              filtered.map(({ name, count }) => {
                const isSelected = selectedKeys.has(name.toLowerCase());
                return (
                  <button
                    key={name}
                    type="button"
                    onClick={() => toggleTag(name)}
                    className={cn(
                      "flex w-full items-center justify-between rounded-lg px-2 py-1.5 text-xs transition-colors cursor-pointer",
                      isSelected
                        ? "bg-[hsl(var(--accent))] text-[hsl(var(--foreground))] font-medium"
                        : "text-[hsl(var(--muted-foreground))] hover:bg-[hsl(var(--accent))]/50 hover:text-[hsl(var(--foreground))]",
                    )}
                  >
                    <span className="flex min-w-0 items-center gap-2">
                      <span
                        className={cn(
                          "flex h-3.5 w-3.5 shrink-0 items-center justify-center rounded border",
                          isSelected
                            ? "border-[hsl(var(--foreground))]/50 bg-[hsl(var(--foreground))]/90 text-[hsl(var(--background))]"
                            : "border-[hsl(var(--border))]",
                        )}
                      >
                        {isSelected && (
                          <Check className="h-2.5 w-2.5" strokeWidth={2.5} />
                        )}
                      </span>
                      <span className="truncate">{name}</span>
                    </span>
                    <span className="ml-2 font-mono text-[11px] opacity-70 tabular-nums">
                      {count}
                    </span>
                  </button>
                );
              })
            )}
          </div>

          {onManage && (
            <div className="mt-1.5 border-t border-[hsl(var(--border))] pt-1.5">
              <button
                type="button"
                onClick={() => {
                  setIsOpen(false);
                  onManage();
                }}
                className="flex w-full items-center gap-2 rounded-lg px-2 py-1.5 text-left text-xs text-[hsl(var(--muted-foreground))] transition-colors hover:bg-[hsl(var(--accent))]/50 hover:text-[hsl(var(--foreground))] cursor-pointer"
              >
                <Settings2 className="h-3.5 w-3.5" strokeWidth={1.5} />
                Manage tags…
              </button>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
