// Screenshot section pure rules check (no test runner needed).
// Usage: npm run check:screenshots
import {
  allScreenshotsSelected,
  formatScreenshotDate,
  formatScreenshotPosition,
  pruneScreenshotSelection,
  screenshotCanPlay,
  screenshotDeleteFollowup,
  screenshotDeleteResultMessage,
  screenshotEscapeAction,
  screenshotHasTimestamp,
  screenshotSurvivesDelete,
  screenshotTargetIds,
  sortScreenshots,
  toggleScreenshotSelectedId,
} from "../src/components/media-detail/screenshotsRules.ts";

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

function shot(over = {}) {
  return {
    id: 1,
    mediaItemId: 7,
    filePath: "C:\\shots\\1.png",
    positionMs: 0,
    createdAt: "2026-01-01T00:00:00Z",
    sourcePath: null,
    season: null,
    episode: null,
    fileId: null,
    episodeTitle: null,
    runtime: null,
    ...over,
  };
}

// ----- formatting ----------------------------------------------------------
eq(formatScreenshotPosition(0), "0:00", "position 0");
eq(formatScreenshotPosition(59_999), "0:59", "position floors partial seconds");
eq(formatScreenshotPosition(60_000), "1:00", "position one minute");
eq(formatScreenshotPosition(3_600_000), "1:00:00", "position one hour");
eq(formatScreenshotPosition(3_661_000), "1:01:01", "position hour minute second");
eq(formatScreenshotPosition(36_000_000), "10:00:00", "position ten hours");
eq(formatScreenshotPosition(-1), "0:00", "position negative clamps");
eq(formatScreenshotPosition(Number.NaN), "0:00", "position NaN clamps");
eq(formatScreenshotPosition(Number.POSITIVE_INFINITY), "0:00", "position Infinity clamps");

eq(formatScreenshotDate("not a date"), "", "date invalid -> empty");
const formattedDate = formatScreenshotDate("2026-12-24T12:00:00Z");
eq(formattedDate.length > 0, true, "date valid -> non-empty");
eq(formattedDate.includes("2026"), true, "date valid -> includes year");

// ----- sort ----------------------------------------------------------------
const shots = [
  shot({ id: 1, createdAt: "2026-01-01T00:00:00Z", positionMs: 0 }),
  shot({ id: 4, createdAt: "2026-01-03T00:00:00Z", positionMs: 0 }),
  shot({ id: 2, createdAt: "2026-01-03T00:00:00Z", positionMs: 0 }),
  shot({ id: 3, createdAt: "2026-01-02T00:00:00Z", positionMs: 0 }),
];
const ids = (list) => list.map((s) => s.id);
eq(ids(sortScreenshots(shots, "taken")), [4, 2, 3, 1], "sort taken: newest first, id tiebreak");
eq(ids(shots), [1, 4, 2, 3], "sort does not mutate input");
eq(ids(sortScreenshots([], "taken")), [], "sort taken: empty");

const timed = [
  shot({ id: 1, positionMs: 5000, createdAt: "2026-01-01T00:00:00Z" }),
  shot({ id: 2, positionMs: 1000, createdAt: "2026-01-01T00:00:00Z" }),
  shot({ id: 3, positionMs: 5000, createdAt: "2026-01-02T00:00:00Z" }),
  shot({ id: 4, positionMs: 5000, createdAt: "2026-01-02T00:00:00Z" }),
];
eq(
  ids(sortScreenshots(timed, "position")),
  [2, 4, 3, 1],
  "sort position: time asc, newest capture, id desc",
);
eq(ids(timed), [1, 2, 3, 4], "sort position does not mutate input");

// ----- timestamp / play predicate -----------------------------------------
eq(screenshotHasTimestamp(0), true, "timestamp zero is valid");
eq(screenshotHasTimestamp(1000), true, "timestamp positive is valid");
eq(screenshotHasTimestamp(-1), false, "timestamp negative invalid");
eq(screenshotHasTimestamp(Number.NaN), false, "timestamp NaN invalid");
eq(screenshotHasTimestamp(Number.POSITIVE_INFINITY), false, "timestamp Infinity invalid");

let resolverCalls = 0;
const resolver = (value) => {
  resolverCalls += 1;
  return value;
};
eq(screenshotCanPlay(shot({ positionMs: 1000 }), () => true), true, "can play: timestamp + source");
eq(screenshotCanPlay(shot({ positionMs: 1000 }), () => false), false, "can play: no source");
eq(screenshotCanPlay(shot({ positionMs: -5 }), resolver), false, "can play: negative timestamp");
eq(resolverCalls, 0, "can play: resolver not called for invalid timestamp");
eq(screenshotCanPlay(shot({ positionMs: Number.NaN }), resolver), false, "can play: NaN timestamp");
eq(resolverCalls, 0, "can play: resolver not called for NaN timestamp");

// ----- selection -----------------------------------------------------------
eq(screenshotTargetIds(new Set(), 5), [5], "targets: empty selection -> clicked card");
eq(screenshotTargetIds(new Set([7, 8]), 5), [5], "targets: clicked card not selected -> just it");
eq(screenshotTargetIds(new Set([5]), 5), [5], "targets: single selected card");
eq(screenshotTargetIds(new Set([7, 5, 8]), 5), [7, 5, 8], "targets: clicked card in selection -> all selected");

