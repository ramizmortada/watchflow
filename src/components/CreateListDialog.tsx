import { useEffect, useState } from "react";
import { ListOrdered } from "lucide-react";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { TagInput } from "@/components/ui/tag-input";
import { useTagOptions } from "@/lib/useTagOptions";
import type { ListMode, ListType } from "@/types";
import { cn } from "@/lib/utils";

interface CreateListDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  listType?: ListType;
  onSubmit: (params: {
    name: string;
    description: string;
    tags: string[];
    listMode: ListMode;
    listType: ListType;
  }) => Promise<void>;
  isSubmitting?: boolean;
  initialValues?: {
    name: string;
    description: string;
    tags?: string[];
    listMode: ListMode;
    listType?: ListType;
  };
  title?: string;
  submitLabel?: string;
}

export function CreateListDialog({
  open,
  onOpenChange,
  listType = "media",
  onSubmit,
  isSubmitting = false,
  initialValues,
  title,
  submitLabel = "Save List",
}: CreateListDialogProps) {
  const effectiveType: ListType = initialValues?.listType ?? listType;
  const [name, setName] = useState("");
  const [description, setDescription] = useState("");
  const [tags, setTags] = useState<string[]>([]);
  const [isRanked, setIsRanked] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const tagSuggestions = useTagOptions(open);

  useEffect(() => {
    if (open) {
      setName(initialValues?.name ?? "");
      setDescription(initialValues?.description ?? "");
      setTags(initialValues?.tags ?? []);
      setIsRanked(initialValues?.listMode === "ranked");
      setError(null);
    }
  }, [open, initialValues]);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    const clean = name.trim();
    if (!clean) {
      setError("Please enter a list name.");
      return;
    }
    setError(null);
    try {
      await onSubmit({
        name: clean,
        description: description.trim(),
        tags,
        listMode: isRanked ? "ranked" : "standard",
        listType: effectiveType,
      });
      onOpenChange(false);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  };

  const resolvedTitle =
    title ??
    (effectiveType === "person" ? "Create Artists List" : "Create Titles List");

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-md" onClose={() => onOpenChange(false)}>
        <DialogHeader>
          <DialogTitle>{resolvedTitle}</DialogTitle>
        </DialogHeader>

        <form onSubmit={handleSubmit} className="space-y-4">
          <div className="space-y-1.5">
            <label className="block text-xs font-medium text-[hsl(var(--muted-foreground))]">
              List Name *
            </label>
            <Input
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder={
                effectiveType === "person"
                  ? "e.g. Favorite Directors, Dream Cast"
                  : "e.g. 90s Sci-Fi Masterpieces, Favorite A24 Films"
              }
              autoFocus
            />
          </div>

          <div className="space-y-1.5">
            <label className="block text-xs font-medium text-[hsl(var(--muted-foreground))]">
              Description (Optional)
            </label>
            <textarea
              value={description}
              onChange={(e) => setDescription(e.target.value)}
              placeholder="Brief note or theme for this list..."
              rows={3}
              className="w-full rounded-md border border-[hsl(var(--border))] bg-[hsl(var(--background))] px-3 py-2 text-sm text-[hsl(var(--foreground))] placeholder:text-[hsl(var(--muted-foreground))] focus-visible:outline-none focus-visible:border-white/15 focus:border-white/15 focus:outline-none"
            />
          </div>

          <div className="space-y-1.5">
            <label className="block text-xs font-medium text-[hsl(var(--muted-foreground))]">
              Tags (Optional)
            </label>
            <TagInput
              value={tags}
              onChange={setTags}
              suggestions={tagSuggestions}
              placeholder="e.g. favorites, sci-fi"
            />
          </div>

          <div className="rounded-xl border border-[hsl(var(--border))] bg-[hsl(var(--background))]/50 px-3.5 py-2.5">
            <button
              type="button"
              role="switch"
              aria-checked={isRanked}
              onClick={() => setIsRanked((v) => !v)}
              className="flex w-full items-center justify-between gap-3 cursor-pointer"
            >
              <span className="flex items-center gap-2 text-sm font-medium text-[hsl(var(--foreground))]">
                <ListOrdered className="h-4 w-4 text-emerald-400" />
                Ranked List
              </span>
              <span
                className={cn(
                  "relative inline-flex h-5 w-9 shrink-0 items-center rounded-full transition-colors",
                  isRanked ? "bg-emerald-500" : "bg-[hsl(var(--muted))]",
                )}
              >
                <span
                  className={cn(
                    "inline-block h-4 w-4 transform rounded-full bg-white shadow transition-transform",
                    isRanked ? "translate-x-4" : "translate-x-0.5",
                  )}
                />
              </span>
            </button>
          </div>

          {error && <p className="text-xs text-red-400">{error}</p>}

          <div className="flex justify-end gap-2 pt-1">
            <Button
              type="button"
              variant="outline"
              onClick={() => onOpenChange(false)}
              disabled={isSubmitting}
            >
              Cancel
            </Button>
            <Button type="submit" disabled={isSubmitting || !name.trim()}>
              {isSubmitting ? "Saving..." : submitLabel}
            </Button>
          </div>
        </form>
      </DialogContent>
    </Dialog>
  );
}
