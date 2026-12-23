import type { QueryClient } from "@tanstack/react-query";
import type { Dispatch, RefObject, SetStateAction } from "react";
import {
  Bell,
  BellRing,
  CircleDashed,
  Clock,
  CloudRain,
  Compass,
  Download,
  Eye,
  Film,
  Flame,
  FolderOpen,
  Image as ImageIcon,
  ListPlus,
  Loader2,
  PenSquare,
  RotateCcw,
  Star,
  Subtitles,
  Sun,
  Trash2,
  Tv,
  Wrench,
} from "lucide-react";
import { api } from "@/lib/api";
import { TIER_CONFIG } from "@/lib/tiers";
import { cn, formatDuration } from "@/lib/utils";
import { MediaTypeBadge } from "@/components/ui/media-type-badge";
import {
  StorageStateBadge,
  type StorageAvailability,
} from "@/components/ui/storage-state-badge";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Select } from "@/components/ui/select";
import { showAppToast, type ToastContent } from "@/components/ui/toast";
import { PlannedPriorityMenu, StatusMenu, TierMenu } from "@/components/ui/tier-badge";
import type {
  AppSettings,
  MediaItem,
  PlannedPriority,
  Tier,
  TorrentItem,
  TrackStatus,
} from "@/types";
import { DETAIL_MOOD_TABS, saveRememberedTitleTab, type TitleSectionTab } from "./helpers";
import type { SubtitleTarget } from "../MediaDetailView";

export interface HeroSectionProps {
  actionError: string | null;
  activeSectionTab: TitleSectionTab;
  activeTorrent: TorrentItem | null;
  activeTorrentSubPath: string | null;
  appSettings: AppSettings | undefined;
  backdropUrl: string | null;
  castMembers: string[];
  detailAvailability: StorageAvailability | undefined;
  detailDownloadMatch: TorrentItem | null;
  director: string | null;
  downloadSectionRef: RefObject<HTMLDivElement | null>;
  effectiveMediaId: number | null;
  genres: string[];
  handleToggleNotify: () => void;
  imdbId: string | null;
  isInLibrary: boolean;
  isInWishlist: boolean;
  item: MediaItem | null;
  mediaType: "movie" | "tv";
  onBack: () => void;
  onFilterByDirector: (director: string) => void;
  onFilterByGenre: (genre: string) => void;
  overview: string | null;
  playTarget: string | null;
  posterUrl: string | null;
  queryClient: QueryClient;
  rating: number | null;
  refresh: () => Promise<void>;
  runtime: number | null;
  setActiveSectionTab: Dispatch<SetStateAction<TitleSectionTab>>;
  setAddToListOpen: Dispatch<SetStateAction<boolean>>;
  setChangePosterOpen: Dispatch<SetStateAction<boolean>>;
  setDeleteLibraryOpen: Dispatch<SetStateAction<boolean>>;
  setDeleteTorrentTarget: Dispatch<SetStateAction<TorrentItem | null>>;
  setFixMatchOpen: Dispatch<SetStateAction<boolean>>;
  setLogComposerOpen: Dispatch<SetStateAction<boolean>>;
  setShowDownloadOptions: Dispatch<SetStateAction<boolean>>;
  setShowSubtitlesPicker: Dispatch<SetStateAction<boolean>>;
  setSubtitleTarget: Dispatch<SetStateAction<SubtitleTarget | null>>;
  setTrackedLibraryId: Dispatch<SetStateAction<number | null>>;
  showSubtitlesPicker: boolean;
  showToast: (input: ToastContent) => void;
  title: string;
  tmdbId: number | null;
  togglingNotify: boolean;
  userPickedTabRef: RefObject<boolean>;
  year: number | null;
}