const emptySelection = new Set();
eq(pruneScreenshotSelection(emptySelection, shots), emptySelection, "prune: empty set same reference");
const aliveSelection = new Set([1, 2, 3, 4]);
eq(pruneScreenshotSelection(aliveSelection, shots), aliveSelection, "prune: all alive same reference");
const deadSelection = new Set([1, 99, 3]);
const pruned = pruneScreenshotSelection(deadSelection, shots);
eq(Array.from(pruned), [1, 3], "prune: drops dead ids");
eq(Array.from(deadSelection), [1, 99, 3], "prune: does not mutate input");
eq(Array.from(pruneScreenshotSelection(new Set([99]), shots)), [], "prune: all dead -> empty");
eq(Array.from(pruneScreenshotSelection(new Set([99]), [])), [], "prune: empty shot list -> empty");

const baseSelected = new Set([1]);
const added = toggleScreenshotSelectedId(baseSelected, 2);
eq(Array.from(added), [1, 2], "toggle: adds missing id");
eq(Array.from(baseSelected), [1], "toggle: add does not mutate input");
const removed = toggleScreenshotSelectedId(added, 1);
eq(Array.from(removed), [2], "toggle: removes present id");
eq(Array.from(toggleScreenshotSelectedId(removed, 1)), [2, 1], "toggle: toggling back re-adds id");
eq(Array.from(toggleScreenshotSelectedId(new Set(), 9)), [9], "toggle: empty selection");

const visible = [shot({ id: 1 }), shot({ id: 2 })];
eq(allScreenshotsSelected([], new Set([1])), false, "all selected: no visible cards -> false");
eq(allScreenshotsSelected(visible, new Set([1, 2])), true, "all selected: every visible card");
eq(allScreenshotsSelected(visible, new Set([1])), false, "all selected: partial");
eq(allScreenshotsSelected(visible, new Set([1, 2, 99])), true, "all selected: extra ids allowed");

// ----- delete follow-up ----------------------------------------------------
eq(screenshotSurvivesDelete(1, []), true, "survives: no deletions");
eq(screenshotSurvivesDelete(1, [1, 2]), false, "survives: id deleted");
eq(screenshotSurvivesDelete(1, [2, 3]), true, "survives: other ids deleted");

const partialDelete = screenshotDeleteFollowup(new Set([1, 2, 3]), [2]);
eq(Array.from(partialDelete.remainingSelection), [1, 3], "delete followup: keeps non-deleted selection");
eq(partialDelete.exitSelectMode, false, "delete followup: selection remains -> stay in select mode");
const fullDelete = screenshotDeleteFollowup(new Set([1]), [1]);
eq(Array.from(fullDelete.remainingSelection), [], "delete followup: removes deleted selection");
eq(fullDelete.exitSelectMode, true, "delete followup: empty selection -> exit select mode");
const emptyDelete = screenshotDeleteFollowup(new Set(), [4]);
eq(emptyDelete.exitSelectMode, true, "delete followup: empty selection stays empty");
const noopDelete = screenshotDeleteFollowup(new Set([1, 2]), []);
eq(Array.from(noopDelete.remainingSelection), [1, 2], "delete followup: no ids keeps selection");
eq(noopDelete.exitSelectMode, false, "delete followup: no ids keeps select mode");

// ----- escape precedence ---------------------------------------------------
eq(
  screenshotEscapeAction({ deleteOpen: true, hasMenu: true, hasLightbox: true, selecting: true }),
  "ignore",
  "escape: delete dialog owns Esc",
);
eq(
  screenshotEscapeAction({ deleteOpen: true, hasMenu: false, hasLightbox: false, selecting: false }),
  "ignore",
  "escape: delete dialog alone ignores",
);
eq(
  screenshotEscapeAction({ deleteOpen: false, hasMenu: true, hasLightbox: true, selecting: true }),
  "menu",
  "escape: menu before lightbox",
);
eq(
  screenshotEscapeAction({ deleteOpen: false, hasMenu: true, hasLightbox: false, selecting: false }),
  "menu",
  "escape: menu alone",
);
eq(
  screenshotEscapeAction({ deleteOpen: false, hasMenu: false, hasLightbox: true, selecting: true }),
  "lightbox",
  "escape: lightbox before selection",
);
eq(
  screenshotEscapeAction({ deleteOpen: false, hasMenu: false, hasLightbox: false, selecting: true }),
  "selection",
  "escape: selection last",
);
eq(
  screenshotEscapeAction({ deleteOpen: false, hasMenu: false, hasLightbox: false, selecting: false }),
  "none",
  "escape: nothing open",
);

// ----- delete result messages ----------------------------------------------
eq(screenshotDeleteResultMessage({ deleted: 1, failed: 0 }), "Deleted 1 screenshot", "message: one deleted");
eq(screenshotDeleteResultMessage({ deleted: 3, failed: 0 }), "Deleted 3 screenshots", "message: many deleted");
eq(
  screenshotDeleteResultMessage({ deleted: 1, failed: 1 }),
  "Deleted 1 screenshot; 1 could not be removed.",
  "message: partial one/one",
);
eq(
  screenshotDeleteResultMessage({ deleted: 2, failed: 3 }),
  "Deleted 2 screenshots; 3 could not be removed.",
  "message: partial many/many",
);
eq(screenshotDeleteResultMessage({ deleted: 0, failed: 1 }), "Could not delete 1 screenshot.", "message: one failed");
eq(screenshotDeleteResultMessage({ deleted: 0, failed: 2 }), "Could not delete 2 screenshots.", "message: many failed");
eq(screenshotDeleteResultMessage({ deleted: 0, failed: 0 }), "Deleted 0 screenshots", "message: zero");

console.log(`check:screenshots - ${passed} assertions passed`);
