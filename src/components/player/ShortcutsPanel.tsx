import { Keyboard, Settings2 } from "lucide-react";
import type { Keymap } from "@/lib/player/shortcuts";
import type { MouseKeymap } from "@/lib/player/mouse";
import PlayerDockedPanel from "./PlayerDockedPanel";
import ShortcutSheet from "./ShortcutSheet";

interface ShortcutsPanelProps {
  /** Effective keymap (defaults + overrides) currently used by the player. */
  keymap: Keymap;
  /** Effective mouse & wheel mapping (defaults + overrides). */
  mouseKeymap: MouseKeymap;
  /** Opens Settings → Controls in the main window to remap bindings. */
  onOpenSettings: () => void;
  onClose: () => void;
}

/**
 * Shortcuts panel (D3/E3): its own docked panel beside Chapters rather than a
 * tab of the subtitles/playback shell. Lists the live keyboard and mouse
 * bindings and links to Settings → Controls to edit them.
 */
export default function ShortcutsPanel({
  keymap,
  mouseKeymap,
  onOpenSettings,
  onClose,
}: ShortcutsPanelProps) {
  return (
    <PlayerDockedPanel
      onClose={onClose}
      closeLabel="Close shortcuts panel"
      bodyRole="dialog"
      bodyLabel="Shortcuts"
      header={
        <h2 className="flex min-w-0 items-center gap-2 px-1.5 text-[13px] font-medium text-zinc-100">
          <Keyboard className="h-4 w-4 shrink-0 text-zinc-400" strokeWidth={1.75} />
          <span className="truncate">Shortcuts</span>
        </h2>
      }
    >
      <ShortcutSheet keymap={keymap} mouseKeymap={mouseKeymap} />
      <button
        type="button"
        onClick={onOpenSettings}
        className="mt-4 inline-flex h-8 w-full shrink-0 cursor-pointer items-center justify-center gap-2 rounded-md border border-white/10 bg-white/[0.04] px-3 text-xs font-medium text-zinc-200 transition-colors hover:border-white/15 hover:bg-white/[0.08] hover:text-white focus-visible:outline-none"
      >
        <Settings2 className="h-3.5 w-3.5" strokeWidth={1.75} />
        Edit shortcuts in Settings
      </button>
    </PlayerDockedPanel>
  );
}
