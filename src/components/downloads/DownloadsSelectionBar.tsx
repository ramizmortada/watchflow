import type { Dispatch, SetStateAction } from "react";
import { FolderInput, Loader2, Pause, Play, RefreshCw, Trash2, X } from "lucide-react";

import type { TorrentItem } from "@/types";
import { Button } from "@/components/ui/button";

export interface DownloadsSelectionBarProps {
  bulkBusy: boolean;
  clearSelection: () => void;
  handleBulkPause: () => Promise<void>;
  handleBulkResume: () => Promise<void>;
  handleRecheck: (hashes: string[]) => Promise<void>;
  selectedHashes: Set<string>;
  setBulkDeleteOpen: Dispatch<SetStateAction<boolean>>;
  setDeleteFiles: Dispatch<SetStateAction<boolean>>;
  setDeleteTarget: Dispatch<SetStateAction<TorrentItem | null>>;
  setLocationInput: Dispatch<SetStateAction<string>>;
  setLocationMoveFiles: Dispatch<SetStateAction<boolean>>;
  setLocationTargets: Dispatch<SetStateAction<TorrentItem[]>>;
  setRemoveFromLibrary: Dispatch<SetStateAction<boolean>>;
  setRemoveFromQbt: Dispatch<SetStateAction<boolean>>;
  setSelectedHashes: Dispatch<SetStateAction<Set<string>>>;
  sortedTorrents: TorrentItem[];
  torrents: TorrentItem[];
}

export default function DownloadsSelectionBar(props: DownloadsSelectionBarProps) {
  const {
    bulkBusy,
    clearSelection,
    handleBulkPause,
    handleBulkResume,
    handleRecheck,
    selectedHashes,
    setBulkDeleteOpen,
    setDeleteFiles,
    setDeleteTarget,
    setLocationInput,
    setLocationMoveFiles,
    setLocationTargets,
    setRemoveFromLibrary,
    setRemoveFromQbt,
    setSelectedHashes,
    sortedTorrents,
    torrents,
  } = props;

  return (
    <>
        <div
          data-selection-bar
          onClick={(e) => e.stopPropagation()}
          className="fixed bottom-5 left-1/2 z-40 flex max-w-[95vw] -translate-x-1/2 flex-wrap items-center justify-center gap-1.5 overflow-visible whitespace-nowrap rounded-2xl border border-[hsl(var(--border))] bg-[hsl(var(--card))] px-3 py-2 shadow-[0_12px_32px_rgba(0,0,0,0.5)]"
        >
          <span className="inline-flex h-6 min-w-6 items-center justify-center rounded-full bg-[hsl(var(--primary))]/15 px-2 font-mono text-xs font-semibold text-[hsl(var(--primary))] tabular-nums">
            {selectedHashes.size}
          </span>
          <Button
            size="sm"
            variant="ghost"
            onClick={() => {
              const allVisibleSelected =
                sortedTorrents.length > 0 &&
                sortedTorrents.every((t) => selectedHashes.has(t.hash));
              if (allVisibleSelected) {
                setSelectedHashes(new Set());
              } else {
                setSelectedHashes(new Set(sortedTorrents.map((t) => t.hash)));
              }
            }}
          >
            {sortedTorrents.length > 0 &&
            sortedTorrents.every((t) => selectedHashes.has(t.hash))
              ? "Clear"
              : "Select All"}
          </Button>
          <Button
            size="sm"
            variant="secondary"
            disabled={selectedHashes.size === 0 || bulkBusy}
            onClick={handleBulkResume}
          >
            {bulkBusy ? (
              <Loader2 className="h-3.5 w-3.5 animate-spin" />
            ) : (
              <Play className="h-3.5 w-3.5" />
            )}
            Resume / Start
          </Button>
          <Button
            size="sm"
            variant="outline"
            disabled={selectedHashes.size === 0 || bulkBusy}
            onClick={handleBulkPause}
          >
            <Pause className="h-3.5 w-3.5" />
            Pause
          </Button>
          <Button
            size="sm"
            variant="outline"
            disabled={selectedHashes.size === 0 || bulkBusy}
            onClick={() => void handleRecheck(Array.from(selectedHashes))}
          >
            <RefreshCw className="h-3.5 w-3.5" />
            Recheck
          </Button>
          <Button
            size="sm"
            variant="outline"
            disabled={selectedHashes.size === 0 || bulkBusy}
            onClick={() => {
              const targets = torrents.filter((t) => selectedHashes.has(t.hash));
              if (targets.length === 0) return;
              setLocationTargets(targets);
              setLocationInput(
                targets[0].save_path || targets[0].content_path || "",
              );
              setLocationMoveFiles(true);
            }}
          >
            <FolderInput className="h-3.5 w-3.5" />
            Set Location
          </Button>
          <Button
            size="sm"
            variant="destructive"
            disabled={selectedHashes.size === 0 || bulkBusy}
            onClick={() => {
              setDeleteTarget(null);
              setRemoveFromQbt(true);
              setRemoveFromLibrary(false);
              setDeleteFiles(false);
              setBulkDeleteOpen(true);
            }}
          >
            <Trash2 className="h-3.5 w-3.5" />
            Remove
          </Button>
          <Button
            size="sm"
            variant="ghost"
            onClick={clearSelection}
            aria-label="Exit selection mode"
            title="Done selecting"
          >
            <X className="h-3.5 w-3.5" />
          </Button>
        </div>
    </>
  );
}
