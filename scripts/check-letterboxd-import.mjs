// Letterboxd archive parser + import-plan check (no test runner needed).
// Usage: npm run check:letterboxd
import { existsSync, readFileSync, readdirSync } from "node:fs";
import {
  normalizeLetterboxdDate,
  parseDiaryCsv,
  parseLetterboxdArchive,
  parseLetterboxdListCsv,
  parseRatingsCsv,
  parseReviewsCsv,
  parseWatchedCsv,
  parseWatchlistCsv,
} from "../src/lib/letterboxdArchive.ts";
import {
  buildLetterboxdImportPlan,
  collectSelectedFilms,
  completionDateForFilm,
  countUniqueFilms,
  datePrecisionOf,
  dedupeListItems,
  diaryEntryKey,
  effectiveWatchDate,
  existingListFilmKeySet,
  existingListTargetLabel,
  filmKey,
  filmPageFetchUrl,
  isShortFilmRuntime,
  isSingleLetterboxdListArchive,
  latestDiaryDateByFilm,
  SHORT_FILM_MAX_RUNTIME_MINUTES,
  LETTERBOXD_SINGLE_LIST_DESTINATIONS,
  LETTERBOXD_LIST_DESTINATIONS,
  letterboxdFallbackId,
  listIsRanked,
  nextSortOrder,
  orderedListItems,
  planAppendToList,
} from "../src/lib/letterboxdPlan.ts";
import { parseTagInput } from "../src/lib/tags.ts";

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

// ---------- watched.csv ----------
const watchedCsv = "\ufeffDate,Name,Year,Letterboxd URI\r\n" +
  "2016-11-24,Taxi Driver,1976,https://boxd.it/2b8y\r\n" +
  "2016-11-25,\"Film, With Comma\",2019,https://boxd.it/comma\r\n" +
  "2016-11-24,Taxi Driver,1976,https://boxd.it/2b8y\r\n" +
  ",No Date Film,2001,\r\n";
const watched = parseWatchedCsv(watchedCsv);
eq(watched.length, 3, "watched rows parsed and exact duplicates dropped");
eq(watched[0], {
  title: "Taxi Driver",
  year: 1976,
  position: undefined,
  date: "2016-11-24",
  timestamp: Date.parse("2016-11-24T12:00:00Z"),
  uri: "https://boxd.it/2b8y",
  rating: undefined,
  tier: undefined,
  isRewatch: undefined,
}, "watched item shape");
eq(watched[1].title, "Film, With Comma", "quoted comma title preserved");
eq(watched[2].date, undefined, "missing optional date tolerated");
eq(parseWatchedCsv(""), [], "empty watched.csv");
eq(parseWatchedCsv("Date,Name,Year,Letterboxd URI\n"), [], "header-only watched.csv");
eq(parseWatchedCsv("Date,Name\n2020-01-01,Minimal Film\n")[0].title, "Minimal Film",
  "missing optional columns tolerated");

// ---------- watchlist.csv ----------
const watchlist = parseWatchlistCsv(
  "Date,Name,Year,Letterboxd URI\n2020-02-03,Watch Me,2020,https://boxd.it/watch\n" +
  "2020-02-04,No Uri,1999,\n",
);
eq(watchlist.length, 2, "watchlist parsed");
eq(watchlist[0].date, "2020-02-03", "watchlist date present");
eq(watchlist[1].uri, undefined, "watchlist empty uri ignored");

// ---------- diary.csv ----------
const diaryCsv = [
  "Date,Name,Year,Letterboxd URI,Rating,Rewatch,Tags,Watched Date",
  "2017-02-14,Saving Sarah Cain,2007,https://boxd.it/dVDzF,,,,2016-03-06",
  "2018-01-10,Dated Only,2010,https://boxd.it/dated,4.5,Yes,\"favorite, rewatch\",",
  "2018-02-11,Late Add,2011,https://boxd.it/late,,no,,2018-01-05",
  "2019-03-01,Five Stars,2012,https://boxd.it/five,5,,,",
  "2019-03-02,Low Score,2013,https://boxd.it/low,1,,,",
].join("\n");
const diary = parseDiaryCsv(diaryCsv);
eq(diary.length, 5, "diary rows parsed");
eq(diary[0].entryDate, "2017-02-14", "diary entry date kept separately");
eq(diary[0].watchedDate, "2016-03-06", "diary watched date read");
eq(diary[0].effectiveDate, "2016-03-06", "diary uses Watched Date over Date");
eq(diary[0].isRewatch, false, "empty rewatch is false");
eq(diary[0].tags, [], "empty tags");
eq(diary[1].effectiveDate, "2018-01-10", "diary falls back to Date when Watched Date empty");
eq(diary[1].tier, "loved", "4.5 stars maps to loved");
eq(diary[1].isRewatch, true, "rewatch yes parsed");
eq(diary[1].tags, ["favorite", "rewatch"], "tags split");
eq(diary[2].effectiveDate, "2018-01-05", "diary prefers Watched Date even when Date is later");
eq(diary[2].isRewatch, false, "rewatch no is false");
eq(diary[3].tier, "favorite", "5 stars maps to favorite");
eq(diary[4].tier, "disliked", "1 star maps to disliked");
eq(parseDiaryCsv("Date,Name,Year,Letterboxd URI,Rating,Rewatch,Tags,Watched Date\n"), [],
  "header-only diary.csv");
eq(parseWatchedCsv("Date,Name,Year,Letterboxd URI\n2021-01-01,Taxi Driver,1976,https://boxd.it/2b8y\n").length, 1, "watched sanity");

// Diary same film twice on the same effective date collapses; different date stays.
const diaryDup = parseDiaryCsv(
  "Date,Name,Year,Letterboxd URI,Rating,Rewatch,Tags,Watched Date\n" +
  "2020-01-01,Dune,2021,https://boxd.it/dune,,,,2020-12-01\n" +
  "2020-01-02,Dune,2021,https://boxd.it/dune,,,,2020-12-01\n" +
  "2021-01-02,Dune,2021,https://boxd.it/dune,,,,2021-01-01\n",
);
eq(diaryDup.length, 2, "diary dedupes same film+effective date, keeps rewatch");

