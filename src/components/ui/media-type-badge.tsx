import { AppWindow, Film, Gamepad2, Tv } from "lucide-react";
import { cn } from "@/lib/utils";

interface MediaTypeBadgeProps {
  mediaType: "movie" | "tv" | "game" | "program";
  className?: string;
}

export function MediaTypeBadge({ mediaType, className }: MediaTypeBadgeProps) {
  return (
    <span
      className={cn(
        "inline-flex h-5 items-center gap-1 rounded bg-black/80 px-1.5 font-mono text-[10px] font-medium leading-none text-zinc-100 tabular-nums",
        className,
      )}
    >
      {mediaType === "game" ? (
        <>
          <Gamepad2 className="h-3 w-3 shrink-0 text-violet-400" strokeWidth={1.75} />
          <span className="leading-none">Game</span>
        </>
      ) : mediaType === "program" ? (
        <>
          <AppWindow className="h-3 w-3 shrink-0 text-zinc-300" strokeWidth={1.75} />
          <span className="leading-none">Program</span>
        </>
      ) : mediaType === "tv" ? (
        <>
          <Tv className="h-3 w-3 shrink-0 text-sky-400" strokeWidth={1.75} />
          <span className="leading-none">TV</span>
        </>
      ) : (
        <>
          <Film className="h-3 w-3 shrink-0 text-amber-400" strokeWidth={1.75} />
          <span className="leading-none">Film</span>
        </>
      )}
    </span>
  );
}
