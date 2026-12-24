import type { Dispatch, SetStateAction } from "react";
import { FolderOpen, Loader2, Pause, Play } from "lucide-react";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Tooltip } from "@/components/ui/tooltip";
import { cn } from "@/lib/utils";
import type { TorrentMetadataPreview, WatchedFolder } from "@/types";

export function formatTorrentBytes(bytes: number): string {
  if (!bytes || bytes <= 0) return "0 B";
  const units = ["B", "KB", "MB", "GB", "TB"];
  let val = bytes;
  let idx = 0;
  while (val >= 1024 && idx < units.length - 1) {
    val /= 1024;
    idx++;
  }
  return `${val >= 100 || idx === 0 ? Math.round(val) : val.toFixed(1)} ${units[idx]}`;
}

interface AddDownloadDialogProps {
  open: boolean;
  onClose: () => void;
  title: string;
  metaLine?: string | null;
  preview: TorrentMetadataPreview | null;
  previewLoading: boolean;
  isMagnet: boolean;
  selectedFileIndices: number[] | null;
  onSelectedFileIndicesChange: Dispatch<SetStateAction<number[] | null>>;
  folders: WatchedFolder[];
  savePath: string;
  onSavePathChange: (value: string) => void;
  onBrowseFolder: () => void;
  error: string | null;
  busy?: boolean;
  onStartDownload: () => void;
  onAddPaused: () => void;
  onStreamNow?: () => void;
}

