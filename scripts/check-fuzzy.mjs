// Fuzzy matcher check (no test runner needed). Usage: npm run check:fuzzy
import {
  compactText,
  damerauLevenshtein,
  normalizeText,
  rankByQuery,
  rankTextOptions,
  rerankByQuery,
  scoreFields,
  suggestCorrection,
  tokenize,
} from "../src/lib/fuzzy.ts";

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
function ok(value, label) {
  eq(Boolean(value), true, label);
}

const movie = (title, extra = {}) => ({ title, ...extra });
const topTitle = (items, query) =>
  rankByQuery(items, query, (m) => ({
    title: m.title,
    altTitles: m.altTitles,
    director: m.director,
    cast: m.cast,
    genres: m.genres,
    year: m.year,
  }))[0]?.item.title ?? null;

// ----- normalization --------------------------------------------------------
eq(normalizeText("  Amélie  "), "amelie", "normalize: diacritics + trim");
eq(tokenize("Spider-Man: No Way Home"), ["spider", "man", "no", "way", "home"], "tokenize: punctuation");
eq(compactText("Spider-Man"), "spiderman", "compact: punctuation removed");
eq(compactText("Breaking   Bad"), "breakingbad", "compact: whitespace removed");

// ----- Damerau-Levenshtein (adjacent swap = 1) ------------------------------
eq(damerauLevenshtein("matirx", "matrix"), 1, "damerau: transposition is 1");
eq(damerauLevenshtein("godfater", "godfather"), 1, "damerau: insertion is 1");
eq(damerauLevenshtein("kitten", "sitting"), 3, "damerau: classic distance");
eq(damerauLevenshtein("abc", "xyz", 1), 3, "damerau: exact distance returned");
eq(damerauLevenshtein("ab", "abcd", 1), 2, "damerau: length diff above max returns max+1");

// ----- typo examples (plan §2.4) -------------------------------------------
const library = [
  movie("Interstellar", { year: 2014, director: "Christopher Nolan" }),
  movie("The Godfather", { year: 1972, director: "Francis Ford Coppola" }),
  movie("The Matrix", { year: 1999 }),
  movie("Spider-Man", { year: 2002 }),
  movie("Breaking Bad", { year: 2008 }),
  movie("Inception", { year: 2010, director: "Christopher Nolan" }),
  movie("Amélie", { year: 2001 }),
  movie("1917", { year: 2019 }),
  movie("1971", { year: 1971 }),
];
const top = (q) => topTitle(library, q);

eq(top("intersteller"), "Interstellar", "typo: intersteller -> Interstellar");
eq(top("godfater"), "The Godfather", "typo: godfater -> The Godfather");
eq(top("matirx"), "The Matrix", "typo: matirx -> The Matrix");
eq(top("spiderman"), "Spider-Man", "compact: spiderman -> Spider-Man");
eq(top("brking bad"), "Breaking Bad", "typo: brking bad -> Breaking Bad");
eq(top("nolan inception"), "Inception", "multi-field AND: nolan inception -> Inception");
eq(top("amelie"), "Amélie", "diacritics: amelie -> Amélie");
eq(top("amélie"), "Amélie", "diacritics: query with accent");
eq(top("the matrix"), "The Matrix", "exact phrase");
eq(top("matrix"), "The Matrix", "single token");
eq(top("teh matrix"), "The Matrix", "typo transposition: teh -> the");
eq(top("1917"), "1917", "digits: 1917 -> 1917");
eq(top("1971"), "1971", "digits: 1971 -> 1971");
eq(top("  SPIDER   man  "), "Spider-Man", "case + whitespace normalized");

// ----- guard rails ----------------------------------------------------------
eq(scoreFields("bad", { title: "Bed" }), 0, "guard: bad does not fuzzy-match bed");
eq(scoreFields("bad", { title: "Bedtime Story" }), 0, "guard: bad does not fuzzy-match bedtime");
eq(scoreFields("bat", { title: "Catwoman" }), 0, "guard: bat does not fuzzy-match catwoman");
eq(scoreFields("1917", { title: "Nineteen Seventy One", year: 1971 }), 0, "guard: digits never fuzz");
eq(
  scoreFields("nolan matrix", { title: "Inception", director: "Christopher Nolan" }),
  0,
  "guard: AND semantic rejects unmatched token",
);
eq(scoreFields("", { title: "Interstellar" }), 0, "guard: empty query scores 0");
eq(scoreFields("   ", { title: "Interstellar" }), 0, "guard: whitespace query scores 0");
eq(scoreFields("zzzzzzzz", { title: "Interstellar" }), 0, "guard: unrelated query scores 0");

// ----- ranking order --------------------------------------------------------
{
  const items = [movie("Godfater"), movie("The Godfather")];
  eq(topTitle(items, "godfather"), "The Godfather", "ranking: exact outranks fuzzy");
}
{
  // Equal scores keep input order (stable sort) so the view's own sort is the tie-break.
  const items = [movie("Matrix Reloaded"), movie("Matrix Revolutions"), movie("Matrix Resurrections")];
  const ranked = rankByQuery(items, "matrix", (m) => ({ title: m.title }));
  eq(ranked.map((r) => r.item.title), ["Matrix Reloaded", "Matrix Revolutions", "Matrix Resurrections"], "ranking: ties keep order");
}
{
  const ranked = rankByQuery(library, "nolan", (m) => ({ title: m.title, director: m.director }));
  eq(ranked.map((r) => r.item.title), ["Interstellar", "Inception"], "ranking: director-only matches in input order");
}
{
  const ranked = rankByQuery(library, "", (m) => ({ title: m.title }));
  eq(ranked.length, library.length, "ranking: empty query keeps every item");
  eq(ranked[0].item.title, "Interstellar", "ranking: empty query keeps order");
}
{
  const names = ["Drama", "Sci-Fi", "Comedy", "Horror"];
  eq(rankTextOptions(names, "scifi", (n) => n), ["Sci-Fi"], "rankTextOptions: compact match");
  eq(rankTextOptions(names, "comdey", (n) => n), ["Comedy"], "rankTextOptions: typo");
}
{
  // Remote rerank: matches first by score, non-matches (and ties) keep source order.
  const remote = [
    movie("Some Unrelated Movie"),
    movie("Interstellar 2"),
    movie("Interstellar"),
  ];
  eq(
    rerankByQuery(remote, "interstellar", (m) => ({ title: m.title })).map((m) => m.title),
    ["Interstellar", "Interstellar 2", "Some Unrelated Movie"],
    "rerank: matches first, zero-score rows kept last in source order",
  );
  const untouched = rerankByQuery(remote, "", (m) => ({ title: m.title }));
  eq(untouched, remote, "rerank: empty query returns same array");
}

