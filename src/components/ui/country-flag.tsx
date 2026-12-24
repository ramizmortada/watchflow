import type * as React from "react";
import * as Flags from "country-flag-icons/react/3x2";
import { Globe } from "lucide-react";
import { Tooltip } from "@/components/ui/tooltip";
import { cn } from "@/lib/utils";

type FlagComponent = React.ComponentType<
  React.SVGProps<SVGSVGElement> & { title?: string }
>;

const FLAG_MAP = Flags as unknown as Record<string, FlagComponent | undefined>;

export interface CountryFlagProps {
  code: string;
  className?: string;
  title?: string;
}

/**
 * Renders a 3x2 SVG flag for an ISO 3166-1 alpha-2 code. Falls back to a globe
 * icon for unknown codes (and for the "all" sentinel).
 */
export function CountryFlag({ code, className, title }: CountryFlagProps) {
  const key = code.trim().toUpperCase();
  const Flag = key && key !== "ALL" ? FLAG_MAP[key] : undefined;
  if (!Flag) {
    return (
      <Globe
        className={cn(
          "h-3.5 w-3.5 shrink-0 text-[hsl(var(--muted-foreground))]",
          className,
        )}
        strokeWidth={1.5}
        aria-hidden="true"
      />
    );
  }
  const flag = (
    <Flag
      className={cn(
        "h-3.5 w-[21px] shrink-0 rounded-[2px] object-cover ring-1 ring-white/10",
        className,
      )}
      aria-hidden={title ? undefined : true}
    />
  );
  if (!title) return flag;
  return (
    <Tooltip content={title} side="top" className="shrink-0">
      {flag}
    </Tooltip>
  );
}
