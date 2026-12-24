// Library selection pure-rule check (no test runner needed).
// Usage: npm run check:library-selection
import {
  addSelectedIds,
  planPruneSelection,
  planSelectAll,
  planToggleSelection,
  rangeSelectionIds,
  removeSelectedIds,
  selectAllIds,
  toggleSelectedId,
} from "../src/app/librarySelection.ts";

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
const setIds = (s) => Array.from(s).sort((a, b) => a - b);

// ----- shift-range expansion ----------------------------------------------

{
  const page = [10, 20, 30, 40];
  eq(rangeSelectionIds(page, 10, 30), [10, 20, 30], "range expands forward");
  eq(rangeSelectionIds(page, 40, 20), [20, 30, 40], "range expands backward");
  eq(rangeSelectionIds(page, 20, 20), [20], "range with the same anchor is one id");
  eq(rangeSelectionIds(page, null, 30), null, "missing anchor yields no range");
  eq(rangeSelectionIds(page, 99, 30), null, "anchor off the page yields no range");
  eq(rangeSelectionIds(page, 10, 99), null, "target off the page yields no range");
  eq(page, [10, 20, 30, 40], "range does not mutate the page ids");
}

// ----- id set operations --------------------------------------------------

{
  const empty = new Set();
  const added = toggleSelectedId(empty, 5);
  eq(setIds(added), [5], "toggle adds an unseen id");
  eq(setIds(empty), [], "toggle does not mutate the input set");
  eq(setIds(toggleSelectedId(added, 5)), [], "toggle removes a selected id");
  eq(setIds(toggleSelectedId(new Set([1, 2, 3]), 2)), [1, 3], "toggle keeps the other ids");
  eq(toggleSelectedId(added, 8) !== added, true, "toggle returns a new set");
}

{
  const base = new Set([1]);
  const next = addSelectedIds(base, [2, 2, 3]);
  eq(setIds(next), [1, 2, 3], "add dedupes ids and keeps order of membership");
  eq(setIds(base), [1], "add does not mutate the input set");
  eq(setIds(addSelectedIds(new Set([1, 2]), [2])), [1, 2], "adding existing ids is idempotent");
}

{
  const base = new Set([1, 2, 3]);
  eq(setIds(removeSelectedIds(base, [2, 9])), [1, 3], "remove drops existing ids and ignores missing ones");
  eq(setIds(base), [1, 2, 3], "remove does not mutate the input set");
  eq(setIds(removeSelectedIds(base, [1, 2, 3])), [], "remove can empty the set");
}

{
  eq(setIds(selectAllIds([3, 1, 3])), [1, 3], "select all dedupes ids");
  eq(setIds(selectAllIds([])), [], "select all handles an empty source");
}

// ----- toggle planner -----------------------------------------------------

