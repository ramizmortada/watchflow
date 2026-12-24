import { FolderInput, Loader2, Pause, Play, RefreshCw, Trash2 } from "lucide-react";

import { Button } from "@/components/ui/button";
import { BulkActionBar } from "@/components/ui/bulk-action-bar";
import { Tooltip } from "@/components/ui/tooltip";

export interface DownloadsSelectionBarActions {
  /** Exits selection mode and clears the selection. */
  clearSelection: () => void;
  /** Clears the selection but stays in selection mode. */
  deselectAll: () => void;
  selectAll: () => void;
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
  canSelectAll?: boolean;
  actions: DownloadsSelectionBarActions;
}

export default function DownloadsSelectionBar(props: DownloadsSelectionBarProps) {
  const {
    bulkBusy,
    selectedHashes,
    allVisibleSelected,
    canSelectAll = true,
    actions,
  } = props;
  const count = selectedHashes.size;
  const disabled = count === 0 || bulkBusy;

  return (
    <BulkActionBar
      count={count}
      allSelected={allVisibleSelected}
      canSelectAll={canSelectAll}
      onSelectAll={actions.selectAll}
      onClearSelection={actions.deselectAll}
      onExit={actions.clearSelection}
      busy={bulkBusy}
    >
      <Tooltip content="Resume / Start" side="top">
        <Button
          type="button"
          size="icon"
          variant="secondary"
          className="h-8 w-8"
          aria-label="Resume / Start downloads"
          disabled={disabled}
          onClick={() => void actions.bulkResume()}
        >
          {bulkBusy ? (
            <Loader2 className="h-3.5 w-3.5 animate-spin" />
          ) : (
            <Play className="h-3.5 w-3.5" />
          )}
        </Button>
      </Tooltip>
      <Tooltip content="Pause" side="top">
        <Button
          type="button"
          size="icon"
          variant="outline"
          className="h-8 w-8"
          aria-label="Pause downloads"
          disabled={disabled}
          onClick={() => void actions.bulkPause()}
        >
          <Pause className="h-3.5 w-3.5" />
        </Button>
      </Tooltip>
      <Tooltip content="Recheck" side="top">
        <Button
          type="button"
          size="icon"
          variant="outline"
          className="h-8 w-8"
          aria-label="Recheck downloads"
          disabled={disabled}
          onClick={() => void actions.recheck(Array.from(selectedHashes))}
        >
          <RefreshCw className="h-3.5 w-3.5" />
        </Button>
      </Tooltip>
      <Tooltip content="Set Location" side="top">
        <Button
          type="button"
          size="icon"
          variant="outline"
          className="h-8 w-8"
          aria-label="Set download location"
          disabled={disabled}
          onClick={actions.relocate}
        >
          <FolderInput className="h-3.5 w-3.5" />
        </Button>
      </Tooltip>
      <Tooltip content="Remove" side="top">
        <Button
          type="button"
          size="icon"
          variant="destructive"
          className="h-8 w-8"
          aria-label="Remove downloads"
          disabled={disabled}
          onClick={actions.remove}
        >
          <Trash2 className="h-3.5 w-3.5" />
        </Button>
      </Tooltip>
    </BulkActionBar>
  );
}
