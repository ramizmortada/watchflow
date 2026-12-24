import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Keyboard, RotateCcw, TriangleAlert } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Tooltip } from "@/components/ui/tooltip";
import {
  PLAYER_ACTIONS,
  actionForBinding,
  bindingFromEvent,
  bindingLabel,
  normalizeBinding,
  resolveKeymap,
  type PlayerAction,
  type PlayerActionId,
  type ShortcutOverrides,
} from "@/lib/player/shortcuts";
import { setKeyCaptureActive } from "@/lib/ui/keyCapture";

interface PlayerShortcutsSettingsProps {
  /** Stored overrides only (action id → binding); missing actions use the defaults. */
  overrides: ShortcutOverrides;
  onChange: (next: ShortcutOverrides) => void;
}

interface Conflict {
  action: PlayerActionId;
  binding: string;
  owner: PlayerActionId;
}

function actionById(id: PlayerActionId): PlayerAction {
  return PLAYER_ACTIONS.find((action) => action.id === id) ?? PLAYER_ACTIONS[0];
}

/**
 * D2: remap the built-in player's keyboard shortcuts. Click a key → press the
 * new key combination; conflicts warn before replacing; one action or all can
 * be reset. Changes flow into the normal debounced Settings save.
 */
export function PlayerShortcutsSettings({ overrides, onChange }: PlayerShortcutsSettingsProps) {
  const [capturing, setCapturing] = useState<PlayerActionId | null>(null);
  const [conflict, setConflict] = useState<Conflict | null>(null);
  const overridesRef = useRef(overrides);
  overridesRef.current = overrides;
  const keymap = useMemo(() => resolveKeymap(overrides), [overrides]);
  const keymapRef = useRef(keymap);
  keymapRef.current = keymap;
  const capturingRef = useRef<PlayerActionId | null>(capturing);
  capturingRef.current = capturing;
  const onChangeRef = useRef(onChange);
  onChangeRef.current = onChange;

  /**
   * Gives `binding` to `action`. Any override another action held on the same
   * binding is dropped; if the result equals the action's default, its
   * override is removed too. Another action whose default is the same binding
   * becomes unbound in `resolveKeymap` (and can be reset by changing it back).
   */
  const assign = useCallback((action: PlayerActionId, binding: string) => {
    const next: ShortcutOverrides = { ...overridesRef.current };
    for (const other of PLAYER_ACTIONS) {
      if (other.id === action) continue;
      if (normalizeBinding(next[other.id]) === binding) delete next[other.id];
    }
    const def = actionById(action);
    if (binding === def.defaultBinding) delete next[action];
    else next[action] = binding;
    onChangeRef.current(next);
  }, []);

  const resetOne = useCallback(
    (action: PlayerActionId) => {
      if (!(action in overridesRef.current)) return;
      const next = { ...overridesRef.current };
      delete next[action];
      onChangeRef.current(next);
    },
    [],
  );

  const resetAll = useCallback(() => {
    setCapturing(null);
    setConflict(null);
    onChangeRef.current({});
  }, []);

  // While capturing, take over the keyboard: Esc cancels, Backspace/Delete
  // resets the action to its default, any other key (combo) is recorded.
  useEffect(() => {
    if (!capturing) return;
    setKeyCaptureActive(true);
    const onKeyDown = (event: KeyboardEvent) => {
      const action = capturingRef.current;
      if (!action) return;
      // Swallow everything while recording so nothing else reacts to it.
      event.preventDefault();
      event.stopImmediatePropagation();
      if (event.repeat) return;
      if (event.code === "Escape") {
        setConflict(null);
        setCapturing(null);
        return;
      }
      if (
        (event.code === "Backspace" || event.code === "Delete") &&
        !event.ctrlKey &&
        !event.altKey &&
        !event.metaKey &&
        !event.shiftKey
      ) {
        resetOne(action);
        setConflict(null);
        setCapturing(null);
        return;
      }
      const binding = bindingFromEvent(event);
      // Bare modifier presses (Shift, Ctrl, Alt, Meta) or unknown keys: keep waiting.
      if (!binding) return;
      const owner = actionForBinding(binding, keymapRef.current, action);
      if (owner) {
        setCapturing(null);
        setConflict({ action, binding, owner });
        return;
      }
      assign(action, binding);
      setConflict(null);
      setCapturing(null);
    };
    // Clicking anything outside the shortcut buttons cancels capture; clicking
    // another shortcut button starts capturing that one through its onClick.
    const onPointerDown = (event: PointerEvent) => {
      const target = event.target as HTMLElement | null;
      if (target?.closest("[data-shortcut-capture]")) return;
      setCapturing(null);
    };
    window.addEventListener("keydown", onKeyDown, true);
    window.addEventListener("pointerdown", onPointerDown, true);
    return () => {
      window.removeEventListener("keydown", onKeyDown, true);
      window.removeEventListener("pointerdown", onPointerDown, true);
      setKeyCaptureActive(false);
    };
  }, [capturing, assign, resetOne]);

  const overrideCount = Object.keys(overrides).length;
  const conflictAction = conflict ? actionById(conflict.action) : null;
  const conflictOwner = conflict ? actionById(conflict.owner) : null;

  const replaceConflict = () => {
    if (!conflict) return;
    assign(conflict.action, conflict.binding);
    setConflict(null);
    setCapturing(null);
  };

  return (
    <section className="space-y-3">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="space-y-1">
          <h2 className="flex items-center gap-2 text-xs font-semibold uppercase tracking-wider text-[hsl(var(--muted-foreground))]">
            <Keyboard className="h-3.5 w-3.5 shrink-0" strokeWidth={1.5} />
            Player Shortcuts
          </h2>
          <p className="text-xs text-[hsl(var(--muted-foreground))]">
            Keys for the built-in player window. Click a key, then press the new key or
            combination. Esc cancels while recording, Backspace resets that action. Changes
            save automatically and reach an open player window right away.
          </p>
        </div>
        <Button
          type="button"
          size="sm"
          variant="outline"
          onClick={resetAll}
          disabled={overrideCount === 0}
          className="shrink-0"
        >
          <RotateCcw className="mr-1 h-3.5 w-3.5" strokeWidth={1.75} />
          Restore defaults
        </Button>
      </div>

      <ul className="divide-y divide-[hsl(var(--border))] rounded-xl border border-[hsl(var(--border))]">
        {PLAYER_ACTIONS.map((action) => {
          const effective = keymap[action.id];
          const isCapturing = capturing === action.id;
          const hasOverride = action.id in overrides;
          const displaced = effective === "" && !hasOverride;
          return (
            <li key={action.id} className="flex items-center justify-between gap-3 px-3 py-2">
              <div className="min-w-0">
                <div className="text-[13px] font-medium">{action.label}</div>
                <p className="text-xs text-[hsl(var(--muted-foreground))]">
                  {displaced ? (
                    <span className="text-amber-500">
                      Unbound — another shortcut is using its key. Reset or change that one.
                    </span>
                  ) : (
                    action.hint
                  )}
                </p>
              </div>
              <div className="flex shrink-0 items-center gap-1.5">
                <Tooltip
                  content={
                    isCapturing
                      ? "Press the new key or combination — Esc cancels"
                      : "Click, then press the new key or combination"
                  }
                  side="top"
                >
                  <button
                    type="button"
                    data-shortcut-capture={action.id}
                    onClick={() => {
                      if (isCapturing) {
                        setConflict(null);
                        setCapturing(null);
                      } else {
                        setConflict(null);
                        setCapturing(action.id);
                      }
                    }}
                    aria-label={`Change shortcut for ${action.label}`}
                    aria-pressed={isCapturing}
                    className={`inline-flex h-8 min-w-[7.5rem] cursor-pointer items-center justify-center rounded-md border px-2.5 text-xs font-medium transition-colors focus-visible:outline-none ${
                      isCapturing
                        ? "border-[hsl(var(--primary))] bg-[hsl(var(--primary))]/10 text-[hsl(var(--primary))]"
                        : displaced
                          ? "border-amber-500/40 bg-[hsl(var(--card))] text-amber-500 hover:border-amber-500/70"
                          : "border-[hsl(var(--border))] bg-[hsl(var(--card))] text-[hsl(var(--foreground))] hover:border-[hsl(var(--primary))]/60"
                    }`}
                  >
                    {isCapturing ? "Press keys…" : bindingLabel(effective)}
                  </button>
                </Tooltip>
                <Tooltip content={`Reset to ${bindingLabel(action.defaultBinding)}`} side="top">
                  <button
                    type="button"
                    onClick={() => {
                      resetOne(action.id);
                      if (capturing === action.id) setCapturing(null);
                      if (conflict?.action === action.id) setConflict(null);
                    }}
                    disabled={!hasOverride}
                    aria-label={`Reset ${action.label} to ${bindingLabel(action.defaultBinding)}`}
                    className="inline-flex h-8 w-8 cursor-pointer items-center justify-center rounded-md text-[hsl(var(--muted-foreground))] transition-colors hover:bg-[hsl(var(--accent))] hover:text-[hsl(var(--foreground))] focus-visible:outline-none disabled:cursor-default disabled:opacity-30 disabled:hover:bg-transparent"
                  >
                    <RotateCcw className="h-3.5 w-3.5" strokeWidth={1.75} />
                  </button>
                </Tooltip>
              </div>
            </li>
          );
        })}
      </ul>

      {conflict && conflictAction && conflictOwner && (
        <div
          role="alert"
          className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-amber-500/30 bg-amber-500/10 px-3 py-2 text-xs text-amber-600 dark:text-amber-300"
        >
          <span className="flex min-w-0 items-center gap-1.5">
            <TriangleAlert className="h-3.5 w-3.5 shrink-0" strokeWidth={1.75} />
            <span>
              <span className="font-medium">{bindingLabel(conflict.binding)}</span> is already used
              by <span className="font-medium">{conflictOwner.label}</span>. Replace it for{" "}
              <span className="font-medium">{conflictAction.label}</span>?{" "}
              {conflictOwner.label} will be unbound until you give it another key or reset it.
            </span>
          </span>
          <span className="flex shrink-0 items-center gap-1.5">
            <Button type="button" size="sm" variant="default" onClick={replaceConflict}>
              Replace
            </Button>
            <Button
              type="button"
              size="sm"
              variant="outline"
              onClick={() => setConflict(null)}
            >
              Cancel
            </Button>
          </span>
        </div>
      )}
    </section>
  );
}
