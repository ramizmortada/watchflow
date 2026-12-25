import { BellRing, CloudOff, Download, HardDrive, Layers, PenSquare } from "lucide-react";
import { Select } from "@/components/ui/select";

/**
 * Availability filter: where a title stands in the download lifecycle,
 * from "not on disk" to "in downloads" to "on disk". Shared by Library,
 * Discover, the Director filmography and the Directors list so every page
 * offers the same options and wording.
 *
 * This is separate from watch/tracking status (To Watch, Planned, ...) and
 * from per-torrent download state (paused, downloading, completed).
 */
export type StorageFilter =
  | "all"
  | "on_disk"
  | "not_on_disk"
  | "downloads"
  | "wishlist"
  | "custom";

export const STORAGE_FILTER_LABELS: Record<StorageFilter, string> = {
  all: "Any availability",
  on_disk: "On disk",
  not_on_disk: "Not on disk",
  downloads: "In downloads",
  wishlist: "Notifying",
  custom: "Custom movies",
};

interface StorageFilterSelectProps {
  value: StorageFilter;
  onChange: (value: StorageFilter) => void;
  size?: "sm" | "default" | "lg";
  align?: "left" | "right";
  className?: string;
  /** Offer the library-only "Custom movies" option (local titles you added/imported). */
  showCustom?: boolean;
}

export function StorageFilterSelect({
  value,
  onChange,
  size = "sm",
  align,
  className = "w-40",
  showCustom = false,
}: StorageFilterSelectProps) {
  return (
    <Select
      size={size}
      align={align}
      value={value}
      onChange={(e) => onChange(e.target.value as StorageFilter)}
      className={className}
      icons={{
        all: (
          <Layers className="h-3.5 w-3.5 text-[hsl(var(--muted-foreground))]" />
        ),
        on_disk: <HardDrive className="h-3.5 w-3.5 text-emerald-400" />,
        not_on_disk: <CloudOff className="h-3.5 w-3.5 text-zinc-400" />,
        downloads: <Download className="h-3.5 w-3.5 text-sky-400" />,
        wishlist: <BellRing className="h-3.5 w-3.5 text-sky-400" />,
        custom: <PenSquare className="h-3.5 w-3.5 text-amber-300" />,
      }}
    >
      <option value="all">{STORAGE_FILTER_LABELS.all}</option>
      <option value="on_disk">{STORAGE_FILTER_LABELS.on_disk}</option>
      <option value="not_on_disk">{STORAGE_FILTER_LABELS.not_on_disk}</option>
      <option value="downloads">{STORAGE_FILTER_LABELS.downloads}</option>
      <option value="wishlist">{STORAGE_FILTER_LABELS.wishlist}</option>
      {showCustom && (
        <option value="custom">{STORAGE_FILTER_LABELS.custom}</option>
      )}
    </Select>
  );
}
