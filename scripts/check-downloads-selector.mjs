// Pure downloads selector check (no test runner needed). Usage: npm run check:downloads
import {
  DOWNLOADS_PAGE_SIZE,
  availableYears,
  filterDownloads,
  genreOptions,
  hasActiveFilters,
  matchesFacetFilters,
  matchesStatus,
  matchesType,
  paginateDownloads,
  selectDownloads,
  sortDownloads,
  statusCounts,
  statusOrder,
  torrentFuzzyFields,
  typeOrder,
} from "../src/components/downloads/downloadsSelector.ts";
import {
  isCheckingState,
  isDownloadingState,
  isNotStarted,
  isPausedState,
  isResumablePaused,
  isTorrentPaused,
} from "../src/components/downloads/torrentState.ts";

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

const baseState = {
  mediaTypeFilter: "everything",
  stateFilter: "all",
  selectedGenres: [],
  selectedYear: "all",
  searchText: "",
};
const facetState = (over = {}) => ({ ...baseState, ...over });
const byField = (items, field) => items.map((t) => t[field]);

// ----- torrent state vocabulary --------------------------------------------
eq(isTorrentPaused("pausedDL"), true, "state: pausedDL is paused (case-insensitive)");
eq(isTorrentPaused("STOPPEDUP"), true, "state: uppercase STOPPEDUP is paused");
eq(isPausedState("pausedUP"), true, "state: isPausedState alias works");
eq(isTorrentPaused("downloading"), false, "state: downloading is not paused");
eq(isTorrentPaused("stalledDL"), false, "state: stalledDL is not paused");
for (const s of ["downloading", "metaDL", "forcedDL", "stalledDL", "queuedDL", "checkingDL", "allocating"]) {
  eq(isDownloadingState(s), true, `state: ${s} is downloading`);
}
eq(isDownloadingState("uploading"), false, "state: uploading is not downloading");
eq(isDownloadingState("pausedDL"), false, "state: paused is not downloading");
for (const s of ["checkingDL", "checkingUP", "checkingResumeData"]) {
  eq(isCheckingState(s), true, `state: ${s} is checking`);
}
eq(isCheckingState("downloading"), false, "state: downloading is not checking");
eq(isNotStarted(torrent({ progress: 0, state: "pausedDL" })), true, "state: queued is progress 0 paused");
eq(isNotStarted(torrent({ progress: 0, state: "downloading" })), false, "state: downloading at 0 is not queued");
eq(isResumablePaused(torrent({ progress: 0.3, state: "pausedDL" })), true, "state: paused mid-progress is resumable");
eq(isResumablePaused(torrent({ progress: 0, state: "pausedDL" })), false, "state: paused at 0 is not resumable");
eq(isResumablePaused(torrent({ progress: 1, state: "pausedUP" })), false, "state: paused at 1 is not resumable");

// ----- matchesType ---------------------------------------------------------
const movie = torrent({ is_media: true, media_type: "movie" });
const show = torrent({ is_media: true, media_type: "tv" });
const game = torrent({ is_media: false, media_type: "game" });
const program = torrent({ is_media: false, media_type: "program" });
const other = torrent({ is_media: false, media_type: "other" });
const nonMediaMovie = torrent({ is_media: false, media_type: "movie" });
eq(matchesType(movie, "movie"), true, "type: movie matches movie");
eq(matchesType(show, "movie"), false, "type: tv does not match movie");
eq(matchesType(nonMediaMovie, "movie"), false, "type: non-media movie label rejected");
eq(matchesType(show, "tv"), true, "type: tv matches tv");
eq(matchesType(movie, "tv"), false, "type: movie does not match tv");
eq(matchesType(game, "game"), true, "type: game matches game");
eq(matchesType(movie, "game"), false, "type: media does not match game");
eq(matchesType(program, "program"), true, "type: program matches program");
eq(matchesType(other, "program"), false, "type: other does not match program");
eq(matchesType(game, "program"), false, "type: game does not match program");
eq(matchesType(program, "program"), true, "type: non-media non-game non-other matches program");
eq(matchesType(other, "other"), true, "type: other matches other");
eq(matchesType(program, "other"), false, "type: program does not match other");
eq(matchesType(other, "everything"), true, "type: everything matches any");
eq(matchesType(movie, "everything"), true, "type: everything matches movie");

