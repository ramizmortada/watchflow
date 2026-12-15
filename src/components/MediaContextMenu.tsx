import { useEffect } from "react";
import {
  Bookmark,
  CheckSquare,
  CircleDashed,
  CloudRain,
  Compass,
  Eye,
  Flame,
  FolderCheck,
  FolderOpen,
  Image as ImageIcon,
  Play,
  RefreshCw,
  RotateCcw,
  Search,
  Sun,
  Trash2,
} from "lucide-react";
import type { MediaItem, Mood } from "@/types";
import { Tooltip } from "@/components/ui/tooltip";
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
  onSetMood: (item: MediaItem, mood: Mood) => void;
  onOpenExplorer: (filePath: string) => void;
  onApplyFolderPoster: (item: MediaItem) => void;
  onResetFolderPoster: (item: MediaItem) => void;
  onToggleSelect: (id: number) => void;
  onRemoveFromLibrary: (item: MediaItem) => void;
}

const STATUS_TABS = [
  {
    id: "to_watch" as const,
    label: "To Watch",
    Icon: Bookmark,
    activeClass: "bg-amber-500/20 text-amber-400",
  },
  {
    id: "rewatch" as const,
    label: "To Rewatch",
    Icon: RotateCcw,
    activeClass: "bg-violet-500/20 text-violet-400",
  },
  {
    id: "watching" as const,
    label: "Watching",
    Icon: Play,
    activeClass: "bg-[hsl(var(--primary))]/20 text-[hsl(var(--primary))]",
  },
  {
    id: "watched" as const,
    label: "Watched",
    Icon: Eye,
    activeClass: "bg-[#4cc38a]/20 text-[#4cc38a]",
  },
  {
    id: "untracked" as const,
    label: "Untracked",
    Icon: CircleDashed,
    activeClass: "bg-[hsl(var(--accent))] text-[hsl(var(--muted-foreground))]",
  },
];

