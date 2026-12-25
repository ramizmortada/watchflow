// URL metadata helper checks (no test runner needed). Usage: npm run check:title-metadata
import {
  applyFetchedMetadata,
  authorRoleForMediaType,
  buildImportedCustomTitle,
  fetchedAuthorNames,
  fetchedFieldLabel,
  fetchedGenreNames,
  isCustomTitle,
  letterboxdFilmUrlFrom,
  metadataRuntimeMinutes,
  parseOptionalLetterboxdUrl,
  parseOptionalRuntime,
  parseOptionalWatchUrl,
  parseOptionalYear,
  parseReleaseYear,
  summarizeFetchedMetadata,
} from "../src/lib/titleMetadata.ts";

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

// ----- parseReleaseYear -----------------------------------------------------
eq(parseReleaseYear("2023-04-05T12:00:00-07:00"), 2023, "year: youtube timestamp");
eq(parseReleaseYear("2021-07-14"), 2021, "year: iso date");
eq(parseReleaseYear("1999"), 1999, "year: plain year");
eq(parseReleaseYear(" 2024 "), 2024, "year: trims whitespace");
eq(parseReleaseYear("on 2010-01-01"), 2010, "year: embedded date");
eq(parseReleaseYear("(1080p) 2023"), 2023, "year: skips leading resolution digits");
eq(parseReleaseYear("1869-01-01"), null, "year: below range");
eq(parseReleaseYear("2201"), null, "year: above range");
eq(parseReleaseYear("abcd"), null, "year: no digits");
eq(parseReleaseYear(""), null, "year: empty");
eq(parseReleaseYear(null), null, "year: null");
eq(parseReleaseYear(undefined), null, "year: undefined");

// ----- metadataRuntimeMinutes ----------------------------------------------
eq(metadataRuntimeMinutes(92), 92, "runtime: whole minutes");
eq(metadataRuntimeMinutes(91.6), 92, "runtime: rounds");
eq(metadataRuntimeMinutes(0), null, "runtime: zero -> null");
eq(metadataRuntimeMinutes(-5), null, "runtime: negative -> null");
eq(metadataRuntimeMinutes(Number.NaN), null, "runtime: NaN -> null");
eq(metadataRuntimeMinutes(Infinity), null, "runtime: Infinity -> null");
eq(metadataRuntimeMinutes(null), null, "runtime: null");
eq(metadataRuntimeMinutes(undefined), null, "runtime: undefined");
eq(metadataRuntimeMinutes(1_000_000), null, "runtime: absurdly large -> null");

// ----- author role / labels -------------------------------------------------
eq(authorRoleForMediaType("movie"), "director", "role: movie -> director");
eq(authorRoleForMediaType("tv"), "creator", "role: tv -> creator");
eq(authorRoleForMediaType("other"), "director", "role: unknown -> director");
eq(fetchedFieldLabel("title"), "Title", "label: title");
eq(fetchedFieldLabel("year"), "Year", "label: year");
eq(fetchedFieldLabel("runtime"), "Runtime", "label: runtime");
eq(fetchedFieldLabel("overview"), "Overview", "label: overview");
eq(fetchedFieldLabel("poster"), "Poster", "label: poster");
eq(fetchedFieldLabel("author", "movie"), "Director credit", "label: author movie");
eq(fetchedFieldLabel("author", "tv"), "Creator credit", "label: author tv");
eq(fetchedFieldLabel("watch"), "Where to watch", "label: watch");

// ----- isCustomTitle --------------------------------------------------------
eq(
  isCustomTitle({ metadata_source: "manual", tmdb_id: null, external_id: null }),
  true,
  "custom: manual without provider ids",
);
eq(
  isCustomTitle({ metadata_source: "manual", tmdb_id: null, external_id: "  " }),
  true,
  "custom: blank external id",
);
eq(
  isCustomTitle({ metadata_source: "manual", tmdb_id: 5, external_id: null }),
  false,
  "custom: tmdb title is not custom",
);
eq(
  isCustomTitle({ metadata_source: "manual", tmdb_id: null, external_id: "tt1" }),
  false,
  "custom: external id title is not custom",
);
eq(
  isCustomTitle({ metadata_source: "auto", tmdb_id: null, external_id: null }),
  false,
  "custom: auto source is not custom",
);
eq(isCustomTitle(null), false, "custom: null is not custom");

// ----- parseOptionalLetterboxdUrl -------------------------------------------
eq(
  parseOptionalLetterboxdUrl(""),
  { value: null, error: null },
  "letterboxd url: blank ok",
);
eq(
  parseOptionalLetterboxdUrl("   "),
  { value: null, error: null },
  "letterboxd url: whitespace ok",
);
eq(
  parseOptionalLetterboxdUrl(" https://letterboxd.com/film/dune/ "),
  { value: "https://letterboxd.com/film/dune/", error: null },
  "letterboxd url: full link trimmed",
);
eq(
  parseOptionalLetterboxdUrl("http://letterboxd.com/film/dune/").error,
  null,
  "letterboxd url: http allowed",
);
ok(
  parseOptionalLetterboxdUrl("not a url").error !== null,
  "letterboxd url: plain text rejected",
);
ok(
  parseOptionalLetterboxdUrl("ftp://example.com/x").error !== null,
  "letterboxd url: ftp rejected",
);
ok(
  parseOptionalLetterboxdUrl("javascript:alert(1)").error !== null,
  "letterboxd url: javascript rejected",
);
ok(
  parseOptionalLetterboxdUrl("letterboxd.com/film/dune/").error !== null,
  "letterboxd url: scheme-less rejected",
);
eq(
  parseOptionalLetterboxdUrl("not a url").error,
  "Letterboxd link must be a full http(s) link, or blank.",
  "letterboxd url: error message",
);

