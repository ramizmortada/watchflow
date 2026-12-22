/**
 * Built-in player mouse & wheel bindings (E1).
 *
 * Every gesture over the native video area is detected in Rust (layout B puts
 * the host above the webview) and emitted as `player://mouse-action` with the
 * gesture id below. This module maps each gesture to one action from a single
 * shared catalog; Settings stores the full mapping in
 * `AppSettings.player_mouse_buttons`.
 */

export type PlayerMouseGesture =
  | "left"
  | "double"
  | "right"
  | "middle"
  | "back"
  | "forward"
  | "wheel-up"
  | "wheel-down";

export type PlayerMouseActionGroup =
  | "Playback"
  | "Panels"
  | "Episodes"
  | "Seek"
  | "Nothing";

export type PlayerMouseActionId =
  | "nothing"
  | "play-pause"
  | "toggle-fullscreen"
  | "volume-up"
  | "volume-down"
  | "toggle-mute"
  | "cycle-subtitles"
  | "stop"
  | "subtitles-panel"
  | "playback-panel"
  | "chapters-panel"
  | "playlist-panel"
  | "show-shortcuts"
  | "next-episode"
  | "prev-episode"
  | "seek-back-5"
  | "seek-forward-5"
  | "seek-back-10"
  | "seek-forward-10";

export interface PlayerMouseGestureDef {
  id: PlayerMouseGesture;
  label: string;
  /** Default action id for this gesture. */
  defaultAction: PlayerMouseActionId;
}

export interface PlayerMouseActionDef {
  id: PlayerMouseActionId;
  label: string;
  group: PlayerMouseActionGroup;
  hint: string;
}

/** Rows in Settings (and the Shortcuts panel), in display order. */
export const PLAYER_MOUSE_GESTURES: readonly PlayerMouseGestureDef[] = [
  { id: "left", label: "Left click", defaultAction: "play-pause" },
  { id: "double", label: "Double-click", defaultAction: "toggle-fullscreen" },
  { id: "right", label: "Right click", defaultAction: "playback-panel" },
  { id: "middle", label: "Middle click", defaultAction: "nothing" },
  { id: "back", label: "Back button (X1)", defaultAction: "nothing" },
  { id: "forward", label: "Forward button (X2)", defaultAction: "nothing" },
  { id: "wheel-up", label: "Wheel up", defaultAction: "volume-up" },
  { id: "wheel-down", label: "Wheel down", defaultAction: "volume-down" },
];

/** One shared action catalog offered for every gesture. */
export const PLAYER_MOUSE_ACTIONS: readonly PlayerMouseActionDef[] = [
  {
    id: "play-pause",
    label: "Play / Pause",
    group: "Playback",
    hint: "Toggle playback.",
  },
  {
    id: "toggle-fullscreen",
    label: "Toggle fullscreen",
    group: "Playback",
    hint: "Enter or leave fullscreen; in the mini player it restores the window.",
  },
  {
    id: "volume-up",
    label: "Volume up",
    group: "Playback",
    hint: "Raise the volume by 5%.",
  },
  {
    id: "volume-down",
    label: "Volume down",
    group: "Playback",
    hint: "Lower the volume by 5%.",
  },
  {
    id: "toggle-mute",
    label: "Mute / Unmute",
    group: "Playback",
    hint: "Toggle sound.",
  },
  {
    id: "cycle-subtitles",
    label: "Cycle subtitles",
    group: "Playback",
    hint: "Move to the next subtitle track, then off.",
  },
  {
    id: "stop",
    label: "Stop (back to the start)",
    group: "Playback",
    hint: "Clear the bookmark and stop at the beginning.",
  },
  {
    id: "subtitles-panel",
    label: "Subtitles panel",
    group: "Panels",
    hint: "Open or toggle the Subtitles panel.",
  },
  {
    id: "playback-panel",
    label: "Playback panel",
    group: "Panels",
    hint: "Open or toggle the Playback panel (audio, speed, seek, screenshots).",
  },
  {
    id: "chapters-panel",
    label: "Chapters panel",
    group: "Panels",
    hint: "Open or toggle the chapter list (only when the file has chapters).",
  },
  {
    id: "playlist-panel",
    label: "Playlist panel",
    group: "Panels",
    hint: "Open or toggle the TV episode playlist.",
  },
  {
    id: "show-shortcuts",
    label: "Shortcuts panel",
    group: "Panels",
    hint: "Open or toggle the Shortcuts panel.",
  },
  {
    id: "next-episode",
    label: "Next episode",
    group: "Episodes",
    hint: "Play the next TV episode on disk.",
  },
  {
    id: "prev-episode",
    label: "Previous episode",
    group: "Episodes",
    hint: "Play the previous TV episode on disk.",
  },
  {
    id: "seek-back-5",
    label: "Back 5 seconds",
    group: "Seek",
    hint: "Jump back a little.",
  },
  {
    id: "seek-forward-5",
    label: "Forward 5 seconds",
    group: "Seek",
    hint: "Jump forward a little.",
  },
  {
    id: "seek-back-10",
    label: "Back 10 seconds",
    group: "Seek",
    hint: "Jump back the same step as the footer button.",
  },
  {
    id: "seek-forward-10",
    label: "Forward 10 seconds",
    group: "Seek",
    hint: "Jump forward the same step as the footer button.",
  },
  {
    id: "nothing",
    label: "Nothing",
    group: "Nothing",
    hint: "Click does nothing; left-drag still moves the window.",
  },
];