// ---------- ratings.csv ----------
const ratings = parseRatingsCsv(
  "Date,Name,Year,Letterboxd URI,Rating\n" +
  "2020-05-01,Rated Film,2020,https://boxd.it/rated,4\n" +
  "2020-05-02,Ten Point,2020,https://boxd.it/ten,8\n" +
  "2020-05-03,No Rating,2021,https://boxd.it/none,\n",
);
eq(ratings.length, 2, "ratings without a score are skipped");
eq(ratings[0].tier, "loved", "4/5 maps to loved");
eq(ratings[1].rating, 8, "10-point rating kept");
eq(ratings[1].tier, "loved", "8/10 maps to loved");
eq(parseRatingsCsv("Date,Name,Year,Letterboxd URI,Rating\n"), [], "empty ratings.csv");

// ---------- reviews.csv ----------
const reviewBody = "Line one, with a comma\nSecond \"quoted\" line\n\nLast line";
const reviewsCsv = [
  "Date,Name,Year,Letterboxd URI,Rating,Rewatch,Review,Tags,Watched Date",
  `2022-03-04,Reviewed Film,2021,https://boxd.it/rev,3.5,Yes,"${reviewBody.replace(/"/g, '""')}","tag1, tag2",2022-03-01`,
  "2022-03-05,Empty Review,2020,https://boxd.it/empty,,,,,",
].join("\r\n");
const reviews = parseReviewsCsv(reviewsCsv);
eq(reviews.length, 2, "reviews parsed");
eq(reviews[0].body, reviewBody, "multi-line review with commas and quotes preserved");
eq(reviews[0].tier, "liked", "3.5 stars maps to liked");
eq(reviews[0].isRewatch, true, "review rewatch flag");
eq(reviews[0].tags, ["tag1", "tag2"], "review tags");
eq(reviews[0].effectiveDate, "2022-03-01", "review uses Watched Date");
eq(reviews[1].body, "", "review with empty body kept");

// ---------- lists ----------
const listCsv = [
  "Letterboxd list export v7",
  "Date,Name,Tags,URL,Description",
  '2017-07-10,"favorite movies i haven\'t forgot:)","favorites, 2015",https://boxd.it/19rEA,"Favorite First Time Watches\nin 2015"',
  "",
  "Position,Name,Year,URL,Description",
  "1,Persona,1966,https://boxd.it/29B4,",
  "2,\"Wings, of Desire\",1987,https://boxd.it/2b26,Some notes here",
].join("\n");
const list = parseLetterboxdListCsv(listCsv, "2015");
eq(list.name, "favorite movies i haven't forgot:)", "list name with punctuation");
eq(list.description, "Favorite First Time Watches\nin 2015", "multi-line list description");
eq(list.url, "https://boxd.it/19rEA", "list url");
eq(list.date, "2017-07-10", "list date");
eq(list.tags, ["favorites", "2015"], "list tags");
eq(list.items.length, 2, "list items parsed");
eq(list.items[0], {
  title: "Persona",
  year: 1966,
  position: 1,
  uri: "https://boxd.it/29B4",
  notes: undefined,
}, "ranked list item");
eq(list.items[1].title, "Wings, of Desire", "quoted list title");
eq(list.items[1].position, 2, "position kept");
eq(list.items[1].notes, "Some notes here", "item notes kept");
const noMetaList = parseLetterboxdListCsv(
  "Position,Name,Year,URL,Description\n1,Plain,2000,,\n",
  "Plain List",
);
eq(noMetaList.name, "Plain List", "list fallback name from filename");
eq(noMetaList.items.length, 1, "plain table list parsed");

// ---------- dates ----------
eq(normalizeLetterboxdDate("2020-02-29"), "2020-02-29", "valid date");
eq(normalizeLetterboxdDate("2020-13-01"), undefined, "invalid month rejected");
eq(normalizeLetterboxdDate("not a date"), undefined, "garbage date rejected");
eq(normalizeLetterboxdDate("2020-05"), "2020-05", "month precision");
eq(normalizeLetterboxdDate("2020"), "2020", "year precision");

// ---------- archive ----------
const archive = parseLetterboxdArchive(
  {
    "watched.csv": watchedCsv,
    "diary.csv": diaryCsv,
    "watchlist.csv": "Date,Name,Year,Letterboxd URI\n2020-02-03,Taxi Driver,1976,https://boxd.it/2b8y\n",
    "ratings.csv": "Date,Name,Year,Letterboxd URI,Rating\n",
    "reviews.csv": "Date,Name,Year,Letterboxd URI,Rating,Rewatch,Review,Tags,Watched Date\n",
    "profile.csv": "Date Joined,Username\n",
    "comments.csv": "Date,Content,Comment\n",
    "lists/2015.csv": listCsv,
    "notes.csv": "whatever",
  },
  [
    "deleted/ — Deleted / orphaned items are not imported",
    "orphaned/ — Deleted / orphaned items are not imported",
    "likes/ — Likes are not imported",
  ],
);
eq(archive.watched.length, 3, "archive watched count");
eq(archive.diary.length, 5, "archive diary count");
eq(archive.watchlist.length, 1, "archive watchlist count");
eq(archive.ratings.length, 0, "archive empty ratings");
eq(archive.reviews.length, 0, "archive empty reviews");
eq(archive.lists.length, 1, "archive lists count");
eq(archive.ignored.some((i) => i.path === "profile.csv"), true, "profile ignored");
eq(archive.ignored.some((i) => i.path === "comments.csv"), true, "comments ignored");
eq(archive.ignored.some((i) => i.path === "notes.csv"), true, "unknown csv ignored");
eq(archive.ignored.some((i) => i.path === "deleted" && i.reason.includes("Deleted")), true, "deleted folder ignored");
eq(archive.ignored.some((i) => i.path === "orphaned"), true, "orphaned folder ignored");
eq(archive.ignored.some((i) => i.path === "likes" && i.reason.includes("Likes")), true, "likes folder ignored");
eq(archive.ignored.some((i) => i.path.includes("deleted/")), false, "ignored folder path stripped");