// ----- letterboxdFilmUrlFrom ------------------------------------------------
eq(
  letterboxdFilmUrlFrom("https://letterboxd.com/film/dune/"),
  "https://letterboxd.com/film/dune/",
  "letterboxd film url: film page recognized",
);
eq(
  letterboxdFilmUrlFrom("  https://www.letterboxd.com/film/dune/2021/  "),
  "https://www.letterboxd.com/film/dune/2021/",
  "letterboxd film url: www and release path trimmed and recognized",
);
eq(
  letterboxdFilmUrlFrom("https://letterboxd.com/dave/list/best/"),
  null,
  "letterboxd film url: list page ignored",
);
eq(
  letterboxdFilmUrlFrom("https://letterboxd.com/dave/"),
  null,
  "letterboxd film url: profile page ignored",
);
eq(
  letterboxdFilmUrlFrom("https://example.com/film/dune/"),
  null,
  "letterboxd film url: other host ignored",
);
eq(
  letterboxdFilmUrlFrom("https://letterboxd.com.evil.test/film/dune/"),
  null,
  "letterboxd film url: lookalike host ignored",
);
eq(
  letterboxdFilmUrlFrom("https://www.youtube.com/watch?v=abc"),
  null,
  "letterboxd film url: youtube ignored",
);
eq(letterboxdFilmUrlFrom(""), null, "letterboxd film url: blank ignored");
eq(letterboxdFilmUrlFrom(null), null, "letterboxd film url: null ignored");
eq(letterboxdFilmUrlFrom(undefined), null, "letterboxd film url: undefined ignored");

// ----- isCustomTitle custom pool predicate ----------------------------------
const poolFixture = [
  { id: 1, metadata_source: "manual", tmdb_id: null, external_id: null },
  { id: 2, metadata_source: "manual", tmdb_id: null, external_id: "  " },
  { id: 3, metadata_source: "manual", tmdb_id: 5, external_id: null },
  { id: 4, metadata_source: "manual", tmdb_id: null, external_id: "letterboxd:film/x" },
  { id: 5, metadata_source: "auto", tmdb_id: null, external_id: null },
];
eq(
  poolFixture.filter((item) => isCustomTitle(item)).map((item) => item.id),
  [1, 2],
  "custom pool: only manual untracked-by-TMDB titles",
);

// ----- parseOptionalWatchUrl ------------------------------------------------
eq(parseOptionalWatchUrl(""), { value: null, error: null }, "watch url: blank ok");
eq(parseOptionalWatchUrl("  "), { value: null, error: null }, "watch url: whitespace ok");
eq(
  parseOptionalWatchUrl(" https://www.youtube.com/watch?v=abc "),
  { value: "https://www.youtube.com/watch?v=abc", error: null },
  "watch url: trims valid link",
);
eq(
  parseOptionalWatchUrl("http://example.com/watch").error,
  null,
  "watch url: http allowed",
);
ok(parseOptionalWatchUrl("not a url").error !== null, "watch url: plain text rejected");
ok(parseOptionalWatchUrl("ftp://example.com/x").error !== null, "watch url: ftp rejected");
ok(parseOptionalWatchUrl("javascript:alert(1)").error !== null, "watch url: javascript rejected");

// ----- summarizeFetchedMetadata --------------------------------------------
const fullFetched = {
  title: "My Short Film",
  description: "A quiet story about a robot.",
  poster_url: "https://i.ytimg.com/vi/abc/hqdefault.jpg",
  release_date: "2023-04-05T12:00:00-07:00",
  runtime: 13,
  author_name: "Some Channel",
  directors: [],
  cast: [],
  genres: [],
  source: "youtube",
};
eq(
  summarizeFetchedMetadata(fullFetched, "movie"),
  [
    "Title: My Short Film",
    "Year: 2023",
    "Runtime: 13 min",
    "Overview: A quiet story about a robot.",
    "Poster: image link found",
    "Director: Some Channel",
  ],
  "summary: full movie",
);
eq(
  summarizeFetchedMetadata(fullFetched, "tv")[5],
  "Creator: Some Channel",
  "summary: tv author label",
);
eq(
  summarizeFetchedMetadata(
    fullFetched,
    "movie",
    "https://www.youtube.com/watch?v=abc",
  ).at(-1),
  "Where to watch: https://www.youtube.com/watch?v=abc",
  "summary: source url appended as watch link",
);
eq(
  summarizeFetchedMetadata(fullFetched, "movie", "ftp://bad/link").length,
  6,
  "summary: invalid source url skipped",
);
eq(summarizeFetchedMetadata({ ...fullFetched, poster_url: "ftp://x/y.jpg" }), [
  "Title: My Short Film",
  "Year: 2023",
  "Runtime: 13 min",
  "Overview: A quiet story about a robot.",
  "Director: Some Channel",
], "summary: invalid poster skipped");
const longDesc = "x".repeat(300);
const longLines = summarizeFetchedMetadata({
  title: null,
  description: longDesc,
  poster_url: null,
  release_date: null,
  runtime: null,
  author_name: null,
  source: "web",
});
eq(longLines.length, 1, "summary: only present fields");
ok(longLines[0].length <= 152, "summary: long overview truncated");
ok(longLines[0].endsWith("…"), "summary: truncation marker");
eq(
  summarizeFetchedMetadata({
    title: null,
    description: "   ",
    poster_url: null,
    release_date: null,
    runtime: null,
    author_name: "",
    directors: [],
    cast: [],
    genres: [],
    source: "web",
  }),
  [],
  "summary: empty fetch -> no lines",
);

