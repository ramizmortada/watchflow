// Bulk selection + CSV export helpers check. Usage: npm run check:bulk
import {
  isAllSelected,
  pruneSelection,
  toggleSelection,
} from "../src/lib/bulkSelection.ts";
import { entriesToCsv } from "../src/lib/entriesExport.ts";
import {
  SELECTION_GUARD_SELECTOR,
  shouldExitSelectionOnPointerDown,
} from "../src/lib/selectionDismiss.ts";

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

const set = (...ids) => new Set(ids);
const sorted = (s) => Array.from(s).sort((a, b) => a - b);

// ----- toggleSelection ------------------------------------------------------
eq(
  sorted(toggleSelection(set(), 10, 0, [10, 20, 30], null, false)),
  [10],
  "toggle: selects an unselected id",
);
eq(
  sorted(toggleSelection(set(10, 20), 10, 0, [10, 20, 30], null, false)),
  [20],
  "toggle: deselects a selected id",
);
// Shift-click range selects inclusive between anchor and current, either direction.
eq(
  sorted(toggleSelection(set(), 30, 2, [10, 20, 30, 40], 0, true)),
  [10, 20, 30],
  "shift: forward range is inclusive",
);
eq(
  sorted(toggleSelection(set(40), 10, 0, [10, 20, 30, 40], 2, true)),
  [10, 20, 30, 40],
  "shift: backward range keeps existing selection",
);
eq(
  sorted(toggleSelection(set(), 20, 1, [10, 20, 30], 1, true)),
  [20],
  "shift: same anchor and index selects that row",
);
// Shift-click without an anchor behaves like a normal click.
eq(
  sorted(toggleSelection(set(), 20, 1, [10, 20, 30], null, true)),
  [20],
  "shift: no anchor falls back to a single toggle",
);
// Out-of-range anchor indices are ignored safely.
eq(
  sorted(toggleSelection(set(), 10, 0, [10, 20], 5, true)),
  [10, 20],
  "shift: anchor past the end selects through the last valid entry",
);
eq(
  sorted(toggleSelection(set(), 10, 0, [10, 20], -2, true)),
  [10],
  "shift: negative anchor only adds valid entries",
);
// Untouched input set (pure helper).
const original = set(10);
toggleSelection(original, 20, 1, [10, 20], 0, false);
eq(sorted(original), [10], "toggle: does not mutate the input set");

// ----- pruneSelection -------------------------------------------------------
eq(
  sorted(pruneSelection(set(10, 20, 30), [20, 30, 40])),
  [20, 30],
  "prune: keeps only visible ids",
);
eq(
  sorted(pruneSelection(set(), [10])),
  [],
  "prune: empty stays empty",
);
eq(
  sorted(pruneSelection(set(10, 20), [])),
  [],
  "prune: no visible ids clears selection",
);

// ----- isAllSelected ---------------------------------------------------------
eq(isAllSelected(set(10, 20), [10, 20]), true, "allSelected: all visible selected");
eq(isAllSelected(set(10), [10, 20]), false, "allSelected: partial selection");
eq(isAllSelected(set(10), []), false, "allSelected: empty list is never all selected");
eq(isAllSelected(set(), []), false, "allSelected: nothing visible");

// ----- entriesToCsv ----------------------------------------------------------
const base = {
  id: 1,
  media_item_id: 2,
  title: "Arrival",
  year: 2016,
  media_type: "movie",
  status: "completed",
  logged_date: "2024-05-01",
  date_precision: "day",
  is_rewatch: false,
  tier: "S",
  body: "Great",
  is_review: true,
  has_spoilers: false,
  tags: ["Sci-Fi", "Favorites"],
  entry_kind: "review",
  created_at: "",
  updated_at: "",
  media_exists: true,
};
eq(
  entriesToCsv([base]),
  [
    "Logged Date,Date Precision,Title,Year,Type,Status,Rating,Rewatch,Spoilers,Review,Tags",
    "2024-05-01,day,Arrival,2016,movie,completed,S,no,no,Great,\"Sci-Fi, Favorites\"",
  ].join("\n"),
  "csv: header and a plain row",
);
const header =
  "Logged Date,Date Precision,Title,Year,Type,Status,Rating,Rewatch,Spoilers,Review,Tags";
eq(
  entriesToCsv([
    {
      ...base,
      title: 'A "quoted", title',
      body: "Line one\nLine two",
      is_rewatch: true,
      has_spoilers: true,
      tags: [],
    },
  ]),
  [
    header,
    '2024-05-01,day,"A ""quoted"", title",2016,movie,completed,S,yes,yes,"Line one\nLine two",',
  ].join("\n"),
  "csv: escapes quotes, commas and newlines",
);
eq(
  entriesToCsv([
    {
      ...base,
      logged_date: null,
      date_precision: null,
      year: null,
      status: null,
      tier: null,
      body: null,
      tags: undefined,
    },
  ]),
  [header, ",,Arrival,,movie,,,no,no,,"].join("\n"),
  "csv: null and undefined fields become empty cells",
);
eq(
  entriesToCsv([base, { ...base, id: 9, title: "Second" }]).split("\n").length,
  3,
  "csv: one line per entry",
);

// ----- shared selection dismissal contract ---------------------------------

function guard(selectionMode, overlayOpen, closestResult) {
  let seen = null;
  const target = {
    closest(selector) {
      seen = selector;
      return closestResult;
    },
  };
  return {
    exit: shouldExitSelectionOnPointerDown({
      selectionMode,
      overlayOpen,
      target,
    }),
    selector: seen,
  };
}

eq(
  guard(false, false, null).exit,
  false,
  "dismiss: not selecting ignores pointerdown",
);
eq(
  guard(true, true, null).exit,
  false,
  "dismiss: open overlay suppresses exit",
);
eq(
  guard(true, false, {}).exit,
  false,
  "dismiss: click inside a selection surface keeps selection",
);
eq(
  guard(true, false, {}).selector,
  SELECTION_GUARD_SELECTOR,
  "dismiss: guard passes the shared selector",
);
eq(
  guard(true, false, null).exit,
  true,
  "dismiss: click outside selection surfaces exits selection",
);
eq(
  shouldExitSelectionOnPointerDown({
    selectionMode: true,
    overlayOpen: false,
    target: null,
  }),
  false,
  "dismiss: missing target is ignored",
);
eq(
  SELECTION_GUARD_SELECTOR.includes("[data-selection-surface]") &&
    SELECTION_GUARD_SELECTOR.includes("[data-download-selection-surface]") &&
    SELECTION_GUARD_SELECTOR.includes("[role='dialog']") &&
    SELECTION_GUARD_SELECTOR.includes("[role='menu']") &&
    SELECTION_GUARD_SELECTOR.includes("[role='tooltip']") &&
    SELECTION_GUARD_SELECTOR.includes("[role='listbox']") &&
    SELECTION_GUARD_SELECTOR.includes("[data-radix-popper-content-wrapper]"),
  true,
  "dismiss: selector covers shared surfaces and popup roles",
);
eq(
  SELECTION_GUARD_SELECTOR.includes("data-selection-bar") ||
    SELECTION_GUARD_SELECTOR.includes("data-download-card") ||
    SELECTION_GUARD_SELECTOR.includes("data-download-menu"),
  false,
  "dismiss: selector does not name child data attributes",
);

console.log(`Bulk actions: ${passed} checks passed.`);
