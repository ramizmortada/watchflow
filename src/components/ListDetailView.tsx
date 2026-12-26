import type * as React from "react";
import { useEffect, useMemo, useRef, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { save as saveDialog } from "@tauri-apps/plugin-dialog";
import {
  DndContext,
  DragOverlay,
  MouseSensor,
  TouchSensor,
  closestCorners,
  pointerWithin,
  useDroppable,
  useSensor,
  useSensors,
  type DragEndEvent,
  type DragStartEvent,
} from "@dnd-kit/core";
import {
  SortableContext,
  arrayMove,
  rectSortingStrategy,
} from "@dnd-kit/sortable";
import {
  ArrowDown,
  ArrowUp,
  Copy,
  Download,
  Edit3,
  FileJson,
  FileSpreadsheet,
  FileText,
  GripVertical,
  LayoutGrid,
  ListOrdered,
  ListPlus,
  MessageSquareText,
  Plus,
  RotateCcw,
  Search,
  Trash2,
  Upload,
  Users,
  XCircle,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Select } from "@/components/ui/select";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { StatusFilterSelect } from "@/components/ui/status-filter-select";
import { GenreMultiSelect } from "@/components/ui/genre-multi-select";
import { TagList } from "@/components/ui/tag-chip";
import { Tooltip } from "@/components/ui/tooltip";
import { BulkActionBar } from "@/components/ui/bulk-action-bar";
import {
  SELECTION_CARD_RING,
  SelectionCheck,
} from "@/components/ui/selection-check";
import { SelectionToggleButton } from "@/components/ui/selection-toggle";
import { TierIcon } from "@/components/ui/tier-badge";
import { SELECTION_SURFACE_ATTRS } from "@/lib/selectionDismiss";
import { useBulkSelection } from "@/lib/useBulkSelection";
import { useSelectionDismiss } from "@/lib/useSelectionDismiss";
import { MediaCard, mediaFromLibraryItem } from "@/components/MediaCard";
import { CreateListDialog } from "@/components/CreateListDialog";
import { DeleteConfirmDialog } from "@/components/DeleteConfirmDialog";
import { AddTitlesToListDialog } from "@/components/AddTitlesToListDialog";
import { AddToListDialog } from "@/components/AddToListDialog";
import { LetterboxdImportPlan } from "@/components/settings/LetterboxdImportPlan";
import { api, localImageUrl } from "@/lib/api";
import { rankByQuery } from "@/lib/fuzzy";
import type { QuickPlayContext } from "@/lib/playback";
import { TIERS, TIER_CONFIG } from "@/lib/tiers";
import type {
  CustomListItemView,
  CustomListPersonView,
  ListGroupBy,
  ListMediaInput,
  ListMode,
  ListType,
  Tier,
  TorrentItem,
} from "@/types";
import { matchesStatusFilter } from "@/lib/mediaStatus";
import { computeListCompletion } from "@/lib/listStats";
import { PaginationBar } from "@/components/ui/pagination-bar";
import { cn, formatProfession } from "@/lib/utils";
import { TIER_BUCKET_KEYS, centerPosterOnCursor } from "./list-detail/helpers";
import type { ListSortBy } from "./list-detail/listPrefs";
import { useListPrefs } from "./list-detail/useListPrefs";
import { SortableMediaWrapper } from "./list-detail/ListCards";

/** Items shown per page in the list's flat grid / notes view. */
const LIST_PAGE_SIZE = 36;

const COMPLETION_SEGMENTS: Array<{
  key: "completed" | "inProgress" | "planned" | "onHold" | "dropped";
  label: string;
  bar: string;
}> = [
  { key: "completed", label: "Completed", bar: "bg-emerald-500" },
  { key: "inProgress", label: "In progress", bar: "bg-sky-400" },
  { key: "planned", label: "Planned", bar: "bg-amber-400" },
  { key: "onHold", label: "On hold", bar: "bg-violet-500" },
  { key: "dropped", label: "Dropped", bar: "bg-rose-500" },
];

function DroppableTierBucket({
  id,
  children,
}: {
  id: string;
  children: React.ReactNode;
}) {
  const { setNodeRef, isOver } = useDroppable({ id });
  return (
    <div
      ref={setNodeRef}
      className={cn(
        "rounded-2xl transition-colors",
        isOver && "bg-emerald-500/[0.06]",
      )}
    >
      {children}
    </div>
  );
}

function ArtistListCard({
  person,
  selectionMode,
  selected,
  rankNumber,
  onToggleSelect,
  onOpen,
}: {
  person: CustomListPersonView;
  selectionMode: boolean;
  selected: boolean;
  rankNumber?: number;
  onToggleSelect: (shiftKey: boolean) => void;
  onOpen: () => void;
}) {
  return (
    <div
      {...SELECTION_SURFACE_ATTRS}
      role="button"
      tabIndex={0}
      aria-selected={selectionMode ? selected : undefined}
      onClick={(e) => {
        if (selectionMode) {
          onToggleSelect(e.shiftKey);
        } else {
          onOpen();
        }
      }}
      onKeyDown={(e) => {
        if (e.key === "Enter" || e.key === " ") {
          e.preventDefault();
          if (selectionMode) onToggleSelect(e.shiftKey);
          else onOpen();
        }
      }}
      className={cn(
        "group relative flex flex-col overflow-hidden rounded-xl border bg-[hsl(var(--card))]/70 transition-all cursor-pointer",
        selected
          ? SELECTION_CARD_RING
          : "border-[hsl(var(--border))] hover:border-white/25 hover:bg-[hsl(var(--card))]",
      )}
    >
      <div className="relative aspect-[2/3] w-full overflow-hidden bg-[hsl(var(--muted))]/30">
        {person.profile_url ? (
          <img
            src={person.profile_url}
            alt={person.name}
            className="h-full w-full object-cover transition-transform duration-300 group-hover:scale-105"
            loading="lazy"
          />
        ) : (
          <div className="flex h-full w-full items-center justify-center text-[hsl(var(--muted-foreground))]/30">
            <Users className="h-8 w-8" />
          </div>
        )}
        {rankNumber !== undefined && (
          <div className="pointer-events-none absolute bottom-2.5 left-2.5 z-20 rounded-md bg-black/80 px-1.5 py-0.5 font-mono text-[11px] font-bold text-amber-300 shadow">
            #{rankNumber}
          </div>
        )}
        {selectionMode && (
          <SelectionCheck
            checked={selected}
            className="absolute right-2 top-2 z-20"
          />
        )}
      </div>
      <div className="p-2.5 space-y-0.5">
        <p className="truncate text-xs font-semibold text-[hsl(var(--foreground))]">
          {person.name}
        </p>
        {formatProfession(person.department) && (
          <p className="truncate text-[10px] text-[hsl(var(--muted-foreground))]">
            {formatProfession(person.department)}
          </p>
        )}
      </div>
    </div>
  );
}

interface ListDetailViewProps {
  listId: number;
  mediaType?: "all" | "movie" | "tv";
  onBack: () => void;
  onOpenTitle: (mediaId: number) => void;
  onOpenPerson?: (name: string) => void;
  onOpenList: (listId: number) => void;
  onQuickPlay?: (filePath: string, context?: QuickPlayContext) => void;
  findDownloadForItem?: (item: CustomListItemView["media"]) => TorrentItem | undefined;
  onContextMenu?: (e: React.MouseEvent, item: CustomListItemView["media"]) => void;
  wishlistKeySet: Set<string>;
  onNotify?: (msg: string) => void;
  /** Clicking a list tag opens the Lists page filtered by that tag. */
  onOpenTag?: (tag: string) => void;
}

export function ListDetailView({
  listId,
  mediaType = "all",
  onBack,
  onOpenTitle,
  onOpenPerson,
  onOpenList,
  onQuickPlay,
  findDownloadForItem,
  onContextMenu,
  wishlistKeySet,
  onNotify,
  onOpenTag,
}: ListDetailViewProps) {
  const queryClient = useQueryClient();
  const { prefs, updatePrefs, resetFilters } = useListPrefs(listId);
  const {
    search,
    statusFilter,
    selectedGenres,
    departmentFilter,
    sortBy,
    sortOrder,
    groupBy,
    viewMode,
  } = prefs;
  const [reorderMode, setReorderMode] = useState(false);

  // Dialog states
  const [editOpen, setEditOpen] = useState(false);
  const [editBusy, setEditBusy] = useState(false);
  const [deleteOpen, setDeleteOpen] = useState(false);
  const [deleteBusy, setDeleteBusy] = useState(false);
  const [addTitlesOpen, setAddTitlesOpen] = useState(false);
  const [addDefaultTier, setAddDefaultTier] = useState<Tier | null>(null);
  const [addToOtherListOpen, setAddToOtherListOpen] = useState(false);
  const [exportOpen, setExportOpen] = useState(false);
  const [exportBusy, setExportBusy] = useState<"json" | "csv" | null>(null);
  const [importOpen, setImportOpen] = useState(false);

  // Selection mode for bulk actions
  const {
    selectionMode,
    selectedIds,
    enterSelection,
    exitSelection,
    toggle: toggleSelect,
    selectAll,
    clearSelection,
    prune,
    allSelected,
  } = useBulkSelection();
  const [bulkBusy, setBulkBusy] = useState(false);

  useSelectionDismiss({
    active: selectionMode,
    onExit: exitSelection,
    overlayOpen:
      addToOtherListOpen ||
      addTitlesOpen ||
      editOpen ||
      deleteOpen ||
      exportOpen ||
      importOpen,
  });

  // Notes inline editing
  const [editingNoteId, setEditingNoteId] = useState<number | null>(null);
  const [noteDraft, setNoteDraft] = useState("");

  // Dragging state
  const [activeDragId, setActiveDragId] = useState<string | null>(null);
  const justDraggedRef = useRef(false);

  const sensors = useSensors(
    useSensor(MouseSensor, { activationConstraint: { distance: 8 } }),
    useSensor(TouchSensor, { activationConstraint: { delay: 250, tolerance: 5 } }),
  );

  const { data: detail, isLoading } = useQuery({
    queryKey: ["custom-list-detail", listId],
    queryFn: () => api.getCustomListDetail(listId),
  });

  const list = detail?.list;
  const isPersonList = list?.list_type === "person";
  const [localItems, setLocalItems] = useState<CustomListItemView[]>([]);
  const [localPeople, setLocalPeople] = useState<CustomListPersonView[]>([]);

  useEffect(() => {
    setLocalItems(detail?.items ?? []);
  }, [detail?.items]);

  useEffect(() => {
    setLocalPeople(detail?.people ?? []);
  }, [detail?.people]);

  const items = localItems;
  const people = localPeople;

  const existingMediaIds = useMemo(
    () => new Set(items.map((i) => i.media_item_id)),
    [items],
  );

  const existingTmdbKeys = useMemo(() => {
    const set = new Set<string>();
    for (const i of items) {
      if (i.media.tmdb_id != null) {
        set.add(`${i.media.media_type}:${i.media.tmdb_id}`);
      }
    }
    return set;
  }, [items]);

  const existingPersonNames = useMemo(
    () => new Set(people.map((p) => p.name.toLowerCase())),
    [people],
  );

  const availableGenreOptions = useMemo(() => {
    const counts = new Map<string, number>();
    for (const item of items) {
      for (const g of item.media.genres) {
        counts.set(g, (counts.get(g) ?? 0) + 1);
      }
    }
    return Array.from(counts.entries())
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([name, count]) => ({ name, count }));
  }, [items]);

  const availableDepartments = useMemo(() => {
    const set = new Set<string>();
    for (const p of people) {
      const prof = formatProfession(p.department);
      if (prof) set.add(prof);
    }
    return Array.from(set).sort();
  }, [people]);

  const hasActiveFilters =
    search.trim() !== "" ||
    statusFilter !== "all" ||
    selectedGenres.length > 0 ||
    departmentFilter !== "all" ||
    sortBy !== "order";

  const filteredItems = useMemo(() => {
    const listCopy = items.filter((item) => {
      if (mediaType !== "all" && item.media.media_type !== mediaType) {
        return false;
      }
      if (!matchesStatusFilter(item.media, statusFilter)) return false;
      if (
        selectedGenres.length > 0 &&
        !selectedGenres.some((g) => item.media.genres.includes(g))
      ) {
        return false;
      }
      return true;
    });

    const dir = sortOrder === "asc" ? 1 : -1;
    listCopy.sort((a, b) => {
      switch (sortBy) {
        case "rating":
          return ((a.media.rating ?? -1) - (b.media.rating ?? -1)) * dir;
        case "release":
          return ((a.media.year ?? 0) - (b.media.year ?? 0)) * dir;
        case "title":
          return a.media.title.localeCompare(b.media.title) * dir;
        case "order":
        default:
          return (a.sort_order - b.sort_order) * dir;
      }
    });

    if (!search.trim()) return listCopy;
    // Relevance first; the selected sort stays as the tie-break.
    return rankByQuery(listCopy, search, (item) => ({
      title: item.media.title,
      altTitles: item.media.original_title ? [item.media.original_title] : [],
      notes: item.notes ? [item.notes] : [],
    })).map((r) => r.item);
  }, [items, search, mediaType, statusFilter, selectedGenres, sortBy, sortOrder]);

  const filteredPeople = useMemo(() => {
    const listCopy = people.filter((p) => {
      if (
        departmentFilter !== "all" &&
        formatProfession(p.department) !== departmentFilter
      ) {
        return false;
      }
      return true;
    });

    const dir = sortOrder === "asc" ? 1 : -1;
    listCopy.sort((a, b) => {
      switch (sortBy) {
        case "department":
          return (
            (formatProfession(a.department) ?? "").localeCompare(
              formatProfession(b.department) ?? "",
            ) * dir
          );
        case "title":
          return a.name.localeCompare(b.name) * dir;
        case "order":
        default:
          return (a.sort_order - b.sort_order) * dir;
      }
    });

    if (!search.trim()) return listCopy;
    // Relevance first; the selected sort stays as the tie-break.
    return rankByQuery(listCopy, search, (p) => ({
      title: p.name,
      notes: p.notes ? [p.notes] : [],
    })).map((r) => r.item);
  }, [people, search, departmentFilter, sortBy, sortOrder]);

  // Tier view is controlled by Group By: Tier ("curator_tier").
  const isTieredView = groupBy === "curator_tier";

  // Pagination only applies to the flat grid / notes view; grouped views
  // (tiers, type, status, decade, department) show every section at once.
  const isGroupedView = isPersonList
    ? !isTieredView && groupBy === "department"
    : isTieredView || groupBy !== "none";
  const isPaginated = !isGroupedView;

  const [page, setPage] = useState(1);
  useEffect(() => {
    setPage(1);
  }, [
    listId,
    search,
    mediaType,
    statusFilter,
    selectedGenres,
    departmentFilter,
    sortBy,
    sortOrder,
    groupBy,
    viewMode,
  ]);

  const pageItemCount = isPersonList
    ? filteredPeople.length
    : filteredItems.length;
  const totalPages = Math.max(1, Math.ceil(pageItemCount / LIST_PAGE_SIZE));
  const safePage = Math.min(Math.max(1, page), totalPages);
  const pageStart = isPaginated ? (safePage - 1) * LIST_PAGE_SIZE : 0;
  const pageEnd = isPaginated ? pageStart + LIST_PAGE_SIZE : pageItemCount;
  const pagedItems = useMemo(
    () => filteredItems.slice(pageStart, pageEnd),
    [filteredItems, pageStart, pageEnd],
  );
  const pagedPeople = useMemo(
    () => filteredPeople.slice(pageStart, pageEnd),
    [filteredPeople, pageStart, pageEnd],
  );

  const invalidateList = async () => {
    await Promise.all([
      queryClient.invalidateQueries({ queryKey: ["custom-list-detail", listId] }),
      queryClient.invalidateQueries({ queryKey: ["custom-lists"] }),
      queryClient.invalidateQueries({ queryKey: ["lists-for-media"] }),
    ]);
  };

  const handleUpdateList = async (params: {
    name: string;
    description: string;
    tags: string[];
    listMode: ListMode;
    listType: ListType;
  }) => {
    setEditBusy(true);
    try {
      await api.updateCustomList({
        listId,
        name: params.name,
        description: params.description,
        tags: params.tags,
        listMode: params.listMode,
      });
      await invalidateList();
      onNotify?.(`Updated "${params.name}".`);
    } finally {
      setEditBusy(false);
    }
  };

  const handleDuplicate = async () => {
    if (!list) return;
    const copy = await api.duplicateCustomList(list.id);
    await queryClient.invalidateQueries({ queryKey: ["custom-lists"] });
    onNotify?.(`Duplicated as "${copy.name}".`);
    onOpenList(copy.id);
  };

  const handleConfirmDelete = async () => {
    if (!list || deleteBusy) return;
    setDeleteBusy(true);
    try {
      await api.deleteCustomList(list.id);
      await queryClient.invalidateQueries({ queryKey: ["custom-lists"] });
      await queryClient.invalidateQueries({ queryKey: ["lists-for-media"] });
      onNotify?.(`Deleted "${list.name}".`);
      onBack();
    } finally {
      setDeleteBusy(false);
    }
  };

  const handleExport = async (format: "json" | "csv") => {
    if (!list || exportBusy) return;
    setExportBusy(format);
    try {
    let content = "";
    if (isPersonList) {
      if (format === "json") {
        content = JSON.stringify(
          {
            name: list.name,
            description: list.description,
            list_mode: list.list_mode,
            list_type: "person",
            exported_at: new Date().toISOString(),
            items: people.map((p, index) => ({
              rank: index + 1,
              name: p.name,
              tmdb_person_id: p.tmdb_person_id,
              department: p.department,
              known_for: p.known_for,
              tier: p.tier,
              notes: p.notes,
            })),
          },
          null,
          2,
        );
      } else {
        const esc = (v: unknown) => {
          const s = String(v ?? "");
          return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
        };
        const header = ["Position", "Name", "Department", "Known For", "Tier", "Notes"];
        const rows = people.map((p, idx) =>
          [idx + 1, p.name, p.department ?? "", p.known_for ?? "", p.tier ?? "", p.notes ?? ""]
            .map(esc)
            .join(","),
        );
        content = [header.join(","), ...rows].join("\n");
      }
    } else if (format === "json") {
      content = JSON.stringify(
        {
          name: list.name,
          description: list.description,
          list_mode: list.list_mode,
          list_type: "media",
          exported_at: new Date().toISOString(),
          items: items.map((item, index) => ({
            rank: index + 1,
            title: item.media.title,
            year: item.media.year,
            media_type: item.media.media_type,
            tmdb_id: item.media.tmdb_id,
            tier: item.tier,
            notes: item.notes,
            personal_tier: item.media.tier,
            track_status: item.media.track_status,
          })),
        },
        null,
        2,
      );
    } else {
      const esc = (v: unknown) => {
        const s = String(v ?? "");
        return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
      };
      const header = ["Position", "Title", "Year", "Type", "TMDB ID", "Tier", "Notes"];
      const rows = items.map((item, idx) =>
        [
          idx + 1,
          item.media.title,
          item.media.year ?? "",
          item.media.media_type,
          item.media.tmdb_id ?? "",
          item.tier ?? "",
          item.notes ?? "",
        ]
          .map(esc)
          .join(","),
      );
      content = [header.join(","), ...rows].join("\n");
    }

    const safeSlug = list.slug || "custom-list";
    const picked = await saveDialog({
      title: `Export "${list.name}"`,
      defaultPath: `${safeSlug}.${format}`,
      filters: [
        format === "json"
          ? { name: "JSON", extensions: ["json"] }
          : { name: "CSV", extensions: ["csv"] },
      ],
    });
    if (!picked) return;
    await api.saveTextFile(picked, content);
    setExportOpen(false);
    onNotify?.(`Exported "${list.name}" as ${format.toUpperCase()}.`);
    } catch (err) {
      onNotify?.(
        `Export failed: ${err instanceof Error ? err.message : String(err)}`,
      );
    } finally {
      setExportBusy(null);
    }
  };

  // "Select all" only covers what is currently visible (the current page).
  const activeSelectionOrder = useMemo(
    () =>
      isPersonList
        ? pagedPeople.map((p) => p.id)
        : pagedItems.map((i) => i.media_item_id),
    [isPersonList, pagedPeople, pagedItems],
  );

  // Selection only refers to what is currently visible.
  useEffect(() => {
    if (selectionMode) prune(activeSelectionOrder);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeSelectionOrder, selectionMode]);

  const handleToggleSelect = (entryId: number, idx: number, shiftKey: boolean) => {
    toggleSelect(entryId, idx, shiftKey, activeSelectionOrder);
  };

  const handleBulkRemove = async () => {
    if (selectedIds.size === 0 || bulkBusy) return;
    setBulkBusy(true);
    try {
      const ids = Array.from(selectedIds);
      if (isPersonList) {
        await api.removePeopleFromList(listId, ids);
      } else {
        await api.removeItemsFromList(listId, ids);
      }
      await invalidateList();
      exitSelection();
      onNotify?.(`Removed ${ids.length} item${ids.length === 1 ? "" : "s"} from list.`);
    } finally {
      setBulkBusy(false);
    }
  };

  const handleBulkSetListTier = async (tier: Tier | null) => {
    if (selectedIds.size === 0 || bulkBusy) return;
    setBulkBusy(true);
    try {
      const ids = Array.from(selectedIds);
      if (isPersonList) {
        await api.bulkSetListPersonTier(listId, ids, tier);
      } else {
        await api.bulkSetListItemTier(listId, ids, tier);
      }
      await invalidateList();
      onNotify?.(
        tier
          ? `Set tier to ${TIER_CONFIG[tier].label} for ${ids.length} item${ids.length === 1 ? "" : "s"}.`
          : `Cleared tier for ${ids.length} item${ids.length === 1 ? "" : "s"}.`,
      );
    } finally {
      setBulkBusy(false);
    }
  };

  const handleSaveNote = async (entryId: number) => {
    if (isPersonList) {
      await api.updateListPerson({
        listId,
        personRowId: entryId,
        notes: noteDraft,
      });
    } else {
      await api.updateListItem({
        listId,
        mediaItemId: entryId,
        notes: noteDraft,
      });
    }
    setEditingNoteId(null);
    await invalidateList();
    onNotify?.("Saved item note.");
  };

  const canDragReorder =
    !hasActiveFilters &&
    !selectionMode &&
    (reorderMode || list?.list_mode === "ranked" || isTieredView);

  const handleDragStart = (event: DragStartEvent) => {
    justDraggedRef.current = false;
    setActiveDragId(String(event.active.id));
  };

  const handleDragCancel = () => {
    setActiveDragId(null);
  };

  const handleDragEnd = async (event: DragEndEvent) => {
    setActiveDragId(null);
    justDraggedRef.current = true;
    window.setTimeout(() => {
      justDraggedRef.current = false;
    }, 120);

    const { active, over } = event;
    if (!over) return;

    const activeStr = String(active.id);
    const overStr = String(over.id);
    if (!activeStr.startsWith("item-")) return;

    const activeEntryId = Number(activeStr.replace("item-", ""));
    if (!Number.isFinite(activeEntryId)) return;

    if (isTieredView) {
      let targetTier: Tier | null | undefined = undefined;
      if (overStr.startsWith("tier-")) {
        const raw = overStr.replace("tier-", "");
        targetTier = raw === "unranked" ? null : (raw as Tier);
      } else if (overStr.startsWith("item-")) {
        const overId = Number(overStr.replace("item-", ""));
        if (isPersonList) {
          const overPerson = people.find((p) => p.id === overId);
          if (overPerson) targetTier = (overPerson.tier as Tier | null) ?? null;
        } else {
          const overItem = items.find((i) => i.media_item_id === overId);
          if (overItem) {
            targetTier =
              ((overItem.tier ?? overItem.media.tier) as Tier | null) ?? null;
          }
        }
      }

      const currentTier = isPersonList
        ? (people.find((p) => p.id === activeEntryId)?.tier ?? null)
        : ((items.find((i) => i.media_item_id === activeEntryId)?.tier ??
            items.find((i) => i.media_item_id === activeEntryId)?.media.tier) ??
          null);

      if (targetTier !== undefined && currentTier !== targetTier) {
        if (isPersonList) {
          setLocalPeople((prev) =>
            prev.map((p) =>
              p.id === activeEntryId ? { ...p, tier: targetTier ?? null } : p,
            ),
          );
          await api.updateListPerson({
            listId,
            personRowId: activeEntryId,
            tier: targetTier,
            clearTier: targetTier === null,
          });
        } else {
          setLocalItems((prev) =>
            prev.map((i) =>
              i.media_item_id === activeEntryId
                ? { ...i, tier: targetTier ?? null }
                : i,
            ),
          );
          await api.updateListItem({
            listId,
            mediaItemId: activeEntryId,
            tier: targetTier,
            clearTier: targetTier === null,
          });
        }
        await invalidateList();
        return;
      }
    }

    if (overStr.startsWith("item-") && activeStr !== overStr) {
      const overId = Number(overStr.replace("item-", ""));
      if (isPersonList) {
        const oldIdx = people.findIndex((p) => p.id === activeEntryId);
        const newIdx = people.findIndex((p) => p.id === overId);
        if (oldIdx !== -1 && newIdx !== -1) {
          const reordered = arrayMove(people, oldIdx, newIdx).map((p, idx) => ({
            ...p,
            sort_order: idx,
          }));
          setLocalPeople(reordered);
          await api.reorderListPeople(
            listId,
            reordered.map((p) => p.id),
          );
          await invalidateList();
        }
      } else {
        const oldIdx = items.findIndex((i) => i.media_item_id === activeEntryId);
        const newIdx = items.findIndex((i) => i.media_item_id === overId);
        if (oldIdx !== -1 && newIdx !== -1) {
          const reordered = arrayMove(items, oldIdx, newIdx).map((i, idx) => ({
            ...i,
            sort_order: idx,
          }));
          setLocalItems(reordered);
          await api.reorderListItems(
            listId,
            reordered.map((i) => i.media_item_id),
          );
          await invalidateList();
        }
      }
    }
  };

  const selectedBatchInputs = useMemo<ListMediaInput[]>(() => {
    if (isPersonList) return [];
    return items
      .filter((i) => selectedIds.has(i.media_item_id))
      .map((i) => ({
        media_item_id: i.media_item_id,
        title: i.media.title,
      }));
  }, [isPersonList, items, selectedIds]);

  const activeDragMedia = useMemo(() => {
    if (isPersonList || !activeDragId?.startsWith("item-")) return null;
    const mid = Number(activeDragId.replace("item-", ""));
    return items.find((i) => i.media_item_id === mid) ?? null;
  }, [isPersonList, activeDragId, items]);

  const activeDragPerson = useMemo(() => {
    if (!isPersonList || !activeDragId?.startsWith("item-")) return null;
    const pid = Number(activeDragId.replace("item-", ""));
    return people.find((p) => p.id === pid) ?? null;
  }, [isPersonList, activeDragId, people]);

  // Grouping helper for non-tier groupBy options
  const groupedMediaSections = useMemo(() => {
    if (isPersonList || isTieredView || groupBy === "none") return null;

    const buckets = new Map<string, CustomListItemView[]>();
    for (const item of filteredItems) {
      let key = "Other";
      if (groupBy === "media_type") {
        key = item.media.media_type === "tv" ? "TV Shows" : "Movies";
      } else if (groupBy === "status") {
        key = item.media.track_status || "untracked";
      } else if (groupBy === "decade") {
        key = item.media.year
          ? `${Math.floor(item.media.year / 10) * 10}s`
          : "Unknown Year";
      }
      const arr = buckets.get(key) ?? [];
      arr.push(item);
      buckets.set(key, arr);
    }
    return Array.from(buckets.entries());
  }, [isPersonList, filteredItems, groupBy, isTieredView]);

  const groupedPeopleSections = useMemo(() => {
    if (!isPersonList || isTieredView || groupBy !== "department") return null;
    const buckets = new Map<string, CustomListPersonView[]>();
    for (const p of filteredPeople) {
      const key = formatProfession(p.department) || "Other";
      const arr = buckets.get(key) ?? [];
      arr.push(p);
      buckets.set(key, arr);
    }
    return Array.from(buckets.entries());
  }, [isPersonList, filteredPeople, groupBy, isTieredView]);

  const firstPersonName = isPersonList && people.length > 0 ? people[0].name : null;
  const { data: firstPersonFilmography } = useQuery({
    queryKey: ["person-list-backdrop-filmography", firstPersonName],
    queryFn: () => api.getPersonFilmography({ name: firstPersonName! }),
    enabled: Boolean(firstPersonName),
    staleTime: 1000 * 60 * 30,
  });
  const topArtistFilm =
    firstPersonFilmography?.filmography?.find((item) => item.tmdb_id > 0) ?? null;
  const { data: topArtistFilmDetail } = useQuery({
    queryKey: [
      "person-list-backdrop-detail",
      topArtistFilm?.tmdb_id,
      topArtistFilm?.media_type,
    ],
    queryFn: () =>
      api.getTmdbTitleDetail(topArtistFilm!.tmdb_id, topArtistFilm!.media_type),
    enabled: Boolean(topArtistFilm && topArtistFilm.tmdb_id > 0),
    staleTime: 1000 * 60 * 30,
  });

  const backdropSrc = useMemo(() => {
    if (isPersonList) {
      return (
        topArtistFilmDetail?.backdrop_url ??
        topArtistFilm?.poster_url ??
        null
      );
    }
    const firstWithBackdrop = items.find((i) => i.media.backdrop_local_path);
    if (firstWithBackdrop?.media.backdrop_local_path) {
      return localImageUrl(firstWithBackdrop.media.backdrop_local_path);
    }
    const firstWithPoster = items.find((i) => i.media.poster_local_path);
    if (firstWithPoster?.media.poster_local_path) {
      return localImageUrl(firstWithPoster.media.poster_local_path);
    }
    return null;
  }, [isPersonList, items, topArtistFilmDetail, topArtistFilm]);

  // Completion progress for the header card, over every item in the list.
  // Declared before the loading return so hooks run in the same order on
  // every render.
  const completionStats = useMemo(
    () => computeListCompletion(items.map((i) => i.media.track_status)),
    [items],
  );

  if (isLoading || !list) {
    return (
      <div className="space-y-4">
        <div className="h-44 animate-pulse rounded-xl bg-[hsl(var(--card))]/40" />
      </div>
    );
  }

  const totalCount = isPersonList ? people.length : items.length;
  const filteredCount = isPersonList ? filteredPeople.length : filteredItems.length;

  const handleRemoveSingleMedia = async (mediaItemId: number, title: string) => {
    setLocalItems((prev) => prev.filter((i) => i.media_item_id !== mediaItemId));
    await api.removeItemsFromList(listId, [mediaItemId]);
    await invalidateList();
    onNotify?.(`Removed "${title}" from list.`);
  };

  const handleRemoveSinglePerson = async (personRowId: number, name: string) => {
    setLocalPeople((prev) => prev.filter((p) => p.id !== personRowId));
    await api.removePeopleFromList(listId, [personRowId]);
    await invalidateList();
    onNotify?.(`Removed "${name}" from list.`);
  };

  const renderMediaCard = (item: CustomListItemView, idx: number, showRank: boolean) => {
    const media = mediaFromLibraryItem(item.media, {
      inWishlist:
        item.media.tmdb_id != null &&
        wishlistKeySet.has(`${item.media.media_type}:${item.media.tmdb_id}`),
    });

    return (
      <SortableMediaWrapper
        key={item.media_item_id}
        id={`item-${item.media_item_id}`}
        disabled={!canDragReorder}
        justDraggedRef={justDraggedRef}
        onRemove={
          selectionMode
            ? undefined
            : () => handleRemoveSingleMedia(item.media_item_id, item.media.title)
        }
      >
        <MediaCard
          media={media}
          downloadMatch={findDownloadForItem?.(item.media)}
          selectionMode={selectionMode}
          selected={selectedIds.has(item.media_item_id)}
          rankNumber={showRank ? idx + 1 : undefined}
          onToggleSelect={(shiftKey) =>
            handleToggleSelect(item.media_item_id, idx, Boolean(shiftKey))
          }
          onSelect={() => {
            if (selectionMode) return;
            onOpenTitle(item.media_item_id);
          }}
          onQuickPlay={onQuickPlay}
          onContextMenu={(e) => onContextMenu?.(e, item.media)}
        />
      </SortableMediaWrapper>
    );
  };

  const renderPersonCard = (person: CustomListPersonView, idx: number, showRank: boolean) => (
    <SortableMediaWrapper
      key={person.id}
      id={`item-${person.id}`}
      disabled={!canDragReorder}
      justDraggedRef={justDraggedRef}
      onRemove={
        selectionMode
          ? undefined
          : () => handleRemoveSinglePerson(person.id, person.name)
      }
    >
      <ArtistListCard
        person={person}
        selectionMode={selectionMode}
        selected={selectedIds.has(person.id)}
        rankNumber={showRank ? idx + 1 : undefined}
        onToggleSelect={(shiftKey) => handleToggleSelect(person.id, idx, shiftKey)}
        onOpen={() => onOpenPerson?.(person.name)}
      />
    </SortableMediaWrapper>
  );

  const renderNoteRow = (
    entry: CustomListItemView | CustomListPersonView,
    idx: number,
    showRank: boolean,
  ) => {
    const entryId = isPersonList
      ? (entry as CustomListPersonView).id
      : (entry as CustomListItemView).media_item_id;
    const entryTitle = isPersonList
      ? (entry as CustomListPersonView).name
      : (entry as CustomListItemView).media.title;
    const entrySub = isPersonList
      ? formatProfession((entry as CustomListPersonView).department)
      : (entry as CustomListItemView).media.year
        ? `(${(entry as CustomListItemView).media.year})`
        : null;
    const posterSrc = isPersonList
      ? (entry as CustomListPersonView).profile_url
      : localImageUrl((entry as CustomListItemView).media.poster_local_path);
    const effectiveTier = isPersonList
      ? entry.tier
      : (entry.tier ?? (entry as CustomListItemView).media.tier);
    const isEditingThis = editingNoteId === entryId;
    const selected = selectedIds.has(entryId);

    return (
      <SortableMediaWrapper
        key={entryId}
        id={`item-${entryId}`}
        disabled={!canDragReorder}
        justDraggedRef={justDraggedRef}
      >
        <div
          {...SELECTION_SURFACE_ATTRS}
          aria-selected={selectionMode ? selected : undefined}
          onClick={(e) => {
            if (selectionMode) handleToggleSelect(entryId, idx, e.shiftKey);
          }}
          className={cn(
            "flex flex-col gap-3 rounded-xl border bg-[hsl(var(--card))]/60 p-3.5 sm:flex-row sm:items-start transition-colors",
            selected ? SELECTION_CARD_RING : "border-[hsl(var(--border))]",
            selectionMode && "cursor-pointer",
          )}
        >
          {selectionMode && (
            <SelectionCheck checked={selected} className="self-start" />
          )}
          <div
            onClick={(e) => {
              if (selectionMode) return;
              e.stopPropagation();
              isPersonList ? onOpenPerson?.(entryTitle) : onOpenTitle(entryId);
            }}
            className="h-24 w-16 shrink-0 overflow-hidden rounded-md bg-[hsl(var(--muted))]/30 cursor-pointer"
          >
            {posterSrc && (
              <img
                src={posterSrc}
                alt=""
                className="h-full w-full object-cover"
              />
            )}
          </div>
          <div className="min-w-0 flex-1 space-y-2">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                {showRank && (
                  <span className="font-mono text-xs font-bold text-amber-400">
                    #{idx + 1}
                  </span>
                )}
                <button
                  type="button"
                  onClick={(e) => {
                    e.stopPropagation();
                    if (selectionMode) {
                      handleToggleSelect(entryId, idx, e.shiftKey);
                      return;
                    }
                    isPersonList
                      ? onOpenPerson?.(entryTitle)
                      : onOpenTitle(entryId);
                  }}
                  className="text-sm font-semibold text-[hsl(var(--foreground))] hover:text-emerald-300 cursor-pointer"
                >
                  {entryTitle}
                </button>
                {entrySub && (
                  <span className="text-xs text-[hsl(var(--muted-foreground))]">
                    {entrySub}
                  </span>
                )}
                {effectiveTier && (
                  <span className="inline-flex items-center gap-1 rounded-full border border-[hsl(var(--border))] px-2 py-0.5 text-[10px]">
                    <TierIcon tier={effectiveTier} className="h-3 w-3" />
                    {TIER_CONFIG[effectiveTier]?.label}
                  </span>
                )}
              </div>
              {!selectionMode && (
                <Button
                  size="sm"
                  variant="ghost"
                  className="h-7 text-xs"
                  onClick={(e) => {
                    e.stopPropagation();
                    setEditingNoteId(entryId);
                    setNoteDraft(entry.notes ?? "");
                  }}
                >
                  <MessageSquareText className="h-3.5 w-3.5" />
                  {entry.notes ? "Edit Note" : "Add Note"}
                </Button>
              )}
            </div>

            {isEditingThis ? (
              <div className="space-y-2">
                <textarea
                  value={noteDraft}
                  onChange={(e) => setNoteDraft(e.target.value)}
                  rows={2}
                  placeholder="Write a note about why this is on the list..."
                  className="w-full rounded-md border border-[hsl(var(--border))] bg-[hsl(var(--background))] px-3 py-2 text-xs text-[hsl(var(--foreground))]"
                  autoFocus
                />
                <div className="flex justify-end gap-1.5">
                  <Button
                    size="sm"
                    variant="ghost"
                    onClick={() => setEditingNoteId(null)}
                  >
                    Cancel
                  </Button>
                  <Button size="sm" onClick={() => handleSaveNote(entryId)}>
                    Save Note
                  </Button>
                </div>
              </div>
            ) : entry.notes ? (
              <p className="text-xs leading-relaxed text-[hsl(var(--muted-foreground))]">
                {entry.notes}
              </p>
            ) : (
              <p className="text-xs italic text-[hsl(var(--muted-foreground))]/50">
                No note yet.
              </p>
            )}
          </div>
        </div>
      </SortableMediaWrapper>
    );
  };

  return (
    <div className="space-y-6 pb-16">
      {/* Atmospheric Backdrop Header */}
      <div className="relative -mx-6 -mt-6 flex min-h-[300px] flex-col overflow-hidden px-6 pt-6 pb-8 sm:min-h-[340px]">
        {backdropSrc && (
          <>
            <img
              src={backdropSrc}
              alt=""
              aria-hidden
              className="pointer-events-none absolute inset-0 h-full w-full object-cover object-center opacity-75"
            />
            <div className="pointer-events-none absolute inset-0 bg-gradient-to-b from-[hsl(var(--background))]/0 via-[hsl(var(--background))]/30 to-[hsl(var(--background))]" />
          </>
        )}

        {/* Completion stats pinned to the top-right of the header. */}
        {!isPersonList && completionStats.total > 0 && (
          <div className="relative z-10 mb-6 flex justify-end">
              <div className="w-full max-w-xs space-y-1.5 rounded-xl border border-[hsl(var(--border))] bg-[hsl(var(--card))]/70 px-3.5 py-2.5 backdrop-blur-sm">
                <div className="flex items-baseline justify-between gap-3">
                  <p className="text-xs text-[hsl(var(--muted-foreground))]">
                    <strong className="font-semibold text-[hsl(var(--foreground))]">
                      {completionStats.completed}
                    </strong>{" "}
                    of{" "}
                    <strong className="font-semibold text-[hsl(var(--foreground))]">
                      {completionStats.total}
                    </strong>{" "}
                    {completionStats.total === 1 ? "title" : "titles"}{" "}
                    completed
                  </p>
                  <span className="shrink-0 text-sm font-semibold leading-none tabular-nums text-[hsl(var(--primary))]">
                    {completionStats.percent}%
                  </span>
                </div>
                <div
                  className="flex h-2 w-full overflow-hidden rounded-full bg-[hsl(var(--foreground))]/10"
                  role="img"
                  aria-label={`${completionStats.completed} of ${completionStats.total} titles completed`}
                >
                  {COMPLETION_SEGMENTS.map(({ key, label, bar }) => {
                    const count = completionStats[key];
                    if (count === 0) return null;
                    return (
                      <div
                        key={key}
                        className={cn(
                          "h-full transition-all duration-500",
                          bar,
                        )}
                        style={{
                          width: `${(count / completionStats.total) * 100}%`,
                        }}
                        title={`${count} ${label}`}
                      />
                    );
                  })}
                </div>
              </div>
          </div>
        )}

        <div className="relative z-10 mt-auto w-full space-y-3">
          {/* Title row: actions stay aligned with the title; the description
              and tags below never push them out of line. */}
          <div className="flex flex-wrap items-start justify-between gap-x-4 gap-y-2">
            <div className="flex min-h-8 flex-wrap items-center gap-2.5">
              <h1 className="text-2xl font-semibold tracking-tight text-[hsl(var(--foreground))]">
                {list.name}
              </h1>
              {isPersonList && (
                <span className="inline-flex items-center gap-1 rounded-full border border-sky-500/30 bg-sky-500/10 px-2.5 py-0.5 text-xs font-medium text-sky-300">
                  <Users className="h-3 w-3" />
                  Artists
                </span>
              )}
              {list.list_mode === "ranked" && (
                <span className="inline-flex items-center gap-1 rounded-full border border-amber-500/30 bg-amber-500/10 px-2.5 py-0.5 text-xs font-medium text-amber-300">
                  <ListOrdered className="h-3 w-3" />
                  Ranked
                </span>
              )}
              {isPersonList && (
                <span className="text-xs text-[hsl(var(--muted-foreground))]">
                  {totalCount} {totalCount === 1 ? "artist" : "artists"}
                </span>
              )}
            </div>

            <div className="flex flex-wrap items-center gap-2">
              <Button
                size="sm"
                onClick={() => {
                  setAddDefaultTier(null);
                  setAddTitlesOpen(true);
                }}
              >
                <Plus className="h-3.5 w-3.5" />
                {isPersonList ? "Add Artists" : "Add Titles"}
              </Button>
              {!isPersonList && (
                <Button
                  size="sm"
                  variant="outline"
                  onClick={() => setImportOpen(true)}
                >
                  <Upload className="h-3.5 w-3.5" />
                  Import from Letterboxd
                </Button>
              )}
              <Button size="sm" variant="outline" onClick={() => setEditOpen(true)}>
                <Edit3 className="h-3.5 w-3.5" />
                Edit
              </Button>
              <Button size="sm" variant="outline" onClick={handleDuplicate}>
                <Copy className="h-3.5 w-3.5" />
                Duplicate
              </Button>
              <Button
                size="sm"
                variant="outline"
                onClick={() => setExportOpen(true)}
              >
                <Download className="h-3.5 w-3.5" />
                Export
              </Button>
              <Button
                size="sm"
                variant="outline"
                onClick={() => setDeleteOpen(true)}
                className="text-red-400 hover:bg-red-500/10 hover:text-red-300"
              >
                <Trash2 className="h-3.5 w-3.5" />
              </Button>
            </div>
          </div>

          {(list.description || list.tags.length > 0) && (
            <div className="min-w-0 space-y-1.5">
              {list.description && (
                <p className="max-w-2xl text-sm text-[hsl(var(--muted-foreground))]">
                  {list.description}
                </p>
              )}
              <TagList
                tags={list.tags}
                onTagClick={onOpenTag}
                titleFor={(tag) => `Show lists tagged "${tag}"`}
              />
            </div>
          )}
        </div>
      </div>

      {/* Borderless Filters & Controls Bar */}
      <div className="flex flex-wrap items-center gap-2">
        <div className="relative min-w-[160px] flex-1 max-w-xs">
          <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-[hsl(var(--muted-foreground))]" />
          <Input
            value={search}
            onChange={(e) => updatePrefs({ search: e.target.value })}
            placeholder={
              isPersonList ? "Filter artists or notes..." : "Filter titles or notes..."
            }
            className="h-8 pl-8 text-xs"
          />
        </div>

        <div className="ml-auto flex flex-wrap items-center justify-end gap-1.5">
          {isPersonList ? (
            availableDepartments.length > 0 && (
              <Select
                size="sm"
                value={departmentFilter}
                onChange={(e) => updatePrefs({ departmentFilter: e.target.value })}
              >
                <option value="all">All Professions</option>
                {availableDepartments.map((d) => (
                  <option key={d} value={d}>
                    {d}
                  </option>
                ))}
              </Select>
            )
          ) : (
            <>
              <StatusFilterSelect
                value={statusFilter}
                onChange={(value) => updatePrefs({ statusFilter: value })}
                mediaType={mediaType}
              />

              <GenreMultiSelect
                selected={selectedGenres}
                onChange={(genres) => updatePrefs({ selectedGenres: genres })}
                options={availableGenreOptions}
                align="left"
              />
            </>
          )}

          <Select
            size="sm"
            align="right"
            value={sortBy}
            onChange={(e) => updatePrefs({ sortBy: e.target.value as ListSortBy })}
          >
            <option value="order">Custom Order</option>
            {isPersonList ? (
              <>
                <option value="title">Name (A-Z)</option>
                <option value="department">Profession</option>
              </>
            ) : (
              <>
                <option value="rating">TMDB Rating</option>
                <option value="release">Release Year</option>
                <option value="title">Title (A-Z)</option>
              </>
            )}
          </Select>

          <Tooltip
            content={sortOrder === "asc" ? "Sort Ascending" : "Sort Descending"}
            side="top"
          >
            <Button
              type="button"
              size="icon"
              variant="outline"
              className="h-8 w-8"
              onClick={() =>
                updatePrefs((p) => ({ ...p, sortOrder: p.sortOrder === "asc" ? "desc" : "asc" }))
              }
            >
              {sortOrder === "asc" ? (
                <ArrowUp className="h-3.5 w-3.5" />
              ) : (
                <ArrowDown className="h-3.5 w-3.5" />
              )}
            </Button>
          </Tooltip>

          <Select
            size="sm"
            align="right"
            value={groupBy}
            onChange={(e) => updatePrefs({ groupBy: e.target.value as ListGroupBy })}
          >
            <option value="none">Group: None</option>
            <option value="curator_tier">Group: Tier</option>
            {isPersonList ? (
              <option value="department">Group: Profession</option>
            ) : (
              <>
                <option value="media_type">Group: Type</option>
                <option value="status">Group: Status</option>
                <option value="decade">Group: Decade</option>
              </>
            )}
          </Select>

          <div className="flex items-center gap-0.5 rounded-lg border border-[hsl(var(--border))] bg-[hsl(var(--card))] p-0.5">
            <Tooltip content="Grid View" side="top">
              <button
                type="button"
                onClick={() => updatePrefs({ viewMode: "grid" })}
                className={cn(
                  "flex h-7 w-7 items-center justify-center rounded-md transition-colors cursor-pointer",
                  viewMode === "grid"
                    ? "bg-[hsl(var(--accent))] text-[hsl(var(--foreground))]"
                    : "text-[hsl(var(--muted-foreground))] hover:text-[hsl(var(--foreground))]",
                )}
              >
                <LayoutGrid className="h-3.5 w-3.5" />
              </button>
            </Tooltip>
            <Tooltip content="Notes View" side="top">
              <button
                type="button"
                onClick={() => updatePrefs({ viewMode: "notes" })}
                className={cn(
                  "flex h-7 w-7 items-center justify-center rounded-md transition-colors cursor-pointer",
                  viewMode === "notes"
                    ? "bg-[hsl(var(--accent))] text-[hsl(var(--foreground))]"
                    : "text-[hsl(var(--muted-foreground))] hover:text-[hsl(var(--foreground))]",
                )}
              >
                <FileText className="h-3.5 w-3.5" />
              </button>
            </Tooltip>
          </div>

          {list.list_mode === "standard" && !isTieredView && !hasActiveFilters && (
            <Tooltip
              content={reorderMode ? "Done Reordering" : "Reorder Items"}
              side="top"
            >
              <Button
                type="button"
                size="icon"
                variant={reorderMode ? "default" : "outline"}
                className="h-8 w-8"
                onClick={() => setReorderMode((v) => !v)}
              >
                <GripVertical className="h-3.5 w-3.5" />
              </Button>
            </Tooltip>
          )}

          <SelectionToggleButton
            selectionMode={selectionMode}
            label="Select items"
            side="top"
            onToggle={() => (selectionMode ? exitSelection() : enterSelection())}
          />

          {hasActiveFilters && (
            <Tooltip content="Reset Filters" side="top">
              <Button
                type="button"
                size="icon"
                variant="ghost"
                className="h-8 w-8"
                onClick={resetFilters}
              >
                <RotateCcw className="h-3.5 w-3.5" />
              </Button>
            </Tooltip>
          )}
        </div>
      </div>

      {/* Content */}
      {totalCount === 0 ? (
        <div className="flex flex-col items-center justify-center rounded-2xl border border-dashed border-[hsl(var(--border))] bg-[hsl(var(--card))]/25 py-16 text-center">
          <ListPlus className="mb-3 h-8 w-8 text-[hsl(var(--muted-foreground))]/60" />
          <p className="text-sm font-medium text-[hsl(var(--foreground))]">
            This list is empty
          </p>
          <p className="mt-1 text-xs text-[hsl(var(--muted-foreground))]">
            {isPersonList
              ? "Add directors, actors, or crew from TMDB."
              : "Add movies or TV shows from your library or TMDB Discover."}
          </p>
          <Button
            size="sm"
            className="mt-4"
            onClick={() => {
              setAddDefaultTier(null);
              setAddTitlesOpen(true);
            }}
          >
            <Plus className="h-3.5 w-3.5" />
            {isPersonList ? "Add Artists" : "Add Titles"}
          </Button>
        </div>
      ) : filteredCount === 0 ? (
        <div className="rounded-xl border border-[hsl(var(--border))] bg-[hsl(var(--card))]/30 py-12 text-center text-xs text-[hsl(var(--muted-foreground))]">
          No items match the current filters.
        </div>
      ) : (
        <DndContext
          sensors={sensors}
          collisionDetection={isTieredView ? pointerWithin : closestCorners}
          onDragStart={handleDragStart}
          onDragEnd={handleDragEnd}
          onDragCancel={handleDragCancel}
        >
          {isTieredView ? (
            <div className="space-y-6">
              {TIER_BUCKET_KEYS.map((bucketKey) => {
                const bucketPeople = isPersonList
                  ? filteredPeople.filter((p) => (p.tier ?? "unranked") === bucketKey)
                  : [];
                const bucketMedia = !isPersonList
                  ? filteredItems.filter(
                      (i) => (i.tier ?? i.media.tier ?? "unranked") === bucketKey,
                    )
                  : [];
                const bucketCount = isPersonList
                  ? bucketPeople.length
                  : bucketMedia.length;
                const label =
                  bucketKey === "unranked"
                    ? "Unranked"
                    : TIER_CONFIG[bucketKey].label;

                return (
                  <DroppableTierBucket
                    key={bucketKey}
                    id={`tier-${bucketKey}`}
                  >
                    <div className="mb-3 flex items-center justify-between gap-2 border-b border-[hsl(var(--border))]/60 pb-2">
                      <div className="flex items-center gap-2">
                        {bucketKey !== "unranked" && (
                          <TierIcon tier={bucketKey} className="h-4 w-4" />
                        )}
                        <h3 className="text-sm font-semibold text-[hsl(var(--foreground))]">
                          {label}
                        </h3>
                        <span className="rounded-full bg-[hsl(var(--card))] px-2 py-0.5 text-[11px] text-[hsl(var(--muted-foreground))]">
                          {bucketCount}
                        </span>
                      </div>
                      <Button
                        type="button"
                        size="sm"
                        variant="ghost"
                        className="h-7 text-xs"
                        onClick={() => {
                          setAddDefaultTier(
                            bucketKey === "unranked" ? null : bucketKey,
                          );
                          setAddTitlesOpen(true);
                        }}
                      >
                        <Plus className="h-3.5 w-3.5" />
                        Add to {label}
                      </Button>
                    </div>

                    <SortableContext
                      items={
                        isPersonList
                          ? bucketPeople.map((p) => `item-${p.id}`)
                          : bucketMedia.map((i) => `item-${i.media_item_id}`)
                      }
                      strategy={rectSortingStrategy}
                    >
                      {bucketCount === 0 ? (
                        <div className="rounded-xl border border-dashed border-[hsl(var(--border))]/60 py-6 text-center text-xs text-[hsl(var(--muted-foreground))]/70">
                          Drop items here to assign {label}
                        </div>
                      ) : viewMode === "notes" ? (
                        <div className="space-y-2.5">
                          {isPersonList
                            ? bucketPeople.map((p, idx) =>
                                renderNoteRow(p, idx, false),
                              )
                            : bucketMedia.map((item, idx) =>
                                renderNoteRow(item, idx, false),
                              )}
                        </div>
                      ) : (
                        <div className="grid grid-cols-2 gap-4 md:grid-cols-3 lg:grid-cols-4 xl:grid-cols-6">
                          {isPersonList
                            ? bucketPeople.map((p, idx) =>
                                renderPersonCard(p, idx, false),
                              )
                            : bucketMedia.map((item, idx) =>
                                renderMediaCard(item, idx, false),
                              )}
                        </div>
                      )}
                    </SortableContext>
                  </DroppableTierBucket>
                );
              })}
            </div>
          ) : isPersonList && groupedPeopleSections ? (
            <div className="space-y-6">
              {groupedPeopleSections.map(([groupTitle, groupPeople]) => (
                <div key={groupTitle} className="space-y-3">
                  <div className="flex items-center gap-2 border-b border-[hsl(var(--border))] pb-1.5">
                    <h3 className="text-sm font-semibold text-[hsl(var(--foreground))]">
                      {groupTitle}
                    </h3>
                    <span className="text-xs text-[hsl(var(--muted-foreground))]">
                      ({groupPeople.length})
                    </span>
                  </div>
                  {viewMode === "notes" ? (
                    <div className="space-y-2.5">
                      {groupPeople.map((p, idx) =>
                        renderNoteRow(p, idx, list.list_mode === "ranked"),
                      )}
                    </div>
                  ) : (
                    <div className="grid grid-cols-2 gap-4 md:grid-cols-3 lg:grid-cols-4 xl:grid-cols-6">
                      {groupPeople.map((p, idx) =>
                        renderPersonCard(p, idx, list.list_mode === "ranked"),
                      )}
                    </div>
                  )}
                </div>
              ))}
            </div>
          ) : !isPersonList && groupedMediaSections ? (
            <div className="space-y-6">
              {groupedMediaSections.map(([groupTitle, groupItems]) => (
                <div key={groupTitle} className="space-y-3">
                  <div className="flex items-center gap-2 border-b border-[hsl(var(--border))] pb-1.5">
                    <h3 className="text-sm font-semibold capitalize text-[hsl(var(--foreground))]">
                      {groupTitle.replace("_", " ")}
                    </h3>
                    <span className="text-xs text-[hsl(var(--muted-foreground))]">
                      ({groupItems.length})
                    </span>
                  </div>
                  {viewMode === "notes" ? (
                    <div className="space-y-2.5">
                      {groupItems.map((item, idx) =>
                        renderNoteRow(item, idx, list.list_mode === "ranked"),
                      )}
                    </div>
                  ) : (
                    <div className="grid grid-cols-2 gap-4 md:grid-cols-3 lg:grid-cols-4 xl:grid-cols-6">
                      {groupItems.map((item, idx) =>
                        renderMediaCard(item, idx, list.list_mode === "ranked"),
                      )}
                    </div>
                  )}
                </div>
              ))}
            </div>
          ) : (
            <SortableContext
              items={
                isPersonList
                  ? pagedPeople.map((p) => `item-${p.id}`)
                  : pagedItems.map((i) => `item-${i.media_item_id}`)
              }
              strategy={rectSortingStrategy}
            >
              {viewMode === "notes" ? (
                <div className="space-y-2.5">
                  {isPersonList
                    ? pagedPeople.map((p, idx) =>
                        renderNoteRow(p, pageStart + idx, list.list_mode === "ranked"),
                      )
                    : pagedItems.map((item, idx) =>
                        renderNoteRow(item, pageStart + idx, list.list_mode === "ranked"),
                      )}
                </div>
              ) : (
                <div className="grid grid-cols-2 gap-4 md:grid-cols-3 lg:grid-cols-4 xl:grid-cols-6">
                  {isPersonList
                    ? pagedPeople.map((p, idx) =>
                        renderPersonCard(p, pageStart + idx, list.list_mode === "ranked"),
                      )
                    : pagedItems.map((item, idx) =>
                        renderMediaCard(item, pageStart + idx, list.list_mode === "ranked"),
                      )}
                </div>
              )}
            </SortableContext>
          )}

          <DragOverlay dropAnimation={null} modifiers={[centerPosterOnCursor]}>
            {activeDragMedia ? (
              <div className="aspect-[2/3] w-36 overflow-hidden rounded-xl border border-white/20 bg-[hsl(var(--card))] shadow-2xl">
                {activeDragMedia.media.poster_local_path && (
                  <img
                    src={localImageUrl(activeDragMedia.media.poster_local_path) ?? undefined}
                    alt=""
                    className="h-full w-full object-cover"
                  />
                )}
              </div>
            ) : activeDragPerson ? (
              <div className="aspect-[2/3] w-36 overflow-hidden rounded-xl border border-white/20 bg-[hsl(var(--card))] shadow-2xl">
                {activeDragPerson.profile_url && (
                  <img
                    src={activeDragPerson.profile_url}
                    alt=""
                    className="h-full w-full object-cover"
                  />
                )}
              </div>
            ) : null}
          </DragOverlay>
        </DndContext>
      )}

      {isPaginated && pageItemCount > 0 && (
        <PaginationBar
          page={safePage}
          totalPages={totalPages}
          totalItems={pageItemCount}
          pageSize={LIST_PAGE_SIZE}
          onPageChange={setPage}
          className="mt-4"
        />
      )}

      {/* Floating Bulk Action Bar */}
      {selectionMode && (
        <BulkActionBar
          count={selectedIds.size}
          allSelected={allSelected(activeSelectionOrder)}
          canSelectAll={activeSelectionOrder.length > 0}
          onSelectAll={() => selectAll(activeSelectionOrder)}
          onClearSelection={clearSelection}
          onExit={exitSelection}
          busy={bulkBusy}
        >
          {!isPersonList && (
            <Tooltip content="Add to List" side="top">
              <Button
                type="button"
                size="icon"
                variant="outline"
                className="h-8 w-8"
                aria-label="Add to List"
                disabled={selectedIds.size === 0 || bulkBusy}
                onClick={() => setAddToOtherListOpen(true)}
              >
                <ListPlus className="h-3.5 w-3.5" />
              </Button>
            </Tooltip>
          )}

          {isTieredView &&
            TIERS.map((t) => (
              <Tooltip
                key={t}
                content={`Set tier: ${TIER_CONFIG[t].label}`}
                side="top"
              >
                <Button
                  type="button"
                  size="icon"
                  variant="outline"
                  className="h-8 w-8"
                  disabled={selectedIds.size === 0 || bulkBusy}
                  aria-label={`Set tier: ${TIER_CONFIG[t].label}`}
                  onClick={() => void handleBulkSetListTier(t)}
                >
                  <TierIcon tier={t} className="h-3.5 w-3.5" />
                </Button>
              </Tooltip>
            ))}
          {isTieredView && (
            <Tooltip content="Clear tier" side="top">
              <Button
                type="button"
                size="icon"
                variant="outline"
                className="h-8 w-8"
                aria-label="Clear tier"
                disabled={selectedIds.size === 0 || bulkBusy}
                onClick={() => void handleBulkSetListTier(null)}
              >
                <XCircle className="h-3.5 w-3.5" />
              </Button>
            </Tooltip>
          )}

          <Tooltip content="Remove from list" side="top">
            <Button
              type="button"
              size="icon"
              variant="destructive"
              className="h-8 w-8"
              aria-label="Remove from list"
              disabled={selectedIds.size === 0 || bulkBusy}
              onClick={() => void handleBulkRemove()}
            >
              <Trash2 className="h-3.5 w-3.5" />
            </Button>
          </Tooltip>
        </BulkActionBar>
      )}

      <CreateListDialog
        open={editOpen}
        onOpenChange={setEditOpen}
        onSubmit={handleUpdateList}
        isSubmitting={editBusy}
        initialValues={{
          name: list.name,
          description: list.description ?? "",
          tags: list.tags ?? [],
          listMode: list.list_mode,
          listType: list.list_type,
        }}
        title="Edit Custom List"
        submitLabel="Save Changes"
      />

      <DeleteConfirmDialog
        open={deleteOpen}
        busy={deleteBusy}
        title="Delete Custom List"
        description={`Delete "${list.name}"? This removes the list and its notes/rankings, but keeps all items in your library.`}
        deleteFilesLabel="Delete List"
        onOpenChange={setDeleteOpen}
        onDeleteFiles={handleConfirmDelete}
      />

      <Dialog
        open={exportOpen}
        onOpenChange={(open) => {
          if (!exportBusy) setExportOpen(open);
        }}
      >
        <DialogContent
          className="max-w-md"
          onClose={() => {
            if (!exportBusy) setExportOpen(false);
          }}
        >
          <DialogHeader>
            <DialogTitle>Export "{list.name}"</DialogTitle>
            <DialogDescription>
              Choose a format, then pick where to save the file.
            </DialogDescription>
          </DialogHeader>
          <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
            <button
              type="button"
              disabled={exportBusy !== null}
              onClick={() => void handleExport("json")}
              className="flex items-start gap-3 rounded-xl border border-[hsl(var(--border))] bg-[hsl(var(--background))]/60 p-3 text-left transition-colors hover:border-[hsl(var(--primary))]/50 hover:bg-[hsl(var(--accent))]/40 disabled:opacity-60 cursor-pointer"
            >
              <FileJson className="mt-0.5 h-4 w-4 shrink-0 text-amber-300" />
              <span className="min-w-0">
                <span className="block text-sm font-medium text-[hsl(var(--foreground))]">
                  {exportBusy === "json" ? "Opening save dialog..." : "JSON"}
                </span>
                <span className="mt-0.5 block text-[11px] text-[hsl(var(--muted-foreground))]">
                  Full list data, items, ranks, tiers and notes.
                </span>
              </span>
            </button>
            <button
              type="button"
              disabled={exportBusy !== null}
              onClick={() => void handleExport("csv")}
              className="flex items-start gap-3 rounded-xl border border-[hsl(var(--border))] bg-[hsl(var(--background))]/60 p-3 text-left transition-colors hover:border-[hsl(var(--primary))]/50 hover:bg-[hsl(var(--accent))]/40 disabled:opacity-60 cursor-pointer"
            >
              <FileSpreadsheet className="mt-0.5 h-4 w-4 shrink-0 text-emerald-300" />
              <span className="min-w-0">
                <span className="block text-sm font-medium text-[hsl(var(--foreground))]">
                  {exportBusy === "csv" ? "Opening save dialog..." : "CSV"}
                </span>
                <span className="mt-0.5 block text-[11px] text-[hsl(var(--muted-foreground))]">
                  Spreadsheet-friendly rows for Excel or Sheets.
                </span>
              </span>
            </button>
          </div>
        </DialogContent>
      </Dialog>

      {!isPersonList && (
        <Dialog open={importOpen} onOpenChange={setImportOpen}>
          <DialogContent
            className="max-h-[85vh] max-w-3xl overflow-y-auto"
            onClose={() => setImportOpen(false)}
          >
            <DialogHeader>
              <DialogTitle>
                Import from Letterboxd into "{list.name}"
              </DialogTitle>
              <DialogDescription>
                Pick a Letterboxd export, choose its lists, and add them to
                this list.
              </DialogDescription>
            </DialogHeader>
            <LetterboxdImportPlan
              targetList={{
                id: list.id,
                name: list.name,
                listMode: list.list_mode,
              }}
            />
          </DialogContent>
        </Dialog>
      )}

      <AddTitlesToListDialog
        open={addTitlesOpen}
        onOpenChange={setAddTitlesOpen}
        listId={listId}
        listName={list.name}
        listType={list.list_type}
        existingMediaIds={existingMediaIds}
        existingTmdbKeys={existingTmdbKeys}
        existingPersonNames={existingPersonNames}
        defaultTier={addDefaultTier}
        onAdded={(count) =>
          onNotify?.(
            `Added ${count} ${isPersonList ? "artist" : "title"}${count === 1 ? "" : "s"} to "${list.name}".`,
          )
        }
      />

      {!isPersonList && (
        <AddToListDialog
          open={addToOtherListOpen}
          onOpenChange={setAddToOtherListOpen}
          items={selectedBatchInputs}
          onOpenList={onOpenList}
          onChanged={(msg) => msg && onNotify?.(msg)}
        />
      )}
    </div>
  );
}
