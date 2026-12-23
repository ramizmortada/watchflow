// Download-options pure rules check (no test runner needed).
// Usage: npm run check:download-options
import {
  DEFAULT_DOWNLOAD_OPTION_PREFS,
  DOWNLOAD_OPTIONS_PREFS_KEY,
  DOWNLOAD_SORT_OPTIONS,
  availableProvidersFor,
  episodeTorrentCountsFor,
  filterAndSortTorrentOptions,
  filterBySeasonEpisode,
  hasActiveTorrentFiltersFor,
  hasSeasonPacksFor,
  loadDownloadOptionPrefs,
  maxTmdbSeasonOf,
  mergeTorrentOptions,
  optionDedupKey,
  parseDownloadOptionPrefs,
  parseSizeToBytes,
  providerCountsFor,
  qualityCountsFor,
  qualityRank,
  qualitySelectOptionsFor,
  saveDownloadOptionPrefs,
  seasonTorrentCountsFor,
  selectedFileSubset,
  shouldFetchTorrentOptions,
  shouldMarkTitleAvailable,
  torrentEpisodesFor,
  torrentSeasonsFor,
} from "../src/components/media-detail/downloadOptionsRules.ts";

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

function opt(over = {}) {
  return {
    source: "torznab",
    title: "T",
    magnet: "",
    hash: "",
    torrent_url: null,
    direct_url: null,
    seeds: 10,
    peers: 1,
    size: "1.00 GB",
    quality: "1080p",
    torrent_type: "movie",
    season: null,
    episode: null,
    ...over,
  };
}

// ----- prefs ---------------------------------------------------------------
eq(DOWNLOAD_OPTIONS_PREFS_KEY, "watchflow_download_options_prefs", "prefs key");
eq(
  DOWNLOAD_SORT_OPTIONS.map((o) => o.value),
  ["seeds_desc", "seeds_asc", "size_desc", "size_asc", "quality_desc", "quality_asc"],
  "sort options order",
);
eq(DOWNLOAD_SORT_OPTIONS[0].label, "Most Seeds", "sort option label");
eq(DEFAULT_DOWNLOAD_OPTION_PREFS, { provider: "all", quality: "all", sortBy: "seeds_desc" }, "default prefs");
eq(parseDownloadOptionPrefs(null), DEFAULT_DOWNLOAD_OPTION_PREFS, "parse null -> defaults");
eq(parseDownloadOptionPrefs(""), DEFAULT_DOWNLOAD_OPTION_PREFS, "parse empty -> defaults");
eq(parseDownloadOptionPrefs("{not json"), DEFAULT_DOWNLOAD_OPTION_PREFS, "parse invalid JSON -> defaults");
eq(
  parseDownloadOptionPrefs(JSON.stringify({ provider: "torznab", quality: "1080p", sortBy: "size_asc" })),
  { provider: "torznab", quality: "1080p", sortBy: "size_asc" },
  "parse valid prefs",
);
eq(
  parseDownloadOptionPrefs(JSON.stringify({ provider: "", quality: "", sortBy: "bogus" })),
  DEFAULT_DOWNLOAD_OPTION_PREFS,
  "parse blank/invalid fields -> defaults",
);
eq(
  parseDownloadOptionPrefs(JSON.stringify({ provider: 5, quality: null, sortBy: "quality_desc" })),
  { provider: "all", quality: "all", sortBy: "quality_desc" },
  "parse non-string provider/quality -> defaults, valid sort kept",
);
eq(loadDownloadOptionPrefs(), DEFAULT_DOWNLOAD_OPTION_PREFS, "load without localStorage -> defaults");
let saveThrew = false;
try {
  saveDownloadOptionPrefs({ provider: "torznab", quality: "720p", sortBy: "seeds_asc" });
} catch {
  saveThrew = true;
}
eq(saveThrew, false, "save without localStorage does not throw");