export function HeroSection({
  actionError,
  activeSectionTab,
  activeTorrent,
  activeTorrentSubPath,
  appSettings,
  backdropUrl,
  castMembers,
  detailAvailability,
  detailDownloadMatch,
  director,
  downloadSectionRef,
  effectiveMediaId,
  genres,
  handleToggleNotify,
  imdbId,
  isInLibrary,
  isInWishlist,
  item,
  mediaType,
  onBack,
  onFilterByDirector,
  onFilterByGenre,
  overview,
  playTarget,
  posterUrl,
  queryClient,
  rating,
  refresh,
  runtime,
  setActiveSectionTab,
  setAddToListOpen,
  setChangePosterOpen,
  setDeleteLibraryOpen,
  setDeleteTorrentTarget,
  setFixMatchOpen,
  setLogComposerOpen,
  setShowDownloadOptions,
  setShowSubtitlesPicker,
  setSubtitleTarget,
  setTrackedLibraryId,
  showSubtitlesPicker,
  showToast,
  title,
  tmdbId,
  togglingNotify,
  userPickedTabRef,
  year,
}: HeroSectionProps) {
  return (
      <div
        className="relative z-20 rounded-2xl border border-[hsl(var(--border))] bg-[hsl(var(--card))]"
      >
        <div className="pointer-events-none absolute inset-0 overflow-hidden rounded-2xl">
          {backdropUrl && (
            <img
              src={backdropUrl}
              alt=""
              onError={(e) => {
                e.currentTarget.style.display = "none";
              }}
              className={cn(
                "absolute inset-0 h-full w-full object-cover",
                item?.backdrop_local_path ? "opacity-25 blur-[2px]" : "opacity-20 blur-md scale-105",
              )}
            />
          )}
          <div className="absolute inset-0 bg-gradient-to-t from-[hsl(var(--card))] via-[hsl(var(--card))]/80 to-transparent" />
        </div>

        <div className="relative z-10 p-6 md:p-8">
          <div className="flex flex-col gap-6 md:flex-row">
            {/* Poster */}
            <div className="aspect-[2/3] w-44 shrink-0 self-start overflow-hidden rounded-xl border border-[hsl(var(--border))] bg-zinc-900 shadow-2xl">
              {posterUrl ? (
                <img
                  src={posterUrl}
                  alt={title}
                  onError={(e) => {
                    e.currentTarget.style.display = "none";
                  }}
                  className="h-full w-full object-cover"
                />
              ) : (
                <div className="flex h-full w-full items-center justify-center text-xs text-[hsl(var(--muted-foreground))]">
                  {mediaType === "tv" ? (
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
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex flex-wrap items-center gap-2">
                    <MediaTypeBadge mediaType={mediaType} className="h-6 w-6" />
                    <StorageStateBadge
                      onDisk={Boolean(item && item.file_count > 0)}
                      notifying={isInWishlist}
                      downloadMatch={detailDownloadMatch ?? undefined}
                      availability={detailAvailability}
                      className="h-6 gap-1.5 px-2.5 text-[11px]"
                    />
                    {item?.resolution && (
                      <Badge variant="secondary">{item.resolution}</Badge>
                    )}
                    {item?.has_subtitles && (
                      <Badge variant="success">
                        <Subtitles className="h-3 w-3" /> Subtitles
                      </Badge>
                    )}
                    {item?.watch_status === "watched" && (
                      <Badge variant="success">
                        <Eye className="h-3.5 w-3.5" /> Watched
                      </Badge>
                    )}
                    {item?.watch_status === "rewatch" && (
                      <Badge variant="secondary">
                        <RotateCcw className="h-3 w-3" /> To Rewatch
                      </Badge>
                    )}
                  </div>

                  <div className="flex flex-wrap items-center gap-2">
                    {(playTarget || activeTorrentSubPath) && (
                      <Button
                        variant="outline"
                        size="sm"
                        onClick={() => api.openInExplorer((playTarget ?? activeTorrentSubPath)!)}
                      >
                        <FolderOpen className="h-3.5 w-3.5" />
                        Show in Explorer
                      </Button>
                    )}
                    {isInLibrary && item && (
                      <>
                        <Button
                          variant="outline"
                          size="sm"
                          onClick={() => setFixMatchOpen(true)}
                        >
                          <Wrench className="h-3.5 w-3.5" />
                          Fix Match
                        </Button>
                        <Button
                          variant="outline"
                          size="sm"
                          onClick={() => setChangePosterOpen(true)}
                        >
                          <ImageIcon className="h-3.5 w-3.5" />
                          Change Poster
                        </Button>
                      </>
                    )}
                    {(playTarget || activeTorrentSubPath) && mediaType === "movie" && (
                      <Button
                        variant={showSubtitlesPicker ? "secondary" : "outline"}
                        size="sm"
                        onClick={() => {
                          const subFile = playTarget ?? activeTorrentSubPath!;
                          if (!showSubtitlesPicker) {
                            setSubtitleTarget({
                              filePath: subFile,
                              label: title,
                            });
                            setShowSubtitlesPicker(true);
                            userPickedTabRef.current = true;
                            setActiveSectionTab("subtitles");
                            saveRememberedTitleTab(effectiveMediaId, "subtitles");
                          } else {
                            setShowSubtitlesPicker(false);
                          }
                        }}
                      >
                        <Subtitles className="h-3.5 w-3.5" />
                        Subtitles
                      </Button>
                    )}
                    <Button
                      variant={activeSectionTab === "downloads" ? "secondary" : "outline"}
                      size="sm"
                      onClick={() => {
                        userPickedTabRef.current = true;
                        setShowDownloadOptions(true);
                        setActiveSectionTab("downloads");
                        saveRememberedTitleTab(effectiveMediaId, "downloads");
                        setTimeout(() => {
                          downloadSectionRef.current?.scrollIntoView({
                            behavior: "smooth",
                            block: "start",
                          });
                        }, 50);
                      }}
                    >
                      <Download className="h-3.5 w-3.5" />
                      {!item && !playTarget ? "Stream / Download" : "Download Options"}
                    </Button>
                    {(isInLibrary && item) || activeTorrent ? (
                      <Button
                        variant="outline"
                        size="sm"
                        className="text-red-400 hover:border-red-500/40 hover:bg-red-500/10 hover:text-red-300"
                        onClick={() => {
                          if (isInLibrary && item) {
                            setDeleteLibraryOpen(true);
                          } else if (activeTorrent) {
                            setDeleteTorrentTarget(activeTorrent);
                          }
                        }}
                      >
                        <Trash2 className="h-3.5 w-3.5" />
                        Delete
                      </Button>
                    ) : null}
                  </div>
                </div>

                <h1 className="mt-3 text-3xl font-medium tracking-tight tabular-nums">
                  {title}{" "}
                  {year && (
                    <span className="font-normal text-[hsl(var(--muted-foreground))]">
                      ({year})
                    </span>
                  )}
                </h1>
              </div>

              <div className="flex flex-wrap items-center gap-4 text-sm text-[hsl(var(--muted-foreground))] tabular-nums">
                {rating && (
                  <span className="inline-flex items-center gap-1.5 font-medium text-[hsl(var(--foreground))]">
                    <Star className="h-4 w-4 fill-[hsl(var(--primary))] text-[hsl(var(--primary))]" />
                    {rating.toFixed(1)}
                  </span>
                )}
                {runtime && runtime > 0 && (
                  <span className="inline-flex items-center gap-1.5">
                    <Clock className="h-4 w-4" />
                    {formatDuration(runtime)}
                  </span>
                )}
                {director && (
                  <span className="inline-flex flex-wrap items-center gap-1">
                    <span>Director:</span>
                    {director
                      .split(",")
                      .map((d) => d.trim())
                      .filter(Boolean)
                      .map((dir, i) => (
                        <span key={dir} className="inline-flex items-center">
                          {i > 0 && <span className="mr-1">,</span>}
                          <button
                            type="button"
                            onClick={() => onFilterByDirector(dir)}
                            className="font-medium text-[hsl(var(--foreground))] hover:text-[hsl(var(--primary))] underline-offset-4 hover:underline cursor-pointer"
                          >
                            {dir}
                          </button>
                        </span>
                      ))}
                  </span>
                )}
              </div>

              {genres.length > 0 && (
                <div className="flex flex-wrap gap-1.5">
                  {genres.map((g) =>
                    isInLibrary ? (
                      <button
                        key={g}
                        onClick={() => onFilterByGenre(g)}
                        className="rounded-md border border-[hsl(var(--border))] bg-[hsl(var(--background))]/70 px-2.5 py-1 text-xs hover:border-[hsl(var(--primary))]/50 hover:text-[hsl(var(--primary))] cursor-pointer"
                      >
                        {g}
                      </button>
                    ) : (
                      <span
                        key={g}
                        className="rounded-md border border-[hsl(var(--border))] bg-[hsl(var(--background))]/70 px-2.5 py-1 text-xs"
                      >
                        {g}
                      </span>
                    ),
                  )}
                </div>
              )}

              {overview && (
                <p className="max-w-3xl text-sm leading-relaxed text-zinc-300">
                  {overview}
                </p>
              )}

              {castMembers.length > 0 && (
                <p className="flex flex-wrap items-center gap-1 text-xs text-[hsl(var(--muted-foreground))]">
                  <span className="font-medium text-zinc-300">Cast:</span>
                  {castMembers.map((member, i) => (
                    <span key={member} className="inline-flex items-center">
                      {i > 0 && <span className="mr-1">,</span>}
                      <button
                        type="button"
                        onClick={() => onFilterByDirector(member)}
                        className="font-medium text-zinc-200 hover:text-[hsl(var(--primary))] underline-offset-4 hover:underline cursor-pointer"
                      >
                        {member}
                      </button>
                    </span>
                  ))}
                </p>
              )}

              {/* Actions */}
              <div className="flex flex-col gap-2.5 pt-2">
                <div className="flex flex-wrap items-center gap-2">
                  {item ? (
                    <>
                      <StatusMenu
                        value={item.track_status}
                        mediaType={item.media_type}
                        wantToWatch={Boolean(item.want_to_watch)}
                        hasTrackingData={Boolean(
                          item.track_status !== "none" ||
                            item.want_to_watch ||
                            item.tier ||
                            item.is_favorite ||
                            item.planned_priority,
                        )}
                        inProgressLabel="Watching"
                        onChange={async (
                          next: TrackStatus,
                          options?: { wantToWatch?: boolean },
                        ) => {
                          try {
                            if (next === "none") {
                              // "Clear Tracking" is the full untrack reset:
                              // status, want-to-watch, priority, favorite,
                              // tier, ticks, file flags and resume progress.
                              // Diary entries stay as snapshots.
                              await api.clearMediaTracking(item.id);
                              showAppToast("Tracking cleared");
                              const stillExists = await api
                                .getMediaDetail(item.id)
                                .then(() => true)
                                .catch(() => false);
                              if (!stillExists) {
                                await queryClient.invalidateQueries({
                                  queryKey: ["media-list"],
                                });
                                await queryClient.invalidateQueries({
                                  queryKey: ["filter-options"],
                                });
                                onBack();
                                return;
                              }
                              await refresh();
                              return;
                            }
                            if (next === "completed") {
                              // User-initiated Completed ticks the remaining
                              // episodes of a TV show and offers Undo.
                              const outcome = await api.completeTitleManually(
                                item.id,
                                options,
                              );
                              await refresh();
                              if (outcome.can_undo) {
                                const count = outcome.added_episodes.length;
                                showToast({
                                  message: `Marked Completed — ${count} ${
                                    count === 1 ? "episode" : "episodes"
                                  } ticked`,
                                  actionLabel: "Undo",
                                  durationMs: 8000,
                                  onAction: async () => {
                                    try {
                                      await api.undoManualCompletion(item.id);
                                      await refresh();
                                    } catch (err) {
                                      showToast(
                                        err instanceof Error
                                          ? err.message
                                          : String(err),
                                      );
                                    }
                                  },
                                });
                              }
                            } else {
                              await api.setMediaStatus(item.id, next, options);
                              await refresh();
                            }
                          } catch (err) {
                            showToast(
                              err instanceof Error ? err.message : String(err),
                            );
                          }
                        }}
                      />

                      <PlannedPriorityMenu
                        isPlanned={Boolean(item.want_to_watch || item.track_status === "planned")}
                        priority={item.planned_priority}
                        onSelect={async (prio: PlannedPriority | null) => {
                          if (prio === null) {
                            await api.toggleWantToWatch(item.id, null);
                          } else {
                            await api.setPlannedPriority(item.id, prio);
                          }
                          await refresh();
                        }}
                      />

                      <TierMenu
                        value={item.tier ?? null}
                        onChange={async (next: Tier | null) => {
                          try {
                            // Rating a title implies Completed; a TV show
                            // ticks its remaining episodes and offers Undo.
                            const outcome = await api.setMediaTier(item.id, next);
                            await refresh();
                            if (outcome.can_undo && next) {
                              const count = outcome.added_episodes.length;
                              showToast({
                                message: `Rated ${
                                  TIER_CONFIG[next].label
                                } - Marked Completed, ${count} ${
                                  count === 1 ? "episode" : "episodes"
                                } ticked`,
                                actionLabel: "Undo",
                                durationMs: 8000,
                                onAction: async () => {
                                  try {
                                    await api.undoManualCompletion(item.id);
                                    await refresh();
                                  } catch (err) {
                                    showToast(
                                      err instanceof Error
                                        ? err.message
                                        : String(err),
                                    );
                                  }
                                },
                              });
                            }
                          } catch (err) {
                            showToast(
                              err instanceof Error ? err.message : String(err),
                            );
                          }
                        }}
                      />

                      <Button
                        variant="outline"
                        size="default"
                        className="h-9 gap-1.5 border-emerald-500/30 bg-emerald-500/10 px-3 text-xs font-medium text-emerald-300 hover:bg-emerald-500/20"
                        onClick={() => setLogComposerOpen(true)}
                      >
                        <PenSquare className="h-3.5 w-3.5" />
                        Add Entry
                      </Button>

                      <Button
                        variant="outline"
                        size="default"
                        className="h-9 gap-1.5 px-3 text-xs font-medium"
                        onClick={() => setAddToListOpen(true)}
                      >
                        <ListPlus className="h-3.5 w-3.5 text-sky-400" />
                        Add to List
                      </Button>

                      {appSettings?.show_mood_filter && (
                        <Select
                          value={item.mood}
                          onChange={async (e) => {
                            const next = e.target.value;
                            if (next === item.mood) return;
                            await api.setMood(item.id, next);
                            await refresh();
                          }}
                          className="w-44"
                          icons={{
                            light: <Sun className="h-3.5 w-3.5 text-amber-300" />,
                            heavy: <CloudRain className="h-3.5 w-3.5 text-blue-400" />,
                            intense: <Flame className="h-3.5 w-3.5 text-rose-400" />,
                            curious: <Compass className="h-3.5 w-3.5 text-teal-400" />,
                            uncategorized: <CircleDashed className="h-3.5 w-3.5 text-zinc-400" />,
                          }}
                        >
                          {DETAIL_MOOD_TABS.map(({ id, label }) => (
                            <option key={id} value={id}>
                              {label}
                            </option>
                          ))}
                        </Select>
                      )}
                    </>
                  ) : (
                    tmdbId !== null && (
                      <>
                        <StatusMenu
                          value="none"
                          mediaType={mediaType}
                          inProgressLabel="Watching"
                          onChange={async (
                            next: TrackStatus,
                            options?: { wantToWatch?: boolean },
                          ) => {
                            if (next === "none") return;
                            const newId = await api.trackDiscoverTitle({
                              tmdbId,
                              imdbId,
                              mediaType,
                              title,
                              year,
                              overview,
                              status: next,
                              wantToWatch: options?.wantToWatch ?? false,
                            });
                            setTrackedLibraryId(newId);
                            await queryClient.invalidateQueries({ queryKey: ["media-list"] });
                            await queryClient.invalidateQueries({ queryKey: ["title-availability"] });
                            await queryClient.invalidateQueries({ queryKey: ["media-detail", newId] });
                          }}
                        />

                        <PlannedPriorityMenu
                          isPlanned={false}
                          priority={null}
                          onSelect={async (prio: PlannedPriority | null) => {
                            if (prio === null) return;
                            const newId = await api.trackDiscoverTitle({
                              tmdbId,
                              imdbId,
                              mediaType,
                              title,
                              year,
                              overview,
                              wantToWatch: true,
                              status: "planned",
                              plannedPriority: prio,
                            });
                            setTrackedLibraryId(newId);
                            await queryClient.invalidateQueries({ queryKey: ["media-list"] });
                            await queryClient.invalidateQueries({ queryKey: ["title-availability"] });
                            await queryClient.invalidateQueries({ queryKey: ["media-detail", newId] });
                          }}
                        />

                        <TierMenu
                          value={null}
                          onChange={async (next: Tier | null) => {
                            if (next === null) return;
                            const newId = await api.trackDiscoverTitle({
                              tmdbId,
                              imdbId,
                              mediaType,
                              title,
                              year,
                              overview,
                              status: "completed",
                              tier: next,
                            });
                            setTrackedLibraryId(newId);
                            await queryClient.invalidateQueries({ queryKey: ["media-list"] });
                            await queryClient.invalidateQueries({ queryKey: ["title-availability"] });
                            await queryClient.invalidateQueries({ queryKey: ["media-detail", newId] });
                          }}
                        />

                        <Button
                          variant="outline"
                          size="default"
                          className="h-9 gap-1.5 px-3 text-xs font-medium"
                          onClick={() => setAddToListOpen(true)}
                        >
                          <ListPlus className="h-3.5 w-3.5 text-sky-400" />
                          Add to List
                        </Button>
                      </>
                    )
                  )}

                  {tmdbId !== null && (mediaType === "tv" || !item || item.file_count === 0) && (
                    <Button
                      variant={isInWishlist ? "secondary" : "outline"}
                      size="default"
                      className="h-9 px-4"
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
                      {mediaType === "tv"
                        ? isInWishlist
                          ? "Notifying for New Episodes"
                          : "Notify for New Episodes"
                        : isInWishlist
                          ? "Notifying When Available"
                          : "Notify Me"}
                    </Button>
                  )}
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
  );
}
