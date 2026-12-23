// List-view prefs check (no test runner needed). Usage: npm run check:listprefs
import {
  DEFAULT_LIST_PREFS,
  defaultListPrefs,
  listPrefsKey,
  loadListPrefs,
  normalizeListPrefs,
  resetListFilters,
  saveListPrefs,
} from "../src/components/list-detail/listPrefs.ts";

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

function fakeStorage(initial = {}) {
  const data = { ...initial };
  let writes = 0;
  return {
    getItem: (k) => (k in data ? data[k] : null),
    setItem: (k, v) => {
      data[k] = v;
      writes += 1;
    },
    snapshot: () => ({ ...data }),
    writes: () => writes,
  };
}

eq(listPrefsKey(7), "watchflow_list_prefs_7", "key: list id embedded");
eq(listPrefsKey(0), "watchflow_list_prefs_0", "key: zero list id");

const defaults = defaultListPrefs();
eq(defaults, DEFAULT_LIST_PREFS, "defaults: match exported constant");
eq(defaults, {
  search: "",
  statusFilter: "all",
  selectedGenres: [],
  departmentFilter: "all",
  sortBy: "order",
  sortOrder: "asc",
  groupBy: "none",
  viewMode: "grid",
}, "defaults: shape and values");

// fresh genres array per call
const d1 = defaultListPrefs();
d1.selectedGenres.push("Drama");
eq(defaultListPrefs().selectedGenres, [], "defaults: genres array is fresh per call");
eq(DEFAULT_LIST_PREFS.selectedGenres, [], "defaults: exported constant not mutated");

// ----- load edge cases ------------------------------------------------------
eq(loadListPrefs(1, fakeStorage()), defaults, "load: missing key gives defaults");
eq(loadListPrefs(1, null), defaults, "load: null storage gives defaults");
eq(loadListPrefs(1, fakeStorage({ [listPrefsKey(1)]: "{oops" })), defaults, "load: corrupt json gives defaults");
eq(loadListPrefs(1, fakeStorage({ [listPrefsKey(1)]: "null" })), defaults, "load: null json gives defaults");
eq(loadListPrefs(1, fakeStorage({ [listPrefsKey(1)]: "[]" })), defaults, "load: array json gives defaults");
eq(loadListPrefs(1, fakeStorage({ [listPrefsKey(1)]: "42" })), defaults, "load: number json gives defaults");
eq(loadListPrefs(1, fakeStorage({ [listPrefsKey(1)]: "{}" })), defaults, "load: empty object gives defaults");
eq(loadListPrefs(2, fakeStorage({ [listPrefsKey(1)]: JSON.stringify({ search: "x" }) })), defaults, "load: other list key ignored");

// ----- round trip -----------------------------------------------------------
const full = {
  search: "dune",
  statusFilter: "completed",
  selectedGenres: ["Sci-Fi", "Drama"],
  departmentFilter: "Director",
  sortBy: "rating",
  sortOrder: "desc",
  groupBy: "decade",
  viewMode: "notes",
};
const storage = fakeStorage();
saveListPrefs(3, full, storage);
eq(storage.writes(), 1, "save: writes once");
eq(Object.keys(storage.snapshot()), [listPrefsKey(3)], "save: uses the established key");
eq(
  storage.snapshot()[listPrefsKey(3)],
  JSON.stringify({
    search: "dune",
    statusFilter: "completed",
    selectedGenres: ["Sci-Fi", "Drama"],
    departmentFilter: "Director",
    sortBy: "rating",
    sortOrder: "desc",
    groupBy: "decade",
    viewMode: "notes",
  }),
  "save: payload keeps field order and all eight fields",
);
eq(loadListPrefs(3, storage), full, "load: full record round trips");