// ----- size + quality parsing ---------------------------------------------
eq(parseSizeToBytes("512 B"), 512, "size bytes");
eq(parseSizeToBytes("512 KB"), 512 * 1024, "size KB");
eq(parseSizeToBytes("2.00 GB"), 2 * 1024 ** 3, "size GB");
eq(parseSizeToBytes("1 TB"), 1024 ** 4, "size TB");
eq(parseSizeToBytes("345.2 MB"), 345.2 * 1024 ** 2, "size MB fraction");
eq(parseSizeToBytes("1,5 GB"), 1.5 * 1024 ** 3, "size comma decimal");
eq(parseSizeToBytes("100"), 100, "size no unit");
eq(parseSizeToBytes(" 4 MB "), 4 * 1024 ** 2, "size trims whitespace");
eq(parseSizeToBytes("abc"), 0, "size invalid -> 0");
eq(parseSizeToBytes("2 XB"), 0, "size unknown unit -> 0");
eq(parseSizeToBytes(null), 0, "size null -> 0");
eq(parseSizeToBytes(undefined), 0, "size undefined -> 0");

eq(qualityRank("2160p"), 2160, "rank 2160p");
eq(qualityRank("4K HDR"), 2160, "rank 4k");
eq(qualityRank("1080p"), 1080, "rank 1080p");
eq(qualityRank(" 720P "), 720, "rank 720p trims/lowercases");
eq(qualityRank("1440p"), 1440, "rank other numeric");
eq(qualityRank("HDCAM"), 1, "rank cam");
eq(qualityRank("TS"), 1, "rank ts");
eq(qualityRank("unknown"), 0, "rank unknown");
eq(qualityRank(""), 0, "rank empty");
eq(qualityRank(null), 0, "rank null");

// ----- shouldFetchTorrentOptions -------------------------------------------
const fetchBase = {
  activeSectionTab: "episodes",
  filesCount: 0,
  isInLibrary: true,
  mediaType: "movie",
  showDownloadOptions: false,
};
eq(shouldFetchTorrentOptions({ ...fetchBase, isInLibrary: false }), true, "fetch: not in library");
eq(shouldFetchTorrentOptions({ ...fetchBase, showDownloadOptions: true }), true, "fetch: show flag");
eq(shouldFetchTorrentOptions({ ...fetchBase, activeSectionTab: "downloads" }), true, "fetch: downloads tab");
eq(shouldFetchTorrentOptions({ ...fetchBase, activeSectionTab: "episodes", mediaType: "movie", filesCount: 0 }), true, "fetch: movie episodes no files");
eq(shouldFetchTorrentOptions({ ...fetchBase, activeSectionTab: "episodes", mediaType: "tv", filesCount: 0 }), false, "fetch: tv episodes no files");
eq(shouldFetchTorrentOptions({ ...fetchBase, activeSectionTab: "episodes", mediaType: "movie", filesCount: 2 }), false, "fetch: movie with files");
eq(shouldFetchTorrentOptions({ ...fetchBase, activeSectionTab: "subtitles" }), false, "fetch: other tab in library");
eq(shouldFetchTorrentOptions({ ...fetchBase, activeSectionTab: "subtitles", showDownloadOptions: true }), true, "fetch: other tab with show flag");

// ----- dedupe key + merge --------------------------------------------------
eq(optionDedupKey(opt({ hash: "H1", magnet: "m", title: "A" })), "H1", "dedupe: hash first");
eq(optionDedupKey(opt({ magnet: "m", torrent_url: "u", title: "A" })), "m", "dedupe: magnet second");
eq(optionDedupKey(opt({ torrent_url: "u", title: "A" })), "u", "dedupe: torrent_url third");
eq(optionDedupKey(opt({ title: "Title" })), "Title", "dedupe: title fallback");
eq(
  optionDedupKey(opt({ direct_url: "https://mirror-a.example/Files/Movie.720p.mkv?token=abc", quality: " 720P ", size: "1.00 GB" })),
  optionDedupKey(opt({ direct_url: "https://mirror-b.example/Files/Movie.720p.mkv?other=1", quality: "720p", size: "1.00 GB" })),
  "dedupe: direct mirror links collapse by host-independent path",
);
eq(
  optionDedupKey(opt({ direct_url: "https://a.example/file.mkv", quality: "720p" })) ===
    optionDedupKey(opt({ direct_url: "https://a.example/file.mkv", quality: "1080p" })),
  false,
  "dedupe: direct links differ by quality",
);
eq(
  optionDedupKey(opt({ direct_url: "not a url", quality: "720p", size: "1 GB" })),
  "direct|torznab|720p|1 gb|not a url",
  "dedupe: malformed direct url keeps raw lowercased path",
);
eq(
  optionDedupKey(opt({ direct_url: "https://a.example/x.mkv" })) === optionDedupKey(opt({ hash: "x" })),
  false,
  "dedupe: direct key differs from hash key",
);

