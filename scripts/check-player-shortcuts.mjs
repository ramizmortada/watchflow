// D1 matcher check: runs the pure shortcut logic in `src/lib/player/shortcuts.ts`
// with Node's built-in TypeScript type stripping (no test runner needed).
// Usage: npm run check:shortcuts
import {
  PLAYER_ACTIONS,
  actionForBinding,
  actionForEvent,
  bindingFromEvent,
  bindingLabel,
  isTypingTarget,
  normalizeBinding,
  resolveKeymap,
} from "../src/lib/player/shortcuts.ts";
import {
  PLAYER_MOUSE_ACTIONS,
  PLAYER_MOUSE_ACTION_GROUPS,
  PLAYER_MOUSE_DEFAULTS,
  PLAYER_MOUSE_GESTURES,
  isPlayerMouseAction,
  isPlayerMouseGesture,
  mouseActionById,
  mouseActionLabel,
  resolveMouseKeymap,
} from "../src/lib/player/mouse.ts";

let passed = 0;
function eq(actual, expected, label) {
  const a = JSON.stringify(actual);
  const e = JSON.stringify(expected);
  if (a !== e) {
    console.error(`FAIL ${label}\n  expected ${e}\n  actual   ${a}`);
    process.exit(1);
  }
  passed += 1;
}

// Defaults: one binding per action, unique, all valid, ids match the Rust list.
eq(PLAYER_ACTIONS.length, 15, "action count");
eq(
  PLAYER_ACTIONS.map((a) => a.id),
  [
    "play-pause",
    "seek-back-5",
    "seek-forward-5",
    "seek-back-10",
    "seek-forward-10",
    "volume-up",
    "volume-down",
    "toggle-mute",
    "toggle-fullscreen",
    "cycle-subtitles",
    "toggle-audio-menu",
    "show-shortcuts",
    "next-episode",
    "prev-episode",
    "stop",
  ],
  "action ids",
);
const defaults = resolveKeymap();
eq(defaults["play-pause"], "Space", "default play-pause");
eq(defaults["seek-back-5"], "ArrowLeft", "default back 5");
eq(defaults["seek-forward-5"], "ArrowRight", "default forward 5");
eq(defaults["seek-back-10"], "KeyJ", "default back 10");
eq(defaults["seek-forward-10"], "KeyL", "default forward 10");
eq(defaults["volume-up"], "ArrowUp", "default volume up");
eq(defaults["volume-down"], "ArrowDown", "default volume down");
eq(defaults["toggle-mute"], "KeyM", "default mute");
eq(defaults["toggle-fullscreen"], "KeyF", "default fullscreen");
eq(defaults["cycle-subtitles"], "KeyC", "default subtitles");
eq(defaults["toggle-audio-menu"], "KeyV", "default audio menu");
eq(defaults["show-shortcuts"], "F1", "default shortcuts panel (D3/E3)");
eq(defaults["next-episode"], "KeyN", "default next episode (E5)");
eq(defaults["prev-episode"], "Shift+KeyN", "default previous episode (E5)");
eq(defaults["stop"], "Home", "default stop");
eq(new Set(Object.values(defaults)).size, PLAYER_ACTIONS.length, "defaults unique");

