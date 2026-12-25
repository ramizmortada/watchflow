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
import { ArrowUpDown, Search, User, X } from "lucide-react";
import { api, localImageUrl } from "@/lib/api";
import {
  buildDirectorSummaries,
  buildWatchActivityYears,
  collectActivityYears,
  DEFAULT_DIRECTOR_FILTERS,
  filterDirectorSummaries,
  sortDirectorSummaries,
  type DirectorFilters,
  type DirectorProgressFilter,
  type DirectorSort,
} from "@/lib/directorStats";
import { countryLabel, type FacetOption } from "@/lib/tmdbFacets";
import type { MediaItem } from "@/types";
import { Button } from "@/components/ui/button";
import { FacetCombobox } from "@/components/ui/facet-combobox";
import { GenreMultiSelect } from "@/components/ui/genre-multi-select";
import { Input } from "@/components/ui/input";
import { Select } from "@/components/ui/select";
import { Tooltip } from "@/components/ui/tooltip";
import { PaginationBar } from "@/components/ui/pagination-bar";
import { YearDecadePicker } from "@/components/ui/year-decade-picker";
import { cn } from "@/lib/utils";

interface DirectorsViewProps {
  items: MediaItem[];
  mediaType?: "all" | "movie" | "tv";
  onOpenDirector: (director: string) => void;
}

const SORT_ICONS = {
  count_desc: <ArrowUpDown className="h-3.5 w-3.5 text-[hsl(var(--muted-foreground))]" />,
  watched_desc: <ArrowUpDown className="h-3.5 w-3.5 text-[hsl(var(--muted-foreground))]" />,
  pct_desc: <ArrowUpDown className="h-3.5 w-3.5 text-[hsl(var(--muted-foreground))]" />,
  pct_asc: <ArrowUpDown className="h-3.5 w-3.5 text-[hsl(var(--muted-foreground))]" />,
  latest_desc: <ArrowUpDown className="h-3.5 w-3.5 text-[hsl(var(--muted-foreground))]" />,
  recent_watched_desc: (
    <ArrowUpDown className="h-3.5 w-3.5 text-[hsl(var(--muted-foreground))]" />
  ),
  name_asc: <ArrowUpDown className="h-3.5 w-3.5 text-[hsl(var(--muted-foreground))]" />,
  name_desc: <ArrowUpDown className="h-3.5 w-3.5 text-[hsl(var(--muted-foreground))]" />,
};

