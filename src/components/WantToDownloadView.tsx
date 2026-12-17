import { useEffect, useMemo, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import {
  BellOff,
  CheckCircle2,
  Clock,
  Download,
  Film,
  Layers,
  Loader2,
  RefreshCw,
  Tv,
} from "lucide-react";
import { api, localImageUrl } from "../lib/api";
import type { DiscoverDetailTarget, WantToDownloadItem } from "../types";
import { Button } from "./ui/button";
import { MediaTypeBadge } from "./ui/media-type-badge";
import { Select } from "./ui/select";
import { Toast } from "./ui/toast";

interface WantToDownloadViewProps {
  searchText: string;
  onOpenDetail?: (id: number) => void;
  onOpenDiscoverDetail: (target: DiscoverDetailTarget) => void;
}

const WISHLIST_FILTERS_KEY = "watchflow_wishlist_filters";

function loadWishlistMediaType(): "all" | "movie" | "tv" {
  try {
    const raw = localStorage.getItem(WISHLIST_FILTERS_KEY);
    if (raw) {
      const parsed = JSON.parse(raw);
      if (parsed.mediaType === "movie" || parsed.mediaType === "tv") {
        return parsed.mediaType;
      }
    }
  } catch {
    // ignore storage errors
  }
  return "all";
}

function toDetailTarget(item: WantToDownloadItem): DiscoverDetailTarget {
  return {
    tmdbId: item.tmdb_id,
    mediaType: item.media_type === "tv" ? "tv" : "movie",
    title: item.title,
    year: item.year,
    posterSrc: localImageUrl(item.poster_local_path),
    overview: item.overview,
  };
}

export function WantToDownloadView({
  searchText,
  onOpenDiscoverDetail,
}: WantToDownloadViewProps) {
  const queryClient = useQueryClient();
  const [mediaType, setMediaType] = useState<"all" | "movie" | "tv">(
    loadWishlistMediaType
  );
  const [checking, setChecking] = useState(false);
  const [removingKey, setRemovingKey] = useState<string | null>(null);
  const [toastMessage, setToastMessage] = useState<string | null>(null);

  const showToast = (msg: string) => {
    setToastMessage(msg);
    setTimeout(() => {
      setToastMessage((prev) => (prev === msg ? null : prev));
    }, 3000);
  };

  useEffect(() => {
    try {
      localStorage.setItem(
        WISHLIST_FILTERS_KEY,
        JSON.stringify({ mediaType })
      );
    } catch {
      // ignore storage errors
    }
  }, [mediaType]);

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
      showToast(`Removed "${item.title}" from Want to Download`);
    } catch (err) {
      showToast(err instanceof Error ? err.message : String(err));
    } finally {
      setRemovingKey(null);
    }
  };

  const currentYear = new Date().getFullYear();

  return (
    <div className="space-y-5 pb-12">
      {/* Filter Toolbar (consistent with Discover & Downloads) */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap items-center gap-2">
          <Select
            size="sm"
            value={mediaType}
            onChange={(e) =>
              setMediaType(e.target.value as "all" | "movie" | "tv")
            }
            className="w-40"
            icons={{
              all: (
                <Layers className="h-3.5 w-3.5 text-[hsl(var(--muted-foreground))]" />
              ),
              movie: <Film className="h-3.5 w-3.5 text-amber-400" />,
              tv: <Tv className="h-3.5 w-3.5 text-sky-400" />,
            }}
          >
            <option value="all">All Types</option>
            <option value="movie">Movies</option>
            <option value="tv">TV Shows</option>
          </Select>
        </div>

        <div className="flex items-center gap-3">
          {availableCount > 0 && (
            <span className="inline-flex items-center gap-1.5 rounded-full border border-emerald-500/30 bg-emerald-500/10 px-2.5 py-1 text-xs font-medium text-emerald-300">
              <CheckCircle2 className="h-3.5 w-3.5" />
              {availableCount} available now
            </span>
          )}
          <Button
            type="button"
            size="sm"
            variant="outline"
            disabled={checking || items.length === 0}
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
          Loading Want to Download list...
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
              ? "Your Want to Download list is empty"
              : "No matching titles in Want to Download"}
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
                    {item.year && (
                      <p className="mt-0.5 text-xs text-zinc-400 tabular-nums">
                        {item.year}
                      </p>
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
                      <span className="flex-1 truncate text-[11px] text-zinc-500">
                        Not on YTS/EZTV yet
                      </span>
                    )}
                    <button
                      type="button"
                      disabled={isRemoving}
                      title="Remove from Want to Download"
                      onClick={(e) => {
                        e.stopPropagation();
                        handleRemove(item);
                      }}
                      className="inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-lg border border-white/10 bg-white/[0.04] text-zinc-400 transition hover:border-red-500/40 hover:bg-red-500/15 hover:text-red-300 disabled:opacity-50"
                    >
                      {isRemoving ? (
                        <Loader2 className="h-3.5 w-3.5 animate-spin" />
                      ) : (
                        <BellOff className="h-3.5 w-3.5" />
                      )}
                    </button>
                  </div>
                </div>
              </div>
            );
          })}
        </div>
      )}

      <Toast message={toastMessage} />
    </div>
  );
}
