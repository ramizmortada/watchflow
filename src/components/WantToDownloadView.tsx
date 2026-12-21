import { useMemo, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import {
  BellOff,
  Clock,
  Download,
  Loader2,
  RefreshCw,
  Search,
  X,
} from "lucide-react";
import { api, localImageUrl } from "../lib/api";
import type {
  AppSettings,
  DiscoverDetailTarget,
  UnifiedTorrentOption,
  WantToDownloadItem,
} from "../types";
import { MediaCard, mediaFromWishlistItem } from "./MediaCard";
import { MediaGridSkeleton } from "./ui/skeleton";
import { Button } from "./ui/button";
import { Input } from "./ui/input";
import { Select } from "./ui/select";
import { Toast, useToast } from "./ui/toast";
import { Tooltip } from "./ui/tooltip";
import { DiscoverContextMenu } from "./DiscoverContextMenu";
import { cn } from "../lib/utils";
import {
  TMDB_COUNTRY_OPTIONS,
  TMDB_LANGUAGE_OPTIONS,
  countryLabel,
  languageLabel,
} from "../lib/tmdbFacets";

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
  const [availabilityFilter, setAvailabilityFilter] = useState<"all" | "available" | "waiting">("all");
  const [typeFilter, setTypeFilter] = useState<"all" | "movie" | "tv">("all");
  const [qualityFilter, setQualityFilter] = useState<"all" | "2160p" | "1080p" | "720p">("all");
  const [languageFilter, setLanguageFilter] = useState<string>("all");
  const [countryFilter, setCountryFilter] = useState<string>("all");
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

  const languageSelectOptions = useMemo(() => {
    const opts = [...TMDB_LANGUAGE_OPTIONS];
    const known = new Set(opts.map((o) => o.value));
    for (const item of items) {
      const code = item.original_language;
      if (code && !known.has(code)) {
        known.add(code);
        opts.push({ value: code, label: languageLabel(code) });
      }
    }
    return opts;
  }, [items]);

  const countrySelectOptions = useMemo(() => {
    const opts = [...TMDB_COUNTRY_OPTIONS];
    const known = new Set(opts.map((o) => o.value));
    for (const item of items) {
      for (const code of item.origin_country ?? []) {
        if (code && !known.has(code)) {
          known.add(code);
          opts.push({ value: code, label: countryLabel(code) });
        }
      }
    }
    return opts;
  }, [items]);

  const filteredItems = useMemo(() => {
    const q = searchText.trim().toLowerCase();
    const effectiveType = mediaType !== "all" ? mediaType : typeFilter;
    return items.filter((item) => {
      if (effectiveType !== "all" && item.media_type !== effectiveType) return false;
      if (availabilityFilter === "available" && !item.is_available) return false;
      if (availabilityFilter === "waiting" && item.is_available) return false;
      if (languageFilter !== "all" && item.original_language !== languageFilter) {
        return false;
      }
      if (
        countryFilter !== "all" &&
        !(item.origin_country ?? []).includes(countryFilter)
      ) {
        return false;
      }
      if (qualityFilter !== "all") {
        const cachedQueries = queryClient.getQueriesData<UnifiedTorrentOption[]>({
          queryKey: ["torrent-search-detail", item.tmdb_id, item.media_type],
        });
        const cachedQualities = cachedQueries
          .flatMap(([, opts]) => opts ?? [])
          .map((o) => `${o.quality} ${o.title}`)
          .join(" ");
        const label = `${item.latest_release_label ?? ""} ${item.preferred_quality ?? ""} ${cachedQualities}`.toLowerCase();
        if (qualityFilter === "2160p" && !label.includes("2160") && !label.includes("4k")) return false;
        if (qualityFilter === "1080p" && !label.includes("1080")) return false;
        if (qualityFilter === "720p" && !label.includes("720")) return false;
      }
      if (q && !item.title.toLowerCase().includes(q)) return false;
      return true;
    });
  }, [items, mediaType, typeFilter, availabilityFilter, qualityFilter, languageFilter, countryFilter, searchText]);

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
      await queryClient.invalidateQueries({ queryKey: ["title-availability"] });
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

        <div className="flex flex-wrap items-center gap-2">
          <div>
            <Select
              size="sm"
              className="w-auto"
              value={availabilityFilter}
              onChange={(e) =>
                setAvailabilityFilter(e.target.value as "all" | "available" | "waiting")
              }
            >
              <option value="all">All ({items.length})</option>
              <option value="available">Available ({availableCount})</option>
              <option value="waiting">Waiting ({items.length - availableCount})</option>
            </Select>
          </div>
          {mediaType === "all" && (
            <div>
              <Select
                size="sm"
                className="w-auto"
                value={typeFilter}
                onChange={(e) =>
                  setTypeFilter(e.target.value as "all" | "movie" | "tv")
                }
              >
                <option value="all">All Types</option>
                <option value="movie">Movies</option>
                <option value="tv">TV Shows</option>
              </Select>
            </div>
          )}
          <div>
            <Select
              size="sm"
              className="w-auto"
              value={qualityFilter}
              onChange={(e) =>
                setQualityFilter(e.target.value as "all" | "2160p" | "1080p" | "720p")
              }
            >
              <option value="all">All Qualities</option>
              <option value="2160p">4K (2160p)</option>
              <option value="1080p">1080p</option>
              <option value="720p">720p</option>
            </Select>
          </div>
          <div>
            <Select
              size="sm"
              className="w-auto"
              value={languageFilter}
              onChange={(e) => setLanguageFilter(e.target.value)}
            >
              <option value="all">All Languages</option>
              {languageSelectOptions.map((o) => (
                <option key={o.value} value={o.value}>
                  {o.label}
                </option>
              ))}
            </Select>
          </div>
          <div>
            <Select
              size="sm"
              className="w-auto"
              value={countryFilter}
              onChange={(e) => setCountryFilter(e.target.value)}
            >
              <option value="all">All Countries</option>
              {countrySelectOptions.map((o) => (
                <option key={o.value} value={o.value}>
                  {o.label}
                </option>
              ))}
            </Select>
          </div>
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
        <MediaGridSkeleton count={12} />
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
            const key = `${item.tmdb_id}-${item.media_type}`;
            const isRemoving = removingKey === key;
            const isUpcoming =
              !item.is_available &&
              item.year !== null &&
              item.year > currentYear;

            return (
              <MediaCard
                key={key}
                media={mediaFromWishlistItem(item)}
                availabilityOverride={
                  item.is_available
                    ? "available"
                    : isUpcoming
                      ? "upcoming"
                      : "not_available"
                }
                onSelect={() => onOpenDiscoverDetail(toDetailTarget(item))}
                onSelectDirector={onOpenDirector}
                onContextMenu={(e) => {
                  if (onLibraryContextMenu?.(e, item.tmdb_id, item.media_type)) {
                    return;
                  }
                  setContextMenu({ x: e.clientX, y: e.clientY, item });
                }}
                footer={
                  <div className="flex items-center gap-1.5 pt-1">
                    {item.is_available ? (
                      <Button
                        type="button"
                        size="sm"
                        className="h-7 flex-1 px-2 text-[11px]"
                        onClick={() => onOpenDiscoverDetail(toDetailTarget(item))}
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
                        onClick={() => handleRemove(item)}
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
                }
              />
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
