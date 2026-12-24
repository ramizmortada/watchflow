// Player chrome bar protocol check (pure projection + action table, no test runner).
// Usage: npm run check:player-chrome
import {
  dispatchChromeAction,
  projectChromeBar,
  projectChromeHeader,
} from "../src/components/player/playerChrome.ts";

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
function ok(value, label) {
  if (!value) {
    console.error(`FAIL ${label}`);
    process.exit(1);
  }
  passed += 1;
}

// ----- header projection ----------------------------------------------------

{
  eq(
    projectChromeHeader({ title: "Movie.mkv", titleMediaItemId: null, isMaximized: false }),
    { title: "Movie.mkv", canOpenTitle: false, isMaximized: false },
    "header: null media item cannot open title",
  );
  eq(
    projectChromeHeader({ title: "Episode", titleMediaItemId: 42, isMaximized: true }),
    { title: "Episode", canOpenTitle: true, isMaximized: true },
    "header: numeric media item can open title",
  );
  eq(
    projectChromeHeader({ title: "Zero", titleMediaItemId: 0, isMaximized: false }).canOpenTitle,
    true,
    "header: id 0 is non-null so canOpenTitle is true",
  );
  eq(
    projectChromeHeader({ title: "", titleMediaItemId: undefined, isMaximized: false }),
    { title: "", canOpenTitle: false, isMaximized: false },
    "header: undefined media item cannot open title",
  );
}

// ----- bar projection -------------------------------------------------------

const SNAP = {
  paused: false,
  volume: 80,
  muted: false,
  speed: 1,
  positionMs: 1200,
  durationMs: 60000,
  buffering: false,
  cacheTimeMs: null,
  path: "C:/media/movie.mkv",
  eofReached: false,
  loaded: true,
  error: null,
  title: "Movie",
  playback: null,
  trackList: [],
  chapterList: [],
  sid: null,
  aid: null,
  subDelayMs: 0,
};
const CHAPTERS = [{ timeMs: 0, title: "Intro" }];

function sources(patch = {}) {
  return {
    snap: SNAP,
    positionMs: 1200,
    durationMs: 60000,
    bufferedMs: 30000,
    chapters: CHAPTERS,
    busyLabel: "Loading",
    dragOver: false,
    notice: "Subtitles: English",
    loadingFile: false,
    panel: null,
    hasPlaylist: true,
    showStartOver: true,
    streamStatus: null,
    streamBusy: false,
    ...patch,
  };
}