const singleList = parseLetterboxdArchive({ "my-list.csv": listCsv });
eq(singleList.lists.length, 1, "single list csv fallback");
eq(singleList.lists[0].name, "favorite movies i haven't forgot:)", "single list fallback name");
eq(singleList.warnings.length, 1, "single file fallback warns");

const singleWatched = parseLetterboxdArchive({ "some-export.csv": watchedCsv });
eq(singleWatched.watched.length, 3, "single watched csv fallback");
eq(singleWatched.lists.length, 0, "single watched csv not a list");

// ---------- single-list CSV detection + destinations ----------
eq(isSingleLetterboxdListArchive(singleList), true, "single list csv detected");
eq(isSingleLetterboxdListArchive(singleWatched), false, "single watched csv not a list archive");
eq(isSingleLetterboxdListArchive(archive), false, "multi-section archive not single-list");
const listWithEmptyOtherSections = parseLetterboxdArchive({
  "watched.csv": "Date,Name,Year,Letterboxd URI\n",
  "diary.csv": "Date,Name,Year,Letterboxd URI,Rating,Rewatch,Tags,Watched Date\n",
  "watchlist.csv": "Date,Name,Year,Letterboxd URI\n",
  "ratings.csv": "Date,Name,Year,Letterboxd URI,Rating\n",
  "reviews.csv": "Date,Name,Year,Letterboxd URI,Rating,Rewatch,Review,Tags,Watched Date\n",
  "lists/faves.csv": listCsv,
});
eq(isSingleLetterboxdListArchive(listWithEmptyOtherSections), true,
  "list csv with empty section files detected as single-list");
eq(
  LETTERBOXD_SINGLE_LIST_DESTINATIONS.map((d) => d.value),
  ["import", "existing", "want_to_watch", "completed"],
  "single-list destinations offered",
);
eq(
  LETTERBOXD_SINGLE_LIST_DESTINATIONS.some((d) => d.value === "skip"),
  false,
  "single-list destinations omit skip",
);
eq(
  LETTERBOXD_SINGLE_LIST_DESTINATIONS.every((d) =>
    LETTERBOXD_LIST_DESTINATIONS.some((all) => all.value === d.value),
  ),
  true,
  "single-list destinations are a subset of list destinations",
);

const emptyArchive = parseLetterboxdArchive({ "watched.csv": "Date,Name,Year,Letterboxd URI\n" });
eq(emptyArchive.watched.length, 0, "empty archive watched");
eq(emptyArchive.warnings.length, 1, "empty archive warns");
eq(isSingleLetterboxdListArchive(emptyArchive), false, "empty archive not single-list");

// ---------- plan ----------
const plan = buildLetterboxdImportPlan(archive);
const section = (id) => plan.sections.find((s) => s.id === id);
eq(section("watched").count, 3, "plan watched count");
eq(section("watched").enabled, true, "plan watched enabled");
eq(section("watched").defaultChecked, true, "plan watched default checked");
eq(section("watched").destination, "Completed", "plan watched destination");
eq(section("diary").count, 5, "plan diary count");
eq(section("diary").enabled, true, "plan diary enabled");
eq(section("diary").destination, "Diary entries + Completed", "plan diary destination");
eq(section("watchlist").count, 1, "plan watchlist count");
eq(section("watchlist").enabled, true, "plan watchlist enabled");
eq(section("watchlist").destination, "Want to Watch", "plan watchlist destination");
eq(section("ratings").count, 0, "plan ratings count");
eq(section("ratings").enabled, true, "plan ratings enabled");
eq(section("ratings").defaultChecked, false, "plan empty ratings default unchecked");
eq(section("ratings").destination, "Titles + Tiers", "plan ratings destination");
eq(section("reviews").enabled, true, "plan reviews enabled");
eq(section("reviews").defaultChecked, false, "plan empty reviews default unchecked");
eq(section("reviews").destination, "Diary reviews", "plan reviews destination");
eq(section("list:0").kind, "list", "plan list kind");
eq(section("list:0").label, "List: favorite movies i haven't forgot:)", "plan list label");
eq(section("list:0").count, 2, "plan list count");
eq(section("list:0").enabled, true, "plan list enabled");
eq(section("list:0").defaultChecked, false, "plan list default unchecked");
eq(section("list:0").ranked, false, "plan list defaults to standard even when rows carry Position");
eq(section("list:0").listIndex, 0, "plan list carries archive list index");
eq(section("list:0").destination, "New custom list", "plan list destination defaults to a standard list");
eq(plan.totalRows, 3 + 5 + 1 + 0 + 0 + 2, "plan total rows");
eq(plan.uniqueFilms, 10, "plan unique film count across sections");
eq(plan.importable, true, "plan importable");
eq(plan.ignored.length, archive.ignored.length, "plan carries ignored files");
eq(plan.warnings.length, 0, "plan warnings copied");

const emptyPlan = buildLetterboxdImportPlan(emptyArchive);
eq(emptyPlan.importable, false, "empty plan not importable");
eq(emptyPlan.sections.find((s) => s.id === "watched").defaultChecked, false,
  "empty watched default unchecked");

// ---------- film key / merge helpers ----------
eq(
  filmKey({ title: "  Taxi   Driver ", year: 1976, uri: "https://boxd.it/2b8y" }),
  "taxi driver|1976",
  "filmKey normalizes title and year, ignores URI",
);
eq(
  filmKey({ title: "Taxi Driver", year: 1976 }),
  "taxi driver|1976",
  "filmKey without uri matches",
);
eq(
  filmKey({ title: "Taxi Driver", year: 1976, uri: "https://boxd.it/other-entry" }),
  "taxi driver|1976",
  "dialogue entry URI does not split film identity",
);
eq(effectiveWatchDate({ watchedDate: "2016-03-06", date: "2017-02-14" }), "2016-03-06",
  "effectiveWatchDate prefers watchedDate");
