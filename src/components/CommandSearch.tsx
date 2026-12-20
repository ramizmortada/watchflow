import { useEffect, useMemo, useRef, useState } from "react";
import { Command } from "cmdk";
import {
  Bookmark,
  CircleDashed,
  Eye,
  Film,
  Library,
  Loader2,
  Play,
  RotateCcw,
  Search,
  Tv,
  User,
  Users,
} from "lucide-react";
import { api, localImageUrl } from "@/lib/api";
import { SegmentedTabs } from "@/components/ui/segmented-tabs";
import type {
  DiscoverDetailTarget,
  DiscoverItem,
  MediaItem,
  TmdbPersonSearchItem,
} from "@/types";
import { cn } from "@/lib/utils";

type SearchTab = "library" | "movie" | "tv" | "person";

const STATUS_BADGE: Record<
  MediaItem["watch_status"],
  { label: string; Icon: typeof Eye; tone: string }
> = {
  to_watch: {
    label: "To Watch",
    Icon: Bookmark,
    tone: "border-amber-400/30 bg-amber-400/10 text-amber-300",
  },
  rewatch: {
    label: "To Rewatch",
    Icon: RotateCcw,
    tone: "border-violet-400/30 bg-violet-400/10 text-violet-300",
  },
  watching: {
    label: "Watching",
    Icon: Play,
    tone: "border-sky-400/30 bg-sky-400/10 text-sky-300",
  },
  watched: {
    label: "Watched",
    Icon: Eye,
    tone: "border-[#4cc38a]/30 bg-[#4cc38a]/10 text-[#4cc38a]",
  },
  untracked: {
    label: "Untracked",
    Icon: CircleDashed,
    tone: "border-[hsl(var(--border))] bg-[hsl(var(--background))]/70 text-[hsl(var(--muted-foreground))]",
  },
};

interface CommandSearchProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  items: MediaItem[];
  onSelect: (item: MediaItem) => void;
  onOpenDiscoverDetail: (target: DiscoverDetailTarget) => void;
  onOpenDirector: (director: string) => void;
}

