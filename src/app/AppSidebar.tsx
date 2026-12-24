import type { Dispatch, SetStateAction } from "react";
import {
  Bell,
  Bookmark,
  CalendarDays,
  ChartPie,
  CheckCheck,
  ChevronDown,
  ChevronRight,
  CircleDashed,
  Compass,
  Download,
  Film,
  Home as HomeIcon,
  LayoutList,
  ListPlus,
  PauseCircle,
  Play,
  Plus,
  RotateCcw,
  Search,
  Settings,
  Tv,
  User,
  XCircle,
} from "lucide-react";
import { useQuery } from "@tanstack/react-query";
import { Button } from "@/components/ui/button";
import { PlannedPriorityIcon, TierIcon } from "@/components/ui/tier-badge";
import { Tooltip } from "@/components/ui/tooltip";
import type { EntryComposerTarget } from "@/components/EntryComposerDialog";
import { api } from "@/lib/api";
import { TIERS, TIER_CONFIG } from "@/lib/tiers";
import { cn } from "@/lib/utils";
import type { AppSettings, MediaItem, Tier, WantToDownloadItem } from "@/types";
import { MOOD_PAGES, type MediaTypeFilter, type NavTab } from "./appHelpers";

interface AppSidebarProps {
  allItems: MediaItem[];
  unreadNotifications: WantToDownloadItem[];
  tab: NavTab;
  selectedId: number | null;
  switchTab: (nextTab: NavTab, nextStatus?: string, nextMood?: string) => void;
  setCmdOpen: Dispatch<SetStateAction<boolean>>;
  setLogTarget: Dispatch<SetStateAction<EntryComposerTarget | null>>;
  setGlobalLogOpen: Dispatch<SetStateAction<boolean>>;
  priorityCounts: { up_next: number; high: number; normal: number };
  priorityOpen: boolean;
  setPriorityOpen: (updater: boolean | ((prev: boolean) => boolean)) => void;
  sidebarCounts: Record<
    | "all"
    | "planned"
    | "favorites"
    | "in_progress"
    | "completed"
    | "revisit"
    | "on_hold"
    | "dropped"
    | "untracked",
    number
  >;
  libraryOpen: boolean;
  setLibraryOpen: (updater: boolean | ((prev: boolean) => boolean)) => void;
  /** Collapsible Library group (Movies, Shows, Directors, Diary, Entries, Lists, Stats). */
  browseOpen: boolean;
  setBrowseOpen: (updater: boolean | ((prev: boolean) => boolean)) => void;
  mood: string;
  watchStatus: string;
  setLibraryType: Dispatch<SetStateAction<MediaTypeFilter>>;
  isLibraryTypePage: boolean;
  libraryType: MediaTypeFilter;
  directorTarget: string | null;
  libraryMediaTypeFilter: MediaTypeFilter;
  setSelectedListId: Dispatch<SetStateAction<number | null>>;
  tierCounts: Record<Tier | "unrated", number>;
  tiersOpen: boolean;
  setTiersOpen: (updater: boolean | ((prev: boolean) => boolean)) => void;
  settings: AppSettings | undefined;
  moodsOpen: boolean;
  setMoodsOpen: (updater: boolean | ((prev: boolean) => boolean)) => void;
  moodCounts: Record<
    "all" | "light" | "heavy" | "intense" | "curious" | "uncategorized",
    number
  >;
}

