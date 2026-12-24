import { useMemo, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import {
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
import { rankByQuery } from "@/lib/fuzzy";
import { entryFuzzyFields } from "@/lib/search";
import {
  collectTagOptions,
  matchesTagFilter,
  removeTag,
  renameTagInList,
  toggleTagFilter,
} from "@/lib/tags";
import type { DiaryEntryItem, Entry, Tier } from "@/types";
import { EntryCard } from "@/components/EntryCard";
import { EntryComposerDialog, type EntryComposerTarget } from "@/components/EntryComposerDialog";
import { ManageTagsDialog } from "@/components/ManageTagsDialog";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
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

export function EntriesView({ mediaType, onOpenDetail }: EntriesViewProps) {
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
    <div className="flex h-full min-h-0 flex-col gap-4">
      {/* Compact Header Toolbar */}
      <div className="-mx-6 -mt-6 flex flex-wrap items-center justify-between gap-2 border-b border-[hsl(var(--border))] px-6 py-3">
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

      {/* Feed */}
      <div className="min-h-0 flex-1 overflow-y-auto pr-1">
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
          <div className="columns-1 gap-4 space-y-4 pb-8 md:columns-2 xl:columns-3">
            {visibleEntries.map((item) => (
              <EntryCard
                key={item.id}
                item={item}
                onOpen={onOpenDetail}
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