const baseA = opt({ title: "A", hash: "A", seeds: 5, size: "1.00 GB" });
const baseB = opt({ title: "B", hash: "B", seeds: 20, size: "2.00 GB" });
const dupA = opt({ title: "A mirror", direct_url: null, hash: "A", seeds: 99 });
const targetC = opt({ title: "C", hash: "C", seeds: 10, size: "500 MB" });
const merged = mergeTorrentOptions([baseA, baseB], [dupA, targetC]);
eq(merged.map((o) => o.title), ["B", "C", "A"], "merge: dedupes and orders by seeds desc");
eq([baseA, baseB].map((o) => o.title), ["A", "B"], "merge: does not mutate base order");
const directBase = opt({ direct_url: "https://a.example/x/One.mkv?sig=1", quality: "720p", size: "1.00 GB", title: "One" });
const directTarget = opt({ direct_url: "https://b.example/x/One.mkv?sig=2", quality: "720p", size: "1.00 GB", title: "One mirror" });
eq(mergeTorrentOptions([directBase], [directTarget]).map((o) => o.title), ["One"], "merge: direct mirrors collapse");

// ----- mark-available predicate -------------------------------------------
eq(shouldMarkTitleAvailable({ optionsCount: 0, submittedTorrentQuery: "", tmdbId: 1 }), false, "mark: no options");
eq(shouldMarkTitleAvailable({ optionsCount: 2, submittedTorrentQuery: "", tmdbId: null }), false, "mark: no tmdbId");
eq(shouldMarkTitleAvailable({ optionsCount: 2, submittedTorrentQuery: "custom", tmdbId: 1 }), false, "mark: custom query");
eq(shouldMarkTitleAvailable({ optionsCount: 2, submittedTorrentQuery: "  ", tmdbId: 1 }), true, "mark: whitespace query counts as none");
eq(shouldMarkTitleAvailable({ optionsCount: 1, submittedTorrentQuery: "", tmdbId: 1 }), true, "mark: found options");

// ----- season/episode derivation ------------------------------------------
eq(maxTmdbSeasonOf([]), null, "max season: empty");
eq(maxTmdbSeasonOf([{ season_number: 0 }, { season_number: 2 }, { season_number: 3 }]), 3, "max season: ignores specials");

const seasonOpts = [
  opt({ season: 1, episode: 1 }),
  opt({ season: 2, episode: 1 }),
  opt({ season: 2, episode: 2, source: "stremio" }),
  opt({ season: 3, episode: 1 }),
  opt({ season: 5, episode: 1 }),
  opt({ season: 0, episode: 1 }),
  opt({ season: null, episode: null }),
];
eq(torrentSeasonsFor(seasonOpts, [1], "movie", 2), [], "seasons: movie empty");
eq(torrentSeasonsFor(seasonOpts, [1], "tv", 2), [1, 2], "seasons: tv union capped by tmdb max");
eq(torrentSeasonsFor(seasonOpts, [1], "tv", null), [1, 2, 3, 5], "seasons: no max includes all positive");

const tmdbEpisodes = [{ episode_number: 1 }, { episode_number: 2 }];
eq(
  torrentEpisodesFor(seasonOpts, {
    currentSeason: 2,
    mediaType: "movie",
    selectedProvider: "all",
    tmdbEpisodes,
    torrentSeasonFilter: "2",
  }),
  [],
  "episodes: movie empty",
);
eq(
  torrentEpisodesFor(seasonOpts, {
    currentSeason: 2,
    mediaType: "tv",
    selectedProvider: "all",
    tmdbEpisodes,
    torrentSeasonFilter: "2",
  }),
  [1, 2],
  "episodes: season 2 includes tmdb + option episodes",
);
eq(
  torrentEpisodesFor(seasonOpts, {
    currentSeason: 2,
    mediaType: "tv",
    selectedProvider: "torznab",
    tmdbEpisodes,
    torrentSeasonFilter: "2",
  }),
  [1, 2],
  "episodes: provider filter excludes stremio option (tmdb episodes still added)",
);
eq(
  torrentEpisodesFor(seasonOpts, {
    currentSeason: 2,
    mediaType: "tv",
    selectedProvider: "all",
    tmdbEpisodes,
    torrentSeasonFilter: "all",
  }),
  [1, 2],
  "episodes: all seasons skips tmdb list, uses options",
);
eq(
  torrentEpisodesFor(seasonOpts, {
    currentSeason: 1,
    mediaType: "tv",
    selectedProvider: "all",
    tmdbEpisodes,
    torrentSeasonFilter: "2",
  }),
  [1, 2],
  "episodes: filter season != currentSeason skips tmdb list",
);

