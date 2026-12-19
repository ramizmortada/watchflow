import { useMemo, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { ArrowUpDown, Clapperboard, Search, User, X } from "lucide-react";
import { api, localImageUrl } from "@/lib/api";
import type { MediaItem } from "@/types";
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

interface DirectorSummary {
  name: string;
  items: MediaItem[];
}

export function DirectorsView({
  items,
  mediaType = "all",
  onOpenDirector,
}: DirectorsViewProps) {
  const [search, setSearch] = useState("");
  const [sortBy, setSortBy] = useState<DirectorSort>("count_desc");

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
      list.push({ name, items: sortedItems });
    }
    return list;
  }, [items, mediaType]);

  const directorNames = useMemo(() => directors.map((d) => d.name), [directors]);

  const { data: avatars = {} } = useQuery({
    queryKey: ["director-avatars", directorNames],
    queryFn: () => api.getDirectorAvatars(directorNames),
    enabled: directorNames.length > 0,
    staleTime: 30 * 60 * 1000,
  });

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    const base = q
      ? directors.filter(
          (d) =>
            d.name.toLowerCase().includes(q) ||
            d.items.some((i) => i.title.toLowerCase().includes(q)),
        )
      : directors;

    return [...base].sort((a, b) => {
      if (sortBy === "name_asc") return a.name.localeCompare(b.name);
      return b.items.length - a.items.length || a.name.localeCompare(b.name);
    });
  }, [directors, search, sortBy]);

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
        <div className="grid grid-cols-2 gap-4 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-5 xl:grid-cols-6">
          {filtered.map((dir) => {
            const avatarSrc = localImageUrl(avatars[dir.name] ?? null);
            const topTitle = dir.items[0]?.title;
            return (
              <button
                key={dir.name}
                type="button"
                onClick={() => onOpenDirector(dir.name)}
                className="group flex flex-col overflow-hidden rounded-xl border border-[hsl(var(--border))] bg-[hsl(var(--card))] text-left transition-colors hover:border-white/25 cursor-pointer"
              >
                <div className="relative aspect-[2/3] w-full overflow-hidden bg-zinc-900">
                  {avatarSrc ? (
                    <img
                      src={avatarSrc}
                      alt={dir.name}
                      className="h-full w-full object-cover transition-transform duration-300 group-hover:scale-105"
                      loading="lazy"
                    />
                  ) : (
                    <div className="flex h-full w-full items-center justify-center text-zinc-600">
                      <User className="h-12 w-12" strokeWidth={1.25} />
                    </div>
                  )}

                  <div className="pointer-events-none absolute inset-x-0 bottom-0 h-16 bg-gradient-to-t from-black/85 via-black/40 to-transparent" />
                  <div className="absolute bottom-2 left-2.5 right-2.5 flex items-center justify-between text-[11px] font-medium text-white">
                    <span className="rounded bg-black/60 px-1.5 py-0.5 font-mono text-[10px] backdrop-blur-sm tabular-nums">
                      {dir.items.length} {dir.items.length === 1 ? "title" : "titles"}
                    </span>
                  </div>
                </div>

                <div className="space-y-0.5 p-3">
                  <div
                    className="truncate text-sm font-medium text-[hsl(var(--foreground))]"
                    title={dir.name}
                  >
                    {dir.name}
                  </div>
                  {topTitle && (
                    <div
                      className="truncate text-[11px] text-[hsl(var(--muted-foreground))]"
                      title={topTitle}
                    >
                      {topTitle}
                    </div>
                  )}
                </div>
              </button>
            );
          })}
        </div>
      )}
    </div>
  );
}
