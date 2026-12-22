/**
 * Built-in player keyboard shortcuts (D1).
 *
 * Bindings are canonical strings built from the physical `KeyboardEvent.code`
 * (layout-independent: pressing the key labelled C on a non-Latin layout still
 * gives `KeyC`) plus optional modifiers, e.g. `Space`, `ArrowLeft`, `Ctrl+KeyC`.
 *
 * Storage: `AppSettings.player_shortcuts` holds only the user's overrides
 * (`{ [actionId]: binding }`). Anything missing or invalid falls back to the
 * default binding; two actions can never share the same binding.
 */

export type PlayerActionId =
  | "play-pause"
  | "seek-back-5"
  | "seek-forward-5"
  | "seek-back-10"
  | "seek-forward-10"
  | "volume-up"
  | "volume-down"
  | "toggle-mute"
  | "toggle-fullscreen"
  | "cycle-subtitles"
  | "toggle-audio-menu"
  | "show-shortcuts"
  | "next-episode"
  | "prev-episode"
  | "stop";

export interface PlayerAction {
  id: PlayerActionId;
  label: string;
  /** One-line explanation shown in the Settings remap list. */
  hint: string;
  /** Canonical default binding (see the module comment). */
  defaultBinding: string;
  /** Holding the key keeps repeating the action (seeking / volume). */
  repeatable: boolean;
}

export const PLAYER_ACTIONS: readonly PlayerAction[] = [
  {
    id: "play-pause",
    label: "Play / Pause",
    hint: "Toggle playback. Does not change the title's status.",
    defaultBinding: "Space",
    repeatable: false,
  },
  {
    id: "seek-back-5",
    label: "Back 5 seconds",
    hint: "Jump back a little.",
    defaultBinding: "ArrowLeft",
    repeatable: true,
  },
  {
    id: "seek-forward-5",
    label: "Forward 5 seconds",
    hint: "Jump forward a little.",
    defaultBinding: "ArrowRight",
    repeatable: true,
  },
  {
    id: "seek-back-10",
    label: "Back 10 seconds",
    hint: "Jump back the same step as the footer button.",
    defaultBinding: "KeyJ",
    repeatable: true,
  },
  {
    id: "seek-forward-10",
    label: "Forward 10 seconds",
    hint: "Jump forward the same step as the footer button.",
    defaultBinding: "KeyL",
    repeatable: true,
  },
  {
    id: "volume-up",
    label: "Volume up",
    hint: "Raise the volume by 5%.",
    defaultBinding: "ArrowUp",
    repeatable: true,
  },
  {
    id: "volume-down",
    label: "Volume down",
    hint: "Lower the volume by 5%.",
    defaultBinding: "ArrowDown",
    repeatable: true,
  },
  {
    id: "toggle-mute",
    label: "Mute / Unmute",
    hint: "Toggle sound.",
    defaultBinding: "KeyM",
    repeatable: false,
  },
  {
    id: "toggle-fullscreen",
    label: "Toggle fullscreen",
    hint: "Enter or leave fullscreen. Header and footer only auto-hide in fullscreen.",
    defaultBinding: "KeyF",
    repeatable: false,
  },
  {
    id: "cycle-subtitles",
    label: "Cycle subtitles",
    hint: "Move to the next subtitle track, then off. Matches the C shortcut from C2.",
    defaultBinding: "KeyC",
    repeatable: false,
  },
  {
    id: "toggle-audio-menu",
    label: "Audio tracks menu",
    hint: "Open or close the list of audio tracks for the current video.",
    defaultBinding: "KeyV",
    repeatable: false,
  },
  {
    id: "show-shortcuts",
    label: "Shortcuts panel",
    hint: "Open or close the shortcuts panel (keys, mouse and wheel). F1 or ? by default.",
    defaultBinding: "F1",
    repeatable: false,
  },
  {
    id: "next-episode",
    label: "Next episode",
    hint: "TV episodes only; uses the next episode on disk.",
    defaultBinding: "KeyN",
    repeatable: false,
  },
  {
    id: "prev-episode",
    label: "Previous episode",
    hint: "TV episodes only; uses the previous episode on disk.",
    defaultBinding: "Shift+KeyN",
    repeatable: false,
  },
  {
    id: "stop",
    label: "Stop (back to the start)",
    hint: "Clear the bookmark and stop at the beginning — same as the Stop button.",
    defaultBinding: "Home",
    repeatable: false,
  },
];

/** Overrides as stored in settings: action id → canonical binding. */
export type ShortcutOverrides = Record<string, string>;

/** Effective binding for every action (`""` = unbound, e.g. displaced by a conflict). */
export type Keymap = Record<PlayerActionId, string>;

/** Minimal KeyboardEvent shape the matcher needs (so checks can run without a DOM). */
export interface ShortcutEventLike {
  code: string;
  ctrlKey?: boolean;
  altKey?: boolean;
  shiftKey?: boolean;
  metaKey?: boolean;
  repeat?: boolean;
}

