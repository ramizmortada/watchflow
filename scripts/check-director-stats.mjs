// Directors directory stats check (no test runner needed).
// Usage: npm run check:director-stats
import {
  buildDirectorSummaries,
  buildWatchActivityYears,
  collectActivityYears,
  filterDirectorSummaries,
  isDirectorTitle,
  isFeatureFilm,
  isWatchedTitle,
  sortDirectorSummaries,
} from "../src/lib/directorStats.ts";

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

function item(overrides) {
  return {
    id: 1,
    media_type: "movie",
    title: "Title",
    year: 2020,
    director: "Jane Doe",
    runtime: 110,
    watch_status: "untracked",
    track_status: "none",
    ...overrides,
  };
}

eq(isFeatureFilm(item({})), true, "movie with runtime is a feature film");
eq(
  isFeatureFilm(item({ runtime: null })),
  true,
  "movie with unknown runtime is kept",
);
eq(
  isFeatureFilm(item({ runtime: 25 })),
  false,
  "short film is excluded",
);
eq(
  isFeatureFilm(item({ media_type: "tv", runtime: 60 })),
  false,
  "TV series is not a feature film",
);
eq(
  isDirectorTitle(item({ media_type: "tv", runtime: 60 })),
  true,
  "TV series is included in director titles",
);
eq(
  isDirectorTitle(item({ runtime: 25 })),
  false,
  "short film is excluded from director titles",
);
eq(isWatchedTitle(item({ track_status: "completed" })), true, "completed is watched");
eq(isWatchedTitle(item({ watch_status: "watched" })), true, "legacy watched is watched");
eq(isWatchedTitle(item({ track_status: "planned" })), false, "planned is not watched");

const items = [
  item({ id: 1, title: "A", year: 2020, track_status: "completed" }),
  item({ id: 2, title: "B", year: 2021, track_status: "planned" }),
  item({ id: 3, title: "Short", year: 2019, runtime: 20 }),
  item({ id: 4, title: "Show", media_type: "tv", track_status: "completed" }),
  item({ id: 5, title: "C", year: 2022, director: "Jane Doe, John Roe" }),
];
const summaries = buildDirectorSummaries(items);
eq(
  summaries.map((s) => ({
    name: s.name,
    titles: s.items.length,
    watched: s.watchedCount,
    pct: s.watchedPct,
  })),
  [
    { name: "Jane Doe", titles: 4, watched: 2, pct: 50 },
    { name: "John Roe", titles: 1, watched: 0, pct: 0 },
  ],
  "summaries count feature films and TV, exclude shorts, dedupe shared credits",
);
eq(
  buildDirectorSummaries(items, "tv").map((s) => ({
    name: s.name,
    titles: s.items.length,
    watched: s.watchedCount,
    pct: s.watchedPct,
  })),
  [{ name: "Jane Doe", titles: 1, watched: 1, pct: 100 }],
  "tv media filter yields TV directors",
);

const extraItems = [
  item({
    id: 10,
    title: "Old",
    year: 1999,
    director: "Alpha",
    genres: ["Horror"],
    origin_country: ["JP"],
    track_status: "completed",
    last_watched_at: "2026-01-02T10:00:00Z",
  }),
  item({
    id: 11,
    title: "New",
    year: 2024,
    director: "Alpha",
    genres: ["Drama", "Horror"],
    origin_country: ["US"],
    track_status: "planned",
  }),
  item({
    id: 12,
    title: "Only",
    year: 2020,
    director: "Beta",
    genres: ["Drama"],
    origin_country: ["US"],
    track_status: "completed",
    last_watched_at: "2026-03-01T10:00:00Z",
  }),
  item({
    id: 13,
    title: "Show",
    media_type: "tv",
    year: 2022,
    director: "Gamma",
    genres: ["Drama"],
    origin_country: ["GB"],
    runtime: 50,
    track_status: "planned",
  }),
];
const extra = buildDirectorSummaries(extraItems);
const names = (list) => list.map((s) => s.name);
const filters = (overrides) => ({
  genres: [],
  country: "all",
  progress: "all",
  year: "all",
  watchedYear: "all",
  ...overrides,
});