{
  eq(projectChromeBar(sources({ snap: null })), null, "bar: null snap projects null");
  eq(
    projectChromeBar(sources({ snap: null, dragOver: true })),
    null,
    "bar: null snap with dragOver still projects null",
  );

  const state = projectChromeBar(sources());
  eq(state.snap, SNAP, "bar: snap is passed through by identity");
  eq(state.positionMs, 1200, "bar: positionMs");
  eq(state.durationMs, 60000, "bar: durationMs");
  eq(state.bufferedMs, 30000, "bar: bufferedMs");
  eq(state.chapters, CHAPTERS, "bar: chapters passed through by identity");
  eq(state.busyLabel, "Loading", "bar: busyLabel");
  eq(state.notice, "Subtitles: English", "bar: notice");
  eq(state.loadingFile, false, "bar: loadingFile");
  eq(state.showPlaylist, true, "bar: showPlaylist mirrors hasPlaylist");
  eq(state.showStop, true, "bar: showStop mirrors showStartOver");
  eq(state.streamStatus, null, "bar: streamStatus");
  eq(state.streamBusy, false, "bar: streamBusy");

  eq(
    projectChromeBar(sources({ hasPlaylist: false, showStartOver: false })),
    {
      ...state,
      showPlaylist: false,
      showStop: false,
    },
    "bar: false playlist/start-over flags",
  );

  eq(
    projectChromeBar(sources({ notice: null })).notice,
    null,
    "bar: null notice stays null without dragOver",
  );
  eq(
    projectChromeBar(sources({ dragOver: true, notice: "Subtitles: English" })).notice,
    "Drop subtitle file to add it",
    "bar: dragOver overrides notice",
  );
  eq(
    projectChromeBar(sources({ dragOver: true, notice: null })).notice,
    "Drop subtitle file to add it",
    "bar: dragOver overrides null notice",
  );

  const streamStatus = { state: "downloading" };
  eq(
    projectChromeBar(sources({ streamStatus, streamBusy: true })),
    {
      ...state,
      streamStatus,
      streamBusy: true,
    },
    "bar: stream status/busy pass through",
  );

  const flagsFor = (panel) => {
    const s = projectChromeBar(sources({ panel }));
    return {
      subtitlesOpen: s.subtitlesOpen,
      playbackOpen: s.playbackOpen,
      playlistOpen: s.playlistOpen,
      chaptersOpen: s.chaptersOpen,
      shortcutsOpen: s.shortcutsOpen,
    };
  };
  const allClosed = {
    subtitlesOpen: false,
    playbackOpen: false,
    playlistOpen: false,
    chaptersOpen: false,
    shortcutsOpen: false,
  };
  eq(flagsFor(null), allClosed, "bar: no panel opens no flag");
  const panelFlags = {
    subtitles: "subtitlesOpen",
    playback: "playbackOpen",
    playlist: "playlistOpen",
    chapters: "chaptersOpen",
    shortcuts: "shortcutsOpen",
  };
  for (const [panel, flag] of Object.entries(panelFlags)) {
    const expected = { ...allClosed, [flag]: true };
    eq(flagsFor(panel), expected, `bar: panel ${panel} opens only ${flag}`);
  }
}

// ----- action dispatch ------------------------------------------------------

const ACTION_NAMES = [
  "toggle-play",
  "toggle-stream",
  "seek",
  "seek-by",
  "volume",
  "toggle-mute",
  "open-file",
  "toggle-subtitles",
  "toggle-playback",
  "toggle-playlist",
  "toggle-shortcuts",
  "toggle-chapters",
  "stop",
  "toggle-fullscreen",
  "mini",
  "minimize",
  "toggle-maximize",
  "close",
  "open-title",
  "dragging",
];

function makeHandlers() {
  const calls = [];
  const record = (name) => (...args) => calls.push([name, ...args]);
  return {
    calls,
    handlers: {
      togglePlay: record("togglePlay"),
      toggleStream: record("toggleStream"),
      seek: record("seek"),
      seekBy: record("seekBy"),
      volumeChange: record("volumeChange"),
      toggleMute: record("toggleMute"),
      openFile: record("openFile"),
      togglePanel: record("togglePanel"),
      startOver: record("startOver"),
      toggleFullscreen: record("toggleFullscreen"),
      setMiniMode: record("setMiniMode"),
      minimize: record("minimize"),
      toggleMaximize: record("toggleMaximize"),
      close: record("close"),
      openTitlePage: record("openTitlePage"),
      setDragging: record("setDragging"),
    },
  };
}