// ----- matchesStatus -------------------------------------------------------
eq(matchesStatus(torrent({ progress: 0.2, state: "downloading" }), "downloading"), true, "status: active below 1 is downloading");
eq(matchesStatus(torrent({ progress: 1, state: "downloading" }), "downloading"), false, "status: complete is not downloading");
eq(matchesStatus(torrent({ progress: 0.2, state: "pausedDL" }), "downloading"), false, "status: paused is not downloading");
eq(matchesStatus(torrent({ progress: 0.2, state: "pausedDL" }), "paused"), true, "status: paused mid-progress matches paused");
eq(matchesStatus(torrent({ progress: 0, state: "pausedDL" }), "paused"), false, "status: paused at 0 is queued, not paused");
eq(matchesStatus(torrent({ progress: 0, state: "pausedDL" }), "queued"), true, "status: paused at 0 matches queued");
eq(matchesStatus(torrent({ progress: 1, state: "pausedUP" }), "queued"), false, "status: complete paused is not queued");
eq(matchesStatus(torrent({ progress: 1, state: "pausedUP" }), "completed"), true, "status: progress 1 is completed even if paused");
eq(matchesStatus(torrent({ progress: 0.2, state: "downloading" }), "completed"), false, "status: partial is not completed");
eq(matchesStatus(torrent({ progress: 0, state: "error" }), "all"), true, "status: all matches any");
eq(matchesStatus(torrent({ progress: 0, state: "error" }), "paused"), false, "status: error is not paused");

// ----- matchesFacetFilters -------------------------------------------------
const drama2021 = torrent({ title: "Alpha Drama", genres: ["Drama", "Crime"], year: 2021, is_media: true, media_type: "movie" });
eq(matchesFacetFilters(drama2021, "none", facetState()), true, "facet: defaults match");
eq(matchesFacetFilters(drama2021, "none", facetState({ mediaTypeFilter: "movie" })), true, "facet: movie filter matches movie");
eq(matchesFacetFilters(drama2021, "none", facetState({ mediaTypeFilter: "tv" })), false, "facet: tv filter rejects movie");
eq(matchesFacetFilters(drama2021, "type", facetState({ mediaTypeFilter: "tv" })), true, "facet: exclude type ignores type filter");
eq(matchesFacetFilters(drama2021, "none", facetState({ stateFilter: "paused" })), false, "facet: status filter applies");
eq(matchesFacetFilters(drama2021, "status", facetState({ stateFilter: "paused" })), true, "facet: exclude status ignores status filter");
eq(matchesFacetFilters(drama2021, "none", facetState({ selectedGenres: ["Drama"] })), true, "facet: single genre matches");
eq(matchesFacetFilters(drama2021, "none", facetState({ selectedGenres: ["Drama", "Crime"] })), true, "facet: all selected genres must be present");
eq(matchesFacetFilters(drama2021, "none", facetState({ selectedGenres: ["Drama", "Sci-Fi"] })), false, "facet: missing a selected genre rejects");
eq(matchesFacetFilters(drama2021, "genre", facetState({ selectedGenres: ["Sci-Fi"] })), true, "facet: exclude genre ignores genres");
eq(matchesFacetFilters(drama2021, "none", facetState({ selectedYear: "2021" })), true, "facet: exact year matches");
eq(matchesFacetFilters(drama2021, "none", facetState({ selectedYear: "2022" })), false, "facet: different year rejects");
eq(matchesFacetFilters(drama2021, "none", facetState({ selectedYear: "2020s" })), true, "facet: decade includes year");
eq(matchesFacetFilters(torrent({ year: 2019 }), "none", facetState({ selectedYear: "2020s" })), false, "facet: decade excludes earlier year");
eq(matchesFacetFilters(torrent({ year: 2029 }), "none", facetState({ selectedYear: "2020s" })), true, "facet: decade includes last year");
eq(matchesFacetFilters(torrent({ year: 2030 }), "none", facetState({ selectedYear: "2020s" })), false, "facet: decade excludes next decade");
eq(matchesFacetFilters(torrent({ year: null }), "none", facetState({ selectedYear: "2020s" })), false, "facet: decade excludes null year");
eq(matchesFacetFilters(torrent({ year: null }), "none", facetState({ selectedYear: "2020" })), false, "facet: exact year excludes null year");
eq(matchesFacetFilters(drama2021, "none", facetState({ searchText: "alpha" })), true, "facet: search matches title");
eq(matchesFacetFilters(drama2021, "none", facetState({ searchText: "zzz" })), false, "facet: search rejects non-match");
eq(matchesFacetFilters(drama2021, "none", facetState({ searchText: "   " })), true, "facet: whitespace search is inactive");
const namedOnly = torrent({ title: "", name: "Fallback Name" });
eq(matchesFacetFilters(namedOnly, "none", facetState({ searchText: "fallback" })), true, "facet: search falls back to torrent name");
eq(torrentFuzzyFields({ ...namedOnly, title: "Set Title" }), { title: "Set Title", altTitles: ["Fallback Name"] }, "facet: fuzzy fields add alt title when different");
eq(torrentFuzzyFields({ ...namedOnly, title: "Fallback Name" }), { title: "Fallback Name", altTitles: [] }, "facet: fuzzy fields omit identical alt title");
eq(torrentFuzzyFields(namedOnly), { title: "Fallback Name", altTitles: [] }, "facet: fuzzy fields use name when title empty");

