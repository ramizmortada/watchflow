import { useEffect, useMemo, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { open as openDialog } from "@tauri-apps/plugin-dialog";
import {
  ArrowLeft,
  Bell,
  BellRing,
  Check,
  Clock,
  Download,
  ExternalLink,
  Film,
  FolderOpen,
  HardDrive,
  Loader2,
  Pause,
  Play,
  RefreshCw,
  Tv,
  Users,
} from "lucide-react";
import { api } from "@/lib/api";
import type { UnifiedTorrentOption } from "@/types";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Toast } from "@/components/ui/toast";
import { cn, formatDuration } from "@/lib/utils";

export interface DiscoverDetailTarget {
  tmdbId: number;
  mediaType: "movie" | "tv";
  title: string;
  year: number | null;
  posterSrc: string | null;
  overview: string | null;
  director?: string | null;
  genres?: string[];
  runtime?: number | null;
  inLibraryId?: number | null;
}

interface DiscoverDetailViewProps {
  target: DiscoverDetailTarget;
  onBack: () => void;
  onOpenLibraryItem?: (id: number) => void;
  onAddedToQueue?: () => void;
}

function providerBadge(source: string) {
  const s = source.toLowerCase();
  if (s === "yts") return "border-emerald-500/30 bg-emerald-500/15 text-emerald-300";
  if (s === "eztv") return "border-sky-500/30 bg-sky-500/15 text-sky-300";
  return "border-amber-500/30 bg-amber-500/15 text-amber-300";
}

function providerLabel(source: string) {
  const s = source.toLowerCase();
  if (s === "yts") return "YTS";
  if (s === "eztv") return "EZTV";
  if (s === "qbt") return "qBittorrent";
  return source.toUpperCase();
}

