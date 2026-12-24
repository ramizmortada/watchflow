import { useEffect, useState } from "react";
import { Film, X } from "lucide-react";
import { Tooltip } from "@/components/ui/tooltip";
import { localImageUrl } from "@/lib/api";
import { cn, formatRelativeTime } from "@/lib/utils";
import type { WantToDownloadItem } from "@/types";

interface NotificationRowProps {
  item: WantToDownloadItem;
  onOpen: (item: WantToDownloadItem) => void;
  onClear: (item: WantToDownloadItem) => void;
}

/**
 * One row in the header bell popover. Owns its relative-time ticker so the
 * label refreshes once a minute while the popover (and this row) is mounted.
 */
export function NotificationRow({ item, onOpen, onClear }: NotificationRowProps) {
  const [now, setNow] = useState(() => new Date());

  useEffect(() => {
    setNow(new Date());
    const id = window.setInterval(() => setNow(new Date()), 60_000);
    return () => window.clearInterval(id);
  }, []);

  const posterSrc = localImageUrl(item.poster_local_path);
  const unread = !item.notified_read;
  const relative = formatRelativeTime(item.available_at, now);
  const hasLabel = item.media_type === "tv" && Boolean(item.latest_release_label);
  // One combined meta line: `New release: S02E03 · 2 h ago`, else
  // `Available 3 days ago`; nothing when there is neither a label nor a time.
  const meta = hasLabel
    ? [`New release: ${item.latest_release_label}`, relative].filter(Boolean).join(" \u00b7 ")
    : relative
      ? `Available ${relative}`
      : item.available_at
        ? "Available"
        : "";

  return (
    <div
      className={cn(
        "group flex w-full items-center gap-1 pr-2 transition",
        unread
          ? "bg-emerald-500/[0.05] hover:bg-emerald-500/[0.09]"
          : "hover:bg-white/[0.05]",
      )}
    >
      <button
        type="button"
        onClick={() => onOpen(item)}
        className="flex min-w-0 flex-1 items-center gap-3 px-3.5 py-2.5 text-left cursor-pointer"
      >
        <div className="h-12 w-8 shrink-0 overflow-hidden rounded bg-zinc-900">
          {posterSrc ? (
            <img
              src={posterSrc}
              alt={item.title}
              className="h-full w-full object-cover"
            />
          ) : (
            <div className="flex h-full w-full items-center justify-center text-zinc-600">
              <Film className="h-4 w-4" />
            </div>
          )}
        </div>
        <div className="min-w-0 flex-1">
          <div className="flex items-center gap-1.5">
            <span className="truncate text-xs font-semibold text-zinc-100">
              {item.title}
            </span>
            {item.year ? (
              <span className="shrink-0 text-[10px] font-normal text-zinc-500">
                {item.year}
              </span>
            ) : null}
            {unread && (
              <span className="h-1.5 w-1.5 shrink-0 rounded-full bg-emerald-400" />
            )}
          </div>
          {meta ? (
            <div
              className={cn(
                "mt-0.5 truncate text-[11px]",
                unread ? "text-emerald-400" : "text-emerald-400/70",
              )}
            >
              {meta}
            </div>
          ) : null}
        </div>
      </button>
      <Tooltip content="Clear notification" side="left">
        <button
          type="button"
          aria-label={`Clear notification for ${item.title}`}
          onClick={(e) => {
            e.stopPropagation();
            onClear(item);
          }}
          className="rounded p-1 text-zinc-500 opacity-0 transition hover:bg-white/10 hover:text-zinc-200 group-hover:opacity-100 cursor-pointer"
        >
          <X className="h-3.5 w-3.5" />
        </button>
      </Tooltip>
    </div>
  );
}
