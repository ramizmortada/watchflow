import { useEffect, useId, useMemo, useRef, useState } from "react";
import { Check, Loader2, Minus, Plus, Search, Tag } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Tooltip } from "@/components/ui/tooltip";
import { cleanTag, normalizeTagKey, type TagOption } from "@/lib/tags";
import { cn } from "@/lib/utils";

export interface BulkTagActionProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** Every known tag, offered in the list. */
  suggestions: TagOption[];
  /** Tags on the current selection; `count` is how many selected items carry each. */
  selectedTags: TagOption[];
  /** Number of selected items (drives the all / some / none state). */
  selectedCount: number;
  disabled?: boolean;
  /** Add or remove one tag across the whole selection. */
  onToggleTag: (tag: string, remove: boolean) => Promise<void>;
}

type TagState = "all" | "some" | "none";

type Row =
  | { kind: "tag"; name: string; appliedCount: number; state: TagState }
  | { kind: "create"; name: string };

function tagState(appliedCount: number, total: number): TagState {
  if (total > 0 && appliedCount >= total) return "all";
  if (appliedCount > 0) return "some";
  return "none";
}

const rowBase =
  "flex w-full items-center justify-between gap-2 rounded-lg border px-2 py-1.5 text-left text-xs transition-colors cursor-pointer disabled:cursor-default";

/**
 * Icon action in the floating bulk bar that opens an inline tag list.
 * Tags are highlighted by state (on all / on some / on none) and clicking a
 * tag toggles it across the selection directly. The combo input filters the
 * list, and typing a brand-new tag offers a create row.
 */