// ----- statusCounts / genreOptions / availableYears ------------------------
const list = [
  torrent({ hash: "a", title: "The Matrix", year: 1999, genres: ["Action", "Sci-Fi"], progress: 0.4, state: "downloading", is_media: true, media_type: "movie" }),
  torrent({ hash: "b", title: "The Matrix Reloaded", year: 2003, genres: ["Action", "Sci-Fi"], progress: 0.6, state: "pausedDL", is_media: true, media_type: "movie" }),
  torrent({ hash: "c", title: "The Matrix Revolutions", year: 2003, genres: ["Action"], progress: 0, state: "pausedDL", is_media: true, media_type: "movie" }),
  torrent({ hash: "d", title: "Some Show", year: 2021, genres: ["Drama"], progress: 1, state: "uploading", is_media: true, media_type: "tv" }),
  torrent({ hash: "e", title: "Some Game", year: 2020, genres: ["Action", "Indie"], progress: 1, state: "pausedUP", is_media: false, media_type: "game" }),
  torrent({ hash: "f", title: "Other Thing", year: null, genres: [], progress: 0.2, state: "error", is_media: false, media_type: "other" }),
];
const hashes = (items) => items.map((t) => t.hash);

const countsAll = statusCounts(list, facetState());
eq(countsAll, { all: 6, downloading: 1, paused: 1, queued: 1, completed: 2 }, "counts: all types");
const countsMovie = statusCounts(list, facetState({ mediaTypeFilter: "movie" }));
eq(countsMovie, { all: 3, downloading: 1, paused: 1, queued: 1, completed: 0 }, "counts: type filter narrows pool");
const countsStatusFiltered = statusCounts(list, facetState({ stateFilter: "completed" }));
eq(countsStatusFiltered, countsAll, "counts: status filter excluded from pool so all statuses stay visible");
const countsGenre = statusCounts(list, facetState({ selectedGenres: ["Action"], stateFilter: "completed" }));
eq(countsGenre, { all: 4, downloading: 1, paused: 1, queued: 1, completed: 1 }, "counts: genre applies, status excluded from pool");

const genres = genreOptions(list, facetState());
eq(genres, [
  { name: "Action", count: 4 },
  { name: "Sci-Fi", count: 2 },
  { name: "Drama", count: 1 },
  { name: "Indie", count: 1 },
], "genres: count desc then name asc");
const genresSelected = genreOptions(list, facetState({ selectedGenres: ["Drama"] }));
eq(genresSelected, genres, "genres: selected genre excluded from pool");
const genresMovie = genreOptions(list, facetState({ mediaTypeFilter: "movie" }));
eq(genresMovie, [
  { name: "Action", count: 3 },
  { name: "Sci-Fi", count: 2 },
], "genres: other filters still apply");

eq(availableYears(list, facetState()), [2021, 2020, 2003, 1999], "years: unique desc, null dropped");
eq(availableYears([...list, torrent({ year: 0 })], facetState()), [2021, 2020, 2003, 1999], "years: zero dropped");
eq(availableYears(list, facetState({ selectedYear: "2003" })), [2003], "years: selected year filters pool");
eq(availableYears(list, facetState({ mediaTypeFilter: "tv" })), [2021], "years: type filter applies");
eq(availableYears(list, facetState({ searchText: "matrix" })), [2003, 1999], "years: search filters pool");