// ----- applyFetchedMetadata: empty form fills everything -------------------
function baseForm(overrides = {}) {
  return {
    title: "",
    yearInput: "",
    runtimeInput: "",
    overview: "",
    genres: [],
    mediaType: "movie",
    credits: [],
    posterUrlInput: "",
    watchUrlInput: "",
    ...overrides,
  };
}

const emptyForm = baseForm();
emptyForm.credits = []; // fresh array
const applied = applyFetchedMetadata(emptyForm, fullFetched);
eq(applied.form.title, "My Short Film", "apply: fills title");
eq(applied.form.yearInput, "2023", "apply: fills year");
eq(applied.form.runtimeInput, "13", "apply: fills runtime");
eq(applied.form.overview, "A quiet story about a robot.", "apply: fills overview");
eq(
  applied.form.posterUrlInput,
  "https://i.ytimg.com/vi/abc/hqdefault.jpg",
  "apply: fills poster url input",
);
eq(applied.form.credits.length, 1, "apply: adds author credit");
eq(
  {
    name: applied.form.credits[0].name,
    roleId: applied.form.credits[0].roleId,
    personId: applied.form.credits[0].personId,
    tmdbPersonId: applied.form.credits[0].tmdbPersonId,
  },
  { name: "Some Channel", roleId: "director", personId: null, tmdbPersonId: null },
  "apply: author credit is a director draft",
);
eq(
  applied.filled,
  ["title", "year", "runtime", "overview", "poster", "author"],
  "apply: filled list",
);
eq(applied.kept, [], "apply: nothing kept on empty form");
eq(
  applied.posterUrl,
  "https://i.ytimg.com/vi/abc/hqdefault.jpg",
  "apply: posterUrl returned",
);
eq([applied.year, applied.runtime], [2023, 13], "apply: year/runtime returned");
// Original form untouched
eq(emptyForm.title, "", "apply: input form not mutated");
eq(emptyForm.credits, [], "apply: input credits not mutated");
ok(applied.form !== emptyForm, "apply: returns new form");
ok(applied.form.credits !== emptyForm.credits, "apply: returns new credits array");

// ----- applyFetchedMetadata: tv author becomes Creator ---------------------
const tvApplied = applyFetchedMetadata(
  baseForm({ mediaType: "tv" }),
  fullFetched,
);
eq(tvApplied.form.credits[0].roleId, "creator", "apply: tv author -> creator");
eq(tvApplied.filled.includes("author"), true, "apply: tv author filled");

// ----- applyFetchedMetadata: keeps typed values ----------------------------
const typedForm = baseForm({
  title: "Typed Title",
  yearInput: "1999",
  runtimeInput: "100",
  overview: "My own notes",
  posterUrlInput: "https://example.com/mine.jpg",
});
typedForm.credits = [
  {
    key: "k1",
    personId: null,
    tmdbPersonId: null,
    name: "Typed Person",
    photoPath: null,
    roleId: "actor",
    customJob: "",
    character: "",
  },
];
const fillOpts = { mode: "fill" };
const keptResult = applyFetchedMetadata(typedForm, fullFetched, null, fillOpts);
eq(keptResult.form.title, "Typed Title", "keep: title");
eq(keptResult.form.yearInput, "1999", "keep: year");
eq(keptResult.form.runtimeInput, "100", "keep: runtime");
eq(keptResult.form.overview, "My own notes", "keep: overview");
eq(
  keptResult.form.posterUrlInput,
  "https://example.com/mine.jpg",
  "keep: poster url",
);
eq(keptResult.form.credits[0].name, "Typed Person", "keep: existing credit preserved");
eq(keptResult.form.credits[0].roleId, "actor", "keep: existing credit role preserved");
eq(keptResult.form.credits.length, 2, "keep: author added beside an actor credit");
eq(keptResult.form.credits[1].roleId, "director", "keep: added author is director");
eq(keptResult.filled, ["author"], "keep: only author filled");
eq(
  keptResult.kept,
  ["title", "year", "runtime", "overview", "poster"],
  "keep: typed fields reported kept",
);
eq(keptResult.posterUrl, null, "keep: no poster prefill");

// ----- applyFetchedMetadata (default overwrite): replaces typed values -----
const owSourceUrl = "https://www.youtube.com/watch?v=abc";
const overwriteTyped = applyFetchedMetadata(
  typedForm,
  fullFetched,
  owSourceUrl,
);
eq(overwriteTyped.form.title, "My Short Film", "overwrite: title replaced");
eq(overwriteTyped.form.yearInput, "2023", "overwrite: year replaced");
eq(overwriteTyped.form.runtimeInput, "13", "overwrite: runtime replaced");
eq(overwriteTyped.form.overview, "A quiet story about a robot.", "overwrite: overview replaced");
eq(
  overwriteTyped.form.posterUrlInput,
  "https://i.ytimg.com/vi/abc/hqdefault.jpg",
  "overwrite: poster replaced",
);
eq(
  overwriteTyped.form.watchUrlInput,
  owSourceUrl,
  "overwrite: where to watch replaced",
);
eq(
  overwriteTyped.filled,
  ["title", "year", "runtime", "overview", "poster", "author", "watch"],
  "overwrite: replaced fields reported filled",
);
eq(overwriteTyped.kept, [], "overwrite: nothing reported kept");
eq(
  overwriteTyped.posterUrl,
  "https://i.ytimg.com/vi/abc/hqdefault.jpg",
  "overwrite: poster url returned",
);
// Existing actor stays, author is added beside it.
eq(overwriteTyped.form.credits.length, 2, "overwrite: other credits kept");
eq(
  [overwriteTyped.form.credits[0].name, overwriteTyped.form.credits[0].roleId],
  ["Typed Person", "actor"],
  "overwrite: actor credit untouched",
);
eq(
  [overwriteTyped.form.credits[1].name, overwriteTyped.form.credits[1].roleId],
  ["Some Channel", "director"],
  "overwrite: author credit added",
);