export function AddDownloadDialog({
  open,
  onClose,
  title,
  metaLine,
  preview,
  previewLoading,
  isMagnet,
  selectedFileIndices,
  onSelectedFileIndicesChange,
  folders,
  savePath,
  onSavePathChange,
  onBrowseFolder,
  error,
  busy = false,
  onStartDownload,
  onAddPaused,
  onStreamNow,
}: AddDownloadDialogProps) {
  return (
    <Dialog open={open} onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="w-[92vw] max-w-5xl p-6">
        <DialogHeader>
          <DialogTitle>Add Download</DialogTitle>
          <DialogDescription>
            Review the torrent contents, choose a destination folder, and start downloading.
          </DialogDescription>
        </DialogHeader>
        {open && (
          <div className="mt-4 grid grid-cols-1 gap-6 md:grid-cols-[1fr_300px]">
            {/* Left column: Torrent content & files */}
            <div className="min-w-0 space-y-3">
              <div className="rounded-xl border border-[hsl(var(--border))] bg-[hsl(var(--background))] p-3.5 space-y-1.5">
                <div className="break-words text-sm font-medium text-[hsl(var(--foreground))]">
                  {title}
                </div>
                {metaLine && (
                  <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-[hsl(var(--muted-foreground))]">
                    <span>{metaLine}</span>
                  </div>
                )}
              </div>

              <div className="rounded-xl border border-[hsl(var(--border))] bg-[hsl(var(--background))]/60">
                <div className="flex items-center justify-between border-b border-[hsl(var(--border))] px-3.5 py-2 text-xs font-medium text-[hsl(var(--muted-foreground))]">
                  <span>Contents</span>
                  {preview && (
                    <div className="flex items-center gap-2">
                      {preview.files.length > 1 && (
                        <div className="flex items-center gap-1.5 text-[11px]">
                          <button
                            type="button"
                            onClick={() =>
                              onSelectedFileIndicesChange(preview.files.map((_, i) => i))
                            }
                            className="hover:text-[hsl(var(--foreground))] cursor-pointer"
                          >
                            All
                          </button>
                          <span>/</span>
                          <button
                            type="button"
                            onClick={() => onSelectedFileIndicesChange([])}
                            className="hover:text-[hsl(var(--foreground))] cursor-pointer"
                          >
                            None
                          </button>
                        </div>
                      )}
                      <span className="font-mono text-[11px] tabular-nums">
                        {selectedFileIndices ? selectedFileIndices.length : preview.files.length}/
                        {preview.files.length}{" "}
                        {preview.files.length === 1 ? "file" : "files"}
                      </span>
                    </div>
                  )}
                </div>
                <div className="max-h-80 overflow-y-auto p-2">
                  {previewLoading ? (
                    <div className="flex items-center justify-center gap-2 py-8 text-xs text-[hsl(var(--muted-foreground))]">
                      <Loader2 className="h-3.5 w-3.5 animate-spin" />
                      Loading file list...
                    </div>
                  ) : preview && preview.files.length > 0 ? (
                    <div className="space-y-1">
                      {preview.files.map((f, i) => {
                        const checked = selectedFileIndices
                          ? selectedFileIndices.includes(i)
                          : true;
                        return (
                          <label
                            key={`${f.path}-${i}`}
                            className="flex items-center justify-between gap-3 rounded-lg px-2 py-1.5 text-xs hover:bg-[hsl(var(--accent))]/40 cursor-pointer select-none"
                          >
                            <div className="flex min-w-0 items-center gap-2">
                              {preview.files.length > 1 && (
                                <input
                                  type="checkbox"
                                  checked={checked}
                                  onChange={() => {
                                    onSelectedFileIndicesChange((prev) => {
                                      const cur = prev ?? preview.files.map((_, idx) => idx);
                                      return cur.includes(i)
                                        ? cur.filter((x) => x !== i)
                                        : [...cur, i].sort((a, b) => a - b);
                                    });
                                  }}
                                  className="h-3.5 w-3.5 shrink-0 accent-emerald-500"
                                />
                              )}
                              <Tooltip content={f.path} side="top" className="min-w-0" multiline>
                                <span
                                  className={cn(
                                    "block truncate font-mono text-[11px]",
                                    checked
                                      ? "text-[hsl(var(--foreground))]"
                                      : "text-[hsl(var(--muted-foreground))] line-through",
                                  )}
                                >
                                  {f.path}
                                </span>
                              </Tooltip>
                            </div>
                            <span className="shrink-0 font-mono text-[11px] tabular-nums text-[hsl(var(--muted-foreground))]">
                              {formatTorrentBytes(f.size)}
                            </span>
                          </label>
                        );
                      })}
                    </div>
                  ) : (
                    <div className="px-2 py-6 text-center text-xs text-[hsl(var(--muted-foreground))]">
                      {isMagnet
                        ? "File list will appear once magnet metadata is fetched."
                        : "File preview unavailable for this release."}
                    </div>
                  )}
                </div>
              </div>
            </div>

            {/* Right column: Destination & actions */}
            <div className="flex flex-col justify-between gap-4 rounded-xl border border-[hsl(var(--border))] bg-[hsl(var(--background))]/40 p-4">
              <div className="space-y-3">
                <div>
                  <label className="mb-1.5 block text-xs font-medium text-[hsl(var(--foreground))]">
                    Download Folder
                  </label>
                  {folders.length > 0 && (
                    <div className="mb-2 flex flex-col gap-1.5">
                      {folders.map((f) => {
                        const active = savePath === f.path;
                        return (
                          <Tooltip key={f.id} content={f.path} side="top" className="w-full" multiline>
                            <Button
                              type="button"
                              size="sm"
                              variant={active ? "secondary" : "outline"}
                              onClick={() => onSavePathChange(f.path)}
                              className="w-full justify-start truncate"
                            >
                              <FolderOpen className="h-3.5 w-3.5 shrink-0" />
                              <span className="truncate">{f.path}</span>
                            </Button>
                          </Tooltip>
                        );
                      })}
                    </div>
                  )}
                  <div className="flex gap-1.5">
                    <Input
                      type="text"
                      value={savePath}
                      onChange={(e) => onSavePathChange(e.target.value)}
                      placeholder="Default download folder"
                      className="flex-1 text-xs"
                    />
                    <Button
                      type="button"
                      size="sm"
                      variant="outline"
                      onClick={onBrowseFolder}
                    >
                      Browse...
                    </Button>
                  </div>
                </div>

                {error && (
                  <div className="rounded-lg border border-red-500/30 bg-red-500/10 px-3 py-2 text-xs text-red-300">
                    {error}
                  </div>
                )}
              </div>

              <div className="flex flex-col gap-2 border-t border-[hsl(var(--border))] pt-2">
                <Button
                  type="button"
                  className="w-full"
                  disabled={busy}
                  onClick={onStartDownload}
                >
                  <Play className="h-3.5 w-3.5" />
                  Add &amp; Start Download
                </Button>
                <Button
                  type="button"
                  variant="outline"
                  className="w-full"
                  disabled={busy}
                  onClick={onAddPaused}
                >
                  <Pause className="h-3.5 w-3.5" />
                  Add Paused
                </Button>
                {onStreamNow && (
                  <Button
                    type="button"
                    variant="secondary"
                    className="w-full"
                    disabled={busy}
                    onClick={onStreamNow}
                  >
                    <Play className="h-3.5 w-3.5" />
                    Stream Now
                  </Button>
                )}
                <Button
                  type="button"
                  variant="ghost"
                  className="w-full"
                  disabled={busy}
                  onClick={onClose}
                >
                  Cancel
                </Button>
              </div>
            </div>
          </div>
        )}
      </DialogContent>
    </Dialog>
  );
}
