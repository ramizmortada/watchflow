import type { ReactNode } from "react";
import { PanelRightClose } from "lucide-react";
import { Tooltip } from "@/components/ui/tooltip";

/**
 * Shared shell for every docked player panel (subtitles, playback, playlist,
 * chapters, shortcuts): identical width, top/bottom offsets, 48 px header and
 * the same `PanelRightClose` collapse button used by the AI sidebar. Keeping
 * one component here is what keeps every panel header the same height.
 */
export const playerPanelShellClass =
  "absolute bottom-[4.5rem] right-0 top-12 z-20 flex w-[22rem] flex-col border-l border-white/5 bg-[#0b0b0c] shadow-[-16px_0_32px_rgba(0,0,0,0.35)]";

interface PlayerDockedPanelProps {
  /** Header content left of the collapse button (title or a sub-view back row). */
  header: ReactNode;
  /** Accessible label of the collapse button. */
  closeLabel?: string;
  onClose: () => void;
  /** Optional role / label for the scrolling body. */
  bodyRole?: string;
  bodyLabel?: string;
  children: ReactNode;
}

export default function PlayerDockedPanel({
  header,
  closeLabel = "Close panel",
  onClose,
  bodyRole,
  bodyLabel,
  children,
}: PlayerDockedPanelProps) {
  return (
    <div data-picker-bounds className={playerPanelShellClass}>
      <div className="flex h-12 shrink-0 items-center justify-between gap-1.5 border-b border-white/5 px-2">
        <div className="flex min-w-0 flex-1 items-center gap-1.5">{header}</div>
        <Tooltip content="Close panel" side="bottom">
          <button
            type="button"
            onClick={onClose}
            aria-label={closeLabel}
            className="inline-flex h-8 w-8 shrink-0 cursor-pointer items-center justify-center rounded-md text-zinc-300 transition-colors hover:bg-white/10 hover:text-white focus-visible:outline-none"
          >
            <PanelRightClose className="h-4 w-4" strokeWidth={1.5} />
          </button>
        </Tooltip>
      </div>
      <div
        role={bodyRole}
        aria-label={bodyLabel}
        className="min-h-0 flex-1 overflow-y-auto px-4 py-4"
      >
        <div className="flex min-h-full w-full flex-col">{children}</div>
      </div>
    </div>
  );
}
