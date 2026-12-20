import { useEffect, useMemo, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import {
  ArrowUpDown,
  ChevronLeft,
  ChevronRight,
  Search,
  User,
  X,
} from "lucide-react";
import { api, localImageUrl } from "@/lib/api";
import type { MediaItem, TorrentItem } from "@/types";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Select } from "@/components/ui/select";
import {
  StorageFilterSelect,
  type StorageFilter,
} from "@/components/ui/storage-filter-select";
import { Tooltip } from "@/components/ui/tooltip";
import { cn } from "@/lib/utils";

interface DirectorsViewProps {
  items: MediaItem[];
  mediaType?: "all" | "movie" | "tv";
  onOpenDirector: (director: string) => void;
}

type DirectorSort = "count_desc" | "name_asc" | "name_desc";

interface DirectorSummary {
  name: string;
  items: MediaItem[];
  /** Number of this director's titles matching each availability filter. */
  counts: Record<StorageFilter, number>;
}

/** Subtitle shown under a director's name for the active availability filter. */
function countLabel(count: number, filter: StorageFilter): string {
  const n = `${count}`;
  switch (filter) {
    case "on_disk":
      return `${n} on disk`;
    case "not_on_disk":
      return `${n} not on disk`;
    case "downloads":
      return `${n} in downloads`;
    case "wishlist":
      return `${n} notifying`;
    default:
      return `${n} ${count === 1 ? "title" : "titles"}`;
  }
}

