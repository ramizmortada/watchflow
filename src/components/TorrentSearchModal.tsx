import { useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { open as openDialog } from "@tauri-apps/plugin-dialog";
import {
  Bell,
  Download,
  Film,
  FolderOpen,
  Loader2,
  Pause,
  Play,
  Tv,
} from "lucide-react";
import { api } from "@/lib/api";
import type { UnifiedTorrentOption } from "@/types";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";

export interface TorrentSearchTarget {
  tmdbId: number;
  mediaType: "movie" | "tv";
  title: string;
  year: number | null;
  posterSrc: string | null;
  overview: string | null;
  inWishlist: boolean;
}

interface TorrentSearchModalProps {
  target: TorrentSearchTarget | null;
  onClose: () => void;
  onAddedToDownloads: (msg: string) => void;
  onAddToWishlist?: (target: TorrentSearchTarget) => Promise<void>;
}

export function TorrentSearchModal({
  target,
  onClose,
  onAddedToDownloads,
  onAddToWishlist,
}: TorrentSearchModalProps) {
  const queryClient = useQueryClient();
  const [selected, setSelected] = useState<UnifiedTorrentOption | null>(null);
  const [savePath, setSavePath] = useState<string>("");
  const [seasonFilter, setSeasonFilter] = useState<string>("all");
  const [providerFilter, setProviderFilter] = useState<string>("all");
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const { data: folders = [] } = useQuery({
    queryKey: ["folders"],
    queryFn: api.listFolders,
  });

  const {
    data: results = [],
    isLoading,
    error: searchError,
  } = useQuery({
    queryKey: ["unified-torrent-search", target?.tmdbId, target?.mediaType],
    queryFn: () =>
      api.searchTorrentsForTitle({
        tmdbId: target!.tmdbId,
        mediaType: target!.mediaType,
        title: target!.title,
        year: target!.year,
      }),
    enabled: Boolean(target),
    retry: false,
  });

  const relevantFolders = folders.filter((f) =>
    target?.mediaType === "tv" ? f.media_hint === "tv" : f.media_hint === "movie",
  );
  const defaultPath = relevantFolders[0]?.path ?? folders[0]?.path ?? "";

  function chooseOption(opt: UnifiedTorrentOption) {
    setSavePath(defaultPath);
    setSelected(opt);
    setError(null);
  }

  async function handleBrowse() {
    const picked = await openDialog({
      directory: true,
      multiple: false,
      title: "Select Download Folder",
    });
    if (typeof picked === "string" && picked.trim()) {
      setSavePath(picked);
    }
  }

  async function handleQueue(paused: boolean) {
    if (!target || !selected) return;
    setSubmitting(true);
    setError(null);
    try {
      await api.qbtAddMagnet(
        selected.magnet,
        savePath.trim() || null,
        paused,
        {
          category: target.mediaType === "tv" ? "tv" : "movies",
          torrentUrl: selected.torrent_url ?? undefined,
          hash: selected.hash || undefined,
          title: target.title,
          year: target.year ?? undefined,
          resolution: selected.quality,
          tmdbId: target.tmdbId,
          mediaType: target.mediaType,
        },
      );
      queryClient.invalidateQueries({ queryKey: ["qbt-torrents"] });
      setSelected(null);
      onClose();
      onAddedToDownloads(
        paused
          ? `Added ${target.title} (${selected.quality}) paused to qBittorrent`
          : `Started downloading ${target.title} (${selected.quality})`,
      );
    } catch (err) {
      setError(String(err));
    } finally {
      setSubmitting(false);
    }
  }

  const seasons = Array.from(
    new Set(
      results
        .map((r) => r.season)
        .filter((s): s is number => s !== null && s > 0),
    ),
  ).sort((a, b) => a - b);

  const providers = Array.from(new Set(results.map((r) => r.source)));

  const visibleResults = results.filter((r) => {
    if (providerFilter !== "all" && r.source !== providerFilter) return false;
    if (seasonFilter === "all") return true;
    return String(r.season ?? 0) === seasonFilter;
  });

  return (
    <Dialog
      open={Boolean(target)}
      onOpenChange={(o) => {
        if (!o && !submitting) {
          setSelected(null);
          setSeasonFilter("all");
          setProviderFilter("all");
          onClose();
        }
      }}
    >
      <DialogContent
        className="max-w-2xl p-6"
        onClose={() => {
          if (!submitting) {
            setSelected(null);
            setSeasonFilter("all");
            setProviderFilter("all");
            onClose();
          }
        }}
      >
        {target && (
          <div className="space-y-4">
            <DialogHeader className="mb-2">
              <div className="flex items-center gap-3">
                {target.posterSrc ? (
                  <img
                    src={target.posterSrc}
                    alt={target.title}
                    className="h-14 w-10 rounded-md object-cover ring-1 ring-white/10"
                  />
                ) : (
                  <div className="flex h-14 w-10 items-center justify-center rounded-md bg-zinc-900">
                    {target.mediaType === "tv" ? (
                      <Tv className="h-4 w-4 opacity-40" />
                    ) : (
                      <Film className="h-4 w-4 opacity-40" />
                    )}
                  </div>
                )}
                <div className="min-w-0">
                  <DialogTitle className="truncate">
                    {target.title} {target.year ? `(${target.year})` : ""}
                  </DialogTitle>
                  <DialogDescription>
                    {target.mediaType === "tv"
                      ? "Available TV torrents (EZTV & qBittorrent plugins)"
                      : "Available Movie torrents (YTS)"}
                  </DialogDescription>
                </div>
              </div>
            </DialogHeader>

            {error && (
              <div className="rounded-lg border border-red-500/30 bg-red-500/10 px-3 py-2 text-xs text-red-300">
                {error}
              </div>
            )}

            {selected ? (
              <div className="space-y-4">
                <div className="rounded-xl border border-[hsl(var(--border))] bg-[hsl(var(--background))]/70 p-3 text-xs space-y-1">
                  <div className="font-medium text-[hsl(var(--foreground))]">
                    {selected.title}
                  </div>
                  <div className="text-[hsl(var(--muted-foreground))]">
                    {selected.quality}
                    {selected.torrent_type ? ` ${selected.torrent_type}` : ""} ·{" "}
                    {selected.size} · {selected.seeds} seeds ·{" "}
                    <span className="uppercase">{selected.source}</span>
                  </div>
                </div>

                <div className="space-y-2">
                  <div className="flex items-center justify-between gap-2">
                    <label className="block text-xs font-medium text-[hsl(var(--muted-foreground))]">
                      Download Location
                    </label>
                    {relevantFolders.length > 0 && (
                      <div className="flex flex-wrap gap-1.5">
                        {relevantFolders.map((f) => (
                          <button
                            key={f.id}
                            type="button"
                            onClick={() => setSavePath(f.path)}
                            className={
                              savePath === f.path
                                ? "inline-flex items-center gap-1 rounded-md border border-emerald-500/40 bg-emerald-500/15 px-2 py-0.5 text-[11px] font-medium text-emerald-300 cursor-pointer"
                                : "inline-flex items-center gap-1 rounded-md border border-[hsl(var(--border))] bg-[hsl(var(--background))] px-2 py-0.5 text-[11px] text-[hsl(var(--muted-foreground))] cursor-pointer"
                            }
                          >
                            <FolderOpen className="h-3 w-3" />
                            <span className="max-w-[180px] truncate">{f.path}</span>
                          </button>
                        ))}
                      </div>
                    )}
                  </div>
                  <div className="flex gap-2">
                    <Input
                      value={savePath}
                      onChange={(e) => setSavePath(e.target.value)}
                      placeholder="Leave empty for qBittorrent default folder..."
                      className="font-mono text-xs"
                    />
                    <Button type="button" variant="outline" onClick={handleBrowse}>
                      Browse...
                    </Button>
                  </div>
                </div>

                <div className="flex items-center justify-between border-t border-[hsl(var(--border))] pt-4">
                  <Button
                    type="button"
                    variant="ghost"
                    disabled={submitting}
                    onClick={() => setSelected(null)}
                  >
                    Back to Results
                  </Button>
                  <div className="flex items-center gap-2">
                    <Button
                      type="button"
                      variant="outline"
                      disabled={submitting}
                      onClick={() => handleQueue(true)}
                    >
                      {submitting ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Pause className="h-3.5 w-3.5" />}
                      Add Paused
                    </Button>
                    <Button
                      type="button"
                      disabled={submitting}
                      onClick={() => handleQueue(false)}
                    >
                      {submitting ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Play className="h-3.5 w-3.5" />}
                      Add &amp; Start
                    </Button>
                  </div>
                </div>
              </div>
            ) : (
              <div className="space-y-3">
                {(seasons.length > 0 || providers.length > 1) && (
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex flex-wrap items-center gap-1.5">
                      {seasons.length > 0 && (
                        <>
                          <Button
                            type="button"
                            size="sm"
                            variant={seasonFilter === "all" ? "default" : "outline"}
                            onClick={() => setSeasonFilter("all")}
                          >
                            All Seasons
                          </Button>
                          {seasons.map((s) => (
                            <Button
                              key={s}
                              type="button"
                              size="sm"
                              variant={seasonFilter === String(s) ? "default" : "outline"}
                              onClick={() => setSeasonFilter(String(s))}
                            >
                              Season {s}
                            </Button>
                          ))}
                        </>
                      )}
                    </div>
                    {providers.length > 1 && (
                      <div className="flex items-center gap-1">
                        <Button
                          type="button"
                          size="sm"
                          variant={providerFilter === "all" ? "secondary" : "ghost"}
                          onClick={() => setProviderFilter("all")}
                        >
                          All Sources
                        </Button>
                        {providers.map((p) => (
                          <Button
                            key={p}
                            type="button"
                            size="sm"
                            variant={providerFilter === p ? "secondary" : "ghost"}
                            onClick={() => setProviderFilter(p)}
                            className="uppercase"
                          >
                            {p}
                          </Button>
                        ))}
                      </div>
                    )}
                  </div>
                )}

                <div className="max-h-80 space-y-1.5 overflow-y-auto pr-1">
                  {isLoading ? (
                    <div className="flex items-center justify-center gap-2 py-12 text-xs text-[hsl(var(--muted-foreground))]">
                      <Loader2 className="h-4 w-4 animate-spin" />
                      Searching for torrents...
                    </div>
                  ) : searchError ? (
                    <div className="rounded-xl border border-red-500/30 bg-red-500/10 p-4 text-center text-xs text-red-300">
                      {String(searchError)}
                    </div>
                  ) : visibleResults.length === 0 ? (
                    <div className="rounded-xl border border-dashed border-[hsl(var(--border))] p-8 text-center space-y-3">
                      <p className="text-xs text-[hsl(var(--muted-foreground))]">
                        No torrents found right now for &ldquo;{target.title}&rdquo;.
                      </p>
                      {!target.inWishlist && onAddToWishlist && (
                        <Button
                          type="button"
                          size="sm"
                          variant="outline"
                          onClick={() => onAddToWishlist(target)}
                        >
                          <Bell className="h-3.5 w-3.5" />
                          Notify When Available
                        </Button>
                      )}
                    </div>
                  ) : (
                    visibleResults.map((opt, idx) => (
                      <div
                        key={`${opt.hash}-${idx}`}
                        className="flex items-center justify-between gap-3 rounded-xl border border-[hsl(var(--border))] bg-[hsl(var(--background))]/60 px-3 py-2.5 hover:border-white/20"
                      >
                        <div className="min-w-0 flex-1 space-y-0.5">
                          <div className="truncate text-xs font-medium text-[hsl(var(--foreground))]">
                            {opt.title}
                          </div>
                          <div className="flex flex-wrap items-center gap-2 text-[11px] text-[hsl(var(--muted-foreground))] font-mono">
                            <span>{opt.quality}{opt.torrent_type ? ` ${opt.torrent_type}` : ""}</span>
                            <span>·</span>
                            <span>{opt.size}</span>
                            <span>·</span>
                            <span className="text-emerald-400">{opt.seeds} seeds</span>
                            {opt.season !== null && (
                              <>
                                <span>·</span>
                                <span>
                                  S{String(opt.season).padStart(2, "0")}
                                  {opt.episode !== null ? `E${String(opt.episode).padStart(2, "0")}` : ""}
                                </span>
                              </>
                            )}
                            <span>·</span>
                            <span className="uppercase">{opt.source}</span>
                          </div>
                        </div>
                        <Button
                          type="button"
                          size="sm"
                          variant="outline"
                          onClick={() => chooseOption(opt)}
                        >
                          <Download className="h-3.5 w-3.5" />
                          Download
                        </Button>
                      </div>
                    ))
                  )}
                </div>
              </div>
            )}
          </div>
        )}
      </DialogContent>
    </Dialog>
  );
}
