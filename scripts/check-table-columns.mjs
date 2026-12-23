// Downloads table column registry check (no test runner needed). Usage: npm run check:columns
import {
  DEFAULT_TABLE_COLUMNS,
  DOWNLOAD_TABLE_COLUMNS,
  compareTableColumn,
  defaultTableSortDir,
  etaSortValue,
  isTableSortCol,
  nextTableSort,
  tableColumnMeta,
} from "../src/components/downloads/downloadTableColumns.ts";
import { sortDownloads } from "../src/components/downloads/downloadsSelector.ts";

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
function sign(actual, expected, label) {
  const s = Math.sign(actual);
  if (s !== expected) {
    console.error(`FAIL ${label}\n  expected sign ${expected}\n  actual   ${actual}`);
    process.exit(1);
  }
  passed += 1;
}

const MAX = Number.MAX_SAFE_INTEGER;
let seq = 0;
function torrent(over = {}) {
  seq += 1;
  return {
    hash: `h${seq}`,
    name: `Name ${seq}`,
    size: 1000,
    progress: 0.5,
    dlspeed: 100,
    upspeed: 0,
    eta: 100,
    state: "downloading",
    num_seeds: 5,
    num_leechs: 3,
    save_path: "C:/downloads",
    content_path: "C:/downloads/x",
    added_on: seq,
    category: "",
    title: `Title ${seq}`,
    year: 2020,
    director: null,
    genres: [],
    media_type: "movie",
    tmdb_id: null,
    poster_local_path: null,
    rating: null,
    runtime: null,
    resolution: null,
    is_media: true,
    media_item_id: null,
    ...over,
  };
}

// ----- registry shape -------------------------------------------------------
const keys = DOWNLOAD_TABLE_COLUMNS.map((c) => c.key);
eq(keys, ["title", "type", "status", "progress", "size", "speed", "eta", "seeds", "peers"], "registry: ordered keys");
eq(new Set(keys).size, keys.length, "registry: keys unique");
eq(DEFAULT_TABLE_COLUMNS, keys, "registry: defaults derive from registry order");
eq(
  DOWNLOAD_TABLE_COLUMNS.map((c) => c.label),
  ["Title", "Type", "Status", "Progress", "Size", "Speed", "ETA", "Seeds", "Peers"],
  "registry: labels",
);
eq(
  DOWNLOAD_TABLE_COLUMNS.map((c) => [c.key, c.headerClass]),
  [
    ["title", "px-3.5 py-2.5"],
    ["type", "w-24 px-3 py-2.5"],
    ["status", "w-28 px-3 py-2.5"],
    ["progress", "w-40 px-3 py-2.5"],
    ["size", "w-24 px-3 py-2.5 text-right"],
    ["speed", "w-24 px-3 py-2.5 text-right"],
    ["eta", "w-20 px-3 py-2.5 text-right"],
    ["seeds", "w-16 px-3 py-2.5 text-right"],
    ["peers", "w-16 px-3 py-2.5 text-right"],
  ],
  "registry: header classes",
);
eq(
  DOWNLOAD_TABLE_COLUMNS.map((c) => c.align),
  ["left", "left", "left", "left", "right", "right", "right", "right", "right"],
  "registry: alignment",
);
eq(
  DOWNLOAD_TABLE_COLUMNS.filter((c) => c.locked).map((c) => c.key),
  ["title"],
  "registry: only title is locked",
);
eq(
  DOWNLOAD_TABLE_COLUMNS.map((c) => [c.key, c.defaultSortDir]),
  [
    ["title", "asc"],
    ["type", "asc"],
    ["status", "asc"],
    ["progress", "desc"],
    ["size", "desc"],
    ["speed", "desc"],
    ["eta", "asc"],
    ["seeds", "desc"],
    ["peers", "desc"],
  ],
  "registry: default sort directions",
);
for (const col of keys) {
  eq(tableColumnMeta(col).key, col, `meta: ${col} resolves to itself`);
  eq(defaultTableSortDir(col), tableColumnMeta(col).defaultSortDir, `meta: ${col} default dir helper matches`);
  eq(isTableSortCol(col), true, `valid: ${col} accepted`);
}
eq(tableColumnMeta("title").locked, true, "meta: title meta locked");
eq(tableColumnMeta("size").align, "right", "meta: size meta right aligned");
for (const bad of [null, undefined, "", "Title", "name", "TITLE", 1, {}, []]) {
  eq(isTableSortCol(bad), false, `valid: ${JSON.stringify(bad)} rejected`);
}
eq(DEFAULT_TABLE_COLUMNS.length, 9, "registry: nine default columns");