eq(hasSeasonPacksFor(seasonOpts, { mediaType: "movie", selectedProvider: "all", torrentSeasonFilter: "all" }), false, "packs: movie false");
eq(hasSeasonPacksFor(seasonOpts, { mediaType: "tv", selectedProvider: "all", torrentSeasonFilter: "all" }), false, "packs: none in fixture");
eq(
  hasSeasonPacksFor([...seasonOpts, opt({ season: 2, episode: null, source: "stremio" })], {
    mediaType: "tv",
    selectedProvider: "all",
    torrentSeasonFilter: "all",
  }),
  true,
  "packs: tv pack found",
);
eq(
  hasSeasonPacksFor([...seasonOpts, opt({ season: 2, episode: null, source: "stremio" })], {
    mediaType: "tv",
    selectedProvider: "torznab",
    torrentSeasonFilter: "all",
  }),
  false,
  "packs: provider filter",
);
eq(
  hasSeasonPacksFor([...seasonOpts, opt({ season: 2, episode: null, source: "stremio" })], {
    mediaType: "tv",
    selectedProvider: "all",
    torrentSeasonFilter: "1",
  }),
  false,
  "packs: season filter",
);

eq(Array.from(seasonTorrentCountsFor(seasonOpts).entries()), [[1, 1], [2, 2], [3, 1], [5, 1], [0, 1]], "season counts");
eq(Array.from(episodeTorrentCountsFor(seasonOpts, "all").entries()), [[1, 5], [2, 1]], "episode counts all seasons");
eq(Array.from(episodeTorrentCountsFor(seasonOpts, "2").entries()), [[1, 1], [2, 1]], "episode counts filtered season");

// ----- filter/count/sort ---------------------------------------------------
eq(filterBySeasonEpisode(seasonOpts, "all", "all").length, seasonOpts.length, "filter: all returns all");
eq(
  filterBySeasonEpisode(seasonOpts, "2", "all").map((o) => [o.source, o.episode]),
  [["torznab", 1], ["stremio", 2]],
  "filter: season only",
);
eq(
  filterBySeasonEpisode(seasonOpts, "2", "2").map((o) => [o.source, o.episode]),
  [["stremio", 2]],
  "filter: season + episode",
);
eq(
  filterBySeasonEpisode([...seasonOpts, opt({ season: 2, episode: null })], "2", "pack").map((o) => o.episode),
  [null],
  "filter: pack",
);

const countFixture = [
  opt({ source: "torznab" }),
  opt({ source: "torznab" }),
  opt({ source: "stremio:a" }),
  opt({ source: "qbt" }),
];
eq(providerCountsFor(countFixture), { all: 4, torznab: 2, "stremio:a": 1, qbt: 1 }, "provider counts");
eq(availableProvidersFor({ all: 4, torznab: 2, stremio: 1, qbt: 1 }, "all"), ["torznab", "qbt", "stremio"], "available providers ordered by count then name");
eq(availableProvidersFor({ all: 0 }, "torznab"), ["torznab"], "available providers keeps selected provider");
eq(availableProvidersFor({ all: 1, torznab: 1 }, "all"), ["torznab"], "available providers excludes 'all' key");

