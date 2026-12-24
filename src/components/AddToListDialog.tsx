import { useEffect, useMemo, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import {
  Check,
  ExternalLink,
  ListOrdered,
  ListPlus,
  Loader2,
  Minus,
  Plus,
  Search,
} from "lucide-react";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Tooltip } from "@/components/ui/tooltip";
import { api } from "@/lib/api";
import { rankByQuery } from "@/lib/fuzzy";
import type { ListMediaInput, ListMembershipInfo } from "@/types";
import { cn } from "@/lib/utils";

interface AddToListDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  items: ListMediaInput[];
  titleLabel?: string;
  onOpenList?: (listId: number) => void;
  onChanged?: (msg?: string) => void;
}

export function AddToListDialog({
  open,
  onOpenChange,
  items,
  titleLabel,
  onOpenList,
  onChanged,
}: AddToListDialogProps) {
  const queryClient = useQueryClient();
  const [searchQuery, setSearchQuery] = useState("");
  const [creatingNew, setCreatingNew] = useState(false);
  const [newListName, setNewListName] = useState("");
  const [newListRanked, setNewListRanked] = useState(false);
  const [busyListId, setBusyListId] = useState<number | null>(null);
  const [creatingBusy, setCreatingBusy] = useState(false);

  const localMediaIds = useMemo(
    () =>
      items
        .map((i) => i.media_item_id)
        .filter((id): id is number => typeof id === "number" && id > 0),
    [items],
  );

  useEffect(() => {
    if (!open) {
      setSearchQuery("");
      setCreatingNew(false);
      setNewListName("");
      setNewListRanked(false);
      setBusyListId(null);
    }
  }, [open]);

  const { data: lists = [], isLoading } = useQuery({
    queryKey: ["lists-for-media", localMediaIds],
    queryFn: () => api.getListsForMedia(localMediaIds),
    enabled: open,
  });

  const filteredLists = useMemo(() => {
    if (!searchQuery.trim()) return lists;
    return rankByQuery(lists, searchQuery, (l) => ({ title: l.name })).map(
      (r) => r.item,
    );
  }, [lists, searchQuery]);

  const invalidateAll = async (listId: number) => {
    await Promise.all([
      queryClient.invalidateQueries({ queryKey: ["custom-lists"] }),
      queryClient.invalidateQueries({ queryKey: ["custom-list-detail", listId] }),
      queryClient.invalidateQueries({ queryKey: ["lists-for-media"] }),
    ]);
  };

  const handleToggleList = async (list: ListMembershipInfo) => {
    if (busyListId !== null || items.length === 0) return;
    setBusyListId(list.list_id);
    try {
      const allIncluded =
        localMediaIds.length === items.length &&
        localMediaIds.length > 0 &&
        list.included_count >= localMediaIds.length;

      if (allIncluded) {
        await api.removeItemsFromList(list.list_id, localMediaIds);
        await invalidateAll(list.list_id);
        onChanged?.(
          items.length === 1
            ? `Removed from "${list.name}".`
            : `Removed ${items.length} titles from "${list.name}".`,
        );
      } else {
        const added = await api.addItemsToList(list.list_id, items);
        await invalidateAll(list.list_id);
        if (items.length === 1) {
          onChanged?.(`Added to "${list.name}".`);
        } else {
          onChanged?.(`Added ${added} title${added === 1 ? "" : "s"} to "${list.name}".`);
        }
      }
    } finally {
      setBusyListId(null);
    }
  };

  const handleCreateAndAdd = async (e: React.FormEvent) => {
    e.preventDefault();
    const clean = newListName.trim();
    if (!clean || creatingBusy) return;
    setCreatingBusy(true);
    try {
      const created = await api.createCustomList({
        name: clean,
        listMode: newListRanked ? "ranked" : "standard",
        listType: "media",
      });
      if (items.length > 0) {
        await api.addItemsToList(created.id, items);
      }
      await invalidateAll(created.id);
      onChanged?.(`Created "${created.name}" and added ${items.length} title${items.length === 1 ? "" : "s"}.`);
      setCreatingNew(false);
      setNewListName("");
    } finally {
      setCreatingBusy(false);
    }
  };

  const headerSubtitle =
    items.length > 1
      ? `${items.length} selected titles`
      : titleLabel || items[0]?.title || "Selected title";

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-md" onClose={() => onOpenChange(false)}>
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <ListPlus className="h-4 w-4 text-emerald-400" />
            Add to List
          </DialogTitle>
          <p className="truncate text-xs text-[hsl(var(--muted-foreground))]">
            {headerSubtitle}
          </p>
        </DialogHeader>

        <div className="space-y-3">
          <div className="relative">
            <Search className="pointer-events-none absolute left-3 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-[hsl(var(--muted-foreground))]" />
            <Input
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder="Search your lists..."
              className="pl-8"
            />
          </div>

          <div className="max-h-64 space-y-1.5 overflow-y-auto pr-1">
            {isLoading ? (
              <div className="flex items-center justify-center py-8 text-xs text-[hsl(var(--muted-foreground))]">
                <Loader2 className="mr-2 h-4 w-4 animate-spin" />
                Loading lists...
              </div>
            ) : filteredLists.length === 0 ? (
              <div className="py-6 text-center text-xs text-[hsl(var(--muted-foreground))]">
                {lists.length === 0
                  ? "No custom lists yet. Create one below."
                  : "No lists match your search."}
              </div>
            ) : (
              filteredLists.map((list) => {
                const allIn =
                  localMediaIds.length === items.length &&
                  localMediaIds.length > 0 &&
                  list.included_count >= localMediaIds.length;
                const partialIn = !allIn && list.included_count > 0;
                const isBusy = busyListId === list.list_id;

                return (
                  <div
                    key={list.list_id}
                    className="flex items-center justify-between gap-2 rounded-lg border border-[hsl(var(--border))] bg-[hsl(var(--background))]/50 px-3 py-2 transition-colors hover:bg-[hsl(var(--accent))]/35"
                  >
                    <button
                      type="button"
                      onClick={() => handleToggleList(list)}
                      disabled={isBusy}
                      className="flex min-w-0 flex-1 items-center gap-2.5 text-left cursor-pointer"
                    >
                      <span
                        className={cn(
                          "flex h-4 w-4 shrink-0 items-center justify-center rounded border transition-colors",
                          allIn
                            ? "border-emerald-500 bg-emerald-500 text-black"
                            : partialIn
                              ? "border-emerald-500/70 bg-emerald-500/20 text-emerald-300"
                              : "border-[hsl(var(--border))] bg-transparent",
                        )}
                      >
                        {isBusy ? (
                          <Loader2 className="h-3 w-3 animate-spin" />
                        ) : allIn ? (
                          <Check className="h-3 w-3" strokeWidth={2.5} />
                        ) : partialIn ? (
                          <Minus className="h-3 w-3" strokeWidth={2.5} />
                        ) : null}
                      </span>
                      <div className="min-w-0 flex-1">
                        <div className="flex items-center gap-1.5">
                          <span className="truncate text-sm font-medium text-[hsl(var(--foreground))]">
                            {list.name}
                          </span>
                          {list.list_mode === "ranked" && (
                            <ListOrdered className="h-3 w-3 shrink-0 text-amber-400" />
                          )}
                        </div>
                        <span className="text-[11px] text-[hsl(var(--muted-foreground))]">
                          {list.item_count} {list.item_count === 1 ? "title" : "titles"}
                        </span>
                      </div>
                    </button>

                    {onOpenList && (
                      <Tooltip content="Open list" side="left">
                        <button
                          type="button"
                          aria-label="Open list"
                          onClick={() => {
                            onOpenChange(false);
                            onOpenList(list.list_id);
                          }}
                          className="rounded p-1 text-[hsl(var(--muted-foreground))] hover:bg-[hsl(var(--accent))] hover:text-[hsl(var(--foreground))] cursor-pointer"
                        >
                          <ExternalLink className="h-3.5 w-3.5" />
                        </button>
                      </Tooltip>
                    )}
                  </div>
                );
              })
            )}
          </div>

          {!creatingNew ? (
            <Button
              type="button"
              variant="outline"
              size="sm"
              className="w-full"
              onClick={() => setCreatingNew(true)}
            >
              <Plus className="h-3.5 w-3.5" />
              New List
            </Button>
          ) : (
            <form
              onSubmit={handleCreateAndAdd}
              className="space-y-2.5 rounded-lg border border-[hsl(var(--border))] bg-[hsl(var(--background))]/70 p-3"
            >
              <Input
                value={newListName}
                onChange={(e) => setNewListName(e.target.value)}
                placeholder="New list name..."
                autoFocus
              />
              <div className="flex items-center justify-between gap-2">
                <label className="flex items-center gap-2 text-xs text-[hsl(var(--muted-foreground))] cursor-pointer select-none">
                  <input
                    type="checkbox"
                    checked={newListRanked}
                    onChange={(e) => setNewListRanked(e.target.checked)}
                    className="rounded border-[hsl(var(--border))] accent-emerald-500"
                  />
                  Ranked List
                </label>
                <div className="flex items-center gap-1.5">
                  <Button
                    type="button"
                    size="sm"
                    variant="ghost"
                    onClick={() => setCreatingNew(false)}
                    disabled={creatingBusy}
                  >
                    Cancel
                  </Button>
                  <Button
                    type="submit"
                    size="sm"
                    disabled={creatingBusy || !newListName.trim()}
                  >
                    {creatingBusy ? "Creating..." : "Create & Add"}
                  </Button>
                </div>
              </div>
            </form>
          )}
        </div>
      </DialogContent>
    </Dialog>
  );
}