export function DirectorsView({
  items,
  mediaType = "all",
  onOpenDirector,
}: DirectorsViewProps) {
  const queryClient = useQueryClient();
  const [search, setSearch] = useState("");
  const [sortBy, setSortBy] = useState<DirectorSort>("count_desc");
  const [typeFilter, setTypeFilter] = useState<"all" | "movie" | "tv">("all");
  const [filters, setFilters] = useState<DirectorFilters>({
    ...DEFAULT_DIRECTOR_FILTERS,
    genres: [],
  });
  const [page, setPage] = useState(1);
  const scrollAreaRef = useRef<HTMLDivElement>(null);
  const [layout, setLayout] = useState({ cols: 4, rows: 6 });
  const pageSize = layout.cols * layout.rows;

  // Fit whole rows into the available grid area. Rows then stretch evenly to
  // fill the page height, so there is no bottom gap and no scrollbar.
  useEffect(() => {
    const el = scrollAreaRef.current;
    if (!el) return;
    const MIN_CARD_HEIGHT = 72;
    const ROW_GAP = 16;
    // Matches the scroll area's symmetric py-2 (8px top + 8px bottom).
    const PADDING_Y = 16;
    const compute = () => {
      const cols =
        window.innerWidth >= 1280
          ? 4
          : window.innerWidth >= 768
            ? 3
            : window.innerWidth >= 440
              ? 2
              : 1;
      const rows = Math.max(
        1,
        Math.floor(
          (el.clientHeight - PADDING_Y + ROW_GAP) /
            (MIN_CARD_HEIGHT + ROW_GAP),
        ),
      );
      setLayout((prev) =>
        prev.cols === cols && prev.rows === rows ? prev : { cols, rows },
      );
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

  // Diary dates drive the watched-year filter; titles without diary entries
  // fall back to their own watch timestamps.
  const { data: diaryActivity = [] } = useQuery({
    queryKey: ["diary-activity"],
    queryFn: () => api.listDiaryActivity(),
  });
  const watchYears = useMemo(
    () => buildWatchActivityYears(items, diaryActivity),
    [items, diaryActivity],
  );

  const effectiveMediaType = mediaType !== "all" ? mediaType : typeFilter;
  const directors = useMemo(
    () => buildDirectorSummaries(items, effectiveMediaType),
    [items, effectiveMediaType],
  );

  const genreOptions = useMemo(() => {
    const counts = new Map<string, number>();
    for (const dir of directors) {
      const seen = new Set<string>();
      for (const item of dir.items) {
        for (const genre of item.genres ?? []) {
          if (seen.has(genre)) continue;
          seen.add(genre);
          counts.set(genre, (counts.get(genre) ?? 0) + 1);
        }
      }
    }
    return [...counts.entries()]
      .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
      .map(([name, count]) => ({ name, count }));
  }, [directors]);

  const countryOptions = useMemo<FacetOption[]>(() => {
    const codes = new Set<string>();
    for (const dir of directors) {
      for (const item of dir.items) {
        for (const raw of item.origin_country ?? []) {
          if (raw) codes.add(raw.toUpperCase());
        }
      }
    }
    return [...codes]
      .map((code) => ({ value: code, label: countryLabel(code) }))
      .sort((a, b) => a.label.localeCompare(b.label));
  }, [directors]);

  const releaseYears = useMemo(() => {
    const years = new Set<number>();
    for (const dir of directors) {
      for (const item of dir.items) {
        if (item.year != null) years.add(item.year);
      }
    }
    return [...years].sort((a, b) => b - a);
  }, [directors]);

  const activityYears = useMemo(
    () => collectActivityYears(items, watchYears),
    [items, watchYears],
  );

  const activeFilterCount =
    (typeFilter !== "all" ? 1 : 0) +
    (filters.genres.length > 0 ? 1 : 0) +
    (filters.country !== "all" ? 1 : 0) +
    (filters.progress !== "all" ? 1 : 0) +
    (filters.year !== "all" ? 1 : 0) +
    (filters.watchedYear !== "all" ? 1 : 0);

  const clearFilters = () => {
    setTypeFilter("all");
    setFilters({ ...DEFAULT_DIRECTOR_FILTERS, genres: [] });
  };

  const filtered = useMemo(() => {
    const base = sortDirectorSummaries(
      filterDirectorSummaries(directors, filters, watchYears),
      sortBy,
    );
    if (!search.trim()) return base;
    // Relevance first; the selected sort stays as the tie-break.
    return rankByQuery(base, search, (d) => ({
      title: d.name,
      altTitles: d.items.map((i) => i.title),
    })).map((r) => r.item);
  }, [directors, filters, search, sortBy, watchYears]);

  useEffect(() => {
    setPage(1);
  }, [search, sortBy, mediaType, typeFilter, filters, pageSize, watchYears]);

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
      {/* Sticky Toolbar: shared filter controls directly in the header */}
      <div className="sticky -top-6 z-30 -mx-6 -mt-6 flex min-h-16 shrink-0 flex-wrap items-center justify-between gap-x-3 gap-y-2 border-b border-[hsl(var(--border))] bg-[hsl(var(--background))]/95 px-6 py-2 backdrop-blur-md">
        <div className="flex min-w-0 flex-wrap items-center gap-1.5">
          <div className="relative w-44">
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
            value={typeFilter}
            onChange={(e) =>
              setTypeFilter(e.target.value as "all" | "movie" | "tv")
            }
            className="w-[104px]"
          >
            <option value="all">All Types</option>
            <option value="movie">Movies</option>
            <option value="tv">TV Shows</option>
          </Select>

          <GenreMultiSelect
            selected={filters.genres}
            onChange={(genres) => setFilters((prev) => ({ ...prev, genres }))}
            options={genreOptions}
            align="right"
          />

          <FacetCombobox
            value={filters.country}
            onChange={(country) => setFilters((prev) => ({ ...prev, country }))}
            options={countryOptions}
            allLabel="All Countries"
            searchPlaceholder="Search countries..."
            showFlags
            align="left"
            className="w-[132px]"
            popoverClassName="w-64"
          />

          <YearDecadePicker
            value={filters.year}
            onChange={(year) => setFilters((prev) => ({ ...prev, year }))}
            availableYears={releaseYears}
            align="right"
          />

          <Select
            size="sm"
            value={filters.watchedYear}
            onChange={(e) =>
              setFilters((prev) => ({ ...prev, watchedYear: e.target.value }))
            }
            className="w-[152px]"
          >
            <option value="all">Watched: Any Time</option>
            {activityYears.map((year) => (
              <option key={year} value={String(year)}>
                Watched: {year}
              </option>
            ))}
          </Select>

          <Select
            size="sm"
            value={filters.progress}
            onChange={(e) =>
              setFilters((prev) => ({
                ...prev,
                progress: e.target.value as DirectorProgressFilter,
              }))
            }
            className="w-[112px]"
          >
            <option value="all">All Progress</option>
            <option value="unwatched">Unwatched</option>
            <option value="partial">Partial</option>
            <option value="complete">All Watched</option>
          </Select>

          {activeFilterCount > 0 && (
            <Tooltip content="Clear filters" side="bottom">
              <Button
                variant="ghost"
                size="sm"
                aria-label="Clear filters"
                className="h-8 w-8 p-0"
                onClick={clearFilters}
              >
                <X className="h-3.5 w-3.5" />
              </Button>
            </Tooltip>
          )}
        </div>

        <div className="flex shrink-0 items-center gap-2">
          <Select
            size="sm"
            value={sortBy}
            onChange={(e) => setSortBy(e.target.value as DirectorSort)}
            className="w-44"
            icons={SORT_ICONS}
          >
            <option value="count_desc">Most Titles</option>
            <option value="watched_desc">Most Watched</option>
            <option value="pct_desc">Highest Completion</option>
            <option value="pct_asc">Lowest Completion</option>
            <option value="latest_desc">Latest Release</option>
            <option value="recent_watched_desc">Recently Watched</option>
            <option value="name_asc">Name (A–Z)</option>
            <option value="name_desc">Name (Z–A)</option>
          </Select>

          <span className="font-mono text-xs text-[hsl(var(--muted-foreground))] tabular-nums">
            {filtered.length} {filtered.length === 1 ? "director" : "directors"}
          </span>
        </div>
      </div>

      <div
        ref={scrollAreaRef}
        data-page-scroll
        className="flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto scroll-gutter-stable py-2 pr-1"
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
        <div
          className="grid flex-1 grid-cols-1 gap-4 min-[440px]:grid-cols-2 md:grid-cols-3 xl:grid-cols-4"
          style={{
            gridTemplateRows: `repeat(${layout.rows}, minmax(72px, 1fr))`,
          }}
        >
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
                <div className="h-12 w-12 shrink-0 overflow-hidden rounded-full border border-[hsl(var(--border))] bg-zinc-900">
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
                  <div className="truncate text-sm font-medium text-[hsl(var(--foreground))]">
                    {dir.name}
                  </div>
                  <div className="truncate text-xs leading-snug text-[hsl(var(--muted-foreground))] tabular-nums">
                    {dir.items.length} {dir.items.length === 1 ? "title" : "titles"} •{" "}
                    {dir.watchedCount} watched • {dir.watchedPct}%
                  </div>
                  <div
                    className="mt-1 h-1 w-full overflow-hidden rounded-full bg-white/5"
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
                  <div className="truncate text-sm font-medium text-[hsl(var(--foreground))]">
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