// ----- overwrite: same values reported as unchanged ------------------------
const sameForm = baseForm({
  title: "My Short Film",
  yearInput: "2023",
  runtimeInput: "13",
  overview: "A quiet story about a robot.",
  posterUrlInput: "https://i.ytimg.com/vi/abc/hqdefault.jpg",
});
sameForm.credits = [
  {
    key: "d0",
    personId: null,
    tmdbPersonId: null,
    name: "Some Channel",
    photoPath: null,
    profileUrl: null,
    unlinkTmdb: false,
    roleId: "director",
    customJob: "",
    character: "",
  },
];
const sameResult = applyFetchedMetadata(sameForm, fullFetched);
eq(sameResult.filled, [], "overwrite: identical values not reported filled");
eq(sameResult.kept, [], "overwrite: identical values not reported kept");
eq(sameResult.form.credits.length, 1, "overwrite: same author not duplicated");

// ----- overwrite: author replaces the director credit slot -----------------
const owDirectorForm = baseForm();
owDirectorForm.credits = [
  {
    key: "d1",
    personId: 12,
    tmdbPersonId: 500,
    name: "Someone Else",
    photoPath: "C:\\cache\\x.jpg",
    profileUrl: "https://img/500.jpg",
    unlinkTmdb: false,
    roleId: "director",
    customJob: "",
    character: "",
  },
  {
    key: "c1",
    personId: 13,
    tmdbPersonId: null,
    name: "Lead Actor",
    photoPath: null,
    profileUrl: null,
    unlinkTmdb: false,
    roleId: "actor",
    customJob: "",
    character: "Hero",
  },
];
const replacedDirector = applyFetchedMetadata(owDirectorForm, fullFetched);
eq(replacedDirector.form.credits.length, 2, "overwrite author: slot replaced, not appended");
eq(
  [
    replacedDirector.form.credits[0].key,
    replacedDirector.form.credits[0].name,
    replacedDirector.form.credits[0].roleId,
    replacedDirector.form.credits[0].personId,
    replacedDirector.form.credits[0].tmdbPersonId,
    replacedDirector.form.credits[0].photoPath,
    replacedDirector.form.credits[0].profileUrl,
  ],
  ["d1", "Some Channel", "director", null, null, null, null],
  "overwrite author: slot reset to the fetched name",
);
eq(
  [replacedDirector.form.credits[1].name, replacedDirector.form.credits[1].character],
  ["Lead Actor", "Hero"],
  "overwrite author: actor credit untouched",
);
eq(replacedDirector.filled.includes("author"), true, "overwrite author: reported filled");
eq(replacedDirector.kept, [], "overwrite author: nothing kept");
eq(owDirectorForm.credits[0].name, "Someone Else", "overwrite author: input not mutated");

// ----- overwrite: other role with Director job counts as the slot ---------
const customDirector = baseForm();
customDirector.credits = [
  {
    key: "o1",
    personId: null,
    tmdbPersonId: null,
    name: "Old Director",
    photoPath: null,
    profileUrl: null,
    unlinkTmdb: false,
    roleId: "other",
    customJob: "Director",
    character: "",
  },
];
const customReplaced = applyFetchedMetadata(customDirector, fullFetched);
eq(customReplaced.form.credits.length, 1, "overwrite author: Other/Director slot replaced");
eq(
  [customReplaced.form.credits[0].name, customReplaced.form.credits[0].roleId, customReplaced.form.credits[0].customJob],
  ["Some Channel", "director", ""],
  "overwrite author: custom job slot becomes the director preset",
);

// ----- overwrite: same author name in another role is not duplicated -------
const owActorAuthorForm = baseForm();
owActorAuthorForm.credits = [
  {
    key: "a1",
    personId: 7,
    tmdbPersonId: null,
    name: "some channel",
    photoPath: null,
    profileUrl: null,
    unlinkTmdb: false,
    roleId: "actor",
    customJob: "",
    character: "",
  },
];
const actorAuthorResult = applyFetchedMetadata(owActorAuthorForm, fullFetched);
eq(actorAuthorResult.form.credits.length, 1, "overwrite author: same name in other role not duplicated");
eq(actorAuthorResult.filled.includes("author"), false, "overwrite author: no credit change reported");

// ----- overwrite: fields the page lacks stay as typed ----------------------
const nothingFetched = {
  title: null,
  description: "   ",
  poster_url: "ftp://bad/x.jpg",
  release_date: null,
  runtime: null,
  author_name: "",
  directors: [],
  cast: [],
  genres: [],
  source: "web",
};
const keptManual = applyFetchedMetadata(
  baseForm({
    title: "Keep",
    overview: "Mine",
    watchUrlInput: "https://example.com/mine",
  }),
  nothingFetched,
  "not a link",
);
eq(keptManual.form.title, "Keep", "overwrite missing: title stays");
eq(keptManual.form.overview, "Mine", "overwrite missing: overview stays");
eq(keptManual.form.watchUrlInput, "https://example.com/mine", "overwrite missing: watch stays");
eq(keptManual.form.posterUrlInput, "", "overwrite missing: no poster set");
eq(keptManual.filled, [], "overwrite missing: nothing filled");
eq(keptManual.kept, [], "overwrite missing: nothing kept");

// ----- applyFetchedMetadata: partial form mixes filled and kept ------------
const partialForm = baseForm({ title: "Typed", overview: "Notes" });
partialForm.credits = [];
const partial = applyFetchedMetadata(partialForm, fullFetched, null, fillOpts);
eq(partial.filled, ["year", "runtime", "poster", "author"], "partial: filled");
eq(partial.kept, ["title", "overview"], "partial: kept");
eq(partial.form.title, "Typed", "partial: title kept");
eq(partial.form.overview, "Notes", "partial: overview kept");
eq(partial.form.yearInput, "2023", "partial: year filled");
eq(partial.form.credits.length, 1, "partial: author added");
eq(partial.posterUrl, "https://i.ytimg.com/vi/abc/hqdefault.jpg", "partial: poster");

