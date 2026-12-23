// Saved downloads filters check (no test runner needed). Usage: npm run check:filters
import { DEFAULT_TABLE_COLUMNS } from "../src/components/downloads/downloadTableColumns.ts";
import {
  loadSavedDownloadsFilters,
  normalizeSavedDownloadsFilters,
  normalizeTableColumns,
  saveSavedDownloadsFilters,
} from "../src/components/downloads/downloadsFilters.ts";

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

const KEY = "watchflow_downloads_filters";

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

const defaults = {
  stateFilter: "all",
  mediaTypeFilter: "everything",
  genres: [],
  year: "all",
  sortBy: "added_desc",
  tableSort: null,
  tableColumns: DEFAULT_TABLE_COLUMNS,
  hiddenTableColumns: [],
};
const withDefaultColumns = (over = {}) => ({ ...defaults, ...over, tableColumns: [...DEFAULT_TABLE_COLUMNS] });

// ----- defaults / empty -----------------------------------------------------
eq(loadSavedDownloadsFilters(fakeStorage()), defaults, "load: missing key gives defaults");
eq(loadSavedDownloadsFilters(null), defaults, "load: null storage gives defaults");
eq(loadSavedDownloadsFilters(fakeStorage({ [KEY]: "{oops" })), defaults, "load: corrupt json gives defaults");
eq(loadSavedDownloadsFilters(fakeStorage({ [KEY]: "null" })), defaults, "load: null json gives defaults");
eq(loadSavedDownloadsFilters(fakeStorage({ [KEY]: JSON.stringify({}) })), defaults, "load: empty object gives defaults");

// ----- round trip -----------------------------------------------------------
const full = {
  stateFilter: "paused",
  mediaTypeFilter: "tv",
  genres: ["Drama", "Sci-Fi"],
  year: "2020s",
  sortBy: "title_asc",
  tableSort: { col: "seeds", dir: "desc" },
  tableColumns: ["title", "status", "seeds", "eta"],
  hiddenTableColumns: ["peers", "size"],
};
const storage = fakeStorage();
saveSavedDownloadsFilters(full, storage);
eq(storage.writes(), 1, "save: writes once");
eq(Object.keys(storage.snapshot()), [KEY], "save: uses the established key");
eq(
  loadSavedDownloadsFilters(storage),
  {
    ...full,
    tableColumns: ["title", "status", "seeds", "eta", "type", "progress", "size", "speed", "peers"],
  },
  "load: full record round trips (missing default columns re-appended)",
);

// ----- field sanitisation ---------------------------------------------------
eq(
  normalizeSavedDownloadsFilters({ stateFilter: "paused", mediaTypeFilter: "game", genres: ["A", 2, null], year: "1990s", sortBy: "status" }),
  withDefaultColumns({ stateFilter: "paused", mediaTypeFilter: "game", genres: ["A"], year: "1990s", sortBy: "status" }),
  "normalize: valid fields kept, genres sanitised",
);
eq(
  normalizeSavedDownloadsFilters({ genres: "Drama", year: 2020 }),
  withDefaultColumns(),
  "normalize: wrong-typed fields fall back",
);
eq(
  normalizeSavedDownloadsFilters({ tableSort: { col: "nope", dir: "asc" } }),
  withDefaultColumns(),
  "normalize: unknown tableSort column rejected",
);
eq(
  normalizeSavedDownloadsFilters({ tableSort: { col: "title", dir: "sideways" } }),
  withDefaultColumns(),
  "normalize: bad tableSort direction rejected",
);
eq(
  normalizeSavedDownloadsFilters({ tableSort: { col: "title", dir: "asc" } }).tableSort,
  { col: "title", dir: "asc" },
  "normalize: valid tableSort kept",
);

// ----- table columns --------------------------------------------------------
eq(normalizeTableColumns(undefined), DEFAULT_TABLE_COLUMNS, "columns: missing gives defaults");
eq(
  normalizeTableColumns(["status", "title", "status", "bogus"]),
  ["status", "title", "type", "progress", "size", "speed", "eta", "seeds", "peers"],
  "columns: deduped, invalid dropped, missing appended in default order",
);
eq(normalizeTableColumns(DEFAULT_TABLE_COLUMNS), DEFAULT_TABLE_COLUMNS, "columns: defaults unchanged");
eq(
  normalizeSavedDownloadsFilters({ hiddenTableColumns: ["title", "size", "nope", "size", 4] }).hiddenTableColumns,
  ["size", "size"],
  "hidden columns: title and invalid dropped (duplicates preserved as before)",
);
eq(
  normalizeSavedDownloadsFilters({ hiddenTableColumns: "size" }).hiddenTableColumns,
  [],
  "hidden columns: wrong type gives empty",
);

// ----- storage failure ------------------------------------------------------
const broken = { getItem: () => { throw new Error("no"); }, setItem: () => { throw new Error("full"); } };
eq(loadSavedDownloadsFilters(broken), defaults, "load: throwing storage gives defaults");
let threw = false;
try {
  saveSavedDownloadsFilters(full, broken);
} catch {
  threw = true;
}
eq(threw, false, "save: throwing storage swallowed");
eq(storage.writes(), 1, "save: repeated checks did not touch fake storage");

console.log(`check:filters - ${passed} assertions passed`);
