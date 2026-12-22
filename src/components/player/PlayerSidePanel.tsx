import type { ReactNode } from "react";
import { Captions, SlidersHorizontal, X } from "lucide-react";
import { cn } from "@/lib/utils";

/** Tabs of the docked player side panel. */
export type SidePanelTab = "subtitles" | "playback";

interface PlayerSidePanelProps {
  /** Active tab. */
  tab: SidePanelTab;
  /** Switches tabs without closing the panel. */
  onTabChange: (tab: SidePanelTab) => void;
  onClose: () => void;
  children: ReactNode;
}

const TABS: { id: SidePanelTab; label: string; icon: typeof Captions }[] = [
  { id: "subtitles", label: "Subtitles", icon: Captions },
  // D7: one icon shared with the footer button that opens this tab
  // (`SlidersHorizontal` - the tab holds audio, speed, seek and screenshots).
  { id: "playback", label: "Playback", icon: SlidersHorizontal },
];

/**
 * Dockable side panel shared by subtitles and playback (audio, speed, seek).
 * It sits to the right of the stage while the player window shrinks the video
 * beside it, so the video stays visible while tracks and controls are used.
 * The active tab lives in the parent (`panel` state) so the footer buttons and
 * shortcuts open the right tab directly.
 */
export default function PlayerSidePanel({ tab, onTabChange, onClose, children }: PlayerSidePanelProps) {
  return (
    <div
      data-picker-bounds
      className="absolute bottom-[4.5rem] right-0 top-12 z-20 flex w-[22rem] flex-col border-l border-white/5 bg-[#0b0b0c] shadow-[-16px_0_32px_rgba(0,0,0,0.35)]"
    >
      <div className="flex shrink-0 items-center justify-between gap-2 border-b border-white/5 px-3 py-2.5">
        <div role="tablist" aria-label="Player panel" className="flex min-w-0 items-center gap-1">
          {TABS.map(({ id, label, icon: Icon }) => {
            const active = tab === id;
            return (
              <button
                key={id}
                type="button"
                role="tab"
                aria-selected={active}
                onClick={() => onTabChange(id)}
                className={cn(
                  "inline-flex h-8 cursor-pointer items-center gap-1.5 rounded-md px-2.5 text-[12px] font-medium transition-colors focus-visible:outline-none",
                  active
                    ? "bg-white/10 text-white"
                    : "text-zinc-400 hover:bg-white/5 hover:text-zinc-200",
                )}
              >
                <Icon className="h-4 w-4" strokeWidth={1.75} />
                {label}
              </button>
            );
          })}
        </div>
        <button
          type="button"
          onClick={onClose}
          aria-label="Close panel"
          title="Close (Esc)"
          className="inline-flex h-8 w-8 shrink-0 cursor-pointer items-center justify-center rounded-md text-zinc-300 transition-colors hover:bg-white/10 hover:text-white focus-visible:outline-none"
        >
          <X className="h-4 w-4" strokeWidth={1.75} />
        </button>
      </div>

      <div
        role="tabpanel"
        aria-label={tab === "subtitles" ? "Subtitles" : "Playback"}
        className="min-h-0 flex-1 overflow-y-auto px-4 py-4"
      >
        <div className="flex min-h-full w-full flex-col">{children}</div>
      </div>
    </div>
  );
}