// Event → action (physical code, plain keys).
eq(actionForEvent({ code: "Space" }, defaults), "play-pause", "Space → play-pause");
eq(actionForEvent({ code: "ArrowLeft" }, defaults), "seek-back-5", "← → back 5");
eq(actionForEvent({ code: "ArrowRight" }, defaults), "seek-forward-5", "→ → forward 5");
eq(actionForEvent({ code: "KeyJ" }, defaults), "seek-back-10", "J → back 10");
eq(actionForEvent({ code: "KeyL" }, defaults), "seek-forward-10", "L → forward 10");
eq(actionForEvent({ code: "ArrowUp" }, defaults), "volume-up", "↑ → volume up");
eq(actionForEvent({ code: "ArrowDown" }, defaults), "volume-down", "↓ → volume down");
eq(actionForEvent({ code: "KeyM" }, defaults), "toggle-mute", "M → mute");
eq(actionForEvent({ code: "KeyF" }, defaults), "toggle-fullscreen", "F → fullscreen");
eq(actionForEvent({ code: "KeyC" }, defaults), "cycle-subtitles", "C → subtitles");
eq(actionForEvent({ code: "KeyV" }, defaults), "toggle-audio-menu", "V → audio menu");
eq(actionForEvent({ code: "F1" }, defaults), "show-shortcuts", "F1 → shortcuts panel");
eq(actionForEvent({ code: "KeyN" }, defaults), "next-episode", "N → next episode");
eq(actionForEvent({ code: "KeyN", shiftKey: true }, defaults), "prev-episode", "Shift+N → prev episode");
eq(actionForEvent({ code: "Home" }, defaults), "stop", "Home → stop");
// `?` is Shift+Slash on a US layout; it is not a keymap binding by default and
// is handled as an alias in the player window (so it never collides with F1).
eq(actionForEvent({ code: "Slash", shiftKey: true }, defaults), null, "Shift+/ not in keymap");

// Unbound keys and modified presses of plain defaults do nothing.
eq(actionForEvent({ code: "KeyZ" }, defaults), null, "unbound key");
eq(actionForEvent({ code: "ArrowLeft", shiftKey: true }, defaults), null, "Shift+← unbound");
eq(actionForEvent({ code: "KeyC", ctrlKey: true }, defaults), null, "Ctrl+C unbound");
eq(actionForEvent({ code: "KeyC", altKey: true }, defaults), null, "Alt+C unbound");
eq(actionForEvent({ code: "KeyC", metaKey: true }, defaults), null, "Meta+C unbound");
eq(actionForEvent({ code: "ShiftLeft" }, defaults), null, "bare modifier");
eq(actionForEvent({ code: "ShiftLeft", shiftKey: true }, defaults), null, "bare modifier (down)");
eq(actionForEvent({ code: "Unidentified" }, defaults), null, "unknown code");

// Binding normalisation and labels.
eq(normalizeBinding("Space"), "Space", "normalize Space");
eq(normalizeBinding("  c "), "KeyC", "normalize single letter");
eq(normalizeBinding("5"), "Digit5", "normalize single digit");
eq(normalizeBinding("left"), "ArrowLeft", "normalize arrow alias");
eq(normalizeBinding("ctrl+shift+c"), "Ctrl+Shift+KeyC", "normalize modifier order");
eq(normalizeBinding("shift+control+keyx"), "Ctrl+Shift+KeyX", "normalize modifier aliases");
eq(normalizeBinding("win+f1"), "Meta+F1", "normalize meta + F1");
eq(normalizeBinding("Ctrl+Ctrl+KeyA"), "Ctrl+KeyA", "dedupe modifiers");
for (const bad of ["", "   ", "Ctrl+", "Shift", "Key", "NotAKey", "Ctrl+Foo", "F13", null, undefined]) {
  eq(normalizeBinding(bad), null, `reject ${JSON.stringify(bad)}`);
}
eq(bindingFromEvent({ code: "KeyC" }), "KeyC", "event binding plain");
eq(bindingFromEvent({ code: "KeyC", ctrlKey: true, shiftKey: true }), "Ctrl+Shift+KeyC", "event binding mods");
eq(bindingFromEvent({ code: "ControlLeft", ctrlKey: true }), null, "event binding modifier only");
eq(bindingLabel("Space"), "Space", "label Space");
eq(bindingLabel("KeyC"), "C", "label KeyC");
eq(bindingLabel("ArrowLeft"), "←", "label ←");
eq(bindingLabel("Shift+ArrowLeft"), "Shift + ←", "label Shift+←");
eq(bindingLabel("Ctrl+Alt+Delete"), "Ctrl + Alt + Del", "label Ctrl+Alt+Del");
eq(bindingLabel("Meta+Digit5"), "Win + 5", "label Meta+5");
eq(bindingLabel("NotAKey"), "Unbound", "label invalid");