// ----- eta clamp ------------------------------------------------------------
eq(etaSortValue(-1), MAX, "eta: negative clamps to sentinel");
eq(etaSortValue(-0.1), MAX, "eta: fractional negative clamps");
eq(etaSortValue(0), 0, "eta: zero kept");
eq(etaSortValue(1234), 1234, "eta: normal value kept");
eq(etaSortValue(8_639_999), 8_639_999, "eta: last valid value kept");
eq(etaSortValue(8_640_000), MAX, "eta: upper boundary clamps");
eq(etaSortValue(9_000_000), MAX, "eta: larger value clamps");
eq(etaSortValue(Number.NaN), MAX, "eta: NaN clamps");
eq(etaSortValue(Number.POSITIVE_INFINITY), MAX, "eta: infinity clamps");

// ----- comparators ----------------------------------------------------------
const a = torrent({
  title: "Alpha",
  name: "alpha-file",
  is_media: true,
  media_type: "movie",
  progress: 0.2,
  state: "downloading",
  added_on: 5,
  size: 10,
  dlspeed: 20,
  eta: 30,
  num_seeds: 40,
  num_leechs: 50,
});
const b = torrent({
  title: "Beta",
  name: "beta-file",
  is_media: true,
  media_type: "tv",
  progress: 0.8,
  state: "pausedUP",
  added_on: 9,
  size: 90,
  dlspeed: 80,
  eta: 70,
  num_seeds: 60,
  num_leechs: 30,
});

sign(compareTableColumn("title", a, b), -1, "compare title: Alpha < Beta");
sign(compareTableColumn("title", b, a), 1, "compare title: Beta > Alpha");
eq(compareTableColumn("title", a, { ...a, name: "zzz" }), 0, "compare title: equal display titles tie despite different names");
const titleByName = compareTableColumn("title", torrent({ title: "", name: "Zeta" }), torrent({ title: "", name: "Alpha" }));
sign(titleByName, 1, "compare title: falls back to name");
sign(compareTableColumn("type", a, b), -1, "compare type: movie before tv");
sign(compareTableColumn("status", a, b), -1, "compare status: downloading before completed");
const statusTie = compareTableColumn(
  "status",
  torrent({ state: "pausedDL", progress: 0.5, added_on: 1 }),
  torrent({ state: "pausedDL", progress: 0.5, added_on: 2 }),
);
sign(statusTie, 1, "compare status: tie-break added_on desc");
sign(compareTableColumn("progress", a, b), -1, "compare progress: ascending");
eq(compareTableColumn("progress", a, { ...a }), 0, "compare progress: equal");
sign(compareTableColumn("size", a, b), -1, "compare size: ascending");
sign(compareTableColumn("speed", a, b), -1, "compare speed: ascending");
sign(compareTableColumn("eta", a, b), -1, "compare eta: ascending");
sign(
  compareTableColumn("eta", torrent({ eta: 100 }), torrent({ eta: 8_640_000 })),
  -1,
  "compare eta: valid sorts before clamped",
);
eq(
  compareTableColumn("eta", torrent({ eta: -5 }), torrent({ eta: 8_640_000 })),
  0,
  "compare eta: both invalid clamp to the same sentinel",
);
sign(compareTableColumn("seeds", a, b), -1, "compare seeds: ascending");
sign(compareTableColumn("peers", a, b), 1, "compare peers: ascending (a has more leeches)");

// type tie-break uses title || name
const typeTie = compareTableColumn(
  "type",
  torrent({ is_media: false, media_type: "program", title: "", name: "Alpha" }),
  torrent({ is_media: false, media_type: "program", title: "Zed", name: "Zed-file" }),
);
sign(typeTie, -1, "compare type: tie-break title || name");