eq(effectiveWatchDate({ date: "2017-02-14" }), "2017-02-14", "effectiveWatchDate falls back to date");
eq(datePrecisionOf("2020-01-02"), "day", "day precision");
eq(datePrecisionOf("2020-01"), "month", "month precision");
eq(datePrecisionOf("2020"), "year", "year precision");
eq(datePrecisionOf(null), null, "no precision without a date");
eq(countUniqueFilms([[{ title: "A", year: 2000 }, { title: "a", year: 2000 }], [{ title: "B" }]]), 2,
  "countUniqueFilms dedupes case-insensitively");

const latest = latestDiaryDateByFilm(diary);
eq(latest.get(filmKey(diary[0])), "2016-03-06", "latest diary date uses effective date");
eq(latest.get(filmKey(diary[2])), "2018-01-05", "latest diary date per film");

const merged = collectSelectedFilms(archive, {
  watched: true,
  diary: true,
  watchlist: true,
  ratings: false,
  reviews: false,
  lists: [],
});
const taxi = merged.find((e) => e.title === "Taxi Driver");
eq(taxi.inWatched, true, "merged: watched flag");
eq(taxi.inDiary, false, "merged: diary flag");
eq(taxi.inWatchlist, true, "merged: watchlist flag");
eq(taxi.watchedDate, "2016-11-24", "merged: watched date");
const saving = merged.find((e) => e.title === "Saving Sarah Cain");
eq(saving.inDiary, true, "merged: diary-only film flagged");
eq(saving.diaryDate, "2016-03-06", "merged: diary effective date");
eq(saving.inWatched, false, "merged: diary film not watched");

const onlyWatchlist = collectSelectedFilms(archive, {
  watched: false,
  diary: false,
  watchlist: true,
  ratings: false,
  reviews: false,
  lists: [],
});
eq(onlyWatchlist.length, 1, "selected sections only");
eq(onlyWatchlist[0].inWatchlist, true, "only watchlist selected");

// Real Letterboxd exports use the film URI in watched.csv but the diary entry
// URI in diary.csv: the same film must still merge into one import entry.
const mixed = parseLetterboxdArchive({
  "watched.csv": "Date,Name,Year,Letterboxd URI\n2017-02-14,Taxi Driver,1976,https://boxd.it/OMy\n",
  "diary.csv": "Date,Name,Year,Letterboxd URI,Rating,Rewatch,Tags,Watched Date\n" +
    "2017-02-14,Taxi Driver,1976,https://boxd.it/dVDzF,,,,2016-03-06\n" +
    "2019-01-01,Taxi Driver,1976,https://boxd.it/dVDzG,,,,2018-12-31\n",
});
const mixedFilms = collectSelectedFilms(mixed, {
  watched: true,
  diary: true,
  watchlist: false,
  ratings: false,
  reviews: false,
  lists: [],
});
eq(mixedFilms.length, 1, "watched + diary rows for one film merge on title+year");
eq(mixedFilms[0].inWatched, true, "merged film watched flag");
eq(mixedFilms[0].inDiary, true, "merged film diary flag");
eq(mixedFilms[0].watchedDate, "2017-02-14", "merged film watched date");
eq(mixedFilms[0].diaryDate, "2018-12-31", "merged film latest diary watch date");
eq(mixedFilms[0].filmUri, "https://boxd.it/OMy", "merged film keeps watched film URI");
const diaryOnlyFilm = collectSelectedFilms(mixed, {
  watched: false,
  diary: true,
  watchlist: false,
  ratings: false,
  reviews: false,
  lists: [],
});
eq(diaryOnlyFilm.length, 1, "diary-only film merged across rewatches");
eq(diaryOnlyFilm[0].filmUri, undefined, "diary entry URI is not used as the film URI");
eq(diaryOnlyFilm[0].diaryDate, "2018-12-31", "diary-only latest watch date");
eq(letterboxdFallbackId(mixedFilms[0]), "letterboxd:boxd.it/OMy",
  "local fallback uses the film page URI when present");
eq(letterboxdFallbackId(diaryOnlyFilm[0]), "letterboxd:taxi-driver:1976",
  "diary-only local fallback uses stable title+year slug (not the entry URI)");
eq(letterboxdFallbackId({ title: "Amélie!", year: 2001 }), "letterboxd:am-lie:2001",
  "fallback slug strips non-ascii punctuation deterministically");
eq(letterboxdFallbackId({ title: "!!!", year: undefined }), "letterboxd:item:",
  "fallback slug never empty");

// ---------- Phase 2: ratings, reviews, lists ----------
eq(parseRatingsCsv("Date,Name,Year,Letterboxd URI,Rating\n2020-01-01,Half,2020,,4.5\n")[0].tier,
  "loved", "4.5 stars maps to loved");
eq(parseRatingsCsv("Date,Name,Year,Letterboxd URI,Rating\n2020-01-01,Mid,2020,,2.5\n")[0].tier,
  "mixed", "2.5 stars maps to mixed");
eq(parseRatingsCsv("Date,Name,Year,Letterboxd URI,Rating\n2020-01-01,Low,2020,,1.5\n")[0].tier,
  "disliked", "1.5 stars maps to disliked");

// Review merge identity: same film + effective watch date.
eq(
  diaryEntryKey({
    title: "Inception",
    year: 2010,
    uri: "https://boxd.it/entry1",
    watchedDate: "2024-01-15",
    date: "2024-01-16",
  }),
  diaryEntryKey({ title: "inception ", year: 2010, uri: "https://boxd.it/other", date: "2024-01-15" }),
  "diaryEntryKey merges same film + effective watch date across URIs",
);
eq(
  diaryEntryKey({ title: "Inception", year: 2010, date: "2024-01-16" }) ===
    diaryEntryKey({ title: "Inception", year: 2010, date: "2024-01-15" }),
  false,
  "diaryEntryKey separates different watch dates",
);

