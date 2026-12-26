// List header completion stats check (no test runner needed).
// Usage: npm run check:list-completion
import { computeListCompletion } from "../src/lib/listStats.ts";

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

const empty = computeListCompletion([]);
eq(empty.total, 0, "empty: total");
eq(empty.completed, 0, "empty: completed");
eq(empty.percent, 0, "empty: percent avoids divide by zero");

const mixed = computeListCompletion([
  "completed",
  "completed",
  "in_progress",
  "planned",
  "on_hold",
  "dropped",
  "none",
  null,
  undefined,
]);
eq(mixed.total, 9, "mixed: total");
eq(mixed.completed, 2, "mixed: completed");
eq(mixed.inProgress, 1, "mixed: in progress");
eq(mixed.planned, 1, "mixed: planned");
eq(mixed.onHold, 1, "mixed: on hold");
eq(mixed.dropped, 1, "mixed: dropped");
eq(mixed.untracked, 3, "mixed: none/null/undefined count as untracked");
eq(mixed.percent, 22, "mixed: 2 of 9 rounds to 22%");

eq(computeListCompletion(["completed"]).percent, 100, "all completed is 100%");
eq(computeListCompletion(["planned"]).percent, 0, "none completed is 0%");
eq(
  computeListCompletion(["completed", "planned", "planned"]).percent,
  33,
  "1 of 3 rounds to 33%",
);
eq(
  computeListCompletion(["completed", "completed", "planned"]).percent,
  67,
  "2 of 3 rounds to 67%",
);

console.log(`check:list-completion - ${passed} assertions passed`);