// ----- filtering + hasActiveFilters ----------------------------------------
eq(hashes(filterDownloads(list, facetState())), ["a", "b", "c", "d", "e", "f"], "filter: all returns everything in order");
eq(hashes(filterDownloads(list, facetState({ mediaTypeFilter: "movie" }))), ["a", "b", "c"], "filter: type");
eq(hashes(filterDownloads(list, facetState({ stateFilter: "paused" }))), ["b"], "filter: status paused");
eq(hashes(filterDownloads(list, facetState({ selectedGenres: ["Action", "Sci-Fi"] }))), ["a", "b"], "filter: genre AND");
eq(hashes(filterDownloads(list, facetState({ selectedYear: "2020s" }))), ["d", "e"], "filter: decade");
eq(hashes(filterDownloads(list, facetState({ searchText: "revolutions" }))), ["c"], "filter: search");
eq(hasActiveFilters(facetState()), false, "active: defaults inactive");
eq(hasActiveFilters(facetState({ searchText: "   " })), false, "active: whitespace search inactive");
eq(hasActiveFilters(facetState({ stateFilter: "completed" })), true, "active: state filter");
eq(hasActiveFilters(facetState({ mediaTypeFilter: "tv" })), true, "active: type filter");
eq(hasActiveFilters(facetState({ selectedGenres: ["Drama"] })), true, "active: genres");
eq(hasActiveFilters(facetState({ selectedYear: "1999" })), true, "active: year");
eq(hasActiveFilters(facetState({ searchText: "x" })), true, "active: search");

// ----- ordering helpers ----------------------------------------------------
const downloading = torrent({ progress: 0.3, state: "downloading" });
const pausedMid = torrent({ progress: 0.3, state: "pausedDL" });
const queued = torrent({ progress: 0, state: "pausedDL" });
const completed = torrent({ progress: 1, state: "uploading" });
const errored = torrent({ progress: 0.3, state: "error" });
eq([downloading, pausedMid, queued, completed, errored].map(statusOrder), [0, 1, 2, 3, 4], "statusOrder ranks states");
eq([movie, show, game, program].map(typeOrder), [0, 1, 2, 3], "typeOrder ranks movie, tv, game, other");

// ----- sorting -------------------------------------------------------------
const added = [
  torrent({ hash: "old", title: "Old", added_on: 10, size: 10, progress: 0.9, dlspeed: 50, eta: 300, num_seeds: 1, num_leechs: 9, year: 2000 }),
  torrent({ hash: "mid", title: "Mid", added_on: 20, size: 30, progress: 0.1, dlspeed: 10, eta: 100, num_seeds: 9, num_leechs: 1, year: 2010 }),
  torrent({ hash: "new", title: "New", added_on: 30, size: 20, progress: 0.5, dlspeed: 90, eta: 200, num_seeds: 5, num_leechs: 5, year: 2020 }),
];
const sortState = (over = {}) => ({ sortBy: "added_desc", tableSort: null, viewMode: "grid", ...over });
const sortedHashes = (over = {}) => hashes(sortDownloads(added, "", sortState(over)));

eq(sortedHashes(), ["new", "mid", "old"], "sort: added_desc default");
eq(sortedHashes({ sortBy: "title_asc" }), ["mid", "new", "old"], "sort: title_asc");
eq(sortedHashes({ sortBy: "size_desc" }), ["mid", "new", "old"], "sort: size_desc");
eq(sortedHashes({ sortBy: "progress_desc" }), ["old", "new", "mid"], "sort: progress_desc");
eq(sortedHashes({ sortBy: "type" }), ["mid", "new", "old"], "sort: type tie breaks title asc");

// status sort: downloading (0), paused (1), queued (2), completed (3), other (4)
const byStatus = [
  torrent({ hash: "complete", state: "uploading", progress: 1, added_on: 5 }),
  torrent({ hash: "error", state: "error", progress: 0.5, added_on: 6 }),
  torrent({ hash: "queued", state: "pausedDL", progress: 0, added_on: 7 }),
  torrent({ hash: "paused", state: "pausedDL", progress: 0.5, added_on: 8 }),
  torrent({ hash: "downloadingOld", state: "downloading", progress: 0.5, added_on: 1 }),
  torrent({ hash: "downloadingNew", state: "downloading", progress: 0.5, added_on: 2 }),
];
eq(hashes(sortDownloads(byStatus, "", sortState({ sortBy: "status" }))),
  ["downloadingNew", "downloadingOld", "paused", "queued", "complete", "error"],
  "sort: status order with added_on tie-break desc and unknown last");

