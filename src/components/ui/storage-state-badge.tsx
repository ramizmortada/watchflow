import {
  Ban,
  BellRing,
  Clock,
  Download,
  HardDrive,
  Loader2,
  Search,
} from "lucide-react";
import type { TorrentItem } from "@/types";
import { Tooltip } from "@/components/ui/tooltip";
import { cn } from "@/lib/utils";

/** Download availability for a title that is not on disk. */
export type StorageAvailability =
  | "available"
  | "checking"
  | "upcoming"
  /** No cached match yet; shown as "Check availability" since sources may have more. */
  | "not_available"
  /** Detail page searched sources and found no download options. */
  | "unavailable";

export interface StorageStateBadgeProps {
  onDisk: boolean;
  notifying?: boolean;
  downloadMatch?: TorrentItem;
  availability?: StorageAvailability;
  className?: string;
}

/**
 * Single intelligent storage-state pill for media cards.
 * Priority: In Downloads / Downloaded > On disk > Available > Notifying >
 * Checking... > Upcoming > Check availability > Not on disk (unknown).
 */
export function StorageStateBadge({
  onDisk,
  notifying = false,
  downloadMatch,
  availability,
  className,
}: StorageStateBadgeProps) {
  const base =
    "inline-flex items-center gap-1 rounded border px-1.5 py-0.5 font-medium leading-none";

  if (downloadMatch) {
    const pct = Math.min(100, Math.round(downloadMatch.progress * 100));
    const downloaded = downloadMatch.progress >= 1;
    return (
      <Tooltip
        content={downloaded ? "Downloaded" : `In Downloads (${pct}%)`}
        side="top"
      >
        <span
          className={cn(
            base,
            "bg-zinc-900/90 font-mono tabular-nums",
            downloaded
              ? "border-emerald-500/35 text-emerald-300"
              : "border-sky-500/40 text-sky-300",
            className,
          )}
        >
          <Download className="h-2.5 w-2.5 shrink-0" strokeWidth={1.75} />
          {downloaded ? "Downloaded" : `In Downloads ${pct}%`}
        </span>
      </Tooltip>
    );
  }

  if (onDisk) {
    return (
      <Tooltip content="On disk" side="top">
        <span
          className={cn(
            base,
            "border-emerald-500/35 bg-zinc-900/90 text-emerald-300",
            className,
          )}
        >
          <HardDrive className="h-2.5 w-2.5 shrink-0" />
          On disk
        </span>
      </Tooltip>
    );
  }

  if (availability === "available") {
    return (
      <Tooltip
        content="Available to download — open the title to choose a release"
        side="top"
      >
        <span
          className={cn(
            base,
            "border-emerald-500/35 bg-zinc-900/90 text-emerald-300",
            className,
          )}
        >
          <Download className="h-2.5 w-2.5 shrink-0" strokeWidth={1.75} />
          Available
        </span>
      </Tooltip>
    );
  }

  if (notifying) {
    return (
      <Tooltip
        content="Notifying — alerts when a downloadable release appears"
        side="top"
      >
        <span
          className={cn(
            base,
            "border-sky-500/40 bg-zinc-900/90 text-sky-300",
            className,
          )}
        >
          <BellRing className="h-2.5 w-2.5 shrink-0" strokeWidth={1.75} />
          Notifying
        </span>
      </Tooltip>
    );
  }

  if (availability === "checking") {
    return (
      <Tooltip content="Checking download availability..." side="top">
        <span
          className={cn(
            base,
            "border-white/15 bg-zinc-900/90 text-zinc-300",
            className,
          )}
        >
          <Loader2
            className="h-2.5 w-2.5 shrink-0 animate-spin"
            strokeWidth={1.75}
          />
          Checking...
        </span>
      </Tooltip>
    );
  }

  if (availability === "upcoming") {
    return (
      <Tooltip
        content="Releases in a future year — add it to Notifying to be alerted when it is available"
        side="top"
      >
        <span
          className={cn(
            base,
            "border-amber-500/35 bg-zinc-900/90 text-amber-300",
            className,
          )}
        >
          <Clock className="h-2.5 w-2.5 shrink-0" strokeWidth={1.75} />
          Upcoming
        </span>
      </Tooltip>
    );
  }

  if (availability === "not_available") {
    return (
      <Tooltip
        content="Not confirmed yet - open the title to check all sources, or use Notify Me to be alerted when a release appears"
        side="top"
      >
        <span
          className={cn(
            base,
            "border-white/15 bg-zinc-900/90 text-zinc-300",
            className,
          )}
        >
          <Search className="h-2.5 w-2.5 shrink-0" strokeWidth={1.75} />
          Check availability
        </span>
      </Tooltip>
    );
  }

  if (availability === "unavailable") {
    return (
      <Tooltip
        content="No downloadable releases found across sources"
        side="top"
      >
        <span
          className={cn(
            base,
            "border-rose-500/35 bg-zinc-900/90 text-rose-300",
            className,
          )}
        >
          <Ban className="h-2.5 w-2.5 shrink-0" strokeWidth={1.75} />
          Not Available
        </span>
      </Tooltip>
    );
  }

  return (
    <Tooltip content="Not on disk" side="top">
      <span
        className={cn(
          base,
          "border-white/15 bg-zinc-900/90 text-zinc-300",
          className,
        )}
      >
        <HardDrive className="h-2.5 w-2.5 shrink-0 opacity-70" />
        Not on disk
      </span>
    </Tooltip>
  );
}
