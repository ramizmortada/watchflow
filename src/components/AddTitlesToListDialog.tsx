import { useEffect, useMemo, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import {
  Check,
  Film,
  LayoutGrid,
  Loader2,
  Plus,
  Search,
  Tv,
  Users,
} from "lucide-react";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { api, localImageUrl } from "@/lib/api";
import { rankByQuery } from "@/lib/fuzzy";
import type {
  DiscoverItem,
  ListMediaInput,
  ListPersonInput,
  ListType,
  MediaItem,
  Tier,
} from "@/types";
import { cn, formatProfession } from "@/lib/utils";
import {
  TMDB_SEARCH_QUERY_OPTIONS,
  discoverMediaQueryKey,
  mediaFuzzyFields,
  normalizeSearchText,
  tmdbPeopleQueryKey,
} from "@/lib/search";
import {
  fetchDiscoverSearch,
  fetchPeopleSearch,
} from "@/lib/searchRecovery";

interface AddTitlesToListDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  listId: number;
  listName: string;
  listType?: ListType;
  existingMediaIds: Set<number>;
  existingTmdbKeys: Set<string>;
  existingPersonNames?: Set<string>;
  defaultTier?: Tier | null;
  onAdded?: (count: number) => void;
}

const MEDIA_TYPE_FILTERS = [
  { id: "all", label: "All", Icon: LayoutGrid },
  { id: "movie", label: "Movies", Icon: Film },
  { id: "tv", label: "TV Shows", Icon: Tv },
] as const;

