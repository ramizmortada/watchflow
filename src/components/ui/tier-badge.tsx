import { useEffect, useRef, useState } from "react";
import { Bookmark, Check, ChevronDown, ChevronUp, ChevronsUp, Star, X } from "lucide-react";
import type { PlannedPriority, Tier } from "@/types";
import { PLANNED_PRIORITY_CONFIG, PLANNED_PRIORITY_ORDER } from "@/lib/mediaStatus";
import { TIERS, TIER_CONFIG } from "@/lib/tiers";
import { cn } from "@/lib/utils";

const TIER_ICON_COLOR: Record<Tier, string> = {
  favorite: "text-amber-400",
  loved: "text-rose-400",
  liked: "text-sky-400",
  mixed: "text-slate-400",
  disliked: "text-orange-400/90",
};

function renderTierSvgShape(tier: Tier) {
  switch (tier) {
    case "favorite":
      return (
        <polygon points="12 2 15.09 8.26 22 9.27 17 14.14 18.18 21.02 12 17.77 5.82 21.02 7 14.14 2 9.27 8.91 8.26 12 2" />
      );
    case "loved":
      return (
        <g transform="translate(0 0.75)">
          <path d="M19 14c1.49-1.46 3-3.21 3-5.5A5.5 5.5 0 0 0 16.5 3c-1.76 0-3 .5-4.5 2-1.5-1.5-2.74-2-4.5-2A5.5 5.5 0 0 0 2 8.5c0 2.3 1.5 4.05 3 5.5l7 7Z" />
        </g>
      );
    case "liked":
      return (
        <g transform="translate(0 -1.25)">
          <path d="M13.73 4a2 2 0 0 0-3.46 0l-8 14A2 2 0 0 0 4 21h16a2 2 0 0 0 1.73-3Z" />
        </g>
      );
    case "mixed":
      return <circle cx="12" cy="12" r="8.5" />;
    case "disliked":
      return (
        <g transform="translate(0 1.25) rotate(180 12 12)">
          <path d="M13.73 4a2 2 0 0 0-3.46 0l-8 14A2 2 0 0 0 4 21h16a2 2 0 0 0 1.73-3Z" />
        </g>
      );
  }
}

export interface TierIconProps extends React.SVGAttributes<SVGSVGElement> {
  tier: Tier;
  className?: string;
}

export function TierIcon({ tier, className, ...props }: TierIconProps) {
  const cfg = TIER_CONFIG[tier];
  if (!cfg) return null;
  return (
    <svg
      xmlns="http://www.w3.org/2000/svg"
      viewBox="0 0 24 24"
      fill="currentColor"
      role="img"
      aria-label={cfg.label}
      className={cn("inline-block shrink-0", TIER_ICON_COLOR[tier], className)}
      {...props}
    >
      {renderTierSvgShape(tier)}
    </svg>
  );
}

export function PlannedPriorityIcon({
  priority,
  filled = false,
  className,
}: {
  priority?: PlannedPriority | null;
  filled?: boolean;
  className?: string;
}) {
  if (priority === "up_next") {
    return <ChevronsUp className={cn(className, "fill-none stroke-[2.5]")} />;
  }
  if (priority === "high") {
    return <ChevronUp className={cn(className, "fill-none stroke-[2.5]")} />;
  }
  return <Bookmark className={cn(className, filled && "fill-current")} />;
}

interface TierBadgeProps {
  tier: Tier;
  compact?: boolean;
  className?: string;
}

export function TierBadge({ tier, compact = false, className }: TierBadgeProps) {
  const cfg = TIER_CONFIG[tier];
  if (!cfg) return null;
  return (
    <span
      title={`${cfg.label} — ${cfg.description}`}
      className={cn(
        "inline-flex items-center gap-1 rounded-md border font-medium leading-none select-none",
        compact ? "h-5 w-5 justify-center px-0" : "h-6 px-2 text-xs",
        cfg.badgeClasses,
        className,
      )}
    >
      <TierIcon tier={tier} className={compact ? "h-2.5 w-2.5" : "h-3 w-3"} />
      {!compact && <span>{cfg.label}</span>}
    </span>
  );
}

