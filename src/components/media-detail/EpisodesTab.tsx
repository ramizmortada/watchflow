import type { Dispatch, RefObject, SetStateAction } from "react";
import {
  CheckCircle2,
  CircleDashed,
  Download,
  Eye,
  Loader2,
  Subtitles,
  Tv,
} from "lucide-react";
import { PlayableCard } from "@/components/PlayableCard";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { CardBadge, CardProgressBar } from "@/components/ui/card-badge";
import { SegmentedTabs } from "@/components/ui/segmented-tabs";
import { Tooltip } from "@/components/ui/tooltip";
import type { ToastContent } from "@/components/ui/toast";
import type { PlaybackMeta } from "@/lib/playback";
import { cn, formatDuration } from "@/lib/utils";
import type {
  MediaFile,
  MediaItem,
  NextEpisodeCard,
  PlaybackProgress,
  TmdbTvEpisode,
} from "@/types";
import { FileThumbnail } from "./FileThumbnail";
import {
  formatFileDuration,
  saveRememberedTitleTab,
  type TitleSectionTab,
} from "./helpers";
import type { FileMenuState, SubtitleTarget } from "../MediaDetailView";

export interface EpisodesTabProps {
  backdropUrl: string | null;
  bookmarkLabel: (bookmark: PlaybackProgress) => string;
  bookmarkMap: Map<string, PlaybackProgress>;
  bookmarkProgressPct: (bookmark: PlaybackProgress) => number;
  currentSeason: number;
  effectiveMediaId: number | null;
  extraLocalFiles: MediaFile[];
  handleJumpToEpisodeDownload: (seasonNum: number, episodeNum: number) => void;
  handleMarkSeasonWatched: (watched: boolean) => Promise<void>;
  handlePlay: (path: string, meta?: PlaybackMeta) => Promise<void>;
  handleToggleEpisode: (fileId: number, watched: boolean) => Promise<void>;
  handleToggleShowEpisode: (
    seasonNumber: number,
    episodeNumber: number,
    episodeTitle?: string | null,
    epRuntime?: number | null,
  ) => Promise<void>;
  item: MediaItem | null;
  loadingEpisodes: boolean;
  localPlaybackMeta: (file: MediaFile | null, ep?: TmdbTvEpisode) => PlaybackMeta;
  mediaType: "movie" | "tv";
  mergedEpisodes: { ep: TmdbTvEpisode; file: MediaFile | null }[];
  nextEpisode: NextEpisodeCard | null;
  runtime: number | null;
  seasonFiles: MediaFile[];
  seasonProgressMap: Map<number, { downloaded: number; total: number }>;
  seasons: number[];
  setActiveSeason: Dispatch<SetStateAction<number | null>>;
  setActiveSectionTab: Dispatch<SetStateAction<TitleSectionTab>>;
  setFileMenu: Dispatch<SetStateAction<FileMenuState>>;
  setShowSubtitlesPicker: Dispatch<SetStateAction<boolean>>;
  setSubtitleTarget: Dispatch<SetStateAction<SubtitleTarget | null>>;
  showToast: (input: ToastContent) => void;
  title: string;
  tmdbEpisodes: TmdbTvEpisode[];
  userPickedTabRef: RefObject<boolean>;
  watchedEpSet: Set<string>;
}