export function AddTitlesToListDialog({
  open,
  onOpenChange,
  listId,
  listName,
  listType = "media",
  existingMediaIds,
  existingTmdbKeys,
  existingPersonNames,
  defaultTier = null,
  onAdded,
}: AddTitlesToListDialogProps) {
  const isPersonList = listType === "person";
  const queryClient = useQueryClient();
  const [search, setSearch] = useState("");
  const [debouncedSearch, setDebouncedSearch] = useState("");
  const [typeFilter, setTypeFilter] = useState<"all" | "movie" | "tv">("all");
  const [selectedMedia, setSelectedMedia] = useState<Map<string, ListMediaInput>>(
    new Map(),
  );
  const [selectedPeople, setSelectedPeople] = useState<Map<string, ListPersonInput>>(
    new Map(),
  );
  const [submitting, setSubmitting] = useState(false);

  useEffect(() => {
    const t = window.setTimeout(
      () => setDebouncedSearch(normalizeSearchText(search)),
      250,
    );
    return () => window.clearTimeout(t);
  }, [search]);

  useEffect(() => {
    if (!open) {
      setSearch("");
      setDebouncedSearch("");
      setTypeFilter("all");
      setSelectedMedia(new Map());
      setSelectedPeople(new Map());
      setSubmitting(false);
    }
  }, [open]);

  // The library loads once (shared, cached) and is ranked locally, so typing
  // never hits the backend for library matches.
  const { data: libraryAll = [], isLoading: loadingLibrary } = useQuery({
    queryKey: ["media-list", "all-unfiltered"],
    queryFn: () =>
      api.listMedia({ sort_by: "added_desc", include_untracked: true }),
    enabled: open && !isPersonList,
    staleTime: 2 * 60 * 1000,
    refetchOnWindowFocus: false,
    refetchOnReconnect: false,
    retry: false,
  });

  const { data: tmdbRes, isLoading: loadingTmdb } = useQuery({
    queryKey: discoverMediaQueryKey(debouncedSearch, typeFilter, { page: 1 }),
    queryFn: () =>
      fetchDiscoverSearch(queryClient, debouncedSearch, typeFilter, { page: 1 }),
    enabled: open && !isPersonList,
    ...TMDB_SEARCH_QUERY_OPTIONS,
  });

  const peopleQuery = debouncedSearch || "popular";
  const { data: peopleRes, isLoading: loadingPeople } = useQuery({
    queryKey: tmdbPeopleQueryKey(peopleQuery, 1),
    queryFn: () => fetchPeopleSearch(queryClient, peopleQuery, 1),
    enabled: open && isPersonList,
    ...TMDB_SEARCH_QUERY_OPTIONS,
  });

  const libraryTmdbKeys = useMemo(() => {
    const set = new Set<string>();
    for (const item of libraryAll) {
      if (item.tmdb_id != null) {
        set.add(`${item.media_type}:${item.tmdb_id}`);
      }
    }
    return set;
  }, [libraryAll]);

  const libraryItems = useMemo(() => {
    const typed =
      typeFilter === "all"
        ? libraryAll
        : libraryAll.filter((item) => item.media_type === typeFilter);
    if (!search.trim()) return typed;
    return rankByQuery(typed, search, mediaFuzzyFields).map((r) => r.item);
  }, [libraryAll, search, typeFilter]);

  // TMDB results merged into the same list, without titles already shown from
  // the library (by library reference or TMDB identity).
  const tmdbItems = useMemo(() => {
    const out: DiscoverItem[] = [];
    const seen = new Set<string>();
    for (const item of tmdbRes?.items ?? []) {
      if (typeFilter !== "all" && item.media_type !== typeFilter) continue;
      if (item.in_library_id != null) continue;
      const key = `${item.media_type}:${item.tmdb_id}`;
      if (libraryTmdbKeys.has(key) || seen.has(key)) continue;
      seen.add(key);
      out.push(item);
    }
    return out;
  }, [tmdbRes, typeFilter, libraryTmdbKeys]);

  const toggleMedia = (key: string, input: ListMediaInput) => {
    setSelectedMedia((prev) => {
      const next = new Map(prev);
      if (next.has(key)) next.delete(key);
      else next.set(key, input);
      return next;
    });
  };

  const togglePerson = (key: string, input: ListPersonInput) => {
    setSelectedPeople((prev) => {
      const next = new Map(prev);
      if (next.has(key)) next.delete(key);
      else next.set(key, input);
      return next;
    });
  };

  const selectedCount = isPersonList ? selectedPeople.size : selectedMedia.size;

  const handleAddSelected = async () => {
    if (selectedCount === 0 || submitting) return;
    setSubmitting(true);
    try {
      let added = 0;
      if (isPersonList) {
        const payload = Array.from(selectedPeople.values()).map((p) => ({
          ...p,
          tier: defaultTier ?? p.tier ?? null,
        }));
        added = await api.addPeopleToList(listId, payload);
      } else {
        const payload = Array.from(selectedMedia.values()).map((item) => ({
          ...item,
          tier: defaultTier ?? item.tier ?? null,
        }));
        added = await api.addItemsToList(listId, payload);
      }
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: ["custom-list-detail", listId] }),
        queryClient.invalidateQueries({ queryKey: ["custom-lists"] }),
        queryClient.invalidateQueries({ queryKey: ["lists-for-media"] }),
      ]);
      onAdded?.(added);
      onOpenChange(false);
    } finally {
      setSubmitting(false);
    }
  };

  const peopleItems = useMemo(() => peopleRes?.items ?? [], [peopleRes]);
  const hasQuery = search.trim().length > 0;
  const loadingInitial = loadingLibrary && loadingTmdb && tmdbItems.length === 0;
  const libraryResults = libraryItems.slice(0, 80);
  const noMediaResults =
    !loadingLibrary &&
    !loadingTmdb &&
    libraryResults.length === 0 &&
    tmdbItems.length === 0;

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-2xl" onClose={() => onOpenChange(false)}>
        <DialogHeader>
          <DialogTitle>
            {isPersonList
              ? `Add Artists to "${listName}"`
              : `Add Titles to "${listName}"`}
          </DialogTitle>
        </DialogHeader>

        <div className="space-y-3">
          {/* Unified search + type icons */}
          <div className="flex flex-wrap items-center gap-2">
            <div className="relative min-w-[200px] flex-1">
              <Search className="pointer-events-none absolute left-3 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-[hsl(var(--muted-foreground))]" />
              <Input
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder={
                  isPersonList
                    ? "Search directors, actors, crew on TMDB..."
                    : "Search your library and TMDB..."
                }
                className="pl-8"
                autoFocus
              />
            </div>

            {!isPersonList && (
              <div className="flex items-center gap-0.5 rounded-lg border border-[hsl(var(--border))] bg-[hsl(var(--background))]/60 p-1">
                {MEDIA_TYPE_FILTERS.map(({ id, label, Icon }) => (
                  <button
                    key={id}
                    type="button"
                    title={label}
                    aria-label={label}
                    aria-pressed={typeFilter === id}
                    onClick={() => setTypeFilter(id)}
                    className={cn(
                      "flex h-7 w-7 items-center justify-center rounded-md transition-colors cursor-pointer",
                      typeFilter === id
                        ? "bg-[hsl(var(--accent))] text-[hsl(var(--foreground))]"
                        : "text-[hsl(var(--muted-foreground))] hover:text-[hsl(var(--foreground))]",
                    )}
                  >
                    <Icon className="h-3.5 w-3.5" />
                  </button>
                ))}
              </div>
            )}
          </div>

          {/* Unified results */}
          <div className="max-h-80 space-y-1.5 overflow-y-auto pr-1">
            {isPersonList ? (
              loadingPeople ? (
                <div className="flex items-center justify-center py-10 text-xs text-[hsl(var(--muted-foreground))]">
                  <Loader2 className="mr-2 h-4 w-4 animate-spin" />
                  Searching TMDB people...
                </div>
              ) : peopleItems.length === 0 ? (
                <p className="py-10 text-center text-xs text-[hsl(var(--muted-foreground))]">
                  No artists found.
                </p>
              ) : (
                peopleItems.map((person) => {
                  const key = `person:${person.name.toLowerCase()}`;
                  const alreadyIn = Boolean(
                    existingPersonNames?.has(person.name.toLowerCase()),
                  );
                  const checked = selectedPeople.has(key);
                  const knownForStr =
                    person.known_for.length > 0
                      ? person.known_for.join(", ")
                      : null;
                  return (
                    <button
                      key={`${person.tmdb_id}-${person.name}`}
                      type="button"
                      disabled={alreadyIn}
                      onClick={() =>
                        togglePerson(key, {
                          tmdb_person_id: person.tmdb_id,
                          name: person.name,
                          department: person.department ?? null,
                          known_for: knownForStr,
                          profile_url: person.profile_url ?? null,
                        })
                      }
                      className={cn(
                        "flex w-full items-center gap-3 rounded-lg border px-2.5 py-2 text-left transition-colors",
                        alreadyIn
                          ? "border-[hsl(var(--border))]/50 bg-[hsl(var(--background))]/30 opacity-55 cursor-not-allowed"
                          : checked
                            ? "border-emerald-500/60 bg-emerald-500/10 cursor-pointer"
                            : "border-[hsl(var(--border))] bg-[hsl(var(--background))]/50 hover:bg-[hsl(var(--accent))]/35 cursor-pointer",
                      )}
                    >
                      <div className="h-11 w-8 shrink-0 overflow-hidden rounded bg-[hsl(var(--muted))]/40">
                        {person.profile_url ? (
                          <img
                            src={person.profile_url}
                            alt=""
                            className="h-full w-full object-cover"
                          />
                        ) : (
                          <div className="flex h-full w-full items-center justify-center text-[hsl(var(--muted-foreground))]">
                            <Users className="h-3.5 w-3.5" />
                          </div>
                        )}
                      </div>
                      <div className="min-w-0 flex-1">
                        <p className="truncate text-sm font-medium text-[hsl(var(--foreground))]">
                          {person.name}
                        </p>
                        <p className="truncate text-[11px] text-[hsl(var(--muted-foreground))]">
                          {formatProfession(person.department) || "Artist"}
                          {knownForStr ? ` · ${knownForStr}` : ""}
                        </p>
                      </div>
                      <span className="shrink-0 text-xs">
                        {alreadyIn ? (
                          <span className="text-[11px] text-emerald-400">In list</span>
                        ) : checked ? (
                          <span className="flex h-5 w-5 items-center justify-center rounded-full bg-emerald-500 text-black">
                            <Check className="h-3 w-3" strokeWidth={2.5} />
                          </span>
                        ) : (
                          <Plus className="h-4 w-4 text-[hsl(var(--muted-foreground))]" />
                        )}
                      </span>
                    </button>
                  );
                })
              )
            ) : loadingInitial ? (
              <div className="flex items-center justify-center py-10 text-xs text-[hsl(var(--muted-foreground))]">
                <Loader2 className="mr-2 h-4 w-4 animate-spin" />
                Loading titles...
              </div>
            ) : noMediaResults ? (
              <p className="py-10 text-center text-xs text-[hsl(var(--muted-foreground))]">
                {hasQuery
                  ? "No titles in your library or on TMDB match your search."
                  : "No titles found."}
              </p>
            ) : (
              <>
                {libraryResults.length > 0 && (
                  <div className="flex items-center justify-between px-1 pt-1 text-[11px] font-semibold uppercase tracking-wider text-[hsl(var(--muted-foreground))]">
                    <span>In your library</span>
                    <span className="font-mono">{libraryResults.length}</span>
                  </div>
                )}
                {libraryResults.map((item: MediaItem) => {
                  const alreadyIn = existingMediaIds.has(item.id);
                  const key = `lib:${item.id}`;
                  const checked = selectedMedia.has(key);
                  return (
                    <button
                      key={key}
                      type="button"
                      disabled={alreadyIn}
                      onClick={() =>
                        toggleMedia(key, {
                          media_item_id: item.id,
                          title: item.title,
                        })
                      }
                      className={cn(
                        "flex w-full items-center gap-3 rounded-lg border px-2.5 py-2 text-left transition-colors",
                        alreadyIn
                          ? "border-[hsl(var(--border))]/50 bg-[hsl(var(--background))]/30 opacity-55 cursor-not-allowed"
                          : checked
                            ? "border-emerald-500/60 bg-emerald-500/10 cursor-pointer"
                            : "border-[hsl(var(--border))] bg-[hsl(var(--background))]/50 hover:bg-[hsl(var(--accent))]/35 cursor-pointer",
                      )}
                    >
                      <div className="h-11 w-8 shrink-0 overflow-hidden rounded bg-[hsl(var(--muted))]/40">
                        {item.poster_local_path ? (
                          <img
                            src={localImageUrl(item.poster_local_path) ?? undefined}
                            alt=""
                            className="h-full w-full object-cover"
                          />
                        ) : (
                          <div className="flex h-full w-full items-center justify-center text-[hsl(var(--muted-foreground))]">
                            {item.media_type === "tv" ? (
                              <Tv className="h-3.5 w-3.5" />
                            ) : (
                              <Film className="h-3.5 w-3.5" />
                            )}
                          </div>
                        )}
                      </div>
                      <div className="min-w-0 flex-1">
                        <p className="truncate text-sm font-medium text-[hsl(var(--foreground))]">
                          {item.title}
                        </p>
                        <p className="text-[11px] text-[hsl(var(--muted-foreground))]">
                          {item.media_type === "tv" ? "TV Show" : "Movie"}
                          {item.year ? ` · ${item.year}` : ""}
                          {" · In library"}
                        </p>
                      </div>
                      <span className="shrink-0 text-xs">
                        {alreadyIn ? (
                          <span className="text-[11px] text-emerald-400">In list</span>
                        ) : checked ? (
                          <span className="flex h-5 w-5 items-center justify-center rounded-full bg-emerald-500 text-black">
                            <Check className="h-3 w-3" strokeWidth={2.5} />
                          </span>
                        ) : (
                          <Plus className="h-4 w-4 text-[hsl(var(--muted-foreground))]" />
                        )}
                      </span>
                    </button>
                  );
                })}

                {tmdbItems.length > 0 && (
                  <div className="flex items-center justify-between px-1 pt-2 text-[11px] font-semibold uppercase tracking-wider text-[hsl(var(--muted-foreground))]">
                    <span>{hasQuery ? "From TMDB" : "Discover on TMDB"}</span>
                    <span className="font-mono">{tmdbItems.length}</span>
                  </div>
                )}
                {tmdbItems.map((item: DiscoverItem) => {
                  const tmdbKey = `${item.media_type}:${item.tmdb_id}`;
                  const alreadyIn = existingTmdbKeys.has(tmdbKey);
                  const key = `tmdb:${tmdbKey}`;
                  const checked = selectedMedia.has(key);
                  return (
                    <button
                      key={key}
                      type="button"
                      disabled={alreadyIn}
                      onClick={() =>
                        toggleMedia(key, {
                          media_item_id: item.in_library_id ?? null,
                          tmdb_id: item.tmdb_id,
                          media_type: item.media_type,
                          title: item.title,
                          year: item.year ?? null,
                          overview: item.overview ?? null,
                        })
                      }
                      className={cn(
                        "flex w-full items-center gap-3 rounded-lg border px-2.5 py-2 text-left transition-colors",
                        alreadyIn
                          ? "border-[hsl(var(--border))]/50 bg-[hsl(var(--background))]/30 opacity-55 cursor-not-allowed"
                          : checked
                            ? "border-emerald-500/60 bg-emerald-500/10 cursor-pointer"
                            : "border-[hsl(var(--border))] bg-[hsl(var(--background))]/50 hover:bg-[hsl(var(--accent))]/35 cursor-pointer",
                      )}
                    >
                      <div className="h-11 w-8 shrink-0 overflow-hidden rounded bg-[hsl(var(--muted))]/40">
                        {item.poster_url ? (
                          <img
                            src={item.poster_url}
                            alt=""
                            className="h-full w-full object-cover"
                          />
                        ) : (
                          <div className="flex h-full w-full items-center justify-center text-[hsl(var(--muted-foreground))]">
                            {item.media_type === "tv" ? (
                              <Tv className="h-3.5 w-3.5" />
                            ) : (
                              <Film className="h-3.5 w-3.5" />
                            )}
                          </div>
                        )}
                      </div>
                      <div className="min-w-0 flex-1">
                        <p className="truncate text-sm font-medium text-[hsl(var(--foreground))]">
                          {item.title}
                        </p>
                        <p className="text-[11px] text-[hsl(var(--muted-foreground))]">
                          {item.media_type === "tv" ? "TV Show" : "Movie"}
                          {item.year ? ` · ${item.year}` : ""}
                        </p>
                      </div>
                      <span className="shrink-0 text-xs">
                        {alreadyIn ? (
                          <span className="text-[11px] text-emerald-400">In list</span>
                        ) : checked ? (
                          <span className="flex h-5 w-5 items-center justify-center rounded-full bg-emerald-500 text-black">
                            <Check className="h-3 w-3" strokeWidth={2.5} />
                          </span>
                        ) : (
                          <Plus className="h-4 w-4 text-[hsl(var(--muted-foreground))]" />
                        )}
                      </span>
                    </button>
                  );
                })}

                {(loadingLibrary || loadingTmdb) && (
                  <div className="flex items-center justify-center gap-2 py-3 text-[11px] text-[hsl(var(--muted-foreground))]">
                    <Loader2 className="h-3.5 w-3.5 animate-spin" />
                    {loadingTmdb ? "Searching TMDB..." : "Loading library..."}
                  </div>
                )}
              </>
            )}
          </div>

          {/* Footer */}
          <div className="flex items-center justify-between border-t border-[hsl(var(--border))] pt-3">
            <span className="text-xs text-[hsl(var(--muted-foreground))]">
              {selectedCount} selected
            </span>
            <div className="flex items-center gap-2">
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={() => onOpenChange(false)}
                disabled={submitting}
              >
                Cancel
              </Button>
              <Button
                type="button"
                size="sm"
                disabled={selectedCount === 0 || submitting}
                onClick={handleAddSelected}
              >
                {submitting
                  ? "Adding..."
                  : `Add ${selectedCount || ""} ${isPersonList ? "Artist" : "Title"}${selectedCount === 1 ? "" : "s"}`}
              </Button>
            </div>
          </div>
        </div>
      </DialogContent>
    </Dialog>
  );
}
