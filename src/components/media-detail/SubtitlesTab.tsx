import type { Dispatch, RefObject, SetStateAction } from "react";
import { Download, FolderOpen, Loader2, RefreshCw, Search } from "lucide-react";
import { api } from "@/lib/api";
import { cn } from "@/lib/utils";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { SegmentedTabs } from "@/components/ui/segmented-tabs";
import { Tooltip } from "@/components/ui/tooltip";
import type { ToastContent } from "@/components/ui/toast";
import type { MediaItem, SubtitleOption } from "@/types";
import type { SubtitleTarget } from "../MediaDetailView";

export interface SubtitlesTabProps {
  activeSubFilePath: string;
  configuredSubLanguages: string[];
  downloadedSubtitles: Record<string, string>;
  downloadingSubId: string | null;
  filteredSubtitles: SubtitleOption[];
  hasSubSearchResults: boolean;
  item: MediaItem | null;
  loadingSubtitles: boolean;
  refetchDownloadedSubtitles: () => Promise<unknown>;
  refetchSubtitles: () => Promise<unknown>;
  refresh: () => Promise<void>;
  savedSubPaths: Record<string, string>;
  setDownloadingSubId: Dispatch<SetStateAction<string | null>>;
  setSavedSubPaths: Dispatch<SetStateAction<Record<string, string>>>;
  setSubActiveLangTab: Dispatch<SetStateAction<string>>;
  setSubSearchTriggered: Dispatch<SetStateAction<boolean>>;
  showToast: (input: ToastContent) => void;
  subActiveLangTab: string;
  subForceRefreshRef: RefObject<boolean>;
  subSearchTriggered: boolean;
  subtitleError: boolean;
  subtitleErrorObj: Error | null;
  subtitleLanguageTabs: { id: string; label: string; count: number }[];
  subtitleSectionRef: RefObject<HTMLDivElement | null>;
  subtitleTarget: SubtitleTarget | null;
}

