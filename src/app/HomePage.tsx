import type { Dispatch, SetStateAction } from "react";
import { CheckCircle2, Loader2, RefreshCw } from "lucide-react";
import { openUrl } from "@tauri-apps/plugin-opener";
import { Button } from "@/components/ui/button";
import { HomeShelf } from "@/components/HomeShelf";
import { MediaCard, mediaFromLibraryItem } from "@/components/MediaCard";
import { MediaGridSkeleton } from "@/components/ui/skeleton";
import type { QuickPlayContext } from "@/lib/playback";
import type {
  AppSettings,
  DiscoverItem,
  MediaItem,
  ScanResult,
  TorrentItem,
  WatchedFolder,
} from "@/types";
import type { MediaTypeFilter, NavTab } from "./appHelpers";

interface HomePageProps {
  isLoading: boolean;
  allItems: MediaItem[];
  folders: WatchedFolder[];
  setTab: Dispatch<SetStateAction<NavTab>>;
  scanning: boolean;
  handleScan: (
    mediaType?: "movie" | "tv",
    options?: { silent?: boolean },
  ) => Promise<ScanResult | null>;
  settings: AppSettings | undefined;
  aiOpen: boolean;
  handleQuickPlay: (filePath: string, context?: QuickPlayContext) => void;
  openDetail: (id: number, logId?: number) => void;
  toWatchItems: MediaItem[];
  rewatchItems: MediaItem[];
  recentlyAdded: MediaItem[];
  gridClass: string;
  wishlistKeySet: Set<string>;
  findDownloadForItem: (item: MediaItem) => TorrentItem | undefined;
  setContextMenu: Dispatch<
    SetStateAction<{
      x: number;
      y: number;
      item: MediaItem;
      discoverItem?: DiscoverItem;
    } | null>
  >;
  filterByYear: (y: number) => void;
  filterByDirector: (dir: string) => void;
  filterByGenre: (g: string) => void;
  selectionMode: boolean;
  selectedIds: Set<number>;
  toggleSelectId: (id: number, shiftKey?: boolean) => void;
  setLibraryType: Dispatch<SetStateAction<MediaTypeFilter>>;
  switchTab: (nextTab: NavTab, nextStatus?: string, nextMood?: string) => void;
}