export function DiscoverDetailView({
  target,
  onBack,
  onOpenLibraryItem,
  onAddedToQueue,
}: DiscoverDetailViewProps) {
  const queryClient = useQueryClient();
  const [selectedProvider, setSelectedProvider] = useState<"all" | "yts" | "eztv" | "qbt">("all");
  const [selectedSeason, setSelectedSeason] = useState<number | null>(null);
  const [selectedOption, setSelectedOption] = useState<UnifiedTorrentOption | null>(null);
  const [savePath, setSavePath] = useState("");
  const [adding, setAdding] = useState<"paused" | "start" | null>(null);
  const [addError, setAddError] = useState<string | null>(null);
  const [togglingNotify, setTogglingNotify] = useState(false);
  const [toastMessage, setToastMessage] = useState<string | null>(null);

  const showToast = (msg: string) => {
    setToastMessage(msg);
    setTimeout(() => {
      setToastMessage((prev) => (prev === msg ? null : prev));
    }, 3000);
  };

  useEffect(() => {
    setSelectedProvider("all");
    setSelectedSeason(null);
    setSelectedOption(null);
    setAddError(null);
  }, [target.tmdbId, target.mediaType]);

  const { data: wishlist = [] } = useQuery({
    queryKey: ["want-to-download"],
    queryFn: api.listWantToDownload,
    staleTime: 30_000,
  });

  const isInWishlist = useMemo(
    () =>
      wishlist.some(
        (w) => w.tmdb_id === target.tmdbId && w.media_type === target.mediaType,
      ),
    [wishlist, target.tmdbId, target.mediaType],
  );

  const { data: folders = [] } = useQuery({
    queryKey: ["watched-folders"],
    queryFn: api.listFolders,
  });

  useEffect(() => {
    if (folders.length === 0) return;
    const desiredHint = target.mediaType === "tv" ? "tv" : "movies";
    const matched = folders.find((f) => f.media_hint === desiredHint) ?? folders[0];
    if (matched) {
      setSavePath((prev) => prev || matched.path);
    }
  }, [folders, target.mediaType]);

  const {
    data: options = [],
    isLoading,
    isError,
    error,
    refetch,
  } = useQuery({
    queryKey: [
      "torrent-search-detail",
      target.tmdbId,
      target.mediaType,
      target.title,
      target.year,
    ],
    queryFn: () =>
      api.searchTorrentsForTitle({
        tmdbId: target.tmdbId,
        mediaType: target.mediaType,
        title: target.title,
        year: target.year,
      }),
    staleTime: 5 * 60 * 1000,
  });

  const seasons = useMemo(() => {
    if (target.mediaType !== "tv") return [];
    const set = new Set<number>();
    for (const o of options) {
      if (o.season != null) set.add(o.season);
    }
    return Array.from(set).sort((a, b) => a - b);
  }, [options, target.mediaType]);

  const providerCounts = useMemo(() => {
    const counts: Record<string, number> = { all: options.length, yts: 0, eztv: 0, qbt: 0 };
    for (const o of options) {
      const s = o.source.toLowerCase();
      if (s === "yts" || s === "eztv" || s === "qbt") {
        counts[s] = (counts[s] ?? 0) + 1;
      }
    }
    return counts;
  }, [options]);

  const filteredOptions = useMemo(() => {
    let list = options;
    if (selectedProvider !== "all") {
      list = list.filter((o) => o.source.toLowerCase() === selectedProvider);
    }
    if (selectedSeason !== null) {
      list = list.filter((o) => o.season === selectedSeason);
    }
    return list;
  }, [options, selectedProvider, selectedSeason]);

  const handleToggleNotify = async () => {
    setTogglingNotify(true);
    try {
      if (isInWishlist) {
        await api.removeWantToDownload(target.tmdbId, target.mediaType);
        showToast("Removed from Want to Download");
      } else {
        await api.addWantToDownload({
          tmdbId: target.tmdbId,
          mediaType: target.mediaType,
          title: target.title,
          year: target.year,
          overview: target.overview,
        });
        showToast("Added to Want to Download — you will be notified when available");
      }
      await queryClient.invalidateQueries({ queryKey: ["want-to-download"] });
      await queryClient.invalidateQueries({ queryKey: ["discover-availability"] });
    } catch (err) {
      showToast(err instanceof Error ? err.message : String(err));
    } finally {
      setTogglingNotify(false);
    }
  };

  const handleBrowseFolder = async () => {
    const selected = await openDialog({ directory: true, multiple: false });
    if (typeof selected === "string" && selected) {
      setSavePath(selected);
    }
  };

  const handleAddTorrent = async (paused: boolean) => {
    if (!selectedOption) return;
    setAdding(paused ? "paused" : "start");
    setAddError(null);
    try {
      await api.qbtAddMagnet(
        selectedOption.magnet,
        savePath.trim() || undefined,
        paused,
        {
          category: target.mediaType === "tv" ? "tv" : "movies",
          torrentUrl: selectedOption.torrent_url ?? undefined,
          hash: selectedOption.hash ?? undefined,
          title: target.title,
          year: target.year ?? undefined,
          resolution: selectedOption.quality ?? undefined,
          tmdbId: target.tmdbId,
          mediaType: target.mediaType,
        },
      );
      await queryClient.invalidateQueries({ queryKey: ["qbt-torrents"] });
      await queryClient.invalidateQueries({ queryKey: ["want-to-download"] });
      await queryClient.invalidateQueries({ queryKey: ["discover-availability"] });
      setSelectedOption(null);
      showToast(
        paused
          ? `Added "${target.title}" (Paused) to qBittorrent`
          : `Started downloading "${target.title}"`,
      );
      onAddedToQueue?.();
    } catch (err) {
      setAddError(err instanceof Error ? err.message : String(err));
    } finally {
      setAdding(null);
    }
  };

  return (
    <div className="space-y-6 pb-12">
      {/* Hero with backdrop — matches MediaDetailView */}
      <div className="relative overflow-hidden rounded-2xl border border-[hsl(var(--border))] bg-[hsl(var(--card))]">
        {target.posterSrc && (
          <img
            src={target.posterSrc}
            alt=""
            className="absolute inset-0 h-full w-full object-cover opacity-20 blur-md scale-105"
          />
        )}
        <div className="absolute inset-0 bg-gradient-to-t from-[hsl(var(--card))] via-[hsl(var(--card))]/80 to-transparent" />

        <div className="relative z-10 p-6 md:p-8">
          <div className="mb-6 flex items-center justify-between gap-3">
            <Button variant="secondary" size="sm" onClick={onBack}>
              <ArrowLeft className="h-4 w-4" />
              Back
            </Button>
          </div>

          <div className="flex flex-col gap-6 md:flex-row">
            {/* Poster */}
            <div className="aspect-[2/3] w-44 shrink-0 self-start overflow-hidden rounded-xl border border-[hsl(var(--border))] bg-zinc-900 shadow-2xl">
              {target.posterSrc ? (
                <img
                  src={target.posterSrc}
                  alt={target.title}
                  className="h-full w-full object-cover"
                />
              ) : (
                <div className="flex h-full w-full items-center justify-center text-xs text-[hsl(var(--muted-foreground))]">
                  {target.mediaType === "tv" ? (
                    <Tv className="h-10 w-10 opacity-40" />
                  ) : (
                    <Film className="h-10 w-10 opacity-40" />
                  )}
                </div>
              )}
            </div>

            {/* Metadata */}
            <div className="flex-1 space-y-4">
              <div>
                <div className="flex flex-wrap items-center gap-2">
                  <Badge variant="secondary">
                    {target.mediaType === "tv" ? "TV Series" : "Movie"}
                  </Badge>
                </div>

                <h1 className="mt-3 text-3xl font-medium tracking-tight tabular-nums">
                  {target.title}{" "}
                  {target.year && (
                    <span className="font-normal text-[hsl(var(--muted-foreground))]">
                      ({target.year})
                    </span>
                  )}
                </h1>
              </div>

              <div className="flex flex-wrap items-center gap-4 text-sm text-[hsl(var(--muted-foreground))] tabular-nums">
                {target.runtime && target.runtime > 0 && (
                  <span className="inline-flex items-center gap-1.5">
                    <Clock className="h-4 w-4" />
                    {formatDuration(target.runtime)}
                  </span>
                )}
                {target.director && (
                  <span>
                    Director:{" "}
                    <span className="font-medium text-[hsl(var(--foreground))]">
                      {target.director}
                    </span>
                  </span>
                )}
              </div>

              {target.genres && target.genres.length > 0 && (
                <div className="flex flex-wrap gap-1.5">
                  {target.genres.map((g) => (
                    <span
                      key={g}
                      className="rounded-md border border-[hsl(var(--border))] bg-[hsl(var(--background))]/70 px-2.5 py-1 text-xs"
                    >
                      {g}
                    </span>
                  ))}
                </div>
              )}

              {target.overview && (
                <p className="max-w-3xl text-sm leading-relaxed text-zinc-300">
                  {target.overview}
                </p>
              )}

              {/* Actions */}
              <div className="flex flex-wrap items-center gap-3 pt-2">
                {target.inLibraryId && onOpenLibraryItem ? (
                  <Button
                    size="default"
                    className="h-10 px-4"
                    onClick={() => onOpenLibraryItem(target.inLibraryId!)}
                  >
                    <ExternalLink className="h-4 w-4" />
                    Open in Library
                  </Button>
                ) : (
                  <Button
                    variant={isInWishlist ? "secondary" : "outline"}
                    size="default"
                    className="h-10 px-4"
                    disabled={togglingNotify}
                    onClick={handleToggleNotify}
                  >
                    {togglingNotify ? (
                      <Loader2 className="h-4 w-4 animate-spin" />
                    ) : isInWishlist ? (
                      <BellRing className="h-4 w-4 text-sky-400" />
                    ) : (
                      <Bell className="h-4 w-4" />
                    )}
                    {isInWishlist ? "Notifying When Available" : "Notify Me"}
                  </Button>
                )}
              </div>
            </div>
          </div>
        </div>
      </div>

      {/* Download Options Section */}
      <div className="rounded-2xl border border-[hsl(var(--border))] bg-[hsl(var(--card))] p-6">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h2 className="text-base font-medium text-[hsl(var(--foreground))]">
              Download Options
            </h2>
            <p className="text-xs text-[hsl(var(--muted-foreground))]">
              Select a release below to choose a destination folder and add it to qBittorrent.
            </p>
          </div>
          <Button
            type="button"
            variant="outline"
            size="sm"
            onClick={() => refetch()}
            disabled={isLoading}
          >
            {isLoading ? (
              <Loader2 className="h-3.5 w-3.5 animate-spin" />
            ) : (
              <RefreshCw className="h-3.5 w-3.5" />
            )}
            Refresh Sources
          </Button>
        </div>

        {/* Provider + Season Filters */}
        {!isLoading && options.length > 0 && (
          <div className="mt-4 flex flex-wrap items-center gap-2 border-b border-[hsl(var(--border))] pb-4">
            {(["all", "yts", "eztv", "qbt"] as const).map((p) => {
              const count = providerCounts[p] ?? 0;
              if (p !== "all" && count === 0) return null;
              const active = selectedProvider === p;
              return (
                <Button
                  key={p}
                  type="button"
                  size="sm"
                  variant={active ? "secondary" : "outline"}
                  onClick={() => setSelectedProvider(p)}
                >
                  {p === "all" ? "All Providers" : providerLabel(p)} ({count})
                </Button>
              );
            })}

            {seasons.length > 0 && (
              <div className="ml-auto flex flex-wrap items-center gap-1.5">
                <Button
                  type="button"
                  size="sm"
                  variant={selectedSeason === null ? "secondary" : "outline"}
                  onClick={() => setSelectedSeason(null)}
                >
                  All Seasons
                </Button>
                {seasons.map((s) => (
                  <Button
                    key={s}
                    type="button"
                    size="sm"
                    variant={selectedSeason === s ? "secondary" : "outline"}
                    onClick={() => setSelectedSeason(s)}
                  >
                    S{String(s).padStart(2, "0")}
                  </Button>
                ))}
              </div>
            )}
          </div>
        )}

        {/* Selected Option Save Path Bar */}
        {selectedOption && (
          <div className="mt-4 space-y-3 rounded-xl border border-emerald-500/30 bg-emerald-500/[0.06] p-4">
            <div className="flex flex-wrap items-start justify-between gap-2">
              <div className="min-w-0">
                <div className="text-xs font-medium uppercase tracking-wider text-emerald-300">
                  Ready to Add to qBittorrent
                </div>
                <div className="mt-0.5 truncate text-sm font-semibold text-[hsl(var(--foreground))]">
                  {selectedOption.title}
                </div>
                <div className="mt-0.5 text-xs text-[hsl(var(--muted-foreground))]">
                  {[
                    providerLabel(selectedOption.source),
                    selectedOption.quality,
                    selectedOption.torrent_type,
                    selectedOption.size,
                    `${selectedOption.seeds} seeds`,
                  ]
                    .filter(Boolean)
                    .join(" · ")}
                </div>
              </div>
              <Button
                type="button"
                variant="ghost"
                size="sm"
                onClick={() => setSelectedOption(null)}
              >
                Cancel
              </Button>
            </div>

            <div>
              <label className="mb-1.5 block text-xs font-medium text-[hsl(var(--foreground))]">
                Download Folder
              </label>
              {folders.length > 0 && (
                <div className="mb-2 flex flex-wrap gap-1.5">
                  {folders.map((f) => {
                    const active = savePath === f.path;
                    return (
                      <Button
                        key={f.id}
                        type="button"
                        size="sm"
                        variant={active ? "secondary" : "outline"}
                        onClick={() => setSavePath(f.path)}
                      >
                        <FolderOpen className="h-3.5 w-3.5" />
                        {f.path}
                      </Button>
                    );
                  })}
                </div>
              )}
              <div className="flex gap-2">
                <Input
                  type="text"
                  value={savePath}
                  onChange={(e) => setSavePath(e.target.value)}
                  placeholder="Default qBittorrent save path"
                  className="flex-1"
                />
                <Button
                  type="button"
                  variant="outline"
                  onClick={handleBrowseFolder}
                >
                  Browse...
                </Button>
              </div>
            </div>

            {addError && (
              <div className="rounded-lg border border-red-500/30 bg-red-500/10 px-3 py-2 text-xs text-red-300">
                {addError}
              </div>
            )}

            <div className="flex flex-wrap justify-end gap-2">
              <Button
                type="button"
                variant="outline"
                disabled={adding !== null}
                onClick={() => handleAddTorrent(true)}
              >
                {adding === "paused" ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                ) : (
                  <Pause className="h-3.5 w-3.5" />
                )}
                Add Paused
              </Button>
              <Button
                type="button"
                disabled={adding !== null}
                onClick={() => handleAddTorrent(false)}
              >
                {adding === "start" ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                ) : (
                  <Play className="h-3.5 w-3.5" />
                )}
                Add &amp; Start Download
              </Button>
            </div>
          </div>
        )}

        {/* Options List */}
        <div className="mt-4">
          {isLoading ? (
            <div className="flex items-center justify-center gap-2 py-12 text-sm text-[hsl(var(--muted-foreground))]">
              <Loader2 className="h-4 w-4 animate-spin text-[hsl(var(--primary))]" />
              Searching YTS, EZTV, and qBittorrent plugins...
            </div>
          ) : isError ? (
            <div className="rounded-xl border border-red-500/30 bg-red-500/10 p-4 text-sm text-red-300">
              Failed to search torrents:{" "}
              {error instanceof Error ? error.message : String(error)}
            </div>
          ) : filteredOptions.length === 0 ? (
            <div className="rounded-xl border border-[hsl(var(--border))] bg-[hsl(var(--background))]/40 p-8 text-center">
              <p className="text-sm font-medium text-[hsl(var(--foreground))]">
                No torrent downloads found yet
              </p>
              <p className="mt-1 text-xs text-[hsl(var(--muted-foreground))]">
                Use &ldquo;Notify Me&rdquo; above and Watchflow will notify you as soon as a release becomes available.
              </p>
            </div>
          ) : (
            <div className="space-y-2">
              {filteredOptions.map((opt, idx) => {
                const isSelected =
                  selectedOption?.magnet === opt.magnet &&
                  selectedOption?.title === opt.title;
                return (
                  <div
                    key={`${opt.source}-${opt.hash ?? idx}-${opt.title}`}
                    onClick={() => {
                      setSelectedOption(opt);
                      setAddError(null);
                    }}
                    className={cn(
                      "flex cursor-pointer flex-wrap items-center justify-between gap-3 rounded-xl border p-3.5 transition",
                      isSelected
                        ? "border-emerald-500/50 bg-emerald-500/10"
                        : "border-[hsl(var(--border))] bg-[hsl(var(--background))]/40 hover:border-white/20 hover:bg-white/[0.04]",
                    )}
                  >
                    <div className="min-w-0 flex-1 space-y-1">
                      <div className="flex flex-wrap items-center gap-2">
                        <span
                          className={cn(
                            "rounded border px-1.5 py-0.5 text-[10px] font-semibold",
                            providerBadge(opt.source),
                          )}
                        >
                          {providerLabel(opt.source)}
                        </span>
                        {opt.quality && (
                          <Badge variant="secondary">{opt.quality}</Badge>
                        )}
                        {opt.torrent_type && (
                          <span className="text-xs text-[hsl(var(--muted-foreground))]">
                            {opt.torrent_type}
                          </span>
                        )}
                        {opt.season != null && (
                          <Badge variant="secondary">
                            S{String(opt.season).padStart(2, "0")}
                            {opt.episode != null
                              ? `E${String(opt.episode).padStart(2, "0")}`
                              : ""}
                          </Badge>
                        )}
                      </div>
                      <div className="truncate text-sm font-medium text-[hsl(var(--foreground))]">
                        {opt.title}
                      </div>
                    </div>

                    <div className="flex items-center gap-4 text-xs text-[hsl(var(--muted-foreground))]">
                      {opt.size && (
                        <span className="inline-flex items-center gap-1">
                          <HardDrive className="h-3.5 w-3.5" />
                          {opt.size}
                        </span>
                      )}
                      <span className="inline-flex items-center gap-1 text-emerald-300">
                        <Users className="h-3.5 w-3.5" />
                        {opt.seeds}
                      </span>
                      <Button
                        type="button"
                        size="sm"
                        variant={isSelected ? "default" : "outline"}
                        onClick={(e) => {
                          e.stopPropagation();
                          setSelectedOption(opt);
                          setAddError(null);
                        }}
                      >
                        {isSelected ? (
                          <>
                            <Check className="h-3.5 w-3.5" /> Selected
                          </>
                        ) : (
                          <>
                            <Download className="h-3.5 w-3.5" /> Download
                          </>
                        )}
                      </Button>
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      </div>

      <Toast message={toastMessage} />
    </div>
  );
}
