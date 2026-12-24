import { useCallback, useMemo, useRef, useState } from "react";
import { Check, ChevronDown, Mouse, RotateCcw } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Popover } from "@/components/ui/popover";
import { Tooltip } from "@/components/ui/tooltip";
import { cn } from "@/lib/utils";
import {
  PLAYER_MOUSE_ACTIONS,
  PLAYER_MOUSE_ACTION_GROUPS,
  PLAYER_MOUSE_DEFAULTS,
  PLAYER_MOUSE_GESTURES,
  mouseActionById,
  resolveMouseKeymap,
  type PlayerMouseActionId,
  type PlayerMouseGesture,
} from "@/lib/player/mouse";

interface PlayerMouseSettingsProps {
  /** Stored full mapping (gesture id → action id); missing values use the defaults. */
  overrides: Record<string, string>;
  /** Called with the full mapping whenever a gesture changes. */
  onChange: (next: Record<string, string>) => void;
}

interface MouseActionSelectProps {
  value: PlayerMouseActionId;
  onChange: (next: PlayerMouseActionId) => void;
  ariaLabel: string;
}

/**
 * Custom grouped dropdown for one gesture's action. Built on the app's
 * `Popover` so it matches the rest of the UI instead of the OS-native select
 * menu, and keeps the action groups as headings.
 */
function MouseActionSelect({ value, onChange, ariaLabel }: MouseActionSelectProps) {
  const [open, setOpen] = useState(false);
  const triggerRef = useRef<HTMLButtonElement | null>(null);

  return (
    <>
      <button
        ref={triggerRef}
        type="button"
        onClick={() => setOpen((prev) => !prev)}
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-label={ariaLabel}
        className="inline-flex h-8 w-52 cursor-pointer items-center justify-between gap-2 rounded-lg border border-[hsl(var(--border))] bg-[hsl(var(--card))] px-2.5 text-xs font-medium text-[hsl(var(--foreground))] transition-colors hover:bg-[hsl(var(--accent))] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[hsl(var(--ring))]"
      >
        <span className="truncate">{mouseActionById(value).label}</span>
        <ChevronDown
          className={cn(
            "h-3.5 w-3.5 shrink-0 opacity-60 transition-transform",
            open && "rotate-180",
          )}
          strokeWidth={1.75}
        />
      </button>
      <Popover
        open={open}
        onClose={() => setOpen(false)}
        anchorRef={triggerRef}
        width="anchor"
        align="end"
        ariaLabel={ariaLabel}
      >
        <div role="listbox" aria-label={ariaLabel} className="flex flex-col">
          {PLAYER_MOUSE_ACTION_GROUPS.map((group) => (
            <div
              key={group}
              role="group"
              aria-label={group}
              className="py-1 first:pt-0 last:pb-0"
            >
              <div className="px-2 pb-1 pt-1.5 text-[10px] font-semibold uppercase tracking-wider text-[hsl(var(--muted-foreground))]">
                {group}
              </div>
              {PLAYER_MOUSE_ACTIONS.filter((item) => item.group === group).map((item) => {
                const selected = item.id === value;
                return (
                  <button
                    key={item.id}
                    type="button"
                    role="option"
                    aria-selected={selected}
                    onClick={() => {
                      onChange(item.id);
                      setOpen(false);
                    }}
                    className={cn(
                      "flex w-full cursor-pointer items-center justify-between gap-2 rounded-md px-2 py-1.5 text-left text-xs transition-colors focus-visible:outline-none",
                      selected
                        ? "bg-white/10 text-white"
                        : "text-zinc-300 hover:bg-white/[0.06] hover:text-white",
                    )}
                  >
                    <span className="truncate">{item.label}</span>
                    {selected && (
                      <Check className="h-3.5 w-3.5 shrink-0 text-emerald-400" strokeWidth={2} />
                    )}
                  </button>
                );
              })}
            </div>
          ))}
        </div>
      </Popover>
    </>
  );
}

/**
 * E1: remap what each mouse / wheel gesture does over the video area. Unlike
 * keyboard shortcuts, gestures do not conflict with each other, so every row
 * is a plain dropdown. Changes flow into the normal debounced Settings save
 * and reach an open player window right away.
 */
export function PlayerMouseSettings({ overrides, onChange }: PlayerMouseSettingsProps) {
  const keymap = useMemo(() => resolveMouseKeymap(overrides), [overrides]);
  const overridesRef = useRef(overrides);
  overridesRef.current = overrides;

  const setGesture = useCallback(
    (gesture: PlayerMouseGesture, action: PlayerMouseActionId) => {
      onChange({ ...resolveMouseKeymap(overridesRef.current), [gesture]: action });
    },
    [onChange],
  );

  const resetOne = useCallback(
    (gesture: PlayerMouseGesture) => {
      onChange({
        ...resolveMouseKeymap(overridesRef.current),
        [gesture]: PLAYER_MOUSE_DEFAULTS[gesture],
      });
    },
    [onChange],
  );

  const resetAll = useCallback(() => {
    onChange({ ...PLAYER_MOUSE_DEFAULTS });
  }, [onChange]);

  const customCount = PLAYER_MOUSE_GESTURES.filter(
    (gesture) => keymap[gesture.id] !== gesture.defaultAction,
  ).length;

  return (
    <section className="space-y-3">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="space-y-1">
          <h2 className="flex items-center gap-2 text-xs font-semibold uppercase tracking-wider text-[hsl(var(--muted-foreground))]">
            <Mouse className="h-3.5 w-3.5 shrink-0" strokeWidth={1.5} />
            Player Mouse &amp; Wheel
          </h2>
          <p className="text-xs text-[hsl(var(--muted-foreground))]">
            What clicks and wheel scrolling over the video do in the built-in player. A
            single click acts right away on release; a double-click also fires its own
            action on the second click. A left-drag still moves the window. Changes save
            automatically and reach an open player window right away.
          </p>
        </div>
        <Button
          type="button"
          size="sm"
          variant="outline"
          onClick={resetAll}
          disabled={customCount === 0}
          className="shrink-0"
        >
          <RotateCcw className="mr-1 h-3.5 w-3.5" strokeWidth={1.75} />
          Restore defaults
        </Button>
      </div>

      <ul className="divide-y divide-[hsl(var(--border))] rounded-xl border border-[hsl(var(--border))]">
        {PLAYER_MOUSE_GESTURES.map((gesture) => {
          const action = keymap[gesture.id];
          const def = mouseActionById(gesture.defaultAction);
          const changed = action !== gesture.defaultAction;
          return (
            <li
              key={gesture.id}
              className="flex flex-wrap items-center justify-between gap-3 px-3 py-2"
            >
              <div className="min-w-0">
                <div className="text-[13px] font-medium">{gesture.label}</div>
                <p className="text-xs text-[hsl(var(--muted-foreground))]">
                  {mouseActionById(action).hint}
                </p>
              </div>
              <div className="flex shrink-0 items-center gap-1.5">
                <MouseActionSelect
                  value={action}
                  onChange={(next) => setGesture(gesture.id, next)}
                  ariaLabel={`Action for ${gesture.label}`}
                />
                <Tooltip content={`Reset to ${def.label}`} side="top">
                  <button
                    type="button"
                    onClick={() => resetOne(gesture.id)}
                    disabled={!changed}
                    aria-label={`Reset ${gesture.label} to ${def.label}`}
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
    </section>
  );
}
