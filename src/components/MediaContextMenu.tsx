import { useEffect, useLayoutEffect, useRef, useState } from "react";
import {
  Bell,
  BellOff,
  CheckCheck,
  CheckSquare,
  ExternalLink,
  EyeOff,
  FolderCheck,
  FolderOpen,
  Image as ImageIcon,
  ListPlus,
  PenSquare,
  Play,
  RefreshCw,
  RotateCcw,
  Search,
  Trash,
  Trash2,
  User,
  XCircle,
} from "lucide-react";
import type { MediaItem, Mood, PlannedPriority, Tier, TrackStatus } from "@/types";
import { getStatusLabel, PLANNED_PRIORITY_CONFIG, PLANNED_PRIORITY_ORDER } from "@/lib/mediaStatus";
import { libraryPlayTarget } from "@/lib/playback";
import { PlannedPriorityIcon, TierIcon } from "@/components/ui/tier-badge";
import { TIERS, TIER_CONFIG } from "@/lib/tiers";
import { cn } from "@/lib/utils";

interface MediaContextMenuProps {
  x: number;
  y: number;
  item: MediaItem;
  selected: boolean;
  onClose: () => void;
  onPlay: (filePath: string) => void;
  onFixMatch: (item: MediaItem) => void;
  onChangePoster: (item: MediaItem) => void;
  onRematchAuto: (item: MediaItem) => void;
  onSetStatus: (
    item: MediaItem,
    status: MediaItem["watch_status"],
  ) => void;
  onSetTrackStatus?: (item: MediaItem, status: TrackStatus) => void;
  onToggleWantToWatch?: (item: MediaItem) => void;
  onSetPlannedPriority?: (item: MediaItem, priority: PlannedPriority | null) => void;
  onSetTier?: (item: MediaItem, tier: Tier | null) => void;
  onToggleFavorite?: (item: MediaItem) => void;
  onClearTracking?: (item: MediaItem) => void;
  onLogEntry?: (item: MediaItem) => void;
  onAddToList?: (item: MediaItem) => void;
  onRemoveFromList?: (item: MediaItem) => void;
  showMoodFilter?: boolean;
  onSetMood: (item: MediaItem, mood: Mood) => void;
  onOpenExplorer: (filePath: string) => void;
  onApplyFolderPoster: (item: MediaItem) => void;
  onResetFolderPoster: (item: MediaItem) => void;
  onToggleSelect: (id: number) => void;
  onRemoveFromLibrary: (item: MediaItem) => void;
  onDeleteFromDisk?: (item: MediaItem) => void;
  onOpenDetail?: (item: MediaItem) => void;
  onOpenDirector?: (director: string) => void;
  inWishlist?: boolean;
  onToggleWishlist?: () => void;
}

