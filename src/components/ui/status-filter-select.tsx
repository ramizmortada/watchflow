import * as React from "react";
import {
  Bookmark,
  Check,
  CheckCheck,
  ChevronDown,
  EyeOff,
  ListFilter,
  Pause,
  Play,
  RotateCcw,
  XCircle,
} from "lucide-react";
import { cn } from "@/lib/utils";

function getStatusOptions(
  mediaType: "movie" | "tv" | "all",
  includeRevisit: boolean,
) {
  const completedLabel =
    mediaType === "movie"
      ? "Watched"
      : mediaType === "tv"
        ? "Completed"
        : "Completed";
  const options = [
    { id: "all", label: "All Statuses", Icon: ListFilter, color: "text-[hsl(var(--muted-foreground))]" },
    { id: "planned", label: "Want to Watch", Icon: Bookmark, color: "text-amber-400" },
    { id: "in_progress", label: "Active", Icon: Play, color: "text-sky-400" },
    { id: "completed", label: completedLabel, Icon: CheckCheck, color: "text-[#4cc38a]" },
    { id: "revisit", label: "To Revisit", Icon: RotateCcw, color: "text-teal-400" },
    { id: "on_hold", label: "On Hold", Icon: Pause, color: "text-violet-400" },
    { id: "dropped", label: "Dropped", Icon: XCircle, color: "text-rose-400" },
    { id: "untracked", label: "Untracked", Icon: EyeOff, color: "text-[hsl(var(--muted-foreground))]" },
  ] as const;
  return includeRevisit
    ? options
    : options.filter((opt) => opt.id !== "revisit");
}

export interface StatusFilterSelectProps {
  value: string;
  onChange: (value: string) => void;
  mediaType?: "movie" | "tv" | "all";
  /** Revisit is derived from library tracking and not available everywhere (e.g. diary entries). */
  includeRevisit?: boolean;
  className?: string;
}

export function StatusFilterSelect({
  value,
  onChange,
  mediaType = "all",
  includeRevisit = true,
  className,
}: StatusFilterSelectProps) {
  const [isOpen, setIsOpen] = React.useState(false);
  const popoverRef = React.useRef<HTMLDivElement>(null);

  React.useEffect(() => {
    if (!isOpen) return;
    const onDown = (e: MouseEvent) => {
      if (popoverRef.current && !popoverRef.current.contains(e.target as Node)) {
        setIsOpen(false);
      }
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setIsOpen(false);
    };
    window.addEventListener("mousedown", onDown);
    window.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener("mousedown", onDown);
      window.removeEventListener("keydown", onKey);
    };
  }, [isOpen]);

  const options = getStatusOptions(mediaType, includeRevisit);
  const current = options.find((opt) => opt.id === value) ?? options[0];
  const CurrentIcon = current.Icon;

  return (
    <div ref={popoverRef} className={cn("relative inline-block", className)}>
      <button
        type="button"
        onClick={() => setIsOpen((o) => !o)}
        className={cn(
          "inline-flex h-8 items-center gap-1.5 rounded-lg border border-[hsl(var(--border))] bg-[hsl(var(--card))] px-2.5 text-xs font-medium text-[hsl(var(--foreground))] transition-colors hover:border-white/15 hover:bg-[hsl(var(--accent))]/50 cursor-pointer",
          value !== "all" && "border-[hsl(var(--primary))]/50",
        )}
      >
        <CurrentIcon className={cn("h-3.5 w-3.5 shrink-0", current.color)} strokeWidth={1.5} />
        <span>{current.label}</span>
        <ChevronDown className="h-3.5 w-3.5 text-[hsl(var(--muted-foreground))]" />
      </button>

      {isOpen && (
        <div className="absolute right-0 z-50 mt-1.5 w-48 rounded-xl border border-[hsl(var(--border))] bg-[hsl(var(--popover))] p-1.5 shadow-xl">
          <div className="space-y-0.5">
            {options.map(({ id, label, Icon, color }) => {
              const isSelected = value === id;
              return (
                <button
                  key={id}
                  type="button"
                  onClick={() => {
                    onChange(id);
                    setIsOpen(false);
                  }}
                  className={cn(
                    "flex w-full items-center justify-between rounded-lg px-2 py-1.5 text-xs transition-colors cursor-pointer",
                    isSelected
                      ? "bg-[hsl(var(--accent))] text-[hsl(var(--foreground))] font-medium"
                      : "text-[hsl(var(--muted-foreground))] hover:bg-[hsl(var(--accent))]/50 hover:text-[hsl(var(--foreground))]",
                  )}
                >
                  <span className="flex items-center gap-2">
                    <Icon className={cn("h-3.5 w-3.5 shrink-0", color)} strokeWidth={1.5} />
                    <span>{label}</span>
                  </span>
                  {isSelected && <Check className="h-3.5 w-3.5 text-[hsl(var(--primary))]" />}
                </button>
              );
            })}
          </div>
        </div>
      )}
    </div>
  );
}
