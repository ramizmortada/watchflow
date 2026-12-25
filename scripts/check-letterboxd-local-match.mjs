// Letterboxd local-library-first lookup checks (no test runner needed).
// Usage: npm run check:letterboxd-local-match
import {
  buildLocalLibraryIndex,
  findLocalFilmMatch,
  isBareLetterboxdCustomTitle,
} from "../src/lib/letterboxdLocalMatch.ts";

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

function item(id, title, year, extra = {}) {
  return {
    id,
    tmdb_id: null,
    media_type: "movie",
    title,
    original_title: null,
    year,
    external_id: null,
    ...extra,
  };
}

function matched(result) {
  return result.kind === "match"
    ? { id: result.item.id, by: result.matchedBy }
    : { kind: result.kind };
}

// --- external id wins ------------------------------------------------------
{
  const index = buildLocalLibraryIndex([
    item(1, "Dune Part Two", 2024, {
      external_id: "letterboxd:letterboxd.com/film/dune-part-two/",
    }),
    item(2, "Dune: Part Two", 2024),
  ]);
  const result = findLocalFilmMatch(index, {
    title: "Dune: Part Two",
    year: 2024,
    filmUri: "https://letterboxd.com/film/dune-part-two/",
  });
  eq(matched(result), { id: 1, by: "external-id" }, "external id reused even when title differs");
}

// External id compare is case-insensitive and ignores the URI scheme.
{
  const index = buildLocalLibraryIndex([
    item(3, "Heat", 1995, { external_id: "Letterboxd:letterboxd.com/film/Heat/" }),
  ]);
  const result = findLocalFilmMatch(index, {
    title: "Heat",
    year: 1995,
    filmUri: "https://letterboxd.com/film/Heat/",
  });
  eq(matched(result), { id: 3, by: "external-id" }, "external id match is case-insensitive");
}

// Two rows sharing the external id are ambiguous -> let TMDB handle it.
{
  const ext = "letterboxd:letterboxd.com/film/dupe/";
  const index = buildLocalLibraryIndex([
    item(1, "Dupe", 2000, { external_id: ext }),
    item(2, "Dupe", 2000, { external_id: ext }),
  ]);
  const result = findLocalFilmMatch(index, {
    title: "Dupe",
    year: 2000,
    filmUri: "https://letterboxd.com/film/dupe/",
  });
  eq(result.kind, "ambiguous", "duplicate external ids are ambiguous");
  eq(result.candidates.map((c) => c.id), [1, 2], "ambiguous candidates listed by id");
}

// Diary-only films have no film URI: the legacy slug id still matches.
{
  const index = buildLocalLibraryIndex([
    item(9, "Some Film", 1999, { external_id: "letterboxd:some-film:1999" }),
  ]);
  const result = findLocalFilmMatch(index, { title: "Some Film", year: 1999 });
  eq(matched(result), { id: 9, by: "external-id" }, "slug external id matches diary-only films");
}

// --- title + year ----------------------------------------------------------
{
  const index = buildLocalLibraryIndex([
    item(1, "Amélie", 2001, { original_title: "Le Fabuleux Destin d'Amélie Poulain" }),
  ]);
  eq(
    matched(findLocalFilmMatch(index, { title: "amelie", year: 2001 })),
    { id: 1, by: "title-year" },
    "title match ignores case and diacritics",
  );
  eq(
    matched(findLocalFilmMatch(index, { title: "Le Fabuleux Destin d'Amelie Poulain", year: 2001 })),
    { id: 1, by: "title-year" },
    "original_title is indexed too",
  );
  eq(
    matched(findLocalFilmMatch(index, { title: "  AMÉLIE  ", year: 2001 })),
    { id: 1, by: "title-year" },
    "surrounding whitespace is ignored",
  );
}

// Unique same-title row in the film's year wins over other-year remakes.
{
  const index = buildLocalLibraryIndex([
    item(1, "Dune", 1984),
    item(2, "Dune", 2021),
  ]);
  eq(
    matched(findLocalFilmMatch(index, { title: "Dune", year: 2021 })),
    { id: 2, by: "title-year" },
    "exact-year candidate chosen among same-title remakes",
  );
}

// Nothing in the film's year: a unique nearby year matches.
{
  const index = buildLocalLibraryIndex([item(4, "Parasite", 2019)]);
  eq(
    matched(findLocalFilmMatch(index, { title: "Parasite", year: 2020 })),
    { id: 4, by: "title-near-year" },
    "one same-title row within tolerance matches",
  );
  eq(
    matched(findLocalFilmMatch(index, { title: "Parasite", year: 2017 })),
    { id: 4, by: "title-near-year" },
    "tolerance boundary of 2 years matches",
  );
  eq(
    findLocalFilmMatch(index, { title: "Parasite", year: 2016 }).kind,
    "none",
    "a row 3 years away is not a local hit",
  );
}

// Several candidates in the film's year -> ambiguous (falls back to TMDB).
{
  const index = buildLocalLibraryIndex([
    item(1, "Twin", 2020),
    item(2, "Twin", 2020),
    item(3, "Twin", 1990),
  ]);
  const result = findLocalFilmMatch(index, { title: "Twin", year: 2020 });
  eq(result.kind, "ambiguous", "two same-title rows in the same year are ambiguous");
  eq(result.candidates.map((c) => c.id), [3, 1, 2], "candidates sorted by year then id");
}

