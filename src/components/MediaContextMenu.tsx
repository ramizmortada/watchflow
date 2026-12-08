import { useEffect } from "react";
import {
  Bookmark,
  Check,
  CheckSquare,
  Eye,
  FolderCheck,
  FolderOpen,
  Image as ImageIcon,
  Play,
  RefreshCw,
  RotateCcw,
  Search,
  Trash2,
} from "lucide-react";
import type { MediaItem } from "@/types";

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
    status: "unwatched" | "plan_to_watch" | "watching" | "watched" | "rewatch",
  ) => void;
  onOpenExplorer: (filePath: string) => void;
  onApplyFolderPoster: (item: MediaItem) => void;
  onResetFolderPoster: (item: MediaItem) => void;
  onToggleSelect: (id: number) => void;
  onRemoveFromLibrary: (item: MediaItem) => void;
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

  // Clamp menu inside viewport
  const left = Math.min(x, window.innerWidth - 230);
  const top = Math.min(y, window.innerHeight - 300);

  return (
    <div
      style={{ left, top }}
      onClick={(e) => e.stopPropagation()}
      className="fixed z-50 w-56 overflow-hidden rounded-xl border border-[hsl(var(--border))] bg-[hsl(var(--card))]/95 p-1.5 shadow-2xl backdrop-blur-md"
    >
      <div className="px-2.5 py-1.5 text-[11px] font-semibold text-[hsl(var(--muted-foreground))] truncate border-b border-[hsl(var(--border))] mb-1">
        {item.title}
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
          Play in PotPlayer
        </button>
      )}

      <button
        onClick={() => {
          onFixMatch(item);
          onClose();
        }}
        className="flex w-full items-center gap-2.5 rounded-lg px-2.5 py-1.5 text-xs font-medium hover:bg-[hsl(var(--accent))] cursor-pointer"
      >
        <Search className="h-3.5 w-3.5 text-sky-400" />
        Fix Match (Search TMDB)...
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
        Re-scan & Auto-Match
      </button>

      <button
        onClick={() => {
          onSetStatus(
            item,
            item.watch_status === "plan_to_watch" ? "unwatched" : "plan_to_watch",
          );
          onClose();
        }}
        className="flex w-full items-center gap-2.5 rounded-lg px-2.5 py-1.5 text-xs font-medium hover:bg-[hsl(var(--accent))] cursor-pointer"
      >
        <Bookmark className="h-3.5 w-3.5 text-amber-400" />
        {item.watch_status === "plan_to_watch"
          ? "Remove from Up Next"
          : "Add to Up Next"}
      </button>

      <button
        onClick={() => {
          onSetStatus(
            item,
            item.watch_status === "watching" ? "unwatched" : "watching",
          );
          onClose();
        }}
        className="flex w-full items-center gap-2.5 rounded-lg px-2.5 py-1.5 text-xs font-medium hover:bg-[hsl(var(--accent))] cursor-pointer"
      >
        <Eye className="h-3.5 w-3.5 text-sky-400" />
        {item.watch_status === "watching"
          ? "Unmark Watching"
          : "Mark Watching"}
      </button>

      <button
        onClick={() => {
          onSetStatus(
            item,
            item.watch_status === "watched" ? "unwatched" : "watched",
          );
          onClose();
        }}
        className="flex w-full items-center gap-2.5 rounded-lg px-2.5 py-1.5 text-xs font-medium hover:bg-[hsl(var(--accent))] cursor-pointer"
      >
        <Check className="h-3.5 w-3.5 text-emerald-400" />
        {item.watch_status === "watched" ? "Mark Unwatched" : "Mark Watched"}
      </button>

      <button
        onClick={() => {
          onSetStatus(
            item,
            item.watch_status === "rewatch" ? "watched" : "rewatch",
          );
          onClose();
        }}
        className="flex w-full items-center gap-2.5 rounded-lg px-2.5 py-1.5 text-xs font-medium hover:bg-[hsl(var(--accent))] cursor-pointer"
      >
        <RotateCcw className="h-3.5 w-3.5 text-sky-400" />
        {item.watch_status === "rewatch"
          ? "Remove from Rewatch"
          : "Add to Rewatch"}
      </button>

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
          Apply Poster to Folder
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
