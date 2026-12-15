import { useMemo, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import {
  ArrowLeft,
  Bookmark,
  CircleDashed,
  Clock,
  CloudRain,
  Compass,
  Eye,
  Film,
  Flame,
  FolderOpen,
  Play,
  RotateCcw,
  Star,
  Subtitles,
  Sun,
  Wrench,
} from "lucide-react";
import { api, localImageUrl } from "@/lib/api";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { FixMatchDialog } from "@/components/FixMatchDialog";
import { Tooltip } from "@/components/ui/tooltip";
import { cn, formatDuration } from "@/lib/utils";

function formatFileDuration(secs: number | null): string {
  if (!secs || secs <= 0) return "";
  const totalMins = Math.round(secs / 60);
  if (totalMins < 1) return "<1m";
  return formatDuration(totalMins);
}

function FileThumbnail({
  fileId,
  filePath,
  fallbackUrl,
  onPlay,
}: {
  fileId: number;
  filePath: string;
  fallbackUrl: string | null;
  onPlay: () => void;
}) {
  const { data: thumbPath } = useQuery({
    queryKey: ["file-thumb", fileId],
    queryFn: () => api.getFileThumbnail(fileId, filePath),
    staleTime: Infinity,
  });

  const src = localImageUrl(thumbPath ?? null) ?? fallbackUrl;

  return (
    <Tooltip content="Play Video" side="top" className="w-full">
      <button
        type="button"
        onClick={onPlay}
        className="group/thumb relative aspect-video w-full overflow-hidden bg-zinc-900 flex items-center justify-center cursor-pointer"
      >
      {src ? (
        <img
          src={src}
          alt=""
          loading="lazy"
          className="h-full w-full object-cover"
        />
      ) : (
        <Film className="h-6 w-6 text-[hsl(var(--muted-foreground))] opacity-40" strokeWidth={1.5} />
      )}
      <div className="absolute inset-0 flex items-center justify-center bg-black/30 opacity-80 transition-opacity duration-150 group-hover/thumb:bg-black/50 group-hover/thumb:opacity-100">
        <div className="flex h-10 w-10 items-center justify-center rounded-full bg-[hsl(var(--primary))] text-[hsl(var(--primary-foreground))] shadow-[inset_0_1px_0_rgba(255,255,255,0.2)] transition-transform duration-150 group-active/thumb:scale-[0.96]">
          <Play className="h-4 w-4 fill-current ml-0.5" />
        </div>
      </div>
      </button>
    </Tooltip>
  );
}

interface MediaDetailViewProps {
  mediaId: number;
  onBack: () => void;
  onFilterByDirector: (director: string) => void;
  onFilterByGenre: (genre: string) => void;
}

const DETAIL_STATUS_TABS = [
  {
    id: "to_watch" as const,
    label: "To Watch",
    Icon: Bookmark,
    activeClass: "border-amber-500/30 bg-amber-500/15 text-amber-400",
  },
  {
    id: "rewatch" as const,
    label: "To Rewatch",
    Icon: RotateCcw,
    activeClass: "border-violet-500/30 bg-violet-500/15 text-violet-400",
  },
  {
    id: "watching" as const,
    label: "Watching",
    Icon: Play,
    activeClass: "border-sky-500/30 bg-sky-500/15 text-sky-400",
  },
  {
    id: "watched" as const,
    label: "Watched",
    Icon: Eye,
    activeClass: "border-[#4cc38a]/30 bg-[#4cc38a]/15 text-[#4cc38a]",
  },
  {
    id: "untracked" as const,
    label: "Untracked",
    Icon: CircleDashed,
    activeClass: "border-white/15 bg-white/10 text-[hsl(var(--foreground))]",
  },
];

const DETAIL_MOOD_TABS = [
  {
    id: "light" as const,
    label: "Light",
    hint: "Effortless / Playful",
    Icon: Sun,
    activeClass: "border-amber-400/30 bg-amber-400/15 text-amber-300",
  },
  {
    id: "heavy" as const,
    label: "Heavy",
    hint: "Emotional / Reflective",
    Icon: CloudRain,
    activeClass: "border-blue-400/30 bg-blue-400/15 text-blue-400",
  },
  {
    id: "intense" as const,
    label: "Intense",
    hint: "Visceral / Adrenaline",
    Icon: Flame,
    activeClass: "border-rose-400/30 bg-rose-400/15 text-rose-400",
  },
  {
    id: "curious" as const,
    label: "Curious",
    hint: "Mental / Investigative",
    Icon: Compass,
    activeClass: "border-teal-400/30 bg-teal-400/15 text-teal-400",
  },
  {
    id: "uncategorized" as const,
    label: "Uncategorized",
    hint: "Needs mood sorting",
    Icon: CircleDashed,
    activeClass: "border-white/15 bg-white/10 text-[hsl(var(--foreground))]",
  },
];

export function MediaDetailView({
  mediaId,
  onBack,
  onFilterByDirector,
  onFilterByGenre,
}: MediaDetailViewProps) {
  const queryClient = useQueryClient();
  const [fixMatchOpen, setFixMatchOpen] = useState(false);
  const [activeSeason, setActiveSeason] = useState<number | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);

  const { data, isLoading } = useQuery({
    queryKey: ["media-detail", mediaId],
    queryFn: () => api.getMediaDetail(mediaId),
  });

  const seasons = useMemo(() => {
    if (!data) return [];
    const set = new Set<number>();
    for (const f of data.files) {
      set.add(f.season ?? 1);
    }
    return Array.from(set).sort((a, b) => a - b);
  }, [data]);

  const currentSeason = activeSeason ?? seasons[0] ?? 1;

  if (isLoading || !data) {
    return (
      <div className="flex h-64 items-center justify-center text-sm text-[hsl(var(--muted-foreground))]">
        Loading details...
      </div>
    );
  }

  const { item, files } = data;
  const backdropUrl = localImageUrl(item.backdrop_local_path);
  const posterUrl = localImageUrl(item.poster_local_path);
  const playTarget =
    item.media_type === "tv"
      ? item.next_episode_file_path || item.primary_file_path
      : item.primary_file_path;

  async function refresh() {
    await queryClient.invalidateQueries({ queryKey: ["media-detail", mediaId] });
    await queryClient.invalidateQueries({ queryKey: ["media-list"] });
    await queryClient.invalidateQueries({ queryKey: ["filter-options"] });
  }

  async function handlePlay(path: string) {
    setActionError(null);
    try {
      await api.playInPlayer(path);
      await refresh();
    } catch (err) {
      setActionError(String(err));
    }
  }

  async function handleToggleEpisode(fileId: number, watched: boolean) {
    await api.setFileWatched(fileId, !watched);
    await refresh();
  }

  const seasonFiles =
    item.media_type === "tv"
      ? files.filter((f) => (f.season ?? 1) === currentSeason)
      : files;

  return (
    <div className="space-y-6 pb-12">
      {/* Hero with backdrop */}
      <div className="relative overflow-hidden rounded-2xl border border-[hsl(var(--border))] bg-[hsl(var(--card))]">
        {backdropUrl && (
          <img
            src={backdropUrl}
            alt=""
            className="absolute inset-0 h-full w-full object-cover opacity-25 blur-[2px]"
          />
        )}
        <div className="absolute inset-0 bg-gradient-to-t from-[hsl(var(--card))] via-[hsl(var(--card))]/80 to-transparent" />

        <div className="relative z-10 p-6 md:p-8">
          <div className="mb-6 flex items-center justify-between gap-3">
            <Button variant="secondary" size="sm" onClick={onBack}>
              <ArrowLeft className="h-4 w-4" />
              Back to Library
            </Button>
            <div className="flex items-center gap-2">
              {playTarget && (
                <Button
                  variant="outline"
                  size="sm"
                  onClick={() => api.openInExplorer(playTarget)}
                >
                  <FolderOpen className="h-3.5 w-3.5" />
                  Show in Explorer
                </Button>
              )}
              <Button
                variant="outline"
                size="sm"
                onClick={() => setFixMatchOpen(true)}
              >
                <Wrench className="h-3.5 w-3.5" />
                Fix Match
              </Button>
            </div>
          </div>

          <div className="flex flex-col gap-6 md:flex-row">
            {/* Poster */}
            <div className="aspect-[2/3] w-44 shrink-0 self-start overflow-hidden rounded-xl border border-[hsl(var(--border))] bg-zinc-900 shadow-2xl">
              {posterUrl ? (
                <img
                  src={posterUrl}
                  alt={item.title}
                  className="h-full w-full object-cover"
                />
              ) : (
                <div className="flex h-full w-full items-center justify-center text-xs text-[hsl(var(--muted-foreground))]">
                  No Poster
                </div>
              )}
            </div>

            {/* Metadata */}
            <div className="flex-1 space-y-4">
              <div>
                <div className="flex flex-wrap items-center gap-2">
                  <Badge variant="secondary">
                    {item.media_type === "tv" ? "TV Series" : "Movie"}
                  </Badge>
                  {item.resolution && (
                    <Badge variant="secondary">{item.resolution}</Badge>
                  )}
                  {item.has_subtitles && (
                    <Badge variant="success">
                      <Subtitles className="h-3 w-3" /> Subtitles
                    </Badge>
                  )}
                  {item.watch_status === "watched" && (
                    <Badge variant="success">
                      <Eye className="h-3.5 w-3.5" /> Watched
                    </Badge>
                  )}
                  {item.watch_status === "rewatch" && (
                    <Badge variant="secondary">
                      <RotateCcw className="h-3 w-3" /> To Rewatch
                    </Badge>
                  )}
                </div>

                <h1 className="mt-3 text-3xl font-medium tracking-tight tabular-nums">
                  {item.title}{" "}
                  {item.year && (
                    <span className="font-normal text-[hsl(var(--muted-foreground))]">
                      ({item.year})
                    </span>
                  )}
                </h1>
              </div>

              <div className="flex flex-wrap items-center gap-4 text-sm text-[hsl(var(--muted-foreground))] tabular-nums">
                {item.rating && (
                  <span className="inline-flex items-center gap-1.5 font-medium text-[hsl(var(--foreground))]">
                    <Star className="h-4 w-4 fill-[hsl(var(--primary))] text-[hsl(var(--primary))]" />
                    {item.rating.toFixed(1)}
                  </span>
                )}
                {item.runtime && (
                  <span className="inline-flex items-center gap-1.5">
                    <Clock className="h-4 w-4" />
                    {formatDuration(item.runtime)}
                  </span>
                )}
                {item.director && (
                  <span>
                    Director:{" "}
                    <button
                      onClick={() => onFilterByDirector(item.director!)}
                      className="font-medium text-[hsl(var(--foreground))] hover:text-[hsl(var(--primary))] underline-offset-4 hover:underline cursor-pointer"
                    >
                      {item.director}
                    </button>
                  </span>
                )}
              </div>

              {item.genres.length > 0 && (
                <div className="flex flex-wrap gap-1.5">
                  {item.genres.map((g) => (
                    <button
                      key={g}
                      onClick={() => onFilterByGenre(g)}
                      className="rounded-md border border-[hsl(var(--border))] bg-[hsl(var(--background))]/70 px-2.5 py-1 text-xs hover:border-[hsl(var(--primary))]/50 hover:text-[hsl(var(--primary))] cursor-pointer"
                    >
                      {g}
                    </button>
                  ))}
                </div>
              )}

              {item.overview && (
                <p className="max-w-3xl text-sm leading-relaxed text-zinc-300">
                  {item.overview}
                </p>
              )}

              {item.cast_members.length > 0 && (
                <p className="text-xs text-[hsl(var(--muted-foreground))]">
                  <span className="font-medium text-zinc-300">Cast:</span>{" "}
                  {item.cast_members.join(", ")}
                </p>
              )}

              {/* Actions */}
              <div className="flex flex-wrap items-center gap-3 pt-2">
                {playTarget && (
                  <Button
                    size="default"
                    className="h-10 px-4"
                    onClick={() => handlePlay(playTarget)}
                  >
                    <Play className="h-4 w-4 fill-current" />
                    {item.watched_episodes > 0 && item.next_episode_label
                      ? `Continue (${item.next_episode_label})`
                      : item.next_episode_label
                        ? `Play (${item.next_episode_label})`
                        : "Play"}
                  </Button>
                )}
                <div
                  role="tablist"
                  aria-label="Watch status"
                  className="inline-flex h-10 flex-wrap items-center gap-1 rounded-lg border border-[hsl(var(--border))] bg-[hsl(var(--background))]/70 p-1"
                >
                  {DETAIL_STATUS_TABS.map(({ id, label, Icon, activeClass }) => {
                    const active = item.watch_status === id;
                    return (
                      <button
                        key={id}
                        type="button"
                        role="tab"
                        aria-selected={active}
                        onClick={async () => {
                          if (active) return;
                          await api.setWatchStatus(item.id, id);
                          await refresh();
                        }}
                        className={cn(
                          "inline-flex h-full items-center gap-1.5 rounded-md border px-3 text-xs font-medium transition-colors duration-150 cursor-pointer",
                          active
                            ? activeClass
                            : "border-transparent text-[hsl(var(--muted-foreground))] hover:bg-[hsl(var(--accent))]/50 hover:text-[hsl(var(--foreground))]",
                        )}
                      >
                        <Icon className="h-3.5 w-3.5 shrink-0" strokeWidth={1.75} />
                        <span>{label}</span>
                      </button>
                    );
                  })}
                </div>
                <div
                  role="tablist"
                  aria-label="Mood"
                  className="inline-flex h-10 flex-wrap items-center gap-1 rounded-lg border border-[hsl(var(--border))] bg-[hsl(var(--background))]/70 p-1"
                >
                  {DETAIL_MOOD_TABS.map(({ id, label, hint, Icon, activeClass }) => {
                    const active = item.mood === id;
                    return (
                      <Tooltip key={id} content={hint} side="top" className="h-full">
                        <button
                          type="button"
                          role="tab"
                          aria-selected={active}
                          onClick={async () => {
                            if (active) return;
                            await api.setMood(item.id, id);
                            await refresh();
                          }}
                          className={cn(
                            "inline-flex h-full items-center gap-1.5 rounded-md border px-2.5 text-xs font-medium transition-colors duration-150 cursor-pointer",
                            active
                              ? activeClass
                              : "border-transparent text-[hsl(var(--muted-foreground))] hover:bg-[hsl(var(--accent))]/50 hover:text-[hsl(var(--foreground))]",
                          )}
                        >
                          <Icon className="h-3.5 w-3.5 shrink-0" strokeWidth={1.75} />
                          <span>{label}</span>
                        </button>
                      </Tooltip>
                    );
                  })}
                </div>
              </div>

              {actionError && (
                <p className="rounded-lg border border-red-500/30 bg-red-500/10 px-3 py-2 text-xs text-red-400">
                  {actionError}
                </p>
              )}
            </div>
          </div>
        </div>
      </div>

      {/* Episodes or Local Files */}
      <div className="rounded-2xl border border-[hsl(var(--border))] bg-[hsl(var(--card))] p-6">
        <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
          <h2 className="text-base font-medium">
            {item.media_type === "tv" ? "Episodes on Disk" : "Local Video Files"}
          </h2>

          {item.media_type === "tv" && seasons.length > 1 && (
            <div className="flex flex-wrap gap-1.5">
              {seasons.map((s) => (
                <Button
                  key={s}
                  size="sm"
                  variant={currentSeason === s ? "default" : "secondary"}
                  onClick={() => setActiveSeason(s)}
                >
                  Season {s}
                </Button>
              ))}
            </div>
          )}
        </div>

        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4">
          {seasonFiles.map((file) => {
            const cardTitle =
              item.media_type === "movie"
                ? item.title
                : file.episode_title || file.file_name;
            const showSubtitle = cardTitle !== file.file_name;
            const durationText =
              formatFileDuration(file.duration_secs) ||
              (item.media_type === "tv" && item.runtime ? formatDuration(item.runtime) : "");
            return (
              <div
                key={file.id}
                className={cn(
                  "group flex flex-col overflow-hidden rounded-xl border border-[hsl(var(--border))] bg-[hsl(var(--background))] transition-[border-color,opacity] duration-150 hover:border-white/20",
                  file.watched && "opacity-55 hover:opacity-95",
                )}
              >
                <div className="relative">
                  <FileThumbnail
                    fileId={file.id}
                    filePath={file.file_path}
                    fallbackUrl={backdropUrl}
                    onPlay={() => handlePlay(file.file_path)}
                  />
                  <Tooltip
                    content={file.watched ? "Mark Unwatched" : "Mark Watched"}
                    side="top"
                  >
                    <button
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation();
                        handleToggleEpisode(file.id, file.watched);
                      }}
                      className={cn(
                        "absolute left-2 top-2 z-10 flex h-7 w-7 items-center justify-center rounded-md border backdrop-blur-sm transition-colors cursor-pointer",
                        file.watched
                          ? "border-emerald-400/50 bg-emerald-500/25 text-emerald-300"
                          : "border-white/15 bg-black/60 text-zinc-300 hover:bg-black/80 hover:text-white",
                      )}
                    >
                      <Eye className="h-3.5 w-3.5" />
                    </button>
                  </Tooltip>
                  {file.season !== null && file.episode !== null && (
                    <Badge
                      variant="outline"
                      className="pointer-events-none absolute right-2 top-2 z-10 border-white/15 bg-black/70 text-white backdrop-blur-sm"
                    >
                      S{String(file.season).padStart(2, "0")}E
                      {String(file.episode).padStart(2, "0")}
                    </Badge>
                  )}
                  {(file.resolution || file.has_subtitles) && (
                    <div className="pointer-events-none absolute bottom-2 left-2 z-10 flex items-center gap-1">
                      {file.resolution && (
                        <Badge
                          variant="outline"
                          className="border-white/15 bg-black/70 px-1.5 py-0 text-[10px] text-white backdrop-blur-sm"
                        >
                          {file.resolution}
                        </Badge>
                      )}
                      {file.has_subtitles && (
                        <Badge
                          variant="success"
                          className="bg-black/70 px-1.5 py-0 text-[10px] backdrop-blur-sm"
                        >
                          SRT
                        </Badge>
                      )}
                    </div>
                  )}
                  {durationText && (
                    <Badge
                      variant="outline"
                      className="pointer-events-none absolute bottom-2 right-2 z-10 gap-1 border-white/15 bg-black/70 px-1.5 py-0 font-mono text-[10px] text-white backdrop-blur-sm tabular-nums"
                    >
                      <Clock className="h-2.5 w-2.5" />
                      {durationText}
                    </Badge>
                  )}
                </div>

                <div className="flex min-w-0 flex-1 flex-col justify-center gap-1 p-3">
                  <p
                    className="truncate text-sm font-medium"
                    title={cardTitle}
                  >
                    {cardTitle}
                  </p>
                  {showSubtitle && (
                    <span
                      className="truncate text-[11px] text-[hsl(var(--muted-foreground))]"
                      title={file.file_name}
                    >
                      {file.file_name}
                    </span>
                  )}
                </div>
              </div>
            );
          })}
        </div>
      </div>

      <FixMatchDialog
        open={fixMatchOpen}
        onOpenChange={setFixMatchOpen}
        mediaId={item.id}
        initialTitle={item.title}
        initialType={item.media_type}
        initialYear={item.year}
        onMatched={refresh}
      />
    </div>
  );
}
