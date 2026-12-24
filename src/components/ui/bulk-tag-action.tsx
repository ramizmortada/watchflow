import { useEffect, useRef, useState } from "react";
import { Loader2, TagPlus, TagX } from "lucide-react";
import { Button } from "@/components/ui/button";
import { TagInput } from "@/components/ui/tag-input";
import { Tooltip } from "@/components/ui/tooltip";
import type { TagOption } from "@/lib/tags";

interface BulkTagActionProps {
  mode: "add" | "remove";
  open: boolean;
  onOpenChange: (open: boolean) => void;
  suggestions: TagOption[];
  disabled?: boolean;
  onSubmit: (tags: string[]) => Promise<void>;
}

/**
 * Icon action in the floating bulk bar that opens an inline combo-box popover
 * for adding or removing tags. No modal dialog.
 */
export function BulkTagAction({
  mode,
  open,
  onOpenChange,
  suggestions,
  disabled = false,
  onSubmit,
}: BulkTagActionProps) {
  const isAdd = mode === "add";
  const label = isAdd ? "Add tags" : "Remove tags";
  const [tags, setTags] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const rootRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (open) {
      setTags([]);
      setError(null);
      setBusy(false);
    }
  }, [open]);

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
      if (e.key !== "Escape" || e.defaultPrevented || busy) return;
      e.preventDefault();
      e.stopPropagation();
      onOpenChange(false);
    };
    document.addEventListener("keydown", handleKeyDown, true);
    return () => document.removeEventListener("keydown", handleKeyDown, true);
  }, [open, busy, onOpenChange]);

  async function handleSubmit() {
    if (busy || tags.length === 0) return;
    setBusy(true);
    setError(null);
    try {
      await onSubmit(tags);
      onOpenChange(false);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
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
          disabled={disabled || busy}
          onClick={() => onOpenChange(!open)}
        >
          {isAdd ? (
            <TagPlus
              className="h-3.5 w-3.5 text-[hsl(var(--primary))]"
              strokeWidth={1.75}
            />
          ) : (
            <TagX className="h-3.5 w-3.5 text-rose-400" strokeWidth={1.75} />
          )}
        </Button>
      </Tooltip>

      {open && (
        <div
          role="group"
          aria-label={label}
          data-selection-surface=""
          data-selection-popover=""
          className="absolute bottom-full right-0 z-50 mb-2 w-72 rounded-xl border border-[hsl(var(--border))] bg-[hsl(var(--popover))] p-2 shadow-xl"
        >
          <p className="mb-1.5 px-0.5 text-[11px] font-semibold uppercase tracking-wider text-[hsl(var(--muted-foreground))]">
            {label}
          </p>
          <TagInput
            value={tags}
            onChange={setTags}
            suggestions={suggestions}
            allowCreate={isAdd}
            placement="top"
            placeholder={
              isAdd ? "e.g. favorite, rewatch" : "Search tags to remove"
            }
            emptyLabel={
              suggestions.length === 0
                ? "No tags on the current selection."
                : "No matching tags."
            }
            autoFocus
            disabled={busy}
            aria-label={label}
          />

          {error && (
            <p
              role="alert"
              className="mt-2 rounded-lg border border-rose-500/30 bg-rose-500/10 px-2.5 py-2 text-xs text-rose-300"
            >
              {error}
            </p>
          )}

          <div className="mt-2 flex justify-end gap-1.5">
            <Button
              type="button"
              variant="ghost"
              size="sm"
              disabled={busy}
              onClick={() => onOpenChange(false)}
            >
              Cancel
            </Button>
            <Button
              type="button"
              size="sm"
              variant={isAdd ? "default" : "destructive"}
              disabled={busy || tags.length === 0}
              onClick={() => void handleSubmit()}
            >
              {busy && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
              {isAdd ? "Add" : "Remove"}
              {tags.length > 0 ? ` ${tags.length}` : ""}
            </Button>
          </div>
        </div>
      )}
    </div>
  );
}
