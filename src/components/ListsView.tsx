import { useEffect, useMemo, useRef, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import {
  ChevronDown,
  Film,
  List as ListIcon,
  Plus,
  Search,
  Upload,
  Users,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { CreateListDialog } from "@/components/CreateListDialog";
import { DeleteConfirmDialog } from "@/components/DeleteConfirmDialog";
import { ListSummaryCard } from "@/components/ListSummaryCard";
import { ManageTagsDialog } from "@/components/ManageTagsDialog";
import { TagFilter } from "@/components/ui/tag-filter";
import { api } from "@/lib/api";
import { rankByQuery } from "@/lib/fuzzy";
import {
  collectTagOptions,
  matchesTagFilter,
  removeTag,
  renameTagInList,
  toggleTagFilter,
} from "@/lib/tags";
import type { CustomListSummary, ListMode, ListType } from "@/types";
import { cn } from "@/lib/utils";

interface ListsViewProps {
  onOpenList: (listId: number) => void;
  onOpenImportIntoList?: () => void;
  onNotify?: (msg: string) => void;
  /** Controlled tag filter so list-detail tag clicks can navigate here filtered. */
  selectedTags: string[];
  onSelectedTagsChange: (tags: string[]) => void;
}

type ListsFilter = "all" | "media" | "person" | "ranked";

export function ListsView({
  onOpenList,
  onOpenImportIntoList,
  onNotify,
  selectedTags,
  onSelectedTagsChange,
}: ListsViewProps) {
  const queryClient = useQueryClient();
  const [search, setSearch] = useState("");
  const [filter, setFilter] = useState<ListsFilter>("all");
  const [menuOpen, setMenuOpen] = useState(false);
  const menuRef = useRef<HTMLDivElement>(null);
  const [createOpen, setCreateOpen] = useState(false);
  const [createType, setCreateType] = useState<ListType>("media");
  const [creating, setCreating] = useState(false);
  const [deleteTarget, setDeleteTarget] = useState<CustomListSummary | null>(null);
  const [deleting, setDeleting] = useState(false);
  const [manageTagsOpen, setManageTagsOpen] = useState(false);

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
    if (!search.trim()) return base;
    return rankByQuery(base, search, (l) => ({
      title: l.name,
      notes: [...(l.description ? [l.description] : []), ...(l.tags ?? [])],
    })).map((r) => r.item);
  }, [lists, search, filter, selectedTags]);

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

        <div className="flex shrink-0 items-center gap-1 rounded-lg border border-[hsl(var(--border))] bg-[hsl(var(--card))]/50 p-1">
          {(
            [
              { id: "all", label: "All" },
              { id: "media", label: "Titles" },
              { id: "person", label: "Artists" },
              { id: "ranked", label: "Ranked" },
            ] as const
          ).map((f) => (
            <button
              key={f.id}
              type="button"
              onClick={() => setFilter(f.id)}
              className={cn(
                "rounded-md px-2.5 py-1 text-xs font-medium transition-colors cursor-pointer",
                filter === f.id
                  ? "bg-[hsl(var(--accent))] text-[hsl(var(--foreground))]"
                  : "text-[hsl(var(--muted-foreground))] hover:text-[hsl(var(--foreground))]",
              )}
            >
              {f.label}
            </button>
          ))}
        </div>

        <TagFilter
          selected={selectedTags}
          onChange={onSelectedTagsChange}
          options={tagOptions}
          align="left"
          onManage={() => setManageTagsOpen(true)}
        />

        <div className="ml-auto flex shrink-0 flex-wrap items-center gap-2">
          {onOpenImportIntoList && (
            <Button variant="outline" size="sm" onClick={onOpenImportIntoList}>
              <Upload className="h-3.5 w-3.5" />
              Import to List
            </Button>
          )}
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
          {filtered.map((list) => (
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
            />
          ))}
        </div>
      )}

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
