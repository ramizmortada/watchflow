import { useEffect, useMemo, useRef, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import {
  ChevronDown,
  Film,
  Link2,
  List as ListIcon,
  ListOrdered,
  Plus,
  Search,
  Trash2,
  Users,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { CreateListDialog } from "@/components/CreateListDialog";
import { DeleteConfirmDialog } from "@/components/DeleteConfirmDialog";
import { ListSummaryCard } from "@/components/ListSummaryCard";
import { ManageTagsDialog } from "@/components/ManageTagsDialog";
import { LetterboxdImportPlan } from "@/components/settings/LetterboxdImportPlan";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { clearLetterboxdImportRun } from "@/lib/letterboxdImportRunner";
import { BulkActionBar } from "@/components/ui/bulk-action-bar";
import { BulkTagAction } from "@/components/ui/bulk-tag-action";
import {
  ListFilterSelect,
  type ListsFilter,
} from "@/components/ui/list-filter-select";
import { ListSortSelect } from "@/components/ui/list-sort-select";
import { SelectionToggleButton } from "@/components/ui/selection-toggle";
import { TagFilter } from "@/components/ui/tag-filter";
import { Tooltip } from "@/components/ui/tooltip";
import { api } from "@/lib/api";
import { rankByQuery } from "@/lib/fuzzy";
import {
  DEFAULT_LIST_SORT,
  sortLists,
  type ListSortOrder,
} from "@/lib/listSort";
import {
  collectTagOptions,
  matchesTagFilter,
  removeTag,
  renameTagInList,
  toggleTagFilter,
} from "@/lib/tags";
import { useBulkSelection } from "@/lib/useBulkSelection";
import { useSelectionDismiss } from "@/lib/useSelectionDismiss";
import { useTagOptions } from "@/lib/useTagOptions";
import type { CustomListSummary, ListMode, ListType } from "@/types";

interface ListsViewProps {
  onOpenList: (listId: number) => void;
  onNotify?: (msg: string) => void;
  /** Controlled tag filter so list-detail tag clicks can navigate here filtered. */
  selectedTags: string[];
  onSelectedTagsChange: (tags: string[]) => void;
}

export function ListsView({
  onOpenList,
  onNotify,
  selectedTags,
  onSelectedTagsChange,
}: ListsViewProps) {
  const queryClient = useQueryClient();
  const [search, setSearch] = useState("");
  const [filter, setFilter] = useState<ListsFilter>("all");
  const [sortOrder, setSortOrder] = useState<ListSortOrder>(DEFAULT_LIST_SORT);
  const [menuOpen, setMenuOpen] = useState(false);
  const menuRef = useRef<HTMLDivElement>(null);
  const [createOpen, setCreateOpen] = useState(false);
  const [importOpen, setImportOpen] = useState(false);
  const [createType, setCreateType] = useState<ListType>("media");
  const [creating, setCreating] = useState(false);
  const [deleteTarget, setDeleteTarget] = useState<CustomListSummary | null>(null);
  const [deleting, setDeleting] = useState(false);
  const [manageTagsOpen, setManageTagsOpen] = useState(false);
  const {
    selectionMode,
    selectedIds,
    enterSelection,
    exitSelection,
    toggle,
    selectAll,
    clearSelection,
    prune,
    allSelected,
  } = useBulkSelection();
  const [bulkTagsOpen, setBulkTagsOpen] = useState(false);
  const [bulkDeleteOpen, setBulkDeleteOpen] = useState(false);
  const [bulkDeleting, setBulkDeleting] = useState(false);
  const [bulkModeBusy, setBulkModeBusy] = useState(false);
  const allTagOptions = useTagOptions(selectionMode);

  useSelectionDismiss({
    active: selectionMode,
    onExit: exitSelection,
    overlayOpen: bulkDeleteOpen,
  });

  useEffect(() => {
    if (!selectionMode) setBulkTagsOpen(false);
  }, [selectionMode]);

  useEffect(() => {
    if (!menuOpen) return;
    const onClick = (e: MouseEvent) => {
      if (menuRef.current && !menuRef.current.contains(e.target as Node)) {
        setMenuOpen(false);
      }
    };
    window.addEventListener("mousedown", onClick);
    return () => window.removeEventListener("mousedown", onClick);
  }, [menuOpen]);

  const { data: lists = [], isLoading } = useQuery({
    queryKey: ["custom-lists"],
    queryFn: () => api.listCustomLists(),
  });

  const tagOptions = useMemo(
    () => collectTagOptions(lists.map((l) => l.tags)),
    [lists],
  );

  const filtered = useMemo(() => {
    const base = lists.filter((l) => {
      if (filter === "media" && l.list_type !== "media") return false;
      if (filter === "person" && l.list_type !== "person") return false;
      if (filter === "ranked" && l.list_mode !== "ranked") return false;
      if (!matchesTagFilter(l.tags, selectedTags)) return false;
      return true;
    });
    const searched = !search.trim()
      ? base
      : rankByQuery(base, search, (l) => ({
          title: l.name,
          notes: [...(l.description ? [l.description] : []), ...(l.tags ?? [])],
        })).map((r) => r.item);
    // Search relevance only decides which lists match; the chosen sort order
    // decides how the matching cards are arranged.
    return sortLists(searched, sortOrder);
  }, [lists, search, filter, selectedTags, sortOrder]);

  const visibleIds = useMemo(() => filtered.map((l) => l.id), [filtered]);

  // Selection only refers to what is currently visible.
  useEffect(() => {
    if (selectionMode) prune(visibleIds);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [visibleIds, selectionMode]);

  const selectedLists = useMemo(
    () => lists.filter((l) => selectedIds.has(l.id)),
    [lists, selectedIds],
  );
  const selectedTagOptions = useMemo(
    () => collectTagOptions(selectedLists.map((l) => l.tags)),
    [selectedLists],
  );
  const selectedCountLabel = `${selectedIds.size} ${
    selectedIds.size === 1 ? "list" : "lists"
  }`;

  async function refreshAfterBulk(ids: number[]) {
    await Promise.all([
      queryClient.invalidateQueries({ queryKey: ["custom-lists"] }),
      queryClient.invalidateQueries({ queryKey: ["lists-for-media"] }),
      queryClient.invalidateQueries({ queryKey: ["all-tags"] }),
      ...ids.map((id) =>
        queryClient.invalidateQueries({ queryKey: ["custom-list-detail", id] }),
      ),
    ]);
  }

  const handleToggleBulkTag = async (tag: string, remove: boolean) => {
    if (selectedIds.size === 0) return;
    const ids = Array.from(selectedIds);
    await api.bulkUpdateListTags(
      remove
        ? { listIds: ids, removeTags: [tag] }
        : { listIds: ids, addTags: [tag] },
    );
    await refreshAfterBulk(ids);
    onNotify?.(
      remove
        ? `Removed tag "${tag}" from ${selectedCountLabel}.`
        : `Added tag "${tag}" to ${selectedCountLabel}.`,
    );
  };

  const handleBulkSetMode = async (mode: ListMode) => {
    if (bulkModeBusy || bulkDeleting || selectedIds.size === 0) return;
    setBulkModeBusy(true);
    try {
      const ids = Array.from(selectedIds);
      const updated = await api.bulkUpdateCustomListMode(ids, mode);
      await refreshAfterBulk(ids);
      onNotify?.(
        mode === "ranked"
          ? `Marked ${updated} ${updated === 1 ? "list" : "lists"} as ranked.`
          : `Marked ${updated} ${updated === 1 ? "list" : "lists"} as standard.`,
      );
    } finally {
      setBulkModeBusy(false);
    }
  };

  const handleConfirmBulkDelete = async () => {
    if (bulkDeleting || selectedIds.size === 0) return;
    setBulkDeleting(true);
    try {
      const ids = Array.from(selectedIds);
      const deleted = await api.bulkDeleteCustomLists(ids);
      await refreshAfterBulk(ids);
      onNotify?.(`Deleted ${deleted} ${deleted === 1 ? "list" : "lists"}.`);
      setBulkDeleteOpen(false);
      exitSelection();
    } finally {
      setBulkDeleting(false);
    }
  };

  const handleCreate = async (params: {
    name: string;
    description: string;
    tags: string[];
    listMode: ListMode;
    listType: ListType;
  }) => {
    setCreating(true);
    try {
      const created = await api.createCustomList(params);
      await queryClient.invalidateQueries({ queryKey: ["custom-lists"] });
      onNotify?.(`Created list "${created.name}".`);
      onOpenList(created.id);
    } finally {
      setCreating(false);
    }
  };

  const handleDuplicate = async (e: React.MouseEvent, list: CustomListSummary) => {
    e.stopPropagation();
    const copy = await api.duplicateCustomList(list.id);
    await queryClient.invalidateQueries({ queryKey: ["custom-lists"] });
    onNotify?.(`Duplicated "${list.name}" as "${copy.name}".`);
  };

  const handleConfirmDelete = async () => {
    if (!deleteTarget || deleting) return;
    setDeleting(true);
    try {
      await api.deleteCustomList(deleteTarget.id);
      await queryClient.invalidateQueries({ queryKey: ["custom-lists"] });
      await queryClient.invalidateQueries({ queryKey: ["lists-for-media"] });
      onNotify?.(`Deleted list "${deleteTarget.name}".`);
      setDeleteTarget(null);
    } finally {
      setDeleting(false);
    }
  };

  return (
    <div className="space-y-6">
      {/* F2: standard sticky full-bleed toolbar row (filters + actions) — the
          page name lives in the header pill. Wraps cleanly on narrow widths. */}
      <div className="sticky -top-6 z-30 -mx-6 -mt-6 flex min-h-16 flex-wrap items-center gap-2 border-b border-[hsl(var(--border))] bg-[hsl(var(--background))]/95 px-6 py-2 backdrop-blur-md">
        <div className="relative min-w-[180px] flex-1 max-w-sm">
          <Search className="pointer-events-none absolute left-3 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-[hsl(var(--muted-foreground))]" />
          <Input
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Filter lists..."
            className="pl-8"
          />
        </div>

        <ListFilterSelect value={filter} onChange={setFilter} />

        <TagFilter
          selected={selectedTags}
          onChange={onSelectedTagsChange}
          options={tagOptions}
          align="left"
          onManage={() => setManageTagsOpen(true)}
        />

        <ListSortSelect value={sortOrder} onChange={setSortOrder} />

        <div className="ml-auto flex shrink-0 flex-wrap items-center gap-2">
          <SelectionToggleButton
            selectionMode={selectionMode}
            onToggle={() => (selectionMode ? exitSelection() : enterSelection())}
            label="Select lists"
            disabled={!selectionMode && filtered.length === 0}
          />
          <Button
            variant="outline"
            size="sm"
            onClick={() => {
              // Drop any stale finished run so the dialog opens to the URL form.
              clearLetterboxdImportRun();
              setImportOpen(true);
            }}
            className="gap-2"
          >
            <Link2 className="h-3.5 w-3.5" />
            Import from Letterboxd
          </Button>
          <div className="relative" ref={menuRef}>
            <Button size="sm" onClick={() => setMenuOpen((o) => !o)}>
              <Plus className="h-3.5 w-3.5" />
              New List
              <ChevronDown className="h-3.5 w-3.5 opacity-70" />
            </Button>
            {menuOpen && (
              <div className="absolute right-0 z-30 mt-1.5 w-60 rounded-xl border border-[hsl(var(--border))] bg-[hsl(var(--card))] p-1.5 shadow-2xl">
                <button
                  type="button"
                  onClick={() => {
                    setMenuOpen(false);
                    setCreateType("media");
                    setCreateOpen(true);
                  }}
                  className="flex w-full items-center gap-2.5 rounded-lg px-2.5 py-2 text-left hover:bg-[hsl(var(--accent))]/60 cursor-pointer"
                >
                  <Film className="h-4 w-4 shrink-0 text-emerald-400" />
                  <div>
                    <div className="text-xs font-medium text-[hsl(var(--foreground))]">
                      New Titles List
                    </div>
                    <div className="text-[11px] text-[hsl(var(--muted-foreground))]">
                      Movies &amp; TV shows
                    </div>
                  </div>
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setMenuOpen(false);
                    setCreateType("person");
                    setCreateOpen(true);
                  }}
                  className="flex w-full items-center gap-2.5 rounded-lg px-2.5 py-2 text-left hover:bg-[hsl(var(--accent))]/60 cursor-pointer"
                >
                  <Users className="h-4 w-4 shrink-0 text-sky-400" />
                  <div>
                    <div className="text-xs font-medium text-[hsl(var(--foreground))]">
                      New Artists List
                    </div>
                    <div className="text-[11px] text-[hsl(var(--muted-foreground))]">
                      Directors, actors, crew
                    </div>
                  </div>
                </button>
              </div>
            )}
          </div>
        </div>
      </div>

      {/* List cards */}
      {isLoading ? (
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4">
          {Array.from({ length: 4 }).map((_, i) => (
            <div
              key={i}
              className="h-56 animate-pulse rounded-xl border border-[hsl(var(--border))] bg-[hsl(var(--card))]/40"
            />
          ))}
        </div>
      ) : filtered.length === 0 ? (
        <div className="flex flex-col items-center justify-center rounded-2xl border border-dashed border-[hsl(var(--border))] bg-[hsl(var(--card))]/25 py-16 text-center">
          <ListIcon className="mb-3 h-8 w-8 text-[hsl(var(--muted-foreground))]/60" />
          <p className="text-sm font-medium text-[hsl(var(--foreground))]">
            {lists.length === 0 ? "No custom lists yet" : "No matching lists"}
          </p>
          <p className="mt-1 max-w-sm text-xs text-[hsl(var(--muted-foreground))]">
            {lists.length === 0
              ? "Create a Titles List or Artists List to organize your favorites."
              : selectedTags.length > 0
                ? "Try clearing the tag filter, search, or type filter."
                : "Try clearing your search or filter."}
          </p>
          {lists.length === 0 && (
            <div className="mt-4 flex items-center gap-2">
              <Button
                size="sm"
                onClick={() => {
                  setCreateType("media");
                  setCreateOpen(true);
                }}
              >
                <Film className="h-3.5 w-3.5" />
                New Titles List
              </Button>
              <Button
                size="sm"
                variant="outline"
                onClick={() => {
                  setCreateType("person");
                  setCreateOpen(true);
                }}
              >
                <Users className="h-3.5 w-3.5" />
                New Artists List
              </Button>
            </div>
          )}
        </div>
      ) : (
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4">
          {filtered.map((list, idx) => (
            <ListSummaryCard
              key={list.id}
              list={list}
              onOpen={onOpenList}
              onDuplicate={handleDuplicate}
              onDelete={(_e, target) => setDeleteTarget(target)}
              selectedTags={selectedTags}
              onTagClick={(tag) =>
                onSelectedTagsChange(toggleTagFilter(selectedTags, tag))
              }
              selectionMode={selectionMode}
              selected={selectedIds.has(list.id)}
              onToggleSelect={(shiftKey) =>
                toggle(list.id, idx, shiftKey, visibleIds)
              }
            />
          ))}
        </div>
      )}

      {selectionMode && (
        <BulkActionBar
          count={selectedIds.size}
          allSelected={allSelected(visibleIds)}
          canSelectAll={visibleIds.length > 0}
          onSelectAll={() => selectAll(visibleIds)}
          onClearSelection={clearSelection}
          onExit={exitSelection}
          busy={bulkDeleting || bulkModeBusy}
        >
          <BulkTagAction
            open={bulkTagsOpen}
            onOpenChange={setBulkTagsOpen}
            suggestions={allTagOptions}
            selectedTags={selectedTagOptions}
            selectedCount={selectedIds.size}
            disabled={selectedIds.size === 0 || bulkDeleting || bulkModeBusy}
            onToggleTag={handleToggleBulkTag}
          />
          <Tooltip content="Mark as ranked" side="top">
            <Button
              type="button"
              size="icon"
              variant="ghost"
              className="h-8 w-8"
              aria-label="Mark as ranked"
              disabled={selectedIds.size === 0 || bulkDeleting || bulkModeBusy}
              onClick={() => handleBulkSetMode("ranked")}
            >
              <ListOrdered className="h-3.5 w-3.5" />
            </Button>
          </Tooltip>
          <Tooltip content="Mark as standard" side="top">
            <Button
              type="button"
              size="icon"
              variant="ghost"
              className="h-8 w-8"
              aria-label="Mark as standard"
              disabled={selectedIds.size === 0 || bulkDeleting || bulkModeBusy}
              onClick={() => handleBulkSetMode("standard")}
            >
              <ListIcon className="h-3.5 w-3.5" />
            </Button>
          </Tooltip>
          <Tooltip content="Delete lists" side="top">
            <Button
              type="button"
              size="icon"
              variant="destructive"
              className="h-8 w-8"
              aria-label="Delete lists"
              disabled={selectedIds.size === 0 || bulkDeleting || bulkModeBusy}
              onClick={() => setBulkDeleteOpen(true)}
            >
              <Trash2 className="h-3.5 w-3.5" />
            </Button>
          </Tooltip>
        </BulkActionBar>
      )}

      <DeleteConfirmDialog
        open={bulkDeleteOpen}
        busy={bulkDeleting}
        title="Delete Selected Lists"
        description={`Delete ${selectedCountLabel}? This removes ${
          selectedIds.size === 1 ? "the list" : "the lists"
        } and their notes/rankings, but keeps all titles in your library.`}
        deleteFilesLabel={`Delete ${selectedIds.size} ${
          selectedIds.size === 1 ? "List" : "Lists"
        }`}
        onOpenChange={(o) => {
          if (!o && !bulkDeleting) setBulkDeleteOpen(false);
        }}
        onDeleteFiles={handleConfirmBulkDelete}
      />

      <Dialog open={importOpen} onOpenChange={setImportOpen}>
        <DialogContent
          className="max-h-[85vh] max-w-2xl overflow-y-auto p-6"
          onClose={() => setImportOpen(false)}
        >
          <DialogHeader className="mb-5 flex items-start gap-3 space-y-0 pr-8">
            <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl border border-emerald-500/25 bg-emerald-500/10 text-emerald-300">
              <Link2 className="h-4 w-4" />
            </div>
            <div className="min-w-0 space-y-1">
              <DialogTitle className="pr-0">Import from Letterboxd</DialogTitle>
              <DialogDescription>
                Paste a public list link. Its films are added as a new list.
              </DialogDescription>
            </div>
          </DialogHeader>
          <LetterboxdImportPlan urlOnly />
        </DialogContent>
      </Dialog>

      <CreateListDialog
        open={createOpen}
        onOpenChange={setCreateOpen}
        listType={createType}
        onSubmit={handleCreate}
        isSubmitting={creating}
      />

      <ManageTagsDialog
        open={manageTagsOpen}
        onOpenChange={setManageTagsOpen}
        onRenamed={(oldTag, newTag) =>
          onSelectedTagsChange(renameTagInList(selectedTags, oldTag, newTag))
        }
        onDeleted={(tag) =>
          onSelectedTagsChange(removeTag(selectedTags, tag))
        }
      />

      <DeleteConfirmDialog
        open={Boolean(deleteTarget)}
        busy={deleting}
        title="Delete Custom List"
        description={`Delete "${deleteTarget?.name ?? ""}"? This removes the list and its notes/rankings, but keeps all titles in your library.`}
        deleteFilesLabel="Delete List"
        onOpenChange={(o) => !o && setDeleteTarget(null)}
        onDeleteFiles={handleConfirmDelete}
      />
    </div>
  );
}