// List position detection (ordering only), ordering, dedupe and notes.
// Position values are common in real exports even for standard lists, so
// they never force ranked mode on import.
const rankedFixtureList = {
  name: "Ranked",
  tags: [],
  items: [
    { title: "B", year: 2001, position: 2 },
    { title: "A", year: 2000, position: 1 },
    { title: "A", year: 2000, position: 3, notes: "dup" },
    { title: "C", year: 2002, position: 4, notes: "kept" },
  ],
};
eq(listIsRanked(rankedFixtureList), true, "listIsRanked detects Position values for ordering");
const orderedRanked = orderedListItems(rankedFixtureList);
eq(orderedRanked.map((o) => o.item.title), ["A", "B", "C"],
  "ranked list sorts by Position and dedupes duplicate films");
eq(orderedRanked.map((o) => o.sortOrder), [1, 2, 4],
  "ranked positions become explicit sort orders");
eq(orderedRanked[2].item.notes, "kept", "list item notes preserved");
const standardFixtureList = {
  name: "Standard",
  tags: [],
  items: [
    { title: "C", year: 2002 },
    { title: "A", year: 2000 },
    { title: "C", year: 2002 },
  ],
};
eq(listIsRanked(standardFixtureList), false, "listIsRanked false without Position");
const orderedStandard = orderedListItems(standardFixtureList);
eq(orderedStandard.map((o) => o.item.title), ["C", "A"],
  "standard list keeps row order and dedupes duplicate films");
eq(orderedStandard.map((o) => o.sortOrder), [0, 1],
  "standard list uses 0-based sort order");
eq(dedupeListItems(standardFixtureList.items).length, 2, "dedupeListItems drops duplicate films");

// Appending to an existing list: next sort order, existing film keys, preview.
eq(nextSortOrder([]), 0, "nextSortOrder starts at 0 for an empty list");
eq(nextSortOrder([0, 3, 1]), 4, "nextSortOrder continues after the max sort order");
eq(nextSortOrder([-1, 7]), 8, "nextSortOrder ignores empty-list sentinel and uses max");
const appendExistingKeys = existingListFilmKeySet([
  { title: "C", year: 2002 },
  { title: "A", year: 2000 },
]);
eq(appendExistingKeys.has(filmKey({ title: "c", year: 2002 })), true,
  "existingListFilmKeySet matches normalized title + year");
const appendStandardPlan = planAppendToList(standardFixtureList, appendExistingKeys, [0, 1]);
eq(appendStandardPlan.toAdd, 0, "append plan: all standard-list films already in list");
eq(appendStandardPlan.alreadyInList, 2, "append plan counts already-in-list films");
eq(appendStandardPlan.duplicates, 1, "append plan counts duplicate rows in the source list");
const appendPartialPlan = planAppendToList(
  standardFixtureList,
  existingListFilmKeySet([{ title: "C", year: 2002 }]),
  [2, 4],
);
eq(appendPartialPlan.toAdd, 1, "append plan counts new films to add");
eq(appendPartialPlan.alreadyInList, 1, "append plan counts skipped existing films");
eq(appendPartialPlan.entries.filter((e) => !e.alreadyInList).map((e) => e.sortOrder), [5],
  "append plan: normal target gets next rank number");
const appendRankedPlan = planAppendToList(
  rankedFixtureList,
  existingListFilmKeySet([{ title: "A", year: 2000 }]),
  [0, 2],
);
eq(
  appendRankedPlan.entries.filter((e) => !e.alreadyInList).map((e) => [e.item.title, e.sortOrder]),
  [["B", 3], ["C", 4]],
  "append plan: ranked source keeps Letterboxd order with next rank numbers",
);
eq(appendRankedPlan.duplicates, 1, "append plan: ranked duplicate rows counted");
eq(
  existingListTargetLabel({ name: "Favorites", list_mode: "ranked", item_count: 3 }),
  "Favorites — Ranked · 3 titles",
  "existing list target label shows ranked mode and title count",
);
eq(
  existingListTargetLabel({ name: "Watch Next", list_mode: "standard", item_count: 1 }),
  "Watch Next — Normal · 1 title",
  "existing list target label shows normal mode and singular title",
);

// Archive mixing ratings, reviews, a ranked list and an unranked list.
const phase2Archive = parseLetterboxdArchive({
  "watched.csv":
    "Date,Name,Year,Letterboxd URI\n2024-01-10,Inception,2010,https://boxd.it/film1\n",
  "diary.csv":
    "Date,Name,Year,Letterboxd URI,Rating,Rewatch,Tags,Watched Date\n" +
    "2024-01-16,Inception,2010,https://boxd.it/diary1,4.5,,dreams,2024-01-15\n",
  "ratings.csv":
    "Date,Name,Year,Letterboxd URI,Rating\n" +
    "2024-01-16,Inception,2010,https://boxd.it/film1,4.5\n" +
    "2024-02-01,Rating Only,1999,https://boxd.it/film2,2.5\n",
  "reviews.csv":
    "Date,Name,Year,Letterboxd URI,Rating,Rewatch,Review,Tags,Watched Date\n" +
    '2024-01-16,Inception,2010,https://boxd.it/entry1,4.5,,"Great film",dreams,2024-01-15\n' +
    "2024-03-01,Review Only,2001,https://boxd.it/entry2,4,,Only a review,,\n",
  "lists/ranked.csv": listCsv,
  "lists/plain.csv":
    "Letterboxd list export v7\n" +
    "Date,Name,Tags,URL,Description\n" +
    "2024-01-01,Unranked List,,,No positions\n\n" +
    "Name,Year,URL,Description\n" +
    "Arrival,2016,,\n" +
    "Dune,2021,,\n",
});
const ratingsOnlyArchive = parseLetterboxdArchive({
  "ratings.csv": "Date,Name,Year,Letterboxd URI,Rating\n2024-01-16,Only Rated,2010,https://boxd.it/film1,4\n",
});
eq(ratingsOnlyArchive.ratings.length, 1, "ratings-only archive parsed");
eq(ratingsOnlyArchive.warnings.length, 0, "ratings-only archive does not warn empty");
eq(buildLetterboxdImportPlan(ratingsOnlyArchive).importable, true,
  "ratings-only plan is importable by default");