export function DirectorsView({
  items,
  mediaType = "all",
  onOpenDirector,
}: DirectorsViewProps) {
  const [search, setSearch] = useState("");
  const [sortBy, setSortBy] = useState<DirectorSort>("count_desc");
  const [storageFilter, setStorageFilter] = useState<StorageFilter>("all");
  const [page, setPage] = useState(1);
  const pageSize = 48;

  const { data: qbtTorrents = [] } = useQuery({
    queryKey: ["qbt-torrents"],
    queryFn: api.qbtListTorrents,
    retry: false,
  });

  const { data: wishlistItems = [] } = useQuery({
    queryKey: ["want-to-download"],
    queryFn: api.listWantToDownload,
    retry: false,
  });

  const wishlistKeySet = useMemo(() => {
    const s = new Set<string>();
    for (const w of wishlistItems) {
      s.add(`${w.media_type}:${w.tmdb_id}`);
    }
    return s;
  }, [wishlistItems]);

  const directors = useMemo(() => {
    const findInDownloads = (item: MediaItem): TorrentItem | undefined =>
      qbtTorrents.find(
        (t) =>
          t.is_media &&
          ((t.media_item_id != null && t.media_item_id === item.id) ||
            (item.tmdb_id != null &&
              t.tmdb_id === item.tmdb_id &&
              t.media_type === item.media_type)),
      );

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
      const counts: Record<StorageFilter, number> = {
        all: 0,
        on_disk: 0,
        not_on_disk: 0,
        downloads: 0,
        wishlist: 0,
      };
      for (const item of sortedItems) {
        counts.all += 1;
        if (item.file_count > 0) counts.on_disk += 1;
        else counts.not_on_disk += 1;
        if (findInDownloads(item)) counts.downloads += 1;
        if (
          item.tmdb_id != null &&
          wishlistKeySet.has(`${item.media_type}:${item.tmdb_id}`)
        ) {
          counts.wishlist += 1;
        }
      }
      list.push({ name, items: sortedItems, counts });
    }
    return list;
  }, [items, mediaType, qbtTorrents, wishlistKeySet]);

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    const base = directors.filter((d) => {
      if (d.counts[storageFilter] === 0) return false;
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
      if (sortBy === "name_desc") return b.name.localeCompare(a.name);
      return (
        b.counts[storageFilter] - a.counts[storageFilter] ||
        a.name.localeCompare(b.name)
      );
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

  const [debouncedSearch, setDebouncedSearch] = useState("");
  useEffect(() => {
    const trimmed = search.trim();
    if (trimmed.length < 2) {
      setDebouncedSearch("");
      return;
    }
    const timer = setTimeout(() => setDebouncedSearch(trimmed), 300);
    return () => clearTimeout(timer);
  }, [search]);

  const { data: tmdbPeople = [], isFetching: searchingPeople } = useQuery({
    queryKey: ["tmdb-people-search", debouncedSearch],
    queryFn: () => api.searchTmdbPeople(debouncedSearch),
    enabled: debouncedSearch.length >= 2,
    staleTime: 10 * 60 * 1000,
  });

  const libraryDirectorNameSet = useMemo(
    () => new Set(directors.map((d) => d.name.toLowerCase())),
    [directors],
  );
  const externalPeople = useMemo(
    () => tmdbPeople.filter((p) => !libraryDirectorNameSet.has(p.name.toLowerCase())),
    [tmdbPeople, libraryDirectorNameSet],
  );

  return (
    <div className="flex min-h-full flex-col gap-5">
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

          <StorageFilterSelect
            value={storageFilter}
            onChange={setStorageFilter}
          />

          <Select
            size="sm"
            value={sortBy}
            onChange={(e) => setSortBy(e.target.value as DirectorSort)}
            className="w-44"
            icons={{
              count_desc: <ArrowUpDown className="h-3.5 w-3.5 text-[hsl(var(--muted-foreground))]" />,
              name_asc: <ArrowUpDown className="h-3.5 w-3.5 text-[hsl(var(--muted-foreground))]" />,
              name_desc: <ArrowUpDown className="h-3.5 w-3.5 text-[hsl(var(--muted-foreground))]" />,
            }}
          >
            <option value="count_desc">Sort: Most Titles</option>
            <option value="name_asc">Sort: Name (A–Z)</option>
            <option value="name_desc">Sort: Name (Z–A)</option>
          </Select>
        </div>

        <span className="font-mono text-xs text-[hsl(var(--muted-foreground))] tabular-nums">
          {filtered.length} {filtered.length === 1 ? "director" : "directors"}
        </span>
      </div>

      {filtered.length === 0 ? (
        <div className="space-y-2 rounded-2xl border border-dashed border-[hsl(var(--border))] bg-[hsl(var(--card))] p-10 text-center">
          <User className="mx-auto h-8 w-8 text-[hsl(var(--muted-foreground))]" />
          <p className="text-sm text-[hsl(var(--muted-foreground))]">
            {directors.length === 0
              ? "No directors found in your library yet."
              : "No directors match your filter."}
          </p>
        </div>
      ) : (
        <div className="grid grid-cols-1 gap-3 min-[440px]:grid-cols-2 md:grid-cols-3 lg:grid-cols-4 xl:grid-cols-5 2xl:grid-cols-6">
          {paginatedDirectors.map((dir) => {
            const avatarSrc = localImageUrl(avatars[dir.name] ?? null);
            return (
              <button
                key={dir.name}
                type="button"
                onClick={() => onOpenDirector(dir.name)}
                className="group flex items-center gap-3 rounded-xl border border-[hsl(var(--border))] bg-[hsl(var(--card))] p-3 text-left transition-colors hover:border-white/25 hover:bg-[hsl(var(--accent))]/40 cursor-pointer"
              >
                <div className="h-14 w-14 shrink-0 overflow-hidden rounded-full border border-[hsl(var(--border))] bg-zinc-900">
                  {avatarSrc ? (
                    <img
                      src={avatarSrc}
                      alt={dir.name}
                      className="h-full w-full object-cover transition-transform duration-300 group-hover:scale-105"
                      loading="lazy"
                    />
                  ) : (
                    <div className="flex h-full w-full items-center justify-center text-zinc-500">
                      <User className="h-6 w-6" strokeWidth={1.5} />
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
                  <div className="truncate text-xs text-[hsl(var(--muted-foreground))] tabular-nums">
                    {countLabel(dir.counts[storageFilter], storageFilter)}
                  </div>
                </div>
              </button>
            );
          })}
        </div>
      )}

      {debouncedSearch.length >= 2 && (externalPeople.length > 0 || searchingPeople) && (
        <div className="space-y-3 pt-2">
          <div className="flex items-center justify-between border-t border-[hsl(var(--border))] pt-4">
            <h3 className="text-xs font-semibold uppercase tracking-wider text-[hsl(var(--muted-foreground))]">
              On TMDB {searchingPeople ? "(Searching...)" : `(${externalPeople.length})`}
            </h3>
          </div>
          <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-5 xl:grid-cols-6 2xl:grid-cols-7">
            {externalPeople.map((person) => (
              <button
                key={person.tmdb_id}
                type="button"
                onClick={() => onOpenDirector(person.name)}
                className="group flex items-center gap-3 rounded-xl border border-dashed border-[hsl(var(--border))] bg-[hsl(var(--card))]/70 p-2.5 text-left transition-colors hover:border-white/25 hover:bg-[hsl(var(--accent))]/40 cursor-pointer"
              >
                <div className="h-11 w-11 shrink-0 overflow-hidden rounded-full border border-[hsl(var(--border))] bg-zinc-900">
                  {person.profile_url ? (
                    <img
                      src={person.profile_url}
                      alt={person.name}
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
                    title={person.name}
                  >
                    {person.name}
                  </div>
                  <div className="truncate text-xs text-[hsl(var(--muted-foreground))]">
                    {person.department ?? "TMDB"}
                  </div>
                </div>
              </button>
            ))}
          </div>
        </div>
      )}

      {filtered.length > 0 && totalPages > 1 && (
        <div className="mt-auto flex flex-wrap items-center justify-between gap-3 rounded-xl border border-[hsl(var(--border))] bg-[hsl(var(--card))] px-4 py-2.5 text-xs text-[hsl(var(--muted-foreground))]">
          <span>
            Showing {(safePage - 1) * pageSize + 1}–
            {Math.min(safePage * pageSize, filtered.length)} of {filtered.length}
          </span>

          <div className="flex items-center gap-2">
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
