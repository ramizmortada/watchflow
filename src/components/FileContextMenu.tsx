import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { FolderOpen, Play, Unlink } from "lucide-react";
import { Tooltip } from "@/components/ui/tooltip";

interface FileContextMenuProps {
  x: number;
  y: number;
  fileName: string;
  onClose: () => void;
  onPlay: () => void;
  onShowInExplorer: () => void;
  onUnlink: () => void;
}

/** Right-click menu for a local file card on the title page. */
export function FileContextMenu({
  x,
  y,
  fileName,
  onClose,
  onPlay,
  onShowInExplorer,
  onUnlink,
}: FileContextMenuProps) {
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
  }, [x, y]);

  return (
    <div
      ref={menuRef}
      style={{ left: pos.left, top: pos.top }}
      onClick={(e) => e.stopPropagation()}
      className="fixed z-50 w-60 max-h-[calc(100vh-24px)] overflow-y-auto rounded-xl border border-[hsl(var(--border))] bg-[hsl(var(--card))] p-2 shadow-[0_18px_48px_rgba(0,0,0,0.65)]"
    >
      <Tooltip content={fileName} side="right" className="mb-1.5 flex w-full" multiline>
        <div className="truncate px-2 text-[10px] font-medium text-zinc-500">
          {fileName}
        </div>
      </Tooltip>
      <div className="space-y-0.5">
        <button
          type="button"
          onClick={() => {
            onPlay();
            onClose();
          }}
          className="flex w-full items-center gap-2.5 rounded-lg px-2 py-1.5 text-xs font-medium text-zinc-100 hover:bg-white/[0.06] cursor-pointer"
        >
          <Play className="h-3.5 w-3.5 text-sky-400" strokeWidth={1.75} />
          <span>Play Video</span>
        </button>
        <button
          type="button"
          onClick={() => {
            onShowInExplorer();
            onClose();
          }}
          className="flex w-full items-center gap-2.5 rounded-lg px-2 py-1.5 text-xs font-medium text-zinc-200 hover:bg-white/[0.06] cursor-pointer"
        >
          <FolderOpen className="h-3.5 w-3.5 text-zinc-400" strokeWidth={1.75} />
          <span>Show in Explorer</span>
        </button>

        <div className="my-1.5 border-t border-white/10" />

        <button
          type="button"
          onClick={() => {
            onUnlink();
            onClose();
          }}
          className="flex w-full items-center gap-2.5 rounded-lg px-2 py-1.5 text-xs font-medium text-rose-300 hover:bg-rose-500/10 cursor-pointer"
        >
          <Unlink className="h-3.5 w-3.5 text-rose-400" strokeWidth={1.75} />
          <span className="flex-1 text-left">Unlink from this title</span>
        </button>
      </div>
    </div>
  );
}
