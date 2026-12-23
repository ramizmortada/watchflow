// Pure downloads selection + overlay intents check (no test runner needed).
// Usage: npm run check:downloads-overlay
import {
  DEFAULT_DELETE_FLAGS,
  DOWNLOAD_SELECTION_SURFACE_ATTRS,
  SELECTION_POINTER_GUARD_SELECTOR,
  activeDeleteTargets,
  allVisibleSelected,
  locationMovedMessage,
  nextVisibleSelection,
  relocateIntent,
  removeIntent,
  removedDownloadsMessage,
  selectAllDeleteFlags,
  selectedTorrents,
  selectionEscapeClears,
  selectionOverlayOpen,
  shouldClearSelectionOnPointerDown,
  toggleSelectedHash,
  updateDeleteFlags,
  updateLocationInput,
  updateLocationMoveFiles,
} from "../src/components/downloads/downloadsOverlay.ts";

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

let seq = 0;
function torrent(over = {}) {
  seq += 1;
  return {
    hash: `h${seq}`,
    title: `Title ${seq}`,
    name: `Name ${seq}`,
    save_path: `C:/downloads/${seq}`,
    content_path: `C:/downloads/${seq}/file.mkv`,
    media_item_id: null,
    ...over,
  };
}

// ----- pointer guard contract ---------------------------------------------

eq(
  DOWNLOAD_SELECTION_SURFACE_ATTRS,
  { "data-download-selection-surface": "" },
  "shared surface marker",
);
eq(
  SELECTION_POINTER_GUARD_SELECTOR.includes("[data-download-selection-surface]"),
  true,
  "guard selector includes shared marker",
);
eq(
  SELECTION_POINTER_GUARD_SELECTOR.includes("[role='dialog']") &&
    SELECTION_POINTER_GUARD_SELECTOR.includes("[role='menu']") &&
    SELECTION_POINTER_GUARD_SELECTOR.includes("[role='tooltip']") &&
    SELECTION_POINTER_GUARD_SELECTOR.includes("[data-radix-popper-content-wrapper]"),
  true,
  "guard selector keeps generic popup roles",
);
eq(
  SELECTION_POINTER_GUARD_SELECTOR.includes("data-download-card") ||
    SELECTION_POINTER_GUARD_SELECTOR.includes("data-selection-bar") ||
    SELECTION_POINTER_GUARD_SELECTOR.includes("data-download-menu"),
  false,
  "guard selector no longer names child data attributes",
);

function guard(selectionMode, overlayOpen, closestResult) {
  let seen = null;
  const target = {
    closest(selector) {
      seen = selector;
      return closestResult;
    },
  };
  return {
    clear: shouldClearSelectionOnPointerDown({
      selectionMode,
      overlayOpen,
      target,
    }),
    selector: seen,
  };
}

eq(guard(false, false, null).clear, false, "not selecting ignores pointerdown");
eq(guard(true, true, null).clear, false, "open overlay suppresses clear");
eq(guard(true, false, {}).clear, false, "surface click keeps selection");
eq(
  guard(true, false, {}).selector,
  SELECTION_POINTER_GUARD_SELECTOR,
  "guard passes shared selector",
);
eq(guard(true, false, null).clear, true, "outside click clears selection");
eq(
  shouldClearSelectionOnPointerDown({
    selectionMode: true,
    overlayOpen: false,
    target: null,
  }),
  false,
  "missing target ignored",
);

// ----- selection ----------------------------------------------------------

const a = torrent();
const b = torrent();
const c = torrent();

{
  const start = new Set(["x"]);
  const added = toggleSelectedHash(start, "h1");
  eq(Array.from(added), ["x", "h1"], "toggle adds hash");
  eq(Array.from(start), ["x"], "toggle does not mutate input");
  eq(Array.from(toggleSelectedHash(added, "h1")), ["x"], "toggle removes hash");
}

{
  const selected = new Set([a.hash, b.hash]);
  eq(
    selectedTorrents([a, b, c], selected).map((t) => t.hash),
    [a.hash, b.hash],
    "selectedTorrents filters in torrent order",
  );
  eq(selectedTorrents([a, b, c], new Set()).length, 0, "empty selection targets");
}

eq(allVisibleSelected([a, b], new Set([a.hash])), false, "not all selected");
eq(
  allVisibleSelected([a, b], new Set([a.hash, b.hash])),
  true,
  "all visible selected",
);
eq(allVisibleSelected([], new Set()), false, "empty visible is not all selected");

{
  eq(
    Array.from(nextVisibleSelection([a, b], new Set([a.hash]))),
    [a.hash, b.hash],
    "not all visible selects all visible",
  );
  eq(
    Array.from(nextVisibleSelection([a, b], new Set([a.hash, b.hash]))),
    [],
    "all visible clears selection",
  );
  eq(
    Array.from(nextVisibleSelection([], new Set([a.hash]))),
    [],
    "empty visible clears selection",
  );
}

// ----- delete intent ------------------------------------------------------

eq(
  DEFAULT_DELETE_FLAGS,
  { removeFromQbt: true, removeFromLibrary: false, deleteFiles: false },
  "default delete flags",
);
eq(removeIntent([], false), null, "empty single remove ignored");
eq(removeIntent([], true), null, "empty bulk remove ignored");

{
  const singleIntent = removeIntent([a], false);
  eq(singleIntent?.target, a, "single remove targets item");
  eq(singleIntent?.bulk, false, "single remove is not bulk");
  eq(singleIntent?.flags, DEFAULT_DELETE_FLAGS, "single remove flags default");
  eq(singleIntent?.flags !== DEFAULT_DELETE_FLAGS, true, "flags are copied");
}

