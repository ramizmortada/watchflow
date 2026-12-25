import { useEffect, useMemo, useRef, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { save as saveDialog } from "@tauri-apps/plugin-dialog";
import {
  Calendar,
  Download,
  Edit3,
  Film,
  Plus,
  RotateCcw,
  Search,
  Trash2,
  Tv,
  X,
} from "lucide-react";
import { api, localImageUrl } from "@/lib/api";
import { entriesToCsv } from "@/lib/entriesExport";
import { rankByQuery } from "@/lib/fuzzy";
import { downloadFile } from "@/lib/letterboxd";
import { DIARY_PAGE_SIZE, paginateItems } from "@/lib/pagination";
import { entryFuzzyFields } from "@/lib/search";
import {
  collectTagOptions,
  matchesTagFilter,
  removeTag,
  renameTagInList,
} from "@/lib/tags";
import { useBulkSelection } from "@/lib/useBulkSelection";
import { useSelectionDismiss } from "@/lib/useSelectionDismiss";
import { useTagOptions } from "@/lib/useTagOptions";
import type { DiaryEntryItem, Entry, Tier } from "@/types";
import { EntryComposerDialog, type EntryComposerTarget } from "@/components/EntryComposerDialog";
import { ManageTagsDialog } from "@/components/ManageTagsDialog";
import { BulkActionBar } from "@/components/ui/bulk-action-bar";
import { BulkTagAction } from "@/components/ui/bulk-tag-action";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { MediaTypeBadge } from "@/components/ui/media-type-badge";
import { PaginationBar } from "@/components/ui/pagination-bar";
import { Select } from "@/components/ui/select";
import { SelectionCheck } from "@/components/ui/selection-check";
import { SelectionToggleButton } from "@/components/ui/selection-toggle";
import { DiaryLedgerSkeleton } from "@/components/ui/skeleton";
import { TagFilter } from "@/components/ui/tag-filter";
import { EntryTypeFilterSelect } from "@/components/ui/entry-filter-selects";
import { TierBadge, TierFilterSelect } from "@/components/ui/tier-badge";
import { Tooltip } from "@/components/ui/tooltip";
import { DeleteConfirmDialog } from "@/components/DeleteConfirmDialog";

interface DiaryViewProps {
  mediaType: "all" | "movie" | "tv";
  onOpenDetail: (mediaItemId: number, entryId?: number) => void;
  onNotify?: (msg: string) => void;
}

function formatMonthHeading(ym: string): string {
  if (ym.length < 7) return ym;
  const year = ym.slice(0, 4);
  const monthIdx = Number(ym.slice(5, 7)) - 1;
  const d = new Date(Number(year), monthIdx, 1);
  if (Number.isNaN(d.getTime())) return ym;
  return d.toLocaleDateString(undefined, { month: "long", year: "numeric" });
}

interface DiaryGroup {
  key: string;
  label: string;
  items: DiaryEntryItem[];
}

/** Group a slice of diary rows by month; search results stay one flat group. */
function groupDiaryItems(
  items: DiaryEntryItem[],
  searchActive: boolean,
): DiaryGroup[] {
  if (searchActive) {
    return items.length > 0
      ? [{ key: "search", label: "Search results", items }]
      : [];
  }
  const groups: DiaryGroup[] = [];
  const map = new Map<string, DiaryEntryItem[]>();
  for (const item of items) {
    const ym = item.logged_date ? item.logged_date.slice(0, 7) : "unknown";
    if (!map.has(ym)) {
      map.set(ym, []);
      groups.push({ key: ym, label: formatMonthHeading(ym), items: map.get(ym)! });
    }
    map.get(ym)!.push(item);
  }
  return groups;
}

function getDayAndWeekday(
  loggedDate: string | null,
  precision: string | null,
): { day: string; weekday: string } {
  if (!loggedDate) return { day: "—", weekday: "" };
  if (precision === "year" || loggedDate.length === 4) {
    return { day: loggedDate, weekday: "YR" };
  }
  if (precision === "month" || loggedDate.length === 7) {
    const d = new Date(Number(loggedDate.slice(0, 4)), Number(loggedDate.slice(5, 7)) - 1, 1);
    const mo = Number.isNaN(d.getTime())
      ? ""
      : d.toLocaleDateString(undefined, { month: "short" }).toUpperCase();
    return { day: mo || loggedDate.slice(5, 7), weekday: loggedDate.slice(0, 4) };
  }
  const parts = loggedDate.slice(0, 10).split("-");
  const d = new Date(Number(parts[0]), Number(parts[1]) - 1, Number(parts[2]));
  const weekday = Number.isNaN(d.getTime())
    ? ""
    : d.toLocaleDateString(undefined, { weekday: "short" }).toUpperCase();
  return { day: String(Number(parts[2] || "0")), weekday };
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

export function DiaryView({ mediaType, onOpenDetail, onNotify }: DiaryViewProps) {
  const queryClient = useQueryClient();
  const [entryType, setEntryType] = useState<"all" | "logs_only" | "reviews_only">("all");
  const [tierFilter, setTierFilter] = useState<"all" | Tier | "unrated">("all");
  const [selectedMonth, setSelectedMonth] = useState<string>("all");
  const [rewatchesOnly, setRewatchesOnly] = useState(false);
  const [selectedTags, setSelectedTags] = useState<string[]>([]);
  const [search, setSearch] = useState("");
  const [composerOpen, setComposerOpen] = useState(false);
  const [editingItem, setEditingItem] = useState<DiaryEntryItem | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<DiaryEntryItem | null>(null);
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
  const [exporting, setExporting] = useState(false);
  const allTagOptions = useTagOptions(selectionMode);

  useSelectionDismiss({
    active: selectionMode,
    onExit: exitSelection,
    overlayOpen: bulkDeleteOpen,
  });

  useEffect(() => {
    if (!selectionMode) setBulkTagsOpen(false);
  }, [selectionMode]);

  // Search runs client-side over the fetched diary (title + body, fuzzy), so
  // typing never re-queries the backend.
  const { data: diary, isLoading } = useQuery({
    queryKey: ["diary", mediaType, entryType, tierFilter, selectedMonth, rewatchesOnly],
    queryFn: () =>
      api.getUnifiedDiary({
        media_type: mediaType,
        entry_type: entryType,
        tier: tierFilter,
        month: selectedMonth !== "all" ? selectedMonth : undefined,
        rewatches_only: rewatchesOnly,
      }),
  });

  const searchActive = search.trim().length > 0;
  const tagsActive = selectedTags.length > 0;
  const tagOptions = useMemo(
    () => collectTagOptions((diary?.items ?? []).map((item) => item.tags)),
    [diary],
  );
  const tagFilteredItems = useMemo(
    () =>
      (diary?.items ?? []).filter((item) =>
        matchesTagFilter(item.tags, selectedTags),
      ),
    [diary, selectedTags],
  );
  // Search ranks the whole filtered set; month groups are built from the
  // current page slice afterwards so no rows are skipped between pages.
  const visibleItems = useMemo(
    () =>
      searchActive
        ? rankByQuery(tagFilteredItems, search, entryFuzzyFields).map((r) => r.item)
        : tagFilteredItems,
    [tagFilteredItems, search, searchActive],
  );

  const [page, setPage] = useState(1);
  const rootRef = useRef<HTMLDivElement>(null);
  const skipScrollResetRef = useRef(true);

  useEffect(() => {
    setPage(1);
  }, [mediaType, entryType, tierFilter, selectedMonth, rewatchesOnly, selectedTags, search]);

  const { items: pageItems, totalPages, safePage } = useMemo(
    () => paginateItems(visibleItems, page, DIARY_PAGE_SIZE),
    [visibleItems, page],
  );
  const pagedGroups = useMemo(
    () => groupDiaryItems(pageItems, searchActive),
    [pageItems, searchActive],
  );

  // Page and filter changes start at the top of the page like the other list
  // views; the initial mount keeps App's restored scroll position.
  useEffect(() => {
    if (skipScrollResetRef.current) {
      skipScrollResetRef.current = false;
      return;
    }
    rootRef.current?.closest("main")?.scrollTo({ top: 0 });
  }, [safePage, mediaType, entryType, tierFilter, selectedMonth, rewatchesOnly, selectedTags, search]);

  // Selection only refers to the current page: Select All and bulk actions
  // never include rows on other pages.
  const pageIds = useMemo(
    () => pageItems.map((item) => item.id),
    [pageItems],
  );
  const indexById = useMemo(
    () => new Map(pageIds.map((id, idx) => [id, idx])),
    [pageIds],
  );

  useEffect(() => {
    if (selectionMode) prune(pageIds);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pageIds, selectionMode]);

  const selectedItems = useMemo(
    () => pageItems.filter((item) => selectedIds.has(item.id)),
    [pageItems, selectedIds],
  );
  const selectedTagOptions = useMemo(
    () => collectTagOptions(selectedItems.map((item) => item.tags)),
    [selectedItems],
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
    await invalidateEntryQueries(selectedItems.map((item) => item.media_item_id));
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
      const mediaIds = selectedItems.map((item) => item.media_item_id);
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
    if (exporting || selectedItems.length === 0) return;
    setExporting(true);
    try {
      const csv = entriesToCsv(selectedItems);
      const filename = `watchflow-diary-${new Date().toISOString().slice(0, 10)}.csv`;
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
        `Exported ${selectedItems.length} ${
          selectedItems.length === 1 ? "entry" : "entries"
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
        queryClient.invalidateQueries({ queryKey: ["diary"] }),
        queryClient.invalidateQueries({ queryKey: ["entries"] }),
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
      <div className="sticky -top-6 z-30 -mx-6 -mt-6 flex min-h-16 flex-wrap items-center justify-between gap-2 border-b border-[hsl(var(--border))] bg-[hsl(var(--background))]/95 px-6 py-2 backdrop-blur-md">
        <div className="relative">
          <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-[hsl(var(--muted-foreground))]" />
          <Input
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Search diary..."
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

          <TierFilterSelect value={tierFilter} onChange={setTierFilter} />

          <TagFilter
            selected={selectedTags}
            onChange={setSelectedTags}
            options={tagOptions}
            align="left"
            onManage={() => setManageTagsOpen(true)}
          />

          <Select
            size="sm"
            value={selectedMonth}
            onChange={(e) => setSelectedMonth(e.target.value)}
            icons={{
              all: <Calendar className="h-3.5 w-3.5 text-[hsl(var(--muted-foreground))]" />,
            }}
          >
            <option value="all">All Dates</option>
            {(diary?.available_months ?? []).map((m) => (
              <option key={m.key} value={m.key}>
                {m.label} ({m.count})
              </option>
            ))}
          </Select>

          <button
            type="button"
            onClick={() => setRewatchesOnly((v) => !v)}
            className={
              rewatchesOnly
                ? "inline-flex h-8 items-center gap-1.5 rounded-lg border border-sky-500/40 bg-sky-500/15 px-2.5 text-xs font-medium text-sky-300 cursor-pointer"
                : "inline-flex h-8 items-center gap-1.5 rounded-lg border border-[hsl(var(--border))] bg-[hsl(var(--card))] px-2.5 text-xs font-medium text-[hsl(var(--muted-foreground))] hover:text-[hsl(var(--foreground))] cursor-pointer"
            }
          >
            <RotateCcw className="h-3.5 w-3.5" />
            Rewatches
          </button>

          <SelectionToggleButton
            selectionMode={selectionMode}
            onToggle={() => (selectionMode ? exitSelection() : enterSelection())}
            label="Select entries"
            disabled={!selectionMode && visibleItems.length === 0}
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

      {/* Month-grouped Table Ledger (Musubi style) */}
      <div>
        {isLoading ? (
          <DiaryLedgerSkeleton />
        ) : visibleItems.length === 0 ? (
          <div className="flex h-64 flex-col items-center justify-center gap-2 rounded-2xl border border-dashed border-[hsl(var(--border))] text-center">
            <Calendar className="h-8 w-8 text-[hsl(var(--muted-foreground))]/60" />
            <p className="text-sm font-medium text-[hsl(var(--foreground))]">
              {searchActive
                ? `No diary entries match “${search.trim()}”`
                : tagsActive
                  ? "No diary entries for these tags"
                  : "No diary entries yet"}
            </p>
            <p className="max-w-sm text-xs text-[hsl(var(--muted-foreground))]">
              {searchActive ? (
                "Try a different spelling or clear the search."
              ) : tagsActive ? (
                "Try clearing the tag filter to see more entries."
              ) : (
                <>
                  Click <span className="text-[hsl(var(--primary))]">New Entry</span> or right-click any movie or show to log it.
                </>
              )}
            </p>
          </div>
        ) : (
          <div className="space-y-5">
            {pagedGroups.map((group) => (
              <section key={group.key} className="space-y-2.5">
                {/* Month Pill Bar */}
                <div className="flex items-center justify-between rounded-xl border border-[hsl(var(--border))] bg-[hsl(var(--card))] px-4 py-2.5">
                  <div className="flex items-center gap-2.5 text-sm font-medium text-[hsl(var(--muted-foreground))]">
                    <Calendar
                      className="h-4 w-4 text-[hsl(var(--muted-foreground))]/70"
                      strokeWidth={1.5}
                    />
                    <span>{group.label}</span>
                  </div>
                  <span className="text-xs text-[hsl(var(--muted-foreground))] tabular-nums">
                    {group.items.length} {group.items.length === 1 ? "entry" : "entries"}
                  </span>
                </div>

                {/* Table */}
                <div className="overflow-hidden rounded-xl border border-[hsl(var(--border))] bg-[hsl(var(--card))]">
                  <table className="w-full border-collapse text-left">
                    <thead>
                      <tr className="border-b border-[hsl(var(--border))] text-[10px] font-semibold uppercase tracking-wider text-[hsl(var(--muted-foreground))]">
                        {selectionMode && (
                          <th className="w-10 py-2.5 pl-3 pr-1">
                            <span className="sr-only">Select</span>
                          </th>
                        )}
                        <th
                          className={`w-20 py-2.5 ${
                            selectionMode ? "pl-1 pr-4" : "px-4"
                          }`}
                        >
                          Day
                        </th>
                        <th className="px-3 py-2.5">Title</th>
                        <th className="w-28 px-3 py-2.5 text-center">Type</th>
                        <th className="w-32 px-3 py-2.5 text-center">Rating</th>
                        <th className="hidden md:table-cell w-80 lg:w-[26rem] px-3 py-2.5">Note</th>
                        {!selectionMode && (
                          <th className="w-24 px-4 py-2.5 text-right">Actions</th>
                        )}
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-[hsl(var(--border))]">
                      {group.items.map((item) => {
                        const posterUrl = localImageUrl(item.poster_local_path);
                        const { day, weekday } = getDayAndWeekday(
                          item.logged_date,
                          item.date_precision,
                        );
                        const hasBody = Boolean(item.body && item.body.trim().length > 0);
                        const selected = selectedIds.has(item.id);
                        return (
                          <tr
                            key={item.id}
                            data-selection-surface=""
                            aria-selected={selectionMode ? selected : undefined}
                            onClick={(e) => {
                              if (selectionMode) {
                                toggle(
                                  item.id,
                                  indexById.get(item.id) ?? 0,
                                  e.shiftKey,
                                  pageIds,
                                );
                                return;
                              }
                              if (item.media_exists) {
                                onOpenDetail(item.media_item_id, item.id);
                              }
                            }}
                            className={`group transition-colors ${
                              selectionMode
                                ? selected
                                  ? "cursor-pointer bg-emerald-500/[0.08] hover:bg-emerald-500/[0.12]"
                                  : "cursor-pointer hover:bg-[hsl(var(--accent))]/30"
                                : `hover:bg-[hsl(var(--accent))]/30 ${
                                    item.media_exists ? "cursor-pointer" : "cursor-default"
                                  }`
                            }`}
                          >
                            {/* SELECT */}
                            {selectionMode && (
                              <td className="w-10 py-2.5 pl-3 pr-1">
                                <SelectionCheck checked={selected} />
                              </td>
                            )}

                            {/* DAY */}
                            <td
                              className={
                                selectionMode
                                  ? "py-2.5 pl-1 pr-4"
                                  : "px-4 py-2.5"
                              }
                            >
                              <div className="flex h-11 w-11 flex-col items-center justify-center rounded-lg border border-[hsl(var(--border))] bg-[hsl(var(--background))] leading-tight tabular-nums">
                                <span className="text-sm font-semibold text-[hsl(var(--foreground))]">
                                  {day}
                                </span>
                                <span className="text-[9px] font-medium uppercase tracking-wider text-[hsl(var(--muted-foreground))]">
                                  {weekday}
                                </span>
                              </div>
                            </td>

                            {/* TITLE */}
                            <td className="px-3 py-2.5">
                              <div className="flex items-center gap-3 min-w-0">
                                <button
                                  type="button"
                                  onClick={(e) => {
                                    if (selectionMode) return;
                                    e.stopPropagation();
                                    if (item.media_exists) {
                                      onOpenDetail(item.media_item_id, item.id);
                                    }
                                  }}
                                  className={`h-12 w-8 shrink-0 overflow-hidden rounded-md border border-[hsl(var(--border))] bg-[hsl(var(--background))] ${
                                    selectionMode || item.media_exists
                                      ? "cursor-pointer"
                                      : "cursor-default"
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
                                      <Tv className="h-3.5 w-3.5" />
                                    </div>
                                  ) : (
                                    <div className="flex h-full w-full items-center justify-center text-[hsl(var(--muted-foreground))]">
                                      <Film className="h-3.5 w-3.5" />
                                    </div>
                                  )}
                                </button>
                                <div className="flex min-w-0 items-center gap-2">
                                  <button
                                    type="button"
                                    onClick={(e) => {
                                      if (selectionMode) return;
                                      e.stopPropagation();
                                      if (item.media_exists) {
                                        onOpenDetail(item.media_item_id, item.id);
                                      }
                                    }}
                                    className={`truncate text-sm font-semibold text-[hsl(var(--foreground))] ${
                                      selectionMode
                                        ? "cursor-pointer"
                                        : item.media_exists
                                          ? "hover:text-[hsl(var(--primary))] cursor-pointer"
                                          : "cursor-default"
                                    }`}
                                  >
                                    {item.title}
                                  </button>
                                  {item.year != null && item.year > 0 && (
                                    <span className="shrink-0 font-mono text-xs text-[hsl(var(--muted-foreground))] tabular-nums">
                                      {item.year}
                                    </span>
                                  )}
                                  {item.is_rewatch && (
                                    <Tooltip content="Rewatch" side="top">
                                      <RotateCcw className="h-3.5 w-3.5 shrink-0 text-sky-400" />
                                    </Tooltip>
                                  )}
                                </div>
                              </div>
                            </td>

                            {/* TYPE */}
                            <td className="px-3 py-2.5 text-center">
                              <div className="flex justify-center">
                                <MediaTypeBadge mediaType={item.media_type} />
                              </div>
                            </td>

                            {/* RATING */}
                            <td className="px-3 py-2.5 text-center">
                              <div className="flex justify-center">
                                {item.tier ? (
                                  <TierBadge tier={item.tier} />
                                ) : (
                                  <span className="text-xs text-[hsl(var(--muted-foreground))]">
                                    —
                                  </span>
                                )}
                              </div>
                            </td>

                            {/* NOTE */}
                            <td className="hidden md:table-cell px-3 py-2.5">
                              {hasBody ? (
                                <Tooltip
                                  content={item.body ?? ""}
                                  side="top"
                                  className="block"
                                  multiline
                                >
                                  <p className="max-w-xs lg:max-w-md line-clamp-2 text-xs text-[hsl(var(--muted-foreground))]">
                                    {item.body}
                                  </p>
                                </Tooltip>
                              ) : (
                                <span className="block text-center text-xs text-[hsl(var(--muted-foreground))]/60">
                                  —
                                </span>
                              )}
                            </td>

                            {/* ACTIONS */}
                            {!selectionMode && (
                            <td className="px-4 py-2.5 text-right">
                              <div className="inline-flex items-center gap-1">
                                <Tooltip content="Edit Entry" side="top">
                                  <button
                                    type="button"
                                    onClick={(e) => {
                                      e.stopPropagation();
                                      setEditingItem(item);
                                      setComposerOpen(true);
                                    }}
                                    className="inline-flex h-8 w-8 items-center justify-center rounded-lg border border-[hsl(var(--border))] bg-[hsl(var(--background))] text-[hsl(var(--muted-foreground))] transition-colors hover:border-white/20 hover:text-[hsl(var(--foreground))] cursor-pointer"
                                  >
                                    <Edit3 className="h-3.5 w-3.5" />
                                  </button>
                                </Tooltip>
                                <Tooltip content="Delete Entry" side="top">
                                  <button
                                    type="button"
                                    onClick={(e) => {
                                      e.stopPropagation();
                                      setDeleteTarget(item);
                                    }}
                                    className="inline-flex h-8 w-8 items-center justify-center rounded-lg border border-[hsl(var(--border))] bg-[hsl(var(--background))] text-[hsl(var(--muted-foreground))] transition-colors hover:border-rose-500/40 hover:bg-rose-500/10 hover:text-rose-400 cursor-pointer"
                                  >
                                    <Trash2 className="h-3.5 w-3.5" />
                                  </button>
                                </Tooltip>
                              </div>
                            </td>
                            )}
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              </section>
            ))}
          </div>
        )}
      </div>

      {!isLoading && visibleItems.length > 0 && (
        <PaginationBar
          page={safePage}
          totalPages={totalPages}
          totalItems={visibleItems.length}
          pageSize={DIARY_PAGE_SIZE}
          onPageChange={setPage}
        />
      )}

      {selectionMode && (
        <BulkActionBar
          count={selectedIds.size}
          allSelected={allSelected(pageIds)}
          canSelectAll={pageIds.length > 0}
          onSelectAll={() => selectAll(pageIds)}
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

      <EntryComposerDialog
        open={composerOpen}
        onOpenChange={(o) => {
          setComposerOpen(o);
          if (!o) setEditingItem(null);
        }}
        target={editTarget}
        initialEntry={editingItem ? toEditableEntry(editingItem) : null}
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

      <DeleteConfirmDialog
        open={deleteTarget !== null}
        busy={deleting}
        title="Delete Diary Entry?"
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
