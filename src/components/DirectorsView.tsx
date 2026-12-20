import { useEffect, useMemo, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import {
  ArrowUpDown,
  ChevronLeft,
  ChevronRight,
  Clapperboard,
  HardDrive,
  Layers,
  Search,
  User,
  X,
} from "lucide-react";
import { api, localImageUrl } from "@/lib/api";
import type { MediaItem } from "@/types";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Select } from "@/components/ui/select";
import { Tooltip } from "@/components/ui/tooltip";
import { cn } from "@/lib/utils";

interface DirectorsViewProps {
  items: MediaItem[];
  mediaType?: "all" | "movie" | "tv";
  onOpenDirector: (director: string) => void;
}

type DirectorSort = "count_desc" | "name_asc";
type DirectorStorageFilter = "all" | "on_disk";

interface DirectorSummary {
  name: string;
  items: MediaItem[];
  onDiskCount: number;
}

export function DirectorsView({
  items,
  mediaType = "all",
  onOpenDirector,
}: DirectorsViewProps) {
  const [search, setSearch] = useState("");
  const [sortBy, setSortBy] = useState<DirectorSort>("count_desc");
  const [storageFilter, setStorageFilter] = useState<DirectorStorageFilter>("all");
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(48);

  const directors = useMemo(() => {
    const map = new Map<string, MediaItem[]>();
    for (const item of items) {
      if (mediaType !== "all" && item.media_type !== mediaType) continue;
      if (!item.director) continue;
      const names = item.director
        .split(",")
        .map((s) => s.trim())
        .filter(Boolean);
      for (const name of names) {
        const list = map.get(name);
        if (list) list.push(item);
        else map.set(name, [item]);
      }
    }

    const list: DirectorSummary[] = [];
    for (const [name, dirItems] of map.entries()) {
      const sortedItems = [...dirItems].sort(
        (a, b) => (b.year ?? 0) - (a.year ?? 0) || a.title.localeCompare(b.title),
      );
      const onDiskCount = sortedItems.filter((i) => i.file_count > 0).length;
      list.push({ name, items: sortedItems, onDiskCount });
    }
    return list;
  }, [items, mediaType]);

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    const base = directors.filter((d) => {
      if (storageFilter === "on_disk" && d.onDiskCount === 0) return false;
      if (
        q &&
        !d.name.toLowerCase().includes(q) &&
        !d.items.some((i) => i.title.toLowerCase().includes(q))
      ) {
        return false;
      }
      return true;
    });

    return [...base].sort((a, b) => {
      if (sortBy === "name_asc") return a.name.localeCompare(b.name);
      return b.items.length - a.items.length || a.name.localeCompare(b.name);
    });
  }, [directors, search, sortBy, storageFilter]);

  useEffect(() => {
    setPage(1);
  }, [search, sortBy, storageFilter, mediaType]);

  const totalPages = Math.max(1, Math.ceil(filtered.length / pageSize));
  const safePage = Math.min(page, totalPages);
  const paginatedDirectors = useMemo(() => {
    const start = (safePage - 1) * pageSize;
    return filtered.slice(start, start + pageSize);
  }, [filtered, safePage, pageSize]);

  const pageDirectorNames = useMemo(
    () => paginatedDirectors.map((d) => d.name),
    [paginatedDirectors],
  );

  const { data: avatars = {} } = useQuery({
    queryKey: ["director-avatars", pageDirectorNames],
    queryFn: () => api.getDirectorAvatars(pageDirectorNames),
    enabled: pageDirectorNames.length > 0,
    staleTime: 30 * 60 * 1000,
  });

  return (
    <div className="space-y-5 pb-12">
      {/* Sticky Toolbar */}
      <div className="sticky -top-6 z-30 -mx-6 -mt-6 flex flex-wrap items-center justify-between gap-3 border-b border-[hsl(var(--border))] bg-[hsl(var(--background))]/95 px-6 py-3 backdrop-blur-md">
        <div className="flex flex-wrap items-center gap-2">
          <div className="relative w-56">
            <Search className="pointer-events-none absolute left-2.5 top-2 h-4 w-4 text-[hsl(var(--muted-foreground))]" />
            <Input
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Filter directors"
              className={cn("h-8 text-xs", search ? "pl-8 pr-7" : "pl-8")}
            />
            {search && (
              <Tooltip content="Clear search" side="bottom" className="absolute right-1.5 top-1.5">
                <button
                  type="button"
                  onClick={() => setSearch("")}
                  className="rounded p-0.5 text-[hsl(var(--muted-foreground))] hover:bg-[hsl(var(--accent))] hover:text-[hsl(var(--foreground))] cursor-pointer"
                >
                  <X className="h-3.5 w-3.5" />
                </button>
              </Tooltip>
            )}
          </div>

          <Select
            size="sm"
            value={storageFilter}
            onChange={(e) => setStorageFilter(e.target.value as DirectorStorageFilter)}
            className="w-36"
            icons={{
              all: <Layers className="h-3.5 w-3.5 text-[hsl(var(--muted-foreground))]" />,
              on_disk: <HardDrive className="h-3.5 w-3.5 text-emerald-400" />,
            }}
          >
            <option value="all">All Storage</option>
            <option value="on_disk">On Disk</option>
          </Select>

          <Select
            size="sm"
            value={sortBy}
            onChange={(e) => setSortBy(e.target.value as DirectorSort)}
            className="w-44"
            icons={{
              count_desc: <ArrowUpDown className="h-3.5 w-3.5 text-[hsl(var(--muted-foreground))]" />,
              name_asc: <ArrowUpDown className="h-3.5 w-3.5 text-[hsl(var(--muted-foreground))]" />,
            }}
          >
            <option value="count_desc">Sort: Most Titles</option>
            <option value="name_asc">Sort: Name (A–Z)</option>
          </Select>
        </div>

        <span className="font-mono text-xs text-[hsl(var(--muted-foreground))] tabular-nums">
          {filtered.length} {filtered.length === 1 ? "director" : "directors"}
        </span>
      </div>

      {filtered.length === 0 ? (
        <div className="rounded-2xl border border-dashed border-[hsl(var(--border))] bg-[hsl(var(--card))] p-10 text-center space-y-2">
          <Clapperboard className="mx-auto h-8 w-8 text-[hsl(var(--muted-foreground))]" />
          <p className="text-sm text-[hsl(var(--muted-foreground))]">
            {directors.length === 0
              ? "No directors found in your library yet."
              : "No directors match your filter."}
          </p>
        </div>
      ) : (
        <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-5 xl:grid-cols-6 2xl:grid-cols-7">
          {paginatedDirectors.map((dir) => {
            const avatarSrc = localImageUrl(avatars[dir.name] ?? null);
            return (
              <button
                key={dir.name}
                type="button"
                onClick={() => onOpenDirector(dir.name)}
                className="group flex items-center gap-3 rounded-xl border border-[hsl(var(--border))] bg-[hsl(var(--card))] p-2.5 text-left transition-colors hover:border-white/25 hover:bg-[hsl(var(--accent))]/40 cursor-pointer"
              >
                <div className="h-11 w-11 shrink-0 overflow-hidden rounded-full border border-[hsl(var(--border))] bg-zinc-900">
                  {avatarSrc ? (
                    <img
                      src={avatarSrc}
                      alt={dir.name}
                      className="h-full w-full object-cover transition-transform duration-300 group-hover:scale-105"
                      loading="lazy"
                    />
                  ) : (
                    <div className="flex h-full w-full items-center justify-center text-zinc-500">
                      <User className="h-5 w-5" strokeWidth={1.5} />
                    </div>
                  )}
                </div>

                <div className="min-w-0 flex-1 space-y-0.5">
                  <div
                    className="truncate text-sm font-medium text-[hsl(var(--foreground))]"
                    title={dir.name}
                  >
                    {dir.name}
                  </div>
                  <div className="text-xs text-[hsl(var(--muted-foreground))] tabular-nums">
                    {dir.items.length} {dir.items.length === 1 ? "title" : "titles"}
                  </div>
                </div>
              </button>
            );
          })}
        </div>
      )}

      {filtered.length > 0 && (totalPages > 1 || filtered.length > 24) && (
        <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-[hsl(var(--border))] bg-[hsl(var(--card))] px-4 py-2.5 text-xs text-[hsl(var(--muted-foreground))]">
          <span>
            Showing {(safePage - 1) * pageSize + 1}–
            {Math.min(safePage * pageSize, filtered.length)} of {filtered.length}
          </span>

          <div className="flex items-center gap-2">
            <Select
              size="sm"
              value={String(pageSize)}
              onChange={(e) => {
                setPageSize(Number(e.target.value) || 48);
                setPage(1);
              }}
              className="w-24"
            >
              <option value="24">24 / page</option>
              <option value="48">48 / page</option>
              <option value="96">96 / page</option>
            </Select>

            <Button
              variant="secondary"
              size="sm"
              disabled={safePage <= 1}
              onClick={() => setPage((p) => Math.max(1, p - 1))}
              className="gap-1 px-2.5"
            >
              <ChevronLeft className="h-3.5 w-3.5" />
              Prev
            </Button>

            <span className="px-1.5 font-medium text-[hsl(var(--foreground))]">
              Page {safePage} of {totalPages}
            </span>

            <Button
              variant="secondary"
              size="sm"
              disabled={safePage >= totalPages}
              onClick={() => setPage((p) => Math.min(totalPages, p + 1))}
              className="gap-1 px-2.5"
            >
              Next
              <ChevronRight className="h-3.5 w-3.5" />
            </Button>
          </div>
        </div>
      )}
    </div>
  );
}
