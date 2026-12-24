import { useEffect, useMemo, useRef, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import {
  TMDB_SEARCH_MIN_LENGTH,
  TMDB_SEARCH_QUERY_OPTIONS,
  normalizeSearchText,
  tmdbPeopleQueryKey,
} from "@/lib/search";
import { fetchPeopleSearch } from "@/lib/searchRecovery";
import { rankByQuery, rerankByQuery } from "@/lib/fuzzy";
import {
  ArrowUpDown,
  Search,
  User,
  X,
} from "lucide-react";
import { api, localImageUrl } from "@/lib/api";
import { buildDirectorSummaries } from "@/lib/directorStats";
import type { MediaItem } from "@/types";
import { Input } from "@/components/ui/input";
import { Select } from "@/components/ui/select";
import { Tooltip } from "@/components/ui/tooltip";
import { PaginationBar } from "@/components/ui/pagination-bar";
import { cn } from "@/lib/utils";

interface DirectorsViewProps {
  items: MediaItem[];
  mediaType?: "all" | "movie" | "tv";
  onOpenDirector: (director: string) => void;
}

type DirectorSort =
  | "count_desc"
  | "watched_desc"
  | "pct_desc"
  | "name_asc"
  | "name_desc";

export function DirectorsView({
  items,
  mediaType = "all",
  onOpenDirector,
}: DirectorsViewProps) {
  const queryClient = useQueryClient();
  const [search, setSearch] = useState("");
  const [sortBy, setSortBy] = useState<DirectorSort>("count_desc");
  const [page, setPage] = useState(1);
  const scrollAreaRef = useRef<HTMLDivElement>(null);
  const [pageSize, setPageSize] = useState(24);

  // Fit whole rows into the available grid area so cards fill the page.
  useEffect(() => {
    const el = scrollAreaRef.current;
    if (!el) return;
    const DEFAULT_CARD_HEIGHT = 80;
    const ROW_GAP = 12;
    const compute = () => {
      const cols =
        window.innerWidth >= 1280
          ? 4
          : window.innerWidth >= 768
            ? 3
            : window.innerWidth >= 440
              ? 2
              : 1;
      const cards = el.querySelectorAll<HTMLElement>("[data-director-card]");
      let cardHeight = DEFAULT_CARD_HEIGHT;
      cards.forEach((card) => {
        cardHeight = Math.max(cardHeight, card.getBoundingClientRect().height);
      });
      const rows = Math.max(
        1,
        Math.floor((el.clientHeight + ROW_GAP) / (cardHeight + ROW_GAP)),
      );
      setPageSize(cols * rows);
    };
    compute();
    const observer = new ResizeObserver(compute);
    observer.observe(el);
    window.addEventListener("resize", compute);
    return () => {
      observer.disconnect();
      window.removeEventListener("resize", compute);
    };
  }, []);

  const directors = useMemo(
    () => buildDirectorSummaries(items, mediaType),
    [items, mediaType],
  );

  const filtered = useMemo(() => {
    const base = [...directors].sort((a, b) => {
      if (sortBy === "name_asc") return a.name.localeCompare(b.name);
      if (sortBy === "name_desc") return b.name.localeCompare(a.name);
      if (sortBy === "watched_desc") {
        return (
          b.watchedCount - a.watchedCount ||
          b.watchedPct - a.watchedPct ||
          b.items.length - a.items.length ||
          a.name.localeCompare(b.name)
        );
      }
      if (sortBy === "pct_desc") {
        return (
          b.watchedPct - a.watchedPct ||
          b.watchedCount - a.watchedCount ||
          b.items.length - a.items.length ||
          a.name.localeCompare(b.name)
        );
      }
      return b.items.length - a.items.length || a.name.localeCompare(b.name);
    });
    if (!search.trim()) return base;
    // Relevance first; the selected sort stays as the tie-break.
    return rankByQuery(base, search, (d) => ({
      title: d.name,
      altTitles: d.items.map((i) => i.title),
    })).map((r) => r.item);
  }, [directors, search, sortBy]);

  useEffect(() => {
    setPage(1);
  }, [search, sortBy, mediaType, pageSize]);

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
    const normalized = normalizeSearchText(search);
    if (normalized.length < TMDB_SEARCH_MIN_LENGTH) {
      setDebouncedSearch("");
      return;
    }
    const timer = setTimeout(() => setDebouncedSearch(normalized), 300);
    return () => clearTimeout(timer);
  }, [search]);

  const { data: tmdbPeopleRes, isFetching: searchingPeople } = useQuery({
    queryKey: tmdbPeopleQueryKey(debouncedSearch, 1),
    queryFn: () => fetchPeopleSearch(queryClient, debouncedSearch, 1),
    enabled: debouncedSearch.length >= TMDB_SEARCH_MIN_LENGTH,
    ...TMDB_SEARCH_QUERY_OPTIONS,
  });
  const tmdbPeople = tmdbPeopleRes?.items ?? [];

  const libraryDirectorNameSet = useMemo(
    () => new Set(directors.map((d) => d.name.toLowerCase())),
    [directors],
  );
  const externalPeople = useMemo(
    () =>
      rerankByQuery(tmdbPeople, debouncedSearch, (p) => ({ title: p.name })).filter(
        (p) => !libraryDirectorNameSet.has(p.name.toLowerCase()),
      ),
    [tmdbPeople, debouncedSearch, libraryDirectorNameSet],
  );

  return (
    <div className="flex min-h-0 flex-1 flex-col gap-5">
      {/* Sticky Toolbar */}
      <div className="sticky -top-6 z-30 -mx-6 -mt-6 flex h-16 shrink-0 flex-nowrap items-center justify-between gap-3 border-b border-[hsl(var(--border))] bg-[hsl(var(--background))]/95 px-6 backdrop-blur-md">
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
            className="w-52"
            icons={{
              count_desc: <ArrowUpDown className="h-3.5 w-3.5 text-[hsl(var(--muted-foreground))]" />,
              watched_desc: <ArrowUpDown className="h-3.5 w-3.5 text-[hsl(var(--muted-foreground))]" />,
              pct_desc: <ArrowUpDown className="h-3.5 w-3.5 text-[hsl(var(--muted-foreground))]" />,
              name_asc: <ArrowUpDown className="h-3.5 w-3.5 text-[hsl(var(--muted-foreground))]" />,
              name_desc: <ArrowUpDown className="h-3.5 w-3.5 text-[hsl(var(--muted-foreground))]" />,
            }}
          >
            <option value="count_desc">Sort: Most Titles</option>
            <option value="watched_desc">Sort: Most Watched</option>
            <option value="pct_desc">Sort: Highest Completion</option>
            <option value="name_asc">Sort: Name (A–Z)</option>
            <option value="name_desc">Sort: Name (Z–A)</option>
          </Select>
        </div>

        <span className="font-mono text-xs text-[hsl(var(--muted-foreground))] tabular-nums">
          {filtered.length} {filtered.length === 1 ? "director" : "directors"}
        </span>
      </div>

      <div
        ref={scrollAreaRef}
        className="min-h-0 flex-1 space-y-4 overflow-y-auto scroll-gutter-stable pr-1"
      >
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
        <div className="grid grid-cols-1 content-start gap-3 min-[440px]:grid-cols-2 md:grid-cols-3 xl:grid-cols-4">
          {paginatedDirectors.map((dir) => {
            const avatarSrc = localImageUrl(avatars[dir.name] ?? null);
            return (
              <button
                key={dir.name}
                type="button"
                data-director-card
                onClick={() => onOpenDirector(dir.name)}
                className="group flex h-full items-center gap-3 rounded-xl border border-[hsl(var(--border))] bg-[hsl(var(--card))] p-3 text-left transition-colors hover:border-white/25 hover:bg-[hsl(var(--accent))]/40 cursor-pointer"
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
                  <Tooltip content={dir.name} side="top" className="block min-w-0" multiline>
                    <div className="truncate text-sm font-medium text-[hsl(var(--foreground))]">
                      {dir.name}
                    </div>
                  </Tooltip>
                  <div className="text-xs leading-snug text-[hsl(var(--muted-foreground))] tabular-nums">
                    {dir.items.length} {dir.items.length === 1 ? "title" : "titles"} ·{" "}
                    {dir.watchedCount} watched · {dir.watchedPct}%
                  </div>
                  <div
                    className="mt-1.5 h-1 w-full overflow-hidden rounded-full bg-white/5"
                    role="progressbar"
                    aria-label={`${dir.name} watched percentage`}
                    aria-valuemin={0}
                    aria-valuemax={100}
                    aria-valuenow={dir.watchedPct}
                  >
                    <div
                      className="h-full rounded-full bg-emerald-500/80 transition-all"
                      style={{ width: `${dir.watchedPct}%` }}
                    />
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
                  <Tooltip content={person.name} side="top" className="block min-w-0" multiline>
                    <div className="truncate text-sm font-medium text-[hsl(var(--foreground))]">
                      {person.name}
                    </div>
                  </Tooltip>
                  <div className="truncate text-xs text-[hsl(var(--muted-foreground))]">
                    {person.department ?? "TMDB"}
                  </div>
                </div>
              </button>
            ))}
          </div>
        </div>
      )}
      </div>

      {filtered.length > 0 && (
        <PaginationBar
          page={safePage}
          totalPages={totalPages}
          totalItems={filtered.length}
          pageSize={pageSize}
          onPageChange={setPage}
          className="shrink-0"
        />
      )}
    </div>
  );
}