interface TierSelectorProps {
  value: Tier | null | undefined;
  onChange: (tier: Tier | null) => void;
  compact?: boolean;
  className?: string;
}

export function TierSelector({
  value,
  onChange,
  compact = false,
  className,
}: TierSelectorProps) {
  return (
    <div className={cn("flex items-center gap-1", className)}>
      {TIERS.map((tierKey) => {
        const cfg = TIER_CONFIG[tierKey];
        const active = value === tierKey;
        return (
          <button
            key={tierKey}
            type="button"
            title={`${cfg.label} — ${cfg.description}`}
            onClick={(e) => {
              e.stopPropagation();
              onChange(active ? null : tierKey);
            }}
            className={cn(
              "inline-flex items-center justify-center rounded-md border transition-colors cursor-pointer",
              compact ? "h-7 w-7" : "gap-1.5 px-2.5 py-1.5 text-xs font-medium",
              active
                ? cfg.badgeClasses
                : "border-white/10 bg-white/[0.03] text-[hsl(var(--muted-foreground))] hover:border-white/25 hover:text-white",
            )}
          >
            <TierIcon tier={tierKey} className="h-3.5 w-3.5" />
            {!compact && <span>{cfg.label}</span>}
          </button>
        );
      })}
      {value && !compact && (
        <button
          type="button"
          title="Clear rating"
          onClick={(e) => {
            e.stopPropagation();
            onChange(null);
          }}
          className="inline-flex h-7 w-7 items-center justify-center rounded-md border border-transparent text-[hsl(var(--muted-foreground))] hover:border-white/15 hover:text-white cursor-pointer"
        >
          <X className="h-3.5 w-3.5" />
        </button>
      )}
    </div>
  );
}

export function TierFilterSelect({
  value,
  onChange,
  className,
}: {
  value: "all" | Tier | "unrated";
  onChange: (value: "all" | Tier | "unrated") => void;
  className?: string;
}) {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => {
      if (ref.current && !ref.current.contains(e.target as Node)) setOpen(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setOpen(false);
    };
    window.addEventListener("mousedown", onDown);
    window.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener("mousedown", onDown);
      window.removeEventListener("keydown", onKey);
    };
  }, [open]);

  const label =
    value === "all"
      ? "All Tiers"
      : value === "unrated"
        ? "Unrated"
        : TIER_CONFIG[value].label;

  return (
    <div ref={ref} className={cn("relative inline-block", className)}>
      <button
        type="button"
        onClick={() => setOpen((o) => !o)}
        className={cn(
          "inline-flex h-8 items-center gap-1.5 rounded-lg border border-[hsl(var(--border))] bg-[hsl(var(--card))] px-2.5 text-xs font-medium text-[hsl(var(--foreground))] transition-colors hover:border-white/15 hover:bg-[hsl(var(--accent))]/50 cursor-pointer",
          value !== "all" && "border-[hsl(var(--primary))]/50",
        )}
      >
        {value !== "all" && value !== "unrated" && (
          <TierIcon tier={value} className="h-3 w-3" />
        )}
        <span>{label}</span>
        <ChevronDown className="h-3.5 w-3.5 text-[hsl(var(--muted-foreground))]" />
      </button>

      {open && (
        <div className="absolute right-0 z-50 mt-1.5 w-44 rounded-xl border border-[hsl(var(--border))] bg-[hsl(var(--popover))] p-1.5 shadow-xl">
          <div className="space-y-0.5">
            <button
              type="button"
              onClick={() => {
                onChange("all");
                setOpen(false);
              }}
              className={cn(
                "flex w-full items-center justify-between rounded-lg px-2 py-1.5 text-xs cursor-pointer",
                value === "all"
                  ? "bg-[hsl(var(--accent))] font-medium text-[hsl(var(--foreground))]"
                  : "text-[hsl(var(--muted-foreground))] hover:bg-[hsl(var(--accent))]/50 hover:text-[hsl(var(--foreground))]",
              )}
            >
              <span>All Tiers</span>
              {value === "all" && <Check className="h-3.5 w-3.5" />}
            </button>
            {TIERS.map((tierKey) => {
              const cfg = TIER_CONFIG[tierKey];
              const active = value === tierKey;
              return (
                <button
                  key={tierKey}
                  type="button"
                  onClick={() => {
                    onChange(tierKey);
                    setOpen(false);
                  }}
                  className={cn(
                    "flex w-full items-center justify-between rounded-lg px-2 py-1.5 text-xs cursor-pointer",
                    active
                      ? "bg-[hsl(var(--accent))] font-medium text-[hsl(var(--foreground))]"
                      : "text-[hsl(var(--muted-foreground))] hover:bg-[hsl(var(--accent))]/50 hover:text-[hsl(var(--foreground))]",
                  )}
                >
                  <span className="flex items-center gap-2">
                    <TierIcon tier={tierKey} className="h-3.5 w-3.5" />
                    <span>{cfg.label}</span>
                  </span>
                  {active && <Check className="h-3.5 w-3.5" />}
                </button>
              );
            })}
            <button
              type="button"
              onClick={() => {
                onChange("unrated");
                setOpen(false);
              }}
              className={cn(
                "flex w-full items-center justify-between rounded-lg px-2 py-1.5 text-xs cursor-pointer",
                value === "unrated"
                  ? "bg-[hsl(var(--accent))] font-medium text-[hsl(var(--foreground))]"
                  : "text-[hsl(var(--muted-foreground))] hover:bg-[hsl(var(--accent))]/50 hover:text-[hsl(var(--foreground))]",
              )}
            >
              <span>Unrated</span>
              {value === "unrated" && <Check className="h-3.5 w-3.5" />}
            </button>
          </div>
        </div>
      )}
    </div>
  );
}