export function CommandSearch({
  open,
  onOpenChange,
  items,
  onSelect,
  onOpenDiscoverDetail,
  onOpenDirector,
}: CommandSearchProps) {
  const listRef = useRef<HTMLDivElement>(null);
  const [activeTab, setActiveTab] = useState<SearchTab>("library");
  const [query, setQuery] = useState("");
  const [tmdbItems, setTmdbItems] = useState<DiscoverItem[]>([]);
  const [tmdbPeople, setTmdbPeople] = useState<TmdbPersonSearchItem[]>([]);
  const [isSearching, setIsSearching] = useState(false);

  const filteredLibraryItems = useMemo(() => {
    if (!open || activeTab !== "library") return [];
    const q = query.trim().toLowerCase();
    if (!q) return items.slice(0, 40);
    const terms = q.split(/\s+/).filter(Boolean);
    const matches: MediaItem[] = [];
    for (const item of items) {
      const haystack = `${item.title} ${item.director ?? ""} ${item.genres.join(" ")} ${item.cast_members.join(" ")} ${item.year ?? ""}`.toLowerCase();
      if (terms.every((t) => haystack.includes(t))) {
        matches.push(item);
        if (matches.length >= 40) break;
      }
    }
    return matches;
  }, [open, activeTab, query, items]);

  useEffect(() => {
    const down = (e: KeyboardEvent) => {
      if (e.key === "k" && (e.metaKey || e.ctrlKey)) {
        e.preventDefault();
        onOpenChange(!open);
      }
      if (e.key === "Escape" && open) {
        onOpenChange(false);
      }
    };
    window.addEventListener("keydown", down);
    return () => window.removeEventListener("keydown", down);
  }, [open, onOpenChange]);

  useEffect(() => {
    if (!open) {
      setQuery("");
      setTmdbItems([]);
      setTmdbPeople([]);
      setIsSearching(false);
    }
  }, [open]);

  useEffect(() => {
    if (!open || activeTab === "library") return;
    const trimmed = query.trim();
    if (!trimmed) {
      setTmdbItems([]);
      setTmdbPeople([]);
      setIsSearching(false);
      return;
    }

    let cancelled = false;
    setIsSearching(true);
    const timer = setTimeout(async () => {
      try {
        if (activeTab === "person") {
          const res = await api.searchTmdbPeople(trimmed, 1);
          if (!cancelled) setTmdbPeople(res.items);
        } else {
          const res = await api.discoverMedia(trimmed, activeTab, { page: 1 });
          if (!cancelled) setTmdbItems(res.items);
        }
      } catch {
        if (!cancelled) {
          setTmdbItems([]);
          setTmdbPeople([]);
        }
      } finally {
        if (!cancelled) setIsSearching(false);
      }
    }, 300);

    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [open, activeTab, query]);

  if (!open) return null;

  return (
    <div className="fixed inset-0 z-50 flex items-start justify-center pt-16 px-4">
      <div
        className="fixed inset-0 bg-black/70"
        onClick={() => onOpenChange(false)}
      />
      <Command
        shouldFilter={false}
        className="relative z-10 w-full max-w-2xl overflow-hidden rounded-2xl border border-[hsl(var(--border))] bg-[hsl(var(--card))] shadow-[0_16px_48px_rgba(0,0,0,0.55)]"
      >
        <div className="flex items-center border-b border-[hsl(var(--border))] px-4">
          <Search
            className="mr-3 h-4 w-4 shrink-0 text-[hsl(var(--muted-foreground))]"
            strokeWidth={1.5}
          />
          <Command.Input
            autoFocus
            value={query}
            onValueChange={(val) => {
              setQuery(val);
              requestAnimationFrame(() => {
                if (listRef.current) {
                  listRef.current.scrollTop = 0;
                }
              });
            }}
            placeholder={
              activeTab === "library"
                ? "Search your library (titles, cast, directors)"
                : activeTab === "movie"
                  ? "Search TMDB movies..."
                  : activeTab === "tv"
                    ? "Search TMDB shows..."
                    : "Search directors, actors, creators..."
            }
            className="flex h-14 w-full bg-transparent text-sm text-[hsl(var(--foreground))] placeholder:text-[hsl(var(--muted-foreground))] focus:outline-none"
          />
          {isSearching && (
            <Loader2 className="ml-2 h-4 w-4 shrink-0 animate-spin text-[hsl(var(--muted-foreground))]" />
          )}
        </div>

        {/* Tab Bar */}
        <div className="border-b border-[hsl(var(--border))] bg-[hsl(var(--background))]/50 px-3 py-2">
          <SegmentedTabs
            ariaLabel="Search category"
            value={activeTab}
            onChange={setActiveTab}
            fullWidth
            items={[
              { id: "library", label: "Library", Icon: Library },
              { id: "movie", label: "Movies", Icon: Film },
              { id: "tv", label: "Shows", Icon: Tv },
              { id: "person", label: "People", Icon: Users },
            ]}
          />
        </div>

        <Command.List
          ref={listRef}
          className="max-h-[30rem] overflow-y-auto p-2.5 space-y-1"
        >
          {activeTab === "library" && (
            <>
              {filteredLibraryItems.length === 0 ? (
                <div className="py-10 text-center text-sm text-[hsl(var(--muted-foreground))]">
                  No matching titles found
                </div>
              ) : (
                filteredLibraryItems.map((item) => {
                const posterUrl = localImageUrl(item.poster_local_path);
                const st =
                  STATUS_BADGE[item.watch_status] ?? STATUS_BADGE.untracked;
                const StatusIcon = st.Icon;
                return (
                  <Command.Item
                    key={item.id}
                    value={`${item.id}`}
                    onSelect={() => {
                      onSelect(item);
                      onOpenChange(false);
                    }}
                    className="flex items-center justify-between gap-3 rounded-xl px-3 py-2 text-sm aria-selected:bg-[hsl(var(--accent))] cursor-pointer"
                  >
                    <div className="flex items-center gap-3.5 min-w-0">
                      <div className="h-14 w-10 shrink-0 overflow-hidden rounded-md border border-[hsl(var(--border))] bg-zinc-900 flex items-center justify-center">
                        {posterUrl ? (
                          <img
                            src={posterUrl}
                            alt={item.title}
                            loading="lazy"
                            className="h-full w-full object-cover"
                          />
                        ) : item.media_type === "tv" ? (
                          <Tv
                            className="h-4 w-4 text-[hsl(var(--muted-foreground))]"
                            strokeWidth={1.5}
                          />
                        ) : (
                          <Film
                            className="h-4 w-4 text-[hsl(var(--muted-foreground))]"
                            strokeWidth={1.5}
                          />
                        )}
                      </div>
                      <div className="min-w-0">
                        <div className="flex items-center gap-2 truncate tabular-nums">
                          <span className="font-medium truncate">
                            {item.title}
                          </span>
                          {item.year && (
                            <span className="text-xs text-[hsl(var(--muted-foreground))]">
                              ({item.year})
                            </span>
                          )}
                        </div>
                        <div className="mt-0.5 flex items-center gap-2 text-xs text-[hsl(var(--muted-foreground))] truncate">
                          <span>
                            {item.media_type === "tv" ? "TV Show" : "Movie"}
                          </span>
                          {item.director && <span>· {item.director}</span>}
                          {item.genres.length > 0 && (
                            <span className="hidden sm:inline">
                              · {item.genres.slice(0, 2).join(", ")}
                            </span>
                          )}
                        </div>
                      </div>
                    </div>
                    <span
                      className={cn(
                        "inline-flex shrink-0 items-center gap-1.5 rounded-md border px-2 py-0.5 text-[11px] font-medium",
                        st.tone,
                      )}
                    >
                      <StatusIcon
                        className="h-3 w-3 shrink-0"
                        strokeWidth={1.75}
                      />
                      <span>{st.label}</span>
                    </span>
                  </Command.Item>
                );
              })
              )}
            </>
          )}

          {(activeTab === "movie" || activeTab === "tv") && (
            <>
              {!query.trim() ? (
                <div className="py-10 text-center text-sm text-[hsl(var(--muted-foreground))]">
                  Type to search TMDB {activeTab === "movie" ? "movies" : "shows"}...
                </div>
              ) : !isSearching && tmdbItems.length === 0 ? (
                <div className="py-10 text-center text-sm text-[hsl(var(--muted-foreground))]">
                  No TMDB {activeTab === "movie" ? "movies" : "shows"} found for "{query.trim()}"
                </div>
              ) : (
                tmdbItems.map((item) => (
                  <Command.Item
                    key={`${item.media_type}-${item.tmdb_id}`}
                    value={`${item.title}-${item.tmdb_id}`}
                    onSelect={() => {
                      if (item.in_library_id) {
                        const found = items.find((i) => i.id === item.in_library_id);
                        if (found) {
                          onSelect(found);
                          onOpenChange(false);
                          return;
                        }
                      }
                      onOpenDiscoverDetail({
                        tmdbId: item.tmdb_id,
                        mediaType: item.media_type,
                        title: item.title,
                        year: item.year,
                        posterSrc: item.poster_url,
                        overview: item.overview,
                        director: item.director,
                        genres: item.genres,
                        runtime: item.runtime,
                        inLibraryId: item.in_library_id,
                      });
                      onOpenChange(false);
                    }}
                    className="flex items-center justify-between gap-3 rounded-xl px-3 py-2 text-sm aria-selected:bg-[hsl(var(--accent))] cursor-pointer"
                  >
                    <div className="flex items-center gap-3.5 min-w-0">
                      <div className="h-14 w-10 shrink-0 overflow-hidden rounded-md border border-[hsl(var(--border))] bg-zinc-900 flex items-center justify-center">
                        {item.poster_url ? (
                          <img
                            src={item.poster_url}
                            alt={item.title}
                            className="h-full w-full object-cover"
                          />
                        ) : item.media_type === "tv" ? (
                          <Tv className="h-4 w-4 text-[hsl(var(--muted-foreground))]" />
                        ) : (
                          <Film className="h-4 w-4 text-[hsl(var(--muted-foreground))]" />
                        )}
                      </div>
                      <div className="min-w-0">
                        <div className="flex items-center gap-2 truncate tabular-nums">
                          <span className="font-medium truncate">
                            {item.title}
                          </span>
                          {item.year && (
                            <span className="text-xs text-[hsl(var(--muted-foreground))]">
                              ({item.year})
                            </span>
                          )}
                        </div>
                        <div className="mt-0.5 flex items-center gap-2 text-xs text-[hsl(var(--muted-foreground))] truncate">
                          <span>
                            {item.media_type === "tv" ? "TV Show" : "Movie"}
                          </span>
                          {item.director && <span>· {item.director}</span>}
                          {item.genres.length > 0 && (
                            <span className="hidden sm:inline">
                              · {item.genres.slice(0, 2).join(", ")}
                            </span>
                          )}
                        </div>
                      </div>
                    </div>
                    {item.in_library_id && (
                      <span className="inline-flex shrink-0 items-center rounded-md border border-emerald-500/30 bg-emerald-500/10 px-2 py-0.5 text-[11px] font-medium text-emerald-300">
                        {item.on_disk ? "On Disk" : "In Tracker"}
                      </span>
                    )}
                  </Command.Item>
                ))
              )}
            </>
          )}

          {activeTab === "person" && (
            <>
              {!query.trim() ? (
                <div className="py-10 text-center text-sm text-[hsl(var(--muted-foreground))]">
                  Type a director, actor, or creator name...
                </div>
              ) : !isSearching && tmdbPeople.length === 0 ? (
                <div className="py-10 text-center text-sm text-[hsl(var(--muted-foreground))]">
                  No people found for "{query.trim()}"
                </div>
              ) : (
                tmdbPeople.map((person) => (
                  <Command.Item
                    key={person.tmdb_id}
                    value={`${person.name}-${person.tmdb_id}`}
                    onSelect={() => {
                      onOpenDirector(person.name);
                      onOpenChange(false);
                    }}
                    className="flex items-center justify-between gap-3 rounded-xl px-3 py-2 text-sm aria-selected:bg-[hsl(var(--accent))] cursor-pointer"
                  >
                    <div className="flex items-center gap-3.5 min-w-0">
                      <div className="h-12 w-12 shrink-0 overflow-hidden rounded-full border border-[hsl(var(--border))] bg-zinc-900 flex items-center justify-center">
                        {person.profile_url ? (
                          <img
                            src={person.profile_url}
                            alt={person.name}
                            className="h-full w-full object-cover"
                          />
                        ) : (
                          <User className="h-5 w-5 text-[hsl(var(--muted-foreground))]" />
                        )}
                      </div>
                      <div className="min-w-0">
                        <div className="font-medium truncate">{person.name}</div>
                        <div className="mt-0.5 flex items-center gap-2 text-xs text-[hsl(var(--muted-foreground))] truncate">
                          {person.department && (
                            <span className="text-amber-400">
                              {person.department}
                            </span>
                          )}
                          {person.known_for.length > 0 && (
                            <span className="truncate">
                              · {person.known_for.join(", ")}
                            </span>
                          )}
                        </div>
                      </div>
                    </div>
                  </Command.Item>
                ))
              )}
            </>
          )}
        </Command.List>
      </Command>
    </div>
  );
}