// type sort with same-type title tie
const byType = [
  torrent({ hash: "other", is_media: false, media_type: "other", title: "A" }),
  torrent({ hash: "game", is_media: false, media_type: "game", title: "Z" }),
  torrent({ hash: "tvB", is_media: true, media_type: "tv", title: "B" }),
  torrent({ hash: "tvA", is_media: true, media_type: "tv", title: "A" }),
  torrent({ hash: "movie", is_media: true, media_type: "movie", title: "M" }),
];
eq(hashes(sortDownloads(byType, "", sortState({ sortBy: "type" }))), ["movie", "tvA", "tvB", "game", "other"], "sort: type groups with title tie-break");

// table sort only applies in table view
eq(sortedHashes({ viewMode: "grid", tableSort: { col: "size", dir: "asc" } }), ["new", "mid", "old"], "sort: tableSort ignored in grid view");
eq(sortedHashes({ viewMode: "table", tableSort: { col: "size", dir: "asc" } }), ["old", "new", "mid"], "sort: size asc in table view");
eq(sortedHashes({ viewMode: "table", tableSort: { col: "size", dir: "desc" } }), ["mid", "new", "old"], "sort: size desc in table view");
eq(sortedHashes({ viewMode: "table", tableSort: { col: "title", dir: "desc" } }), ["old", "new", "mid"], "sort: title desc");
eq(sortedHashes({ viewMode: "table", tableSort: { col: "progress", dir: "asc" } }), ["mid", "new", "old"], "sort: progress asc");
eq(sortedHashes({ viewMode: "table", tableSort: { col: "speed", dir: "desc" } }), ["new", "old", "mid"], "sort: speed desc");
eq(sortedHashes({ viewMode: "table", tableSort: { col: "seeds", dir: "asc" } }), ["old", "new", "mid"], "sort: seeds asc");
eq(sortedHashes({ viewMode: "table", tableSort: { col: "peers", dir: "desc" } }), ["old", "new", "mid"], "sort: peers desc");

// eta clamp: values outside [0, 8_640_000) sort as MAX_SAFE_INTEGER
const etas = [
  torrent({ hash: "neg", eta: -1, added_on: 1 }),
  torrent({ hash: "valid", eta: 500, added_on: 2 }),
  torrent({ hash: "sentinel", eta: 8_640_000, added_on: 3 }),
  torrent({ hash: "zero", eta: 0, added_on: 4 }),
];
eq(hashes(sortDownloads(etas, "", sortState({ viewMode: "table", tableSort: { col: "eta", dir: "asc" } }))),
  ["zero", "valid", "neg", "sentinel"],
  "sort: eta asc clamps invalid to sentinel (stable for ties)");
eq(hashes(sortDownloads(etas, "", sortState({ viewMode: "table", tableSort: { col: "eta", dir: "desc" } }))),
  ["neg", "sentinel", "valid", "zero"],
  "sort: eta desc puts clamped values last (stable for ties)");

// title table sort falls back to name when title empty, and desc tie uses title/name
const names = [
  torrent({ hash: "z", title: "", name: "alpha", added_on: 1 }),
  torrent({ hash: "a", title: "Beta", name: "beta-file", added_on: 2 }),
];
eq(hashes(sortDownloads(names, "", sortState({ viewMode: "table", tableSort: { col: "title", dir: "asc" } }))),
  ["z", "a"], "sort: table title uses name fallback");
// type table sort tie uses title || name
const typeNames = [
  torrent({ hash: "p", is_media: false, media_type: "program", title: "Zed", name: "x" }),
  torrent({ hash: "q", is_media: false, media_type: "program", title: "", name: "Alpha" }),
];
eq(hashes(sortDownloads(typeNames, "", sortState({ viewMode: "table", tableSort: { col: "type", dir: "asc" } }))),
  ["q", "p"], "sort: table type tie uses title || name");
// status table sort tie uses added_on desc
const statusTies = [
  torrent({ hash: "s1", state: "pausedDL", progress: 0.5, added_on: 1 }),
  torrent({ hash: "s2", state: "pausedDL", progress: 0.5, added_on: 2 }),
];
eq(hashes(sortDownloads(statusTies, "", sortState({ viewMode: "table", tableSort: { col: "status", dir: "asc" } }))),
  ["s2", "s1"], "sort: table status tie uses added_on desc");

