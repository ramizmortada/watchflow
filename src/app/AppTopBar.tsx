import type { Dispatch, ReactNode, RefObject, SetStateAction } from "react";
import type { QueryClient } from "@tanstack/react-query";
import {
  AppWindow,
  BarChart3,
  Bell,
  Bookmark,
  CalendarDays,
  CheckCheck,
  ChevronLeft,
  ChevronRight,
  CircleDashed,
  Compass,
  Dices,
  Download,
  Film,
  FolderOpen,
  FolderPlus,
  Gamepad2,
  Home as HomeIcon,
  Layers,
  LayoutList,
  Library,
  ListPlus,
  MessageSquare,
  PauseCircle,
  Play,
  RefreshCw,
  RotateCcw,
  Settings,
  Tv,
  User,
  X,
  XCircle,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { PlannedPriorityIcon, TierIcon } from "@/components/ui/tier-badge";
import { Tooltip } from "@/components/ui/tooltip";
import { api, localImageUrl } from "@/lib/api";
import { TIERS, TIER_CONFIG } from "@/lib/tiers";
import { cn } from "@/lib/utils";
import type {
  CustomListSummary,
  DiscoverDetailTarget,
  MediaItem,
  WantToDownloadItem,
} from "@/types";
import {
  MOOD_PAGES,
  type DownloadsTypeFilter,
  type MediaTypeFilter,
  type NavEntry,
  type NavTab,
} from "./appHelpers";

interface AppTopBarProps {
  navIndex: number;
  goBack: () => void;
  goForward: () => void;
  navHistory: NavEntry[];
  refreshingPage: boolean;
  handleRefreshPage: () => void;
  selectedId: number | null;
  discoverDetailTarget: DiscoverDetailTarget | null;
  directorTarget: string | null;
  tab: NavTab;
  selectedListId: number | null;
  activeListSummary: CustomListSummary | null;
  watchStatus: string;
  mood: string;
  libraryType: MediaTypeFilter;
  downloadsTypeFilter: DownloadsTypeFilter;
  setDownloadsTypeFilter: Dispatch<SetStateAction<DownloadsTypeFilter>>;
  mediaTypeFilter: MediaTypeFilter;
  setMediaTypeFilter: Dispatch<SetStateAction<MediaTypeFilter>>;
  allItems: MediaItem[];
  filteredItems: MediaItem[];
  setAddFolderOpen: Dispatch<SetStateAction<boolean>>;
  handleRandomPick: () => void;
  notifRef: RefObject<HTMLDivElement | null>;
  notifOpen: boolean;
  setNotifOpen: Dispatch<SetStateAction<boolean>>;
  unreadNotifications: WantToDownloadItem[];
  checkingNotifications: boolean;
  setCheckingNotifications: Dispatch<SetStateAction<boolean>>;
  queryClient: QueryClient;
  availableNotifications: WantToDownloadItem[];
  openDiscoverDetail: (target: DiscoverDetailTarget) => void;
  aiOpen: boolean;
  setAiOpen: Dispatch<SetStateAction<boolean>>;
  switchTab: (nextTab: NavTab, nextStatus?: string, nextMood?: string) => void;
}

export function AppTopBar({
  navIndex,
  goBack,
  goForward,
  navHistory,
  refreshingPage,
  handleRefreshPage,
  selectedId,
  discoverDetailTarget,
  directorTarget,
  tab,
  selectedListId,
  activeListSummary,
  watchStatus,
  mood,
  libraryType,
  downloadsTypeFilter,
  setDownloadsTypeFilter,
  mediaTypeFilter,
  setMediaTypeFilter,
  allItems,
  filteredItems,
  setAddFolderOpen,
  handleRandomPick,
  notifRef,
  notifOpen,
  setNotifOpen,
  unreadNotifications,
  checkingNotifications,
  setCheckingNotifications,
  queryClient,
  availableNotifications,
  openDiscoverDetail,
  aiOpen,
  setAiOpen,
  switchTab,
}: AppTopBarProps) {
  return (
    <header className="flex h-16 shrink-0 items-center justify-between gap-4 border-b border-[hsl(var(--border))] px-6">
      <div className="flex flex-1 min-w-0 items-center gap-3">
        <div className="flex shrink-0 items-center gap-1">
          <Tooltip content="Back" side="bottom">
            <Button
              type="button"
              variant="outline"
              size="icon"
              disabled={navIndex <= 0}
              onClick={goBack}
              aria-label="Back"
            >
              <ChevronLeft className="h-4 w-4" strokeWidth={1.5} />
            </Button>
          </Tooltip>
          <Tooltip content="Forward" side="bottom">
            <Button
              type="button"
              variant="outline"
              size="icon"
              disabled={navIndex >= navHistory.length - 1}
              onClick={goForward}
              aria-label="Forward"
            >
              <ChevronRight className="h-4 w-4" strokeWidth={1.5} />
            </Button>
          </Tooltip>
          <Tooltip
            content="Check availability for unchecked titles on this page"
            side="bottom"
          >
            <Button
              type="button"
              variant="outline"
              size="icon"
              disabled={refreshingPage}
              onClick={handleRefreshPage}
              aria-label="Check availability for unchecked titles on this page"
            >
              <RefreshCw
                className={cn("h-4 w-4", refreshingPage && "animate-spin")}
                strokeWidth={1.5}
              />
            </Button>
          </Tooltip>
        </div>
        {/* F1: current page name pill — same style as the title / person / list
            pills below; those replace it whenever one of them is active. */}
        {selectedId === null &&
          !discoverDetailTarget &&
          directorTarget === null &&
          !(tab === "lists" && selectedListId !== null && activeListSummary) && (() => {
            const muted = "text-[hsl(var(--muted-foreground))]";
            const mutedIcon = "h-3.5 w-3.5 shrink-0 text-[hsl(var(--muted-foreground))]";
            // Library filter pages (status, priority, tier) name the filter
            // in the pill instead of "Movies / Shows / Library", regardless
            // of mediaTypeFilter.
            const libraryPages: Record<string, { label: string; icon: ReactNode }> = {
              planned: {
                label: "Planned",
                icon: <Bookmark className="h-3.5 w-3.5 shrink-0 text-amber-400" strokeWidth={1.5} />,
              },
              in_progress: {
                label: "Active",
                icon: <Play className="h-3.5 w-3.5 shrink-0 text-sky-400" strokeWidth={1.5} />,
              },
              completed: {
                label: "Completed",
                icon: <CheckCheck className="h-3.5 w-3.5 shrink-0 text-[#4cc38a]" strokeWidth={1.5} />,
              },
              revisit: {
                label: "To Revisit",
                icon: <RotateCcw className="h-3.5 w-3.5 shrink-0 text-teal-400" strokeWidth={1.5} />,
              },
              on_hold: {
                label: "On Hold",
                icon: <PauseCircle className="h-3.5 w-3.5 shrink-0 text-violet-400" strokeWidth={1.5} />,
              },
              dropped: {
                label: "Dropped",
                icon: <XCircle className="h-3.5 w-3.5 shrink-0 text-rose-400/80" strokeWidth={1.5} />,
              },
              untracked: {
                label: "Untracked",
                icon: <CircleDashed className={mutedIcon} strokeWidth={1.5} />,
              },
              prio_up_next: {
                label: "Up Next",
                icon: (
                  <PlannedPriorityIcon
                    priority="up_next"
                    className="h-3.5 w-3.5 shrink-0 text-amber-400"
                  />
                ),
              },
              prio_high: {
                label: "High Priority",
                icon: (
                  <PlannedPriorityIcon
                    priority="high"
                    className="h-3.5 w-3.5 shrink-0 text-amber-400"
                  />
                ),
              },
              prio_normal: {
                label: "Someday",
                icon: (
                  <PlannedPriorityIcon
                    priority="normal"
                    className="h-3.5 w-3.5 shrink-0 text-amber-400"
                  />
                ),
              },
              tier_unrated: {
                label: "Unrated",
                icon: <CircleDashed className={mutedIcon} strokeWidth={1.5} />,
              },
            };
            for (const tierKey of TIERS) {
              libraryPages[`tier_${tierKey}`] = {
                label: TIER_CONFIG[tierKey].label,
                icon: <TierIcon tier={tierKey} className="h-3.5 w-3.5 shrink-0" />,
              };
            }
            const libraryPage =
              tab === "library" && watchStatus !== "all"
                ? libraryPages[watchStatus]
                : undefined;
            // Mood pages name the mood in the pill (same style as the
            // filter pages above); mood takes precedence over a stale
            // watchStatus filter that is not applied while a mood is active.
            const moodPage =
              tab === "library" && mood !== "all"
                ? (() => {
                    const def = MOOD_PAGES.find((m) => m.id === mood);
                    return def
                      ? {
                          label: def.label,
                          icon: (
                            <def.Icon
                              className={cn("h-3.5 w-3.5 shrink-0", def.color)}
                              strokeWidth={1.5}
                            />
                          ),
                        }
                      : undefined;
                  })()
                : undefined;
            const page: { label: string; icon: ReactNode } =
              moodPage ??
              libraryPage ??
              (tab === "home"
                ? { label: "Home", icon: <HomeIcon className={cn("h-3.5 w-3.5 shrink-0", muted)} /> }
                : tab === "discover"
                  ? { label: "Discover", icon: <Compass className={cn("h-3.5 w-3.5 shrink-0", muted)} /> }
                  : tab === "wishlist"
                    ? { label: "Notifying", icon: <Bell className={cn("h-3.5 w-3.5 shrink-0", muted)} /> }
                    : tab === "downloads"
                      ? { label: "Downloads", icon: <Download className={cn("h-3.5 w-3.5 shrink-0", muted)} /> }
                      : tab === "settings"
                        ? { label: "Settings", icon: <Settings className={cn("h-3.5 w-3.5 shrink-0", muted)} /> }
                        : tab === "directors"
                          ? { label: "Directors", icon: <User className={cn("h-3.5 w-3.5 shrink-0", muted)} /> }
                          : tab === "diary"
                            ? {
                                label: "Diary",
                                icon: <CalendarDays className="h-3.5 w-3.5 shrink-0 text-emerald-400" />,
                              }
                            : tab === "entries"
                              ? {
                                  label: "Entries",
                                  icon: <LayoutList className="h-3.5 w-3.5 shrink-0 text-sky-400" />,
                                }
                              : tab === "lists"
                                ? {
                                    label: "Lists",
                                    icon: <ListPlus className="h-3.5 w-3.5 shrink-0 text-amber-400" />,
                                  }
                                : tab === "stats"
                                  ? {
                                      label: "Stats",
                                      icon: <BarChart3 className="h-3.5 w-3.5 shrink-0 text-violet-400" />,
                                    }
                                  : libraryType === "movie"
                                    ? { label: "Movies", icon: <Film className={cn("h-3.5 w-3.5 shrink-0", muted)} /> }
                                    : libraryType === "tv"
                                      ? { label: "Shows", icon: <Tv className={cn("h-3.5 w-3.5 shrink-0", muted)} /> }
                                      : { label: "Library", icon: <Library className={cn("h-3.5 w-3.5 shrink-0", muted)} /> });
            return (
              <div className="flex min-w-0 items-center gap-2 rounded-lg border border-[hsl(var(--border))] bg-[hsl(var(--card))]/70 px-3 py-1.5">
                {page.icon}
                <span className="truncate text-sm font-medium text-[hsl(var(--foreground))]">
                  {page.label}
                </span>
              </div>
            );
          })()}
        {selectedId === null &&
          !discoverDetailTarget &&
          directorTarget === null &&
          tab === "downloads" && (
            <div
              role="group"
              aria-label="Download type"
              className="inline-flex h-9 shrink-0 items-center gap-0.5 rounded-lg border border-[hsl(var(--border))] bg-[hsl(var(--card))] p-1"
            >
              {(
                [
                  { id: "everything", label: "All Types", Icon: Layers, color: "text-[hsl(var(--muted-foreground))]" },
                  { id: "movie", label: "Movies", Icon: Film, color: "text-amber-400" },
                  { id: "tv", label: "TV Shows", Icon: Tv, color: "text-sky-400" },
                  { id: "game", label: "Games", Icon: Gamepad2, color: "text-violet-400" },
                  { id: "program", label: "Programs", Icon: AppWindow, color: "text-zinc-300" },
                  { id: "other", label: "Others", Icon: FolderOpen, color: "text-amber-400" },
                ] as const
              ).map(({ id, label, Icon, color }) => {
                const active = downloadsTypeFilter === id;
                return (
                  <Tooltip key={id} content={label} side="bottom">
                    <button
                      type="button"
                      title={label}
                      aria-label={label}
                      aria-pressed={active}
                      onClick={() => setDownloadsTypeFilter(id)}
                      className={cn(
                        "inline-flex h-7 w-8 items-center justify-center rounded-md transition-colors duration-150 cursor-pointer",
                        active
                          ? "bg-[hsl(var(--accent))] text-[hsl(var(--foreground))] shadow-sm"
                          : "hover:bg-[hsl(var(--accent))]/50",
                      )}
                    >
                      <Icon className={cn("h-3.5 w-3.5", color)} strokeWidth={1.5} />
                    </button>
                  </Tooltip>
                );
              })}
            </div>
          )}
        {selectedId === null &&
          !discoverDetailTarget &&
          tab !== "home" &&
          tab !== "directors" &&
          directorTarget === null &&
          tab !== "settings" &&
          tab !== "downloads" &&
          !(tab === "library" && watchStatus === "all" && mood === "all") && (
            <div
              role="group"
              aria-label="Media type"
              className="inline-flex h-9 shrink-0 items-center gap-0.5 rounded-lg border border-[hsl(var(--border))] bg-[hsl(var(--card))] p-1"
            >
              {(
                [
                  { id: "all", label: "All", Icon: Library },
                  { id: "movie", label: "Movies", Icon: Film },
                  { id: "tv", label: "Shows", Icon: Tv },
                ] as const
              ).map(({ id, label, Icon }) => {
                const active = mediaTypeFilter === id;
                return (
                  <Tooltip key={id} content={label} side="bottom">
                    <button
                      type="button"
                      title={label}
                      aria-label={label}
                      aria-pressed={active}
                      onClick={() => setMediaTypeFilter(id)}
                      className={cn(
                        "inline-flex h-7 w-8 items-center justify-center rounded-md transition-colors duration-150 cursor-pointer",
                        active
                          ? "bg-[hsl(var(--accent))] text-[hsl(var(--foreground))] shadow-sm"
                          : "text-[hsl(var(--muted-foreground))] hover:text-[hsl(var(--foreground))]",
                      )}
                    >
                      <Icon className="h-3.5 w-3.5" strokeWidth={1.5} />
                    </button>
                  </Tooltip>
                );
              })}
            </div>
          )}
        {selectedId === null && discoverDetailTarget === null && directorTarget !== null && (
          <div className="flex min-w-0 items-center gap-2 rounded-lg border border-[hsl(var(--border))] bg-[hsl(var(--card))]/70 px-3 py-1.5">
            <User className="h-3.5 w-3.5 shrink-0 text-[hsl(var(--muted-foreground))]" />
            <span className="truncate text-sm font-medium text-[hsl(var(--foreground))]">
              {directorTarget}
            </span>
          </div>
        )}
        {selectedId === null &&
          discoverDetailTarget === null &&
          directorTarget === null &&
          tab === "lists" &&
          selectedListId !== null &&
          activeListSummary && (
            <div className="flex min-w-0 items-center gap-2 rounded-lg border border-[hsl(var(--border))] bg-[hsl(var(--card))]/70 px-3 py-1.5">
              <ListPlus className="h-3.5 w-3.5 shrink-0 text-amber-400" />
              <span className="truncate text-sm font-medium text-[hsl(var(--foreground))]">
                {activeListSummary.name}
              </span>
            </div>
          )}
        {(selectedId !== null || discoverDetailTarget !== null) && (() => {
          const detailItem =
            selectedId !== null ? allItems.find((i) => i.id === selectedId) ?? null : null;
          const detailTitle = detailItem?.title ?? discoverDetailTarget?.title ?? null;
          const detailYear = detailItem?.year ?? discoverDetailTarget?.year ?? null;
          const detailType = detailItem?.media_type ?? discoverDetailTarget?.mediaType ?? null;
          if (!detailTitle) return null;
          return (
            <div className="flex min-w-0 items-center gap-2 rounded-lg border border-[hsl(var(--border))] bg-[hsl(var(--card))]/70 px-3 py-1.5">
              {detailType === "tv" ? (
                <Tv className="h-3.5 w-3.5 shrink-0 text-[hsl(var(--muted-foreground))]" />
              ) : (
                <Film className="h-3.5 w-3.5 shrink-0 text-[hsl(var(--muted-foreground))]" />
              )}
              <span className="truncate text-sm font-medium text-[hsl(var(--foreground))]">
                {detailTitle}
              </span>
              {detailYear && (
                <span className="shrink-0 text-xs text-[hsl(var(--muted-foreground))] tabular-nums">
                  ({detailYear})
                </span>
              )}
            </div>
          );
        })()}
      </div>

      <div className="flex items-center gap-2">
        <Tooltip content="Scan a specific folder as one Movie or Show" side="bottom">
          <Button
            variant="outline"
            onClick={() => setAddFolderOpen(true)}
          >
            <FolderPlus className="h-4 w-4" strokeWidth={1.5} />
            Import Title Folder
          </Button>
        </Tooltip>
        {filteredItems.length > 0 && tab !== "settings" && (
          <Button variant="outline" onClick={handleRandomPick}>
            <Dices className="h-4 w-4" strokeWidth={1.5} />
            Pick Something
          </Button>
        )}
        <div ref={notifRef} className="relative">
          <Tooltip content="Release Notifications" side="bottom">
            <Button
              variant={notifOpen ? "secondary" : "outline"}
              size="icon"
              onClick={() => setNotifOpen((v) => !v)}
              aria-label="Release Notifications"
              className="relative"
            >
              <Bell className="h-4 w-4" strokeWidth={1.5} />
              {unreadNotifications.length > 0 && (
                <span className="absolute -right-1 -top-1 flex h-4 min-w-[16px] items-center justify-center rounded-full bg-emerald-500 px-1 text-[10px] font-bold text-zinc-950">
                  {unreadNotifications.length > 9 ? "9+" : unreadNotifications.length}
                </span>
              )}
            </Button>
          </Tooltip>

          {notifOpen && (
            <div className="absolute right-0 top-11 z-50 w-80 overflow-hidden rounded-xl border border-[hsl(var(--border))] bg-[hsl(var(--popover))] shadow-2xl">
              <div className="flex items-center justify-between border-b border-[hsl(var(--border))] px-3.5 py-2.5">
                <span className="text-xs font-semibold text-[hsl(var(--foreground))]">
                  Notifications
                </span>
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    disabled={checkingNotifications}
                    onClick={async () => {
                      setCheckingNotifications(true);
                      try {
                        const updated = await api.refreshWishlistAvailability();
                        queryClient.setQueryData(["want-to-download"], updated);
                      } finally {
                        setCheckingNotifications(false);
                      }
                    }}
                    className="inline-flex items-center gap-1 text-[11px] text-zinc-400 hover:text-zinc-100 disabled:opacity-50"
                  >
                    <RefreshCw
                      className={cn("h-3 w-3", checkingNotifications && "animate-spin")}
                    />
                    Check
                  </button>
                  {unreadNotifications.length > 0 && (
                    <button
                      type="button"
                      onClick={async () => {
                        await api.markWishlistNotificationRead();
                        await queryClient.invalidateQueries({
                          queryKey: ["want-to-download"],
                        });
                      }}
                      className="text-[11px] text-emerald-400 hover:text-emerald-300 cursor-pointer"
                    >
                      Mark all read
                    </button>
                  )}
                  {availableNotifications.length > 0 && (
                    <button
                      type="button"
                      onClick={async () => {
                        await api.clearWishlistNotification();
                        await queryClient.invalidateQueries({
                          queryKey: ["want-to-download"],
                        });
                      }}
                      className="text-[11px] text-zinc-400 hover:text-zinc-100 cursor-pointer"
                    >
                      Clear all
                    </button>
                  )}
                </div>
              </div>

              <div className="max-h-80 overflow-y-auto divide-y divide-[hsl(var(--border))]">
                {availableNotifications.length === 0 ? (
                  <div className="px-4 py-8 text-center text-xs text-[hsl(var(--muted-foreground))]">
                    No available releases yet. Titles in Notifying will appear here when torrents are found.
                  </div>
                ) : (
                  availableNotifications.map((item) => {
                    const posterSrc = localImageUrl(item.poster_local_path);
                    return (
                      <div
                        key={`${item.tmdb_id}-${item.media_type}`}
                        className="group flex w-full items-center gap-1 pr-2 transition hover:bg-white/[0.05]"
                      >
                        <button
                          type="button"
                          onClick={async () => {
                            setNotifOpen(false);
                            if (!item.notified_read) {
                              await api.markWishlistNotificationRead(
                                item.tmdb_id ?? undefined,
                                item.media_type,
                              );
                              queryClient.invalidateQueries({
                                queryKey: ["want-to-download"],
                              });
                            }
                            openDiscoverDetail({
                              tmdbId: item.tmdb_id ?? 0,
                              imdbId: item.imdb_id ?? null,
                              mediaType: item.media_type === "tv" ? "tv" : "movie",
                              title: item.title,
                              year: item.year,
                              posterSrc,
                              overview: item.overview,
                              director: item.director,
                              genres: item.genres,
                              runtime: item.runtime,
                            });
                          }}
                          className="flex min-w-0 flex-1 items-center gap-3 px-3.5 py-2.5 text-left cursor-pointer"
                        >
                          <div className="h-12 w-8 shrink-0 overflow-hidden rounded bg-zinc-900">
                            {posterSrc ? (
                              <img
                                src={posterSrc}
                                alt={item.title}
                                className="h-full w-full object-cover"
                              />
                            ) : (
                              <div className="flex h-full w-full items-center justify-center text-zinc-600">
                                <Film className="h-4 w-4" />
                              </div>
                            )}
                          </div>
                          <div className="min-w-0 flex-1">
                            <div className="flex items-center gap-1.5">
                              <span className="truncate text-xs font-semibold text-zinc-100">
                                {item.title}
                              </span>
                              {!item.notified_read && (
                                <span className="h-1.5 w-1.5 shrink-0 rounded-full bg-emerald-400" />
                              )}
                            </div>
                            <div className="mt-0.5 text-[11px] text-emerald-400">
                              {item.media_type === "tv" && item.latest_release_label
                                ? `New release: ${item.latest_release_label}`
                                : "Available to download"}
                              {item.year ? ` Â· ${item.year}` : ""}
                            </div>
                          </div>
                        </button>
                        <Tooltip content="Clear notification" side="left">
                          <button
                            type="button"
                            aria-label={`Clear notification for ${item.title}`}
                            onClick={async (e) => {
                              e.stopPropagation();
                              await api.clearWishlistNotification(
                                item.tmdb_id ?? undefined,
                                item.media_type,
                              );
                              await queryClient.invalidateQueries({
                                queryKey: ["want-to-download"],
                              });
                            }}
                            className="rounded p-1 text-zinc-500 opacity-0 transition hover:bg-white/10 hover:text-zinc-200 group-hover:opacity-100 cursor-pointer"
                          >
                            <X className="h-3.5 w-3.5" />
                          </button>
                        </Tooltip>
                      </div>
                    );
                  })
                )}
              </div>
              <div className="border-t border-[hsl(var(--border))] px-3.5 py-2">
                <button
                  type="button"
                  onClick={() => {
                    setNotifOpen(false);
                    switchTab("wishlist");
                  }}
                  className="flex w-full items-center justify-center rounded-md py-1 text-xs font-medium text-[hsl(var(--muted-foreground))] transition-colors hover:bg-white/[0.05] hover:text-[hsl(var(--foreground))] cursor-pointer"
                >
                  See All
                </button>
              </div>
            </div>
          )}
        </div>

        <Tooltip content="AI Companion" side="bottom">
          <Button
            variant={aiOpen ? "secondary" : "outline"}
            size="icon"
            onClick={() => setAiOpen((v) => !v)}
            aria-label="Toggle AI Companion"
          >
            <MessageSquare className="h-4 w-4" strokeWidth={1.5} />
          </Button>
        </Tooltip>
      </div>
    </header>
  );
}
