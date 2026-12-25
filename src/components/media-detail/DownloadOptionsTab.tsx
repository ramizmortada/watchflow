import type { Dispatch, RefObject, SetStateAction } from "react";
import {
  Check,
  Download,
  FolderOpen,
  HardDrive,
  Layers,
  Loader2,
  Pause,
  Play,
  RefreshCw,
  Search,
  Settings,
  Subtitles,
  Trash2,
  Users,
  X,
} from "lucide-react";
import { api } from "@/lib/api";
import { cn, formatBytes } from "@/lib/utils";
import { isTorrentPaused } from "@/components/downloads/torrentState";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Select } from "@/components/ui/select";
import { Tooltip } from "@/components/ui/tooltip";
import type {
  TorrentItem,
  UnifiedTorrentOption,
} from "@/types";
import {
  findDirectDownload,
  getOptionDisplayName,
  providerBadge,
  providerLabel,
} from "./helpers";
import { DOWNLOAD_SORT_OPTIONS, type DownloadSortOption } from "./downloadOptionsRules";
import {
  optionRowKey,
  optionRowStartKeys,
  optionStreamKey,
  streamRowState,
  type DownloadOptionsStreamActions,
  type StreamRowContext,
} from "./streamRows";

export interface DownloadOptionsTabProps {
  availableProviders: string[];
  customTorrentQuery: string;
  downloadSectionRef: RefObject<HTMLDivElement | null>;
  downloadSortBy: DownloadSortOption;
  episodeTorrentCounts: Map<number, number>;
  filteredOptions: UnifiedTorrentOption[];
  handleToggleActiveTorrent: (torrent?: TorrentItem) => void;
  hasActiveTorrentFilters: boolean;
  hasSeasonPacks: boolean;
  loadingTorrents: boolean;
  mediaType: "movie" | "tv";
  options: UnifiedTorrentOption[];
  providerCounts: Record<string, number>;
  qbtTorrents: TorrentItem[];
  qualityCounts: [string, number][];
  qualitySelectOptions: { value: string; count: number }[];
  refetchTorrents: () => void;
  seasonTorrentCounts: Map<number, number>;
  selectedOption: UnifiedTorrentOption | null;
  selectedProvider: string;
  selectedQuality: string;
  setAddError: Dispatch<SetStateAction<string | null>>;
  setCustomTorrentQuery: Dispatch<SetStateAction<string>>;
  setDownloadSortBy: Dispatch<SetStateAction<DownloadSortOption>>;
  setSelectedOption: Dispatch<SetStateAction<UnifiedTorrentOption | null>>;
  setSelectedProvider: Dispatch<SetStateAction<string>>;
  setSelectedQuality: Dispatch<SetStateAction<string>>;
  setShowDownloadOptions: Dispatch<SetStateAction<boolean>>;
  setSubmittedTorrentQuery: Dispatch<SetStateAction<string>>;
  setTorrentEpisodeFilter: Dispatch<SetStateAction<string>>;
  setTorrentSeasonFilter: Dispatch<SetStateAction<string>>;
  shouldFetchTorrents: boolean;
  streamActions: DownloadOptionsStreamActions;
  streamRows: StreamRowContext;
  /** Delete an active download (same dialog as the Active Downloads tab). */
  onDeleteTorrent: (torrent: TorrentItem) => void;
  /** Open the subtitles picker for a movie download. */
  onOpenSubtitles: (torrent: TorrentItem) => void;
  targetSeasonNum: number | null;
  title: string;
  togglingTorrents: Record<string, "pausing" | "resuming">;
  torrentEpisodeFilter: string;
  torrentEpisodes: number[];
  torrentError: boolean;
  torrentErrorObj: Error | null;
  torrentSeasonFilter: string;
  torrentSeasons: number[];
  onOpenSettings: () => void;
}

