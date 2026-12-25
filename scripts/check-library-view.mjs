// Library view-model pure derivation check (no test runner needed).
// Usage: npm run check:library-view
import {
  LIBRARY_PAGE_SIZE,
  applyPresenceFilter,
  buildLibraryQuery,
  computeSearchScores,
  createWishlistKeySet,
  deriveCountrySelectOptions,
  deriveFilterOptions,
  deriveHomeSections,
  deriveLanguageSelectOptions,
  deriveMoodCounts,
  derivePriorityCounts,
  deriveSidebarCounts,
  deriveTierCounts,
  filterLibraryItems,
  filterSearchableItems,
  findDownloadTorrentForItem,
  hasActiveLibraryFilters,
  incompleteTorrentPrefixes,
  paginateLibraryItems,
  sortLibraryItems,
} from "../src/app/libraryViewModel.ts";
import {
  TMDB_COUNTRY_OPTIONS,
  TMDB_LANGUAGE_OPTIONS,
} from "../src/lib/tmdbFacets.ts";
import { sortMediaItems } from "../src/lib/mediaSort.ts";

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

function item(over = {}) {
  return {
    id: 1,
    tmdb_id: 100,
    media_type: "movie",
    title: "Title",
    original_title: null,
    year: 2020,
    overview: null,
    director: "Director",
    genres: ["Drama"],
    keywords: [],
    cast_members: [],
    rating: null,
    runtime: 100,
    poster_local_path: null,
    backdrop_local_path: null,
    watch_status: "untracked",
    track_status: "none",
    want_to_watch: false,
    planned_priority: null,
    is_favorite: false,
    tier: null,
    mood: "uncategorized",
    mood_locked: false,
    last_watched_at: null,
    added_at: "2024-01-01",
    resolution: null,
    has_subtitles: false,
    file_count: 0,
    watched_episodes: 0,
    total_episodes: 0,
    next_episode_label: null,
    next_episode_file_path: null,
    next_episode_id: null,
    primary_file_path: null,
    original_language: "en",
    origin_country: ["US"],
    ...over,
  };
}