// ----- nextTableSort --------------------------------------------------------
eq(nextTableSort(null, "title"), { col: "title", dir: "asc" }, "toggle: title starts asc");
eq(nextTableSort(null, "type"), { col: "type", dir: "asc" }, "toggle: type starts asc");
eq(nextTableSort(null, "status"), { col: "status", dir: "asc" }, "toggle: status starts asc");
eq(nextTableSort(null, "eta"), { col: "eta", dir: "asc" }, "toggle: eta starts asc");
eq(nextTableSort(null, "progress"), { col: "progress", dir: "desc" }, "toggle: progress starts desc");
eq(nextTableSort(null, "size"), { col: "size", dir: "desc" }, "toggle: size starts desc");
eq(nextTableSort(null, "speed"), { col: "speed", dir: "desc" }, "toggle: speed starts desc");
eq(nextTableSort(null, "seeds"), { col: "seeds", dir: "desc" }, "toggle: seeds starts desc");
eq(nextTableSort(null, "peers"), { col: "peers", dir: "desc" }, "toggle: peers starts desc");
eq(
  nextTableSort({ col: "title", dir: "asc" }, "title"),
  { col: "title", dir: "desc" },
  "toggle: active column flips asc to desc",
);
eq(
  nextTableSort({ col: "size", dir: "desc" }, "size"),
  { col: "size", dir: "asc" },
  "toggle: active column flips desc to asc",
);
eq(
  nextTableSort({ col: "size", dir: "desc" }, "title"),
  { col: "title", dir: "asc" },
  "toggle: switching column uses the new column default",
);
eq(
  nextTableSort({ col: "title", dir: "asc" }, "seeds"),
  { col: "seeds", dir: "desc" },
  "toggle: switching to desc-default column",
);
// input not mutated
const prevSort = { col: "title", dir: "asc" };
nextTableSort(prevSort, "title");
eq(prevSort, { col: "title", dir: "asc" }, "toggle: previous sort object not mutated");

// ----- registry comparators match selector sorting -------------------------
const fixture = [
  torrent({ hash: "f1", title: "", name: "Zulu", is_media: true, media_type: "movie", state: "uploading", progress: 1, added_on: 3, size: 30, dlspeed: 0, eta: 8_640_000, num_seeds: 2, num_leechs: 9 }),
  torrent({ hash: "f2", title: "Alpha", name: "alpha", is_media: true, media_type: "tv", state: "downloading", progress: 0.1, added_on: 1, size: 10, dlspeed: 50, eta: 100, num_seeds: 8, num_leechs: 1 }),
  torrent({ hash: "f3", title: "Mike", name: "mike", is_media: false, media_type: "game", state: "pausedDL", progress: 0.5, added_on: 2, size: 20, dlspeed: 20, eta: -1, num_seeds: 4, num_leechs: 4 }),
  torrent({ hash: "f4", title: "Bravo", name: "bravo", is_media: false, media_type: "other", state: "pausedDL", progress: 0, added_on: 4, size: 40, dlspeed: 80, eta: 0, num_seeds: 6, num_leechs: 6 }),
  torrent({ hash: "f5", title: "Alpha", name: "alpha2", is_media: true, media_type: "movie", state: "error", progress: 0.3, added_on: 5, size: 5, dlspeed: 10, eta: 500, num_seeds: 6, num_leechs: 2 }),
];
for (const col of keys) {
  for (const dir of ["asc", "desc"]) {
    const mul = dir === "asc" ? 1 : -1;
    const expected = [...fixture].sort((x, y) => mul * compareTableColumn(col, x, y)).map((t) => t.hash);
    const actual = sortDownloads(
      fixture,
      "",
      { sortBy: "added_desc", tableSort: { col, dir }, viewMode: "table" },
    ).map((t) => t.hash);
    eq(actual, expected, `integration: selector table sort matches comparator for ${col} ${dir}`);
  }
}
// grid view ignores registry table sort
eq(
  sortDownloads(fixture, "", { sortBy: "added_desc", tableSort: { col: "title", dir: "asc" }, viewMode: "grid" }).map((t) => t.hash),
  ["f5", "f4", "f1", "f3", "f2"],
  "integration: grid view ignores table sort",
);

console.log(`check:columns - ${passed} assertions passed`);

