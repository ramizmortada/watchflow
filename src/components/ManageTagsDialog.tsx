import { useEffect, useMemo, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Check, Loader2, Pencil, Search, Tag, Trash2, X } from "lucide-react";
import { api } from "@/lib/api";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { cn } from "@/lib/utils";
import { cleanTag, normalizeTagKey } from "@/lib/tags";

export interface ManageTagsDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** Called after a tag was renamed everywhere. */
  onRenamed?: (oldTag: string, newTag: string) => void;
  /** Called after a tag was deleted everywhere. */
  onDeleted?: (tag: string) => void;
}

/**
 * Rename or delete tags across every diary entry and custom list. Renaming to a
 * name that already exists merges the two tags.
 */
export function ManageTagsDialog({
  open,
  onOpenChange,
  onRenamed,
  onDeleted,
}: ManageTagsDialogProps) {
  const queryClient = useQueryClient();
  const { data: tags = [], isLoading } = useQuery({
    queryKey: ["all-tags"],
    queryFn: () => api.listAllTags(),
    enabled: open,
  });

  const [search, setSearch] = useState("");
  // Lowercased tag key currently being renamed / awaiting delete confirm.
  const [editingKey, setEditingKey] = useState<string | null>(null);
  const [editValue, setEditValue] = useState("");
  const [confirmKey, setConfirmKey] = useState<string | null>(null);
  const [busyKey, setBusyKey] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!open) {
      setSearch("");
      setEditingKey(null);
      setEditValue("");
      setConfirmKey(null);
      setBusyKey(null);
      setError(null);
    }
  }, [open]);

  const filtered = useMemo(() => {
    const q = normalizeTagKey(search);
    if (!q) return tags;
    return tags.filter((tag) => normalizeTagKey(tag.name).includes(q));
  }, [tags, search]);

  async function refreshQueries() {
    await Promise.all([
      queryClient.invalidateQueries({ queryKey: ["all-tags"] }),
      queryClient.invalidateQueries({ queryKey: ["entries"] }),
      queryClient.invalidateQueries({ queryKey: ["all-entries"] }),
      queryClient.invalidateQueries({ queryKey: ["diary"] }),
      queryClient.invalidateQueries({ queryKey: ["unified-diary"] }),
      queryClient.invalidateQueries({ queryKey: ["media-entries"] }),
      queryClient.invalidateQueries({ queryKey: ["custom-lists"] }),
      queryClient.invalidateQueries({ queryKey: ["custom-list-detail"] }),
      queryClient.invalidateQueries({ queryKey: ["lists-for-media"] }),
      queryClient.invalidateQueries({ queryKey: ["filter-options"] }),
    ]);
  }

  function startEditing(tag: string) {
    setEditingKey(normalizeTagKey(tag));
    setEditValue(tag);
    setConfirmKey(null);
    setError(null);
  }

  async function saveRename(current: string) {
    if (busyKey) return;
    const next = cleanTag(editValue);
    if (!next) {
      setError("Tag name cannot be empty.");
      return;
    }
    if (next === current) {
      setEditingKey(null);
      setEditValue("");
      setError(null);
      return;
    }
    setBusyKey(normalizeTagKey(current));
    setError(null);
    try {
      await api.renameTag(current, next);
      await refreshQueries();
      onRenamed?.(current, next);
      setEditingKey(null);
      setEditValue("");
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusyKey(null);
    }
  }

  async function confirmDelete(tag: string) {
    if (busyKey) return;
    const key = normalizeTagKey(tag);
    setBusyKey(key);
    setError(null);
    try {
      await api.deleteTag(tag);
      await refreshQueries();
      onDeleted?.(tag);
      setConfirmKey(null);
      if (editingKey === key) setEditingKey(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusyKey(null);
    }
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-lg" onClose={() => onOpenChange(false)}>
        <DialogHeader>
          <DialogTitle>Manage tags</DialogTitle>
          <DialogDescription>
            Rename or delete tags across all diary entries and custom lists.
            Renaming to an existing tag merges them.
          </DialogDescription>
        </DialogHeader>

        {tags.length > 5 && (
          <div className="relative mb-3">
            <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-[hsl(var(--muted-foreground))]" />
            <Input
              inputSize="sm"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Search tags"
              className="pl-8 pr-7"
            />
            {search && (
              <button
                type="button"
                aria-label="Clear search"
                onClick={() => setSearch("")}
                className="absolute right-2 top-1/2 -translate-y-1/2 text-[hsl(var(--muted-foreground))] hover:text-[hsl(var(--foreground))] cursor-pointer"
              >
                <X className="h-3.5 w-3.5" />
              </button>
            )}
          </div>
        )}

        {error && (
          <p
            role="alert"
            className="mb-2 rounded-lg border border-rose-500/30 bg-rose-500/10 px-2.5 py-2 text-xs text-rose-300"
          >
            {error}
          </p>
        )}

        <div className="max-h-[320px] space-y-1 overflow-y-auto pr-0.5">
          {isLoading ? (
            <div className="flex items-center justify-center gap-2 py-10 text-xs text-[hsl(var(--muted-foreground))]">
              <Loader2 className="h-4 w-4 animate-spin" />
              Loading tags…
            </div>
          ) : tags.length === 0 ? (
            <p className="px-2 py-8 text-center text-xs text-[hsl(var(--muted-foreground))]">
              No tags yet. Add tags when you save an entry or create a list.
            </p>
          ) : filtered.length === 0 ? (
            <p className="px-2 py-8 text-center text-xs text-[hsl(var(--muted-foreground))]">
              No tags match &ldquo;{search.trim()}&rdquo;
            </p>
          ) : (
            filtered.map((tag) => {
              const key = normalizeTagKey(tag.name);
              const isEditing = editingKey === key;
              const isConfirming = confirmKey === key;
              const isBusy = busyKey === key;

              if (isEditing) {
                return (
                  <form
                    key={key}
                    onSubmit={(e) => {
                      e.preventDefault();
                      void saveRename(tag.name);
                    }}
                    className="flex items-center gap-1.5 rounded-lg border border-[hsl(var(--muted-foreground))]/30 bg-[hsl(var(--accent))]/40 px-2 py-1.5"
                  >
                    <Input
                      autoFocus
                      inputSize="sm"
                      value={editValue}
                      disabled={isBusy}
                      onChange={(e) => setEditValue(e.target.value)}
                      onFocus={(e) => e.currentTarget.select()}
                      onKeyDown={(e) => {
                        if (e.key === "Escape") {
                          e.preventDefault();
                          e.stopPropagation();
                          setEditingKey(null);
                          setEditValue("");
                          setError(null);
                        }
                      }}
                      aria-label={`New name for tag ${tag.name}`}
                      className="min-w-0 flex-1"
                    />
                    <Button
                      type="submit"
                      size="sm"
                      className="h-7 px-2"
                      disabled={isBusy}
                      aria-label={`Save new name for ${tag.name}`}
                    >
                      {isBusy ? (
                        <Loader2 className="h-3.5 w-3.5 animate-spin" />
                      ) : (
                        <Check className="h-3.5 w-3.5" />
                      )}
                      Save
                    </Button>
                    <Button
                      type="button"
                      size="sm"
                      variant="ghost"
                      className="h-7 px-2"
                      disabled={isBusy}
                      onClick={() => {
                        setEditingKey(null);
                        setEditValue("");
                        setError(null);
                      }}
                    >
                      Cancel
                    </Button>
                  </form>
                );
              }

              if (isConfirming) {
                return (
                  <div
                    key={key}
                    className="flex flex-wrap items-center gap-2 rounded-lg border border-rose-500/30 bg-rose-500/10 px-2.5 py-1.5"
                  >
                    <span className="min-w-0 flex-1 text-xs text-[hsl(var(--foreground))]">
                      Delete{" "}
                      <span className="font-medium">{tag.name}</span> from{" "}
                      {tag.count} {tag.count === 1 ? "item" : "items"}?
                    </span>
                    <Button
                      type="button"
                      size="sm"
                      variant="destructive"
                      className="h-7 px-2"
                      disabled={isBusy}
                      onClick={() => void confirmDelete(tag.name)}
                    >
                      {isBusy && (
                        <Loader2 className="h-3.5 w-3.5 animate-spin" />
                      )}
                      Delete
                    </Button>
                    <Button
                      type="button"
                      size="sm"
                      variant="ghost"
                      className="h-7 px-2"
                      disabled={isBusy}
                      onClick={() => setConfirmKey(null)}
                    >
                      Cancel
                    </Button>
                  </div>
                );
              }

              return (
                <div
                  key={key}
                  className={cn(
                    "flex items-center gap-2 rounded-lg border border-transparent px-2 py-1.5 transition-colors hover:border-[hsl(var(--border))] hover:bg-[hsl(var(--accent))]/40",
                    isBusy && "opacity-60",
                  )}
                >
                  <Tag
                    className="h-3.5 w-3.5 shrink-0 text-[hsl(var(--muted-foreground))]"
                    strokeWidth={1.5}
                  />
                  <span className="min-w-0 flex-1 truncate text-xs text-[hsl(var(--foreground))]">
                    {tag.name}
                  </span>
                  <span className="font-mono text-[11px] text-[hsl(var(--muted-foreground))] tabular-nums">
                    {tag.count}
                  </span>
                  <Button
                    type="button"
                    size="sm"
                    variant="ghost"
                    className="h-7 w-7 p-0 text-[hsl(var(--muted-foreground))] hover:text-[hsl(var(--foreground))]"
                    aria-label={`Rename tag ${tag.name}`}
                    title={`Rename "${tag.name}"`}
                    disabled={Boolean(busyKey)}
                    onClick={() => startEditing(tag.name)}
                  >
                    <Pencil className="h-3.5 w-3.5" />
                  </Button>
                  <Button
                    type="button"
                    size="sm"
                    variant="ghost"
                    className="h-7 w-7 p-0 text-[hsl(var(--muted-foreground))] hover:bg-rose-500/15 hover:text-rose-300"
                    aria-label={`Delete tag ${tag.name}`}
                    title={`Delete "${tag.name}"`}
                    disabled={Boolean(busyKey)}
                    onClick={() => {
                      setConfirmKey(key);
                      setEditingKey(null);
                      setError(null);
                    }}
                  >
                    <Trash2 className="h-3.5 w-3.5" />
                  </Button>
                </div>
              );
            })
          )}
        </div>
      </DialogContent>
    </Dialog>
  );
}