export function MediaContextMenu({
  x,
  y,
  item,
  selected,
  onClose,
  onPlay,
  onFixMatch,
  onChangePoster,
  onRematchAuto,
  onSetStatus,
  onSetTrackStatus,
  onToggleWantToWatch,
  onSetPlannedPriority,
  onSetTier,
  onClearTracking,
  onLogEntry,
  onAddToList,
  onRemoveFromList,
  onOpenExplorer,
  onApplyFolderPoster,
  onResetFolderPoster,
  onToggleSelect,
  onRemoveFromLibrary,
  onDeleteFromDisk,
  onOpenDetail,
  onOpenDirector,
  inWishlist,
  onToggleWishlist,
}: MediaContextMenuProps) {
  useEffect(() => {
    const close = () => onClose();
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("click", close);
    window.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener("click", close);
      window.removeEventListener("keydown", onKey);
    };
  }, [onClose]);

  const menuRef = useRef<HTMLDivElement>(null);
  const [pos, setPos] = useState<{ left: number; top: number }>({
    left: x,
    top: y,
  });

  useLayoutEffect(() => {
    const el = menuRef.current;
    if (!el) return;
    const rect = el.getBoundingClientRect();
    const margin = 12;
    const maxW = window.innerWidth - margin;
    const maxH = window.innerHeight - margin;
    let nextLeft = x;
    let nextTop = y;
    if (nextLeft + rect.width > maxW) {
      nextLeft = Math.max(margin, maxW - rect.width);
    }
    if (nextTop + rect.height > maxH) {
      nextTop = y - rect.height;
      if (nextTop < margin) {
        nextTop = Math.max(margin, maxH - rect.height);
      }
    }
    setPos({ left: Math.max(margin, nextLeft), top: Math.max(margin, nextTop) });
  }, [x, y, item.want_to_watch]);

  const playTarget = libraryPlayTarget(item);

  const currentStatus = item.track_status ?? "none";
  const isLibraryItem = item.id > 0;
  const hasTrackingState =
    isLibraryItem &&
    (currentStatus !== "none" ||
      Boolean(item.want_to_watch) ||
      Boolean(item.tier) ||
      Boolean(item.is_favorite) ||
      Boolean(item.planned_priority));
  const canDeleteFromDisk =
    isLibraryItem &&
    Boolean(onDeleteFromDisk) &&
    (Boolean(playTarget) || item.file_count > 0);
  const primaryDirector = item.director
    ? item.director
        .split(",")
        .map((d) => d.trim())
        .filter(Boolean)[0] ?? null
    : null;

  function applyTrackStatus(next: TrackStatus) {
    if (onSetTrackStatus) {
      onSetTrackStatus(item, currentStatus === next ? "none" : next);
    } else {
      const legacy =
        next === "in_progress"
          ? "watching"
          : next === "completed"
            ? "watched"
            : "untracked";
      onSetStatus(item, legacy);
    }
    onClose();
  }

  return (
    <div
      ref={menuRef}
      style={{ left: pos.left, top: pos.top }}
      onClick={(e) => e.stopPropagation()}
      className="fixed z-50 w-64 max-h-[calc(100vh-24px)] overflow-y-auto rounded-xl border border-[hsl(var(--border))] bg-[hsl(var(--card))] p-2 shadow-[0_18px_48px_rgba(0,0,0,0.65)]"
    >
      {/* Section 1: LIBRARY STATUS */}
      <div className="mb-2">
        <div className="mb-1 px-0.5 text-[10px] font-semibold uppercase tracking-wider text-zinc-400">
          Library Status
        </div>
        <div className="grid grid-cols-3 gap-0.5 rounded-lg bg-black/45 p-0.5">
          {(
            [
              {
                id: "in_progress" as const,
                label: "Active",
                Icon: Play,
                activeClass: "bg-sky-500/20 text-sky-300",
                fillActive: true,
              },
              {
                id: "completed" as const,
                label: getStatusLabel("completed", item.media_type),
                Icon: CheckCheck,
                activeClass: "bg-emerald-500/20 text-emerald-300",
                fillActive: false,
              },
              {
                id: "dropped" as const,
                label: "Drop",
                Icon: XCircle,
                activeClass: "bg-rose-500/20 text-rose-300",
                fillActive: false,
              },
            ] as const
          ).map(({ id, label, Icon, activeClass, fillActive }) => {
            const active = currentStatus === id;
            return (
              <button
                key={id}
                type="button"
                onClick={() => applyTrackStatus(id)}
                className={cn(
                  "flex flex-col items-center justify-center gap-0.5 rounded-md py-1.5 text-[10px] font-medium transition-colors cursor-pointer",
                  active
                    ? activeClass
                    : "text-zinc-300 hover:bg-white/[0.06] hover:text-white",
                )}
              >
                <Icon
                  className={cn(
                    "h-3.5 w-3.5",
                    active && fillActive && "fill-current",
                    !active && fillActive && "fill-zinc-300/80",
                  )}
                  strokeWidth={1.75}
                />
                <span>{label}</span>
              </button>
            );
          })}
        </div>
      </div>

      {/* Section 2: WANT TO WATCH */}
      {(onSetPlannedPriority || onToggleWantToWatch) && (
        <div className="mb-2">
          <div className="mb-1 flex items-center justify-between px-0.5">
            <span className="text-[10px] font-semibold uppercase tracking-wider text-zinc-400">
              Want to Watch
            </span>
            {item.want_to_watch && onToggleWantToWatch && (
              <button
                type="button"
                onClick={() => {
                  onToggleWantToWatch(item);
                  onClose();
                }}
                className="text-[10px] font-medium text-rose-400 hover:text-rose-300 cursor-pointer"
              >
                Remove
              </button>
            )}
          </div>
          <div className="grid grid-cols-3 gap-0.5 rounded-lg bg-black/45 p-0.5">
            {PLANNED_PRIORITY_ORDER.map((prio) => {
              const cfg = PLANNED_PRIORITY_CONFIG[prio];
              const active =
                item.want_to_watch &&
                (item.planned_priority === prio ||
                  (!item.planned_priority && prio === "normal"));
              return (
                <button
                  key={prio}
                  type="button"
                  onClick={() => {
                    if (onSetPlannedPriority) {
                      onSetPlannedPriority(item, active ? null : prio);
                    } else if (onToggleWantToWatch) {
                      onToggleWantToWatch(item);
                    }
                    onClose();
                  }}
                  className={cn(
                    "inline-flex items-center justify-center gap-1 rounded-md px-1 py-1.5 text-[10px] font-medium transition-colors cursor-pointer",
                    active
                      ? "bg-amber-500/20 text-amber-300"
                      : "text-zinc-300 hover:bg-white/[0.06] hover:text-white",
                  )}
                >
                  <PlannedPriorityIcon
                    priority={prio}
                    filled={active && prio === "normal"}
                    className="h-3 w-3 shrink-0"
                  />
                  <span className="truncate">{cfg.shortLabel}</span>
                </button>
              );
            })}
          </div>
        </div>
      )}

      {/* Section 3: RATING TIER */}
      {onSetTier && (
        <div className="mb-1.5">
          <div className="mb-1 px-0.5 text-[10px] font-semibold uppercase tracking-wider text-zinc-400">
            Rating Tier
          </div>
          <div className="grid grid-cols-5 gap-0.5 rounded-lg bg-black/45 p-0.5">
            {TIERS.map((tierKey) => {
              const cfg = TIER_CONFIG[tierKey];
              const active = item.tier === tierKey;
              return (
                <button
                  key={tierKey}
                  type="button"
                  title={`${cfg.label} — ${cfg.description}`}
                  onClick={() => {
                    onSetTier(item, active ? null : tierKey);
                    onClose();
                  }}
                  className={cn(
                    "flex h-7 items-center justify-center rounded-md transition-colors cursor-pointer",
                    active ? cfg.badgeClasses : "hover:bg-white/[0.08]",
                  )}
                >
                  <TierIcon tier={tierKey} className="h-3.5 w-3.5" />
                </button>
              );
            })}
          </div>
        </div>
      )}

      <div className="my-1.5 border-t border-white/10" />

      {/* Action Rows */}
      <div className="space-y-0.5">
        {onOpenDetail && (
          <button
            type="button"
            onClick={() => {
              onOpenDetail(item);
              onClose();
            }}
            className="flex w-full items-center gap-2.5 rounded-lg px-2 py-1.5 text-xs font-medium text-zinc-100 hover:bg-white/[0.06] cursor-pointer"
          >
            <ExternalLink className="h-3.5 w-3.5 text-[hsl(var(--primary))]" strokeWidth={1.75} />
            <span>Open Details</span>
          </button>
        )}

        {playTarget && (
          <button
            type="button"
            onClick={() => {
              onPlay(playTarget);
              onClose();
            }}
            className="flex w-full items-center gap-2.5 rounded-lg px-2 py-1.5 text-xs font-medium text-zinc-100 hover:bg-white/[0.06] cursor-pointer"
          >
            <Play className="h-3.5 w-3.5 text-sky-400" strokeWidth={1.75} />
            <span>Play Video</span>
          </button>
        )}

        {onLogEntry && (
          <button
            type="button"
            onClick={() => {
              onLogEntry(item);
              onClose();
            }}
            className="flex w-full items-center gap-2.5 rounded-lg px-2 py-1.5 text-xs font-medium text-emerald-300 hover:bg-white/[0.06] cursor-pointer"
          >
            <PenSquare className="h-3.5 w-3.5 text-emerald-400" strokeWidth={1.75} />
            <span>Log or Review...</span>
          </button>
        )}

        {onAddToList && (
          <button
            type="button"
            onClick={() => {
              onAddToList(item);
              onClose();
            }}
            className="flex w-full items-center gap-2.5 rounded-lg px-2 py-1.5 text-xs font-medium hover:bg-white/[0.06] cursor-pointer"
          >
            <ListPlus className="h-3.5 w-3.5 text-sky-400" strokeWidth={1.75} />
            <span>Add to List...</span>
          </button>
        )}

        {onRemoveFromList && (
          <button
            type="button"
            onClick={() => {
              onRemoveFromList(item);
              onClose();
            }}
            className="flex w-full items-center gap-2.5 rounded-lg px-2 py-1.5 text-xs font-medium text-rose-300 hover:bg-rose-500/10 cursor-pointer"
          >
            <Trash2 className="h-3.5 w-3.5 text-rose-400" strokeWidth={1.75} />
            <span>Remove from List</span>
          </button>
        )}

        {onToggleWishlist && (
          <button
            type="button"
            onClick={() => {
              onToggleWishlist();
              onClose();
            }}
            className="flex w-full items-center gap-2.5 rounded-lg px-2 py-1.5 text-xs font-medium text-sky-300 hover:bg-white/[0.06] cursor-pointer"
          >
            {inWishlist ? (
              <BellOff className="h-3.5 w-3.5 text-zinc-400" strokeWidth={1.75} />
            ) : (
              <Bell className="h-3.5 w-3.5 text-sky-400" strokeWidth={1.75} />
            )}
            <span>{inWishlist ? "Stop Notifying" : "Notify Me"}</span>
          </button>
        )}

        {primaryDirector && onOpenDirector && (
          <button
            type="button"
            onClick={() => {
              onOpenDirector(primaryDirector);
              onClose();
            }}
            className="flex w-full items-center gap-2.5 rounded-lg px-2 py-1.5 text-xs font-medium text-zinc-200 hover:bg-white/[0.06] cursor-pointer"
          >
            <User className="h-3.5 w-3.5 text-zinc-400" strokeWidth={1.75} />
            <span className="truncate">View {primaryDirector}</span>
          </button>
        )}

        {isLibraryItem && (
          <>
            <button
              type="button"
              onClick={() => {
                onChangePoster(item);
                onClose();
              }}
              className="flex w-full items-center gap-2.5 rounded-lg px-2 py-1.5 text-xs font-medium text-amber-300 hover:bg-white/[0.06] cursor-pointer"
            >
              <ImageIcon className="h-3.5 w-3.5 text-amber-400" strokeWidth={1.75} />
              <span>Change Poster</span>
            </button>

            <button
              type="button"
              onClick={() => {
                onFixMatch(item);
                onClose();
              }}
              className="flex w-full items-center gap-2.5 rounded-lg px-2 py-1.5 text-xs font-medium text-zinc-200 hover:bg-white/[0.06] cursor-pointer"
            >
              <Search className="h-3.5 w-3.5 text-zinc-400" strokeWidth={1.75} />
              <span>Fix Match</span>
            </button>

            <button
              type="button"
              onClick={() => {
                onRematchAuto(item);
                onClose();
              }}
              className="flex w-full items-center gap-2.5 rounded-lg px-2 py-1.5 text-xs font-medium text-zinc-200 hover:bg-white/[0.06] cursor-pointer"
            >
              <RefreshCw className="h-3.5 w-3.5 text-zinc-400" strokeWidth={1.75} />
              <span>Re-scan & Match</span>
            </button>
          </>
        )}
      </div>

      {/* Local File & Selection Actions */}
      {isLibraryItem && (
        <>
          <div className="my-1.5 border-t border-white/10" />
          <div className="space-y-0.5">
            {playTarget && (
              <button
                type="button"
                onClick={() => {
                  onOpenExplorer(playTarget);
                  onClose();
                }}
                className="flex w-full items-center gap-2.5 rounded-lg px-2 py-1.5 text-xs font-medium text-zinc-200 hover:bg-white/[0.06] cursor-pointer"
              >
                <FolderOpen className="h-3.5 w-3.5 text-zinc-400" strokeWidth={1.75} />
                <span>Show in Explorer</span>
              </button>
            )}

            {item.poster_local_path && playTarget && (
              <button
                type="button"
                onClick={() => {
                  onApplyFolderPoster(item);
                  onClose();
                }}
                className="flex w-full items-center gap-2.5 rounded-lg px-2 py-1.5 text-xs font-medium text-zinc-200 hover:bg-white/[0.06] cursor-pointer"
              >
                <FolderCheck className="h-3.5 w-3.5 text-emerald-400" strokeWidth={1.75} />
                <span>Apply Folder Poster</span>
              </button>
            )}

            {playTarget && (
              <button
                type="button"
                onClick={() => {
                  onResetFolderPoster(item);
                  onClose();
                }}
                className="flex w-full items-center gap-2.5 rounded-lg px-2 py-1.5 text-xs font-medium text-zinc-200 hover:bg-white/[0.06] cursor-pointer"
              >
                <RotateCcw className="h-3.5 w-3.5 text-zinc-400" strokeWidth={1.75} />
                <span>Reset Folder Icon</span>
              </button>
            )}

            <button
              type="button"
              onClick={() => {
                onToggleSelect(item.id);
                onClose();
              }}
              className="flex w-full items-center gap-2.5 rounded-lg px-2 py-1.5 text-xs font-medium text-zinc-200 hover:bg-white/[0.06] cursor-pointer"
            >
              <CheckSquare className="h-3.5 w-3.5 text-zinc-400" strokeWidth={1.75} />
              <span>{selected ? "Deselect" : "Select"}</span>
            </button>
          </div>
        </>
      )}

      {/* Danger Zone: Separated Tracking vs. Local File Actions */}
      {(hasTrackingState && onClearTracking) ||
      (isLibraryItem && playTarget) ||
      canDeleteFromDisk ? (
        <>
          <div className="my-1.5 border-t border-white/10" />
          <div className="space-y-0.5">
            {hasTrackingState && onClearTracking && (
              <button
                type="button"
                onClick={() => {
                  onClearTracking(item);
                  onClose();
                }}
                className="flex w-full items-center gap-2.5 rounded-lg px-2 py-1.5 text-xs font-medium text-rose-400 hover:bg-rose-500/15 cursor-pointer"
              >
                <Trash2 className="h-3.5 w-3.5" strokeWidth={1.75} />
                <span>Clear Tracking</span>
              </button>
            )}
            {isLibraryItem && playTarget && (
              <button
                type="button"
                onClick={() => {
                  onRemoveFromLibrary(item);
                  onClose();
                }}
                className="flex w-full items-center gap-2.5 rounded-lg px-2 py-1.5 text-xs font-medium text-zinc-400 hover:bg-white/[0.06] hover:text-zinc-200 cursor-pointer"
              >
                <EyeOff className="h-3.5 w-3.5" strokeWidth={1.75} />
                <span>Hide from Library (Keep Files)</span>
              </button>
            )}
            {canDeleteFromDisk && onDeleteFromDisk && (
              <button
                type="button"
                onClick={() => {
                  onDeleteFromDisk(item);
                  onClose();
                }}
                className="flex w-full items-center gap-2.5 rounded-lg px-2 py-1.5 text-xs font-medium text-red-400 hover:bg-red-500/15 cursor-pointer"
              >
                <Trash className="h-3.5 w-3.5" strokeWidth={1.75} />
                <span>Delete from Disk</span>
              </button>
            )}
          </div>
        </>
      ) : null}
    </div>
  );
}