export function BulkTagAction({
  open,
  onOpenChange,
  suggestions,
  selectedTags,
  selectedCount,
  disabled = false,
  onToggleTag,
}: BulkTagActionProps) {
  const label = "Edit tags";
  const listId = useId();
  const [query, setQuery] = useState("");
  const [activeIndex, setActiveIndex] = useState(-1);
  const [pendingTag, setPendingTag] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const rootRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (open) {
      setQuery("");
      setActiveIndex(-1);
      setError(null);
    }
  }, [open]);

  useEffect(() => {
    setActiveIndex(-1);
  }, [query]);

  // Click outside the popover closes only the popover; selection dismissal is
  // handled separately by the page's outside-click contract.
  useEffect(() => {
    if (!open) return;
    const handlePointerDown = (e: PointerEvent) => {
      const root = rootRef.current;
      const target = e.target as Node | null;
      if (!root || !target || root.contains(target)) return;
      onOpenChange(false);
    };
    document.addEventListener("pointerdown", handlePointerDown, true);
    return () =>
      document.removeEventListener("pointerdown", handlePointerDown, true);
  }, [open, onOpenChange]);

  useEffect(() => {
    if (!open) return;
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key !== "Escape" || e.defaultPrevented) return;
      e.preventDefault();
      e.stopPropagation();
      onOpenChange(false);
    };
    document.addEventListener("keydown", handleKeyDown, true);
    return () => document.removeEventListener("keydown", handleKeyDown, true);
  }, [open, onOpenChange]);

  // Known tags plus any tag present on the selection that is not in the wider
  // tag list yet. Order stays stable while tags are toggled.
  const universe = useMemo(() => {
    const map = new Map<string, { name: string; appliedCount: number }>();
    for (const option of suggestions) {
      const key = normalizeTagKey(option.name);
      if (!key) continue;
      if (!map.has(key)) map.set(key, { name: option.name, appliedCount: 0 });
    }
    for (const option of selectedTags) {
      const key = normalizeTagKey(option.name);
      if (!key) continue;
      const existing = map.get(key);
      if (existing) {
        existing.appliedCount = Math.max(existing.appliedCount, option.count);
      } else {
        map.set(key, { name: option.name, appliedCount: option.count });
      }
    }
    return Array.from(map.entries()).map(([key, entry]) => ({
      key,
      ...entry,
      state: tagState(entry.appliedCount, selectedCount),
    }));
  }, [suggestions, selectedTags, selectedCount]);

  const q = normalizeTagKey(query);
  const cleaned = cleanTag(query);
  const rows = useMemo<Row[]>(() => {
    const filtered = universe.filter(
      (entry) => !q || entry.key.includes(q),
    );
    const out: Row[] = filtered.map((entry) => ({
      kind: "tag",
      name: entry.name,
      appliedCount: entry.appliedCount,
      state: entry.state,
    }));
    if (cleaned) {
      const key = normalizeTagKey(cleaned);
      const exists = universe.some((entry) => entry.key === key);
      if (!exists) out.push({ kind: "create", name: cleaned });
    }
    return out;
  }, [universe, q, cleaned]);

  const activeRowIndex =
    activeIndex >= 0 && activeIndex < rows.length ? activeIndex : -1;

  async function runToggle(name: string, remove: boolean, clearQuery: boolean) {
    if (pendingTag) return;
    const key = normalizeTagKey(name);
    setPendingTag(key);
    setError(null);
    try {
      await onToggleTag(name, remove);
      if (clearQuery) setQuery("");
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setPendingTag((current) => (current === key ? null : current));
    }
  }

  function activateRow(row: Row) {
    if (row.kind === "create") {
      void runToggle(row.name, false, true);
    } else {
      void runToggle(row.name, row.state === "all", false);
    }
  }

  function handleKeyDown(e: React.KeyboardEvent<HTMLInputElement>) {
    if (e.key === "ArrowDown") {
      if (rows.length === 0) return;
      e.preventDefault();
      setActiveIndex((idx) => (idx + 1) % rows.length);
      return;
    }
    if (e.key === "ArrowUp") {
      if (rows.length === 0) return;
      e.preventDefault();
      setActiveIndex((idx) =>
        idx <= 0 ? rows.length - 1 : (idx - 1) % rows.length,
      );
      return;
    }
    if (e.key === "Enter") {
      if (rows.length === 0) return;
      e.preventDefault();
      if (activeRowIndex >= 0 && rows[activeRowIndex]) {
        activateRow(rows[activeRowIndex]);
      } else if (rows.length === 1) {
        activateRow(rows[0]);
      }
    }
  }

  return (
    <div ref={rootRef} className="relative">
      <Tooltip content={label} side="top">
        <Button
          type="button"
          size="icon"
          variant="outline"
          className="h-8 w-8"
          aria-label={label}
          aria-expanded={open}
          disabled={disabled || selectedCount === 0}
          onClick={() => onOpenChange(!open)}
        >
          <Tag
            className="h-3.5 w-3.5 text-[hsl(var(--primary))]"
            strokeWidth={1.75}
          />
        </Button>
      </Tooltip>

      {open && (
        <div
          role="group"
          aria-label={label}
          data-selection-surface=""
          data-selection-popover=""
          className="absolute bottom-full left-1/2 z-50 mb-2 w-72 -translate-x-1/2 rounded-xl border border-[hsl(var(--border))] bg-[hsl(var(--popover))] p-2 shadow-xl"
        >
          <div className="mb-1.5 flex items-baseline justify-between gap-2 px-0.5">
            <p className="text-[11px] font-semibold uppercase tracking-wider text-[hsl(var(--muted-foreground))]">
              Edit tags
            </p>
            <span className="text-[10px] text-[hsl(var(--muted-foreground))]">
              Click to toggle
            </span>
          </div>

          <div className="relative">
            <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-[hsl(var(--muted-foreground))]" />
            <input
              ref={inputRef}
              type="text"
              value={query}
              autoFocus
              autoComplete="off"
              role="combobox"
              aria-label="Filter tags"
              aria-expanded={rows.length > 0}
              aria-controls={listId}
              aria-autocomplete="list"
              onChange={(e) => setQuery(e.target.value)}
              onKeyDown={handleKeyDown}
              placeholder="Filter or create a tag…"
              className="h-8 w-full rounded-lg border border-[hsl(var(--border))] bg-[hsl(var(--background))] pl-8 pr-2.5 text-xs text-[hsl(var(--foreground))] placeholder:text-[hsl(var(--muted-foreground))] focus:border-[hsl(var(--muted-foreground))]/40 focus:outline-none"
            />
          </div>

          <div
            id={listId}
            role="listbox"
            aria-label="Tags"
            aria-multiselectable="true"
            className="mt-1.5 max-h-56 space-y-0.5 overflow-y-auto pr-0.5"
          >
            {rows.length === 0 ? (
              <p className="px-2 py-3 text-center text-xs text-[hsl(var(--muted-foreground))]">
                {universe.length === 0
                  ? "No tags yet. Type to create one."
                  : "No matching tags."}
              </p>
            ) : (
              rows.map((row, idx) => {
                const isActive = idx === activeRowIndex;
                const key = normalizeTagKey(row.name);
                const pending = pendingTag === key;
                if (row.kind === "create") {
                  return (
                    <button
                      key={`create:${row.name}`}
                      type="button"
                      role="option"
                      aria-selected={false}
                      aria-label={`Create tag "${row.name}" and add it to all`}
                      disabled={pendingTag !== null}
                      onMouseDown={(e) => e.preventDefault()}
                      onMouseEnter={() => setActiveIndex(idx)}
                      onClick={() => activateRow(row)}
                      className={cn(
                        rowBase,
                        "border-transparent text-[hsl(var(--foreground))] hover:bg-[hsl(var(--accent))]/60",
                        isActive &&
                          "ring-1 ring-inset ring-[hsl(var(--foreground))]/20",
                        pending && "opacity-70",
                      )}
                    >
                      <span className="flex min-w-0 items-center gap-1.5">
                        {pending ? (
                          <Loader2 className="h-3 w-3 shrink-0 animate-spin" />
                        ) : (
                          <Plus className="h-3 w-3 shrink-0" />
                        )}
                        <span className="truncate">
                          Create &ldquo;{row.name}&rdquo;
                        </span>
                      </span>
                      <span className="shrink-0 text-[10px] text-[hsl(var(--muted-foreground))]">
                        Add to all
                      </span>
                    </button>
                  );
                }
                return (
                  <button
                    key={`tag:${key}`}
                    type="button"
                    role="option"
                    aria-selected={row.state !== "none"}
                    aria-label={`${row.name} — ${
                      row.state === "all"
                        ? `applied to all, click to remove`
                        : row.state === "some"
                          ? `applied to ${row.appliedCount} of ${selectedCount}, click to add to all`
                          : "not applied, click to add to all"
                    }`}
                    disabled={pendingTag !== null}
                    onMouseDown={(e) => e.preventDefault()}
                    onMouseEnter={() => setActiveIndex(idx)}
                    onClick={() => activateRow(row)}
                    className={cn(
                      rowBase,
                      row.state === "all"
                        ? "border-emerald-400/50 bg-emerald-500/15 text-emerald-200 hover:bg-emerald-500/20"
                        : row.state === "some"
                          ? "border-amber-400/40 bg-amber-500/10 text-amber-200 hover:bg-amber-500/15"
                          : "border-transparent text-[hsl(var(--muted-foreground))] hover:bg-[hsl(var(--accent))]/60 hover:text-[hsl(var(--foreground))]",
                      isActive &&
                        "ring-1 ring-inset ring-[hsl(var(--foreground))]/20",
                      pending && "opacity-70",
                    )}
                  >
                    <span className="flex min-w-0 items-center gap-1.5">
                      <Tag className="h-3 w-3 shrink-0 opacity-70" />
                      <span className="truncate">{row.name}</span>
                    </span>
                    {pending ? (
                      <Loader2 className="h-3 w-3 shrink-0 animate-spin" />
                    ) : row.state === "all" ? (
                      <Check className="h-3.5 w-3.5 shrink-0" />
                    ) : row.state === "some" ? (
                      <span className="flex shrink-0 items-center gap-1 text-[10px] font-medium tabular-nums">
                        <Minus className="h-3 w-3" />
                        {row.appliedCount}/{selectedCount}
                      </span>
                    ) : null}
                  </button>
                );
              })
            )}
          </div>

          {error && (
            <p
              role="alert"
              className="mt-2 rounded-lg border border-rose-500/30 bg-rose-500/10 px-2.5 py-2 text-xs text-rose-300"
            >
              {error}
            </p>
          )}
        </div>
      )}
    </div>
  );
}