// Overrides: valid ones replace defaults; invalid ones are ignored.
const remapped = resolveKeymap({ "play-pause": "KeyK" });
eq(remapped["play-pause"], "KeyK", "override play-pause");
eq(remapped["cycle-subtitles"], "KeyC", "untouched default stays");
eq(actionForEvent({ code: "KeyK" }, remapped), "play-pause", "K → play-pause");
eq(actionForEvent({ code: "Space" }, remapped), null, "old Space unbound");
eq(actionForEvent({ code: "K" }, resolveKeymap({})), null, "non-code never matches");
eq(resolveKeymap({ "play-pause": "NotAKey" })["play-pause"], "Space", "invalid override ignored");
eq(resolveKeymap({ "not-an-action": "KeyZ" })["play-pause"], "Space", "unknown action ignored");

// Modified override: matches only with the exact modifiers.
// D3 actions can be overridden and lose their default like any other.
const d3Remap = resolveKeymap({ "toggle-audio-menu": "KeyA", "show-shortcuts": "F2" });
eq(d3Remap["toggle-audio-menu"], "KeyA", "override audio menu");
eq(d3Remap["show-shortcuts"], "F2", "override cheat-sheet");
eq(actionForEvent({ code: "KeyV" }, d3Remap), null, "old V unbound after override");
eq(actionForEvent({ code: "F1" }, d3Remap), null, "old F1 unbound after override");
eq(bindingLabel("F1"), "F1", "label F1");

const modded = resolveKeymap({ "cycle-subtitles": "ctrl+shift+KeyC" });
eq(modded["cycle-subtitles"], "Ctrl+Shift+KeyC", "modified override canonical");
eq(
  actionForEvent({ code: "KeyC", ctrlKey: true, shiftKey: true }, modded),
  "cycle-subtitles",
  "Ctrl+Shift+C matches",
);
eq(actionForEvent({ code: "KeyC" }, modded), null, "plain C no longer matches");
eq(actionForEvent({ code: "KeyC", ctrlKey: true }, modded), null, "Ctrl+C alone does not match");

// Conflicts: the override wins, the displaced action becomes unbound;
// duplicate overrides keep only the first action.
const conflict = resolveKeymap({ "play-pause": "KeyC" });
eq(conflict["play-pause"], "KeyC", "override claims KeyC");
eq(conflict["cycle-subtitles"], "", "displaced default unbound");
eq(actionForEvent({ code: "KeyC" }, conflict), "play-pause", "KeyC → play-pause");
const dup = resolveKeymap({ "play-pause": "KeyK", "toggle-mute": "KeyK" });
eq(dup["play-pause"], "KeyK", "first duplicate override kept");
eq(dup["toggle-mute"], "KeyM", "second duplicate override dropped, default kept");
eq(actionForBinding("KeyK", dup, "play-pause"), null, "exclude action when checking conflicts");
eq(actionForBinding("KeyK", dup), "play-pause", "conflict lookup finds the owner");
eq(actionForBinding("Shift+ArrowLeft", defaults), null, "unbound lookup");

// Typing guard.
eq(isTypingTarget({ tagName: "INPUT" }), true, "typing: input");
eq(isTypingTarget({ tagName: "input" }), true, "typing: input lowercase");
eq(isTypingTarget({ tagName: "TEXTAREA" }), true, "typing: textarea");
eq(isTypingTarget({ tagName: "SELECT" }), true, "typing: select");
eq(isTypingTarget({ tagName: "DIV", isContentEditable: true }), true, "typing: contenteditable");
eq(isTypingTarget({ tagName: "BUTTON" }), false, "typing: button is not typing");
eq(isTypingTarget({ tagName: "DIV" }), false, "typing: div");
eq(isTypingTarget(null), false, "typing: null");
eq(isTypingTarget(undefined), false, "typing: undefined");