export function EpisodesTab({
  backdropUrl,
  bookmarkLabel,
  bookmarkMap,
  bookmarkProgressPct,
  currentSeason,
  effectiveMediaId,
  extraLocalFiles,
  handleJumpToEpisodeDownload,
  handleMarkSeasonWatched,
  handlePlay,
  handleToggleEpisode,
  handleToggleShowEpisode,
  item,
  loadingEpisodes,
  localPlaybackMeta,
  mediaType,
  mergedEpisodes,
  nextEpisode,
  runtime,
  seasonFiles,
  seasonProgressMap,
  seasons,
  setActiveSeason,
  setActiveSectionTab,
  setFileMenu,
  setShowSubtitlesPicker,
  setSubtitleTarget,
  showToast,
  title,
  tmdbEpisodes,
  userPickedTabRef,
  watchedEpSet,
}: EpisodesTabProps) {
  return (
        <div className="space-y-4">
          {mediaType === "tv" && nextEpisode && (() => {
            const ep = nextEpisode;
            const tmdbEp =
              currentSeason === ep.season_number
                ? tmdbEpisodes.find((e) => e.episode_number === ep.episode_number)
                : undefined;
            const epName = ep.episode_title ?? tmdbEp?.name ?? null;
            const runtimeMins = ep.runtime ?? tmdbEp?.runtime ?? null;
            const still = ep.season_number === currentSeason ? tmdbEp?.still_url ?? backdropUrl : backdropUrl;
            const onDisk = Boolean(ep.file_path);
            const playOrFind = () => {
              if (ep.file_path) {
                void handlePlay(ep.file_path, {
                  title: item?.title ?? title ?? null,
                  mediaItemId: ep.media_item_id,
                  season: ep.season_number,
                  episode: ep.episode_number,
                  fileId: ep.file_id,
                  episodeTitle: epName,
                  runtime: runtimeMins,
                });
              } else {
                handleJumpToEpisodeDownload(ep.season_number, ep.episode_number);
              }
            };
            const markWatched = () => {
              void handleToggleShowEpisode(
                ep.season_number,
                ep.episode_number,
                epName,
                runtimeMins,
              ).catch((err) => {
                showToast(err instanceof Error ? err.message : String(err));
              });
            };
            return (
              <PlayableCard
                variant="detail"
                mediaType="tv"
                title={item?.title ?? title ?? ""}
                seasonNumber={ep.season_number}
                episodeNumber={ep.episode_number}
                episodeTitle={epName}
                stillUrl={still}
                onDisk={onDisk}
                runtimeLabel={runtimeMins ? formatDuration(runtimeMins) : null}
                highlightLabel="Next Episode"
                onPlay={playOrFind}
                onMarkWatched={markWatched}
              />
            );
          })()}

          {/* The tab already names this section (Local Files / Episodes), so the
              toolbar carries only the season progress, picker and watched
              controls. Movies have none of these, so no row is rendered. */}
          {mediaType === "tv" && (
            <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
              {(() => {
                const prog = seasonProgressMap.get(currentSeason);
                if (!prog || prog.total === 0) return null;
                const complete = prog.downloaded >= prog.total;
                const partial = prog.downloaded > 0 && !complete;
                return (
                  <Badge
                    variant={complete ? "success" : "secondary"}
                    className={cn(
                      partial && "border-amber-500/30 bg-amber-500/15 text-amber-300",
                    )}
                  >
                    {complete ? (
                      <CheckCircle2 className="h-3 w-3" />
                    ) : partial ? (
                      <CircleDashed className="h-3 w-3" />
                    ) : null}
                    {prog.downloaded}/{prog.total} Downloaded
                  </Badge>
                );
              })()}

              {seasons.length > 0 && (
                <SegmentedTabs
                  ariaLabel="Seasons"
                  className="flex-wrap min-h-9 h-auto py-1"
                  value={String(currentSeason)}
                  onChange={(val) => setActiveSeason(Number(val))}
                  items={seasons.map((s) => {
                    const prog = seasonProgressMap.get(s);
                    const complete = prog && prog.total > 0 && prog.downloaded >= prog.total;
                    const partial = prog && prog.downloaded > 0 && !complete;
                    return {
                      id: String(s),
                      label: `S${String(s).padStart(2, "0")}`,
                      Icon: complete
                        ? CheckCircle2
                        : partial
                          ? CircleDashed
                          : undefined,
                      count: prog && prog.downloaded > 0 ? prog.downloaded : undefined,
                    };
                  })}
                />
              )}
              {tmdbEpisodes.length > 0 && (() => {
                const seasonWatchedCount = tmdbEpisodes.filter((ep) =>
                  watchedEpSet.has(`${currentSeason}:${ep.episode_number}`),
                ).length;
                const allSeasonWatched = seasonWatchedCount >= tmdbEpisodes.length;
                return (
                  <div className="flex items-center gap-2">
                    <span className="font-mono text-xs text-[hsl(var(--muted-foreground))] tabular-nums">
                      {seasonWatchedCount}/{tmdbEpisodes.length} watched
                    </span>
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      className="h-7 gap-1.5 text-xs"
                      onClick={() => handleMarkSeasonWatched(!allSeasonWatched)}
                    >
                      <Eye className="h-3.5 w-3.5" />
                      {allSeasonWatched ? "Unmark Season" : "Mark Season Watched"}
                    </Button>
                  </div>
                );
              })()}
            </div>
          )}

          {mediaType === "tv" && loadingEpisodes && tmdbEpisodes.length === 0 && extraLocalFiles.length === 0 ? (
            <div className="flex items-center justify-center gap-2 py-10 text-sm text-[hsl(var(--muted-foreground))]">
              <Loader2 className="h-4 w-4 animate-spin" />
              Loading Season {currentSeason} episodes...
            </div>
          ) : (
            <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4">
              {mediaType === "tv" &&
                mergedEpisodes.map(({ ep, file }) => {
                  const epCode = `S${String(ep.season_number).padStart(2, "0")}E${String(
                    ep.episode_number,
                  ).padStart(2, "0")}`;

                  const epWatched = watchedEpSet.has(
                    `${ep.season_number}:${ep.episode_number}`,
                  );
                  const epBookmark =
                    bookmarkMap.get(
                      `${ep.season_number}:${ep.episode_number}`,
                    ) ?? null;

                  if (file) {
                    const cardTitle = file.episode_title || ep.name || file.file_name;
                    const showSubtitle = cardTitle !== file.file_name;
                    const durationText =
                      formatFileDuration(file.duration_secs) ||
                      (ep.runtime ? formatDuration(ep.runtime) : "") ||
                      (runtime ? formatDuration(runtime) : "");

                    return (
                      <div
                        key={`ep-${ep.episode_number}-file-${file.id}`}
                        onContextMenu={(e) => {
                          e.preventDefault();
                          e.stopPropagation();
                          setFileMenu({
                            x: e.clientX,
                            y: e.clientY,
                            file,
                          });
                        }}
                        className={cn(
                          "group flex flex-col overflow-hidden rounded-xl border border-[hsl(var(--border))] bg-[hsl(var(--background))] transition-[border-color,opacity] duration-150 hover:border-white/20",
                          epWatched && "opacity-55 hover:opacity-95",
                        )}
                      >
                        <div className="relative">
                          <FileThumbnail
                            fileId={file.id}
                            filePath={file.file_path}
                            fallbackUrl={ep.still_url ?? backdropUrl}
                            onPlay={() =>
                              handlePlay(file.file_path, localPlaybackMeta(file, ep))
                            }
                            playLabel={
                              epBookmark
                                ? bookmarkLabel(epBookmark)
                                : epWatched
                                  ? "Play again"
                                  : "Play"
                            }
                          />
                          <Tooltip
                            content={epWatched ? "Mark Unwatched" : "Mark Watched"}
                            side="top"
                            className="absolute left-2 top-2 z-10"
                          >
                            <button
                              type="button"
                              onClick={(e) => {
                                e.stopPropagation();
                                handleToggleShowEpisode(
                                  ep.season_number,
                                  ep.episode_number,
                                  ep.name,
                                  ep.runtime,
                                );
                              }}
                              className={cn(
                                "flex h-6 w-6 items-center justify-center rounded transition-colors cursor-pointer",
                                epWatched
                                  ? "bg-[hsl(var(--primary))] text-[hsl(var(--primary-foreground))]"
                                  : "bg-black/80 text-zinc-200 hover:bg-black/95 hover:text-white",
                              )}
                            >
                              <Eye className="h-3.5 w-3.5" />
                            </button>
                          </Tooltip>
                          <CardBadge className="pointer-events-none absolute right-2 top-2 z-10">
                            {epCode}
                          </CardBadge>
                          {(file.resolution || file.has_subtitles) && (
                            <div className="pointer-events-none absolute bottom-2 left-2 z-10 flex items-center gap-1">
                              {file.resolution && (
                                <CardBadge>{file.resolution}</CardBadge>
                              )}
                              {file.has_subtitles && (
                                <CardBadge tone="success">SRT</CardBadge>
                              )}
                            </div>
                          )}
                          {durationText && (
                            <CardBadge className="pointer-events-none absolute bottom-2 right-2 z-10">
                              {durationText}
                            </CardBadge>
                          )}
                        </div>
                        <CardProgressBar
                          percent={
                            epBookmark
                              ? bookmarkProgressPct(epBookmark)
                              : epWatched
                                ? 100
                                : 0
                          }
                        />

                        <div className="flex min-w-0 flex-1 items-center justify-between gap-2 p-3">
                          <div className="min-w-0 flex-1">
                            <Tooltip content={cardTitle} side="top" className="block w-full" multiline>
                              <p className="truncate text-sm font-medium">{cardTitle}</p>
                            </Tooltip>
                            {showSubtitle && (
                              <Tooltip
                                content={file.file_name}
                                side="top"
                                className="block w-full"
                                multiline
                              >
                                <span className="block truncate text-[11px] text-[hsl(var(--muted-foreground))]">
                                  {file.file_name}
                                </span>
                              </Tooltip>
                            )}
                          </div>
                          {item && (
                            <Tooltip content="Find Subtitles" side="top">
                              <button
                                type="button"
                                onClick={(e) => {
                                  e.stopPropagation();
                                  setSubtitleTarget({
                                    filePath: file.file_path,
                                    label: epCode,
                                    season: ep.season_number,
                                    episode: ep.episode_number,
                                  });
                                  setShowSubtitlesPicker(true);
                                  userPickedTabRef.current = true;
                                  setActiveSectionTab("subtitles");
                                  saveRememberedTitleTab(effectiveMediaId, "subtitles");
                                }}
                                className="inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-md border border-[hsl(var(--border))] bg-[hsl(var(--card))] text-[hsl(var(--muted-foreground))] transition hover:text-[hsl(var(--foreground))] cursor-pointer"
                              >
                                <Subtitles className="h-3.5 w-3.5" />
                              </button>
                            </Tooltip>
                          )}
                        </div>
                      </div>
                    );
                  }

                  // Episode not downloaded yet — show Download button
                  const epDuration = ep.runtime
                    ? formatDuration(ep.runtime)
                    : runtime
                      ? formatDuration(runtime)
                      : "";
                  return (
                    <div
                      key={`ep-${ep.season_number}-${ep.episode_number}`}
                      onClick={() =>
                        handleJumpToEpisodeDownload(ep.season_number, ep.episode_number)
                      }
                      className={cn(
                        "group flex cursor-pointer flex-col overflow-hidden rounded-xl border border-[hsl(var(--border))] bg-[hsl(var(--background))]/70 transition hover:border-white/20",
                        epWatched && "opacity-55 hover:opacity-95",
                      )}
                    >
                      <div className="relative aspect-video w-full overflow-hidden bg-zinc-900">
                        {ep.still_url || backdropUrl ? (
                          <img
                            src={ep.still_url ?? backdropUrl!}
                            alt={ep.name}
                            loading="lazy"
                            className="h-full w-full object-cover opacity-75 transition duration-200 group-hover:opacity-100"
                          />
                        ) : (
                          <div className="flex h-full w-full items-center justify-center text-zinc-600">
                            <Tv className="h-7 w-7 opacity-40" />
                          </div>
                        )}
                        <div className="absolute inset-0 flex items-center justify-center bg-black/35 opacity-0 transition-opacity group-hover:opacity-100">
                          <span className="inline-flex items-center gap-1.5 rounded-full bg-emerald-500 px-3 py-1.5 text-xs font-semibold text-zinc-950 shadow">
                            <Download className="h-3.5 w-3.5" />
                            Download {epCode}
                          </span>
                        </div>
                        <Tooltip
                          content={epWatched ? "Mark Unwatched" : "Mark Watched"}
                          side="top"
                          className="absolute left-2 top-2 z-10"
                        >
                          <button
                            type="button"
                            onClick={(e) => {
                              e.stopPropagation();
                              handleToggleShowEpisode(
                                ep.season_number,
                                ep.episode_number,
                                ep.name,
                                ep.runtime,
                              );
                            }}
                            className={cn(
                              "flex h-6 w-6 items-center justify-center rounded transition-colors cursor-pointer",
                              epWatched
                                ? "bg-[hsl(var(--primary))] text-[hsl(var(--primary-foreground))]"
                                : "bg-black/80 text-zinc-200 hover:bg-black/95 hover:text-white",
                            )}
                          >
                            <Eye className="h-3.5 w-3.5" />
                          </button>
                        </Tooltip>
                        <CardBadge className="pointer-events-none absolute right-2 top-2 z-10">
                          {epCode}
                        </CardBadge>
                        {epDuration && (
                          <CardBadge className="pointer-events-none absolute bottom-2 right-2 z-10">
                            {epDuration}
                          </CardBadge>
                        )}
                      </div>
                      <CardProgressBar percent={epWatched ? 100 : 0} />

                      <div className="flex min-w-0 flex-1 items-center justify-between gap-2 p-3">
                        <div className="min-w-0 flex-1">
                          <Tooltip content={ep.name} side="top" className="block w-full" multiline>
                            <p className="truncate text-sm font-medium">{ep.name}</p>
                          </Tooltip>
                          {ep.air_date && (
                            <span className="text-[11px] text-[hsl(var(--muted-foreground))] tabular-nums">
                              {ep.air_date}
                            </span>
                          )}
                        </div>
                        <Button
                          type="button"
                          size="sm"
                          variant="outline"
                          className="h-7 shrink-0 px-2 text-[11px]"
                          onClick={(e) => {
                            e.stopPropagation();
                            handleJumpToEpisodeDownload(ep.season_number, ep.episode_number);
                          }}
                        >
                          <Download className="h-3 w-3" />
                          Download
                        </Button>
                      </div>
                    </div>
                  );
                })}

              {(mediaType === "tv" ? extraLocalFiles : seasonFiles).map((file) => {
                const cardTitle =
                  mediaType === "movie"
                    ? title
                    : file.episode_title || file.file_name;
                const showSubtitle = cardTitle !== file.file_name;
                const durationText =
                  formatFileDuration(file.duration_secs) ||
                  (mediaType === "tv" && runtime ? formatDuration(runtime) : "");
                // Paused bookmark for this card (movie "0:0"; TV by S/E).
                const fileBookmark = !item
                  ? null
                  : mediaType === "movie"
                    ? (bookmarkMap.get("0:0") ?? null)
                    : file.episode != null
                      ? (bookmarkMap.get(
                          `${file.season ?? currentSeason}:${file.episode}`,
                        ) ?? null)
                      : null;
                return (
                  <div
                    key={file.id}
                    onContextMenu={(e) => {
                      e.preventDefault();
                      e.stopPropagation();
                      setFileMenu({
                        x: e.clientX,
                        y: e.clientY,
                        file,
                      });
                    }}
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
                        onPlay={() =>
                          handlePlay(file.file_path, localPlaybackMeta(file))
                        }
                        playLabel={
                          fileBookmark
                            ? bookmarkLabel(fileBookmark)
                            : file.watched
                              ? "Play again"
                              : "Play"
                        }
                      />
                      <Tooltip
                        content={file.watched ? "Mark Unwatched" : "Mark Watched"}
                        side="top"
                        className="absolute left-2 top-2 z-10"
                      >
                        <button
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation();
                            handleToggleEpisode(file.id, file.watched);
                          }}
                          className={cn(
                            "flex h-6 w-6 items-center justify-center rounded transition-colors cursor-pointer",
                            file.watched
                              ? "bg-[hsl(var(--primary))] text-[hsl(var(--primary-foreground))]"
                              : "bg-black/80 text-zinc-200 hover:bg-black/95 hover:text-white",
                          )}
                        >
                          <Eye className="h-3.5 w-3.5" />
                        </button>
                      </Tooltip>
                      {file.season !== null && file.episode !== null && (
                        <CardBadge className="pointer-events-none absolute right-2 top-2 z-10">
                          S{String(file.season).padStart(2, "0")}E
                          {String(file.episode).padStart(2, "0")}
                        </CardBadge>
                      )}
                      {(file.resolution || file.has_subtitles) && (
                        <div className="pointer-events-none absolute bottom-2 left-2 z-10 flex items-center gap-1">
                          {file.resolution && (
                            <CardBadge>{file.resolution}</CardBadge>
                          )}
                          {file.has_subtitles && (
                            <CardBadge tone="success">SRT</CardBadge>
                          )}
                        </div>
                      )}
                      {durationText && (
                        <CardBadge className="pointer-events-none absolute bottom-2 right-2 z-10">
                          {durationText}
                        </CardBadge>
                      )}
                    </div>
                    <CardProgressBar
                      percent={
                        fileBookmark
                          ? bookmarkProgressPct(fileBookmark)
                          : file.watched
                            ? 100
                            : 0
                      }
                    />

                    <div className="flex min-w-0 flex-1 flex-col justify-center gap-1 p-3">
                      <Tooltip content={cardTitle} side="top" className="block w-full" multiline>
                        <p className="truncate text-sm font-medium">{cardTitle}</p>
                      </Tooltip>
                      {showSubtitle && (
                        <Tooltip
                          content={file.file_name}
                          side="top"
                          className="block w-full"
                          multiline
                        >
                          <span className="block truncate text-[11px] text-[hsl(var(--muted-foreground))]">
                            {file.file_name}
                          </span>
                        </Tooltip>
                      )}
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>
  );
}