{
  const direct = [
    ["toggle-play", null, "togglePlay", []],
    ["toggle-stream", null, "toggleStream", []],
    ["toggle-mute", null, "toggleMute", []],
    ["open-file", null, "openFile", []],
    ["stop", null, "startOver", []],
    ["toggle-fullscreen", null, "toggleFullscreen", []],
    ["mini", null, "setMiniMode", [true]],
    ["minimize", null, "minimize", []],
    ["toggle-maximize", null, "toggleMaximize", []],
    ["close", null, "close", []],
    ["open-title", null, "openTitlePage", []],
  ];
  for (const [name, value, handler, args] of direct) {
    const { calls, handlers } = makeHandlers();
    dispatchChromeAction({ name, value }, handlers);
    eq(calls, [[handler, ...args]], `action: ${name} -> ${handler}`);
  }

  const panels = [
    ["toggle-subtitles", "subtitles"],
    ["toggle-playback", "playback"],
    ["toggle-playlist", "playlist"],
    ["toggle-shortcuts", "shortcuts"],
    ["toggle-chapters", "chapters"],
  ];
  for (const [name, panel] of panels) {
    const { calls, handlers } = makeHandlers();
    dispatchChromeAction({ name }, handlers);
    eq(calls, [["togglePanel", panel]], `action: ${name} -> togglePanel(${panel})`);
  }

  // Numeric payload actions.
  {
    const { calls, handlers } = makeHandlers();
    dispatchChromeAction({ name: "seek", value: 4567 }, handlers);
    eq(calls, [["seek", 4567]], "action: seek passes ms number");
  }
  {
    const { calls, handlers } = makeHandlers();
    dispatchChromeAction({ name: "seek", value: 0 }, handlers);
    eq(calls, [["seek", 0]], "action: seek accepts zero");
  }
  {
    const { calls, handlers } = makeHandlers();
    dispatchChromeAction({ name: "seek-by", value: -10 }, handlers);
    dispatchChromeAction({ name: "seek-by", value: 10 }, handlers);
    eq(
      calls,
      [
        ["seekBy", -10],
        ["seekBy", 10],
      ],
      "action: seek-by passes seconds number",
    );
  }
  {
    const { calls, handlers } = makeHandlers();
    dispatchChromeAction({ name: "volume", value: 65 }, handlers);
    eq(calls, [["volumeChange", 65]], "action: volume passes number");
  }

  // Non-numeric guards.
  for (const bad of [undefined, null, "10", true, {}, []]) {
    const { calls, handlers } = makeHandlers();
    dispatchChromeAction({ name: "seek", value: bad }, handlers);
    dispatchChromeAction({ name: "seek-by", value: bad }, handlers);
    dispatchChromeAction({ name: "volume", value: bad }, handlers);
    eq(calls, [], `action: non-numeric ${JSON.stringify(bad)} ignored`);
  }

  // Dragging only passes boolean true.
  {
    const { calls, handlers } = makeHandlers();
    dispatchChromeAction({ name: "dragging", value: true }, handlers);
    dispatchChromeAction({ name: "dragging", value: false }, handlers);
    dispatchChromeAction({ name: "dragging", value: "true" }, handlers);
    dispatchChromeAction({ name: "dragging", value: 1 }, handlers);
    dispatchChromeAction({ name: "dragging" }, handlers);
    eq(
      calls,
      [
        ["setDragging", true],
        ["setDragging", false],
        ["setDragging", false],
        ["setDragging", false],
        ["setDragging", false],
      ],
      "action: dragging is true only for boolean true",
    );
  }

  // Unknown / malformed payloads are ignored.
  {
    const { calls, handlers } = makeHandlers();
    dispatchChromeAction({ name: "nope" }, handlers);
    dispatchChromeAction({ name: "__proto__" }, handlers);
    dispatchChromeAction({ name: "toString" }, handlers);
    dispatchChromeAction({}, handlers);
    dispatchChromeAction({ name: "" }, handlers);
    dispatchChromeAction(null, handlers);
    dispatchChromeAction(undefined, handlers);
    eq(calls, [], "action: unknown/missing payloads ignored");
  }

  // Every advertised action name routes somewhere without throwing.
  {
    let dispatched = 0;
    const names = [...ACTION_NAMES];
    eq(names.length, 20, "action: catalog has 20 names");
    for (const name of names) {
      const { calls, handlers } = makeHandlers();
      dispatchChromeAction({ name, value: name === "dragging" ? true : 5 }, handlers);
      ok(calls.length > 0, `action: ${name} dispatches`);
      dispatched += 1;
    }
    eq(dispatched, 20, "action: all 20 names dispatch");
  }
}

console.log(`Player chrome protocol checks passed (${passed}).`);