export function SubtitlesTab({
  activeSubFilePath,
  configuredSubLanguages,
  downloadedSubtitles,
  downloadingSubId,
  filteredSubtitles,
  hasSubSearchResults,
  item,
  loadingSubtitles,
  refetchDownloadedSubtitles,
  refetchSubtitles,
  refresh,
  savedSubPaths,
  setDownloadingSubId,
  setSavedSubPaths,
  setSubActiveLangTab,
  setSubSearchTriggered,
  showToast,
  subActiveLangTab,
  subForceRefreshRef,
  subSearchTriggered,
  subtitleError,
  subtitleErrorObj,
  subtitleLanguageTabs,
  subtitleSectionRef,
  subtitleTarget,
}: SubtitlesTabProps) {
  return (
        <div
          ref={subtitleSectionRef}
          className="space-y-4"
        >
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div>
              <h2 className="text-base font-medium text-[hsl(var(--foreground))]">
                Subtitles{subtitleTarget ? ` · ${subtitleTarget.label}` : ""}
              </h2>
              <p className="text-xs text-[hsl(var(--muted-foreground))]">
                Powered by SubDL. Languages are configured in Settings.
              </p>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <SegmentedTabs
                ariaLabel="Subtitle Languages"
                value={subActiveLangTab}
                onChange={(val) => setSubActiveLangTab(val)}
                items={subtitleLanguageTabs}
              />
              <Button
                type="button"
                variant={hasSubSearchResults ? "outline" : "default"}
                size="sm"
                onClick={() => {
                  if (!subSearchTriggered) {
                    subForceRefreshRef.current = hasSubSearchResults;
                    setSubSearchTriggered(true);
                  } else {
                    subForceRefreshRef.current = true;
                    refetchSubtitles();
                  }
                }}
                disabled={loadingSubtitles}
              >
                {loadingSubtitles ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                ) : hasSubSearchResults ? (
                  <RefreshCw className="h-3.5 w-3.5" />
                ) : (
                  <Search className="h-3.5 w-3.5" />
                )}
                {hasSubSearchResults ? "Refresh SubDL" : "Search SubDL"}
              </Button>
            </div>
          </div>

          {/* Local subtitles already next to this file */}
          <div className="space-y-2">
            <h3 className="text-xs font-medium text-[hsl(var(--muted-foreground))]">
              Local Subtitles
            </h3>
            {Object.keys(downloadedSubtitles).length === 0 ? (
              <div className="rounded-xl border border-[hsl(var(--border))] bg-[hsl(var(--background))]/40 px-4 py-3 text-xs text-[hsl(var(--muted-foreground))]">
                No local subtitle files found next to this video.
              </div>
            ) : (
              <div className="space-y-2">
                {Object.entries(downloadedSubtitles).map(([lang, filePath]) => (
                  <div
                    key={`${lang}-${filePath}`}
                    className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-sky-500/30 bg-sky-500/[0.06] px-3.5 py-2.5"
                  >
                    <div className="min-w-0 flex-1 space-y-0.5">
                      <div className="flex items-center gap-2">
                        <Badge variant="secondary" className="capitalize">{lang}</Badge>
                        <Badge variant="outline" className="border-sky-500/40 bg-sky-500/15 text-sky-300">
                          Local
                        </Badge>
                      </div>
                      <Tooltip content={filePath} side="top" className="block w-full" multiline>
                        <div className="truncate font-mono text-xs text-[hsl(var(--foreground))]">
                          {filePath.split(/[/\\]/).pop()}
                        </div>
                      </Tooltip>
                    </div>
                    <Button
                      type="button"
                      size="sm"
                      variant="outline"
                      onClick={() => api.openInExplorer(filePath)}
                    >
                      <FolderOpen className="h-3.5 w-3.5" />
                      Show in Folder
                    </Button>
                  </div>
                ))}
              </div>
            )}
          </div>

          <div className="mt-4 space-y-2">
            <h3 className="text-xs font-medium text-[hsl(var(--muted-foreground))]">
              Online Search (SubDL)
            </h3>
            {!hasSubSearchResults ? (
              <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-dashed border-[hsl(var(--border))] bg-[hsl(var(--background))]/40 p-5">
                <p className="text-xs text-[hsl(var(--muted-foreground))]">
                  Click <strong>Search SubDL</strong> to check for new subtitles online.
                </p>
                <Button
                  type="button"
                  size="sm"
                  onClick={() => setSubSearchTriggered(true)}
                >
                  <Search className="h-3.5 w-3.5" />
                  Search SubDL
                </Button>
              </div>
            ) : loadingSubtitles ? (
              <div className="flex items-center justify-center gap-2 py-8 text-sm text-[hsl(var(--muted-foreground))]">
                <Loader2 className="h-4 w-4 animate-spin text-[hsl(var(--primary))]" />
                Searching SubDL...
              </div>
            ) : subtitleError ? (
              <div className="rounded-xl border border-red-500/30 bg-red-500/10 p-4 text-sm text-red-300">
                {subtitleErrorObj instanceof Error
                  ? subtitleErrorObj.message
                  : String(subtitleErrorObj)}
              </div>
            ) : filteredSubtitles.length === 0 ? (
              <div className="rounded-xl border border-[hsl(var(--border))] bg-[hsl(var(--background))]/40 p-6 text-center text-xs text-[hsl(var(--muted-foreground))]">
                No subtitles found for{" "}
                {subActiveLangTab === "all"
                  ? configuredSubLanguages.join(" / ")
                  : subActiveLangTab}
                .
              </div>
            ) : (
              <div className="space-y-2">
                {filteredSubtitles.map((sub: SubtitleOption, idx: number) => {
                  const downloadedPath =
                    savedSubPaths[sub.id] ??
                    downloadedSubtitles[sub.language.toLowerCase()] ??
                    null;
                  const isDownloaded = Boolean(downloadedPath);
                  return (
                  <div
                    key={sub.id}
                    className={cn(
                      "flex flex-wrap items-center justify-between gap-3 rounded-xl border p-3 transition",
                      isDownloaded
                        ? "border-sky-500/35 bg-sky-500/[0.06]"
                        : idx === 0
                          ? "border-emerald-500/35 bg-emerald-500/[0.06]"
                          : "border-[hsl(var(--border))] bg-[hsl(var(--background))]/40",
                    )}
                  >
                    <div className="min-w-0 flex-1 space-y-1">
                      <div className="flex flex-wrap items-center gap-2">
                        <Badge variant="secondary">{sub.language}</Badge>
                        {isDownloaded && (
                          <Badge variant="outline" className="border-sky-500/40 bg-sky-500/15 text-sky-300">
                            Downloaded
                          </Badge>
                        )}
                        {idx === 0 && !isDownloaded && (
                          <Badge variant="success">Best Match</Badge>
                        )}
                        {sub.is_hi && (
                          <Badge variant="outline">HI</Badge>
                        )}
                      </div>
                      <div className="truncate text-sm font-medium text-[hsl(var(--foreground))]">
                        {sub.release_name}
                      </div>
                    </div>

                    {isDownloaded && downloadedPath ? (
                      <Button
                        type="button"
                        size="sm"
                        variant="outline"
                        onClick={() => api.openInExplorer(downloadedPath)}
                      >
                        <FolderOpen className="h-3.5 w-3.5" />
                        Show in Folder
                      </Button>
                    ) : (
                    <Button
                      type="button"
                      size="sm"
                      variant={idx === 0 ? "default" : "outline"}
                      disabled={downloadingSubId !== null}
                      onClick={async () => {
                        setDownloadingSubId(sub.id);
                        try {
                          const saved = await api.downloadSubtitle({
                            mediaId: item?.id ?? null,
                            filePath: activeSubFilePath,
                            downloadUrl: sub.download_url,
                            language: sub.language,
                            season: subtitleTarget?.season ?? null,
                            episode: subtitleTarget?.episode ?? null,
                          });
                          setSavedSubPaths((prev) => ({ ...prev, [sub.id]: saved }));
                          await Promise.all([refresh(), refetchDownloadedSubtitles()]);
                          showToast(`Saved subtitle: ${saved.split(/[\\/]/).pop()}`);
                        } catch (err) {
                          showToast(err instanceof Error ? err.message : String(err));
                        } finally {
                          setDownloadingSubId(null);
                        }
                      }}
                    >
                      {downloadingSubId === sub.id ? (
                        <Loader2 className="h-3.5 w-3.5 animate-spin" />
                      ) : (
                        <Download className="h-3.5 w-3.5" />
                      )}
                      Download
                    </Button>
                    )}
                  </div>
                  );
                })}
              </div>
            )}
          </div>
        </div>
  );
}
