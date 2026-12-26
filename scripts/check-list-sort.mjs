// Lists page sort rules check (no test runner needed).
// Usage: npm run check:list-sort
import {
  DEFAULT_LIST_SORT,
  LIST_SORT_OPTIONS,
  sortLists,
} from "../src/lib/listSort.ts";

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

function list(over = {}) {
  return {
    id: 1,
    name: "List",
    item_count: 0,
    created_at: "2026-01-01T00:00:00Z",
    updated_at: "2026-01-01T00:00:00Z",
    ...over,
  };
}
const ids = (rows) => rows.map((r) => r.id);

const rows = [
  list({ id: 1, name: "bravo", item_count: 5, created_at: "2026-01-03T00:00:00Z", updated_at: "2026-01-01T00:00:00Z" }),
  list({ id: 2, name: "Alpha", item_count: 2, created_at: "2026-01-01T00:00:00Z", updated_at: "2026-01-04T00:00:00Z" }),
  list({ id: 3, name: "charlie", item_count: 9, created_at: "2026-01-04T00:00:00Z", updated_at: "2026-01-02T00:00:00Z" }),
  list({ id: 4, name: "alpha", item_count: 2, created_at: "2026-01-02T00:00:00Z", updated_at: "2026-01-04T00:00:00Z" }),
];

eq(DEFAULT_LIST_SORT, "updated", "default sort: recently updated");
eq(LIST_SORT_OPTIONS[0].value, DEFAULT_LIST_SORT, "first option is the default");
eq(new Set(LIST_SORT_OPTIONS.map((o) => o.value)).size, LIST_SORT_OPTIONS.length, "option values unique");

// updated: newest updated_at first; equal timestamps fall back to newest id.
eq(ids(sortLists(rows, "updated")), [4, 2, 3, 1], "updated: desc with id tiebreak");
// created: newest created_at first.
eq(ids(sortLists(rows, "created")), [3, 1, 4, 2], "created: desc");
// names: case-insensitive, stable id tiebreak.
eq(ids(sortLists(rows, "name_asc")), [2, 4, 1, 3], "name asc: case-insensitive, id tiebreak");
eq(ids(sortLists(rows, "name_desc")), [3, 1, 4, 2], "name desc");
// item counts, with name tiebreak for equal counts.
eq(ids(sortLists(rows, "items_desc")), [3, 1, 2, 4], "items desc: count then name");
eq(ids(sortLists(rows, "items_asc")), [2, 4, 1, 3], "items asc: count then name");

// Does not mutate the input, and handles empty lists.
const input = [...rows];
const sorted = sortLists(input, "name_asc");
eq(ids(input), [1, 2, 3, 4], "input order untouched");
eq(sorted !== rows, true, "returns a new array");
eq(sortLists([], "items_desc"), [], "empty stays empty");

// Missing or malformed timestamps sort last instead of throwing.
const bad = [
  list({ id: 1, updated_at: "not a date" }),
  list({ id: 2, updated_at: null }),
  list({ id: 3, updated_at: "2026-01-05T00:00:00Z" }),
];
eq(ids(sortLists(bad, "updated")), [3, 2, 1], "bad timestamps sort last by id");

console.log(`check:list-sort - ${passed} assertions passed`);
