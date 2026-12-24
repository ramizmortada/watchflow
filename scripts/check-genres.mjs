// Official genre checks: normalization + parity with the Rust list.
// Usage: npm run check:genres
import { readFileSync } from "node:fs";
import {
  OFFICIAL_GENRES,
  normalizeGenreName,
  normalizeGenreNames,
  officialGenreOptions,
} from "../src/lib/genres.ts";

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
function ok(cond, label) {
  if (!cond) {
    console.error(`FAIL ${label}`);
    process.exit(1);
  }
  passed += 1;
}

// ----- official list --------------------------------------------------------
eq(OFFICIAL_GENRES.length, 18, "genres: 18 official genres");
eq(OFFICIAL_GENRES[0], "Action", "genres: first is Action");
eq(OFFICIAL_GENRES[17], "Western", "genres: last is Western");
ok(!OFFICIAL_GENRES.includes("TV Movie"), "genres: no TV Movie");
ok(!OFFICIAL_GENRES.some((g) => g.includes("&")), "genres: no compound names");
ok(OFFICIAL_GENRES.includes("Science Fiction"), "genres: Science Fiction stored");
ok(!OFFICIAL_GENRES.includes("Sci-Fi"), "genres: no Sci-Fi shorthand");

// ----- normalization --------------------------------------------------------
eq(normalizeGenreName("  drama "), "Drama", "normalize: trims and matches case");
eq(normalizeGenreName("sci-fi"), "Science Fiction", "normalize: sci-fi alias");
eq(normalizeGenreName("Sci Fi"), "Science Fiction", "normalize: sci fi alias");
eq(normalizeGenreName("SCIENCE-FICTION"), "Science Fiction", "normalize: hyphen alias");
eq(normalizeGenreName("Science Fiction"), "Science Fiction", "normalize: canonical");
eq(normalizeGenreName("science-fiction"), "Science Fiction", "normalize: slug");
eq(normalizeGenreName("Musical"), "Music", "normalize: musical alias");
eq(normalizeGenreName("Talk"), null, "normalize: Talk dropped");
eq(normalizeGenreName("TV Movie"), null, "normalize: TV Movie dropped");
eq(normalizeGenreName(""), null, "normalize: empty dropped");
eq(normalizeGenreName("   "), null, "normalize: blank dropped");

eq(normalizeGenreNames(["Sci-Fi", "Drama"]), ["Science Fiction", "Drama"], "list: alias mapped");
eq(
  normalizeGenreNames(["Action & Adventure", "Sci-Fi & Fantasy", "War & Politics"]),
  ["Action", "Adventure", "Science Fiction", "Fantasy", "War"],
  "list: compounds expanded",
);
eq(
  normalizeGenreNames(["Action and Adventure", "SciFi", "SF"]),
  ["Action", "Adventure", "Science Fiction"],
  "list: 'and' compound and aliases",
);
eq(
  normalizeGenreNames(["Talk", "Soap", "Kids", "News", "Reality", "TV Movie", "Politics"]),
  [],
  "list: non-official dropped",
);
eq(
  normalizeGenreNames(["Drama", "Sci-Fi", "Science Fiction", "Drama", "Music"]),
  ["Drama", "Science Fiction", "Music"],
  "list: dedupe keeps first-seen order",
);
eq(normalizeGenreNames([]), [], "list: empty input");

eq(
  officialGenreOptions().map((o) => o.name),
  [...OFFICIAL_GENRES],
  "options: official order",
);
eq(officialGenreOptions().every((o) => o.count === 0), true, "options: counts start at 0");

// ----- parity with Rust source of truth ------------------------------------
const rust = readFileSync(new URL("../src-tauri/src/db/genres.rs", import.meta.url), "utf8");
const entries = [...rust.matchAll(/GenreDef\s*\{([\s\S]*?)\}/g)].map((m) => {
  const body = m[1];
  return {
    name: body.match(/name:\s*"([^"]+)"/)?.[1],
    slug: body.match(/slug:\s*"([^"]+)"/)?.[1],
    aliases: body.match(/aliases:\s*&\[([^\]]*)\]/)?.[1] ?? "",
  };
}).filter((e) => e.name);
eq(entries.length, OFFICIAL_GENRES.length, "parity: same genre count");
eq(
  entries.map((e) => e.name),
  [...OFFICIAL_GENRES],
  "parity: same names and order as Rust OFFICIAL_GENRES",
);
for (const e of entries) {
  eq(e.slug, e.name.toLowerCase().replace(/\s+/g, "-"), `parity: slug for ${e.name}`);
}
ok(
  /const OFFICIAL_GENRES: \[GenreDef; 18\]/.test(rust),
  "parity: Rust array length is 18",
);
for (const [alias, name] of [
  ["Sci-Fi", "Science Fiction"],
  ["Sci Fi", "Science Fiction"],
  ["Science-Fiction", "Science Fiction"],
  ["SciFi", "Science Fiction"],
  ["SF", "Science Fiction"],
  ["Musical", "Music"],
]) {
  const entry = entries.find((e) => e.name === name);
  ok(entry && entry.aliases.includes(`"${alias}"`), `parity: Rust alias ${alias} -> ${name}`);
}
// Names must normalize to themselves in both directions.
for (const name of OFFICIAL_GENRES) {
  eq(normalizeGenreName(name), name, `roundtrip: ${name}`);
}

console.log(`check-genres: ${passed} checks passed`);