// Several nearby rows and nothing exact -> ambiguous.
{
  const index = buildLocalLibraryIndex([
    item(1, "Twin", 2019),
    item(2, "Twin", 2021),
  ]);
  const result = findLocalFilmMatch(index, { title: "Twin", year: 2020 });
  eq(result.kind, "ambiguous", "two rows within tolerance are ambiguous");
}

// Same title but only from unrelated years -> no local hit.
{
  const index = buildLocalLibraryIndex([item(1, "Suspiria", 1977)]);
  eq(
    findLocalFilmMatch(index, { title: "Suspiria", year: 2018 }).kind,
    "none",
    "same title far from the film year is not a local hit",
  );
}

// Unknown film year is never matched on title alone.
{
  const index = buildLocalLibraryIndex([item(1, "Solaris", 1972)]);
  eq(
    findLocalFilmMatch(index, { title: "Solaris", year: null }).kind,
    "none",
    "unknown film year falls back to TMDB",
  );
  eq(
    findLocalFilmMatch(index, { title: "Solaris" }).kind,
    "none",
    "missing film year falls back to TMDB",
  );
}

// A candidate without a year cannot be confirmed by year.
{
  const index = buildLocalLibraryIndex([item(1, "Untitled", null)]);
  eq(
    findLocalFilmMatch(index, { title: "Untitled", year: 2022 }).kind,
    "none",
    "yearless candidate is not a local hit",
  );
}

// TV rows are not part of the index.
{
  const index = buildLocalLibraryIndex([
    item(1, "Severance", 2022, { media_type: "tv" }),
  ]);
  eq(index.movieCount, 0, "tv rows are not indexed");
  eq(
    findLocalFilmMatch(index, { title: "Severance", year: 2022 }).kind,
    "none",
    "tv row does not match a Letterboxd film",
  );
  const mixed = buildLocalLibraryIndex([
    item(1, "Fargo", 1996),
    item(2, "Fargo", 2014, { media_type: "tv" }),
  ]);
  eq(
    matched(findLocalFilmMatch(mixed, { title: "Fargo", year: 1996 })),
    { id: 1, by: "title-year" },
    "movie row wins when a same-name tv row exists",
  );
}

// Empty title never matches.
{
  const index = buildLocalLibraryIndex([item(1, "", 2020)]);
  eq(
    findLocalFilmMatch(index, { title: "   ", year: 2020 }).kind,
    "none",
    "empty title is not a local hit",
  );
}

// External id match works for rows already linked to TMDB too (reused as-is).
{
  const index = buildLocalLibraryIndex([
    item(5, "Heat", 1995, {
      tmdb_id: 949,
      external_id: "letterboxd:letterboxd.com/film/heat/",
    }),
  ]);
  const result = findLocalFilmMatch(index, {
    title: "Heat",
    year: 1995,
    filmUri: "https://letterboxd.com/film/heat/",
  });
  eq(matched(result), { id: 5, by: "external-id" }, "tmdb-linked local row is still a local hit");
  ok(result.item.tmdb_id === 949, "tmdb id is available on the matched item");
}

// --- bare Letterboxd custom titles are repaired on re-import ---------------
{
  const bare = item(1, "Hiccups", 2024, {
    metadata_source: "manual",
    letterboxd_url: "https://letterboxd.com/joelhaver/film/hiccups-2024/1/",
    overview: "",
    genres: [],
    runtime: null,
    poster_local_path: "",
    director: "",
    cast_members: [],
  });
  ok(isBareLetterboxdCustomTitle(bare), "bare imported custom title is detected");
  ok(
    isBareLetterboxdCustomTitle({ ...bare, overview: null, poster_local_path: null }),
    "null optional fields still count as bare",
  );
  // Any real detail means the title was filled or edited: leave it alone.
  eq(
    isBareLetterboxdCustomTitle({ ...bare, overview: "A film." }),
    false,
    "overview makes it non-bare",
  );
  eq(isBareLetterboxdCustomTitle({ ...bare, genres: ["Drama"] }), false, "genres make it non-bare");
  eq(isBareLetterboxdCustomTitle({ ...bare, runtime: 46 }), false, "runtime makes it non-bare");
  eq(
    isBareLetterboxdCustomTitle({ ...bare, poster_local_path: "posters/1.jpg" }),
    false,
    "poster makes it non-bare",
  );
  eq(isBareLetterboxdCustomTitle({ ...bare, director: "Joel Haver" }), false, "director makes it non-bare");
  eq(
    isBareLetterboxdCustomTitle({ ...bare, cast_members: ["Dax Flame"] }),
    false,
    "cast makes it non-bare",
  );
  // Only Letterboxd-linked manual custom titles qualify.
  eq(
    isBareLetterboxdCustomTitle({ ...bare, letterboxd_url: null }),
    false,
    "custom title without a Letterboxd link is left alone",
  );
  eq(
    isBareLetterboxdCustomTitle({ ...bare, metadata_source: "auto" }),
    false,
    "non-manual row is not a custom title",
  );
  eq(
    isBareLetterboxdCustomTitle({ ...bare, tmdb_id: 123 }),
    false,
    "TMDB-matched row is not a custom title",
  );
  eq(
    isBareLetterboxdCustomTitle({ ...bare, external_id: "letterboxd:film/hiccups-2024" }),
    false,
    "legacy external-id row is handled by the legacy upgrade path",
  );
}

console.log(`letterboxd-local-match: ${passed} checks passed`);
