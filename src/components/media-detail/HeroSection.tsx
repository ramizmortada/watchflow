import type { Dispatch, RefObject, SetStateAction } from "react";
import {
  Bell,
  BellRing,
  CircleDashed,
  Clock,
  CloudRain,
  Compass,
  Download,
  ExternalLink,
  Eye,
  Film,
  Flame,
  FolderOpen,
  Image as ImageIcon,
  ListPlus,
  Loader2,
  PenSquare,
  Play,
  RotateCcw,
  Star,
  Subtitles,
  Sun,
  Trash2,
  Tv,
  Wrench,
} from "lucide-react";
import { openUrl } from "@tauri-apps/plugin-opener";
import { api } from "@/lib/api";
import { isCustomTitle } from "@/lib/titleMetadata";
import { cn, formatDuration } from "@/lib/utils";
import { MediaTypeBadge } from "@/components/ui/media-type-badge";
import {
  StorageStateBadge,
  type StorageAvailability,
} from "@/components/ui/storage-state-badge";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Select } from "@/components/ui/select";
import { PlannedPriorityMenu, StatusMenu, TierMenu } from "@/components/ui/tier-badge";
import type {
  AppSettings,
  MediaItem,
  TorrentItem,
} from "@/types";
import { DETAIL_MOOD_TABS, saveRememberedTitleTab, type TitleSectionTab } from "./helpers";
import type { HeroTitleLifecycle } from "./titleLifecycle";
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
  isInLibrary: boolean;
  isInWishlist: boolean;
  item: MediaItem | null;
  lifecycle: HeroTitleLifecycle;
  mediaType: "movie" | "tv";
  /** True when the title has a TMDB id or a local library id to notify on. */
  notifyEnabled: boolean;
  onFilterByDirector: (director: string) => void;
  onFilterByGenre: (genre: string) => void;
  onEditDetails: () => void;
  onPlayTrailer: () => void;
  overview: string | null;
  playTarget: string | null;
  posterUrl: string | null;
  rating: number | null;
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
  showSubtitlesPicker: boolean;
  title: string;
  tmdbId: number | null;
  togglingNotify: boolean;
  trailerAvailable: boolean;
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
  isInLibrary,
  isInWishlist,
  item,
  lifecycle,
  mediaType,
  notifyEnabled,
  onFilterByDirector,
  onFilterByGenre,
  onEditDetails,
  onPlayTrailer,
  overview,
  playTarget,
  posterUrl,
  rating,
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
  showSubtitlesPicker,
  title,
  tmdbId,
  togglingNotify,
  trailerAvailable,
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
                    {item?.metadata_source === "manual" && (
                      <Badge variant="outline" title="Custom movie or manually edited details">
                        Custom
                      </Badge>
                    )}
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
                    {trailerAvailable && (
                      <Button
                        variant="outline"
                        size="sm"
                        onClick={onPlayTrailer}
                      >
                        <Play className="h-3.5 w-3.5" />
                        Trailer
                      </Button>
                    )}
                    {item?.watch_url && (
                      <Button
                        variant="outline"
                        size="sm"
                        onClick={() => {
                          if (item.watch_url) void openUrl(item.watch_url);
                        }}
                      >
                        <ExternalLink className="h-3.5 w-3.5" />
                        Watch
                      </Button>
                    )}
                    {item?.letterboxd_url && (
                      <Button
                        variant="outline"
                        size="sm"
                        onClick={() => {
                          if (item.letterboxd_url) void openUrl(item.letterboxd_url);
                        }}
                      >
                        <ExternalLink className="h-3.5 w-3.5" />
                        Letterboxd
                      </Button>
                    )}
                    {isInLibrary && item && isCustomTitle(item) && (
                      <Button
                        variant="outline"
                        size="sm"
                        onClick={onEditDetails}
                      >
                        <PenSquare className="h-3.5 w-3.5" />
                        Edit Details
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
                  {year != null && year > 0 && (
                    <span className="font-normal text-[hsl(var(--muted-foreground))]">
                      ({year})
                    </span>
                  )}
                </h1>
              </div>

              <div className="flex flex-wrap items-center gap-4 text-sm text-[hsl(var(--muted-foreground))] tabular-nums">
                {rating != null && rating > 0 && tmdbId !== null && (
                  <span className="inline-flex items-center gap-1.5 font-medium text-[hsl(var(--foreground))]">
                    <Star className="h-4 w-4 fill-[hsl(var(--primary))] text-[hsl(var(--primary))]" />
                    {rating.toFixed(1)}
                  </span>
                )}
                {runtime != null && runtime > 0 && (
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
                        onChange={(next, options) => {
                          void lifecycle.setTitleStatus(item.id, next, options);
                        }}
                      />

                      <PlannedPriorityMenu
                        isPlanned={Boolean(item.want_to_watch || item.track_status === "planned")}
                        priority={item.planned_priority}
                        onSelect={(prio) => {
                          void lifecycle.setPlannedPriority(item.id, prio);
                        }}
                      />

                      <TierMenu
                        value={item.tier ?? null}
                        onChange={(next) => {
                          void lifecycle.setTier(item.id, next);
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
                            await lifecycle.setMood(item.id, item.mood, next);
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
                          onChange={(next, options) => {
                            void lifecycle.trackDiscoverStatus(next, options);
                          }}
                        />

                        <PlannedPriorityMenu
                          isPlanned={false}
                          priority={null}
                          onSelect={(prio) => {
                            void lifecycle.trackDiscoverPlanned(prio);
                          }}
                        />

                        <TierMenu
                          value={null}
                          onChange={(next) => {
                            void lifecycle.trackDiscoverTier(next);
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

                  {notifyEnabled && (mediaType === "tv" || !item || item.file_count === 0) && (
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
