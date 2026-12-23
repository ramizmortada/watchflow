import * as React from "react";
import { Check, ChevronDown, Search } from "lucide-react";
import { CountryFlag } from "@/components/ui/country-flag";
import type { FacetOption } from "@/lib/tmdbFacets";
import { rankByQuery } from "@/lib/fuzzy";
import { cn } from "@/lib/utils";

export interface FacetComboboxProps {
  value: string;
  onChange: (value: string) => void;
  options: FacetOption[];
  /** Label for the reset option (value "all"), shown first in the list. */
  allLabel: string;
  searchPlaceholder?: string;
  /** Render a flag beside each option (country codes). */
  showFlags?: boolean;
  align?: "left" | "right";
  className?: string;
  popoverClassName?: string;
}

/**
 * Shared searchable select used for language and country filters across
 * Discover and Library. Supports keyboard navigation, code/label search,
 * and optional country flags.
 */
export function FacetCombobox({
  value,
  onChange,
  options,
  allLabel,
  searchPlaceholder = "Search...",
  showFlags = false,
  align = "left",
  className,
  popoverClassName,
}: FacetComboboxProps) {
  const [isOpen, setIsOpen] = React.useState(false);
  const [query, setQuery] = React.useState("");
  const [activeIndex, setActiveIndex] = React.useState(0);
  const rootRef = React.useRef<HTMLDivElement>(null);
  const inputRef = React.useRef<HTMLInputElement>(null);
  const listRef = React.useRef<HTMLDivElement>(null);

  const allOptions = React.useMemo<FacetOption[]>(
    () => [{ value: "all", label: allLabel }, ...options],
    [allLabel, options],
  );

  const filteredOptions = React.useMemo(() => {
    if (!query.trim()) return allOptions;
    return rankByQuery(allOptions, query, (o) => ({
      title: o.label,
      altTitles: [o.value],
    })).map((r) => r.item);
  }, [allOptions, query]);

  const selected =
    allOptions.find((o) => o.value === value) ?? allOptions[0];

  React.useEffect(() => {
    if (!isOpen) return;
    const onDown = (e: MouseEvent) => {
      if (rootRef.current && !rootRef.current.contains(e.target as Node)) {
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

  React.useEffect(() => {
    if (!isOpen) return;
    const idx = filteredOptions.findIndex((o) => o.value === value);
    setActiveIndex(idx >= 0 ? idx : 0);
    setQuery("");
    const raf = window.requestAnimationFrame(() => {
      inputRef.current?.focus();
    });
    return () => window.cancelAnimationFrame(raf);
    // Only reset when the popover opens; search typing must not reset.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isOpen]);

  React.useEffect(() => {
    if (!isOpen) return;
    const el = listRef.current?.querySelector<HTMLElement>(
      `[data-index="${activeIndex}"]`,
    );
    el?.scrollIntoView({ block: "nearest" });
  }, [activeIndex, isOpen]);

  const close = () => setIsOpen(false);

  const commit = (next: string) => {
    onChange(next);
    close();
  };

  const handleKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === "Escape") {
      e.preventDefault();
      close();
      return;
    }
    if (e.key === "ArrowDown") {
      e.preventDefault();
      setActiveIndex((i) =>
        filteredOptions.length === 0 ? 0 : (i + 1) % filteredOptions.length,
      );
      return;
    }
    if (e.key === "ArrowUp") {
      e.preventDefault();
      setActiveIndex((i) =>
        filteredOptions.length === 0
          ? 0
          : (i - 1 + filteredOptions.length) % filteredOptions.length,
      );
      return;
    }
    if (e.key === "Enter") {
      e.preventDefault();
      const opt = filteredOptions[activeIndex];
      if (opt) commit(opt.value);
    }
  };

  return (
    <div ref={rootRef} className={cn("relative inline-block", className)}>
      <button
        type="button"
        role="combobox"
        aria-expanded={isOpen}
        aria-haspopup="listbox"
        onClick={() => setIsOpen((o) => !o)}
        className={cn(
          "inline-flex h-8 w-full items-center justify-between gap-1.5 rounded-lg border border-[hsl(var(--border))] bg-[hsl(var(--card))] px-2.5 text-xs font-medium text-[hsl(var(--foreground))] transition-colors hover:border-white/15 hover:bg-[hsl(var(--accent))]/50 cursor-pointer",
          value !== "all" && "border-[hsl(var(--primary))]/50",
        )}
      >
        <span className="flex min-w-0 items-center gap-1.5">
          {showFlags && <CountryFlag code={selected.value} />}
          <span className="truncate">{selected.label}</span>
        </span>
        <ChevronDown className="h-3.5 w-3.5 shrink-0 text-[hsl(var(--muted-foreground))]" />
      </button>

      {isOpen && (
        <div
          className={cn(
            "absolute z-50 mt-1.5 w-64 rounded-xl border border-[hsl(var(--border))] bg-[hsl(var(--popover))] p-1.5 shadow-xl",
            align === "right" ? "right-0" : "left-0",
            popoverClassName,
          )}
        >
          <div className="relative mb-1.5">
            <Search className="pointer-events-none absolute left-2 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-[hsl(var(--muted-foreground))]" />
            <input
              ref={inputRef}
              type="text"
              value={query}
              onChange={(e) => {
                setQuery(e.target.value);
                setActiveIndex(0);
              }}
              onKeyDown={handleKeyDown}
              placeholder={searchPlaceholder}
              aria-label={searchPlaceholder}
              className="h-8 w-full rounded-lg border border-[hsl(var(--border))] bg-[hsl(var(--background))] pl-7 pr-2 text-xs text-[hsl(var(--foreground))] placeholder:text-[hsl(var(--muted-foreground))] outline-none focus:border-[hsl(var(--primary))]/60"
            />
          </div>
          <div
            ref={listRef}
            role="listbox"
            className="max-h-64 space-y-0.5 overflow-y-auto"
          >
            {filteredOptions.length === 0 ? (
              <div className="px-2 py-3 text-center text-xs text-[hsl(var(--muted-foreground))]">
                No matches
              </div>
            ) : (
              filteredOptions.map((opt, index) => {
                const isSelected = opt.value === value;
                const isActive = index === activeIndex;
                return (
                  <button
                    key={opt.value}
                    type="button"
                    role="option"
                    aria-selected={isSelected}
                    data-index={index}
                    onMouseEnter={() => setActiveIndex(index)}
                    onClick={() => commit(opt.value)}
                    className={cn(
                      "flex w-full items-center justify-between gap-2 rounded-lg px-2 py-1.5 text-left text-xs transition-colors cursor-pointer",
                      isActive
                        ? "bg-[hsl(var(--accent))] text-[hsl(var(--foreground))]"
                        : isSelected
                          ? "bg-[hsl(var(--accent))]/70 text-[hsl(var(--foreground))]"
                          : "text-[hsl(var(--muted-foreground))] hover:bg-[hsl(var(--accent))]/50 hover:text-[hsl(var(--foreground))]",
                    )}
                  >
                    <span className="flex min-w-0 items-center gap-2">
                      {showFlags && <CountryFlag code={opt.value} />}
                      <span
                        className={cn(
                          "truncate",
                          isSelected && "font-medium",
                        )}
                      >
                        {opt.label}
                      </span>
                    </span>
                    {isSelected && (
                      <Check className="h-3.5 w-3.5 shrink-0 text-[hsl(var(--primary))]" />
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