const qualityFixture = [
  opt({ quality: " 1080p " }),
  opt({ quality: "720p" }),
  opt({ quality: "720p" }),
  opt({ quality: "4k" }),
  opt({ quality: "weird" }),
  opt({ quality: "weird" }),
  opt({ quality: "   " }),
  opt({ quality: null }),
];
const counts = qualityCountsFor(qualityFixture);
eq(counts, [["4k", 1], ["1080p", 1], ["720p", 2], ["weird", 2]], "quality counts order");
eq(qualitySelectOptionsFor(counts, "all"), [
  { value: "4k", count: 1 },
  { value: "1080p", count: 1 },
  { value: "720p", count: 2 },
  { value: "weird", count: 2 },
], "quality select options");
eq(
  qualitySelectOptionsFor(counts, "2160p"),
  [
    { value: "4k", count: 1 },
    { value: "1080p", count: 1 },
    { value: "720p", count: 2 },
    { value: "weird", count: 2 },
    { value: "2160p", count: 0 },
  ],
  "quality select options appends missing selected quality",
);
eq(qualitySelectOptionsFor(counts, "1080P").length, 4, "quality select options case-insensitive match");

const A = opt({ hash: "A", title: "A", source: "torznab", quality: "1080p", seeds: 5, size: "1.00 GB" });
const B = opt({ hash: "B", title: "B", source: "stremio", quality: "720p", seeds: 20, size: "500 MB" });
const C = opt({ hash: "C", title: "C", source: "torznab", quality: "1080p", seeds: 5, size: "2.00 GB" });
const D = opt({ hash: "D", title: "D", source: "torznab", quality: "2160p", seeds: 1, size: "1.00 GB" });
const all4 = [A, B, C, D];
const titles = (list) => list.map((o) => o.title);
const sortBy = (sortByValue, over = {}) =>
  titles(filterAndSortTorrentOptions(all4, { selectedProvider: "all", selectedQuality: "all", sortBy: sortByValue, ...over }));
eq(sortBy("seeds_desc"), ["B", "A", "C", "D"], "sort: seeds desc");
eq(sortBy("seeds_asc"), ["D", "A", "C", "B"], "sort: seeds asc");
eq(sortBy("size_desc"), ["C", "A", "D", "B"], "sort: size desc");
eq(sortBy("size_asc"), ["B", "A", "D", "C"], "sort: size asc");
eq(sortBy("quality_desc"), ["D", "C", "A", "B"], "sort: quality desc");
eq(sortBy("quality_asc"), ["B", "A", "C", "D"], "sort: quality asc");
eq(sortBy("seeds_desc", { selectedProvider: "torznab" }), ["A", "C", "D"], "filter: provider");
eq(sortBy("seeds_desc", { selectedQuality: "1080P" }), ["A", "C"], "filter: quality case-insensitive");
eq(sortBy("seeds_desc", { selectedProvider: "stremio", selectedQuality: "720p" }), ["B"], "filter: provider + quality");
eq(sortBy("seeds_desc", { selectedProvider: "missing" }), [], "filter: no matching provider");

eq(hasActiveTorrentFiltersFor({ selectedProvider: "all", selectedQuality: "all", torrentSeasonFilter: "all", torrentEpisodeFilter: "all" }), false, "active filters: none");
eq(hasActiveTorrentFiltersFor({ selectedProvider: "torznab", selectedQuality: "all", torrentSeasonFilter: "all", torrentEpisodeFilter: "all" }), true, "active filters: provider");
eq(hasActiveTorrentFiltersFor({ selectedProvider: "all", selectedQuality: "720p", torrentSeasonFilter: "all", torrentEpisodeFilter: "all" }), true, "active filters: quality");
eq(hasActiveTorrentFiltersFor({ selectedProvider: "all", selectedQuality: "all", torrentSeasonFilter: "2", torrentEpisodeFilter: "all" }), true, "active filters: season");
eq(hasActiveTorrentFiltersFor({ selectedProvider: "all", selectedQuality: "all", torrentSeasonFilter: "all", torrentEpisodeFilter: "pack" }), true, "active filters: episode");

// ----- add-download file subset -------------------------------------------
eq(selectedFileSubset(null, [1]), undefined, "subset: no preview");
eq(selectedFileSubset(undefined, [1]), undefined, "subset: undefined preview");
eq(selectedFileSubset(3, null), undefined, "subset: no selection");
eq(selectedFileSubset(3, []), undefined, "subset: empty selection");
eq(selectedFileSubset(3, [0, 1, 2]), undefined, "subset: all files selected");
eq(selectedFileSubset(3, [1]), [1], "subset: partial selection kept");
eq(selectedFileSubset(5, [0, 4]), [0, 4], "subset: multiple indices kept");

console.log(`check:download-options - ${passed} assertions passed`);