// Year field exact only, no year prefix matches, and never for a pure numeric query
eq(scoreFields("20", { title: "Something Else", year: 2024 }), 0, "guard: short numeric query does not match year prefix");
eq(
  scoreFields("2024", { title: "Something Else", year: 2024 }),
  0,
  "guard: pure numeric query does not match via year field",
);
eq(
  scoreFields("1917", { title: "The Immigrant", year: 1917 }),
  0,
  "guard: 1917 does not pull in other 1917 releases",
);
ok(
  scoreFields("1917", { title: "1917", year: 2019 }) > 0,
  "title: 1917 still matches the film by title",
);
ok(
  scoreFields("war 1917", { title: "The Immigrant", genres: ["War"], year: 1917 }) > 0,
  "year: mixed query can still match the year field",
);
ok(
  scoreFields("horror 2024", { title: "Something Else", genres: ["Horror"], year: 2024 }) > 0,
  "year: genre + year mixed query matches",
);

// Notes / free-text field (diary bodies, list notes, descriptions)
ok(
  scoreFields("godfater", { title: "Some Title", notes: ["Watched The Godfather again"] }) > 0,
  "notes: typo matches a note token",
);
ok(
  scoreFields("incepton dream", {
    title: "Inception",
    notes: ["A dream within a dream"],
  }) > 0,
  "notes: multi-token AND across title and note",
);
ok(
  scoreFields("inception", { title: "Inception", notes: ["dream"] }) >
    scoreFields("inception", { title: "Other", notes: ["inception"] }),
  "notes: title match outranks note match",
);
eq(
  scoreFields("1968", { title: "Movie", notes: ["Released in 1969"] }),
  0,
  "notes: digits never fuzzy-match a note token",
);
ok(
  scoreFields("1969", { title: "Movie", notes: ["Released in 1969"] }) > 0,
  "notes: exact numeric text inside a note matches",
);
ok(
  scoreFields("inception", { title: "Inception" }) ===
    scoreFields("inception", { title: "Inception", notes: [] }),
  "notes: missing/empty notes do not change the score",
);

// Multi-field: director + title vs cast + title
ok(
  scoreFields("nolan", { title: "Inception", director: "Christopher Nolan" }) >
    scoreFields("nolan", { title: "Oppenheimer", cast: ["Cillian Murphy"] }),
  "weights: director match beats cast",
);

// ----- suggestCorrection ----------------------------------------------------
eq(suggestCorrection("intersteller", ["Interstellar", "Inception"]), "interstellar", "suggest: intersteller");
eq(suggestCorrection("the godfater", ["The Godfather"]), "the godfather", "suggest: multi-word");
eq(suggestCorrection("brking bad", ["Breaking Bad"]), "breaking bad", "suggest: 2 edits");
eq(suggestCorrection("nolan incepton", ["Inception"]), "nolan inception", "suggest: keeps unknown token");
eq(suggestCorrection("interstellar", ["Interstellar"]), null, "suggest: no change -> null");
eq(suggestCorrection("zzzzzz", ["Interstellar"]), null, "suggest: no candidate -> null");
eq(suggestCorrection("", ["Interstellar"]), null, "suggest: empty query -> null");
eq(suggestCorrection("matirx", ["The Matrix"]), "matrix", "suggest: transposition");

// ----- scoring sanity -------------------------------------------------------
ok(
  scoreFields("intersteller", { title: "Interstellar" }) <
    scoreFields("interstellar", { title: "Interstellar" }),
  "scoring: typo ranks below exact",
);
ok(
  scoreFields("interstellar", { title: "Interstellar" }) >
    scoreFields("interstellar", { title: "Interstellar 2" }),
  "scoring: exact title beats longer title",
);
// Whole-title coverage: the base film outranks its sequels on a typo / partial query
ok(
  scoreFields("godfater", { title: "The Godfather" }) >
    scoreFields("godfater", { title: "The Godfather Part II" }),
  "coverage: godfater ranks The Godfather above Part II",
);
ok(
  scoreFields("matirx", { title: "The Matrix" }) >
    scoreFields("matirx", { title: "The Matrix Reloaded" }),
  "coverage: matirx ranks The Matrix above Reloaded",
);
ok(
  scoreFields("matrix", { title: "The Matrix" }) >
    scoreFields("matrix", { title: "The Matrix Resurrections" }),
  "coverage: matrix ranks The Matrix above sequels",
);
ok(
  scoreFields("matrix resurections", { title: "The Matrix Resurrections" }) >
    scoreFields("matrix resurections", { title: "The Matrix" }),
  "coverage: a query naming both title words favors the longer title",
);

console.log(`check:fuzzy passed ${passed} assertions`);