const ratingsOnlyFilms = collectSelectedFilms(ratingsOnlyArchive, {
  watched: false,
  diary: false,
  watchlist: false,
  ratings: true,
  reviews: false,
  lists: [],
});
eq(ratingsOnlyFilms.length, 1, "ratings-only film collected");
eq(ratingsOnlyFilms[0].inRatings, true, "ratings-only film flagged rated");
eq(completionDateForFilm(ratingsOnlyFilms[0]), "2024-01-16",
  "ratings-only completion date uses rating log date");
const p2plan = buildLetterboxdImportPlan(phase2Archive);
const p2section = (id) => p2plan.sections.find((s) => s.id === id);
eq(p2section("ratings").enabled, true, "phase 2 ratings enabled");
eq(p2section("ratings").defaultChecked, true, "phase 2 ratings checked by default when present");
eq(p2section("ratings").destination, "Titles + Tiers", "phase 2 ratings destination");
eq(p2section("ratings").disabledReason, undefined, "phase 2 ratings no longer disabled");
eq(p2section("reviews").enabled, true, "phase 2 reviews enabled");
eq(p2section("reviews").defaultChecked, true, "phase 2 reviews checked by default when present");
eq(p2section("reviews").destination, "Diary reviews", "phase 2 reviews destination");
const rankedSection = p2plan.sections.find((s) => s.listName === "favorite movies i haven't forgot:)");
const unrankedSection = p2plan.sections.find((s) => s.listName === "Unranked List");
eq(rankedSection.enabled, true, "phase 2 positioned list enabled");
eq(rankedSection.defaultChecked, false, "phase 2 positioned list default unchecked");
eq(rankedSection.ranked, false, "phase 2 positioned list defaults to standard");
eq(rankedSection.destination, "New custom list", "phase 2 positioned list destination is standard");
eq(unrankedSection.enabled, true, "phase 2 unranked list enabled");
eq(unrankedSection.defaultChecked, false, "phase 2 unranked list default unchecked");
eq(unrankedSection.ranked, false, "phase 2 unranked list not ranked");
eq(unrankedSection.destination, "New custom list", "phase 2 unranked list destination");
eq(p2plan.uniqueFilms, 7, "phase 2 plan unique films across all sections");
eq(p2plan.totalRows, 1 + 1 + 0 + 2 + 2 + 2 + 2, "phase 2 total rows across all sections");
eq(p2plan.importable, true, "phase 2 plan importable");

// Film collection across ratings, reviews and selected lists.
const p2selection = {
  watched: true,
  diary: true,
  watchlist: false,
  ratings: true,
  reviews: true,
  lists: [0, 1],
};
const p2films = collectSelectedFilms(phase2Archive, p2selection);
const inception = p2films.find((f) => f.title === "Inception");
eq(inception.inWatched, true, "phase 2 merged film watched flag");
eq(inception.inDiary, true, "phase 2 merged film diary flag");
eq(inception.inRatings, true, "phase 2 merged film ratings flag");
eq(inception.inReviews, true, "phase 2 merged film reviews flag");
eq(inception.inLists, false, "phase 2 film not in any selected list stays out of lists flag");
eq(inception.ratingTier, "loved", "phase 2 rating tier carried onto film entry");
eq(inception.filmUri, "https://boxd.it/film1",
  "phase 2 film URI from watched/ratings wins over review entry URI");
eq(inception.watchedDate, "2024-01-10", "phase 2 watched date on merged film");
eq(inception.diaryDate, "2024-01-15", "phase 2 diary effective date on merged film");
eq(inception.reviewDate, "2024-01-15", "phase 2 review effective date on merged film");
eq(inception.ratingDate, "2024-01-16", "phase 2 rating log date on merged film");
eq(completionDateForFilm(inception), "2024-01-15",
  "phase 2 completion date prefers diary/review watch date");
const ratingOnly = p2films.find((f) => f.title === "Rating Only");
eq(ratingOnly.inRatings, true, "phase 2 rating-only film collected");
eq(ratingOnly.ratingTier, "mixed", "phase 2 rating-only film tier mapped");
eq(ratingOnly.inWatched || ratingOnly.inDiary || ratingOnly.inReviews, false,
  "phase 2 rating-only film has no other completion flags");
eq(completionDateForFilm(ratingOnly), "2024-02-01",
  "phase 2 rating-only completion falls back to rating log date");
const reviewOnly = p2films.find((f) => f.title === "Review Only");
eq(reviewOnly.inReviews, true, "phase 2 review-only film collected");
eq(reviewOnly.filmUri, undefined, "phase 2 review entry URI is not used as the film URI");
eq(letterboxdFallbackId(reviewOnly), "letterboxd:review-only:2001",
  "phase 2 review-only local fallback uses stable title+year slug");
eq(
  p2films.filter((f) => f.inLists).map((f) => f.title).sort(),
  ["Arrival", "Dune", "Persona", "Wings, of Desire"],
  "phase 2 list items collected from all selected lists",
);
const oneList = collectSelectedFilms(phase2Archive, {
  watched: false,
  diary: false,
  watchlist: false,
  ratings: false,
  reviews: false,
  lists: [1],
});
eq(oneList.map((f) => f.title).sort(), ["Persona", "Wings, of Desire"],
  "phase 2 only chosen list contributes films");
eq(oneList.every((f) => f.inWatched || f.inDiary || f.inRatings || f.inReviews), false,
  "phase 2 list-only films are not marked completed by collection");

