import { useEffect, useMemo, useRef, useState } from "react";
import { Plus, Tag } from "lucide-react";
import { cn } from "@/lib/utils";
import {
  addTags,
  cleanTag,
  filterTagSuggestions,
  hasTag,
  normalizeTagKey,
  parseTagInput,
  removeTag,
  type TagOption,
} from "@/lib/tags";
import { TagChip } from "@/components/ui/tag-chip";

interface TagInputProps {
  value: string[];
  onChange: (tags: string[]) => void;
  /** Existing tags offered as suggestions while typing. */
  suggestions?: TagOption[];
  placeholder?: string;
  disabled?: boolean;
  className?: string;
  inputId?: string;
  autoFocus?: boolean;
  /** When false, only tags already present in `suggestions` can be picked. */
  allowCreate?: boolean;
  /** Where the suggestion list opens relative to the input. */
  placement?: "bottom" | "top";
  emptyLabel?: string;
  "aria-label"?: string;
}

type Row =
  | { kind: "suggestion"; option: TagOption }
  | { kind: "create"; name: string };

const MAX_SUGGESTIONS = 8;

export function TagInput({
  value,
  onChange,
  suggestions = [],
  placeholder = "Add tags…",
  disabled = false,
  className,
  inputId,
  autoFocus = false,
  allowCreate = true,
  placement = "bottom",
  emptyLabel,
  "aria-label": ariaLabel,
}: TagInputProps) {
  const [query, setQuery] = useState("");
  const [open, setOpen] = useState(false);
  const [activeIndex, setActiveIndex] = useState(-1);
  const rootRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);

  const appendCanonical = (current: string[], raw: string): string[] => {
    let next = current;
    for (const tag of parseTagInput(raw)) {
      const match = suggestions.find(
        (option) =>
          normalizeTagKey(option.name) === normalizeTagKey(tag),
      );
      if (!allowCreate && !match) continue;
      next = addTags(next, match ? match.name : cleanTag(tag));
    }
    return next;
  };

  const filtered = useMemo(
    () => filterTagSuggestions(suggestions, query, value),
    [suggestions, query, value],
  );

  const cleaned = cleanTag(query);
  const alreadySelected = hasTag(value, cleaned);
  const exactSuggestion = suggestions.some(
    (option) => normalizeTagKey(option.name) === normalizeTagKey(cleaned),
  );

  const rows = useMemo<Row[]>(() => {
    const out: Row[] = filtered
      .slice(0, MAX_SUGGESTIONS)
      .map((option) => ({ kind: "suggestion", option }));
    if (allowCreate && cleaned && !alreadySelected && !exactSuggestion) {
      out.push({ kind: "create", name: cleaned });
    }
    return out;
  }, [filtered, cleaned, alreadySelected, exactSuggestion, allowCreate]);

  useEffect(() => {
    setActiveIndex(-1);
  }, [query]);

  function commitTag(raw: string) {
    const match = suggestions.find(
      (option) => normalizeTagKey(option.name) === normalizeTagKey(raw),
    );
    if (!match && !allowCreate) return;
    const name = match ? match.name : cleanTag(raw);
    if (!name) return;
    onChange(addTags(value, name));
    setQuery("");
    setActiveIndex(-1);
  }

  function pickRow(row: Row) {
    if (row.kind === "suggestion") {
      onChange(addTags(value, row.option.name));
    } else {
      onChange(addTags(value, row.name));
    }
    setQuery("");
    setActiveIndex(-1);
    inputRef.current?.focus();
  }

  function handleKeyDown(e: React.KeyboardEvent<HTMLInputElement>) {
    if (e.key === "Enter") {
      e.preventDefault();
      if (activeIndex >= 0 && rows[activeIndex]) {
        pickRow(rows[activeIndex]);
      } else if (query.trim()) {
        commitTag(query);
      }
      return;
    }
    if (e.key === "ArrowDown") {
      if (rows.length === 0) return;
      e.preventDefault();
      setOpen(true);
      setActiveIndex((idx) => (idx + 1) % rows.length);
      return;
    }
    if (e.key === "ArrowUp") {
      if (rows.length === 0) return;
      e.preventDefault();
      setOpen(true);
      setActiveIndex((idx) =>
        idx <= 0 ? rows.length - 1 : (idx - 1) % rows.length,
      );
      return;
    }
    if (e.key === "Escape") {
      if (open) {
        e.preventDefault();
        e.stopPropagation();
        setOpen(false);
        setActiveIndex(-1);
      }
      return;
    }
    if (e.key === "Backspace" && query === "" && value.length > 0) {
      onChange(value.slice(0, -1));
    }
  }

  function handleChange(e: React.ChangeEvent<HTMLInputElement>) {
    const raw = e.target.value;
    if (raw.includes(",")) {
      const parts = raw.split(",");
      const tail = parts.pop() ?? "";
      const completed = parts.join(",");
      if (completed.trim()) {
        onChange(appendCanonical(value, completed));
      }
      setQuery(tail);
      setOpen(true);
      return;
    }
    setQuery(raw);
    setOpen(true);
  }

  function handlePaste(e: React.ClipboardEvent<HTMLInputElement>) {
    const text = e.clipboardData.getData("text");
    if (!/[,;\n]/.test(text)) return;
    e.preventDefault();
    const next = appendCanonical(
      value,
      text.split(/[,;\n]/).map((part) => part.trim()).join(","),
    );
    onChange(next);
    setQuery("");
    setOpen(true);
  }

  return (
    <div ref={rootRef} className={cn("relative", className)}>
      <div
        onClick={() => inputRef.current?.focus()}
        onBlur={(e) => {
          if (e.currentTarget.contains(e.relatedTarget as Node | null)) return;
          if (query.trim()) {
            onChange(appendCanonical(value, query));
            setQuery("");
          }
          setOpen(false);
          setActiveIndex(-1);
        }}
        className={cn(
          "flex min-h-9 w-full flex-wrap items-center gap-1.5 rounded-lg border border-[hsl(var(--border))] bg-[hsl(var(--background))] px-2 py-1.5 transition-colors focus-within:border-[hsl(var(--muted-foreground))]/40 cursor-text",
          disabled && "pointer-events-none opacity-50",
        )}
      >
        {value.map((tag) => (
          <TagChip
            key={tag}
            tag={tag}
            onRemove={() => onChange(removeTag(value, tag))}
          />
        ))}
        <input
          ref={inputRef}
          id={inputId}
          type="text"
          value={query}
          disabled={disabled}
          autoFocus={autoFocus}
          autoComplete="off"
          role="combobox"
          aria-label={ariaLabel}
          aria-expanded={open && rows.length > 0}
          aria-autocomplete="list"
          onFocus={() => setOpen(true)}
          onChange={handleChange}
          onKeyDown={handleKeyDown}
          onPaste={handlePaste}
          placeholder={
            value.length === 0
              ? placeholder
              : allowCreate
                ? "Add another…"
                : "Pick another…"
          }
          className="h-6 min-w-[6rem] flex-1 bg-transparent text-xs text-[hsl(var(--foreground))] placeholder:text-[hsl(var(--muted-foreground))] focus:outline-none"
        />
      </div>

      {open && rows.length === 0 && !allowCreate && (
        <div
          className={cn(
            "absolute left-0 right-0 z-50 rounded-xl border border-[hsl(var(--border))] bg-[hsl(var(--popover))] px-2 py-3 text-center text-xs text-[hsl(var(--muted-foreground))] shadow-xl",
            placement === "top" ? "bottom-full mb-1.5" : "top-full mt-1.5",
          )}
        >
          {emptyLabel ?? (cleaned ? `No matching tags` : "No tags to suggest.")}
        </div>
      )}

      {open && rows.length > 0 && (
        <div
          role="listbox"
          className={cn(
            "absolute left-0 right-0 z-50 max-h-56 overflow-y-auto rounded-xl border border-[hsl(var(--border))] bg-[hsl(var(--popover))] p-1 shadow-xl",
            placement === "top" ? "bottom-full mb-1.5" : "top-full mt-1.5",
          )}
        >
          {rows.map((row, idx) => {
            const active = idx === activeIndex;
            const key =
              row.kind === "suggestion"
                ? `suggestion:${row.option.name}`
                : `create:${row.name}`;
            return (
              <button
                key={key}
                type="button"
                role="option"
                aria-selected={active}
                onMouseDown={(e) => e.preventDefault()}
                onMouseEnter={() => setActiveIndex(idx)}
                onClick={() => pickRow(row)}
                className={cn(
                  "flex w-full items-center justify-between gap-2 rounded-lg px-2 py-1.5 text-left text-xs transition-colors cursor-pointer",
                  active
                    ? "bg-[hsl(var(--accent))] text-[hsl(var(--foreground))]"
                    : "text-[hsl(var(--muted-foreground))] hover:bg-[hsl(var(--accent))]/60 hover:text-[hsl(var(--foreground))]",
                )}
              >
                {row.kind === "suggestion" ? (
                  <>
                    <span className="flex min-w-0 items-center gap-1.5">
                      <Tag className="h-3 w-3 shrink-0 opacity-60" />
                      <span className="truncate">{row.option.name}</span>
                    </span>
                    <span className="font-mono text-[10px] opacity-70 tabular-nums">
                      {row.option.count}
                    </span>
                  </>
                ) : (
                  <span className="flex min-w-0 items-center gap-1.5">
                    <Plus className="h-3 w-3 shrink-0" />
                    <span className="truncate">
                      Create &ldquo;{row.name}&rdquo;
                    </span>
                  </span>
                )}
              </button>
            );
          })}
        </div>
      )}
    </div>
  );
}
