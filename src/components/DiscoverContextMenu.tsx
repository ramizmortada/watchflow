import { useEffect } from "react";
import {
  Bell,
  BellOff,
  ExternalLink,
  Library,
  User,
} from "lucide-react";

interface DiscoverContextMenuProps {
  x: number;
  y: number;
  title: string;
  director?: string | null;
  inLibraryId?: number | null;
  inWishlist?: boolean;
  onClose: () => void;
  onOpenDetail: () => void;
  onOpenLibrary?: (mediaId: number) => void;
  onOpenDirector?: (director: string) => void;
  onToggleWishlist?: () => void;
  wishlistLabel?: string;
}

export function DiscoverContextMenu({
  x,
  y,
  title,
  director,
  inLibraryId,
  inWishlist,
  onClose,
  onOpenDetail,
  onOpenLibrary,
  onOpenDirector,
  onToggleWishlist,
  wishlistLabel,
}: DiscoverContextMenuProps) {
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

  const left = Math.min(x, window.innerWidth - 240);
  const top = Math.min(y, window.innerHeight - 220);

  const primaryDirector = director
    ? director
        .split(",")
        .map((d) => d.trim())
        .filter(Boolean)[0] ?? null
    : null;

  return (
    <div
      style={{ left, top }}
      onClick={(e) => e.stopPropagation()}
      className="fixed z-50 w-56 overflow-hidden rounded-xl border border-[hsl(var(--border))] bg-[hsl(var(--card))] p-1.5 shadow-[0_12px_32px_rgba(0,0,0,0.5)]"
    >
      <div className="mb-1 truncate border-b border-[hsl(var(--border))] px-2 py-1 text-[11px] font-medium text-[hsl(var(--muted-foreground))]">
        {title}
      </div>

      <button
        type="button"
        onClick={() => {
          onOpenDetail();
          onClose();
        }}
        className="flex w-full items-center gap-2.5 rounded-lg px-2.5 py-1.5 text-xs font-medium hover:bg-[hsl(var(--accent))] cursor-pointer"
      >
        <ExternalLink className="h-3.5 w-3.5 text-[hsl(var(--primary))]" />
        Open Details
      </button>

      {inLibraryId && onOpenLibrary && (
        <button
          type="button"
          onClick={() => {
            onOpenLibrary(inLibraryId);
            onClose();
          }}
          className="flex w-full items-center gap-2.5 rounded-lg px-2.5 py-1.5 text-xs font-medium hover:bg-[hsl(var(--accent))] cursor-pointer"
        >
          <Library className="h-3.5 w-3.5 text-emerald-400" />
          Open in Library
        </button>
      )}

      {primaryDirector && onOpenDirector && (
        <button
          type="button"
          onClick={() => {
            onOpenDirector(primaryDirector);
            onClose();
          }}
          className="flex w-full items-center gap-2.5 rounded-lg px-2.5 py-1.5 text-xs font-medium hover:bg-[hsl(var(--accent))] cursor-pointer"
        >
          <User className="h-3.5 w-3.5 text-[hsl(var(--muted-foreground))]" />
          <span className="truncate">View {primaryDirector}</span>
        </button>
      )}

      {onToggleWishlist && (
        <>
          <div className="my-1 border-t border-[hsl(var(--border))]" />
          <button
            type="button"
            onClick={() => {
              onToggleWishlist();
              onClose();
            }}
            className="flex w-full items-center gap-2.5 rounded-lg px-2.5 py-1.5 text-xs font-medium hover:bg-[hsl(var(--accent))] cursor-pointer"
          >
            {inWishlist ? (
              <BellOff className="h-3.5 w-3.5 text-amber-400" />
            ) : (
              <Bell className="h-3.5 w-3.5 text-sky-400" />
            )}
            {wishlistLabel ?? (inWishlist ? "Stop Notifying" : "Notify Me")}
          </button>
        </>
      )}
    </div>
  );
}