// Synthetic fixture end-to-end (no personal data). Only runs when the local
// fixture directory is present (fixtures/ is gitignored).
const fixtureDir = new URL("../fixtures/letterboxd-mini/", import.meta.url);
if (existsSync(fixtureDir)) {
const readFixture = (rel) => readFileSync(new URL(rel, fixtureDir), "utf8");
const fixtureFiles = {};
for (const name of [
  "watched.csv",
  "diary.csv",
  "watchlist.csv",
  "ratings.csv",
  "reviews.csv",
  "profile.csv",
  "comments.csv",
]) {
  try {
    fixtureFiles[name] = readFixture(name);
  } catch {
    // Optional file in the mini fixture.
  }
}
for (const name of readdirSync(new URL("lists/", fixtureDir))) {
  if (name.endsWith(".csv")) fixtureFiles[`lists/${name}`] = readFixture(`lists/${name}`);
}
const fixtureArchive = parseLetterboxdArchive(fixtureFiles);
eq(fixtureArchive.watched.length, 6, "fixture watched rows");
eq(fixtureArchive.watched[5].title, 'Comma, "Quote" & Ampersand',
  "fixture quoted watched title preserved");
eq(fixtureArchive.diary.length, 9, "fixture diary rows deduped on effective date");
eq(fixtureArchive.watchlist.length, 4, "fixture watchlist rows");
eq(fixtureArchive.ratings.length, 5, "fixture ratings rows");
eq(fixtureArchive.reviews.length, 4, "fixture review rows");
eq(fixtureArchive.reviews[0].body.includes('"quoted"'), true,
  "fixture multi-line review with quotes preserved");
eq(fixtureArchive.reviews[0].tags, ["sci-fi"], "fixture review tags");
const fixtureAmelie = fixtureArchive.diary.find((d) => d.title === "Amélie");
eq(fixtureAmelie.rating, undefined, "fixture diary row without a rating");
eq(fixtureAmelie.watchedDate, undefined, "fixture diary row without Watched Date");
eq(fixtureAmelie.effectiveDate, "2024-09-05",
  "fixture diary row falls back to the Date column");
eq(fixtureAmelie.tags, ["#Date-Fallback", "Cozy"], "fixture diary tags parsed raw");
eq(parseTagInput(fixtureAmelie.tags.join(",")), ["Date-Fallback", "Cozy"],
  "fixture diary tags normalize on import");
const fixtureRoom = fixtureArchive.diary.find((d) => d.title === "The Room");
eq(fixtureRoom.tier, "disliked", "fixture 1.5 rating maps to disliked");
eq(fixtureRoom.isRewatch, false, "fixture non-rewatch flag is false");
eq(fixtureArchive.lists.length, 3, "fixture lists parsed");
const miniFavorites = fixtureArchive.lists.find((l) => l.name === "Mini Favorites");
eq(miniFavorites?.tags, ["favorites", "mini"], "fixture list tags");
eq(miniFavorites?.items.map((i) => i.position), [1, 2, 3], "fixture ranked positions");
eq(miniFavorites?.items[2].notes, "A note with a comma", "fixture list item notes with comma");
const miniWatchNext = fixtureArchive.lists.find((l) => l.name === "Mini Watch Next");
eq(miniWatchNext?.tags, ["#backlog", "Watch Next"], "fixture standard list tags parsed");
eq(miniWatchNext?.items.length, 3, "fixture standard list duplicate row parsed before dedupe");
eq(listIsRanked(miniWatchNext), false,
  "fixture list without Position values is a standard list");
const orderedWatchNext = orderedListItems(miniWatchNext);
eq(orderedWatchNext.map((o) => o.item.title), ["Persona", "Wings, of Desire"],
  "fixture standard list keeps row order and drops duplicate film");
eq(orderedWatchNext.map((o) => o.sortOrder), [0, 1],
  "fixture standard list uses 0-based sort orders");
eq(orderedWatchNext[1].item.notes, 'A quote, a comma and a "quoted" phrase',
  "fixture list note quoting preserved");
const fixturePlan = buildLetterboxdImportPlan(fixtureArchive);
eq(fixturePlan.uniqueFilms, 17, "fixture plan unique films");
eq(fixturePlan.sections.find((s) => s.id === "ratings").defaultChecked, true,
  "fixture ratings checked by default");
eq(fixturePlan.sections.find((s) => s.id === "reviews").defaultChecked, true,
  "fixture reviews checked by default");
const fixtureListSections = fixturePlan.sections.filter((s) => s.kind === "list");
eq(fixtureListSections.every((s) => s.enabled && !s.defaultChecked), true,
  "fixture lists enabled and unchecked by default");
eq(fixtureListSections.find((s) => s.listName === "Mini Favorites").ranked, false,
  "fixture positioned list still defaults to standard");
eq(fixtureListSections.find((s) => s.listName === "Mini Favorites").destination,
  "New custom list", "fixture positioned list destination is standard");
eq(fixtureListSections.find((s) => s.listName === "Mini Watch Next").ranked, false,
  "fixture standard list detected");
eq(fixtureListSections.find((s) => s.listName === "Mini Watch Next").destination,
  "New custom list", "fixture standard list destination");
const fixtureFilms = collectSelectedFilms(fixtureArchive, {
  watched: true,
  diary: true,
  watchlist: true,
  ratings: true,
  reviews: true,
  lists: [0, 1, 2],
});
eq(fixtureFilms.length, 17, "fixture films collected across all sections");
const fixtureDune = fixtureFilms.find((f) => f.title === "Dune");
eq(fixtureDune.inWatchlist, true, "fixture Dune watchlist flag");
eq(fixtureDune.inLists, true, "fixture Dune list flag");
eq(fixtureDune.inRatings, false, "fixture Dune not rated");
eq(completionDateForFilm(fixtureDune), undefined,
  "fixture list/watchlist-only film is not completed");
const fixtureInception = fixtureFilms.find((f) => f.title === "Inception");
eq(fixtureInception.ratingTier, "loved", "fixture Inception rating tier");
eq(fixtureInception.filmUri, "https://boxd.it/mini01", "fixture Inception film URI");
eq(completionDateForFilm(fixtureInception), "2024-01-15", "fixture Inception completion date");
// Phase 2-only paths in the fixture.
const fixtureRatedOnly = fixtureFilms.find((f) => f.title === "Rating Only Test Reel");
eq(fixtureRatedOnly.inRatings, true, "fixture rating-only film flagged rated");
eq(fixtureRatedOnly.ratingTier, "mixed", "fixture rating-only film tier mapped");
eq(completionDateForFilm(fixtureRatedOnly), "2024-10-01",
  "fixture rating-only film is completed on its rating date");
const fixtureReviewOnly = fixtureFilms.find((f) => f.title === "Review Only Test Reel");
eq(fixtureReviewOnly.inReviews, true, "fixture review-only film flagged reviewed");
eq(fixtureReviewOnly.filmUri, undefined,
  "fixture review-only film does not use the review entry URI as film URI");
eq(completionDateForFilm(fixtureReviewOnly), "2024-10-05",
  "fixture review-only film completion falls back to the review Date");
const fixtureAmelieFilm = fixtureFilms.find((f) => f.title === "Amélie");
eq(fixtureAmelieFilm.ratingTier, undefined, "fixture unrated diary film keeps no tier");
eq(completionDateForFilm(fixtureAmelieFilm), "2024-09-05",
  "fixture unrated diary film completion uses Date fallback");
const fixtureArrival = fixtureFilms.find((f) => f.title === "Arrival");
eq(fixtureArrival.diaryDate, "2023-12-24", "fixture Arrival diary date");
eq(fixtureArrival.reviewDate, "2024-07-01",
  "fixture review on a different watch date is tracked separately");
eq(completionDateForFilm(fixtureArrival), "2023-12-24",
  "fixture earlier diary date wins over a later review date");
const fixturePersona = fixtureFilms.find((f) => f.title === "Persona");
eq(fixturePersona.inLists, true, "fixture list-only film flagged in lists");
eq(
  fixturePersona.inWatched || fixturePersona.inDiary || fixturePersona.inWatchlist ||
    fixturePersona.inRatings || fixturePersona.inReviews,
  false,
  "fixture list-only film appears in no tracked section",
);
eq(completionDateForFilm(fixturePersona), undefined,
  "fixture list-only film is not completed");
eq(
  orderedListItems(miniFavorites).map((o) => o.sortOrder),
  [1, 2, 3],
  "fixture Mini Favorites sort orders",
);
}

