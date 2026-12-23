import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { FolderOpen, Play, Trash2 } from "lucide-react";

/**
 * Right-click menu for a screenshot card / preview (D7/D8). Replaces the
 * browser menu with "Open in location" (reveal the PNG in Explorer), "Open in
 * player at <time>" when the video and timestamp are known, and "Delete" for
 * the screenshot (or every selected screenshot when multi-selecting).
 */
export function ScreenshotContextMenu({
  x,
  y,
  onPlayAt,
  playAtLabel,
  onOpenLocation,
  onDelete,
  deleteLabel,
  onClose,
}: {
  x: number;
  y: number;
  onPlayAt?: (() => void) | null;
  playAtLabel?: string | null;
  onOpenLocation: () => void;
  onDelete?: (() => void) | null;
  deleteLabel?: string | null;
  onClose: () => void;
}) {
  const menuRef = useRef<HTMLDivElement>(null);
  const [pos, setPos] = useState({ left: x, top: y });

  useLayoutEffect(() => {
    const el = menuRef.current;
    if (!el) return;
    const rect = el.getBoundingClientRect();
    const margin = 12;
    const maxW = window.innerWidth - margin;
    const maxH = window.innerHeight - margin;
    let left = x;
    let top = y;
    if (left + rect.width > maxW) left = Math.max(margin, maxW - rect.width);
    if (top + rect.height > maxH) top = Math.max(margin, maxH - rect.height);
    setPos({ left, top });
  }, [x, y]);

  const closeRef = useRef(onClose);
  closeRef.current = onClose;
  useEffect(() => {
    const close = () => closeRef.current();
    window.addEventListener("click", close);
    window.addEventListener("contextmenu", close);
    window.addEventListener("blur", close);
    window.addEventListener("resize", close);
    window.addEventListener("scroll", close, true);
    return () => {
      window.removeEventListener("click", close);
      window.removeEventListener("contextmenu", close);
      window.removeEventListener("blur", close);
      window.removeEventListener("resize", close);
      window.removeEventListener("scroll", close, true);
    };
  }, []);

  return (
    <div
      ref={menuRef}
      style={{ left: pos.left, top: pos.top }}
      onClick={(event) => event.stopPropagation()}
      onContextMenu={(event) => event.preventDefault()}
      className="fixed z-[120] min-w-[11rem] rounded-xl border border-[hsl(var(--border))] bg-[hsl(var(--card))] p-1.5 shadow-[0_18px_48px_rgba(0,0,0,0.65)]"
    >
      {onPlayAt && playAtLabel && (
        <>
          <button
            type="button"
            onClick={() => {
              onPlayAt();
              onClose();
            }}
            className="flex w-full cursor-pointer items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-xs font-medium text-[hsl(var(--foreground))] transition-colors hover:bg-white/[0.06] focus-visible:outline-none"
          >
            <Play className="h-3.5 w-3.5 text-[hsl(var(--muted-foreground))]" strokeWidth={1.75} />
            {playAtLabel}
          </button>
          <div className="mx-1.5 my-1 h-px bg-[hsl(var(--border))]" />
        </>
      )}
      <button
        type="button"
        onClick={() => {
          onOpenLocation();
          onClose();
        }}
        className="flex w-full cursor-pointer items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-xs font-medium text-[hsl(var(--foreground))] transition-colors hover:bg-white/[0.06] focus-visible:outline-none"
      >
        <FolderOpen className="h-3.5 w-3.5 text-[hsl(var(--muted-foreground))]" strokeWidth={1.75} />
        Open in location
      </button>
      {onDelete && deleteLabel && (
        <>
          <div className="mx-1.5 my-1 h-px bg-[hsl(var(--border))]" />
          <button
            type="button"
            onClick={() => {
              onDelete();
              onClose();
            }}
            className="flex w-full cursor-pointer items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-xs font-medium text-red-300 transition-colors hover:bg-red-500/10 focus-visible:outline-none"
          >
            <Trash2 className="h-3.5 w-3.5" strokeWidth={1.75} />
            {deleteLabel}
          </button>
        </>
      )}
    </div>
  );
}
