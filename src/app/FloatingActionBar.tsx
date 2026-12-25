import type { Dispatch, SetStateAction } from "react";
import {
  Bookmark,
  CheckCheck,
  CheckSquare,
  CircleDashed,
  EyeOff,
  FolderCheck,
  ListPlus,
  Loader2,
  Pause,
  Play,
  Plus,
  RefreshCw,
  RotateCcw,
  Sparkles,
  Square,
  Star,
  Trash,
  Trash2,
  X,
  XCircle,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { Select } from "@/components/ui/select";
import { PlannedPriorityIcon, TierIcon } from "@/components/ui/tier-badge";
import { Tooltip } from "@/components/ui/tooltip";
import { SELECTION_SURFACE_ATTRS } from "@/lib/selectionDismiss";
import { api } from "@/lib/api";
import { isCustomTitle } from "@/lib/titleMetadata";
import { cn } from "@/lib/utils";
import { TIERS, TIER_CONFIG } from "@/lib/tiers";
import type {
  AppSettings,
  ListMediaInput,
  MediaItem,
  Tier,
  TrackStatus,
} from "@/types";
import type { NavTab } from "./appHelpers";
import type { NoticeInput } from "./noticeChannel";
import { POSTER_NOTICE_MS } from "./noticeChannel";

interface FloatingActionBarProps {
  selectionMode: boolean;
  tab: NavTab;
  /** Current page slice for the active library view (Select All scope). */
  pageItems: MediaItem[];
  allItems: MediaItem[];
  selectedIds: Set<number>;
  bulkBusy: boolean;
  selectAll: (ids: number[]) => void;
  deselectAll: () => void;
  scanning: boolean;
  handleRematchItems: (ids: number[]) => Promise<void>;
  applyingPosters: boolean;
  showNotice: (input: NoticeInput) => void;
  handleBulkTrackStatus: (status: TrackStatus | "revisit") => Promise<void>;
  handleBulkPlannedPriority: (
    priority: "up_next" | "high" | "normal" | "remove",
  ) => Promise<void>;
  handleBulkTier: (tier: Tier | "clear") => Promise<void>;
  settings: AppSettings | undefined;
  setAiOpen: Dispatch<SetStateAction<boolean>>;
  setAiMoodTrigger: Dispatch<
    SetStateAction<{ ids: number[]; seq: number } | null>
  >;
  setAddToListTarget: Dispatch<
    SetStateAction<{ items: ListMediaInput[]; titleLabel?: string } | null>
  >;
  handleBulkClearTracking: (ids: number[]) => Promise<void>;
  openRemoveFromLibraryConfirm: (
    targets: { id: number; title: string }[],
  ) => void;
  openDiskDeleteConfirm: (
    targets: { id: number; title: string }[],
  ) => Promise<void>;
  /** Opens the "delete custom title(s)" confirm dialog for a bulk selection. */
  openCustomTitleDeleteConfirm: (
    targets: { id: number; title: string }[],
  ) => void;
  /** Lift the bar above the app's pagination footer when it is visible. */
  raised?: boolean;
  clearSelection: () => void;
}

export function FloatingActionBar({
  selectionMode,
  tab,
  pageItems,
  allItems,
  selectedIds,
  bulkBusy,
  selectAll,
  deselectAll,
  scanning,
  handleRematchItems,
  applyingPosters,
  showNotice,
  handleBulkTrackStatus,
  handleBulkPlannedPriority,
  handleBulkTier,
  settings,
  setAiOpen,
  setAiMoodTrigger,
  setAddToListTarget,
  handleBulkClearTracking,
  openRemoveFromLibraryConfirm,
  openDiskDeleteConfirm,
  openCustomTitleDeleteConfirm,
  raised = false,
  clearSelection,
}: FloatingActionBarProps) {
  return (
    <>
      {selectionMode && (() => {
        const selectAllSource = tab === "library" ? pageItems : allItems;
        // Only custom movies have a "delete the title itself" action; show it
        // when every selected row is a custom movie.
        const selectedCustomTitles = allItems.filter(
          (item) => selectedIds.has(item.id) && isCustomTitle(item),
        );
        const allSelectedAreCustomTitles =
          selectedIds.size > 0 &&
          selectedCustomTitles.length === selectedIds.size;
        const allSourceSelected =
          selectAllSource.length > 0 &&
          selectAllSource.every((item) => selectedIds.has(item.id));
        const selectedLibraryItems = allItems.filter((item) =>
          selectedIds.has(item.id),
        );
        const hasSelectedFiles = selectedLibraryItems.some(
          (item) => item.file_count > 0,
        );
        return (
          <div
            {...SELECTION_SURFACE_ATTRS}
            data-selection-bar
            role="region"
            aria-label="Bulk actions"
            onClick={(e) => e.stopPropagation()}
            className={cn(
              "fixed left-1/2 z-40 flex max-w-[95vw] -translate-x-1/2 flex-nowrap items-center gap-1.5 overflow-visible whitespace-nowrap rounded-2xl border border-[hsl(var(--border))] bg-[hsl(var(--card))] px-2.5 py-1.5 shadow-[0_12px_32px_rgba(0,0,0,0.5)] transition-[bottom] duration-200",
              raised ? "bottom-[3.75rem]" : "bottom-5",
            )}
          >
            <span className="inline-flex h-7 min-w-7 items-center justify-center gap-1 rounded-full bg-[hsl(var(--primary))]/15 px-2 font-mono text-xs font-semibold text-[hsl(var(--primary))] tabular-nums">
              {bulkBusy && <Loader2 className="h-3 w-3 animate-spin" />}
              {selectedIds.size}
            </span>
            <Tooltip content={allSourceSelected ? "Deselect All" : "Select All"} side="top">
              <Button
                size="icon"
                variant="ghost"
                className="h-8 w-8"
                aria-label={allSourceSelected ? "Deselect All" : "Select All"}
                disabled={bulkBusy || selectAllSource.length === 0}
                onClick={() => {
                  if (allSourceSelected) {
                    deselectAll();
                  } else {
                    selectAll(selectAllSource.map((i) => i.id));
                  }
                }}
              >
                {allSourceSelected ? (
                  <Square className="h-3.5 w-3.5" />
                ) : (
                  <CheckSquare className="h-3.5 w-3.5" />
                )}
              </Button>
            </Tooltip>
            <Tooltip content="Re-match metadata" side="top">
              <Button
                size="icon"
                variant="secondary"
                className="h-8 w-8"
                aria-label="Re-match metadata"
                disabled={bulkBusy || selectedIds.size === 0 || scanning}
                onClick={() => handleRematchItems(Array.from(selectedIds))}
              >
                <RefreshCw className="h-3.5 w-3.5" />
              </Button>
            </Tooltip>
            <Tooltip content="Apply Folder Posters" side="top">
              <Button
                size="icon"
                variant="outline"
                className="h-8 w-8"
                aria-label="Apply Folder Posters"
                disabled={
                  bulkBusy ||
                  selectedIds.size === 0 ||
                  applyingPosters
                }
                onClick={async () => {
                  const ids = Array.from(selectedIds);
                  await api.applyFolderPosters(ids);
                }}
              >
                {applyingPosters ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin text-[hsl(var(--primary))]" />
                ) : (
                  <FolderCheck className="h-3.5 w-3.5 text-[hsl(var(--primary))]" strokeWidth={1.5} />
                )}
              </Button>
            </Tooltip>
            <Tooltip content="Reset Folder Posters" side="top">
              <Button
                size="icon"
                variant="outline"
                className="h-8 w-8"
                aria-label="Reset Folder Posters"
                disabled={
                  bulkBusy ||
                  selectedIds.size === 0 ||
                  applyingPosters
                }
                onClick={async () => {
                  const ids = Array.from(selectedIds);
                  const count = await api.resetFolderPosters(ids);
                  showNotice({
                    stage: "done",
                    message: `Reset folder posters for ${count} of ${ids.length} item(s)`,
                    current: count,
                    total: ids.length,
                    dismissMs: POSTER_NOTICE_MS,
                  });
                }}
              >
                <RotateCcw className="h-3.5 w-3.5" />
              </Button>
            </Tooltip>
            <Tooltip content="Set Status" side="top">
              <Select
                size="sm"
                direction="up"
                iconOnly
                disabled={bulkBusy || selectedIds.size === 0}
                value="placeholder"
                icons={{
                  placeholder: <Plus className="h-3.5 w-3.5 text-[hsl(var(--foreground))]" strokeWidth={1.75} />,
                  in_progress: <Play className="h-3.5 w-3.5 fill-sky-400 text-sky-400" strokeWidth={1.75} />,
                  completed: <CheckCheck className="h-3.5 w-3.5 text-[#4cc38a]" strokeWidth={1.75} />,
                  revisit: <RotateCcw className="h-3.5 w-3.5 text-teal-400" strokeWidth={1.75} />,
                  on_hold: <Pause className="h-3.5 w-3.5 text-violet-400" strokeWidth={1.75} />,
                  dropped: <XCircle className="h-3.5 w-3.5 text-rose-400" strokeWidth={1.75} />,
                  none: <CircleDashed className="h-3.5 w-3.5 text-[hsl(var(--muted-foreground))]" strokeWidth={1.75} />,
                }}
                onChange={(e) => {
                  const val = e.target.value;
                  if (val !== "placeholder") {
                    handleBulkTrackStatus(val as TrackStatus | "revisit");
                  }
                }}
              >
                <option value="placeholder">Set Status</option>
                <option value="in_progress">Active</option>
                <option value="completed">Watched / Completed</option>
                <option value="revisit">To Revisit</option>
                <option value="on_hold">On Hold</option>
                <option value="dropped">Dropped</option>
                <option value="none">Clear Status</option>
              </Select>
            </Tooltip>
            <Tooltip content="Add to Planned" side="top">
              <Select
                size="sm"
                direction="up"
                iconOnly
                disabled={bulkBusy || selectedIds.size === 0}
                value="placeholder"
                icons={{
                  placeholder: <Bookmark className="h-3.5 w-3.5 text-amber-400" strokeWidth={1.75} />,
                  up_next: <PlannedPriorityIcon priority="up_next" className="h-3.5 w-3.5 text-amber-400" />,
                  high: <PlannedPriorityIcon priority="high" className="h-3.5 w-3.5 text-amber-400" />,
                  normal: <PlannedPriorityIcon priority="normal" className="h-3.5 w-3.5 text-amber-400" />,
                  remove: <X className="h-3.5 w-3.5 text-rose-400" />,
                }}
                onChange={(e) => {
                  const val = e.target.value;
                  if (val !== "placeholder") {
                    handleBulkPlannedPriority(
                      val as "up_next" | "high" | "normal" | "remove",
                    );
                  }
                }}
              >
                <option value="placeholder">Add to Planned</option>
                <option value="up_next">Up Next</option>
                <option value="high">High Priority</option>
                <option value="normal">Someday</option>
                <option value="remove">Remove from Planned</option>
              </Select>
            </Tooltip>
            <Tooltip content="Set Tier" side="top">
              <Select
                size="sm"
                direction="up"
                iconOnly
                disabled={bulkBusy || selectedIds.size === 0}
                value="placeholder"
                icons={{
                  placeholder: <Star className="h-3.5 w-3.5 text-amber-400" strokeWidth={1.75} />,
                  favorite: <TierIcon tier="favorite" className="h-3.5 w-3.5" />,
                  loved: <TierIcon tier="loved" className="h-3.5 w-3.5" />,
                  liked: <TierIcon tier="liked" className="h-3.5 w-3.5" />,
                  mixed: <TierIcon tier="mixed" className="h-3.5 w-3.5" />,
                  disliked: <TierIcon tier="disliked" className="h-3.5 w-3.5" />,
                  clear: <X className="h-3.5 w-3.5 text-[hsl(var(--muted-foreground))]" />,
                }}
                onChange={(e) => {
                  const val = e.target.value;
                  if (val !== "placeholder") {
                    handleBulkTier(val as Tier | "clear");
                  }
                }}
              >
                <option value="placeholder">Set Tier</option>
                {TIERS.map((tier) => (
                  <option key={tier} value={tier}>
                    {TIER_CONFIG[tier].label}
                  </option>
                ))}
                <option value="clear">Clear Rating</option>
              </Select>
            </Tooltip>
            {Boolean(settings?.show_mood_filter) && (
              <Tooltip content="Categorize selected titles with AI Companion" side="top">
                <Button
                  size="icon"
                  variant="outline"
                  className="h-8 w-8"
                  aria-label="Categorize with AI Moods"
                  disabled={bulkBusy || selectedIds.size === 0}
                  onClick={() => {
                    setAiOpen(true);
                    setAiMoodTrigger({
                      ids: Array.from(selectedIds),
                      seq: Date.now(),
                    });
                  }}
                >
                  <Sparkles className="h-3.5 w-3.5 text-[hsl(var(--primary))]" />
                </Button>
              </Tooltip>
            )}
            <Tooltip content="Add to List" side="top">
              <Button
                size="icon"
                variant="outline"
                className="h-8 w-8"
                aria-label="Add to List"
                disabled={bulkBusy || selectedIds.size === 0}
                onClick={() => {
                  const chosen = allItems
                    .filter((i) => selectedIds.has(i.id))
                    .map((i) => ({ media_item_id: i.id, title: i.title }));
                  if (chosen.length > 0) {
                    setAddToListTarget({ items: chosen });
                  }
                }}
              >
                <ListPlus className="h-3.5 w-3.5 text-sky-400" />
              </Button>
            </Tooltip>
            <Tooltip content="Clear Tracking" side="top">
              <Button
                size="icon"
                variant="outline"
                className="h-8 w-8"
                aria-label="Clear Tracking"
                disabled={bulkBusy || selectedIds.size === 0}
                onClick={() => handleBulkClearTracking(Array.from(selectedIds))}
              >
                <Trash2 className="h-3.5 w-3.5 text-rose-400" />
              </Button>
            </Tooltip>
            {selectedLibraryItems.length > 0 && (
              <Tooltip content="Remove from Library" side="top">
                <Button
                  size="icon"
                  variant="destructive"
                  className="h-8 w-8"
                  aria-label="Remove from Library"
                  disabled={bulkBusy || selectedIds.size === 0}
                  onClick={() =>
                    openRemoveFromLibraryConfirm(
                      selectedLibraryItems.map((item) => ({
                        id: item.id,
                        title: item.title,
                      })),
                    )
                  }
                >
                  <EyeOff className="h-3.5 w-3.5" />
                </Button>
              </Tooltip>
            )}
            {hasSelectedFiles && (
              <Tooltip content="Delete from Disk" side="top">
                <Button
                  size="icon"
                  variant="destructive"
                  className="h-8 w-8"
                  aria-label="Delete from Disk"
                  disabled={bulkBusy || selectedIds.size === 0}
                  onClick={() => {
                    const targets = allItems
                      .filter(
                        (item) =>
                          selectedIds.has(item.id) && item.file_count > 0,
                      )
                      .map((item) => ({ id: item.id, title: item.title }));
                    void openDiskDeleteConfirm(targets);
                  }}
                >
                  <Trash className="h-3.5 w-3.5" />
                </Button>
              </Tooltip>
            )}
            {allSelectedAreCustomTitles && (
              <Tooltip content="Delete Custom Movies" side="top">
                <Button
                  size="icon"
                  variant="destructive"
                  className="h-8 w-8"
                  aria-label="Delete Custom Movies"
                  disabled={bulkBusy || selectedIds.size === 0}
                  onClick={() =>
                    openCustomTitleDeleteConfirm(
                      selectedCustomTitles.map((item) => ({
                        id: item.id,
                        title: item.title,
                      })),
                    )
                  }
                >
                  <Trash2 className="h-3.5 w-3.5" />
                </Button>
              </Tooltip>
            )}
            <Tooltip content="Exit Selection" side="top">
              <Button
                size="icon"
                variant="ghost"
                className="h-8 w-8"
                aria-label="Exit Selection"
                disabled={bulkBusy}
                onClick={clearSelection}
              >
                <X className="h-3.5 w-3.5" />
              </Button>
            </Tooltip>
          </div>
        );
      })()}
    </>
  );
}