// ---------- fetch URL for diary-only selections ----------
{
  // Diary-only selection: `filmUri` stays empty (stable fallback id), but the
  // diary entry link is still available to fetch the film's Letterboxd page.
  const diaryOnly = {
    watched: [],
    diary: [
      {
        title: "Hiccups",
        year: 2024,
        uri: "https://letterboxd.com/joelhaver/film/hiccups-2024/1/",
        isRewatch: false,
        tags: [],
        effectiveDate: "2025-02-01",
      },
    ],
    reviews: [],
    watchlist: [],
    ratings: [],
    lists: [],
    ignored: [],
    warnings: [],
  };
  const onlyDiaryFilms = collectSelectedFilms(diaryOnly, {
    watched: false,
    diary: true,
    watchlist: false,
    ratings: false,
    reviews: false,
    lists: [],
  });
  eq(onlyDiaryFilms.length, 1, "diary-only selection yields one film");
  eq(onlyDiaryFilms[0].filmUri, undefined, "diary-only film has no filmUri");
  eq(
    onlyDiaryFilms[0].letterboxdUrl,
    "https://letterboxd.com/joelhaver/film/hiccups-2024/1/",
    "diary-only film keeps its entry link",
  );
  eq(
    filmPageFetchUrl(onlyDiaryFilms[0]),
    "https://letterboxd.com/joelhaver/film/hiccups-2024/1/",
    "diary-only film falls back to its stored link for page fetch",
  );

  // Watched + diary: the film page link is preferred for the fetch.
  const watchedDiary = collectSelectedFilms(
    {
      ...diaryOnly,
      watched: [
        {
          title: "Hiccups",
          year: 2024,
          uri: "https://letterboxd.com/film/hiccups-2024/",
          date: "2025-02-01",
        },
      ],
    },
    {
      watched: true,
      diary: true,
      watchlist: false,
      ratings: false,
      reviews: false,
      lists: [],
    },
  );
  eq(watchedDiary.length, 1, "watched + diary collapse into one film");
  eq(
    filmPageFetchUrl(watchedDiary[0]),
    "https://letterboxd.com/film/hiccups-2024/",
    "film page link wins over the diary entry link",
  );

  eq(filmPageFetchUrl({ filmUri: undefined, letterboxdUrl: "  " }), null, "blank link is not fetchable");
  eq(filmPageFetchUrl({ filmUri: "javascript:alert(1)" }), null, "non-http link is not fetchable");
  eq(
    filmPageFetchUrl({ filmUri: undefined, letterboxdUrl: " https://boxd.it/abc " }),
    "https://boxd.it/abc",
    "short link is trimmed and fetchable",
  );
}

// ----- short film threshold ----------------------------------------------

{
  eq(SHORT_FILM_MAX_RUNTIME_MINUTES, 40, "short film cutoff is 40 minutes");
  eq(isShortFilmRuntime(39), true, "39 minutes is a short film");
  eq(isShortFilmRuntime(5), true, "5 minutes is a short film");
  eq(isShortFilmRuntime(40), false, "40 minutes is not a short film");
  eq(isShortFilmRuntime(41), false, "41 minutes is not a short film");
  eq(isShortFilmRuntime(0), false, "zero runtime is kept");
  eq(isShortFilmRuntime(-10), false, "negative runtime is kept");
  eq(isShortFilmRuntime(null), false, "null runtime is kept");
  eq(isShortFilmRuntime(undefined), false, "missing runtime is kept");
  eq(isShortFilmRuntime(Number.NaN), false, "NaN runtime is kept");
  eq(isShortFilmRuntime(Number.POSITIVE_INFINITY), false, "infinite runtime is kept");
}

console.log(`Letterboxd import checks passed (${passed}).`);