// ----- relevance rerank ----------------------------------------------------
const searchRows = [
  torrent({ hash: "reloaded", title: "The Matrix Reloaded", added_on: 30 }),
  torrent({ hash: "matrix", title: "The Matrix", added_on: 10 }),
  torrent({ hash: "other", title: "Unrelated", added_on: 40 }),
];
// filter first: unrelated dropped; exact title outranks prefix
const filteredSearch = filterDownloads(searchRows, facetState({ searchText: "matrix" }));
eq(hashes(sortDownloads(searchRows, "", sortState())), ["other", "reloaded", "matrix"], "sanity: base order without search");
eq(hashes(filteredSearch), ["reloaded", "matrix"], "search: filter drops non-matches");
eq(hashes(sortDownloads(filteredSearch, "matrix", sortState())), ["matrix", "reloaded"], "search: relevance wins over added_desc");
eq(hashes(sortDownloads(filteredSearch, "", sortState())), ["reloaded", "matrix"], "search: empty query keeps base sort");
eq(hashes(sortDownloads(filteredSearch, "  ", sortState())), ["reloaded", "matrix"], "search: whitespace query keeps base sort");
// search keeps sort as tie-break: typo-free query matching both equally? use query matching two equal titles
const tieSearch = [
  torrent({ hash: "tieNew", title: "Same Title", added_on: 20 }),
  torrent({ hash: "tieOld", title: "Same Title", added_on: 10 }),
];
eq(hashes(sortDownloads(tieSearch, "same", sortState({ sortBy: "added_desc" }))), ["tieNew", "tieOld"], "search: equal scores keep added_desc order");
eq(hashes(sortDownloads(tieSearch, "same", sortState({ sortBy: "title_asc" }))), ["tieNew", "tieOld"], "search: equal scores keep stable base order");

// ----- selectDownloads integration -----------------------------------------
const selection = selectDownloads(
  list,
  facetState({ mediaTypeFilter: "movie", selectedYear: "1990s" }),
  sortState({ sortBy: "title_asc" }),
);
eq(selection.filteredTorrents.map((t) => t.hash), ["a"], "select: filtered rows");
eq(selection.sortedTorrents.map((t) => t.hash), ["a"], "select: sorted rows");
eq(selection.statusCounts, { all: 1, downloading: 1, paused: 0, queued: 0, completed: 0 }, "select: status counts use same facets");
eq(selection.genreOptions, [{ name: "Action", count: 1 }, { name: "Sci-Fi", count: 1 }], "select: genre options use same facets");
eq(selection.availableYears, [1999], "select: available years use same facets");
eq(selection.hasActiveFilters, true, "select: active flag");
const emptySelection = selectDownloads([], facetState(), sortState());
eq(emptySelection.statusCounts, { all: 0, downloading: 0, paused: 0, queued: 0, completed: 0 }, "select: empty counts");
eq(emptySelection.sortedTorrents, [], "select: empty sorted rows");
eq(emptySelection.hasActiveFilters, false, "select: default active flag false");

// ----- pagination ----------------------------------------------------------
eq(DOWNLOADS_PAGE_SIZE, 36, "page: default page size");
const many = Array.from({ length: 80 }, (_, i) => torrent({ hash: `p${i}` }));
const p1 = paginateDownloads(many, 1);
eq(p1.totalPages, 3, "page: 80 items -> 3 pages");
eq(p1.safePage, 1, "page: first page");
eq(p1.items.length, 36, "page: first window size");
eq([p1.items[0].hash, p1.items[35].hash], ["p0", "p35"], "page: first window slice");
const p2 = paginateDownloads(many, 2);
eq([p2.safePage, p2.items.length, p2.items[0].hash, p2.items[35].hash], [2, 36, "p36", "p71"], "page: second window slice");
const p3 = paginateDownloads(many, 3);
eq([p3.safePage, p3.items.length, p3.items[0].hash], [3, 8, "p72"], "page: last partial window");
const pBeyond = paginateDownloads(many, 9);
eq([pBeyond.safePage, pBeyond.items.length, pBeyond.items[0].hash], [3, 8, "p72"], "page: past-the-end clamps to last page");
const emptyPage = paginateDownloads([], 4);
eq([emptyPage.totalPages, emptyPage.safePage, emptyPage.items.length], [1, 1, 0], "page: empty list still has one safe page");
const exact = paginateDownloads(many.slice(0, 36), 2);
eq([exact.totalPages, exact.safePage, exact.items.length], [1, 1, 36], "page: exact boundary stays one page");
const custom = paginateDownloads(many, 2, 10);
eq([custom.totalPages, custom.safePage, custom.items[0].hash, custom.items.length], [8, 2, "p10", 10], "page: custom page size");
const pageZero = paginateDownloads(many, 0);
eq(pageZero.safePage, 0, "page: lower bound behaviour preserved (no lower clamp)");

console.log(`check:downloads - ${passed} assertions passed`);