export function DownloadOptionsTab({
  availableProviders,
  customTorrentQuery,
  downloadSectionRef,
  downloadSortBy,
  episodeTorrentCounts,
  filteredOptions,
  handleToggleActiveTorrent,
  hasActiveTorrentFilters,
  hasSeasonPacks,
  loadingTorrents,
  mediaType,
  options,
  providerCounts,
  qbtTorrents,
  qualityCounts,
  qualitySelectOptions,
  refetchTorrents,
  seasonTorrentCounts,
  selectedOption,
  selectedProvider,
  selectedQuality,
  setAddError,
  setCustomTorrentQuery,
  setDownloadSortBy,
  setSelectedOption,
  setSelectedProvider,
  setSelectedQuality,
  setShowDownloadOptions,
  setSubmittedTorrentQuery,
  setTorrentEpisodeFilter,
  setTorrentSeasonFilter,
  shouldFetchTorrents,
  streamActions,
  streamRows,
  onDeleteTorrent,
  onOpenSubtitles,
  targetSeasonNum,
  title,
  togglingTorrents,
  torrentEpisodeFilter,
  torrentEpisodes,
  torrentError,
  torrentErrorObj,
  torrentSeasonFilter,
  torrentSeasons,
  onOpenSettings,
}: DownloadOptionsTabProps) {
  return (
    <>
      {!shouldFetchTorrents && (
        <div className="flex flex-col items-center justify-center rounded-xl border border-dashed border-[hsl(var(--border))] bg-[hsl(var(--card))]/30 py-12 text-center">
          <p className="text-xs text-[hsl(var(--muted-foreground))]">
            This title is already in your library. Search indexers for additional download options?
          </p>
          <Button
            type="button"
            size="sm"
            variant="outline"
            className="mt-3 gap-2"
            onClick={() => setShowDownloadOptions(true)}
          >
            <Search className="h-3.5 w-3.5" />
            Search for Download Options
          </Button>
        </div>
      )}
      {shouldFetchTorrents && (
        <div
          ref={downloadSectionRef}
          className="space-y-4"
        >
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[hsl(var(--border))] pb-4">
            {/* Left: Search */}
            <form
              onSubmit={(e) => {
                e.preventDefault();
                setSubmittedTorrentQuery(customTorrentQuery.trim());
              }}
              className="flex items-center gap-1.5"
            >
              <div className="relative w-56">
                <Search className="pointer-events-none absolute left-2.5 top-2 h-3.5 w-3.5 text-[hsl(var(--muted-foreground))]" />
                <Input
                  value={customTorrentQuery}
                  onChange={(e) => setCustomTorrentQuery(e.target.value)}
                  placeholder={`Search "${title}"...`}
                  className={cn(
                    "h-8 text-xs",
                    customTorrentQuery ? "pl-8 pr-7" : "pl-8",
                  )}
                />
                {customTorrentQuery && (
                  <button
                    type="button"
                    onClick={() => {
                      setCustomTorrentQuery("");
                      setSubmittedTorrentQuery("");
                    }}
                    className="absolute right-1.5 top-1.5 rounded p-0.5 text-[hsl(var(--muted-foreground))] hover:bg-[hsl(var(--accent))] hover:text-[hsl(var(--foreground))] cursor-pointer"
                    aria-label="Clear custom search"
                  >
                    <X className="h-3.5 w-3.5" />
                  </button>
                )}
              </div>
              <Button type="submit" size="sm" variant="secondary" className="h-8">
                Search
              </Button>
            </form>

            {/* Right: Filters, view toggle, refresh */}
            <div className="flex flex-wrap items-center gap-2">
              {(!loadingTorrents || targetSeasonNum !== null) && (options.length > 0 || mediaType === "tv") && (
                <>
                  <Select
                    size="sm"
                    value={downloadSortBy}
                    onChange={(e) =>
                      setDownloadSortBy(e.target.value as DownloadSortOption)
                    }
                    className="w-48"
                  >
                    {DOWNLOAD_SORT_OPTIONS.map((o) => (
                      <option key={o.value} value={o.value}>
                        Sort: {o.label}
                      </option>
                    ))}
                  </Select>

                  <Select
                    size="sm"
                    value={selectedProvider}
                    onChange={(e) => setSelectedProvider(e.target.value)}
                    className="w-44"
                    icons={{
                      all: <Layers className="h-3.5 w-3.5 text-[hsl(var(--muted-foreground))]" />,
                    }}
                  >
                    <option value="all">
                      All Providers ({providerCounts.all ?? 0})
                    </option>
                    {availableProviders.map((p) => (
                      <option key={p} value={p}>
                        {providerLabel(p)} ({providerCounts[p] ?? 0})
                      </option>
                    ))}
                  </Select>

                  {(qualityCounts.length > 0 || selectedQuality !== "all") && (
                    <Select
                      size="sm"
                      value={selectedQuality}
                      onChange={(e) => setSelectedQuality(e.target.value)}
                      className="w-36"
                    >
                      <option value="all">All Qualities</option>
                      {qualitySelectOptions.map(({ value, count }) => (
                        <option key={value} value={value}>
                          {value} ({count})
                        </option>
                      ))}
                    </Select>
                  )}

                  {mediaType === "tv" && torrentSeasons.length > 0 && (
                    <Select
                      size="sm"
                      value={torrentSeasonFilter}
                      onChange={(e) => {
                        setTorrentSeasonFilter(e.target.value);
                        setTorrentEpisodeFilter("all");
                      }}
                      className="w-36"
                    >
                      <option value="all">All Seasons ({options.length})</option>
                      {torrentSeasons.map((s) => (
                        <option key={s} value={String(s)}>
                          Season {s} ({seasonTorrentCounts.get(s) ?? 0})
                        </option>
                      ))}
                    </Select>
                  )}

                  {mediaType === "tv" && (torrentEpisodes.length > 0 || hasSeasonPacks) && (
                    <Select
                      size="sm"
                      value={torrentEpisodeFilter}
                      onChange={(e) => {
                        setTorrentEpisodeFilter(e.target.value);
                      }}
                      className="w-40"
                    >
                      <option value="all">All Episodes</option>
                      {hasSeasonPacks && (
                        <option value="pack">Season Packs</option>
                      )}
                      {torrentEpisodes.map((ep) => (
                        <option key={ep} value={String(ep)}>
                          Episode {String(ep).padStart(2, "0")} ({episodeTorrentCounts.get(ep) ?? 0})
                        </option>
                      ))}
                    </Select>
                  )}

                  {hasActiveTorrentFilters && (
                    <Button
                      type="button"
                      size="sm"
                      variant="ghost"
                      onClick={() => {
                        setSelectedProvider("all");
                        setSelectedQuality("all");
                        setTorrentSeasonFilter("all");
                        setTorrentEpisodeFilter("all");
                      }}
                    >
                      Reset
                    </Button>
                  )}
                </>
              )}

              <Tooltip content="Refresh Sources" side="bottom">
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  className="h-8 w-8 p-0"
                  onClick={() => refetchTorrents()}
                  disabled={loadingTorrents}
                  aria-label="Refresh Sources"
                >
                  {loadingTorrents ? (
                    <Loader2 className="h-3.5 w-3.5 animate-spin" />
                  ) : (
                    <RefreshCw className="h-3.5 w-3.5" />
                  )}
                </Button>
              </Tooltip>
              <Tooltip content="Search Providers settings" side="bottom">
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  className="h-8 w-8 p-0"
                  onClick={onOpenSettings}
                  aria-label="Search Providers settings"
                >
                  <Settings className="h-3.5 w-3.5" />
                </Button>
              </Tooltip>
            </div>
          </div>

          <div className="mt-4">
            {loadingTorrents ? (
              <div className="flex items-center justify-center gap-2 py-12 text-sm text-[hsl(var(--muted-foreground))]">
                <Loader2 className="h-4 w-4 animate-spin text-[hsl(var(--primary))]" />
                Searching add-ons &amp; indexers...
              </div>
            ) : torrentError ? (
              <div className="rounded-xl border border-red-500/30 bg-red-500/10 p-4 text-sm text-red-300">
                Failed to search torrents:{" "}
                {torrentErrorObj instanceof Error
                  ? torrentErrorObj.message
                  : String(torrentErrorObj)}
              </div>
            ) : filteredOptions.length === 0 ? (
              <div className="space-y-3 rounded-xl border border-[hsl(var(--border))] bg-[hsl(var(--background))]/40 p-8 text-center">
                <div>
                  <p className="text-sm font-medium text-[hsl(var(--foreground))]">
                    {hasActiveTorrentFilters && options.length > 0
                      ? "No torrents match the selected filters"
                      : "No torrent downloads found yet"}
                  </p>
                  <p className="mt-1 text-xs text-[hsl(var(--muted-foreground))]">
                    {hasActiveTorrentFilters && options.length > 0
                      ? "Switch back to All Seasons / All Episodes or reset filters to see available releases."
                      : "Use Notify Me above and Watchflow will notify you as soon as a release becomes available."}
                  </p>
                </div>
                {hasActiveTorrentFilters && options.length > 0 && (
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    onClick={() => {
                      setSelectedProvider("all");
                      setSelectedQuality("all");
                      setTorrentSeasonFilter("all");
                      setTorrentEpisodeFilter("all");
                    }}
                  >
                    Show All Torrents ({options.length})
                  </Button>
                )}
              </div>
            ) : (
              <div className="space-y-2">
                {filteredOptions.map((opt, idx) => {
                  const isSelected =
                    selectedOption?.magnet === opt.magnet &&
                    selectedOption?.title === opt.title;
                  const matchedTorrent = opt.hash
                    ? qbtTorrents.find(
                        (t) => t.hash.toLowerCase() === opt.hash.toLowerCase(),
                      )
                    : opt.direct_url
                      ? findDirectDownload(opt, qbtTorrents, mediaType)
                      : undefined;
                  const matchedPaused = matchedTorrent
                    ? isTorrentPaused(matchedTorrent.state)
                    : false;
                  const matchedFileTarget = matchedTorrent
                    ? matchedTorrent.content_path || matchedTorrent.save_path
                    : "";
                  const rowKey = optionRowKey(opt, idx);
                  const optionStream = streamRowState(streamRows, {
                    key: optionStreamKey(rowKey, matchedTorrent),
                    startKeys: optionRowStartKeys(rowKey, matchedTorrent),
                  });
                  return (
                    <div
                      key={rowKey}
                      onClick={() => {
                        if (matchedTorrent) return;
                        setSelectedOption(opt);
                        setAddError(null);
                      }}
                      className={cn(
                        "flex flex-wrap items-center justify-between gap-3 rounded-xl border p-3.5 transition",
                        !matchedTorrent && "cursor-pointer",
                        matchedTorrent
                          ? "border-sky-500/40 bg-sky-500/[0.06]"
                          : isSelected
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
                                : " Complete"}
                            </Badge>
                          )}
                          {matchedTorrent && matchedTorrent.progress >= 1 && (
                            <span className="rounded border border-sky-500/40 bg-sky-500/15 px-1.5 py-0.5 font-mono text-[10px] font-semibold text-sky-300">
                              Downloaded
                            </span>
                          )}
                        </div>
                        <Tooltip
                          content={getOptionDisplayName(opt)}
                          side="top"
                          className="block"
                          multiline
                        >
                          <div className="truncate text-sm font-medium text-[hsl(var(--foreground))]">
                            {getOptionDisplayName(opt)}
                          </div>
                        </Tooltip>
                        {matchedTorrent && matchedTorrent.progress < 1 && (
                          <div className="max-w-md space-y-1.5 pt-1">
                            <div className="flex items-center justify-between text-[11px] tabular-nums">
                              <span className="font-medium text-[hsl(var(--foreground))]">
                                {Math.round(matchedTorrent.progress * 100)}%
                              </span>
                              <span className="text-[hsl(var(--muted-foreground))]">
                                {!matchedPaused && matchedTorrent.dlspeed > 0
                                  ? `${formatBytes(matchedTorrent.dlspeed)}/s`
                                  : matchedPaused
                                    ? "Paused"
                                    : "Stalled"}
                              </span>
                            </div>
                            <div className="h-1.5 w-full overflow-hidden rounded-full bg-white/10">
                              <div
                                className={cn(
                                  "h-full rounded-full transition-all duration-300",
                                  matchedPaused ? "bg-amber-400" : "bg-sky-400",
                                )}
                                style={{
                                  width: `${Math.min(
                                    100,
                                    Math.max(0, Math.round(matchedTorrent.progress * 100)),
                                  )}%`,
                                }}
                              />
                            </div>
                          </div>
                        )}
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
                          variant="outline"
                          disabled={optionStream.isStarting}
                          onClick={(e) => {
                            e.stopPropagation();
                            if (optionStream.action === "reopen") {
                              streamActions.reopenLaunched();
                            } else if (optionStream.action === "start") {
                              if (matchedTorrent) {
                                streamActions.streamActiveTorrent(matchedTorrent);
                              } else {
                                streamActions.streamOption(opt, rowKey);
                              }
                            }
                          }}
                        >
                          {optionStream.busy ? (
                            <>
                              <Loader2 className="h-3.5 w-3.5 animate-spin" />
                              {optionStream.isLaunched ? "Streaming" : "Buffering"}
                            </>
                          ) : (
                            <>
                              <Play className="h-3.5 w-3.5" /> Stream
                            </>
                          )}
                        </Button>
                        {optionStream.busy && (
                          <Tooltip content="Cancel stream" side="top">
                            <Button
                              type="button"
                              size="sm"
                              variant="ghost"
                              className="h-7 px-2 text-red-400 hover:text-red-300"
                              onClick={(e) => {
                                e.stopPropagation();
                                streamActions.cancel(
                                  optionStream.key,
                                  optionStream.isStarting,
                                );
                              }}
                            >
                              <X className="h-3.5 w-3.5" />
                            </Button>
                          </Tooltip>
                        )}
                        {matchedTorrent ? (
                          <>
                            {matchedTorrent.progress < 1 ? (
                              <Button
                                type="button"
                                size="sm"
                                variant="outline"
                                disabled={Boolean(togglingTorrents[matchedTorrent.hash])}
                                onClick={(e) => {
                                  e.stopPropagation();
                                  handleToggleActiveTorrent(matchedTorrent);
                                }}
                              >
                                {togglingTorrents[matchedTorrent.hash] ? (
                                  <>
                                    <Loader2 className="h-3.5 w-3.5 animate-spin" />{" "}
                                    {togglingTorrents[matchedTorrent.hash] === "resuming"
                                      ? "Resuming..."
                                      : "Pausing..."}
                                  </>
                                ) : matchedPaused ? (
                                  <>
                                    <Download className="h-3.5 w-3.5" /> Resume
                                  </>
                                ) : (
                                  <>
                                    <Pause className="h-3.5 w-3.5" /> Pause
                                  </>
                                )}
                              </Button>
                            ) : (
                              <Button type="button" size="sm" variant="secondary" disabled>
                                <Check className="h-3.5 w-3.5" /> Downloaded
                              </Button>
                            )}
                            {mediaType === "movie" && matchedFileTarget && (
                              <Tooltip content="Subtitles" side="top">
                                <Button
                                  type="button"
                                  size="sm"
                                  variant="outline"
                                  onClick={(e) => {
                                    e.stopPropagation();
                                    onOpenSubtitles(matchedTorrent);
                                  }}
                                >
                                  <Subtitles className="h-3.5 w-3.5" />
                                </Button>
                              </Tooltip>
                            )}
                            {matchedFileTarget && (
                              <Tooltip content="Show in Explorer" side="top">
                                <Button
                                  type="button"
                                  size="sm"
                                  variant="outline"
                                  onClick={(e) => {
                                    e.stopPropagation();
                                    void api.openInExplorer(matchedFileTarget);
                                  }}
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
                                onClick={(e) => {
                                  e.stopPropagation();
                                  onDeleteTorrent(matchedTorrent);
                                }}
                              >
                                <Trash2 className="h-3.5 w-3.5" />
                              </Button>
                            </Tooltip>
                          </>
                        ) : (
                          <Button
                            type="button"
                            size="sm"
                            variant="outline"
                            onClick={(e) => {
                              e.stopPropagation();
                              setSelectedOption(opt);
                              setAddError(null);
                            }}
                          >
                            <Download className="h-3.5 w-3.5" /> Download
                          </Button>
                        )}
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        </div>
      )}
    </>
  );
}