eq(
  names(filterDirectorSummaries(extra, filters({ genres: ["Horror"] }))),
  ["Alpha"],
  "genre filter matches directors with a title in that genre",
);
eq(
  names(filterDirectorSummaries(extra, filters({ genres: ["Horror", "Drama"] }))),
  ["Alpha"],
  "multi-genre filter requires one title with every selected genre",
);
eq(
  names(filterDirectorSummaries(extra, filters({ genres: ["Horror", "Comedy"] }))),
  [],
  "multi-genre filter rejects directors without a matching title",
);
eq(
  names(filterDirectorSummaries(extra, filters({ country: "US" }))),
  ["Alpha", "Beta"],
  "country filter matches title origin country",
);
eq(
  names(filterDirectorSummaries(extra, filters({ year: "1990s" }))),
  ["Alpha"],
  "release decade filter matches title year in decade",
);
eq(
  names(filterDirectorSummaries(extra, filters({ year: "2024" }))),
  ["Alpha"],
  "release year filter matches exact title year",
);
eq(
  names(filterDirectorSummaries(extra, filters({ year: "2022" }))),
  ["Gamma"],
  "release year filter matches TV title year",
);

const diaryEntries = [
  // id 10 has an imported last_watched_at in 2026, but the diary places the
  // watch in 2025: the diary wins.
  { media_item_id: 10, logged_date: "2025-06-01", created_at: "2026-12-01T10:00:00Z" },
  // id 11 has no logged date: the entry creation date is the fallback.
  { media_item_id: 11, logged_date: null, created_at: "2024-02-01T10:00:00Z" },
  // id 12 has no diary entries: its own watch timestamp is used.
  // id 13's diary entry places it in 2023.
  { media_item_id: 13, logged_date: "2023-05-05", created_at: "2026-12-01T10:00:00Z" },
];
const watchYears = buildWatchActivityYears(extraItems, diaryEntries);
eq(
  collectActivityYears(extraItems, watchYears),
  [2026, 2025, 2024, 2023],
  "activity years collected from diary and fallback timestamps, newest first",
);
eq(
  names(filterDirectorSummaries(extra, filters({ watchedYear: "2025" }), watchYears)),
  ["Alpha"],
  "watched-year filter uses diary logged date (2025) over import timestamp",
);
eq(
  names(filterDirectorSummaries(extra, filters({ watchedYear: "2026" }), watchYears)),
  ["Beta"],
  "watched-year filter excludes imported title stamped this year in the library",
);
eq(
  names(filterDirectorSummaries(extra, filters({ watchedYear: "2024" }), watchYears)),
  ["Alpha"],
  "watched-year filter falls back to diary entry created date",
);
eq(
  names(filterDirectorSummaries(extra, filters({ watchedYear: "2023" }), watchYears)),
  ["Gamma"],
  "watched-year filter matches diary entry year on TV title",
);
eq(
  names(filterDirectorSummaries(extra, filters({ watchedYear: "2026" }))),
  ["Alpha", "Beta"],
  "without diary data, watched-year filter falls back to title watch timestamps",
);
eq(
  names(filterDirectorSummaries(extra, filters({ progress: "unwatched" }))),
  ["Gamma"],
  "unwatched progress filter",
);
eq(
  names(filterDirectorSummaries(extra, filters({ progress: "partial" }))),
  ["Alpha"],
  "partial progress filter",
);
eq(
  names(filterDirectorSummaries(extra, filters({ progress: "complete" }))),
  ["Beta"],
  "complete progress filter",
);
eq(
  names(sortDirectorSummaries(extra, "pct_asc")),
  ["Gamma", "Alpha", "Beta"],
  "lowest completion sort",
);
eq(
  names(sortDirectorSummaries(extra, "latest_desc")),
  ["Alpha", "Gamma", "Beta"],
  "latest release sort uses newest title year",
);
eq(
  names(sortDirectorSummaries(extra, "recent_watched_desc")),
  ["Beta", "Alpha", "Gamma"],
  "recently watched sort uses latest last_watched_at",
);

console.log(`OK: ${passed} director stats checks passed`);
