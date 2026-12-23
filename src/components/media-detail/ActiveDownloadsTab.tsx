import type { Dispatch, RefObject, SetStateAction } from "react";
import {
  Download,
  FolderOpen,
  Loader2,
  Pause,
  Radio,
  Search,
  Subtitles,
  Trash2,
  X,
} from "lucide-react";
import type { ActiveStreamSession } from "@/lib/useStreamSession";
import { api } from "@/lib/api";
import { cn, formatBytes, formatDuration } from "@/lib/utils";
import { isTorrentPaused } from "@/components/downloads/torrentState";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Select } from "@/components/ui/select";
import { Tooltip } from "@/components/ui/tooltip";
import type { StreamBufferStatus, TorrentItem } from "@/types";
import { parseTorrentSeasonEpisode, saveRememberedTitleTab, type TitleSectionTab } from "./helpers";
import type { SubtitleTarget } from "../MediaDetailView";

export interface ActiveDownloadsTabProps {
  activeSearchQuery: string;
  activeSeasonFilter: string;
  activeStatusFilter: "all" | "downloading" | "paused";
  activeTorrentSeasons: number[];
  effectiveMediaId: number | null;
  filteredInProgressTorrents: TorrentItem[];
  handleCancelStreamFor: (key: string, starting: boolean) => void;
  handleStreamActiveTorrent: (torrent?: TorrentItem) => void;
  handleToggleActiveTorrent: (torrent?: TorrentItem) => void;
  inProgressTorrents: TorrentItem[];
  mediaType: "movie" | "tv";
  reopenLaunchedStream: () => void;
  runtime: number | null;
  setActiveSearchQuery: Dispatch<SetStateAction<string>>;
  setActiveSeasonFilter: Dispatch<SetStateAction<string>>;
  setActiveSectionTab: Dispatch<SetStateAction<TitleSectionTab>>;
  setActiveStatusFilter: Dispatch<SetStateAction<"all" | "downloading" | "paused">>;
  setDeleteTorrentTarget: Dispatch<SetStateAction<TorrentItem | null>>;
  setShowSubtitlesPicker: Dispatch<SetStateAction<boolean>>;
  setSubtitleTarget: Dispatch<SetStateAction<SubtitleTarget | null>>;
  startingStreamKey: string | null;
  streamLaunchedHash: string | null;
  streamSession: ActiveStreamSession | null;
  streamStatus: StreamBufferStatus | null;
  title: string;
  togglingTorrents: Record<string, "pausing" | "resuming">;
  userPickedTabRef: RefObject<boolean>;
}