export function HomePage({
  isLoading,
  allItems,
  folders,
  setTab,
  scanning,
  handleScan,
  settings,
  aiOpen,
  handleQuickPlay,
  openDetail,
  toWatchItems,
  rewatchItems,
  recentlyAdded,
  gridClass,
  wishlistKeySet,
  findDownloadForItem,
  setContextMenu,
  filterByYear,
  filterByDirector,
  filterByGenre,
  selectionMode,
  selectedIds,
  toggleSelectId,
  setLibraryType,
  switchTab,
}: HomePageProps) {
  return (
    <div className="space-y-8 pb-12">
      {isLoading && allItems.length === 0 ? (
        <MediaGridSkeleton count={12} showSectionTitle />
      ) : allItems.length === 0 ? (
        <div className="mx-auto mt-12 max-w-xl rounded-2xl border border-dashed border-[hsl(var(--border))] bg-[hsl(var(--card))] p-8 space-y-6">
          <div className="text-center space-y-2">
            <img
              src="/icon.svg"
              alt="Watchflow"
              draggable={false}
              className="mx-auto h-9 w-auto"
            />
            <h2 className="text-xl font-medium">
              Set up your library
            </h2>
            <p className="text-sm text-[hsl(var(--muted-foreground))]">
              Index your local movies and shows in three steps. Playback opens directly in your system video player.
            </p>
          </div>

          <div className="space-y-3 text-left">
            <div className="flex items-start justify-between gap-4 rounded-xl border border-[hsl(var(--border))] bg-[hsl(var(--background))] p-4">
              <div className="flex items-start gap-3">
                {folders.length > 0 ? (
                  <CheckCircle2 className="mt-0.5 h-5 w-5 shrink-0 text-[#4cc38a]" strokeWidth={1.5} />
                ) : (
                  <span className="mt-0.5 flex h-5 w-5 shrink-0 items-center justify-center rounded-full border border-[hsl(var(--border))] font-mono text-xs font-medium text-[hsl(var(--muted-foreground))]">
                    1
                  </span>
                )}
                <div>
                  <div className="text-sm font-medium">
                    Add Movie or Show folders
                  </div>
                  <p className="text-xs text-[hsl(var(--muted-foreground))]">
                    {folders.length > 0
                      ? `${folders.length} folder${folders.length === 1 ? "" : "s"} configured.`
                      : "Point Watchflow to the folders where your local videos live."}
                  </p>
                </div>
              </div>
              <Button
                size="sm"
                variant={folders.length > 0 ? "outline" : "default"}
                onClick={() => setTab("settings")}
              >
                {folders.length > 0 ? "Manage" : "Add Folders"}
              </Button>
            </div>

            <div className="flex items-start justify-between gap-4 rounded-xl border border-[hsl(var(--border))] bg-[hsl(var(--background))] p-4">
              <div className="flex items-start gap-3">
                <CheckCircle2 className="mt-0.5 h-5 w-5 shrink-0 text-[#4cc38a]" strokeWidth={1.5} />
                <div>
                  <div className="text-sm font-medium">
                    Metadata ready{" "}
                    <span className="text-xs font-normal text-[hsl(var(--muted-foreground))]">
                      (Optional: Add TMDB key)
                    </span>
                  </div>
                  <p className="text-xs text-[hsl(var(--muted-foreground))]">
                    Posters, ratings, cast, and summaries work out of the box via Cinemeta.{" "}
                    <button
                      type="button"
                      onClick={() => openUrl("https://www.themoviedb.org/settings/api")}
                      className="text-[hsl(var(--primary))] hover:underline cursor-pointer"
                    >
                      Optionally get a free TMDB key
                    </button>
                    {" "}for extra facets and keywords.
                  </p>
                </div>
              </div>
              <Button
                size="sm"
                variant="outline"
                onClick={() => setTab("settings")}
              >
                {settings?.tmdb_api_key && settings?.use_custom_tmdb_key ? "TMDB Active" : "Optional"}
              </Button>
            </div>

            <div className="flex items-start justify-between gap-4 rounded-xl border border-[hsl(var(--border))] bg-[hsl(var(--background))] p-4">
              <div className="flex items-start gap-3">
                <span className="mt-0.5 flex h-5 w-5 shrink-0 items-center justify-center rounded-full border border-[hsl(var(--border))] font-mono text-xs font-medium text-[hsl(var(--muted-foreground))]">
                  3
                </span>
                <div>
                  <div className="text-sm font-medium">
                    Scan your library
                  </div>
                  <p className="text-xs text-[hsl(var(--muted-foreground))]">
                    Index your video files and build your Watchflow library.
                  </p>
                </div>
              </div>
              <Button
                size="sm"
                disabled={folders.length === 0 || scanning}
                onClick={() => handleScan()}
              >
                {scanning ? (
                  <Loader2 className="h-4 w-4 animate-spin" strokeWidth={1.5} />
                ) : (
                  <RefreshCw className="h-4 w-4" strokeWidth={1.5} />
                )}
                {scanning ? "Scanning" : "Scan Now"}
              </Button>
            </div>
          </div>
        </div>
      ) : (
        <>
          <HomeShelf
            compact={aiOpen}
            onQuickPlay={handleQuickPlay}
            onOpenDetail={openDetail}
          />

          {toWatchItems.length > 0 && (
            <section className="space-y-3">
              <h2 className="text-sm font-medium text-[hsl(var(--foreground))]">
                To Watch
              </h2>
              <div className={gridClass}>
                {toWatchItems.map((item) => (
                  <MediaCard
                    key={item.id}
                    media={mediaFromLibraryItem(item, {
                      inWishlist:
                        item.tmdb_id != null &&
                        wishlistKeySet.has(`${item.media_type}:${item.tmdb_id}`),
                    })}
                    downloadMatch={findDownloadForItem(item)}
                    onSelect={() => openDetail(item.id)}
                    onQuickPlay={handleQuickPlay}
                    onContextMenu={(e) =>
                      setContextMenu({ x: e.clientX, y: e.clientY, item })
                    }
                    onSelectYear={filterByYear}
                    onSelectDirector={filterByDirector}
                    onToggleGenre={filterByGenre}
                    selectionMode={selectionMode}
                    selected={selectedIds.has(item.id)}
                    onToggleSelect={(shiftKey) => toggleSelectId(item.id, shiftKey)}
                  />
                ))}
              </div>
            </section>
          )}

          {rewatchItems.length > 0 && (
            <section className="space-y-3">
              <h2 className="text-sm font-medium text-[hsl(var(--foreground))]">
                Up Next
              </h2>
              <div className={gridClass}>
                {rewatchItems.map((item) => (
                  <MediaCard
                    key={item.id}
                    media={mediaFromLibraryItem(item, {
                      inWishlist:
                        item.tmdb_id != null &&
                        wishlistKeySet.has(`${item.media_type}:${item.tmdb_id}`),
                    })}
                    downloadMatch={findDownloadForItem(item)}
                    onSelect={() => openDetail(item.id)}
                    onQuickPlay={handleQuickPlay}
                    onContextMenu={(e) =>
                      setContextMenu({ x: e.clientX, y: e.clientY, item })
                    }
                    onSelectYear={filterByYear}
                    onSelectDirector={filterByDirector}
                    onToggleGenre={filterByGenre}
                    selectionMode={selectionMode}
                    selected={selectedIds.has(item.id)}
                    onToggleSelect={(shiftKey) => toggleSelectId(item.id, shiftKey)}
                  />
                ))}
              </div>
            </section>
          )}

          <section className="space-y-3">
            <div className="flex items-center justify-between">
              <h2 className="text-sm font-medium text-[hsl(var(--foreground))]">
                Recently Added
              </h2>
              <Button
                variant="ghost"
                size="sm"
                onClick={() => {
                  setLibraryType("all");
                  switchTab("library", "all");
                }}
              >
                Browse All
              </Button>
            </div>
            <div className={gridClass}>
              {recentlyAdded.map((item) => (
                <MediaCard
                  key={item.id}
                  media={mediaFromLibraryItem(item, {
                    inWishlist:
                      item.tmdb_id != null &&
                      wishlistKeySet.has(`${item.media_type}:${item.tmdb_id}`),
                  })}
                  downloadMatch={findDownloadForItem(item)}
                  onSelect={() => openDetail(item.id)}
                  onQuickPlay={handleQuickPlay}
                  onContextMenu={(e) =>
                    setContextMenu({ x: e.clientX, y: e.clientY, item })
                  }
                  onSelectYear={filterByYear}
                  onSelectDirector={filterByDirector}
                  onToggleGenre={filterByGenre}
                  selectionMode={selectionMode}
                  selected={selectedIds.has(item.id)}
                  onToggleSelect={(shiftKey) => toggleSelectId(item.id, shiftKey)}
                />
              ))}
            </div>
          </section>
        </>
      )}
    </div>
  );
}
