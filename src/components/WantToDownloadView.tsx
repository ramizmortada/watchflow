import { useMemo, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import {
  BellOff,
  CheckCircle2,
  Clock,
  Download,
  Film,
  Loader2,
  RefreshCw,
  Search,
  Tv,
  X,
} from "lucide-react";
import { api, localImageUrl } from "../lib/api";
import type { AppSettings, DiscoverDetailTarget, WantToDownloadItem } from "../types";
import { Button } from "./ui/button";
import { Input } from "./ui/input";
import { MediaTypeBadge } from "./ui/media-type-badge";
import { Select } from "./ui/select";
import { Toast, useToast } from "./ui/toast";
import { Tooltip } from "./ui/tooltip";
import { DiscoverContextMenu } from "./DiscoverContextMenu";
import { cn } from "../lib/utils";

interface WantToDownloadViewProps {
  mediaType: "all" | "movie" | "tv";
  searchText: string;
  onSearchChange: (q: string) => void;
  onOpenDetail?: (id: number) => void;
  onOpenDiscoverDetail: (target: DiscoverDetailTarget) => void;
  onOpenDirector?: (director: string) => void;
  onLibraryContextMenu?: (
    e: React.MouseEvent,
    tmdbId: number,
    mediaType: "movie" | "tv",
  ) => boolean;
}

function toDetailTarget(item: WantToDownloadItem): DiscoverDetailTarget {
  return {
    tmdbId: item.tmdb_id,
    mediaType: item.media_type === "tv" ? "tv" : "movie",
    title: item.title,
    year: item.year,
    posterSrc: localImageUrl(item.poster_local_path),
    overview: item.overview,
    director: item.director,
    genres: item.genres,
    runtime: item.runtime,
  };
}

export function WantToDownloadView({
  mediaType,
  searchText,
  onSearchChange,
  onOpenDiscoverDetail,
  onOpenDirector,
  onLibraryContextMenu,
}: WantToDownloadViewProps) {
  const queryClient = useQueryClient();
  const [checking, setChecking] = useState(false);
  const [removingKey, setRemovingKey] = useState<string | null>(null);
  const [contextMenu, setContextMenu] = useState<{
    x: number;
    y: number;
    item: WantToDownloadItem;
  } | null>(null);
  const { toast: toastMessage, showToast } = useToast(3000);

  const {
    data: items = [],
    isLoading,
    isError,
    error,
  } = useQuery({
    queryKey: ["want-to-download"],
    queryFn: api.listWantToDownload,
    staleTime: 30_000,
  });

  const { data: settings } = useQuery({
    queryKey: ["settings"],
    queryFn: api.getSettings,
    staleTime: 60_000,
  });

  const [savingQuality, setSavingQuality] = useState(false);

  const handleQualityChange = async (
    nextQuality: AppSettings["notification_quality"],
  ) => {
    if (!settings) return;
    const nextSettings: AppSettings = {
      ...settings,
      notification_quality: nextQuality,
    };
    setSavingQuality(true);
    try {
      await api.saveSettings(nextSettings);
      queryClient.setQueryData(["settings"], nextSettings);
      const updated = await api.refreshWishlistAvailability(true);
      queryClient.setQueryData(["want-to-download"], updated);
    } catch (err) {
      showToast(err instanceof Error ? err.message : String(err));
    } finally {
      setSavingQuality(false);
    }
  };

  const filteredItems = useMemo(() => {
    const q = searchText.trim().toLowerCase();
    return items.filter((item) => {
      if (mediaType !== "all" && item.media_type !== mediaType) return false;
      if (q && !item.title.toLowerCase().includes(q)) return false;
      return true;
    });
  }, [items, mediaType, searchText]);

  const availableCount = useMemo(
    () => items.filter((i) => i.is_available).length,
    [items]
  );

  const handleCheckAvailability = async () => {
    setChecking(true);
    try {
      const updated = await api.refreshWishlistAvailability();
      queryClient.setQueryData(["want-to-download"], updated);
      const newlyAvailable = updated.filter((i) => i.is_available).length;
      showToast(
        newlyAvailable > 0
          ? `${newlyAvailable} title${newlyAvailable === 1 ? "" : "s"} available to download`
          : "Checked all titles — no new releases yet"
      );
    } catch (err) {
      showToast(err instanceof Error ? err.message : String(err));
    } finally {
      setChecking(false);
    }
  };

  const handleRemove = async (item: WantToDownloadItem) => {
    const key = `${item.tmdb_id}-${item.media_type}`;
    setRemovingKey(key);
    try {
      await api.removeWantToDownload(item.tmdb_id, item.media_type);
      await queryClient.invalidateQueries({ queryKey: ["want-to-download"] });
      await queryClient.invalidateQueries({ queryKey: ["discover-availability"] });
      showToast(`Removed "${item.title}" from Notifying`);
    } catch (err) {
      showToast(err instanceof Error ? err.message : String(err));
    } finally {
      setRemovingKey(null);
    }
  };

  const currentYear = new Date().getFullYear();

  return (
    <div className="space-y-5 pb-12">
      {/* Filter Toolbar */}
      <div className="sticky -top-6 z-30 -mx-6 -mt-6 flex flex-wrap items-center justify-between gap-3 border-b border-[hsl(var(--border))] bg-[hsl(var(--background))]/95 px-6 py-3 backdrop-blur-md">
        <div className="relative w-64">
          <Search className="pointer-events-none absolute left-2.5 top-2 h-4 w-4 text-[hsl(var(--muted-foreground))]" />
          <Input
            value={searchText}
            onChange={(e) => onSearchChange(e.target.value)}
            placeholder="Filter notifying"
            className={cn("h-8 text-xs", searchText ? "pl-8 pr-7" : "pl-8")}
          />
          {searchText && (
            <Tooltip
              content="Clear search"
              side="bottom"
              className="absolute right-1.5 top-1.5"
            >
              <button
                type="button"
                onClick={() => onSearchChange("")}
                className="rounded p-0.5 text-[hsl(var(--muted-foreground))] hover:bg-[hsl(var(--accent))] hover:text-[hsl(var(--foreground))] cursor-pointer"
              >
                <X className="h-3.5 w-3.5" />
              </button>
            </Tooltip>
          )}
        </div>

        <div className="flex items-center gap-3">
          {availableCount > 0 && (
            <span className="inline-flex items-center gap-1.5 rounded-full border border-emerald-500/30 bg-emerald-500/10 px-2.5 py-1 text-xs font-medium text-emerald-300">
              <CheckCircle2 className="h-3.5 w-3.5" />
              {availableCount} available now
            </span>
          )}
          <Tooltip
            content="Sets which release quality triggers notifications. Titles already available for this quality won't re-notify."
            side="bottom"
          >
            <div className="flex items-center gap-2">
              <span className="text-xs text-[hsl(var(--muted-foreground))]">
                Notify quality
              </span>
              <Select
                size="sm"
                align="right"
                className="w-36"
                disabled={!settings || savingQuality || checking}
                value={settings?.notification_quality ?? "any"}
                onChange={(e) =>
                  handleQualityChange(
                    e.target.value as AppSettings["notification_quality"],
                  )
                }
              >
                <option value="any">Any quality</option>
                <option value="720p+">720p or higher</option>
                <option value="1080p+">1080p or higher</option>
                <option value="1080p">1080p only</option>
                <option value="2160p">4K (2160p) only</option>
                <option value="720p">720p only</option>
              </Select>
            </div>
          </Tooltip>
          <Button
            type="button"
            size="sm"
            variant="outline"
            disabled={checking || savingQuality || items.length === 0}
            onClick={handleCheckAvailability}
          >
            {checking ? (
              <Loader2 className="h-3.5 w-3.5 animate-spin text-emerald-400" />
            ) : (
              <RefreshCw className="h-3.5 w-3.5" />
            )}
            Check Availability
          </Button>
        </div>
      </div>

      {/* Content */}
      {isLoading ? (
        <div className="flex items-center justify-center gap-2 py-20 text-sm text-zinc-400">
          <Loader2 className="h-4 w-4 animate-spin text-emerald-400" />
          Loading Notifying list...
        </div>
      ) : isError ? (
        <div className="rounded-xl border border-red-500/30 bg-red-500/10 p-4 text-sm text-red-300">
          Failed to load wishlist:{" "}
          {error instanceof Error ? error.message : String(error)}
        </div>
      ) : filteredItems.length === 0 ? (
        <div className="rounded-2xl border border-white/10 bg-white/[0.02] p-12 text-center">
          <p className="text-sm font-medium text-zinc-300">
            {items.length === 0
              ? "Your Notifying list is empty"
              : "No matching titles in Notifying"}
          </p>
          <p className="mt-1 text-xs text-zinc-500">
            {items.length === 0
              ? "Use Discover to track upcoming or unavailable movies and TV shows."
              : "Try clearing your search or switching the media type filter."}
          </p>
        </div>
      ) : (
        <div className="grid grid-cols-2 gap-4 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-5 xl:grid-cols-6">
          {filteredItems.map((item) => {
            const posterSrc = localImageUrl(item.poster_local_path);
            const key = `${item.tmdb_id}-${item.media_type}`;
            const isRemoving = removingKey === key;
            const isUpcoming =
              !item.is_available &&
              item.year !== null &&
              item.year >= currentYear;

            return (
              <div
                key={key}
                onClick={() => onOpenDiscoverDetail(toDetailTarget(item))}
                onContextMenu={(e) => {
                  e.preventDefault();
                  if (onLibraryContextMenu?.(e, item.tmdb_id, item.media_type)) {
                    return;
                  }
                  setContextMenu({ x: e.clientX, y: e.clientY, item });
                }}
                className={`group flex cursor-pointer flex-col overflow-hidden rounded-xl border transition ${
                  item.is_available
                    ? "border-emerald-500/35 bg-emerald-500/[0.04] hover:border-emerald-400/60"
                    : "border-[hsl(var(--border))] bg-[hsl(var(--card))] hover:border-white/20"
                }`}
              >
                <div className="relative aspect-[2/3] w-full overflow-hidden bg-zinc-900">
                  {posterSrc ? (
                    <img
                      src={posterSrc}
                      alt={item.title}
                      loading="lazy"
                      className="h-full w-full object-cover transition duration-300 group-hover:scale-[1.03]"
                    />
                  ) : (
                    <div className="flex h-full w-full items-center justify-center text-zinc-600">
                      {item.media_type === "tv" ? (
                        <Tv className="h-8 w-8" />
                      ) : (
                        <Film className="h-8 w-8" />
                      )}
                    </div>
                  )}

                  <div className="absolute inset-x-2 top-2 flex items-start justify-between gap-1">
                    <MediaTypeBadge
                      mediaType={item.media_type === "tv" ? "tv" : "movie"}
                    />

                    {item.is_available ? (
                      <span className="inline-flex h-5 items-center gap-1 rounded bg-emerald-500 px-1.5 font-mono text-[10px] font-semibold leading-none text-zinc-950 shadow">
                        <CheckCircle2 className="h-3 w-3 shrink-0" strokeWidth={1.75} />
                        <span className="leading-none">
                          {item.media_type === "tv" && item.latest_release_label
                            ? item.latest_release_label
                            : "Available"}
                        </span>
                      </span>
                    ) : (
                      <span className="inline-flex h-5 items-center gap-1 rounded bg-black/80 px-1.5 font-mono text-[10px] font-medium leading-none text-zinc-200">
                        <Clock className="h-3 w-3 shrink-0 text-amber-400" strokeWidth={1.75} />
                        <span className="leading-none">
                          {isUpcoming ? "Upcoming" : "Unavailable"}
                        </span>
                      </span>
                    )}
                  </div>
                </div>

                <div className="flex flex-1 flex-col justify-between gap-2.5 p-3">
                  <div>
                    <h3
                      className="line-clamp-2 text-sm font-semibold leading-snug text-zinc-100"
                      title={item.title}
                    >
                      {item.title}
                    </h3>
                    {(item.year !== null || item.director) && (
                      <p className="mt-1 flex items-center gap-1 text-xs text-[hsl(var(--muted-foreground))] truncate tabular-nums">
                        {item.year !== null && (
                          <span className="shrink-0">{item.year}</span>
                        )}
                        {item.year !== null && item.director && (
                          <span className="shrink-0">·</span>
                        )}
                        {item.director &&
                          (onOpenDirector ? (
                            <span className="flex min-w-0 items-center truncate">
                              {item.director
                                .split(",")
                                .map((d) => d.trim())
                                .filter(Boolean)
                                .map((dir, i) => (
                                  <span key={dir} className="inline-flex min-w-0 items-center">
                                    {i > 0 && <span className="mr-1 shrink-0">,</span>}
                                    <Tooltip content={`View ${dir}`} side="top" className="min-w-0">
                                      <button
                                        type="button"
                                        onClick={(e) => {
                                          e.stopPropagation();
                                          onOpenDirector(dir);
                                        }}
                                        className="truncate text-left hover:text-[hsl(var(--foreground))] hover:underline cursor-pointer"
                                      >
                                        {dir}
                                      </button>
                                    </Tooltip>
                                  </span>
                                ))}
                            </span>
                          ) : (
                            <span className="min-w-0 truncate">{item.director}</span>
                          ))}
                      </p>
                    )}
                    {item.genres && item.genres.length > 0 && (
                      <div className="mt-2 flex flex-wrap gap-1">
                        {item.genres.slice(0, 3).map((g) => (
                          <span
                            key={g}
                            className="rounded-md border border-[hsl(var(--border))] bg-[hsl(var(--background))]/70 px-1.5 py-0.5 text-[10px] font-medium text-[hsl(var(--muted-foreground))]"
                          >
                            {g}
                          </span>
                        ))}
                      </div>
                    )}
                  </div>

                  <div className="flex items-center gap-1.5 pt-1">
                    {item.is_available ? (
                      <Button
                        type="button"
                        size="sm"
                        className="h-7 flex-1 px-2 text-[11px]"
                        onClick={(e) => {
                          e.stopPropagation();
                          onOpenDiscoverDetail(toDetailTarget(item));
                        }}
                      >
                        <Download className="h-3 w-3" />
                        Download
                      </Button>
                    ) : (
                      <Button
                        type="button"
                        size="sm"
                        variant="secondary"
                        disabled
                        className="h-7 flex-1 px-2 text-[11px] opacity-60"
                      >
                        <Clock className="h-3 w-3" />
                        Not available yet
                      </Button>
                    )}
                    <Tooltip content="Remove from Notifying" side="top">
                      <button
                        type="button"
                        disabled={isRemoving}
                        onClick={(e) => {
                          e.stopPropagation();
                          handleRemove(item);
                        }}
                        className="inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-lg border border-white/10 bg-white/[0.04] text-zinc-400 transition hover:border-red-500/40 hover:bg-red-500/15 hover:text-red-300 disabled:opacity-50 cursor-pointer"
                      >
                        {isRemoving ? (
                          <Loader2 className="h-3.5 w-3.5 animate-spin" />
                        ) : (
                          <BellOff className="h-3.5 w-3.5" />
                        )}
                      </button>
                    </Tooltip>
                  </div>
                </div>
              </div>
            );
          })}
        </div>
      )}

      {contextMenu && (
        <DiscoverContextMenu
          x={contextMenu.x}
          y={contextMenu.y}
          title={contextMenu.item.title}
          director={contextMenu.item.director}
          inWishlist={true}
          wishlistLabel="Remove from Notifying"
          onClose={() => setContextMenu(null)}
          onOpenDetail={() => onOpenDiscoverDetail(toDetailTarget(contextMenu.item))}
          onOpenDirector={onOpenDirector}
          onToggleWishlist={() => handleRemove(contextMenu.item)}
        />
      )}

      <Toast message={toastMessage} />
    </div>
  );
}
