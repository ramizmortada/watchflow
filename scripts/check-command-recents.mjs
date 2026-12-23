// CommandSearch recents history check (no test runner needed). Usage: npm run check:recents
import {
  loadRecentSearches,
  recentKey,
  recordRecentSearch,
  removeRecentSearch,
  saveRecentSearches,
  SEARCH_TABS,
} from "../src/components/command-search/recents.ts";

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

const KEY = "watchflow_cmd_recent_searches";
const lib = (id, title = `Title ${id}`) => ({
  tab: "movie",
  query: title,
  target: { kind: "library", id, title, year: 2020, mediaType: "movie", posterLocalPath: null },
});
const person = (name) => ({ tab: "person", query: name, target: { kind: "person", name } });
const plain = (query, tab = "tv") => ({ tab, query });

// ----- identity -------------------------------------------------------------
eq(recentKey(lib(7)), "library:7", "key: library target wins over query");
eq(
  recentKey({ tab: "movie", query: "x", target: { kind: "discover", target: { tmdbId: 5, mediaType: "tv", title: "T" } } }),
  "discover:tv:5",
  "key: discover target",
);
eq(recentKey(person("  Denis Villeneuve ")), "person:denis villeneuve", "key: person trimmed lowercase");
eq(recentKey(plain("  Dune  ")), "query:dune", "key: query trimmed lowercase");

// ----- record ---------------------------------------------------------------
const empty = [];
eq(recordRecentSearch(empty, plain("  ")), empty, "record: empty query returns same list");
eq(recordRecentSearch(empty, lib(1)).map((r) => r.query), ["Title 1"], "record: library target kept");
const trimmed = recordRecentSearch(empty, plain("  dune  "));
eq(trimmed[0].query, "dune", "record: query trimmed");
eq(recordRecentSearch(trimmed, plain("   ")), trimmed, "record: blank query keeps previous list ref");

let list = [];
for (let i = 1; i <= 8; i += 1) list = recordRecentSearch(list, plain(`q${i}`));
eq(list.length, 6, "record: capped at 6");
eq(list.map((r) => r.query), ["q8", "q7", "q6", "q5", "q4", "q3"], "record: newest first, oldest dropped");

const moved = recordRecentSearch(list, plain("Q4"));
eq(moved[0].query, "Q4", "record: duplicate moves to top");
eq(moved.filter((r) => r.query.toLowerCase() === "q4").length, 1, "record: duplicate removed");
eq(moved.length, 6, "record: stays capped after move");

const libA = recordRecentSearch(empty, lib(1));
const libAgain = recordRecentSearch(recordRecentSearch(libA, { ...lib(1), query: "older" }), { ...lib(1), query: "different text" });
eq(libAgain.length, 1, "record: same library id dedupes despite different query text");
eq(libAgain[0].query, "different text", "record: newest query text kept");

// ----- remove ---------------------------------------------------------------
const two = [lib(1), lib(2)];
eq(removeRecentSearch(two, "library:1").map((r) => r.target.id), [2], "remove: drops matching key");
eq(removeRecentSearch(two, "library:9"), two, "remove: unknown key leaves list equal");

// ----- save / load round trip ----------------------------------------------
const storage = fakeStorage();
saveRecentSearches([lib(1), person("Ari Aster"), plain("dune")], storage);
eq(storage.writes(), 1, "save: writes once");
const loaded = loadRecentSearches(storage);
eq(loaded.length, 3, "load: round trip count");
eq(loaded[0].target, lib(1).target, "load: library target round trip");
eq(loaded[1].target, { kind: "person", name: "Ari Aster" }, "load: person target round trip");
eq(loaded[2].query, "dune", "load: query-only round trip");

// ----- load sanitisation ----------------------------------------------------
eq(loadRecentSearches(fakeStorage()), [], "load: missing key -> empty");
eq(loadRecentSearches(fakeStorage({ [KEY]: "{not json" })), [], "load: corrupt json -> empty");
eq(loadRecentSearches(fakeStorage({ [KEY]: JSON.stringify({ nope: true }) })), [], "load: non-array -> empty");
eq(loadRecentSearches(null), [], "load: null storage -> empty");

const weird = [
  null,
  42,
  { tab: "movie", query: "  " },
  { tab: "bogus", query: "x" },
  { tab: "tv", query: "ok", target: { kind: "person", name: "  " } },
  { tab: "movie", query: "lib", target: { kind: "library", id: "7", title: "bad id" } },
  { tab: "movie", query: "still ok", target: { kind: "person", name: "  Someone  " } },
];
const cleaned = loadRecentSearches(fakeStorage({ [KEY]: JSON.stringify(weird) }));
eq(cleaned.length, 4, "load: invalid entries dropped");
eq(cleaned[0], { tab: "library", query: "x" }, "load: unknown tab falls back to library");
eq(cleaned[1], { tab: "tv", query: "ok" }, "load: empty person target dropped, query kept");
eq(cleaned[2], { tab: "movie", query: "lib" }, "load: invalid library target dropped, query kept");
eq(cleaned[3].target, { kind: "person", name: "Someone" }, "load: person name trimmed");

const discoverWeird = {
  tab: "person",
  query: "d",
  target: {
    kind: "discover",
    target: {
      tmdbId: 9,
      mediaType: "movie",
      title: "Dune",
      genres: ["Sci-Fi", 3, null],
      year: "2021",
      inLibraryId: "2",
    },
  },
};
const parsedDiscover = loadRecentSearches(fakeStorage({ [KEY]: JSON.stringify([discoverWeird]) }));
eq(parsedDiscover.length, 1, "load: valid discover target kept");
eq(parsedDiscover[0].target.target, {
  tmdbId: 9,
  mediaType: "movie",
  title: "Dune",
  year: null,
  posterSrc: null,
  overview: null,
  director: null,
  genres: ["Sci-Fi"],
  runtime: null,
  inLibraryId: null,
}, "load: discover target sanitised field by field");

const dupes = [lib(1), lib(1), plain("x"), plain("X")];
eq(loadRecentSearches(fakeStorage({ [KEY]: JSON.stringify(dupes) })).length, 2, "load: stored duplicates collapsed");

const many = Array.from({ length: 9 }, (_, i) => plain(`m${i}`));
eq(loadRecentSearches(fakeStorage({ [KEY]: JSON.stringify(many) })).length, 6, "load: cap enforced on read");

// ----- storage failure ------------------------------------------------------
const broken = { getItem: () => { throw new Error("nope"); }, setItem: () => { throw new Error("full"); } };
eq(loadRecentSearches(broken), [], "load: throwing storage -> empty");
let threw = false;
try {
  saveRecentSearches([plain("x")], broken);
} catch {
  threw = true;
}
eq(threw, false, "save: throwing storage swallowed");
eq(SEARCH_TABS, ["all", "library", "movie", "tv", "person"], "tabs order");

console.log(`check:recents - ${passed} assertions passed`);