export function TierMenu({
  value,
  onChange,
  className,
}: {
  value: Tier | null | undefined;
  onChange: (tier: Tier | null) => void;
  className?: string;
}) {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => {
      if (ref.current && !ref.current.contains(e.target as Node)) setOpen(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setOpen(false);
    };
    window.addEventListener("mousedown", onDown);
    window.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener("mousedown", onDown);
      window.removeEventListener("keydown", onKey);
    };
  }, [open]);

  const currentCfg = value ? TIER_CONFIG[value] : null;

  return (
    <div ref={ref} className={cn("relative inline-block", className)}>
      <button
        type="button"
        onClick={() => setOpen((o) => !o)}
        className={cn(
          "inline-flex h-9 items-center gap-2 rounded-lg border px-3 text-xs font-medium transition-colors cursor-pointer",
          currentCfg
            ? currentCfg.badgeClasses
            : "border-[hsl(var(--border))] bg-[hsl(var(--card))] text-[hsl(var(--foreground))] hover:border-white/20 hover:bg-[hsl(var(--accent))]/50",
        )}
      >
        {value ? (
          <TierIcon tier={value} className="h-3.5 w-3.5" />
        ) : (
          <Star className="h-3.5 w-3.5 text-zinc-400" strokeWidth={1.75} />
        )}
        <span>{currentCfg ? currentCfg.label : "Rate"}</span>
        <ChevronDown className="h-3.5 w-3.5 opacity-60" />
      </button>

      {open && (
        <div className="absolute left-0 z-50 mt-1.5 w-48 rounded-xl border border-white/10 bg-[#141416] p-1.5 shadow-2xl">
          <div className="space-y-0.5">
            {TIERS.map((tierKey) => {
              const cfg = TIER_CONFIG[tierKey];
              const active = value === tierKey;
              return (
                <button
                  key={tierKey}
                  type="button"
                  onClick={() => {
                    onChange(active ? null : tierKey);
                    setOpen(false);
                  }}
                  className={cn(
                    "flex w-full items-center justify-between rounded-lg px-2.5 py-1.5 text-xs transition-colors cursor-pointer",
                    active
                      ? "bg-white/[0.08] font-medium text-white"
                      : "text-zinc-300 hover:bg-white/[0.06] hover:text-white",
                  )}
                >
                  <span className="flex items-center gap-2">
                    <TierIcon tier={tierKey} className="h-3.5 w-3.5" />
                    <span>{cfg.label}</span>
                  </span>
                  {active && <Check className="h-3.5 w-3.5" />}
                </button>
              );
            })}
            {value && (
              <>
                <div className="my-1 border-t border-white/10" />
                <button
                  type="button"
                  onClick={() => {
                    onChange(null);
                    setOpen(false);
                  }}
                  className="flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-xs text-rose-400 hover:bg-rose-500/15 cursor-pointer"
                >
                  <X className="h-3.5 w-3.5" />
                  <span>Clear Rating</span>
                </button>
              </>
            )}
          </div>
        </div>
      )}
    </div>
  );
}

