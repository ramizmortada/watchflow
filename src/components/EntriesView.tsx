import { useEffect, useMemo, useRef, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { save as saveDialog } from "@tauri-apps/plugin-dialog";
import {
  Download,
  Edit3,
  LayoutList,
  Loader2,
  Plus,
  Search,
  Share2,
  Trash2,
  X,
} from "lucide-react";
import { api } from "@/lib/api";
import { entriesToCsv } from "@/lib/entriesExport";
import { rankByQuery } from "@/lib/fuzzy";
import { downloadFile } from "@/lib/letterboxd";
import { ENTRIES_PAGE_SIZE, paginateItems } from "@/lib/pagination";
import { entryFuzzyFields } from "@/lib/search";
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
import type { DiaryEntryItem, Entry, Tier } from "@/types";
import { EntryCard } from "@/components/EntryCard";
import { EntryComposerDialog, type EntryComposerTarget } from "@/components/EntryComposerDialog";
import { ManageTagsDialog } from "@/components/ManageTagsDialog";
import { BulkActionBar } from "@/components/ui/bulk-action-bar";
import { BulkTagAction } from "@/components/ui/bulk-tag-action";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { PaginationBar } from "@/components/ui/pagination-bar";
import { SelectionToggleButton } from "@/components/ui/selection-toggle";
import { TagFilter } from "@/components/ui/tag-filter";
import {
  EntrySortSelect,
  EntryTypeFilterSelect,
} from "@/components/ui/entry-filter-selects";
import { StatusFilterSelect } from "@/components/ui/status-filter-select";
import { TierFilterSelect } from "@/components/ui/tier-badge";
import { Tooltip } from "@/components/ui/tooltip";
import { DeleteConfirmDialog } from "@/components/DeleteConfirmDialog";
import { ShareImageDialog } from "@/components/ShareImageDialog";
import { shareCardFromDiaryEntry } from "@/lib/shareImage";

interface EntriesViewProps {
  mediaType: "all" | "movie" | "tv";
  onOpenDetail: (mediaItemId: number, entryId?: number) => void;
  onNotify?: (msg: string) => void;
}

function toEditableEntry(item: DiaryEntryItem): Entry {
  return {
    id: item.id,
    media_item_id: item.media_item_id,
    status: item.status,
    logged_date: item.logged_date,
    date_precision: item.date_precision,
    is_rewatch: item.is_rewatch,
    tier: item.tier,
    body: item.body,
    is_review: item.is_review,
    has_spoilers: item.has_spoilers,
    tags: item.tags ?? [],
    entry_kind: item.entry_kind,
    created_at: item.created_at,
    updated_at: item.updated_at,
    sync_dirty: false,
  };
}

export function EntriesView({ mediaType, onOpenDetail, onNotify }: EntriesViewProps) {
  const queryClient = useQueryClient();
  const [entryType, setEntryType] = useState<"all" | "reviews_only" | "logs_only">("all");
  const [statusFilter, setStatusFilter] = useState<string>("all");
  const [tierFilter, setTierFilter] = useState<"all" | Tier | "unrated">("all");
  const [sortBy, setSortBy] = useState<"newest" | "oldest">("newest");
  const [selectedTags, setSelectedTags] = useState<string[]>([]);
  const [search, setSearch] = useState("");
  const [composerOpen, setComposerOpen] = useState(false);
  const [editingItem, setEditingItem] = useState<DiaryEntryItem | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<DiaryEntryItem | null>(null);
  const [deleting, setDeleting] = useState(false);
  const [shareTarget, setShareTarget] = useState<DiaryEntryItem | null>(null);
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
  const [exporting, setExporting] = useState(false);
  const allTagOptions = useTagOptions(selectionMode);

  useSelectionDismiss({
    active: selectionMode,
    onExit: exitSelection,
    overlayOpen: bulkDeleteOpen || shareTarget !== null,
  });

  useEffect(() => {
    if (!selectionMode) setBulkTagsOpen(false);
  }, [selectionMode]);

  const shareCard = useMemo(
    () => (shareTarget ? shareCardFromDiaryEntry(shareTarget) : null),
    [shareTarget],
  );

  // Search runs client-side over the fetched entries (title + body, fuzzy), so
  // typing never re-queries the backend.
  const { data: entries = [], isLoading } = useQuery({
    queryKey: ["entries", mediaType, entryType, statusFilter, tierFilter, sortBy],
    queryFn: () =>
      api.listAllEntries({
        media_type: mediaType,
        entry_type: entryType,
        status: statusFilter !== "all" ? statusFilter : undefined,
        tier: tierFilter,
        sort_by: sortBy,
      }),
  });

  const searchActive = search.trim().length > 0;
  const tagsActive = selectedTags.length > 0;
  const tagOptions = useMemo(
    () => collectTagOptions(entries.map((entry) => entry.tags)),
    [entries],
  );
  const tagFilteredEntries = useMemo(
    () =>
      entries.filter((entry) => matchesTagFilter(entry.tags, selectedTags)),
    [entries, selectedTags],
  );
  const visibleEntries = useMemo(
    () =>
      searchActive
        ? rankByQuery(tagFilteredEntries, search, entryFuzzyFields).map((r) => r.item)
        : tagFilteredEntries,
    [tagFilteredEntries, search, searchActive],
  );

  const [page, setPage] = useState(1);
  const rootRef = useRef<HTMLDivElement>(null);
  const skipScrollResetRef = useRef(true);

  useEffect(() => {
    setPage(1);
  }, [mediaType, entryType, statusFilter, tierFilter, sortBy, selectedTags, search]);

  const { items: pagedEntries, totalPages, safePage } = useMemo(
    () => paginateItems(visibleEntries, page, ENTRIES_PAGE_SIZE),
    [visibleEntries, page],
  );
  const pageStartIndex = (safePage - 1) * ENTRIES_PAGE_SIZE;

  // Page and filter changes start at the top of the page like the other list
  // views; the initial mount keeps App's restored scroll position.
  useEffect(() => {
    if (skipScrollResetRef.current) {
      skipScrollResetRef.current = false;
      return;
    }
    rootRef.current?.closest("main")?.scrollTo({ top: 0 });
  }, [safePage, mediaType, entryType, statusFilter, tierFilter, sortBy, selectedTags, search]);

  const visibleIds = useMemo(
    () => visibleEntries.map((entry) => entry.id),
    [visibleEntries],
  );

  // Selection only refers to what is currently visible.
  useEffect(() => {
    if (selectionMode) prune(visibleIds);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [visibleIds, selectionMode]);

  const selectedEntries = useMemo(
    () => visibleEntries.filter((entry) => selectedIds.has(entry.id)),
    [visibleEntries, selectedIds],
  );
  const selectedTagOptions = useMemo(
    () => collectTagOptions(selectedEntries.map((entry) => entry.tags)),
    [selectedEntries],
  );
  const selectedCountLabel = `${selectedIds.size} ${
    selectedIds.size === 1 ? "entry" : "entries"
  }`;

  async function invalidateEntryQueries(mediaIds: Iterable<number>) {
    const uniqueMediaIds = Array.from(new Set(mediaIds));
    await Promise.all([
      queryClient.invalidateQueries({ queryKey: ["diary"] }),
      queryClient.invalidateQueries({ queryKey: ["entries"] }),
      queryClient.invalidateQueries({ queryKey: ["all-entries"] }),
      queryClient.invalidateQueries({ queryKey: ["unified-diary"] }),
      queryClient.invalidateQueries({ queryKey: ["all-tags"] }),
      queryClient.invalidateQueries({ queryKey: ["filter-options"] }),
      ...uniqueMediaIds.map((id) =>
        queryClient.invalidateQueries({ queryKey: ["media-entries", id] }),
      ),
    ]);
  }

  const handleToggleBulkTag = async (tag: string, remove: boolean) => {
    if (selectedIds.size === 0) return;
    const ids = Array.from(selectedIds);
    await api.bulkUpdateEntryTags(
      remove
        ? { entryIds: ids, removeTags: [tag] }
        : { entryIds: ids, addTags: [tag] },
    );
    await invalidateEntryQueries(selectedEntries.map((entry) => entry.media_item_id));
    onNotify?.(
      remove
        ? `Removed tag "${tag}" from ${selectedCountLabel}.`
        : `Added tag "${tag}" to ${selectedCountLabel}.`,
    );
  };

  const handleConfirmBulkDelete = async () => {
    if (bulkDeleting || selectedIds.size === 0) return;
    setBulkDeleting(true);
    try {
      const ids = Array.from(selectedIds);
      const mediaIds = selectedEntries.map((entry) => entry.media_item_id);
      const deleted = await api.bulkDeleteEntries(ids);
      await invalidateEntryQueries(mediaIds);
      onNotify?.(
        `Deleted ${deleted} ${deleted === 1 ? "entry" : "entries"}.`,
      );
      setBulkDeleteOpen(false);
      exitSelection();
    } finally {
      setBulkDeleting(false);
    }
  };

  const handleExportSelected = async () => {
    if (exporting || selectedEntries.length === 0) return;
    setExporting(true);
    try {
      const csv = entriesToCsv(selectedEntries);
      const filename = `watchflow-entries-${new Date().toISOString().slice(0, 10)}.csv`;
      try {
        const picked = await saveDialog({
          title: "Export Selected Entries",
          defaultPath: filename,
          filters: [{ name: "CSV", extensions: ["csv"] }],
        });
        if (!picked) return;
        await api.saveTextFile(picked, csv);
      } catch {
        // Browser preview has no Tauri save dialog: fall back to download.
        downloadFile(csv, filename, "text/csv;charset=utf-8;");
      }
      onNotify?.(
        `Exported ${selectedEntries.length} ${
          selectedEntries.length === 1 ? "entry" : "entries"
        } as CSV.`,
      );
    } finally {
      setExporting(false);
    }
  };

  async function confirmDelete() {
    if (!deleteTarget) return;
    setDeleting(true);
    try {
      await api.deleteEntry(deleteTarget.id);
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: ["entries"] }),
        queryClient.invalidateQueries({ queryKey: ["diary"] }),
        queryClient.invalidateQueries({ queryKey: ["media-entries", deleteTarget.media_item_id] }),
      ]);
      setDeleteTarget(null);
    } finally {
      setDeleting(false);
    }
  }

  const editTarget: EntryComposerTarget | null = editingItem
    ? {
        mediaItemId: editingItem.media_item_id,
        mediaType: editingItem.media_type,
        title: editingItem.title,
        year: editingItem.year,
        posterLocalPath: editingItem.poster_local_path,
        currentStatus: editingItem.status ?? undefined,
        currentTier: editingItem.tier,
      }
    : null;

  return (
    <div ref={rootRef} className="flex flex-col gap-4">
      {/* Compact Header Toolbar */}
      <div className="sticky -top-6 z-30 -mx-6 -mt-6 flex flex-wrap items-center justify-between gap-2 border-b border-[hsl(var(--border))] bg-[hsl(var(--background))]/95 px-6 py-3 backdrop-blur-md">
        <div className="relative">
          <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-[hsl(var(--muted-foreground))]" />
          <Input
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Search entries..."
            className="h-8 w-56 pl-8 pr-7 text-xs"
          />
          {search && (
            <button
              type="button"
              onClick={() => setSearch("")}
              className="absolute right-2 top-1/2 -translate-y-1/2 text-[hsl(var(--muted-foreground))] hover:text-[hsl(var(--foreground))] cursor-pointer"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          )}
        </div>

        <div className="flex flex-wrap items-center gap-1.5">
          <EntryTypeFilterSelect
            value={entryType}
            onChange={setEntryType}
          />

          <StatusFilterSelect
            value={statusFilter}
            onChange={setStatusFilter}
            mediaType={mediaType}
            includeRevisit={false}
          />

          <TierFilterSelect value={tierFilter} onChange={setTierFilter} />

          <TagFilter
            selected={selectedTags}
            onChange={setSelectedTags}
            options={tagOptions}
            align="left"
            onManage={() => setManageTagsOpen(true)}
          />

          <EntrySortSelect
            value={sortBy}
            onChange={setSortBy}
          />

          <SelectionToggleButton
            selectionMode={selectionMode}
            onToggle={() => (selectionMode ? exitSelection() : enterSelection())}
            label="Select entries"
            disabled={!selectionMode && visibleIds.length === 0}
          />

          <Button
            type="button"
            size="sm"
            className="h-8 gap-1.5"
            onClick={() => {
              setEditingItem(null);
              setComposerOpen(true);
            }}
          >
            <Plus className="h-3.5 w-3.5" />
            Add Entry
          </Button>
        </div>
      </div>

      {/* Feed: one narrow centered column, like a social feed. */}
      <div className="mx-auto flex w-full max-w-xl flex-col gap-4">
        <div>
          {isLoading ? (
          <div className="flex h-48 items-center justify-center gap-2 text-sm text-[hsl(var(--muted-foreground))]">
            <Loader2 className="h-4 w-4 animate-spin" />
            Loading entries...
          </div>
        ) : visibleEntries.length === 0 ? (
          <div className="flex h-64 flex-col items-center justify-center gap-2 rounded-2xl border border-dashed border-[hsl(var(--border))] text-center">
            <LayoutList className="h-8 w-8 text-[hsl(var(--muted-foreground))]/60" />
            <p className="text-sm font-medium text-[hsl(var(--foreground))]">
              {entries.length === 0
                ? "No entries yet"
                : searchActive
                  ? `No entries match “${search.trim()}”`
                  : tagsActive
                    ? "No entries for these tags"
                    : "No entries for these filters"}
            </p>
            <p className="max-w-sm text-xs text-[hsl(var(--muted-foreground))]">
              {entries.length === 0
                ? "Save a review, note, or watch log — even without a date — to see it here."
                : searchActive
                  ? "Try a different spelling or clear the search."
                  : tagsActive
                    ? "Try clearing the tag filter to see more entries."
                    : "Try clearing a filter to see more entries."}
            </p>
          </div>
        ) : (
          <div className="space-y-4">
            {pagedEntries.map((item, idx) => (
              <EntryCard
                key={item.id}
                item={item}
                onOpen={onOpenDetail}
                selectionMode={selectionMode}
                selected={selectedIds.has(item.id)}
                onToggleSelect={(shiftKey) =>
                  toggle(item.id, pageStartIndex + idx, shiftKey, visibleIds)
                }
                selectedTags={selectedTags}
                onTagClick={(tag) =>
                  setSelectedTags((prev) => toggleTagFilter(prev, tag))
                }
                actions={
                  <>
                    <Tooltip content="Share Image" side="top">
                      <Button
                        type="button"
                        variant="ghost"
                        size="icon"
                        className="h-7 w-7"
                        aria-label={`Share image for ${item.title}`}
                        onClick={(e) => {
                          e.stopPropagation();
                          setShareTarget(item);
                        }}
                      >
                        <Share2 className="h-3.5 w-3.5" />
                      </Button>
                    </Tooltip>
                    <Tooltip content="Edit Entry" side="top">
                      <Button
                        type="button"
                        variant="ghost"
                        size="icon"
                        className="h-7 w-7"
                        onClick={(e) => {
                          e.stopPropagation();
                          setEditingItem(item);
                          setComposerOpen(true);
                        }}
                      >
                        <Edit3 className="h-3.5 w-3.5" />
                      </Button>
                    </Tooltip>
                    <Tooltip content="Delete Entry" side="top">
                      <Button
                        type="button"
                        variant="ghost"
                        size="icon"
                        className="h-7 w-7 text-rose-400 hover:bg-rose-500/15 hover:text-rose-300"
                        onClick={(e) => {
                          e.stopPropagation();
                          setDeleteTarget(item);
                        }}
                      >
                        <Trash2 className="h-3.5 w-3.5" />
                      </Button>
                    </Tooltip>
                  </>
                }
              />
            ))}
          </div>
        )}
        </div>

        {!isLoading && visibleEntries.length > 0 && (
          <PaginationBar
            page={safePage}
            totalPages={totalPages}
            totalItems={visibleEntries.length}
            pageSize={ENTRIES_PAGE_SIZE}
            onPageChange={setPage}
          />
        )}
      </div>

      {selectionMode && (
        <BulkActionBar
          count={selectedIds.size}
          allSelected={allSelected(visibleIds)}
          canSelectAll={visibleIds.length > 0}
          onSelectAll={() => selectAll(visibleIds)}
          onClearSelection={clearSelection}
          onExit={exitSelection}
          busy={bulkDeleting || exporting}
        >
          <BulkTagAction
            open={bulkTagsOpen}
            onOpenChange={setBulkTagsOpen}
            suggestions={allTagOptions}
            selectedTags={selectedTagOptions}
            selectedCount={selectedIds.size}
            disabled={selectedIds.size === 0 || bulkDeleting || exporting}
            onToggleTag={handleToggleBulkTag}
          />
          <Tooltip content="Export CSV" side="top">
            <Button
              type="button"
              size="icon"
              variant="outline"
              className="h-8 w-8"
              aria-label="Export CSV"
              disabled={selectedIds.size === 0 || bulkDeleting || exporting}
              onClick={() => void handleExportSelected()}
            >
              <Download className="h-3.5 w-3.5 text-sky-400" strokeWidth={1.75} />
            </Button>
          </Tooltip>
          <Tooltip content="Delete entries" side="top">
            <Button
              type="button"
              size="icon"
              variant="destructive"
              className="h-8 w-8"
              aria-label="Delete entries"
              disabled={selectedIds.size === 0 || bulkDeleting || exporting}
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
        title="Delete Selected Entries"
        description={`This will permanently remove ${selectedCountLabel}. Titles in your library are kept.`}
        deleteFilesLabel={`Delete ${selectedIds.size} ${
          selectedIds.size === 1 ? "Entry" : "Entries"
        }`}
        onOpenChange={(o) => {
          if (!o && !bulkDeleting) setBulkDeleteOpen(false);
        }}
        onDeleteFiles={handleConfirmBulkDelete}
      />

      <ShareImageDialog
        open={shareTarget !== null}
        onOpenChange={(o) => {
          if (!o) setShareTarget(null);
        }}
        card={shareCard}
      />

      <ManageTagsDialog
        open={manageTagsOpen}
        onOpenChange={setManageTagsOpen}
        onRenamed={(oldTag, newTag) =>
          setSelectedTags((prev) => renameTagInList(prev, oldTag, newTag))
        }
        onDeleted={(tag) =>
          setSelectedTags((prev) => removeTag(prev, tag))
        }
      />

      <EntryComposerDialog
        open={composerOpen}
        onOpenChange={(o) => {
          setComposerOpen(o);
          if (!o) setEditingItem(null);
        }}
        target={editTarget}
        initialEntry={editingItem ? toEditableEntry(editingItem) : null}
      />

      <DeleteConfirmDialog
        open={deleteTarget !== null}
        busy={deleting}
        title="Delete Entry?"
        description={
          deleteTarget
            ? `This will permanently remove this log for "${deleteTarget.title}".`
            : ""
        }
        deleteFilesLabel="Delete Entry"
        onOpenChange={(o) => {
          if (!o) setDeleteTarget(null);
        }}
        onDeleteFiles={confirmDelete}
      />
    </div>
  );
}
