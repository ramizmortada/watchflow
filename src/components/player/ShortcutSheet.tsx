import { Keyboard, X } from "lucide-react";
import { PLAYER_ACTIONS, bindingLabel, type Keymap } from "@/lib/player/shortcuts";

interface ShortcutSheetProps {
  /** Effective keymap (defaults + overrides) currently used by the player. */
  keymap: Keymap;
  onClose: () => void;
}

/**
 * Shortcut cheat-sheet (D3), opened with F1 or ?. A full-stage DOM panel: the
 * native video host is parked off-screen while it is shown (layout B has no
 * DOM over the video). Lists every player action with its current binding,
 * including any remapping made in Settings.
 */
export default function ShortcutSheet({ keymap, onClose }: ShortcutSheetProps) {
  return (
    <div className="absolute inset-x-0 bottom-0 top-12 z-20 flex items-center justify-center bg-[#0b0b0c] p-6">
      <div
        role="dialog"
        aria-label="Keyboard shortcuts"
        className="flex max-h-full w-full max-w-2xl flex-col overflow-hidden rounded-xl border border-white/10 bg-white/[0.03] shadow-2xl"
      >
        <div className="flex shrink-0 items-center justify-between gap-3 border-b border-white/5 px-4 py-3">
          <h2 className="flex items-center gap-2 text-[13px] font-medium text-zinc-100">
            <Keyboard className="h-4 w-4 text-zinc-400" strokeWidth={1.75} />
            Keyboard shortcuts
          </h2>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close shortcuts"
            title="Close (Esc)"
            className="inline-flex h-8 w-8 shrink-0 cursor-pointer items-center justify-center rounded-md text-zinc-300 transition-colors hover:bg-white/10 hover:text-white focus-visible:outline-none"
          >
            <X className="h-4 w-4" strokeWidth={1.75} />
          </button>
        </div>

        <div className="min-h-0 flex-1 overflow-y-auto px-4 py-3">
          <ul className="grid grid-cols-1 gap-x-6 sm:grid-cols-2">
            {PLAYER_ACTIONS.map((action) => {
              const binding = keymap[action.id];
              return (
                <li
                  key={action.id}
                  className="flex items-center justify-between gap-3 border-b border-white/5 py-2 last:border-b-0"
                >
                  <span className="min-w-0">
                    <span className="block truncate text-[13px] text-zinc-100">
                      {action.label}
                    </span>
                    <span className="block truncate text-[11px] text-zinc-500">
                      {action.hint}
                    </span>
                  </span>
                  <kbd
                    className={`shrink-0 rounded-md border px-2 py-0.5 text-[11px] font-medium tabular-nums ${
                      binding
                        ? "border-white/10 bg-white/[0.06] text-zinc-100"
                        : "border-amber-500/30 bg-amber-500/10 text-amber-300"
                    }`}
                  >
                    {binding ? bindingLabel(binding) : "Unbound"}
                  </kbd>
                </li>
              );
            })}
          </ul>
        </div>

        <p className="shrink-0 border-t border-white/5 px-4 py-2.5 text-[11px] text-zinc-500">
          {keymap["show-shortcuts"]
            ? `${bindingLabel(keymap["show-shortcuts"])} or ?`
            : "?"}{" "}
          opens and closes this sheet · Esc closes menus · Change keys in Settings → Library &amp;
          Playback
        </p>
      </div>
    </div>
  );
}