const MODIFIER_ORDER = ["Ctrl", "Alt", "Shift", "Meta"] as const;
type Modifier = (typeof MODIFIER_ORDER)[number];

const MODIFIER_ALIASES: Record<string, Modifier> = {
  ctrl: "Ctrl",
  control: "Ctrl",
  alt: "Alt",
  option: "Alt",
  shift: "Shift",
  meta: "Meta",
  win: "Meta",
  cmd: "Meta",
  super: "Meta",
};

const KEY_CODE_PATTERN =
  /^(?:Key[A-Z]|Digit[0-9]|F(?:[1-9]|1[0-2])|Arrow(?:Left|Right|Up|Down)|Space|Home|End|PageUp|PageDown|Insert|Delete|Backspace|Enter|Escape|Tab|Minus|Equal|BracketLeft|BracketRight|Backslash|Semicolon|Quote|Comma|Period|Slash|Backquote|Numpad[0-9])$/;

const KEY_ALIASES: Record<string, string> = {
  space: "Space",
  spacebar: "Space",
  left: "ArrowLeft",
  right: "ArrowRight",
  up: "ArrowUp",
  down: "ArrowDown",
  home: "Home",
  end: "End",
  pageup: "PageUp",
  pgup: "PageUp",
  pagedown: "PageDown",
  pgdn: "PageDown",
  insert: "Insert",
  ins: "Insert",
  delete: "Delete",
  del: "Delete",
  backspace: "Backspace",
  enter: "Enter",
  return: "Enter",
  escape: "Escape",
  esc: "Escape",
  tab: "Tab",
  minus: "Minus",
  equal: "Equal",
  comma: "Comma",
  period: "Period",
  slash: "Slash",
  semicolon: "Semicolon",
  quote: "Quote",
  bracketleft: "BracketLeft",
  bracketright: "BracketRight",
  backslash: "Backslash",
  backquote: "Backquote",
};

function canonicalKeyCode(token: string): string | null {
  const raw = token.trim();
  if (!raw) return null;
  // Single characters first ("c" → KeyC, "5" → Digit5).
  if (raw.length === 1) {
    if (/[a-z]/i.test(raw)) return `Key${raw.toUpperCase()}`;
    if (/[0-9]/.test(raw)) return `Digit${raw}`;
  }
  const aliased = KEY_ALIASES[raw.toLowerCase()];
  if (aliased) return aliased;
  const fn = /^f([0-9]{1,2})$/i.exec(raw);
  if (fn) {
    const n = Number(fn[1]);
    if (n >= 1 && n <= 12) return `F${n}`;
    return null;
  }
  const keyLetter = /^key([a-z])$/i.exec(raw);
  if (keyLetter) return `Key${keyLetter[1].toUpperCase()}`;
  const digit = /^digit([0-9])$/i.exec(raw);
  if (digit) return `Digit${digit[1]}`;
  if (KEY_CODE_PATTERN.test(raw)) return raw;
  // Case-insensitive names for the remaining named keys (arrowleft, numpad4…).
  const lower = raw.toLowerCase();
  for (const suffix of ["ArrowLeft", "ArrowRight", "ArrowUp", "ArrowDown", "PageUp", "PageDown", "Insert", "Delete", "Backspace", "Enter", "Escape", "Space", "Home", "End", "Tab", "Minus", "Equal", "BracketLeft", "BracketRight", "Backslash", "Semicolon", "Quote", "Comma", "Period", "Slash", "Backquote"]) {
    if (lower === suffix.toLowerCase()) return suffix;
  }
  const numpad = /^numpad([0-9])$/i.exec(raw);
  if (numpad) return `Numpad${numpad[1]}`;
  return null;
}

export function isKeyCode(code: string): boolean {
  return KEY_CODE_PATTERN.test(code);
}

/**
 * Turns a raw binding string (from settings or the capture UI) into its
 * canonical form, or `null` when it is not a usable key combination.
 * Modifiers are ordered Ctrl, Alt, Shift, Meta and duplicates are dropped.
 */
export function normalizeBinding(raw: string | null | undefined): string | null {
  if (typeof raw !== "string") return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;
  const tokens = trimmed.split("+").map((part) => part.trim());
  if (tokens.length === 0) return null;
  const keyToken = tokens[tokens.length - 1];
  const modifiers = new Set<Modifier>();
  for (const token of tokens.slice(0, -1)) {
    if (!token) return null;
    const mod = MODIFIER_ALIASES[token.toLowerCase()];
    if (!mod) return null;
    modifiers.add(mod);
  }
  if (keyToken === "" || MODIFIER_ALIASES[keyToken.toLowerCase()]) return null;
  const code = canonicalKeyCode(keyToken);
  if (!code || !isKeyCode(code)) return null;
  const ordered = MODIFIER_ORDER.filter((mod) => modifiers.has(mod));
  return ordered.length > 0 ? `${ordered.join("+")}+${code}` : code;
}