// ----- applyFetchedMetadata: existing director credit blocks author --------
const hasDirector = baseForm();
hasDirector.credits = [
  {
    key: "d1",
    personId: null,
    tmdbPersonId: null,
    name: "Someone Else",
    photoPath: null,
    roleId: "director",
    customJob: "",
    character: "",
  },
];
const directorResult = applyFetchedMetadata(hasDirector, fullFetched, null, fillOpts);
eq(directorResult.form.credits.length, 1, "author: same role blocked");
eq(directorResult.filled.includes("author"), false, "author: not filled");
eq(directorResult.kept.includes("author"), true, "author: reported kept");

// ----- applyFetchedMetadata: same author name (case-insensitive) blocks ----
const hasAuthor = baseForm();
hasAuthor.credits = [
  {
    key: "a1",
    personId: 7,
    tmdbPersonId: null,
    name: "some channel",
    photoPath: null,
    roleId: "actor",
    customJob: "",
    character: "",
  },
];
const authorResult = applyFetchedMetadata(hasAuthor, fullFetched, null, fillOpts);
eq(authorResult.form.credits.length, 1, "author: same name blocked");
eq(authorResult.kept.includes("author"), true, "author: same name kept");

// ----- applyFetchedMetadata: invalid poster skipped, others still fill -----
const badPoster = applyFetchedMetadata(baseForm(), {
  ...fullFetched,
  poster_url: "javascript:alert(1)",
});
eq(badPoster.form.posterUrlInput, "", "poster: invalid skipped");
eq(badPoster.posterUrl, null, "poster: no prefill for invalid");
eq(badPoster.filled.includes("poster"), false, "poster: not in filled");
eq(badPoster.kept.includes("poster"), false, "poster: not in kept");
eq(badPoster.form.title, "My Short Film", "poster: other fields still fill");

// ----- applyFetchedMetadata: nothing found leaves form as-is --------------
const nothing = {
  title: null,
  description: null,
  poster_url: null,
  release_date: null,
  runtime: null,
  author_name: null,
  directors: [],
  cast: [],
  genres: [],
  source: "web",
};
const noopForm = baseForm({ title: "Keep" });
noopForm.credits = [];
const noop = applyFetchedMetadata(noopForm, nothing);
eq(noop.form.title, "Keep", "noop: title untouched");
eq(noop.filled, [], "noop: filled empty");
eq(noop.kept, [], "noop: kept empty");
eq(noop.posterUrl, null, "noop: poster null");

// ----- applyFetchedMetadata: whitespace authors/titles are ignored ---------
const blankish = applyFetchedMetadata(baseForm(), {
  title: "   ",
  description: "\n",
  poster_url: null,
  release_date: "",
  runtime: null,
  author_name: "  ",
  directors: [],
  cast: [],
  genres: [],
  source: "web",
});
eq(blankish.filled, [], "blank: nothing filled");
eq(blankish.kept, [], "blank: nothing kept");
eq(blankish.form.credits.length, 0, "blank: no credit added");

// ----- applyFetchedMetadata: source link becomes Where to watch ------------
const sourceUrl = "https://www.youtube.com/watch?v=abc";
const withWatch = applyFetchedMetadata(baseForm(), fullFetched, sourceUrl);
eq(withWatch.form.watchUrlInput, sourceUrl, "watch: source url fills empty field");
eq(withWatch.filled.includes("watch"), true, "watch: reported filled");
eq(withWatch.kept.includes("watch"), false, "watch: not reported kept");
const typedWatch = applyFetchedMetadata(
  baseForm({ watchUrlInput: "https://example.com/mine" }),
  fullFetched,
  sourceUrl,
  fillOpts,
);
eq(
  typedWatch.form.watchUrlInput,
  "https://example.com/mine",
  "watch: existing link kept",
);
eq(typedWatch.kept.includes("watch"), true, "watch: existing link reported kept");
eq(typedWatch.filled.includes("watch"), false, "watch: existing link not filled");
const badWatchSource = applyFetchedMetadata(
  baseForm(),
  fullFetched,
  "not a link",
);
eq(badWatchSource.form.watchUrlInput, "", "watch: invalid source not saved");
eq(badWatchSource.filled.includes("watch"), false, "watch: invalid source not filled");
eq(badWatchSource.kept.includes("watch"), false, "watch: invalid source not kept");

// ----- parseOptionalYear / parseOptionalRuntime -----------------------------
eq(parseOptionalYear(""), { value: null, error: null }, "form year: blank ok");
eq(parseOptionalYear(" 2024 "), { value: 2024, error: null }, "form year: parses");
eq(parseOptionalYear("24").error !== null, true, "form year: too short rejected");
eq(parseOptionalYear("1869").error !== null, true, "form year: below range rejected");
eq(parseOptionalYear("2024a").error !== null, true, "form year: non-digits rejected");
eq(parseOptionalRuntime(""), { value: null, error: null }, "form runtime: blank ok");
eq(parseOptionalRuntime(" 95 "), { value: 95, error: null }, "form runtime: parses");
eq(parseOptionalRuntime("0").error !== null, true, "form runtime: zero rejected");
eq(parseOptionalRuntime("9.5").error !== null, true, "form runtime: decimals rejected");
eq(parseOptionalRuntime("abc").error !== null, true, "form runtime: text rejected");

