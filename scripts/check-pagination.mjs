// Pagination helper checks (no test runner needed).
// Usage: npm run check:pagination
import {
  DIARY_PAGE_SIZE,
  ENTRIES_PAGE_SIZE,
  buildPageItems,
  paginateItems,
} from "../src/lib/pagination.ts";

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

const items = Array.from({ length: 120 }, (_, i) => i + 1);

eq(DIARY_PAGE_SIZE, 50, "diary page size");
eq(ENTRIES_PAGE_SIZE, 24, "entries page size");

{
  const p1 = paginateItems(items, 1, 50);
  eq(p1.totalPages, 3, "50/page: total pages");
  eq(p1.safePage, 1, "50/page: page 1");
  eq(p1.pageSize, 50, "50/page: page size");
  eq(p1.items.length, 50, "50/page: first page length");
  eq([p1.items[0], p1.items[49]], [1, 50], "50/page: first page bounds");

  const p2 = paginateItems(items, 2, 50);
  eq(p2.safePage, 2, "50/page: page 2");
  eq([p2.items[0], p2.items[49]], [51, 100], "50/page: second page bounds");

  const p3 = paginateItems(items, 3, 50);
  eq(p3.items.length, 20, "50/page: last page remainder");
  eq([p3.items[0], p3.items[19]], [101, 120], "50/page: last page bounds");

  const beyond = paginateItems(items, 99, 50);
  eq(beyond.safePage, 3, "50/page: beyond clamps to last page");
  eq(beyond.items.length, 20, "50/page: clamped page items");

  const zero = paginateItems(items, 0, 50);
  eq([zero.safePage, zero.items[0]], [1, 1], "50/page: page 0 clamps to first");

  const negative = paginateItems(items, -4, 50);
  eq(negative.safePage, 1, "50/page: negative page clamps to first");
}

{
  const p = paginateItems(items, 1, 24);
  eq(p.totalPages, 5, "24/page: total pages");
  eq(p.items.length, 24, "24/page: page length");
  const last = paginateItems(items, 5, 24);
  eq(last.items.length, 24, "24/page: last page full");

  const exact = paginateItems(items.slice(0, 48), 2, 24);
  eq([exact.totalPages, exact.safePage, exact.items.length], [2, 2, 24], "24/page: exact multiple");

  const empty = paginateItems([], 4, 24);
  eq([empty.totalPages, empty.safePage, empty.items.length], [1, 1, 0], "empty list");

  const single = paginateItems([7], 1, 24);
  eq([single.totalPages, single.items], [1, [7]], "single item");

  const badSize = paginateItems(items, 1, 0);
  eq([badSize.pageSize, badSize.totalPages], [1, 120], "page size clamps to at least 1");
}

// Numbered page window: first and last are always visible, gaps collapse.
eq(buildPageItems(1, 1), [1], "window: single page");
eq(buildPageItems(2, 5), [1, 2, 3, 4, 5], "window: short paginator lists every page");
eq(buildPageItems(4, 7), [1, 2, 3, 4, 5, 6, 7], "window: seven pages still lists every page");
eq(buildPageItems(1, 10), [1, 2, 3, 4, "ellipsis", 10], "window: first page reaches the last");
eq(buildPageItems(2, 10), [1, 2, 3, 4, "ellipsis", 10], "window: second page");
eq(buildPageItems(3, 10), [1, 2, 3, 4, "ellipsis", 10], "window: third page");
eq(buildPageItems(4, 10), [1, "ellipsis", 3, 4, 5, "ellipsis", 10], "window: fourth page");
eq(buildPageItems(5, 10), [1, "ellipsis", 4, 5, 6, "ellipsis", 10], "window: middle page");
eq(buildPageItems(6, 10), [1, "ellipsis", 5, 6, 7, "ellipsis", 10], "window: sixth page");
eq(buildPageItems(7, 10), [1, "ellipsis", 6, 7, 8, "ellipsis", 10], "window: seventh page");
eq(buildPageItems(8, 10), [1, "ellipsis", 7, 8, 9, 10], "window: near the end");
eq(buildPageItems(9, 10), [1, "ellipsis", 7, 8, 9, 10], "window: second-to-last page");
eq(buildPageItems(10, 10), [1, "ellipsis", 7, 8, 9, 10], "window: last page");
eq(buildPageItems(99, 10), [1, "ellipsis", 7, 8, 9, 10], "window: out-of-range page clamps");
eq(buildPageItems(0, 10), [1, 2, 3, 4, "ellipsis", 10], "window: page zero clamps");
eq(buildPageItems(1, 0), [1], "window: zero total pages clamps to one");

for (const total of [1, 2, 7, 8, 9, 10, 25, 100]) {
  for (const page of [1, 2, 3, 4, 5, Math.ceil(total / 2), total - 1, total]) {
    const items = buildPageItems(page, total);
    const numbered = items.filter((item) => typeof item === "number");
    const safe = Math.min(Math.max(1, page), total);
    const ok =
      numbered[0] === 1 &&
      numbered[numbered.length - 1] === total &&
      numbered.includes(safe) &&
      numbered.every((value, index) => index === 0 || value > numbered[index - 1]) &&
      items.every((item, index) => item === "ellipsis" || typeof item === "number") &&
      items.every((item, index) => index === 0 || !(item === "ellipsis" && items[index - 1] === "ellipsis"));
    eq(ok, true, `window invariant: page ${page} of ${total}`);
  }
}

console.log(`pagination checks passed: ${passed}`);