export function PlannedPriorityMenu({
  isPlanned,
  priority,
  onSelect,
  className,
}: {
  isPlanned: boolean;
  priority?: PlannedPriority | null;
  onSelect: (priority: PlannedPriority | null) => void;
  className?: string;
}) {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => {
      if (ref.current && !ref.current.contains(e.target as Node)) setOpen(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setOpen(false);
    };
    window.addEventListener("mousedown", onDown);
    window.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener("mousedown", onDown);
      window.removeEventListener("keydown", onKey);
    };
  }, [open]);

  const effectivePrio: PlannedPriority | null = isPlanned
    ? priority === "up_next" || priority === "high" || priority === "normal"
      ? priority
      : "normal"
    : null;
  const activeCfg = effectivePrio ? PLANNED_PRIORITY_CONFIG[effectivePrio] : null;

  return (
    <div ref={ref} className={cn("relative inline-block", className)}>
      <button
        type="button"
        onClick={() => setOpen((o) => !o)}
        className={cn(
          "inline-flex h-9 items-center gap-2 rounded-lg border px-3 text-xs font-medium transition-colors cursor-pointer",
          isPlanned
            ? "border-amber-500/40 bg-amber-500/15 text-amber-300 hover:bg-amber-500/25"
            : "border-[hsl(var(--border))] bg-[hsl(var(--card))] text-[hsl(var(--foreground))] hover:border-white/20 hover:bg-[hsl(var(--accent))]/50",
        )}
      >
        <PlannedPriorityIcon
          priority={effectivePrio}
          filled={isPlanned && effectivePrio === "normal"}
          className="h-3.5 w-3.5"
        />
        <span>{activeCfg ? activeCfg.label : "Want to Watch"}</span>
        <ChevronDown className="h-3.5 w-3.5 opacity-60" />
      </button>

      {open && (
        <div className="absolute left-0 z-50 mt-1.5 w-48 rounded-xl border border-white/10 bg-[#141416] p-1.5 shadow-2xl">
          <div className="space-y-0.5">
            {PLANNED_PRIORITY_ORDER.map((prio) => {
              const cfg = PLANNED_PRIORITY_CONFIG[prio];
              const active = effectivePrio === prio;
              return (
                <button
                  key={prio}
                  type="button"
                  onClick={() => {
                    onSelect(active ? null : prio);
                    setOpen(false);
                  }}
                  className={cn(
                    "flex w-full items-center justify-between rounded-lg px-2.5 py-1.5 text-xs transition-colors cursor-pointer",
                    active
                      ? "bg-amber-500/15 font-medium text-amber-300"
                      : "text-zinc-300 hover:bg-white/[0.06] hover:text-white",
                  )}
                >
                  <span className="flex items-center gap-2">
                    <PlannedPriorityIcon
                      priority={prio}
                      filled={active && prio === "normal"}
                      className="h-3.5 w-3.5"
                    />
                    <span>{cfg.label}</span>
                  </span>
                  {active && <Check className="h-3.5 w-3.5" />}
                </button>
              );
            })}
            {isPlanned && (
              <>
                <div className="my-1 border-t border-white/10" />
                <button
                  type="button"
                  onClick={() => {
                    onSelect(null);
                    setOpen(false);
                  }}
                  className="flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-xs text-rose-400 hover:bg-rose-500/15 cursor-pointer"
                >
                  <X className="h-3.5 w-3.5" />
                  <span>Remove</span>
                </button>
              </>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
