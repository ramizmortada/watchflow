import { useEffect, useMemo, useRef, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import {
  ChevronDown,
  Copy,
  Film,
  List as ListIcon,
  ListOrdered,
  Plus,
  Search,
  Trash2,
  Upload,
  Users,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { CreateListDialog } from "@/components/CreateListDialog";
import { DeleteConfirmDialog } from "@/components/DeleteConfirmDialog";
import { api, localImageUrl } from "@/lib/api";
import type { CustomListSummary, ListMode, ListType } from "@/types";
import { cn } from "@/lib/utils";

interface ListsViewProps {
  onOpenList: (listId: number) => void;
  onOpenImportIntoList?: () => void;
  onNotify?: (msg: string) => void;
}

type ListsFilter = "all" | "media" | "person" | "ranked";

export function ListsView({
  onOpenList,
  onOpenImportIntoList,
  onNotify,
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

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    return lists.filter((l) => {
      if (filter === "media" && l.list_type !== "media") return false;
      if (filter === "person" && l.list_type !== "person") return false;
      if (filter === "ranked" && l.list_mode !== "ranked") return false;
      if (!q) return true;
      return (
        l.name.toLowerCase().includes(q) ||
        (l.description ?? "").toLowerCase().includes(q)
      );
    });
  }, [lists, search, filter]);

  const handleCreate = async (params: {
    name: string;
    description: string;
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

  const resolvePosterSrc = (raw: string | null) => {
    if (!raw) return undefined;
    if (raw.startsWith("http://") || raw.startsWith("https://")) return raw;
    return localImageUrl(raw) ?? undefined;
  };

  return (
    <div className="space-y-6">
      {/* Header */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-xl font-semibold tracking-tight text-[hsl(var(--foreground))]">
            Lists
          </h1>
          <p className="text-xs text-[hsl(var(--muted-foreground))]">
            Curate custom Titles &amp; Artists lists, with optional rankings and tier groupings.
          </p>
        </div>

        <div className="flex items-center gap-2">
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

      {/* Filter bar */}
      <div className="flex flex-wrap items-center gap-3">
        <div className="relative min-w-[220px] flex-1 max-w-sm">
          <Search className="pointer-events-none absolute left-3 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-[hsl(var(--muted-foreground))]" />
          <Input
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Filter lists..."
            className="pl-8"
          />
        </div>

        <div className="flex items-center gap-1 rounded-lg border border-[hsl(var(--border))] bg-[hsl(var(--card))]/50 p-1">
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
          {filtered.map((list) => {
            const isPerson = list.list_type === "person";
            return (
              <div
                key={list.id}
                onClick={() => onOpenList(list.id)}
                role="button"
                tabIndex={0}
                onKeyDown={(e) => {
                  if (e.key === "Enter" || e.key === " ") {
                    e.preventDefault();
                    onOpenList(list.id);
                  }
                }}
                className="group relative flex flex-col overflow-hidden rounded-xl border border-[hsl(var(--border))] bg-[hsl(var(--card))]/60 transition-all hover:border-emerald-500/40 hover:bg-[hsl(var(--card))] cursor-pointer"
              >
                {/* 4-poster collage */}
                <div className="relative grid h-36 grid-cols-4 gap-0.5 bg-[hsl(var(--background))]/70 overflow-hidden">
                  {[0, 1, 2, 3].map((slot) => {
                    const src = resolvePosterSrc(list.preview_posters[slot] ?? null);
                    return (
                      <div
                        key={slot}
                        className="relative h-full w-full overflow-hidden bg-[hsl(var(--muted))]/25"
                      >
                        {src ? (
                          <img
                            src={src}
                            alt=""
                            className="h-full w-full object-cover transition-transform duration-300 group-hover:scale-105"
                            loading="lazy"
                          />
                        ) : (
                          <div className="flex h-full w-full items-center justify-center text-[hsl(var(--muted-foreground))]/20">
                            {isPerson ? (
                              <Users className="h-4 w-4" />
                            ) : (
                              <Film className="h-4 w-4" />
                            )}
                          </div>
                        )}
                      </div>
                    );
                  })}
                  <div className="pointer-events-none absolute inset-x-0 bottom-0 h-10 bg-gradient-to-t from-[hsl(var(--card))] to-transparent" />
                </div>

                {/* Body */}
                <div className="flex flex-1 flex-col justify-between gap-2 p-3.5">
                  <div>
                    <div className="flex items-start justify-between gap-2">
                      <h3 className="line-clamp-1 text-sm font-semibold text-[hsl(var(--foreground))] group-hover:text-emerald-300 transition-colors">
                        {list.name}
                      </h3>
                      <div className="flex shrink-0 items-center gap-1">
                        {isPerson && (
                          <span className="inline-flex items-center gap-1 rounded-full border border-sky-500/30 bg-sky-500/10 px-2 py-0.5 text-[10px] font-medium text-sky-300">
                            <Users className="h-2.5 w-2.5" />
                            Artists
                          </span>
                        )}
                        {list.list_mode === "ranked" && (
                          <span className="inline-flex items-center gap-1 rounded-full border border-amber-500/30 bg-amber-500/10 px-2 py-0.5 text-[10px] font-medium text-amber-300">
                            <ListOrdered className="h-2.5 w-2.5" />
                            Ranked
                          </span>
                        )}
                      </div>
                    </div>
                    {list.description && (
                      <p className="mt-1 line-clamp-2 text-xs text-[hsl(var(--muted-foreground))]">
                        {list.description}
                      </p>
                    )}
                  </div>

                  <div className="flex items-center justify-between pt-1 text-[11px] text-[hsl(var(--muted-foreground))]">
                    <span>
                      {list.item_count}{" "}
                      {isPerson
                        ? list.item_count === 1
                          ? "artist"
                          : "artists"
                        : list.item_count === 1
                          ? "title"
                          : "titles"}
                    </span>
                    <div className="flex items-center gap-1 opacity-0 transition-opacity group-hover:opacity-100">
                      <button
                        type="button"
                        title="Duplicate list"
                        onClick={(e) => handleDuplicate(e, list)}
                        className="rounded p-1 hover:bg-[hsl(var(--accent))] hover:text-[hsl(var(--foreground))] cursor-pointer"
                      >
                        <Copy className="h-3.5 w-3.5" />
                      </button>
                      <button
                        type="button"
                        title="Delete list"
                        onClick={(e) => {
                          e.stopPropagation();
                          setDeleteTarget(list);
                        }}
                        className="rounded p-1 hover:bg-red-500/15 hover:text-red-400 cursor-pointer"
                      >
                        <Trash2 className="h-3.5 w-3.5" />
                      </button>
                    </div>
                  </div>
                </div>
              </div>
            );
          })}
        </div>
      )}

      <CreateListDialog
        open={createOpen}
        onOpenChange={setCreateOpen}
        listType={createType}
        onSubmit={handleCreate}
        isSubmitting={creating}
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
