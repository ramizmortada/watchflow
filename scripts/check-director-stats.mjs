// Directors directory stats check (no test runner needed).
// Usage: npm run check:director-stats
import {
  buildDirectorSummaries,
  isFeatureFilm,
  isWatchedTitle,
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
    films: s.items.length,
    watched: s.watchedCount,
    pct: s.watchedPct,
  })),
  [
    { name: "Jane Doe", films: 3, watched: 1, pct: 33 },
    { name: "John Roe", films: 1, watched: 0, pct: 0 },
  ],
  "summaries count only feature films and dedupe shared credits",
);
eq(buildDirectorSummaries(items, "tv").length, 0, "tv media filter yields no film directors");

console.log(`OK: ${passed} director stats checks passed`);