// ----- Letterboxd-style fetch: genres, directors and cast -------------------
const letterboxdFetch = {
  title: "The Substance",
  description: "A fading celebrity decides to use a drug.",
  poster_url:
    "https://a.ltrbxd.com/resized/film-poster/838140-the-substance-0-600-0-900-crop.jpg",
  release_date: "2024-05-19",
  runtime: 142,
  author_name: "Coralie Fargeat",
  directors: ["Coralie Fargeat"],
  cast: ["Demi Moore", "Margaret Qualley", "Dennis Quaid"],
  genres: ["Horror", "Science Fiction"],
  source: "letterboxd.com",
};
eq(
  summarizeFetchedMetadata(letterboxdFetch, "movie"),
  [
    "Title: The Substance",
    "Year: 2024",
    "Runtime: 142 min",
    "Overview: A fading celebrity decides to use a drug.",
    "Poster: image link found",
    "Director: Coralie Fargeat",
    "Genres: Horror, Science Fiction",
    "Cast: Demi Moore, Margaret Qualley, Dennis Quaid",
  ],
  "summary: genres and cast lines",
);
eq(fetchedFieldLabel("genres"), "Genres", "label: genres");
eq(fetchedFieldLabel("cast"), "Cast", "label: cast");
eq(
  fetchedAuthorNames({
    ...letterboxdFetch,
    directors: [],
    author_name: "Fallback Author",
  }),
  ["Fallback Author"],
  "authors: falls back to author_name",
);
eq(
  fetchedAuthorNames({ ...letterboxdFetch, directors: ["A", "a", " B "] }),
  ["A", "B"],
  "authors: directors deduped",
);
eq(fetchedAuthorNames({ ...letterboxdFetch, directors: [], author_name: " " }), [], "authors: none");
eq(
  fetchedGenreNames({ ...letterboxdFetch, genres: ["Horror", "horror", "sci-fi", "Not A Genre"] }),
  ["Horror", "Science Fiction"],
  "genres: normalized to official list",
);

const lbApplied = applyFetchedMetadata(
  baseForm(),
  letterboxdFetch,
  "https://letterboxd.com/film/the-substance/",
);
eq(lbApplied.form.title, "The Substance", "lb: title");
eq(lbApplied.form.yearInput, "2024", "lb: year");
eq(lbApplied.form.runtimeInput, "142", "lb: runtime");
eq(lbApplied.form.overview, "A fading celebrity decides to use a drug.", "lb: overview");
eq(lbApplied.form.genres, ["Horror", "Science Fiction"], "lb: genres");
eq(lbApplied.filled, [
  "title",
  "year",
  "runtime",
  "overview",
  "genres",
  "poster",
  "author",
  "cast",
], "lb: filled fields (watch link stays empty)");
eq(
  lbApplied.form.credits.map((c) => [c.name, c.roleId]),
  [
    ["Coralie Fargeat", "director"],
    ["Demi Moore", "actor"],
    ["Margaret Qualley", "actor"],
    ["Dennis Quaid", "actor"],
  ],
  "lb: director and cast credits added",
);
eq(
  lbApplied.form.watchUrlInput,
  "",
  "lb: letterboxd link is not saved as where to watch",
);
eq(
  summarizeFetchedMetadata(
    letterboxdFetch,
    "movie",
    "https://letterboxd.com/film/the-substance/",
  ).includes("Where to watch: https://letterboxd.com/film/the-substance/"),
  false,
  "lb: summary has no watch line for letterboxd link",
);

// ----- Non-YouTube sources never become Where to watch ---------------------
const webFetch = { ...letterboxdFetch, source: "example.com" };
const webApplied = applyFetchedMetadata(
  baseForm(),
  webFetch,
  "https://example.com/film/the-substance",
);
eq(webApplied.form.watchUrlInput, "", "web: source link not saved as watch");
eq(webApplied.filled.includes("watch"), false, "web: watch not reported filled");
eq(webApplied.kept.includes("watch"), false, "web: watch not reported kept");
eq(
  summarizeFetchedMetadata(webFetch, "movie", "https://example.com/film/x"),
  summarizeFetchedMetadata(webFetch, "movie"),
  "web: summary ignores non-YouTube source link",
);
const webOverwriteTyped = applyFetchedMetadata(
  baseForm({ watchUrlInput: "https://example.com/mine" }),
  webFetch,
  "https://example.com/film/the-substance",
);
eq(
  webOverwriteTyped.form.watchUrlInput,
  "https://example.com/mine",
  "web: overwrite mode leaves existing watch link untouched",
);
eq(
  webOverwriteTyped.filled.includes("watch"),
  false,
  "web: existing watch link not replaced",
);
// A YouTube fetch still replaces/fills the watch link.
const ytOverwriteTyped = applyFetchedMetadata(
  baseForm({ watchUrlInput: "https://example.com/mine" }),
  fullFetched,
  "https://www.youtube.com/watch?v=abc",
);
eq(
  ytOverwriteTyped.form.watchUrlInput,
  "https://www.youtube.com/watch?v=abc",
  "youtube: overwrite mode replaces watch link",
);
eq(
  ytOverwriteTyped.filled.includes("watch"),
  true,
  "youtube: watch reported filled",
);
// Same YouTube link already present is not reported as changed.
const ytSame = applyFetchedMetadata(
  baseForm({ watchUrlInput: "https://www.youtube.com/watch?v=abc" }),
  fullFetched,
  "https://www.youtube.com/watch?v=abc",
);
eq(ytSame.form.watchUrlInput, "https://www.youtube.com/watch?v=abc", "youtube: watch unchanged");
eq(ytSame.filled.includes("watch"), false, "youtube: unchanged watch not filled");