function torrent(over = {}) {
  return {
    hash: "h1",
    name: "Name",
    size: 0,
    progress: 1,
    dlspeed: 0,
    upspeed: 0,
    eta: 0,
    state: "",
    num_seeds: 0,
    num_leechs: 0,
    save_path: "",
    content_path: "",
    added_on: 0,
    category: "",
    title: "",
    year: null,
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

function filters(over = {}) {
  return {
    libraryMediaTypeFilter: "all",
    search: "",
    genres: [],
    year: "all",
    effectiveWatchStatus: "all",
    mood: "all",
    libraryPresence: "all",
    tierFilter: "all",
    languageFilter: "all",
    countryFilter: "all",
    ...over,
  };
}

// ----- backend query mapping ----------------------------------------------

eq(
  buildLibraryQuery(filters()),
  {
    media_type: "all",
    sort_by: "added_desc",
  },
  "default filters produce a minimal backend query",
);

eq(
  buildLibraryQuery(
    filters({
      libraryMediaTypeFilter: "tv",
      search: "  Dune  ",
      genres: ["Drama", "Sci-Fi"],
      year: "2021",
      mood: "heavy",
      languageFilter: "fr",
      countryFilter: "FR",
    }),
  ),
  {
    media_type: "tv",
    search: "Dune",
    genres: ["Drama", "Sci-Fi"],
    year: 2021,
    mood: "heavy",
    sort_by: "added_desc",
    language: "fr",
    country: "FR",
  },
  "query keeps trims search, genres, year, mood, language and country",
);

eq(
  buildLibraryQuery(filters({ year: "1990s" })).decade,
  1990,
  "decade year string maps to decade number",
);
eq(
  buildLibraryQuery(filters({ year: "1990s" })).year,
  undefined,
  "decade year string does not set exact year",
);
eq(
  buildLibraryQuery(filters({ year: "199" })).year,
  undefined,
  "malformed year is ignored",
);
eq(
  buildLibraryQuery(filters({ year: "199" })).decade,
  undefined,
  "malformed year does not set decade",
);

for (const [status, expected] of [
  ["planned", { track_status: "planned" }],
  ["to_watch", { track_status: "planned" }],
  ["prio_up_next", { track_status: "planned", planned_priority: "up_next" }],
  ["prio_high", { track_status: "planned", planned_priority: "high" }],
  ["prio_normal", { track_status: "planned", planned_priority: "normal" }],
  ["tier_unrated", { tier: "unrated" }],
  ["tier_liked", { tier: "liked" }],
  ["in_progress", { track_status: "in_progress" }],
  ["watching", { track_status: "in_progress" }],
  ["revisit", { track_status: "revisit" }],
  ["completed", { track_status: "completed" }],
  ["watched", { track_status: "completed" }],
  ["on_hold", { track_status: "on_hold" }],
  ["dropped", { track_status: "dropped" }],
  ["untracked", { library_presence: "untracked" }],
]) {
  const query = buildLibraryQuery(filters({ effectiveWatchStatus: status }));
  for (const key of [
    "track_status",
    "planned_priority",
    "tier",
    "library_presence",
  ]) {
    const expectedValue = expected[key];
    eq(
      query[key],
      expectedValue,
      `${status} sets ${key} to ${expectedValue}`,
    );
  }
}

eq(
  buildLibraryQuery(filters({ tierFilter: "loved" })).tier,
  "loved",
  "tier filter feeds the backend tier when status has no tier branch",
);
eq(
  buildLibraryQuery(
    filters({ tierFilter: "loved", effectiveWatchStatus: "tier_unrated" }),
  ).tier,
  "unrated",
  "tier status overrides the explicit tier filter",
);

for (const [presence, expected] of [
  ["on_disk", "in_library"],
  ["not_on_disk", "not_in_library"],
  ["downloads", undefined],
  ["wishlist", undefined],
]) {
  eq(
    buildLibraryQuery(filters({ libraryPresence: presence })).library_presence,
    expected,
    `${presence} maps to backend presence ${expected}`,
  );
}

// ----- wishlist keys and select options -----------------------------------

{
  const keys = createWishlistKeySet([
    { media_type: "movie", tmdb_id: 10 },
    { media_type: "tv", tmdb_id: 20 },
    { media_type: "movie", tmdb_id: 10 },
  ]);
  eq(Array.from(keys).sort(), ["movie:10", "tv:20"], "wishlist key set dedupes");
}

// ----- download matching and incomplete prefixes --------------------------

{
  const byId = torrent({ media_item_id: 7, tmdb_id: 999 });
  const byTmdb = torrent({ media_item_id: null, tmdb_id: 100, media_type: "movie" });
  const nonMedia = torrent({ is_media: false, media_item_id: 7 });

  eq(
    findDownloadTorrentForItem(item({ id: 7 }), [byId]) === byId,
    true,
    "download matches by media_item_id",
  );
  eq(
    findDownloadTorrentForItem(item({ id: 8, tmdb_id: 100 }), [byTmdb]) === byTmdb,
    true,
    "download falls back to tmdb id plus media type",
  );
  eq(
    findDownloadTorrentForItem(item({ id: 8, tmdb_id: 100, media_type: "tv" }), [byTmdb]),
    undefined,
    "tmdb match requires the same media type",
  );
  eq(
    findDownloadTorrentForItem(item({ id: 7 }), [nonMedia]),
    undefined,
    "non-media torrents never match",
  );
  eq(
    findDownloadTorrentForItem(item({ id: 8, tmdb_id: null }), [byTmdb]),
    undefined,
    "item without tmdb id only matches by item id",
  );
  eq(
    findDownloadTorrentForItem(item({ id: 7, tmdb_id: 100 }), [byId, byTmdb]) === byId,
    true,
    "first matching torrent wins",
  );
}

{
  const prefixes = incompleteTorrentPrefixes([
    torrent({
      is_media: true,
      progress: 0.5,
      content_path: "C:\\Movies\\Incomplete\\",
      save_path: "D:\\Save\\",
      name: "Name",
    }),
    torrent({ is_media: true, progress: 1, content_path: "C:\\Done" }),
    torrent({ is_media: false, progress: 0.2, content_path: "C:\\Other" }),
  ]);
  eq(
    prefixes,
    ["c:\\movies\\incomplete", "d:\\save\\name", "d:\\save/name"],
    "incomplete prefixes cover content path and both save-path separators",
  );
}

{
  const items = [
    item({ id: 1, track_status: "planned", primary_file_path: "c:\\movies\\incomplete\\a.mkv" }),
    item({ id: 2, primary_file_path: "c:\\movies\\incomplete\\a.mkv" }),
    item({ id: 3, primary_file_path: "c:\\movies\\incomplete" }),
    item({ id: 4, primary_file_path: "c:\\movies\\incomplete/forward.mkv" }),
    item({ id: 5, primary_file_path: "c:\\movies\\other\\a.mkv" }),
    item({ id: 6, primary_file_path: null }),
    item({ id: 7, is_favorite: true, primary_file_path: "c:\\movies\\incomplete\\fav.mkv" }),
    item({ id: 8, tier: "liked", primary_file_path: "c:\\movies\\incomplete\\tier.mkv" }),
  ];
  eq(
    filterSearchableItems(items, []) === items,
    true,
    "no incomplete prefixes returns the same array",
  );
  eq(
    filterSearchableItems(items, ["c:\\movies\\incomplete"]).map((i) => i.id),
    [1, 5, 6, 7, 8],
    "searchable items hide untracked files inside an incomplete torrent",
  );
  eq(
    filterSearchableItems([item({ id: 9, watch_status: "watched", primary_file_path: "c:\\movies\\incomplete\\w.mkv" })], [
      "c:\\movies\\incomplete",
    ]).map((i) => i.id),
    [9],
    "non-untracked watch status keeps the item searchable",
  );
  eq(
    filterSearchableItems([item({ id: 10, want_to_watch: true, primary_file_path: "c:\\movies\\incomplete\\q.mkv" })], [
      "c:\\movies\\incomplete",
    ]).map((i) => i.id),
    [10],
    "want_to_watch keeps the item searchable",
  );
}

// ----- search scores ------------------------------------------------------

{
  eq(computeSearchScores([item()], undefined), null, "no search yields null scores");
  eq(computeSearchScores([item()], "   "), null, "whitespace search yields null scores");
  const scores = computeSearchScores(
    [
      item({ id: 1, title: "Inception", director: "Nolan" }),
      item({ id: 2, title: "Zzz", director: "Qqq" }),
    ],
    "inception",
  );
  eq((scores.get(1) ?? 0) > 0, true, "matching title gets a positive score");
  eq((scores.get(2) ?? 0) <= 0, true, "non-matching title gets no relevance");
}

// ----- list filtering -----------------------------------------------------

const listItems = [
  item({
    id: 1,
    media_type: "movie",
    title: "Alpha",
    file_count: 1,
    track_status: "completed",
    want_to_watch: true,
    planned_priority: "up_next",
    tier: "favorite",
    mood: "light",
    year: 1999,
    genres: ["Sci-Fi", "Drama"],
    original_language: "en",
    origin_country: ["US"],
    added_at: "2024-01-01",
  }),
  item({
    id: 2,
    media_type: "tv",
    title: "Beta",
    file_count: 0,
    track_status: "planned",
    want_to_watch: true,
    planned_priority: "up_next",
    tier: null,
    mood: "heavy",
    year: 2010,
    genres: ["Drama"],
    original_language: "fr",
    origin_country: ["FR"],
    added_at: "2024-01-03",
  }),
  item({
    id: 3,
    media_type: "movie",
    title: "Gamma",
    file_count: 2,
    track_status: "none",
    want_to_watch: false,
    planned_priority: null,
    tier: "liked",
    mood: "uncategorized",
    year: null,
    genres: ["Comedy"],
    original_language: "en",
    origin_country: [],
    added_at: "2024-01-02",
  }),
  item({
    id: 4,
    media_type: "movie",
    title: "Delta",
    file_count: 0,
    track_status: "on_hold",
    want_to_watch: false,
    planned_priority: null,
    tier: null,
    mood: "curious",
    year: 1995,
    genres: ["Drama", "Comedy"],
    original_language: "es",
    origin_country: ["ES"],
    added_at: "2024-01-04",
  }),
];

const ids = (items) => items.map((i) => i.id);

eq(
  ids(filterLibraryItems(listItems, buildLibraryQuery(filters({ libraryMediaTypeFilter: "movie" })), null)),
  [1, 3, 4],
  "media type filter keeps matching movies",
);
eq(
  ids(filterLibraryItems(listItems, buildLibraryQuery(filters({ libraryMediaTypeFilter: "tv" })), null)),
  [2],
  "media type filter keeps matching shows",
);
eq(
  ids(filterLibraryItems(listItems, { library_presence: "in_library" }, null)),
  [1, 3],
  "in_library requires files",
);
eq(
  ids(filterLibraryItems(listItems, { library_presence: "not_in_library" }, null)),
  [2, 4],
  "not_in_library excludes files",
);

{
  const untrackedItems = [
    item({ id: 10, file_count: 1, track_status: "none" }),
    item({ id: 11, file_count: 0, track_status: "none" }),
    item({ id: 12, file_count: 1, track_status: "none", tier: "liked" }),
    item({ id: 13, file_count: 1, track_status: "planned" }),
    item({ id: 14, file_count: 1, track_status: "none", want_to_watch: true }),
  ];
  eq(
    ids(filterLibraryItems(untrackedItems, { library_presence: "untracked" }, null)),
    [10],
    "untracked presence matches only plain on-disk rows",
  );
}

{
  // Library is tracked-only: untracked reference rows (list/diary-only) are
  // hidden unless explicitly requested, and file-backed untracked rows only
  // show in the Untracked view.
  const mixed = [
    item({ id: 1, file_count: 1, track_status: "completed" }),
    item({ id: 2, file_count: 0, track_status: "none" }),
    item({ id: 3, file_count: 1, track_status: "none" }),
    item({ id: 4, file_count: 0, track_status: "none", want_to_watch: true }),
    item({ id: 5, file_count: 0, track_status: "none", is_favorite: true }),
    item({ id: 6, file_count: 0, track_status: "none", tier: "liked" }),
  ];
  eq(
    ids(filterLibraryItems(mixed, {}, null)),
    [1, 4, 5, 6],
    "default filter keeps tracked rows and hides untracked references",
  );
  eq(
    ids(filterLibraryItems(mixed, { include_untracked: true }, null)),
    [1, 2, 3, 4, 5, 6],
    "include_untracked returns every row",
  );
  eq(
    ids(filterLibraryItems(mixed, { library_presence: "untracked" }, null)),
    [3],
    "untracked view shows only file-backed untracked rows",
  );
}

eq(
  ids(filterLibraryItems(listItems, { track_status: "planned" }, null)),
  [2],
  "planned status excludes revisit rows without a priority view",
);
eq(
  ids(
    filterLibraryItems(
      listItems,
      { track_status: "planned", planned_priority: "up_next" },
      null,
    ),
  ),
  [1, 2],
  "priority view includes completed revisits alongside planned titles",
);
eq(
  ids(filterLibraryItems(listItems, { track_status: "revisit" }, null)),
  [1],
  "revisit status matches completed want-to-watch rows",
);
eq(
  ids(filterLibraryItems(listItems, { planned_priority: "normal" }, null)),
  [3, 4],
  "missing planned priority is treated as normal",
);
eq(
  ids(filterLibraryItems(listItems, { tier: "unrated" }, null)),
  [2, 4],
  "unrated tier matches null tier rows",
);
eq(
  ids(filterLibraryItems(listItems, { tier: "liked" }, null)),
  [3],
  "rated tier matches exact tier",
);
eq(
  ids(filterLibraryItems(listItems, { mood: "light" }, null)),
  [1],
  "mood filter matches exact mood",
);
eq(
  ids(filterLibraryItems(listItems, { year: 1999 }, null)),
  [1],
  "year filter matches exact year",
);
eq(
  ids(filterLibraryItems(listItems, { decade: 1990 }, null)),
  [1, 4],
  "decade filter matches the ten-year window",
);
eq(
  ids(filterLibraryItems(listItems, { genres: ["sci-fi", "DRAMA"] }, null)),
  [1],
  "genre filter is case-insensitive AND",
);
eq(
  ids(filterLibraryItems(listItems, { genres: ["Drama", "Comedy"] }, null)),
  [4],
  "genre filter requires every selected genre",
);
eq(
  ids(filterLibraryItems(listItems, { language: "fr" }, null)),
  [2],
  "language filter matches original_language",
);
eq(
  ids(filterLibraryItems(listItems, { country: "ES" }, null)),
  [4],
  "country filter matches origin_country membership",
);
eq(
  ids(
    filterLibraryItems(
      listItems,
      {},
      new Map([
        [1, 4],
        [2, 0],
        [3, 1],
        [4, 0],
      ]),
    ),
  ),
  [1, 3],
  "search scores keep only positive matches",
);

// ----- presence filters ---------------------------------------------------

{
  const items = [
    item({ id: 1, tmdb_id: 10, media_item_id: undefined }),
    item({ id: 2, tmdb_id: 20 }),
    item({ id: 3, tmdb_id: null }),
  ];
  const torrents = [torrent({ is_media: true, media_item_id: 1 })];
  const wishlistKeySet = createWishlistKeySet([
    { media_type: "movie", tmdb_id: 20 },
    { media_type: "tv", tmdb_id: 999 },
  ]);
  eq(
    applyPresenceFilter(items, {
      libraryPresence: "downloads",
      qbtTorrents: torrents,
      wishlistKeySet,
    }).map((i) => i.id),
    [1],
    "downloads presence keeps items with a matching torrent",
  );
  eq(
    applyPresenceFilter(items, {
      libraryPresence: "wishlist",
      qbtTorrents: torrents,
      wishlistKeySet,
    }).map((i) => i.id),
    [2],
    "wishlist presence keeps matching tmdb keys with non-null tmdb",
  );
  const all = applyPresenceFilter(items, {
    libraryPresence: "all",
    qbtTorrents: torrents,
    wishlistKeySet,
  });
  eq(all === items, true, "other presence values return the input array");
}

// ----- "Custom movies" presence filter ------------------------------------

{
  const items = [
    item({
      id: 1,
      tmdb_id: null,
      metadata_source: "manual",
      track_status: "completed",
      genres: ["Drama"],
      year: 2020,
    }),
    item({
      id: 2,
      tmdb_id: 200,
      metadata_source: "tmdb",
      track_status: "completed",
      genres: ["Comedy"],
      year: 2019,
    }),
    item({
      id: 3,
      tmdb_id: null,
      metadata_source: "manual",
      external_id: "letterboxd-abc",
      track_status: "completed",
      genres: ["Comedy"],
      year: 2018,
    }),
    item({
      id: 4,
      tmdb_id: null,
      metadata_source: "manual",
      external_id: "   ",
      track_status: "planned",
      genres: ["Sci-Fi"],
      year: 2021,
    }),
    item({
      id: 5,
      tmdb_id: null,
      metadata_source: "manual",
      media_type: "tv",
      track_status: "planned",
      genres: ["Drama"],
      year: 2022,
    }),
  ];
  const torrents = [];
  const wishlistKeySet = createWishlistKeySet([]);
  eq(
    applyPresenceFilter(items, {
      libraryPresence: "custom",
      qbtTorrents: torrents,
      wishlistKeySet,
    }).map((i) => i.id),
    [1, 4, 5],
    "custom presence keeps manual rows without tmdb id or external link",
  );
  const facet = (over = {}) =>
    deriveFilterOptions({
      items,
      libraryMediaTypeFilter: "all",
      query: {},
      mood: "all",
      genres: [],
      year: "all",
      languageFilter: "all",
      countryFilter: "all",
      searchScores: null,
      ...over,
    });
  eq(
    facet({ libraryPresence: "custom", libraryMediaTypeFilter: "movie" }),
    {
      genres: [
        { name: "Drama", count: 1 },
        { name: "Sci-Fi", count: 1 },
      ],
      years: [2021, 2020],
    },
    "custom presence narrows facets to custom movies",
  );
  eq(
    hasActiveLibraryFilters({
      search: "",
      genres: [],
      year: "all",
      libraryPresence: "custom",
      tierFilter: "all",
      languageFilter: "all",
      countryFilter: "all",
      showInlineStatusFilter: false,
      moodWatchStatus: "all",
    }),
    true,
    "custom presence activates filters",
  );
}

// ----- sorting ------------------------------------------------------------

{
  const a = item({ id: 1, title: "Alpha", added_at: "2024-01-01", director: null });
  const b = item({ id: 2, title: "Beta", added_at: "2024-01-03", director: "Zed" });
  const c = item({ id: 3, title: "Gamma", added_at: "2024-01-02", director: "Amy" });
  const sorted = [c, a, b];

  eq(
    ids(sortLibraryItems(sorted, "title", "asc", null)),
    [1, 2, 3],
    "base title sort stays ascending",
  );
  eq(
    ids(sortLibraryItems(sorted, "added_at", "desc", null)),
    [2, 3, 1],
    "base added_at sort honors direction",
  );
  eq(
    ids(
      sortLibraryItems(
        sorted,
        "title",
        "asc",
        new Map([
          [1, 1],
          [2, 10],
          [3, 5],
        ]),
      ),
    ),
    [2, 3, 1],
    "search relevance sort ranks by score descending",
  );
  eq(
    ids(
      sortLibraryItems(
        sorted,
        "title",
        "asc",
        new Map([
          [1, 5],
          [2, 5],
          [3, 0],
        ]),
      ),
    ),
    [1, 2, 3],
    "relevance ties keep the base sort order stable",
  );
  eq(
    ids(sortMediaItems(sorted, "director", "asc")),
    [3, 2, 1],
    "director sort keeps nulls last and sorts names",
  );
  eq(
    ids(sortMediaItems(sorted, "director", "desc")),
    [2, 3, 1],
    "director desc keeps nulls last",
  );

  const statusItems = [
    item({ id: 1, track_status: "none" }),
    item({ id: 2, track_status: "dropped" }),
    item({ id: 3, track_status: "completed" }),
    item({ id: 4, track_status: "planned" }),
    item({ id: 5, track_status: "on_hold" }),
    item({ id: 6, track_status: "in_progress" }),
  ];
  eq(
    ids(sortMediaItems(statusItems, "watch_status", "asc")),
    [4, 6, 3, 5, 2, 1],
    "watch_status sort uses the track status order",
  );

  const priorityItems = [
    item({ id: 1, want_to_watch: true, planned_priority: "normal" }),
    item({ id: 2, want_to_watch: true, planned_priority: "up_next" }),
    item({ id: 3, track_status: "completed" }),
    item({ id: 4, want_to_watch: true, planned_priority: "high" }),
  ];
  eq(
    ids(sortMediaItems(priorityItems, "planned_priority", "asc")),
    [2, 4, 1, 3],
    "planned_priority sort ranks up_next, high, normal, then non-planned",
  );
}

// ----- pagination ---------------------------------------------------------

{
  eq(LIBRARY_PAGE_SIZE, 36, "library page size stays 36");
  const items = Array.from({ length: 40 }, (_, i) => item({ id: i + 1 }));
  const first = paginateLibraryItems(items, 1);
  eq(
    [first.pageSize, first.totalPages, first.safePage, first.items.length],
    [36, 2, 1, 36],
    "first page returns 36 of 40 items",
  );
  eq([first.items[0].id, first.items[35].id], [1, 36], "first page slice ids");
  const second = paginateLibraryItems(items, 2);
  eq(
    [second.totalPages, second.safePage, ids(second.items)],
    [2, 2, [37, 38, 39, 40]],
    "second page returns the remaining four items",
  );
  const clamped = paginateLibraryItems(items, 9);
  eq(
    [clamped.totalPages, clamped.safePage, clamped.items.length],
    [2, 2, 4],
    "page clamps to the last page",
  );
  const empty = paginateLibraryItems([], 4);
  eq(
    [empty.totalPages, empty.safePage, empty.items],
    [1, 1, []],
    "empty list still has one safe page",
  );
  const custom = paginateLibraryItems(items, 2, 10);
  eq(
    [custom.totalPages, custom.items.length, custom.items[0].id],
    [4, 10, 11],
    "custom page size is honored",
  );
}

// ----- facets -------------------------------------------------------------

{
  const items = [
    item({
      id: 1,
      media_type: "movie",
      file_count: 1,
      tier: "liked",
      year: 1999,
      genres: ["Drama", "Sci-Fi"],
      mood: "light",
      original_language: "en",
      origin_country: ["US"],
    }),
    item({
      id: 2,
      media_type: "tv",
      file_count: 0,
      track_status: "planned",
      year: 2010,
      genres: ["Drama"],
      mood: "heavy",
      original_language: "fr",
      origin_country: ["FR"],
    }),
    item({
      id: 3,
      media_type: "movie",
      file_count: 0,
      track_status: "planned",
      year: 1995,
      genres: ["Drama", "Comedy"],
      mood: "curious",
      original_language: "en",
      origin_country: ["ES"],
    }),
  ];
  const facet = (over = {}) =>
    deriveFilterOptions({
      items,
      libraryMediaTypeFilter: "all",
      query: {},
      mood: "all",
      genres: [],
      year: "all",
      languageFilter: "all",
      countryFilter: "all",
      searchScores: null,
      ...over,
    });

  eq(
    facet(),
    {
      genres: [
        { name: "Comedy", count: 1 },
        { name: "Drama", count: 3 },
        { name: "Sci-Fi", count: 1 },
      ],
      years: [2010, 1999, 1995],
    },
    "facets list sorted genre counts and descending unique years",
  );
  eq(
    facet({ libraryMediaTypeFilter: "movie" }),
    {
      genres: [
        { name: "Comedy", count: 1 },
        { name: "Drama", count: 2 },
        { name: "Sci-Fi", count: 1 },
      ],
      years: [1999, 1995],
    },
    "facets honor the library media type filter",
  );
  eq(
    facet({ mood: "light" }),
    {
      genres: [
        { name: "Drama", count: 1 },
        { name: "Sci-Fi", count: 1 },
      ],
      years: [1999],
    },
    "facets narrow to the active mood pool",
  );
  eq(
    facet({ languageFilter: "fr" }),
    { genres: [{ name: "Drama", count: 1 }], years: [2010] },
    "facets narrow by language",
  );
  eq(
    facet({ countryFilter: "ES" }),
    {
      genres: [
        { name: "Comedy", count: 1 },
        { name: "Drama", count: 1 },
      ],
      years: [1995],
    },
    "facets narrow by country",
  );
  eq(
    facet({ searchScores: new Map([[1, 5], [2, 0], [3, 0]]) }),
    {
      genres: [
        { name: "Drama", count: 1 },
        { name: "Sci-Fi", count: 1 },
      ],
      years: [1999],
    },
    "facets narrow by positive search scores",
  );
  eq(
    facet({ genres: ["Drama"] }),
    {
      genres: [
        { name: "Comedy", count: 1 },
        { name: "Drama", count: 3 },
        { name: "Sci-Fi", count: 1 },
      ],
      years: [2010, 1999, 1995],
    },
    "genre facet keeps all genres of items matching the selected genre",
  );
  eq(
    facet({ genres: ["drama"] }),
    { genres: [], years: [] },
    "facet genre matching stays case-sensitive",
  );
  eq(
    facet({ year: "1999" }),
    {
      genres: [
        { name: "Drama", count: 1 },
        { name: "Sci-Fi", count: 1 },
      ],
      years: [2010, 1999, 1995],
    },
    "year facet counts other items while genre facet narrows by year",
  );
  eq(
    facet({ query: { library_presence: "in_library" } }),
    {
      genres: [
        { name: "Drama", count: 1 },
        { name: "Sci-Fi", count: 1 },
      ],
      years: [1999],
    },
    "facet pool honors backend presence filters",
  );
  eq(
    facet({ query: { tier: "unrated" } }),
    {
      genres: [
        { name: "Comedy", count: 1 },
        { name: "Drama", count: 2 },
      ],
      years: [2010, 1995],
    },
    "unrated facet pool treats null tiers as unrated",
  );
}

// ----- counts and shelves -------------------------------------------------

{
  const countItems = [
    item({
      id: 1,
      media_type: "movie",
      track_status: "completed",
      want_to_watch: true,
      tier: "favorite",
      is_favorite: false,
      file_count: 0,
      mood: "light",
    }),
    item({
      id: 2,
      media_type: "movie",
      track_status: "planned",
      want_to_watch: false,
      planned_priority: "high",
      tier: null,
      file_count: 1,
      mood: "heavy",
    }),
    item({
      id: 3,
      media_type: "tv",
      track_status: "planned",
      want_to_watch: true,
      planned_priority: "up_next",
      tier: "liked",
      file_count: 1,
      mood: "uncategorized",
    }),
    item({
      id: 4,
      media_type: "movie",
      track_status: "none",
      want_to_watch: false,
      planned_priority: null,
      tier: null,
      file_count: 2,
      mood: "uncategorized",
    }),
    item({
      id: 5,
      media_type: "movie",
      track_status: "completed",
      want_to_watch: false,
      tier: "disliked",
      is_favorite: true,
      file_count: 1,
      mood: "intense",
    }),
    item({
      id: 6,
      media_type: "movie",
      track_status: "on_hold",
      tier: null,
      file_count: 0,
      mood: "curious",
    }),
    item({
      id: 7,
      media_type: "movie",
      track_status: "dropped",
      tier: null,
      file_count: 0,
      mood: "unknown",
    }),
  ];

  eq(
    deriveSidebarCounts(countItems, "all"),
    {
      all: 6,
      planned: 2,
      favorites: 2,
      in_progress: 0,
      completed: 1,
      revisit: 1,
      on_hold: 1,
      dropped: 1,
      untracked: 1,
    },
    "sidebar counts cover every tracked status bucket and count untracked once",
  );
  eq(
    deriveSidebarCounts(countItems, "movie"),
    {
      all: 5,
      planned: 1,
      favorites: 2,
      in_progress: 0,
      completed: 1,
      revisit: 1,
      on_hold: 1,
      dropped: 1,
      untracked: 1,
    },
    "sidebar counts honor the media type filter",
  );
  eq(
    deriveSidebarCounts(
      [
        item({ id: 20, track_status: "none", file_count: 0 }),
        item({ id: 21, track_status: "completed", file_count: 1 }),
      ],
      "all",
    ),
    {
      all: 1,
      planned: 0,
      favorites: 0,
      in_progress: 0,
      completed: 1,
      revisit: 0,
      on_hold: 0,
      dropped: 0,
      untracked: 0,
    },
    "sidebar counts skip untracked reference rows outside the untracked bucket",
  );
  eq(
    derivePriorityCounts(countItems, "all"),
    { up_next: 1, high: 1, normal: 1 },
    "priority counts count planned/want rows with normal fallback",
  );
  eq(
    derivePriorityCounts(countItems, "movie"),
    { up_next: 0, high: 1, normal: 1 },
    "priority counts honor the media type filter",
  );
  eq(
    deriveTierCounts(countItems, "all"),
    {
      favorite: 1,
      loved: 0,
      liked: 1,
      mixed: 0,
      disliked: 1,
      unrated: 4,
    },
    "tier counts bucket missing tiers as unrated",
  );
  eq(
    deriveTierCounts(countItems, "movie"),
    {
      favorite: 1,
      loved: 0,
      liked: 0,
      mixed: 0,
      disliked: 1,
      unrated: 4,
    },
    "tier counts honor the media type filter",
  );
  eq(
    deriveMoodCounts(countItems, "all"),
    {
      all: 7,
      light: 1,
      heavy: 1,
      intense: 1,
      curious: 1,
      uncategorized: 3,
    },
    "mood counts fold unknown moods into uncategorized",
  );
  eq(
    deriveMoodCounts(countItems, "movie"),
    {
      all: 6,
      light: 1,
      heavy: 1,
      intense: 1,
      curious: 1,
      uncategorized: 2,
    },
    "mood counts honor the media type filter",
  );

  const shelfItems = Array.from({ length: 14 }, (_, i) =>
    item({ id: i + 1, title: `Item ${i + 1}` }),
  );
  shelfItems[0] = { ...shelfItems[0], want_to_watch: true };
  shelfItems[1] = {
    ...shelfItems[1],
    track_status: "planned",
    planned_priority: "up_next",
  };
  shelfItems[2] = {
    ...shelfItems[2],
    want_to_watch: true,
    planned_priority: "high",
  };
  const sections = deriveHomeSections(shelfItems);
  eq(Object.keys(sections), ["rewatchItems"], "home sections only keep the up-next shelf");
  eq(ids(sections.rewatchItems), [2], "home rewatch shelf filters up-next priority");
}

// ----- select options and active filters ----------------------------------

{
  const languageOpts = deriveLanguageSelectOptions([
    item({ id: 1, original_language: "en" }),
    item({ id: 2, original_language: "zz" }),
    item({ id: 3, original_language: "zz" }),
  ]);
  eq(
    languageOpts.length,
    TMDB_LANGUAGE_OPTIONS.length + 1,
    "language options append one unseen item code",
  );
  eq(languageOpts[languageOpts.length - 1].value, "zz", "language option value matches item code");
  eq(
    deriveLanguageSelectOptions([]).length,
    TMDB_LANGUAGE_OPTIONS.length,
    "empty library keeps the base language options",
  );

  const countryOpts = deriveCountrySelectOptions([
    item({ id: 1, origin_country: ["US"] }),
    item({ id: 2, origin_country: ["QQ", "QQ"] }),
    item({ id: 3, origin_country: ["QQ", "ZZ"] }),
  ]);
  eq(
    countryOpts.length,
    TMDB_COUNTRY_OPTIONS.length + 2,
    "country options append each unseen country code once",
  );
  eq(
    countryOpts.slice(-2).map((o) => o.value),
    ["QQ", "ZZ"],
    "country options keep appended order",
  );
}

{
  const base = {
    search: "",
    genres: [],
    year: "all",
    libraryPresence: "all",
    tierFilter: "all",
    languageFilter: "all",
    countryFilter: "all",
    showInlineStatusFilter: false,
    moodWatchStatus: "all",
  };
  eq(hasActiveLibraryFilters(base), false, "empty filters are not active");
  eq(hasActiveLibraryFilters({ ...base, search: "x" }), true, "search activates filters");
  eq(hasActiveLibraryFilters({ ...base, genres: ["Drama"] }), true, "genres activate filters");
  eq(hasActiveLibraryFilters({ ...base, year: "1999" }), true, "year activates filters");
  eq(hasActiveLibraryFilters({ ...base, libraryPresence: "on_disk" }), true, "presence activates filters");
  eq(hasActiveLibraryFilters({ ...base, tierFilter: "loved" }), true, "tier activates filters");
  eq(hasActiveLibraryFilters({ ...base, languageFilter: "en" }), true, "language activates filters");
  eq(hasActiveLibraryFilters({ ...base, countryFilter: "US" }), true, "country activates filters");
  eq(
    hasActiveLibraryFilters({
      ...base,
      showInlineStatusFilter: false,
      moodWatchStatus: "planned",
    }),
    false,
    "hidden inline status filter does not count as active",
  );
  eq(
    hasActiveLibraryFilters({
      ...base,
      showInlineStatusFilter: true,
      moodWatchStatus: "planned",
    }),
    true,
    "visible inline status filter activates filters",
  );
  eq(
    hasActiveLibraryFilters({
      ...base,
      genres: [],
      year: "all",
      libraryPresence: "all",
      tierFilter: "all",
      languageFilter: "all",
      countryFilter: "all",
      showInlineStatusFilter: true,
      moodWatchStatus: "all",
    }),
    false,
    "visible inline status with all value stays inactive",
  );
}

console.log(`check:library-view - ${passed} assertions passed`);
