import { FolderInput, Loader2, Pause, Play, RefreshCw, Trash2, X } from "lucide-react";

import { Button } from "@/components/ui/button";
import { DOWNLOAD_SELECTION_SURFACE_ATTRS } from "./downloadsOverlay";

export interface DownloadsSelectionBarActions {
  clearSelection: () => void;
  toggleSelectAll: () => void;
  bulkResume: () => Promise<void>;
  bulkPause: () => Promise<void>;
  recheck: (hashes: string[]) => Promise<void>;
  relocate: () => void;
  remove: () => void;
}

export interface DownloadsSelectionBarProps {
  bulkBusy: boolean;
  selectedHashes: Set<string>;
  allVisibleSelected: boolean;
  actions: DownloadsSelectionBarActions;
}

export default function DownloadsSelectionBar(props: DownloadsSelectionBarProps) {
  const { bulkBusy, selectedHashes, allVisibleSelected, actions } = props;

  return (
    <>
        <div
          {...DOWNLOAD_SELECTION_SURFACE_ATTRS}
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
            onClick={actions.toggleSelectAll}
          >
            {allVisibleSelected ? "Clear" : "Select All"}
          </Button>
          <Button
            size="sm"
            variant="secondary"
            disabled={selectedHashes.size === 0 || bulkBusy}
            onClick={actions.bulkResume}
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
            onClick={actions.bulkPause}
          >
            <Pause className="h-3.5 w-3.5" />
            Pause
          </Button>
          <Button
            size="sm"
            variant="outline"
            disabled={selectedHashes.size === 0 || bulkBusy}
            onClick={() => void actions.recheck(Array.from(selectedHashes))}
          >
            <RefreshCw className="h-3.5 w-3.5" />
            Recheck
          </Button>
          <Button
            size="sm"
            variant="outline"
            disabled={selectedHashes.size === 0 || bulkBusy}
            onClick={actions.relocate}
          >
            <FolderInput className="h-3.5 w-3.5" />
            Set Location
          </Button>
          <Button
            size="sm"
            variant="destructive"
            disabled={selectedHashes.size === 0 || bulkBusy}
            onClick={actions.remove}
          >
            <Trash2 className="h-3.5 w-3.5" />
            Remove
          </Button>
          <Button
            size="sm"
            variant="ghost"
            onClick={actions.clearSelection}
            aria-label="Exit selection mode"
            title="Done selecting"
          >
            <X className="h-3.5 w-3.5" />
          </Button>
        </div>
    </>
  );
}