// Multiple directors each become their own credit.
const twoDirectors = applyFetchedMetadata(baseForm(), {
  ...letterboxdFetch,
  author_name: "Daniel Kwan, Daniel Scheinert",
  directors: ["Daniel Kwan", "Daniel Scheinert"],
  cast: [],
  genres: [],
});
eq(
  twoDirectors.form.credits.map((c) => [c.name, c.roleId]),
  [
    ["Daniel Kwan", "director"],
    ["Daniel Scheinert", "director"],
  ],
  "lb: multiple directors become separate credits",
);
eq(twoDirectors.form.genres, [], "lb: empty genres leave form genres alone");

// A single existing director slot is replaced and the second director appended.
const oneDirectorForm = baseForm();
oneDirectorForm.credits = [
  {
    key: "d1",
    personId: 12,
    tmdbPersonId: 500,
    name: "Old Director",
    photoPath: null,
    profileUrl: null,
    unlinkTmdb: false,
    roleId: "director",
    customJob: "",
    character: "",
  },
];
const twoDirectorSlot = applyFetchedMetadata(oneDirectorForm, {
  ...letterboxdFetch,
  author_name: "Daniel Kwan, Daniel Scheinert",
  directors: ["Daniel Kwan", "Daniel Scheinert"],
  cast: [],
  genres: [],
});
eq(twoDirectorSlot.form.credits.length, 2, "lb: extra director appended beside replaced slot");
eq(
  [
    twoDirectorSlot.form.credits[0].key,
    twoDirectorSlot.form.credits[0].name,
    twoDirectorSlot.form.credits[0].personId,
  ],
  ["d1", "Daniel Kwan", null],
  "lb: first director replaces slot",
);
eq(
  [twoDirectorSlot.form.credits[1].name, twoDirectorSlot.form.credits[1].roleId],
  ["Daniel Scheinert", "director"],
  "lb: second director appended",
);

// Overwrite replaces actor rows, keeps other crew, and never duplicates people.
const crewForm = baseForm({
  title: "The Substance",
  yearInput: "2024",
  runtimeInput: "142",
  overview: "A fading celebrity decides to use a drug.",
  genres: ["Drama"],
  posterUrlInput: letterboxdFetch.poster_url,
});
crewForm.credits = [
  {
    key: "d1",
    personId: 1,
    tmdbPersonId: 10,
    name: "Old Director",
    photoPath: "p",
    profileUrl: null,
    unlinkTmdb: false,
    roleId: "director",
    customJob: "",
    character: "",
  },
  {
    key: "a1",
    personId: 9,
    tmdbPersonId: 90,
    name: "Typed Actor",
    photoPath: "q",
    profileUrl: "https://img/90.jpg",
    unlinkTmdb: true,
    roleId: "actor",
    customJob: "",
    character: "Hero",
  },
  {
    key: "w1",
    personId: 3,
    tmdbPersonId: null,
    name: "Writer Person",
    photoPath: null,
    profileUrl: null,
    unlinkTmdb: false,
    roleId: "writer",
    customJob: "",
    character: "",
  },
  {
    key: "a2",
    personId: 4,
    tmdbPersonId: null,
    name: "Second Extra",
    photoPath: null,
    profileUrl: null,
    unlinkTmdb: false,
    roleId: "actor",
    customJob: "",
    character: "",
  },
];
const crewResult = applyFetchedMetadata(crewForm, {
  ...letterboxdFetch,
  cast: [
    "Demi Moore",
    "Typed Actor",
    "Margaret Qualley",
    "Dennis Quaid",
    "Writer Person",
    "Coralie Fargeat",
    "demi moore",
  ],
});
eq(crewResult.filled, ["genres", "author", "cast"], "crew: replaced genres, author and cast");
eq(
  crewResult.form.credits.slice(0, 4).map((c) => [c.key, c.name, c.roleId]),
  [
    ["d1", "Coralie Fargeat", "director"],
    ["a1", "Demi Moore", "actor"],
    ["w1", "Writer Person", "writer"],
    ["a2", "Typed Actor", "actor"],
  ],
  "crew: actor rows replaced in place, crew kept",
);
eq(
  [
    crewResult.form.credits[1].personId,
    crewResult.form.credits[1].tmdbPersonId,
    crewResult.form.credits[1].character,
  ],
  [null, null, ""],
  "crew: replaced actor row link and character reset",
);
eq(
  crewResult.form.credits.slice(4).map((c) => [c.name, c.roleId, c.personId]),
  [
    ["Margaret Qualley", "actor", null],
    ["Dennis Quaid", "actor", null],
  ],
  "crew: remaining cast appended; crew and director names skipped",
);
eq(crewResult.form.genres, ["Horror", "Science Fiction"], "crew: genres replaced");
eq(crewForm.credits[0].name, "Old Director", "crew: input credits not mutated");

// Overwrite with an identical cast reports nothing and keeps existing links.
const sameCastForm = baseForm();
sameCastForm.credits = [
  {
    key: "a1",
    personId: 5,
    tmdbPersonId: 50,
    name: "Demi Moore",
    photoPath: null,
    profileUrl: null,
    unlinkTmdb: false,
    roleId: "actor",
    customJob: "",
    character: "Elisabeth",
  },
  {
    key: "a2",
    personId: 6,
    tmdbPersonId: 60,
    name: "Margaret Qualley",
    photoPath: null,
    profileUrl: null,
    unlinkTmdb: false,
    roleId: "actor",
    customJob: "",
    character: "",
  },
  {
    key: "a3",
    personId: 7,
    tmdbPersonId: 70,
    name: "Dennis Quaid",
    photoPath: null,
    profileUrl: null,
    unlinkTmdb: false,
    roleId: "actor",
    customJob: "",
    character: "",
  },
];
const sameCastResult = applyFetchedMetadata(sameCastForm, letterboxdFetch);
eq(sameCastResult.filled.includes("cast"), false, "cast: identical actor list not reported");
eq(sameCastResult.form.credits[0].personId, 5, "cast: existing actor link kept");
eq(sameCastResult.form.credits[0].character, "Elisabeth", "cast: existing character kept");
eq(sameCastResult.form.credits.filter((c) => c.roleId === "actor").length, 3, "cast: no duplicate actors");

