import { useMemo, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import {
  CheckCheck,
  Edit3,
  Film,
  LayoutList,
  Loader2,
  Pause,
  Play,
  Plus,
  RotateCcw,
  Search,
  Trash2,
  Tv,
  X,
  XCircle,
} from "lucide-react";
import { api, localImageUrl } from "@/lib/api";
import { rankByQuery } from "@/lib/fuzzy";
import { getStatusLabel } from "@/lib/mediaStatus";
import { entryFuzzyFields } from "@/lib/search";
import type { DiaryEntryItem, Entry, Tier, TrackStatus } from "@/types";
import { EntryComposerDialog, type EntryComposerTarget } from "@/components/EntryComposerDialog";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import {
  EntrySortSelect,
  EntryTypeFilterSelect,
} from "@/components/ui/entry-filter-selects";
import { StatusFilterSelect } from "@/components/ui/status-filter-select";
import { TierBadge, TierFilterSelect } from "@/components/ui/tier-badge";
import { Tooltip } from "@/components/ui/tooltip";
import { DeleteConfirmDialog } from "@/components/DeleteConfirmDialog";

interface EntriesViewProps {
  mediaType: "all" | "movie" | "tv";
  onOpenDetail: (mediaItemId: number, entryId?: number) => void;
}

function StatusChip({ status, mediaType }: { status: TrackStatus; mediaType: "movie" | "tv" }) {
  const Icon =
    status === "completed"
      ? CheckCheck
      : status === "in_progress"
        ? Play
        : status === "on_hold"
          ? Pause
          : status === "dropped"
            ? XCircle
            : null;
  const color =
    status === "completed"
      ? "text-emerald-400 border-emerald-500/25 bg-emerald-500/10"
      : status === "in_progress"
        ? "text-sky-400 border-sky-500/25 bg-sky-500/10"
        : status === "on_hold"
          ? "text-violet-400 border-violet-500/25 bg-violet-500/10"
          : status === "dropped"
            ? "text-rose-400 border-rose-500/25 bg-rose-500/10"
            : "text-[hsl(var(--muted-foreground))] border-[hsl(var(--border))] bg-[hsl(var(--background))]";
  return (
    <span className={`inline-flex items-center gap-1 rounded-md border px-1.5 py-0.5 text-[10px] font-medium ${color}`}>
      {Icon && <Icon className="h-2.5 w-2.5 shrink-0" />}
      {getStatusLabel(status, mediaType)}
    </span>
  );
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
  const [search, setSearch] = useState("");
  const [composerOpen, setComposerOpen] = useState(false);
  const [editingItem, setEditingItem] = useState<DiaryEntryItem | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<DiaryEntryItem | null>(null);
  const [deleting, setDeleting] = useState(false);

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
  const visibleEntries = useMemo(
    () =>
      searchActive
        ? rankByQuery(entries, search, entryFuzzyFields).map((r) => r.item)
        : entries,
    [entries, search, searchActive],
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
                  : "No entries for these filters"}
            </p>
            <p className="max-w-sm text-xs text-[hsl(var(--muted-foreground))]">
              {entries.length === 0
                ? "Save a review, note, or watch log — even without a date — to see it here."
                : searchActive
                  ? "Try a different spelling or clear the search."
                  : "Try clearing a filter to see more entries."}
            </p>
          </div>
        ) : (
          <div className="columns-1 gap-4 space-y-4 pb-8 md:columns-2 xl:columns-3">
            {visibleEntries.map((item) => {
              const posterUrl = localImageUrl(item.poster_local_path);
              const hasBody = Boolean(item.body && item.body.trim().length > 0);
              return (
                <article
                  key={item.id}
                  onClick={() => {
                    if (item.media_exists) onOpenDetail(item.media_item_id, item.id);
                  }}
                  className={`break-inside-avoid group flex gap-3.5 rounded-xl border border-[hsl(var(--border))] bg-[hsl(var(--card))] p-3.5 transition-colors hover:border-white/20 ${
                    item.media_exists ? "cursor-pointer" : "cursor-default"
                  }`}
                >
                  <button
                    type="button"
                    onClick={(e) => {
                      e.stopPropagation();
                      if (item.media_exists) onOpenDetail(item.media_item_id, item.id);
                    }}
                    className={`h-20 w-14 shrink-0 overflow-hidden rounded-md border border-[hsl(var(--border))] bg-[hsl(var(--background))] ${
                      item.media_exists ? "cursor-pointer" : "cursor-default"
                    }`}
                  >
                    {posterUrl ? (
                      <img
                        src={posterUrl}
                        alt={item.title}
                        className="h-full w-full object-cover"
                      />
                    ) : item.media_type === "tv" ? (
                      <div className="flex h-full w-full items-center justify-center text-[hsl(var(--muted-foreground))]">
                        <Tv className="h-5 w-5" />
                      </div>
                    ) : (
                      <div className="flex h-full w-full items-center justify-center text-[hsl(var(--muted-foreground))]">
                        <Film className="h-5 w-5" />
                      </div>
                    )}
                  </button>

                  <div className="flex min-w-0 flex-1 flex-col gap-1.5">
                    <div className="flex items-start justify-between gap-2">
                      <div className="min-w-0">
                        <div className="flex flex-wrap items-center gap-1.5">
                          <button
                            type="button"
                            onClick={(e) => {
                              e.stopPropagation();
                              if (item.media_exists) onOpenDetail(item.media_item_id, item.id);
                            }}
                            className={`truncate text-sm font-medium text-[hsl(var(--foreground))] ${
                              item.media_exists
                                ? "hover:underline cursor-pointer"
                                : "cursor-default"
                            }`}
                          >
                            {item.title}
                          </button>
                          {item.year && (
                            <span className="font-mono text-xs text-[hsl(var(--muted-foreground))] tabular-nums">
                              {item.year}
                            </span>
                          )}
                        </div>
                        <p className="mt-0.5 font-mono text-[11px] text-[hsl(var(--muted-foreground))] tabular-nums">
                          {item.logged_date ?? "Undated"}
                        </p>
                      </div>

                      <div className="flex shrink-0 items-center gap-1 opacity-0 transition-opacity group-hover:opacity-100">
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
                      </div>
                    </div>

                    <div className="flex flex-wrap items-center gap-1.5">
                      {item.status && (
                        <StatusChip status={item.status} mediaType={item.media_type} />
                      )}
                      {item.tier && <TierBadge tier={item.tier} compact />}
                      {item.is_rewatch && (
                        <span className="inline-flex items-center gap-1 rounded-md border border-sky-500/25 bg-sky-500/10 px-1.5 py-0.5 text-[10px] font-medium text-sky-400">
                          <RotateCcw className="h-2.5 w-2.5" />
                          Rewatch
                        </span>
                      )}
                    </div>

                    {hasBody && (
                      <p className="mt-0.5 whitespace-pre-wrap text-xs leading-relaxed text-[hsl(var(--foreground))]/90">
                        {item.body}
                      </p>
                    )}
                  </div>
                </article>
              );
            })}
          </div>
        )}
      </div>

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