{
  const page = [1, 2, 3, 4, 5];

  {
    const move = planToggleSelection(new Set(), 7, {
      anchorId: null,
      rangeIds: page,
    });
    eq(setIds(move.selectedIds), [7], "single toggle from empty selects the id");
    eq(move.anchorId, 7, "single toggle moves the anchor to the clicked id");
    eq(move.activateMode, true, "single toggle activates mode when non-empty");
  }

  {
    const move = planToggleSelection(new Set([7]), 7, {
      anchorId: 7,
      rangeIds: page,
    });
    eq(setIds(move.selectedIds), [], "single toggle off removes the id");
    eq(move.anchorId, 7, "anchor still moves to the clicked id on removal");
    eq(move.activateMode, false, "toggling off the last id does not activate mode");
  }

  {
    const move = planToggleSelection(new Set([7, 8]), 7, {
      anchorId: 7,
      rangeIds: page,
    });
    eq(setIds(move.selectedIds), [8], "single toggle off keeps other selections");
    eq(move.activateMode, true, "remaining selections keep mode activated");
  }

  {
    const move = planToggleSelection(new Set([1]), 4, {
      shiftKey: true,
      anchorId: 2,
      rangeIds: page,
    });
    eq(setIds(move.selectedIds), [1, 2, 3, 4], "shift-range adds the inclusive range on top");
    eq(move.anchorId, 4, "shift-range moves the anchor to the clicked id");
    eq(move.activateMode, true, "shift-range activates mode");
  }

  {
    const move = planToggleSelection(new Set(), 2, {
      shiftKey: true,
      anchorId: 4,
      rangeIds: page,
    });
    eq(setIds(move.selectedIds), [2, 3, 4], "backward shift-range adds ids in page order");
    eq(move.anchorId, 2, "backward shift-range moves the anchor");
  }

  {
    const move = planToggleSelection(new Set([2, 3]), 4, {
      shiftKey: true,
      anchorId: 2,
      rangeIds: page,
    });
    eq(setIds(move.selectedIds), [2, 3, 4], "shift-range never removes an already selected target");
  }

  {
    const move = planToggleSelection(new Set([1]), 2, {
      shiftKey: true,
      anchorId: null,
      rangeIds: page,
    });
    eq(setIds(move.selectedIds), [1, 2], "shift without an anchor falls back to single toggle");
    eq(move.anchorId, 2, "fallback single toggle still moves the anchor");
  }

  {
    const move = planToggleSelection(new Set([2]), 3, {
      shiftKey: true,
      anchorId: 2,
      rangeIds: null,
    });
    eq(setIds(move.selectedIds), [2, 3], "shift outside the library tab falls back to single toggle");
    eq(move.anchorId, 3, "non-library fallback moves the anchor");
  }

  {
    const move = planToggleSelection(new Set([1]), 2, {
      shiftKey: true,
      anchorId: 99,
      rangeIds: page,
    });
    eq(setIds(move.selectedIds), [1, 2], "shift with an anchor off the page falls back to single toggle");
    eq(move.anchorId, 2, "off-page anchor fallback moves the anchor");
  }

  {
    const move = planToggleSelection(new Set([1]), 99, {
      shiftKey: true,
      anchorId: 1,
      rangeIds: page,
    });
    eq(setIds(move.selectedIds), [1, 99], "shift with a target off the page falls back to single toggle");
    eq(move.anchorId, 99, "off-page target fallback moves the anchor");
  }

  {
    const prev = new Set([1]);
    planToggleSelection(prev, 3, {
      shiftKey: true,
      anchorId: 1,
      rangeIds: page,
    });
    eq(setIds(prev), [1], "planner does not mutate the previous selection");
  }
}

// ----- select-all and prune plans ----------------------------------------

{
  const move = planSelectAll([1, 2, 2, 3]);
  eq(setIds(move.selectedIds), [1, 2, 3], "select-all replaces with unique ids");
  eq(move.activateMode, true, "non-empty select-all activates mode");
  const empty = planSelectAll([]);
  eq(setIds(empty.selectedIds), [], "empty select-all yields an empty set");
  eq(empty.activateMode, false, "empty select-all does not activate mode");
}

{
  const base = new Set([1, 2, 3]);
  const partial = planPruneSelection(base, [2]);
  eq(setIds(partial.selectedIds), [1, 3], "prune removes the given ids");
  eq(partial.deactivateMode, false, "prune keeps mode while ids remain");
  eq(setIds(base), [1, 2, 3], "prune does not mutate the input set");

  const missing = planPruneSelection(new Set([1]), [9]);
  eq(setIds(missing.selectedIds), [1], "prune ignores unselected ids");
  eq(missing.deactivateMode, false, "pruning unselected ids keeps mode");

  const all = planPruneSelection(new Set([1, 2]), [1, 2]);
  eq(setIds(all.selectedIds), [], "prune can remove every id");
  eq(all.deactivateMode, true, "emptying the selection deactivates mode");

  const last = planPruneSelection(new Set([1]), [1]);
  eq(setIds(last.selectedIds), [], "prune of the last id empties the set");
  eq(last.deactivateMode, true, "prune of the last id deactivates mode");

  const empty = planPruneSelection(new Set(), [1]);
  eq(setIds(empty.selectedIds), [], "prune of an empty set stays empty");
  eq(empty.deactivateMode, true, "pruning an empty selection reports empty");
}

console.log(`check:library-selection - ${passed} assertions passed`);