// Fill mode appends only missing cast and keeps typed values.
const fillCastForm = baseForm({
  title: "Typed",
  genres: ["Drama"],
});
fillCastForm.credits = [
  {
    key: "x1",
    personId: 2,
    tmdbPersonId: 20,
    name: "Demi Moore",
    photoPath: null,
    profileUrl: null,
    unlinkTmdb: false,
    roleId: "actor",
    customJob: "",
    character: "Elisabeth",
  },
];
const fillCast = applyFetchedMetadata(
  fillCastForm,
  letterboxdFetch,
  null,
  { mode: "fill" },
);
eq(
  fillCast.form.credits.map((c) => [c.name, c.roleId]),
  [
    ["Demi Moore", "actor"],
    ["Coralie Fargeat", "director"],
    ["Margaret Qualley", "actor"],
    ["Dennis Quaid", "actor"],
  ],
  "fill cast: missing cast and director appended",
);
eq(
  fillCast.filled,
  ["year", "runtime", "overview", "poster", "author", "cast"],
  "fill cast: filled fields",
);
eq(fillCast.kept, ["title", "genres"], "fill cast: typed title and genres kept");
eq(fillCast.form.genres, ["Drama"], "fill cast: genres kept");

// Fill mode on an already-complete form keeps everything.
const fillCastCompleteForm = baseForm({
  title: "The Substance",
  yearInput: "2024",
  runtimeInput: "142",
  overview: "A fading celebrity decides to use a drug.",
  genres: ["Horror", "Science Fiction"],
  posterUrlInput: letterboxdFetch.poster_url,
});
fillCastCompleteForm.credits = fillCast.form.credits;
const fillComplete = applyFetchedMetadata(
  fillCastCompleteForm,
  letterboxdFetch,
  null,
  { mode: "fill" },
);
eq(fillComplete.filled, [], "fill complete: nothing filled");
eq(
  fillComplete.kept,
  ["title", "year", "runtime", "overview", "genres", "poster", "author", "cast"],
  "fill complete: everything reported kept",
);
eq(fillComplete.form.credits.length, 4, "fill complete: no credits appended");

// TV fetches use Creator wording for directors.
eq(
  summarizeFetchedMetadata(letterboxdFetch, "tv")[5],
  "Creator: Coralie Fargeat",
  "summary: tv director label uses directors",
);

// ----- buildImportedCustomTitle (Letterboxd non-TMDB import) ---------------
const imported = buildImportedCustomTitle(
  { title: "CSV Title", year: 1999 },
  letterboxdFetch,
  "https://letterboxd.com/film/the-substance/",
);
eq(imported.title, "The Substance", "import: fetched title replaces CSV title");
eq(imported.year, 2024, "import: fetched year");
eq(imported.overview, "A fading celebrity decides to use a drug.", "import: overview");
eq(imported.runtime, 142, "import: runtime");
eq(imported.genres, ["Horror", "Science Fiction"], "import: genres");
eq(
  imported.credits.map((c) => [c.name, c.credit_type, c.job]),
  [
    ["Coralie Fargeat", "crew", "Director"],
    ["Demi Moore", "cast", "Actor"],
    ["Margaret Qualley", "cast", "Actor"],
    ["Dennis Quaid", "cast", "Actor"],
  ],
  "import: credits",
);
eq(imported.posterUrl, letterboxdFetch.poster_url, "import: poster url");
eq("watchUrl" in imported, false, "import: no watch field on import values");
eq(
  JSON.stringify(imported).includes("letterboxd.com"),
  false,
  "import: letterboxd link never appears in saved values",
);

// No fetched metadata (no film link or fetch failed): CSV fallback only.
const importedFallback = buildImportedCustomTitle({ title: "  CSV Film  ", year: 1999 });
eq(importedFallback.title, "CSV Film", "import fallback: CSV title");
eq(importedFallback.year, 1999, "import fallback: CSV year");
eq(importedFallback.overview, null, "import fallback: no overview");
eq(importedFallback.runtime, null, "import fallback: no runtime");
eq(importedFallback.genres, [], "import fallback: no genres");
eq(importedFallback.credits, [], "import fallback: no credits");
eq(importedFallback.posterUrl, null, "import fallback: no poster");
eq(buildImportedCustomTitle({ title: "No Year Film" }).year, null, "import fallback: no year");

// A page without a year keeps the CSV year; a blank page title keeps the CSV
// title, and an invalid poster link is ignored.
const noYearImportFetch = {
  ...letterboxdFetch,
  title: "",
  release_date: null,
  poster_url: "ftp://bad/x.jpg",
};
const importedNoYear = buildImportedCustomTitle(
  { title: "CSV Title", year: 1999 },
  noYearImportFetch,
  "https://letterboxd.com/film/x/",
);
eq(importedNoYear.title, "CSV Title", "import: blank fetched title keeps CSV title");
eq(importedNoYear.year, 1999, "import: missing fetched year keeps CSV year");
eq(importedNoYear.posterUrl, null, "import: invalid poster url ignored");
// A YouTube source link still never ends up in the import values.
const importedYoutube = buildImportedCustomTitle(
  { title: "Short", year: null },
  { ...fullFetched, description: null },
  "https://www.youtube.com/watch?v=abc",
);
eq(
  JSON.stringify(importedYoutube).includes("youtube.com"),
  false,
  "import: watch link never derived from source url",
);

console.log(`check-title-metadata: ${passed} checks passed`);
