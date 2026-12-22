import * as React from "react";
import { cn } from "@/lib/utils";

export interface CardBadgeProps extends React.HTMLAttributes<HTMLSpanElement> {
  /**
   * default = dark overlay chip, muted = neutral chip for card bodies,
   * primary = emerald highlight, success = emerald text on dark.
   */
  tone?: "default" | "muted" | "primary" | "success";
}

/**
 * Small overlay chip shared by media cards, download cards, and video file
 * cards: one dark translucent pill with mono tabular text.
 */
export function CardBadge({
  tone = "default",
  className,
  ...props
}: CardBadgeProps) {
  return (
    <span
      className={cn(
        "inline-flex h-5 items-center gap-1 rounded px-1.5 font-mono text-[10px] font-medium leading-none tabular-nums",
        tone === "primary"
          ? "bg-[hsl(var(--primary))] text-[hsl(var(--primary-foreground))]"
          : tone === "muted"
            ? "bg-white/10 text-zinc-300"
            : tone === "success"
              ? "bg-black/80 text-emerald-300"
              : "bg-black/80 text-zinc-100",
        className,
      )}
      {...props}
    />
  );
}

/** Thin progress bar shown between a thumbnail and its title. Hidden at 0. */
export function CardProgressBar({
  percent,
  className,
}: {
  /** 0-100. The bar is not rendered when <= 0. */
  percent: number | null | undefined;
  className?: string;
}) {
  const pct = Math.max(0, Math.min(100, percent ?? 0));
  if (pct <= 0) return null;
  return (
    <div
      className={cn("h-1 w-full overflow-hidden bg-white/10", className)}
      role="progressbar"
      aria-valuemin={0}
      aria-valuemax={100}
      aria-valuenow={Math.round(pct)}
    >
      <div
        className="h-full bg-[hsl(var(--primary))]"
        style={{ width: `${pct}%` }}
      />
    </div>
  );
}