const MOOD_TABS = [
  {
    id: "light" as const,
    label: "Light (Effortless / Playful)",
    Icon: Sun,
    activeClass: "bg-amber-400/20 text-amber-300",
  },
  {
    id: "heavy" as const,
    label: "Heavy (Emotional / Reflective)",
    Icon: CloudRain,
    activeClass: "bg-blue-400/20 text-blue-400",
  },
  {
    id: "intense" as const,
    label: "Intense (Visceral / Adrenaline)",
    Icon: Flame,
    activeClass: "bg-rose-400/20 text-rose-400",
  },
  {
    id: "curious" as const,
    label: "Curious (Mental / Investigative)",
    Icon: Compass,
    activeClass: "bg-teal-400/20 text-teal-400",
  },
  {
    id: "uncategorized" as const,
    label: "Uncategorized",
    Icon: CircleDashed,
    activeClass: "bg-[hsl(var(--accent))] text-[hsl(var(--muted-foreground))]",
  },
];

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
  onSetMood,
  onOpenExplorer,
  onApplyFolderPoster,
  onResetFolderPoster,
  onToggleSelect,
  onRemoveFromLibrary,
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

  const playTarget =
    item.media_type === "tv"
      ? item.next_episode_file_path || item.primary_file_path
      : item.primary_file_path;

  const left = Math.min(x, window.innerWidth - 240);
  const top = Math.min(y, window.innerHeight - 360);

  return (
    <div
      style={{ left, top }}
      onClick={(e) => e.stopPropagation()}
      className="fixed z-50 w-56 overflow-hidden rounded-xl border border-[hsl(var(--border))] bg-[hsl(var(--card))] p-1.5 shadow-[0_12px_32px_rgba(0,0,0,0.5)]"
    >
      <div className="mb-1.5 truncate border-b border-[hsl(var(--border))] px-2 py-1 text-[11px] font-medium text-[hsl(var(--muted-foreground))]">
        {item.title}
      </div>

      {/* Compact Icon-Only Status Tabs */}
      <div className="mb-1.5 grid grid-cols-5 gap-1 rounded-lg border border-[hsl(var(--border))] bg-[hsl(var(--background))] p-1">
        {STATUS_TABS.map(({ id, label, Icon, activeClass }) => {
          const isActive = item.watch_status === id;
          return (
            <Tooltip key={id} content={label} side="top" className="w-full">
              <button
                type="button"
                onClick={() => {
                  onSetStatus(item, id);
                  onClose();
                }}
                className={cn(
                  "flex h-7 w-full items-center justify-center rounded-md transition-colors cursor-pointer",
                  isActive
                    ? activeClass
                    : "text-[hsl(var(--muted-foreground))] hover:bg-[hsl(var(--accent))]/70 hover:text-[hsl(var(--foreground))]",
                )}
              >
                <Icon className="h-3.5 w-3.5" />
              </button>
            </Tooltip>
          );
        })}
      </div>

      {/* Mood quick-bar */}
      <div className="mb-1 flex items-center gap-0.5 border-b border-[hsl(var(--border))] pb-1.5 px-0.5">
        {MOOD_TABS.map(({ id, label, Icon, activeClass }) => {
          const active = item.mood === id;
          return (
            <Tooltip key={id} content={`Mood: ${label}`} side="top" className="flex-1">
              <button
                onClick={() => {
                  onSetMood(item, id);
                  onClose();
                }}
                className={cn(
                  "flex w-full items-center justify-center rounded-md py-1.5 transition-colors cursor-pointer",
                  active
                    ? activeClass
                    : "text-[hsl(var(--muted-foreground))] hover:bg-[hsl(var(--accent))] hover:text-[hsl(var(--foreground))]",
                )}
              >
                <Icon className="h-3.5 w-3.5" />
              </button>
            </Tooltip>
          );
        })}
      </div>

      {playTarget && (
        <button
          onClick={() => {
            onPlay(playTarget);
            onClose();
          }}
          className="flex w-full items-center gap-2.5 rounded-lg px-2.5 py-1.5 text-xs font-medium hover:bg-[hsl(var(--accent))] cursor-pointer"
        >
          <Play className="h-3.5 w-3.5 text-[hsl(var(--primary))]" />
          Play Video
        </button>
      )}

      <button
        onClick={() => {
          onFixMatch(item);
          onClose();
        }}
        className="flex w-full items-center gap-2.5 rounded-lg px-2.5 py-1.5 text-xs font-medium hover:bg-[hsl(var(--accent))] cursor-pointer"
      >
        <Search className="h-3.5 w-3.5 text-[hsl(var(--muted-foreground))]" strokeWidth={1.5} />
        Fix Match
      </button>

      <button
        onClick={() => {
          onChangePoster(item);
          onClose();
        }}
        className="flex w-full items-center gap-2.5 rounded-lg px-2.5 py-1.5 text-xs font-medium hover:bg-[hsl(var(--accent))] cursor-pointer"
      >
        <ImageIcon className="h-3.5 w-3.5 text-purple-400" />
        Change Poster...
      </button>

      <button
        onClick={() => {
          onRematchAuto(item);
          onClose();
        }}
        className="flex w-full items-center gap-2.5 rounded-lg px-2.5 py-1.5 text-xs font-medium hover:bg-[hsl(var(--accent))] cursor-pointer"
      >
        <RefreshCw className="h-3.5 w-3.5" />
        Re-scan & Match
      </button>

      <div className="my-1 border-t border-[hsl(var(--border))]" />

      {playTarget && (
        <button
          onClick={() => {
            onOpenExplorer(playTarget);
            onClose();
          }}
          className="flex w-full items-center gap-2.5 rounded-lg px-2.5 py-1.5 text-xs font-medium hover:bg-[hsl(var(--accent))] cursor-pointer"
        >
          <FolderOpen className="h-3.5 w-3.5" />
          Show in Explorer
        </button>
      )}

      {item.poster_local_path && (
        <button
          onClick={() => {
            onApplyFolderPoster(item);
            onClose();
          }}
          className="flex w-full items-center gap-2.5 rounded-lg px-2.5 py-1.5 text-xs font-medium hover:bg-[hsl(var(--accent))] cursor-pointer"
        >
          <FolderCheck className="h-3.5 w-3.5 text-emerald-400" />
          Apply Folder Poster
        </button>
      )}

      <button
        onClick={() => {
          onResetFolderPoster(item);
          onClose();
        }}
        className="flex w-full items-center gap-2.5 rounded-lg px-2.5 py-1.5 text-xs font-medium hover:bg-[hsl(var(--accent))] cursor-pointer"
      >
        <RotateCcw className="h-3.5 w-3.5" />
        Reset Folder Icon
      </button>

      <button
        onClick={() => {
          onToggleSelect(item.id);
          onClose();
        }}
        className="flex w-full items-center gap-2.5 rounded-lg px-2.5 py-1.5 text-xs font-medium hover:bg-[hsl(var(--accent))] cursor-pointer"
      >
        <CheckSquare className="h-3.5 w-3.5" />
        {selected ? "Deselect" : "Select"}
      </button>

      <div className="my-1 border-t border-[hsl(var(--border))]" />

      <button
        onClick={() => {
          onRemoveFromLibrary(item);
          onClose();
        }}
        className="flex w-full items-center gap-2.5 rounded-lg px-2.5 py-1.5 text-xs font-medium text-red-400 hover:bg-red-500/15 cursor-pointer"
      >
        <Trash2 className="h-3.5 w-3.5" />
        Remove from Library
      </button>
    </div>
  );
}