export function ActiveDownloadsTab({
  activeSearchQuery,
  activeSeasonFilter,
  activeStatusFilter,
  activeTorrentSeasons,
  effectiveMediaId,
  filteredInProgressTorrents,
  handleCancelStreamFor,
  handleStreamActiveTorrent,
  handleToggleActiveTorrent,
  inProgressTorrents,
  mediaType,
  reopenLaunchedStream,
  runtime,
  setActiveSearchQuery,
  setActiveSeasonFilter,
  setActiveSectionTab,
  setActiveStatusFilter,
  setDeleteTorrentTarget,
  setShowSubtitlesPicker,
  setSubtitleTarget,
  startingStreamKey,
  streamLaunchedHash,
  streamSession,
  streamStatus,
  title,
  togglingTorrents,
  userPickedTabRef,
}: ActiveDownloadsTabProps) {
  return (
        <div className="space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div>
              <h2 className="text-base font-medium text-[hsl(var(--foreground))]">
                Active Downloads ({inProgressTorrents.length})
              </h2>
              <p className="text-xs text-[hsl(var(--muted-foreground))]">
                Manage active transfers or stream directly while downloading.
              </p>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <Select
                size="sm"
                value={activeStatusFilter}
                onChange={(e) =>
                  setActiveStatusFilter(e.target.value as "all" | "downloading" | "paused")
                }
                className="w-36"
              >
                <option value="all">All Statuses</option>
                <option value="downloading">Downloading</option>
                <option value="paused">Paused</option>
              </Select>
              {mediaType === "tv" && activeTorrentSeasons.length > 0 && (
                <Select
                  size="sm"
                  value={activeSeasonFilter}
                  onChange={(e) => setActiveSeasonFilter(e.target.value)}
                  className="w-36"
                >
                  <option value="all">All Seasons</option>
                  {activeTorrentSeasons.map((s) => (
                    <option key={s} value={String(s)}>
                      Season {s}
                    </option>
                  ))}
                </Select>
              )}
              <div className="relative w-52">
                <Search className="pointer-events-none absolute left-2.5 top-2 h-3.5 w-3.5 text-[hsl(var(--muted-foreground))]" />
                <Input
                  value={activeSearchQuery}
                  onChange={(e) => setActiveSearchQuery(e.target.value)}
                  placeholder="Filter downloads..."
                  className="h-8 pl-8 text-xs"
                />
              </div>
            </div>
          </div>

          <div className="overflow-x-auto rounded-xl border border-[hsl(var(--border))] bg-[hsl(var(--card))]">
            <table className="w-full text-left text-sm">
              <thead className="border-b border-[hsl(var(--border))] bg-[hsl(var(--background))]/50 text-xs text-[hsl(var(--muted-foreground))]">
                <tr>
                  <th className="px-4 py-2.5 font-medium">Episode / File</th>
                  <th className="px-3 py-2.5 font-medium">Quality</th>
                  <th className="px-3 py-2.5 font-medium">Size</th>
                  <th className="px-3 py-2.5 font-medium">Duration</th>
                  <th className="px-3 py-2.5 font-medium w-56">Progress</th>
                  <th className="px-4 py-2.5 text-right font-medium">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[hsl(var(--border))]">
                {filteredInProgressTorrents.length === 0 ? (
                  <tr>
                    <td
                      colSpan={6}
                      className="px-4 py-8 text-center text-xs text-[hsl(var(--muted-foreground))]"
                    >
                      No active downloads match the current filters.
                    </td>
                  </tr>
                ) : (
                  filteredInProgressTorrents.map((t) => {
                    const pct = Math.round(t.progress * 100);
                    const isPaused = isTorrentPaused(t.state);
                    const isStreamingThis = streamSession?.key === `qbt-${t.hash}`;
                    const isStartingThis = startingStreamKey === `qbt-${t.hash}`;
                    const streamLaunchedThis =
                      isStreamingThis && streamSession
                        ? streamLaunchedHash === streamSession.session.hash
                        : false;
                    const fileTarget = t.content_path || t.save_path;
                    const { season, episode } = parseTorrentSeasonEpisode(t.name);
                    const epBadge =
                      season !== null && episode !== null
                        ? `S${String(season).padStart(2, "0")}E${String(episode).padStart(2, "0")}`
                        : season !== null
                          ? `Season ${season}`
                          : null;
                    return (
                      <tr
                        key={t.hash}
                        className="transition-colors hover:bg-[hsl(var(--background))]/40"
                      >
                        <td className="px-4 py-3">
                          <div className="flex items-center gap-2">
                            {epBadge && (
                              <Badge variant="outline" className="shrink-0 tabular-nums">
                                {epBadge}
                              </Badge>
                            )}
                            <span
                              className="max-w-md truncate text-xs font-medium text-[hsl(var(--foreground))]"
                              title={t.name}
                            >
                              {t.name}
                            </span>
                          </div>
                          <div className="mt-0.5 text-[11px] text-[hsl(var(--muted-foreground))] tabular-nums">
                            {t.num_seeds > 0 ? `${t.num_seeds} seeds` : t.state}
                          </div>
                        </td>
                        <td className="px-3 py-3">
                          {t.resolution ? (
                            <Badge variant="secondary">{t.resolution}</Badge>
                          ) : (
                            <span className="text-xs text-[hsl(var(--muted-foreground))]">—</span>
                          )}
                        </td>
                        <td className="px-3 py-3 text-xs text-[hsl(var(--muted-foreground))] tabular-nums whitespace-nowrap">
                          {t.size > 0 ? formatBytes(t.size) : "—"}
                        </td>
                        <td className="px-3 py-3 text-xs text-[hsl(var(--muted-foreground))] tabular-nums whitespace-nowrap">
                          {t.runtime && t.runtime > 0
                            ? formatDuration(t.runtime)
                            : runtime && runtime > 0
                              ? formatDuration(runtime)
                              : "—"}
                        </td>
                        <td className="px-3 py-3">
                          <div className="space-y-1.5">
                            <div className="flex items-center justify-between text-[11px] tabular-nums">
                              <span className="font-medium text-[hsl(var(--foreground))]">
                                {pct}%
                              </span>
                              <span className="text-[hsl(var(--muted-foreground))]">
                                {!isPaused && t.dlspeed > 0
                                  ? `${formatBytes(t.dlspeed)}/s`
                                  : isPaused
                                    ? "Paused"
                                    : "Stalled"}
                              </span>
                            </div>
                            <div className="h-1.5 w-full overflow-hidden rounded-full bg-white/10">
                              <div
                                className={cn(
                                  "h-full rounded-full transition-all duration-300",
                                  isPaused ? "bg-amber-400" : "bg-sky-400",
                                )}
                                style={{ width: `${Math.min(100, Math.max(0, pct))}%` }}
                              />
                            </div>
                          </div>
                        </td>
                        <td className="px-4 py-3">
                          <div className="flex items-center justify-end gap-1.5">
                            <Tooltip content={isStreamingThis ? "Open Stream Player" : "Stream"} side="top">
                              <Button
                                type="button"
                                size="sm"
                                disabled={isStartingThis}
                                onClick={() => {
                                  if (isStreamingThis && streamLaunchedThis) {
                                    reopenLaunchedStream();
                                  } else if (!isStreamingThis) {
                                    handleStreamActiveTorrent(t);
                                  }
                                }}
                              >
                                {isStartingThis || (isStreamingThis && !streamLaunchedThis) ? (
                                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                                ) : (
                                  <Radio className="h-3.5 w-3.5" />
                                )}
                                {isStreamingThis && !streamLaunchedThis && streamStatus
                                  ? `${Math.round(streamStatus.progress_pct)}%`
                                  : "Stream"}
                              </Button>
                            </Tooltip>
                            {(isStartingThis || (isStreamingThis && !streamLaunchedThis)) && (
                              <Tooltip content="Cancel stream" side="top">
                                <Button
                                  type="button"
                                  size="sm"
                                  variant="ghost"
                                  className="h-7 px-2 text-red-400 hover:text-red-300"
                                  onClick={() =>
                                    handleCancelStreamFor(`qbt-${t.hash}`, isStartingThis)
                                  }
                                >
                                  <X className="h-3.5 w-3.5" />
                                </Button>
                              </Tooltip>
                            )}
                            <Button
                              type="button"
                              size="sm"
                              variant="outline"
                              disabled={Boolean(togglingTorrents[t.hash])}
                              onClick={() => handleToggleActiveTorrent(t)}
                            >
                              {togglingTorrents[t.hash] ? (
                                <>
                                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                                  {togglingTorrents[t.hash] === "resuming"
                                    ? "Resuming..."
                                    : "Pausing..."}
                                </>
                              ) : isPaused ? (
                                <>
                                  <Download className="h-3.5 w-3.5" />
                                  Resume
                                </>
                              ) : (
                                <>
                                  <Pause className="h-3.5 w-3.5" />
                                  Pause
                                </>
                              )}
                            </Button>
                            {mediaType === "movie" && fileTarget && (
                              <Tooltip content="Subtitles" side="top">
                                <Button
                                  type="button"
                                  size="sm"
                                  variant="outline"
                                  onClick={() => {
                                    setSubtitleTarget({
                                      filePath: fileTarget,
                                      label: title,
                                    });
                                    setShowSubtitlesPicker(true);
                                    userPickedTabRef.current = true;
                                    setActiveSectionTab("subtitles");
                                    saveRememberedTitleTab(effectiveMediaId, "subtitles");
                                  }}
                                >
                                  <Subtitles className="h-3.5 w-3.5" />
                                </Button>
                              </Tooltip>
                            )}
                            {fileTarget && (
                              <Tooltip content="Show in Explorer" side="top">
                                <Button
                                  type="button"
                                  size="sm"
                                  variant="outline"
                                  onClick={() => api.openInExplorer(fileTarget)}
                                >
                                  <FolderOpen className="h-3.5 w-3.5" />
                                </Button>
                              </Tooltip>
                            )}
                            <Tooltip content="Delete Download" side="top">
                              <Button
                                type="button"
                                size="sm"
                                variant="outline"
                                className="text-red-400 hover:border-red-500/40 hover:bg-red-500/10 hover:text-red-300"
                                onClick={() => setDeleteTorrentTarget(t)}
                              >
                                <Trash2 className="h-3.5 w-3.5" />
                              </Button>
                            </Tooltip>
                          </div>
                        </td>
                      </tr>
                    );
                  })
                )}
              </tbody>
            </table>
          </div>
        </div>
  );
}