export function AppSidebar({
  allItems,
  unreadNotifications,
  tab,
  selectedId,
  switchTab,
  setCmdOpen,
  setLogTarget,
  setGlobalLogOpen,
  priorityCounts,
  priorityOpen,
  setPriorityOpen,
  sidebarCounts,
  libraryOpen,
  setLibraryOpen,
  browseOpen,
  setBrowseOpen,
  mood,
  watchStatus,
  setLibraryType,
  isLibraryTypePage,
  libraryType,
  directorTarget,
  libraryMediaTypeFilter,
  setSelectedListId,
  tierCounts,
  tiersOpen,
  setTiersOpen,
  settings,
  moodsOpen,
  setMoodsOpen,
  moodCounts,
}: AppSidebarProps) {
  // Sidebar counts share the query keys used by EntriesView / DiaryView /
  // ListsView so entry and list mutations refresh the sidebar automatically.
  const { data: entryCount = 0 } = useQuery({
    queryKey: ["entries", "all", "all", "all", "all", "newest"],
    queryFn: () =>
      api.listAllEntries({
        media_type: "all",
        entry_type: "all",
        status: undefined,
        tier: "all",
        sort_by: "newest",
      }),
    select: (entries) => entries.length,
  });
  const { data: listCount = 0 } = useQuery({
    queryKey: ["custom-lists"],
    queryFn: () => api.listCustomLists(),
    select: (lists) => lists.length,
  });
  return (
    <aside className="flex w-[272px] shrink-0 flex-col border-r border-[hsl(var(--border))] bg-[hsl(var(--sidebar))]">
      {/* Sidebar Quick Search + Add Entry (+) */}
      <div className="flex h-16 shrink-0 items-center gap-2 border-b border-[hsl(var(--border))] px-3">
        <button
          type="button"
          onClick={() => setCmdOpen(true)}
          className="flex h-9 min-w-0 flex-1 items-center justify-between rounded-lg border border-[hsl(var(--border))] bg-[hsl(var(--card))] px-3 text-sm text-[hsl(var(--muted-foreground))] transition-colors duration-150 hover:border-white/15 hover:text-[hsl(var(--foreground))] cursor-pointer"
        >
          <span className="flex items-center gap-2.5">
            <Search className="h-4 w-4 shrink-0" strokeWidth={1.5} />
            <span>Search</span>
          </span>
          <span className="flex items-center gap-1">
            <kbd className="flex h-5 items-center justify-center rounded border border-[hsl(var(--border))] bg-[hsl(var(--background))] px-1.5 font-mono text-[10px] text-[hsl(var(--muted-foreground))]">
              Ctrl
            </kbd>
            <kbd className="flex h-5 min-w-5 items-center justify-center rounded border border-[hsl(var(--border))] bg-[hsl(var(--background))] px-1 font-mono text-[10px] text-[hsl(var(--muted-foreground))]">
              K
            </kbd>
          </span>
        </button>
        <Tooltip content="Add Entry (Log / Review)" side="bottom">
          <Button
            type="button"
            size="icon"
            aria-label="Add Entry"
            className="h-9 w-[45px] shrink-0"
            onClick={() => {
              setLogTarget(null);
              setGlobalLogOpen(true);
            }}
          >
            <Plus className="h-4 w-4" />
          </Button>
        </Tooltip>
      </div>

      {/* Utility Icon Row: Home, Discover, Notifying, Downloads, Settings */}
      <div className="grid h-16 shrink-0 grid-cols-5 items-center gap-1.5 border-b border-[hsl(var(--border))] px-3">
        {(
          [
            {
              id: "home" as const,
              label: "Home",
              Icon: HomeIcon,
              badge: 0,
              highlight: false,
            },
            {
              id: "discover" as const,
              label: "Discover",
              Icon: Compass,
              badge: 0,
              highlight: false,
            },
            {
              id: "wishlist" as const,
              label: "Notifying",
              Icon: Bell,
              badge: unreadNotifications.length,
              highlight: unreadNotifications.length > 0,
            },
            {
              id: "downloads" as const,
              label: "Downloads",
              Icon: Download,
              badge: 0,
              highlight: false,
            },
            {
              id: "settings" as const,
              label: "Settings",
              Icon: Settings,
              badge: 0,
              highlight: false,
            },
          ] as const
        ).map(({ id, label, Icon, badge, highlight }) => {
          const active = tab === id && selectedId === null;
          return (
            <Tooltip key={id} content={label} side="bottom">
              <button
                type="button"
                aria-label={label}
                onClick={() => switchTab(id)}
                className={cn(
                  "relative flex h-9 w-full items-center justify-center rounded-lg border transition-colors duration-150 cursor-pointer",
                  active
                    ? "border-white/15 bg-gradient-to-b from-white/[0.08] to-white/[0.03] text-[hsl(var(--foreground))] shadow-[inset_0_1px_0_rgba(255,255,255,0.06)]"
                    : "border-[hsl(var(--border))] bg-[hsl(var(--card))]/50 text-[hsl(var(--muted-foreground))] hover:border-white/15 hover:bg-[hsl(var(--accent))]/50 hover:text-[hsl(var(--foreground))]",
                )}
              >
                <Icon className="h-4 w-4 shrink-0" strokeWidth={1.5} />
                {badge > 0 && (
                  <span
                    className={cn(
                      "absolute right-1.5 top-1 flex h-3.5 min-w-3.5 items-center justify-center rounded-full px-1 font-mono text-[9px] font-semibold leading-none tabular-nums",
                      highlight
                        ? "bg-sky-500 text-zinc-950"
                        : "bg-white/15 text-[hsl(var(--foreground))]",
                    )}
                  >
                    {badge > 99 ? "99+" : badge}
                  </span>
                )}
              </button>
            </Tooltip>
          );
        })}
      </div>

      <nav className="flex-1 overflow-y-auto px-3 py-4 [scrollbar-gutter:stable]">
          {/* Priority */}
        <div className="space-y-0.5">
            <button
              type="button"
              onClick={() => setPriorityOpen((o) => !o)}
              className="flex w-full items-center justify-between px-3 py-1 text-[11px] font-semibold uppercase tracking-wider text-[hsl(var(--muted-foreground))] hover:text-[hsl(var(--foreground))] cursor-pointer"
            >
              <span>Priority</span>
              {priorityOpen ? (
                <ChevronDown className="h-3.5 w-3.5" />
              ) : (
                <ChevronRight className="h-3.5 w-3.5" />
              )}
            </button>
            {priorityOpen && (
              <div className="space-y-0.5">
                {(
                  [
                    { id: "prio_up_next", prio: "up_next", label: "Up Next", count: priorityCounts.up_next, color: "text-amber-400" },
                    { id: "prio_high", prio: "high", label: "High Priority", count: priorityCounts.high, color: "text-amber-400" },
                    { id: "prio_normal", prio: "normal", label: "Someday", count: priorityCounts.normal, color: "text-amber-400" },
                  ] as const
                ).map(({ id, prio, label, count, color }) => (
                  <button
                    key={id}
                    onClick={() => switchTab("library", id, "all")}
                    className={cn(
                      "flex h-9 w-full items-center justify-between rounded-lg border px-3 text-sm font-medium transition-colors duration-150 cursor-pointer",
                      tab === "library" && watchStatus === id && mood === "all" && selectedId === null
                        ? "border-white/[0.06] bg-gradient-to-b from-white/[0.06] to-white/[0.02] text-[hsl(var(--foreground))] shadow-[inset_0_1px_0_rgba(255,255,255,0.06)]"
                        : "border-transparent text-[hsl(var(--muted-foreground))] hover:bg-[hsl(var(--accent))]/50 hover:text-[hsl(var(--foreground))]",
                    )}
                  >
                    <span className="flex items-center gap-2.5">
                      <PlannedPriorityIcon priority={prio} className={cn("h-4 w-4 shrink-0", color)} />
                      <span>{label}</span>
                    </span>
                    <span className="font-mono text-xs text-[hsl(var(--muted-foreground))] tabular-nums">
                      {count}
                    </span>
                  </button>
                ))}
              </div>
            )}
          </div>

        {/* Status */}
        <div className="space-y-0.5 pt-3">
          <button
            type="button"
            onClick={() => setLibraryOpen((o) => !o)}
            className="flex w-full items-center justify-between px-3 py-1 text-[11px] font-semibold uppercase tracking-wider text-[hsl(var(--muted-foreground))] hover:text-[hsl(var(--foreground))] cursor-pointer"
          >
            <span>Status</span>
            {libraryOpen ? (
              <ChevronDown className="h-3.5 w-3.5" />
            ) : (
              <ChevronRight className="h-3.5 w-3.5" />
            )}
          </button>
          {libraryOpen && (
            <div className="space-y-0.5">
            {(
              [
                { id: "planned", label: "Planned", Icon: Bookmark, color: "text-amber-400" },
                { id: "in_progress", label: "Active", Icon: Play, color: "text-sky-400" },
                { id: "completed", label: "Completed", Icon: CheckCheck, color: "text-[#4cc38a]" },
                { id: "revisit", label: "To Revisit", Icon: RotateCcw, color: "text-teal-400" },
                { id: "on_hold", label: "On Hold", Icon: PauseCircle, color: "text-violet-400" },
                { id: "dropped", label: "Dropped", Icon: XCircle, color: "text-rose-400/80" },
                { id: "untracked", label: "Untracked", Icon: CircleDashed, color: "text-[hsl(var(--muted-foreground))]" },
              ] as const
            ).map(({ id, label, Icon, color }) => (
              <button
                key={id}
                onClick={() => switchTab("library", id, "all")}
                className={cn(
                  "flex h-9 w-full items-center justify-between rounded-lg border px-3 text-sm font-medium transition-colors duration-150 cursor-pointer",
                  tab === "library" && watchStatus === id && mood === "all" && selectedId === null
                    ? "border-white/[0.06] bg-gradient-to-b from-white/[0.06] to-white/[0.02] text-[hsl(var(--foreground))] shadow-[inset_0_1px_0_rgba(255,255,255,0.06)]"
                    : "border-transparent text-[hsl(var(--muted-foreground))] hover:bg-[hsl(var(--accent))]/50 hover:text-[hsl(var(--foreground))]",
                )}
              >
                <span className="flex items-center gap-2.5">
                  <Icon className={cn("h-4 w-4 shrink-0", color)} strokeWidth={1.5} />
                  <span>{label}</span>
                </span>
                <span className="font-mono text-xs text-[hsl(var(--muted-foreground))] tabular-nums">
                  {sidebarCounts[id]}
                </span>
              </button>
            ))}
            </div>
          )}
        </div>

        {/* Library (Movies, Shows, Directors, Diary, Entries, Lists, Stats) */}
        <div className="space-y-0.5 pt-3">
          <button
            type="button"
            onClick={() => setBrowseOpen((o) => !o)}
            aria-expanded={browseOpen}
            className="flex w-full items-center justify-between px-3 py-1 text-[11px] font-semibold uppercase tracking-wider text-[hsl(var(--muted-foreground))] hover:text-[hsl(var(--foreground))] cursor-pointer"
          >
            <span>Library</span>
            {browseOpen ? (
              <ChevronDown className="h-3.5 w-3.5" />
            ) : (
              <ChevronRight className="h-3.5 w-3.5" />
            )}
          </button>
          {browseOpen && (
          <>
          <button
            onClick={() => {
              setLibraryType("movie");
              switchTab("library", "all", "all");
            }}
            className={cn(
              "flex h-9 w-full items-center justify-between rounded-lg border px-3 text-sm font-medium transition-colors duration-150 cursor-pointer",
              isLibraryTypePage && libraryType === "movie" && selectedId === null
                ? "border-white/[0.06] bg-gradient-to-b from-white/[0.06] to-white/[0.02] text-[hsl(var(--foreground))] shadow-[inset_0_1px_0_rgba(255,255,255,0.06)]"
                : "border-transparent text-[hsl(var(--muted-foreground))] hover:bg-[hsl(var(--accent))]/50 hover:text-[hsl(var(--foreground))]",
            )}
          >
            <span className="flex items-center gap-2.5">
              <Film className="h-4 w-4 shrink-0" strokeWidth={1.5} />
              <span>Movies</span>
            </span>
            <span className="font-mono text-xs text-[hsl(var(--muted-foreground))] tabular-nums">
              {allItems.filter((i) => i.media_type === "movie").length}
            </span>
          </button>

          <button
            onClick={() => {
              setLibraryType("tv");
              switchTab("library", "all", "all");
            }}
            className={cn(
              "flex h-9 w-full items-center justify-between rounded-lg border px-3 text-sm font-medium transition-colors duration-150 cursor-pointer",
              isLibraryTypePage && libraryType === "tv" && selectedId === null
                ? "border-white/[0.06] bg-gradient-to-b from-white/[0.06] to-white/[0.02] text-[hsl(var(--foreground))] shadow-[inset_0_1px_0_rgba(255,255,255,0.06)]"
                : "border-transparent text-[hsl(var(--muted-foreground))] hover:bg-[hsl(var(--accent))]/50 hover:text-[hsl(var(--foreground))]",
            )}
          >
            <span className="flex items-center gap-2.5">
              <Tv className="h-4 w-4 shrink-0" strokeWidth={1.5} />
              <span>Shows</span>
            </span>
            <span className="font-mono text-xs text-[hsl(var(--muted-foreground))] tabular-nums">
              {allItems.filter((i) => i.media_type === "tv").length}
            </span>
          </button>

          <button
            onClick={() => switchTab("directors")}
            className={cn(
              "flex h-9 w-full items-center justify-between rounded-lg border px-3 text-sm font-medium transition-colors duration-150 cursor-pointer",
              tab === "directors" && selectedId === null && directorTarget === null
                ? "border-white/[0.06] bg-gradient-to-b from-white/[0.06] to-white/[0.02] text-[hsl(var(--foreground))] shadow-[inset_0_1px_0_rgba(255,255,255,0.06)]"
                : "border-transparent text-[hsl(var(--muted-foreground))] hover:bg-[hsl(var(--accent))]/50 hover:text-[hsl(var(--foreground))]",
            )}
          >
            <span className="flex items-center gap-2.5">
              <User className="h-4 w-4 shrink-0" strokeWidth={1.5} />
              <span>Directors</span>
            </span>
            <span className="font-mono text-xs text-[hsl(var(--muted-foreground))] tabular-nums">
              {(() => {
                const s = new Set<string>();
                for (const i of allItems) {
                  if (libraryMediaTypeFilter !== "all" && i.media_type !== libraryMediaTypeFilter) continue;
                  if (!i.director) continue;
                  for (const d of i.director.split(",")) {
                    const t = d.trim();
                    if (t) s.add(t);
                  }
                }
                return s.size;
              })()}
            </span>
          </button>

          <button
            onClick={() => switchTab("diary")}
            className={cn(
              "flex h-9 w-full items-center justify-between rounded-lg border px-3 text-sm font-medium transition-colors duration-150 cursor-pointer",
              tab === "diary" && selectedId === null
                ? "border-white/[0.06] bg-gradient-to-b from-white/[0.06] to-white/[0.02] text-[hsl(var(--foreground))] shadow-[inset_0_1px_0_rgba(255,255,255,0.06)]"
                : "border-transparent text-[hsl(var(--muted-foreground))] hover:bg-[hsl(var(--accent))]/50 hover:text-[hsl(var(--foreground))]",
            )}
          >
            <span className="flex items-center gap-2.5">
              <CalendarDays className="h-4 w-4 shrink-0 text-emerald-400" strokeWidth={1.5} />
              <span>Diary</span>
            </span>
            <span className="font-mono text-xs text-[hsl(var(--muted-foreground))] tabular-nums">
              {entryCount}
            </span>
          </button>

          <button
            onClick={() => switchTab("entries")}
            className={cn(
              "flex h-9 w-full items-center justify-between rounded-lg border px-3 text-sm font-medium transition-colors duration-150 cursor-pointer",
              tab === "entries" && selectedId === null
                ? "border-white/[0.06] bg-gradient-to-b from-white/[0.06] to-white/[0.02] text-[hsl(var(--foreground))] shadow-[inset_0_1px_0_rgba(255,255,255,0.06)]"
                : "border-transparent text-[hsl(var(--muted-foreground))] hover:bg-[hsl(var(--accent))]/50 hover:text-[hsl(var(--foreground))]",
            )}
          >
            <span className="flex items-center gap-2.5">
              <LayoutList className="h-4 w-4 shrink-0 text-sky-400" strokeWidth={1.5} />
              <span>Entries</span>
            </span>
            <span className="font-mono text-xs text-[hsl(var(--muted-foreground))] tabular-nums">
              {entryCount}
            </span>
          </button>

          <button
            onClick={() => {
              setSelectedListId(null);
              switchTab("lists");
            }}
            className={cn(
              "flex h-9 w-full items-center justify-between rounded-lg border px-3 text-sm font-medium transition-colors duration-150 cursor-pointer",
              tab === "lists" && selectedId === null
                ? "border-white/[0.06] bg-gradient-to-b from-white/[0.06] to-white/[0.02] text-[hsl(var(--foreground))] shadow-[inset_0_1px_0_rgba(255,255,255,0.06)]"
                : "border-transparent text-[hsl(var(--muted-foreground))] hover:bg-[hsl(var(--accent))]/50 hover:text-[hsl(var(--foreground))]",
            )}
          >
            <span className="flex items-center gap-2.5">
              <ListPlus className="h-4 w-4 shrink-0 text-amber-400" strokeWidth={1.5} />
              <span>Lists</span>
            </span>
            <span className="font-mono text-xs text-[hsl(var(--muted-foreground))] tabular-nums">
              {listCount}
            </span>
          </button>

          <button
            onClick={() => switchTab("stats")}
            className={cn(
              "flex h-9 w-full items-center gap-2.5 rounded-lg border px-3 text-sm font-medium transition-colors duration-150 cursor-pointer",
              tab === "stats" && selectedId === null
                ? "border-white/[0.06] bg-gradient-to-b from-white/[0.06] to-white/[0.02] text-[hsl(var(--foreground))] shadow-[inset_0_1px_0_rgba(255,255,255,0.06)]"
                : "border-transparent text-[hsl(var(--muted-foreground))] hover:bg-[hsl(var(--accent))]/50 hover:text-[hsl(var(--foreground))]",
            )}
          >
            <ChartPie className="h-4 w-4 shrink-0 text-violet-400" strokeWidth={1.5} />
            <span>Stats</span>
          </button>
          </>
          )}
        </div>

        <div className="space-y-0.5">
          {/* Tiers */}
          <div className="space-y-0.5 pt-3">
            <button
              type="button"
              onClick={() => setTiersOpen((o) => !o)}
              className="flex w-full items-center justify-between px-3 py-1 text-[11px] font-semibold uppercase tracking-wider text-[hsl(var(--muted-foreground))] hover:text-[hsl(var(--foreground))] cursor-pointer"
            >
              <span>Tiers</span>
              {tiersOpen ? (
                <ChevronDown className="h-3.5 w-3.5" />
              ) : (
                <ChevronRight className="h-3.5 w-3.5" />
              )}
            </button>
            {tiersOpen && (
              <div className="space-y-0.5">
                {TIERS.map((tierKey) => {
                  const cfg = TIER_CONFIG[tierKey];
                  const id = `tier_${tierKey}`;
                  return (
                    <button
                      key={tierKey}
                      onClick={() => switchTab("library", id, "all")}
                      className={cn(
                        "flex h-9 w-full items-center justify-between rounded-lg border px-3 text-sm font-medium transition-colors duration-150 cursor-pointer",
                        tab === "library" && watchStatus === id && mood === "all" && selectedId === null
                          ? "border-white/[0.06] bg-gradient-to-b from-white/[0.06] to-white/[0.02] text-[hsl(var(--foreground))] shadow-[inset_0_1px_0_rgba(255,255,255,0.06)]"
                          : "border-transparent text-[hsl(var(--muted-foreground))] hover:bg-[hsl(var(--accent))]/50 hover:text-[hsl(var(--foreground))]",
                      )}
                    >
                      <span className="flex items-center gap-2.5">
                        <TierIcon tier={tierKey} className="h-3.5 w-3.5 shrink-0" />
                        <span>{cfg.label}</span>
                      </span>
                      <span className="font-mono text-xs text-[hsl(var(--muted-foreground))] tabular-nums">
                        {tierCounts[tierKey]}
                      </span>
                    </button>
                  );
                })}
                <button
                  onClick={() => switchTab("library", "tier_unrated", "all")}
                  className={cn(
                    "flex h-9 w-full items-center justify-between rounded-lg border px-3 text-sm font-medium transition-colors duration-150 cursor-pointer",
                    tab === "library" && watchStatus === "tier_unrated" && mood === "all" && selectedId === null
                      ? "border-white/[0.06] bg-gradient-to-b from-white/[0.06] to-white/[0.02] text-[hsl(var(--foreground))] shadow-[inset_0_1px_0_rgba(255,255,255,0.06)]"
                      : "border-transparent text-[hsl(var(--muted-foreground))] hover:bg-[hsl(var(--accent))]/50 hover:text-[hsl(var(--foreground))]",
                  )}
                >
                  <span className="flex items-center gap-2.5">
                    <CircleDashed className="h-3.5 w-3.5 shrink-0 text-[hsl(var(--muted-foreground))]" strokeWidth={1.5} />
                    <span>Unrated</span>
                  </span>
                  <span className="font-mono text-xs text-[hsl(var(--muted-foreground))] tabular-nums">
                    {tierCounts.unrated}
                  </span>
                </button>
              </div>
            )}
          </div>

          {/* Moods (optional, hidden unless enabled in Settings) */}
          {settings?.show_mood_filter && (
          <div className="space-y-0.5 pt-3">
            <button
              type="button"
              onClick={() => setMoodsOpen((o) => !o)}
              className="flex w-full items-center justify-between px-3 py-1 text-[11px] font-semibold uppercase tracking-wider text-[hsl(var(--muted-foreground))] hover:text-[hsl(var(--foreground))] cursor-pointer"
            >
              <span>Moods</span>
              {moodsOpen ? (
                <ChevronDown className="h-3.5 w-3.5" />
              ) : (
                <ChevronRight className="h-3.5 w-3.5" />
              )}
            </button>
            {moodsOpen &&
              MOOD_PAGES.map(({ id, label, hint, Icon, color }) => {
                const active = tab === "library" && mood === id && selectedId === null;
                return (
                  <Tooltip key={id} content={hint} side="right" className="w-full">
                    <button
                      onClick={() => switchTab("library", undefined, active ? "all" : id)}
                      className={cn(
                        "flex h-9 w-full items-center justify-between rounded-lg border px-3 text-sm font-medium transition-colors duration-150 cursor-pointer",
                        active
                          ? "border-white/[0.06] bg-gradient-to-b from-white/[0.06] to-white/[0.02] text-[hsl(var(--foreground))] shadow-[inset_0_1px_0_rgba(255,255,255,0.06)]"
                          : "border-transparent text-[hsl(var(--muted-foreground))] hover:bg-[hsl(var(--accent))]/50 hover:text-[hsl(var(--foreground))]",
                      )}
                    >
                      <span className="flex items-center gap-2.5">
                        <Icon className={cn("h-4 w-4 shrink-0", color)} strokeWidth={1.5} />
                        <span>{label}</span>
                      </span>
                      <span className="font-mono text-xs text-[hsl(var(--muted-foreground))] tabular-nums">
                        {moodCounts[id]}
                      </span>
                    </button>
                  </Tooltip>
                );
              })}
          </div>
          )}
        </div>
      </nav>
    </aside>
  );
}