/** Group order used by the Settings select. */
export const PLAYER_MOUSE_ACTION_GROUPS: readonly PlayerMouseActionGroup[] = [
  "Playback",
  "Panels",
  "Episodes",
  "Seek",
  "Nothing",
];

/** Stored mapping: gesture id → action id (full mapping when saved). */
export type MouseKeymap = Record<PlayerMouseGesture, PlayerMouseActionId>;

/** Default action of every gesture. */
export const PLAYER_MOUSE_DEFAULTS: Readonly<MouseKeymap> = Object.fromEntries(
  PLAYER_MOUSE_GESTURES.map((gesture) => [gesture.id, gesture.defaultAction]),
) as MouseKeymap;

const GESTURE_IDS = new Set<string>(PLAYER_MOUSE_GESTURES.map((gesture) => gesture.id));
const ACTION_IDS = new Set<string>(PLAYER_MOUSE_ACTIONS.map((action) => action.id));

export function isPlayerMouseGesture(value: unknown): value is PlayerMouseGesture {
  return typeof value === "string" && GESTURE_IDS.has(value);
}

export function isPlayerMouseAction(value: unknown): value is PlayerMouseActionId {
  return typeof value === "string" && ACTION_IDS.has(value);
}

/** Merges stored overrides onto the defaults; invalid values fall back to the default. */
export function resolveMouseKeymap(
  overrides?: Partial<Record<string, string>> | null,
): MouseKeymap {
  const keymap: MouseKeymap = { ...PLAYER_MOUSE_DEFAULTS };
  if (!overrides || typeof overrides !== "object") return keymap;
  for (const gesture of PLAYER_MOUSE_GESTURES) {
    const value = overrides[gesture.id];
    if (isPlayerMouseAction(value)) keymap[gesture.id] = value;
  }
  return keymap;
}

export function mouseActionById(id: PlayerMouseActionId): PlayerMouseActionDef {
  return PLAYER_MOUSE_ACTIONS.find((action) => action.id === id) ?? PLAYER_MOUSE_ACTIONS[PLAYER_MOUSE_ACTIONS.length - 1];
}

export function mouseGestureById(id: PlayerMouseGesture): PlayerMouseGestureDef {
  return PLAYER_MOUSE_GESTURES.find((gesture) => gesture.id === id) ?? PLAYER_MOUSE_GESTURES[0];
}

export function mouseActionLabel(id: PlayerMouseActionId): string {
  return mouseActionById(id).label;
}