// E1: mouse & wheel catalog, defaults and resolver (kept in sync with
// PLAYER_MOUSE_DEFAULTS / PLAYER_MOUSE_ACTIONS in src-tauri/src/models.rs).
eq(
  PLAYER_MOUSE_GESTURES.map((g) => g.id),
  ["left", "double", "right", "middle", "back", "forward", "wheel-up", "wheel-down"],
  "mouse gesture ids",
);
eq(PLAYER_MOUSE_GESTURES.length, 8, "mouse gesture count");
eq(
  PLAYER_MOUSE_ACTIONS.map((a) => a.id),
  [
    "play-pause",
    "toggle-fullscreen",
    "volume-up",
    "volume-down",
    "toggle-mute",
    "cycle-subtitles",
    "stop",
    "subtitles-panel",
    "playback-panel",
    "chapters-panel",
    "playlist-panel",
    "show-shortcuts",
    "next-episode",
    "prev-episode",
    "seek-back-5",
    "seek-forward-5",
    "seek-back-10",
    "seek-forward-10",
    "nothing",
  ],
  "mouse action ids",
);
eq(PLAYER_MOUSE_ACTIONS.length, 19, "mouse action count");
eq(
  PLAYER_MOUSE_GESTURES.map((g) => [g.id, g.defaultAction]),
  [
    ["left", "play-pause"],
    ["double", "toggle-fullscreen"],
    ["right", "playback-panel"],
    ["middle", "nothing"],
    ["back", "nothing"],
    ["forward", "nothing"],
    ["wheel-up", "volume-up"],
    ["wheel-down", "volume-down"],
  ],
  "mouse gesture defaults",
);
for (const gesture of PLAYER_MOUSE_GESTURES) {
  eq(PLAYER_MOUSE_DEFAULTS[gesture.id], gesture.defaultAction, `default map ${gesture.id}`);
  eq(isPlayerMouseAction(gesture.defaultAction), true, `default action valid ${gesture.id}`);
  eq(isPlayerMouseAction(PLAYER_MOUSE_ACTIONS.find((a) => a.id === gesture.defaultAction)?.id), true, `action listed ${gesture.id}`);
}
eq(new Set(PLAYER_MOUSE_GESTURES.map((g) => g.id)).size, 8, "gesture ids unique");
eq(new Set(PLAYER_MOUSE_ACTIONS.map((a) => a.id)).size, 19, "action ids unique");
for (const action of PLAYER_MOUSE_ACTIONS) {
  eq(PLAYER_MOUSE_ACTION_GROUPS.includes(action.group), true, `action group known ${action.id}`);
  eq(mouseActionById(action.id).id, action.id, `action lookup ${action.id}`);
}
eq(isPlayerMouseGesture("left"), true, "gesture lookup");
eq(isPlayerMouseGesture("wheel-up"), true, "gesture lookup wheel");
eq(isPlayerMouseGesture("side"), false, "unknown gesture rejected");
eq(isPlayerMouseAction("playlist-panel"), true, "mouse action lookup");
eq(isPlayerMouseAction("toggle-audio-menu"), false, "keyboard-only action rejected for mouse");
eq(isPlayerMouseAction(""), false, "empty mouse action rejected");
eq(mouseActionLabel("play-pause"), "Play / Pause", "mouse action label");
eq(mouseActionById("nothing").id, "nothing", "nothing action exists");
eq(mouseActionById("not-real").id, "nothing", "unknown action falls back to nothing");

const mouseDefaults = resolveMouseKeymap();
eq(mouseDefaults, PLAYER_MOUSE_DEFAULTS, "default mouse keymap");
const mouseRemap = resolveMouseKeymap({ left: "volume-up", "wheel-up": "next-episode" });
eq(mouseRemap.left, "volume-up", "mouse override left");
eq(mouseRemap["wheel-up"], "next-episode", "mouse override wheel-up");
eq(mouseRemap.double, "toggle-fullscreen", "untouched mouse default stays");
eq(resolveMouseKeymap({ left: "not-an-action" }).left, "play-pause", "invalid mouse action ignored");
eq(resolveMouseKeymap({ side: "stop" }).left, "play-pause", "unknown mouse gesture ignored");
eq(resolveMouseKeymap(null), PLAYER_MOUSE_DEFAULTS, "null mouse overrides use defaults");
eq(resolveMouseKeymap({ left: "nothing" }).left, "nothing", "nothing is a valid binding");

console.log(`player shortcuts check: ${passed} assertions passed`);