// ----- normalisation / sanitisation ----------------------------------------
eq(
  normalizeListPrefs({ search: "abc" }),
  { ...defaults, search: "abc" },
  "normalize: partial record fills other defaults",
);
eq(
  normalizeListPrefs({
    search: 5,
    statusFilter: null,
    selectedGenres: ["A", 2, null, "B"],
    departmentFilter: {},
    sortBy: "bad",
    sortOrder: "sideways",
    groupBy: "nope",
    viewMode: "list",
  }),
  { ...defaults, selectedGenres: ["A", "B"] },
  "normalize: wrong-typed fields fall back and genres sanitised",
);
eq(
  normalizeListPrefs({ selectedGenres: "Drama" }),
  defaults,
  "normalize: genres string rejected",
);
eq(
  normalizeListPrefs({ selectedGenres: [] }).selectedGenres,
  [],
  "normalize: empty genres kept",
);
for (const sortBy of ["order", "rating", "release", "title", "department"]) {
  eq(normalizeListPrefs({ sortBy }).sortBy, sortBy, `normalize: sortBy ${sortBy} accepted`);
}
for (const sortOrder of ["asc", "desc"]) {
  eq(normalizeListPrefs({ sortOrder }).sortOrder, sortOrder, `normalize: sortOrder ${sortOrder} accepted`);
}
for (const groupBy of ["none", "curator_tier", "status", "media_type", "decade", "department"]) {
  eq(normalizeListPrefs({ groupBy }).groupBy, groupBy, `normalize: groupBy ${groupBy} accepted`);
}
for (const viewMode of ["grid", "notes"]) {
  eq(normalizeListPrefs({ viewMode }).viewMode, viewMode, `normalize: viewMode ${viewMode} accepted`);
}
eq(normalizeListPrefs({ statusFilter: "in_progress" }).statusFilter, "in_progress", "normalize: arbitrary status id string kept");
eq(normalizeListPrefs({ departmentFilter: "Actor" }).departmentFilter, "Actor", "normalize: department string kept");
eq(normalizeListPrefs(null), defaults, "normalize: null gives defaults");
eq(normalizeListPrefs(["search"]), defaults, "normalize: array gives defaults");
const reloaded = normalizeListPrefs(full);
eq(reloaded, full, "normalize: complete valid record unchanged");
// returned genres array is independent from stored array
const rawGenres = ["A"];
const normalized = normalizeListPrefs({ selectedGenres: rawGenres });
rawGenres.push("B");
eq(normalized.selectedGenres, ["A"], "normalize: genres copied, not aliased");

// ----- reset filters --------------------------------------------------------
eq(resetListFilters(full), {
  search: "",
  statusFilter: "all",
  selectedGenres: [],
  departmentFilter: "all",
  sortBy: "order",
  sortOrder: "asc",
  groupBy: "decade",
  viewMode: "notes",
}, "reset: six filter/sort fields cleared, groupBy and viewMode kept");
eq(resetListFilters(defaults), defaults, "reset: defaults unchanged");
const beforeReset = { ...full, selectedGenres: [...full.selectedGenres] };
resetListFilters(beforeReset);
eq(beforeReset, full, "reset: input record not mutated");

// ----- list isolation + storage failures ------------------------------------
const shared = fakeStorage();
saveListPrefs(1, { ...full, search: "one" }, shared);
saveListPrefs(2, { ...defaults, search: "two" }, shared);
eq(loadListPrefs(1, shared).search, "one", "isolation: list 1 keeps its prefs");
eq(loadListPrefs(2, shared).search, "two", "isolation: list 2 keeps its prefs");
const broken = {
  getItem: () => {
    throw new Error("no");
  },
  setItem: () => {
    throw new Error("full");
  },
};
eq(loadListPrefs(1, broken), defaults, "storage: throwing getItem gives defaults");
let threw = false;
try {
  saveListPrefs(1, full, broken);
} catch {
  threw = true;
}
eq(threw, false, "storage: throwing setItem swallowed");

console.log(`check:listprefs - ${passed} assertions passed`);