{
  const bulkIntent = removeIntent([a, b], true);
  eq(bulkIntent?.target, null, "bulk remove has no single target");
  eq(bulkIntent?.bulk, true, "bulk remove flags bulk");
  eq(bulkIntent?.flags, DEFAULT_DELETE_FLAGS, "bulk remove flags default");
}

{
  const current = {
    removeFromQbt: true,
    removeFromLibrary: true,
    deleteFiles: true,
  };
  eq(
    updateDeleteFlags(current, { removeFromQbt: false }),
    { removeFromQbt: false, removeFromLibrary: true, deleteFiles: false },
    "unchecking remove-from-client clears delete-files",
  );
  eq(
    updateDeleteFlags(current, { removeFromLibrary: false }),
    { removeFromQbt: true, removeFromLibrary: false, deleteFiles: true },
    "other flag updates preserve the rest",
  );
  eq(
    updateDeleteFlags(current, { deleteFiles: false }),
    { removeFromQbt: true, removeFromLibrary: true, deleteFiles: false },
    "delete-files can be unchecked while remove-from-client stays on",
  );
}

eq(
  selectAllDeleteFlags(
    { removeFromQbt: false, removeFromLibrary: false, deleteFiles: false },
    false,
  ),
  { removeFromQbt: true, removeFromLibrary: false, deleteFiles: true },
  "select all without library rows",
);
eq(
  selectAllDeleteFlags(
    { removeFromQbt: false, removeFromLibrary: false, deleteFiles: false },
    true,
  ),
  { removeFromQbt: true, removeFromLibrary: true, deleteFiles: true },
  "select all with library rows",
);

{
  const singleIntent = removeIntent([a], false);
  const bulkSelected = new Set([b.hash, c.hash]);
  eq(
    activeDeleteTargets(singleIntent, [a, b, c], bulkSelected),
    [a],
    "single delete resolves its target even if selection exists",
  );
  eq(
    activeDeleteTargets(removeIntent([a, b], true), [a, b, c], bulkSelected).map(
      (t) => t.hash,
    ),
    [b.hash, c.hash],
    "bulk delete resolves current selection",
  );
  eq(
    activeDeleteTargets(removeIntent([a, b], true), [a, b, c], new Set()),
    [],
    "bulk delete with cleared selection resolves empty",
  );
  eq(activeDeleteTargets(null, [a, b], bulkSelected), [], "no delete intent");
}

eq(removedDownloadsMessage(1), "Removed 1 download", "singular removed message");
eq(removedDownloadsMessage(3), "Removed 3 downloads", "plural removed message");

// ----- relocate intent ----------------------------------------------------

eq(relocateIntent([]), null, "empty relocate ignored");

{
  const intent = relocateIntent([a, b]);
  eq(intent?.targets.map((t) => t.hash), [a.hash, b.hash], "relocate targets");
  eq(intent?.input, a.save_path, "relocate defaults to save path");
  eq(intent?.moveFiles, true, "relocate defaults to move files");
  eq(intent?.targets !== undefined && intent.targets[0] === a, true, "relocate keeps item refs");
}

{
  const contentOnly = torrent({ save_path: "", content_path: "D:/content/file.mkv" });
  eq(
    relocateIntent([contentOnly])?.input,
    "D:/content/file.mkv",
    "relocate falls back to content path",
  );
  const noPaths = torrent({ save_path: "", content_path: "" });
  eq(relocateIntent([noPaths])?.input, "", "relocate without any path uses empty input");
}

{
  const base = relocateIntent([a]);
  const typed = updateLocationInput(base, "  D:/movies  ");
  eq(typed.input, "  D:/movies  ", "location input update preserves whitespace");
  eq(base?.input, a.save_path, "location input update does not mutate input");
  const moved = updateLocationMoveFiles(typed, false);
  eq(moved.moveFiles, false, "location move-files update");
  eq(moved.input, "  D:/movies  ", "move-files update preserves input");
  eq(typed.moveFiles, true, "move-files update does not mutate input");
}

eq(locationMovedMessage(1), "Moved 1 download", "singular moved message");
eq(locationMovedMessage(4), "Moved 4 downloads", "plural moved message");

// ----- suppression and Escape ---------------------------------------------

eq(
  selectionOverlayOpen({
    deleteIntent: null,
    locationIntent: null,
    fixTargetOpen: false,
    streamOpen: false,
  }),
  false,
  "no overlay signal",
);
eq(
  selectionOverlayOpen({
    deleteIntent: removeIntent([a], false),
    locationIntent: null,
    fixTargetOpen: false,
    streamOpen: false,
  }),
  true,
  "delete intent suppresses selection clicks",
);
eq(
  selectionOverlayOpen({
    deleteIntent: null,
    locationIntent: relocateIntent([a]),
    fixTargetOpen: false,
    streamOpen: false,
  }),
  true,
  "location intent suppresses selection clicks",
);
eq(
  selectionOverlayOpen({
    deleteIntent: null,
    locationIntent: null,
    fixTargetOpen: true,
    streamOpen: false,
  }),
  true,
  "fix-match overlay suppresses selection clicks",
);
eq(
  selectionOverlayOpen({
    deleteIntent: null,
    locationIntent: null,
    fixTargetOpen: false,
    streamOpen: true,
  }),
  true,
  "stream overlay suppresses selection clicks",
);

eq(
  selectionEscapeClears({ selectionMode: true, deleteIntent: null }),
  true,
  "Escape clears selection without delete dialog",
);
eq(
  selectionEscapeClears({ selectionMode: false, deleteIntent: null }),
  false,
  "Escape ignored outside selection mode",
);
eq(
  selectionEscapeClears({
    selectionMode: true,
    deleteIntent: removeIntent([a], true),
  }),
  false,
  "delete dialog takes Escape precedence",
);

console.log(`check:downloads-overlay - ${passed} assertions passed`);