/**
 * Binding of a keyboard event, or `null` for events that are not a usable
 * shortcut (bare modifier presses, IME/unknown keys). Uses the physical `code`.
 */
export function bindingFromEvent(event: ShortcutEventLike): string | null {
  if (!event || typeof event.code !== "string" || !isKeyCode(event.code)) return null;
  const modifiers: Modifier[] = [];
  if (event.ctrlKey) modifiers.push("Ctrl");
  if (event.altKey) modifiers.push("Alt");
  if (event.shiftKey) modifiers.push("Shift");
  if (event.metaKey) modifiers.push("Meta");
  return modifiers.length > 0 ? `${modifiers.join("+")}+${event.code}` : event.code;
}

/** Merges stored overrides onto the defaults. Overrides win; conflicts unbound the loser. */
export function resolveKeymap(overrides?: ShortcutOverrides | null): Keymap {
  const keymap = {} as Keymap;
  const used = new Set<string>();
  // Overrides first so a custom binding always beats a default.
  if (overrides && typeof overrides === "object") {
    for (const action of PLAYER_ACTIONS) {
      const binding = normalizeBinding(overrides[action.id]);
      if (!binding || used.has(binding)) continue;
      keymap[action.id] = binding;
      used.add(binding);
    }
  }
  for (const action of PLAYER_ACTIONS) {
    if (keymap[action.id]) continue;
    const fallback = normalizeBinding(action.defaultBinding) ?? "";
    if (fallback && !used.has(fallback)) {
      keymap[action.id] = fallback;
      used.add(fallback);
    } else {
      keymap[action.id] = "";
    }
  }
  return keymap;
}

/** The action bound to `binding` (optionally ignoring one action, for capture checks). */
export function actionForBinding(
  binding: string | null | undefined,
  keymap: Keymap,
  exclude?: PlayerActionId,
): PlayerActionId | null {
  const canonical = normalizeBinding(binding);
  if (!canonical) return null;
  for (const action of PLAYER_ACTIONS) {
    if (action.id === exclude) continue;
    if (keymap[action.id] === canonical) return action.id;
  }
  return null;
}

/** The action a key event should trigger, or `null` when nothing is bound to it. */
export function actionForEvent(
  event: ShortcutEventLike,
  keymap: Keymap,
): PlayerActionId | null {
  const binding = bindingFromEvent(event);
  if (!binding) return null;
  return actionForBinding(binding, keymap);
}

/** True while the user is typing into a field (shortcuts must stay quiet then). */
export function isTypingTarget(target: unknown): boolean {
  if (!target || typeof target !== "object") return false;
  const el = target as { tagName?: unknown; isContentEditable?: unknown };
  const tag = typeof el.tagName === "string" ? el.tagName.toUpperCase() : "";
  if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT") return true;
  return el.isContentEditable === true;
}

const KEY_LABELS: Record<string, string> = {
  Space: "Space",
  ArrowLeft: "←",
  ArrowRight: "→",
  ArrowUp: "↑",
  ArrowDown: "↓",
  Home: "Home",
  End: "End",
  PageUp: "PgUp",
  PageDown: "PgDn",
  Insert: "Ins",
  Delete: "Del",
  Backspace: "Backspace",
  Enter: "Enter",
  Escape: "Esc",
  Tab: "Tab",
  Minus: "−",
  Equal: "=",
  BracketLeft: "[",
  BracketRight: "]",
  Backslash: "\\",
  Semicolon: ";",
  Quote: "'",
  Comma: ",",
  Period: ".",
  Slash: "/",
  Backquote: "`",
};

const MODIFIER_LABELS: Record<Modifier, string> = {
  Ctrl: "Ctrl",
  Alt: "Alt",
  Shift: "Shift",
  Meta: "Win",
};

/** Human-readable label for a canonical binding, e.g. `Shift+ArrowLeft` → `Shift + ←`. */
export function bindingLabel(binding: string): string {
  const canonical = normalizeBinding(binding);
  if (!canonical) return "Unbound";
  const parts = canonical.split("+");
  const code = parts[parts.length - 1];
  const mods = parts
    .slice(0, -1)
    .map((part) => MODIFIER_LABELS[part as Modifier] ?? part);
  let keyLabel: string;
  if (KEY_LABELS[code]) keyLabel = KEY_LABELS[code];
  else if (code.startsWith("Key")) keyLabel = code.slice(3);
  else if (code.startsWith("Digit")) keyLabel = code.slice(5);
  else if (code.startsWith("Numpad")) keyLabel = `Num ${code.slice(6)}`;
  else keyLabel = code;
  return [...mods, keyLabel].join(" + ");
}
