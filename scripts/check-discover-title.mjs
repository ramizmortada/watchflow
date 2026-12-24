// Discover title resolver and actions check (pure rules, no test runner).
// Usage: npm run check:discover-title
import {
  buildDiscoverDetailTarget,
  createDiscoverTitleActions,
  discoverDetailTargetFromItem,
  discoverDetailTargetFromWishlistItem,
  discoverIdentityFromItem,
  discoverIdentityFromMediaItem,
  discoverIdentityFromTarget,
  discoverLibraryRefFromItem,
  discoverLibraryRefFromTarget,
  discoverTrackParams,
  ensureTrackedId,
  findDiscoverLibraryRow,
  mediaMenuModelFromDiscover,
  mediaMenuModelFromLibrary,
  mediaMenuModelFromRequest,
  resolveDiscoverLibraryId,
  titleActionTargetFromModel,
} from "../src/app/discoverTitleActions.ts";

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
  if (!value) {
    console.error(`FAIL ${label}`);
    process.exit(1);
  }
  passed += 1;
}
async function rejects(fn, message, label) {
  try {
    await fn();
  } catch (err) {
    const actual = err instanceof Error ? err.message : String(err);
    if (actual !== message) {
      console.error(`FAIL ${label}\n  expected error ${message}\n  actual error   ${actual}`);
      process.exit(1);
    }
    passed += 1;
    return;
  }
  console.error(`FAIL ${label}\n  expected rejection`);
  process.exit(1);
}

// ----- fixtures -----------------------------------------------------------

function mediaItem(overrides = {}) {
  return {
    id: 1,
    tmdb_id: 100,
    imdb_id: "tt0100",
    media_type: "movie",
    title: "Library Movie",
    original_title: null,
    year: 2001,
    overview: "Library overview",
    director: "Lib Director",
    genres: ["Drama"],
    keywords: [],
    cast_members: [],
    rating: 7,
    runtime: 120,
    poster_local_path: "/posters/lib.jpg",
    backdrop_local_path: null,
    watch_status: "watched",
    mood: "uncategorized",
    mood_locked: false,
    last_watched_at: null,
    added_at: "2024-01-01T00:00:00Z",
    resolution: null,
    has_subtitles: false,
    file_count: 2,
    watched_episodes: 1,
    total_episodes: 1,
    next_episode_label: null,
    next_episode_file_path: null,
    next_episode_id: null,
    primary_file_path: "D:\\Movies\\lib.mkv",
    external_id: null,
    track_status: "completed",
    want_to_watch: false,
    planned_priority: null,
    is_favorite: true,
    tier: "favorite",
    ...overrides,
  };
}

function discoverItem(overrides = {}) {
  return {
    tmdb_id: 100,
    media_type: "movie",
    title: "Discover Movie",
    year: 2001,
    director: "Disc Director",
    genres: ["Action"],
    runtime: 99,
    overview: "Discover overview",
    poster_url: "https://img/disc.jpg",
    imdb_id: "tt0100",
    in_library_id: null,
    in_wishlist: false,
    track_status: null,
    want_to_watch: false,
    planned_priority: null,
    tier: null,
    ...overrides,
  };
}

function libraryRef(overrides = {}) {
  return {
    tmdbId: null,
    imdbId: null,
    mediaType: "movie",
    title: "Some Title",
    year: null,
    overview: null,
    ...overrides,
  };
}

const WISHLIST_ITEM = {
  id: 9,
  tmdb_id: 500,
  imdb_id: "tt0500",
  external_key: null,
  media_type: "tv",
  title: "Wish Show",
  year: 2010,
  director: "Wish Dir",
  genres: ["Comedy"],
  runtime: 30,
  poster_local_path: "/posters/wish.jpg",
  overview: "Wish overview",
  preferred_quality: null,
  added_at: "2024-02-02T00:00:00Z",
  is_available: false,
  available_at: null,
  notified_read: false,
  notified_cleared: false,
  last_seen_season: null,
  last_seen_episode: null,
  latest_release_label: null,
};

// ----- identity and target builders ---------------------------------------

{
  eq(
    discoverIdentityFromItem(discoverItem()),
    {
      tmdbId: 100,
      imdbId: "tt0100",
      mediaType: "movie",
      title: "Discover Movie",
      year: 2001,
      overview: "Discover overview",
    },
    "identity from discover item",
  );
  eq(
    discoverIdentityFromItem(discoverItem({ imdb_id: null, overview: null })),
    {
      tmdbId: 100,
      imdbId: null,
      mediaType: "movie",
      title: "Discover Movie",
      year: 2001,
      overview: null,
    },
    "identity from discover item normalizes nulls",
  );
  eq(
    discoverIdentityFromTarget({
      tmdbId: 7,
      mediaType: "tv",
      title: "Target",
      year: null,
      overview: null,
    }),
    {
      tmdbId: 7,
      imdbId: null,
      mediaType: "tv",
      title: "Target",
      year: null,
      overview: null,
    },
    "identity from target normalizes missing imdbId",
  );
  eq(
    discoverIdentityFromTarget({
      tmdbId: 0,
      imdbId: "tt0007",
      mediaType: "movie",
      title: "Zero",
      year: 1999,
      overview: "ov",
    }),
    {
      tmdbId: 0,
      imdbId: "tt0007",
      mediaType: "movie",
      title: "Zero",
      year: 1999,
      overview: "ov",
    },
    "identity from target keeps tmdbId as-is",
  );
  eq(
    discoverIdentityFromMediaItem(
      mediaItem({ tmdb_id: null, imdb_id: null, media_type: "tv" }),
    ),
    {
      tmdbId: 0,
      imdbId: null,
      mediaType: "tv",
      title: "Library Movie",
      year: 2001,
      overview: "Library overview",
    },
    "identity from media item defaults tmdb to 0",
  );
  eq(
    discoverLibraryRefFromItem(discoverItem({ in_library_id: 12 })),
    {
      tmdbId: 100,
      imdbId: "tt0100",
      mediaType: "movie",
      title: "Discover Movie",
      year: 2001,
      overview: "Discover overview",
      inLibraryId: 12,
    },
    "library ref from discover item carries in_library_id",
  );
  eq(
    discoverLibraryRefFromTarget({
      tmdbId: 5,
      imdbId: "tt0005",
      mediaType: "movie",
      title: "Ref",
      year: 2000,
      overview: null,
      inLibraryId: 3,
    }),
    {
      tmdbId: 5,
      imdbId: "tt0005",
      mediaType: "movie",
      title: "Ref",
      year: 2000,
      overview: null,
      inLibraryId: 3,
    },
    "library ref from target carries inLibraryId",
  );
  eq(
    discoverLibraryRefFromTarget({
      tmdbId: 5,
      mediaType: "movie",
      title: "Ref",
      year: null,
      overview: null,
    }).inLibraryId,
    undefined,
    "library ref from target keeps missing inLibraryId undefined",
  );
}

{
  eq(
    buildDiscoverDetailTarget({
      tmdbId: null,
      mediaType: "tv",
      title: "Bare",
      year: null,
      posterSrc: null,
      overview: null,
    }),
    {
      tmdbId: 0,
      imdbId: null,
      mediaType: "tv",
      title: "Bare",
      year: null,
      posterSrc: null,
      overview: null,
      director: null,
      genres: [],
      runtime: null,
      inLibraryId: null,
    },
    "build target fills every missing optional",
  );
  eq(
    buildDiscoverDetailTarget({
      tmdbId: 8,
      imdbId: "tt0008",
      mediaType: "other",
      title: "Full",
      year: 1980,
      posterSrc: "/p.jpg",
      overview: "ov",
      director: "Dir",
      genres: ["A", "B"],
      runtime: 95,
      inLibraryId: 4,
    }),
    {
      tmdbId: 8,
      imdbId: "tt0008",
      mediaType: "movie",
      title: "Full",
      year: 1980,
      posterSrc: "/p.jpg",
      overview: "ov",
      director: "Dir",
      genres: ["A", "B"],
      runtime: 95,
      inLibraryId: 4,
    },
    "build target keeps full fields and normalizes media type",
  );
  eq(
    discoverDetailTargetFromItem(discoverItem({ in_library_id: 12 })),
    {
      tmdbId: 100,
      imdbId: "tt0100",
      mediaType: "movie",
      title: "Discover Movie",
      year: 2001,
      posterSrc: "https://img/disc.jpg",
      overview: "Discover overview",
      director: "Disc Director",
      genres: ["Action"],
      runtime: 99,
      inLibraryId: 12,
    },
    "discover item target has the complete field set",
  );
  eq(
    discoverDetailTargetFromItem(discoverItem(), { director: "Override Dir" })
      .director,
    "Override Dir",
    "discover item target accepts director override",
  );
  eq(
    discoverDetailTargetFromItem(discoverItem(), { director: null }).director,
    null,
    "discover item target accepts null director override",
  );
  eq(
    discoverDetailTargetFromItem(discoverItem()).director,
    "Disc Director",
    "discover item target uses item director without override",
  );
  eq(
    discoverDetailTargetFromWishlistItem(WISHLIST_ITEM, "/local/poster.jpg"),
    {
      tmdbId: 500,
      imdbId: "tt0500",
      mediaType: "tv",
      title: "Wish Show",
      year: 2010,
      posterSrc: "/local/poster.jpg",
      overview: "Wish overview",
      director: "Wish Dir",
      genres: ["Comedy"],
      runtime: 30,
      inLibraryId: null,
    },
    "wishlist target maps item and passed poster",
  );
  eq(
    discoverDetailTargetFromWishlistItem(
      { ...WISHLIST_ITEM, tmdb_id: null, imdb_id: undefined },
      null,
    ).tmdbId,
    0,
    "wishlist target defaults missing tmdb id to 0",
  );
}

// ----- library-row resolver -----------------------------------------------

const movie100 = mediaItem({
  id: 11,
  tmdb_id: 100,
  imdb_id: "tt0100",
  media_type: "movie",
});
const tv100 = mediaItem({
  id: 12,
  tmdb_id: 100,
  imdb_id: "tt0100",
  media_type: "tv",
  title: "Library Show",
});
const movieImdb = mediaItem({
  id: 13,
  tmdb_id: 999,
  imdb_id: "TT0200",
  media_type: "movie",
  title: "Imdb Match",
});
const sameTitle = mediaItem({
  id: 14,
  tmdb_id: null,
  imdb_id: null,
  media_type: "movie",
  title: "Same Title",
});
const ITEMS = [movie100, tv100, movieImdb, sameTitle];

{
  eq(
    findDiscoverLibraryRow(
      libraryRef({
        inLibraryId: 13,
        tmdbId: 100,
        imdbId: "tt0100",
        mediaType: "movie",
      }),
      ITEMS,
    )?.id,
    13,
    "explicit inLibraryId resolves its row before identity",
  );
  eq(
    findDiscoverLibraryRow(
      libraryRef({
        inLibraryId: 99,
        tmdbId: 100,
        imdbId: "tt0100",
        mediaType: "movie",
      }),
      ITEMS,
    ),
    undefined,
    "missing explicit inLibraryId does not fall back to identity",
  );
  eq(
    findDiscoverLibraryRow(
      libraryRef({ tmdbId: 100, imdbId: "tt0100", mediaType: "movie" }),
      ITEMS,
    )?.id,
    11,
    "imdb wins over tmdb and matches media type",
  );
  eq(
    findDiscoverLibraryRow(
      libraryRef({ tmdbId: 100, imdbId: "tt0100", mediaType: "tv" }),
      ITEMS,
    )?.id,
    12,
    "imdb match respects media type",
  );
  eq(
    findDiscoverLibraryRow(
      libraryRef({ tmdbId: 0, imdbId: "tt0200", mediaType: "movie" }),
      ITEMS,
    )?.id,
    13,
    "imdb comparison is case-insensitive",
  );
  eq(
    findDiscoverLibraryRow(
      libraryRef({ tmdbId: 0, imdbId: "tt9999", mediaType: "movie" }),
      ITEMS,
    ),
    undefined,
    "unmatched imdb does not fall through to tmdb",
  );
  eq(
    findDiscoverLibraryRow(
      libraryRef({ tmdbId: 100, imdbId: null, mediaType: "movie" }),
      ITEMS,
    )?.id,
    11,
    "tmdb matches by media type when imdb is absent",
  );
  eq(
    findDiscoverLibraryRow(
      libraryRef({ tmdbId: 100, imdbId: "", mediaType: "tv" }),
      ITEMS,
    )?.id,
    12,
    "empty imdb falls through to tmdb",
  );
  eq(
    findDiscoverLibraryRow(
      libraryRef({ tmdbId: 0, imdbId: null, mediaType: "movie" }),
      ITEMS,
    ),
    undefined,
    "tmdb id 0 matches nothing",
  );
  eq(
    findDiscoverLibraryRow(
      libraryRef({ tmdbId: 100, imdbId: null, mediaType: "movie" }),
      [tv100],
    ),
    undefined,
    "tmdb match respects media type",
  );
  eq(
    findDiscoverLibraryRow(
      libraryRef({
        tmdbId: 0,
        imdbId: null,
        mediaType: "movie",
        title: "Same Title",
        year: 2001,
      }),
      ITEMS,
    ),
    undefined,
    "resolver never falls back to title matching",
  );
  eq(
    resolveDiscoverLibraryId(
      libraryRef({
        inLibraryId: 99,
        tmdbId: 100,
        imdbId: "tt0100",
        mediaType: "movie",
      }),
      ITEMS,
    ),
    99,
    "resolve preserves an explicit id even when the row is absent",
  );
  eq(
    resolveDiscoverLibraryId(
      libraryRef({ tmdbId: 0, imdbId: "tt0200", mediaType: "movie" }),
      ITEMS,
    ),
    13,
    "resolve finds a row by identity",
  );
  eq(
    resolveDiscoverLibraryId(
      libraryRef({ tmdbId: 0, imdbId: null, mediaType: "movie" }),
      ITEMS,
    ),
    null,
    "resolve returns null for a missing identity",
  );
}

// ----- menu models --------------------------------------------------------

function modelSummary(model) {
  return {
    libraryId: model.libraryId,
    hasRow: model.libraryItem != null,
    hasDiscover: model.discoverItem != null,
    identity: model.identity,
    director: model.director,
    genres: model.genres,
    runtime: model.runtime,
    trackStatus:
      model.trackStatus === undefined ? "undefined" : model.trackStatus,
    wantToWatch: model.wantToWatch,
    plannedPriority: model.plannedPriority,
    tier: model.tier,
    isFavorite: model.isFavorite,
    watchStatus: model.watchStatus,
    posterLocalPath: model.posterLocalPath,
    fileCount: model.fileCount,
  };
}

{
  const model = mediaMenuModelFromLibrary(movie100, discoverItem());
  eq(
    modelSummary(model),
    {
      libraryId: 11,
      hasRow: true,
      hasDiscover: true,
      identity: {
        tmdbId: 100,
        imdbId: "tt0100",
        mediaType: "movie",
        title: "Library Movie",
        year: 2001,
        overview: "Library overview",
      },
      director: "Lib Director",
      genres: ["Drama"],
      runtime: 120,
      trackStatus: "completed",
      wantToWatch: false,
      plannedPriority: null,
      tier: "favorite",
      isFavorite: true,
      watchStatus: "watched",
      posterLocalPath: "/posters/lib.jpg",
      fileCount: 2,
    },
    "library menu model uses the row",
  );
  ok(model.libraryItem === movie100, "library menu model keeps the row reference");
  eq(model.discoverItem, discoverItem(), "library menu model keeps the discover item");

  const rawModel = mediaMenuModelFromLibrary(
    mediaItem({
      id: 15,
      track_status: undefined,
      want_to_watch: undefined,
      planned_priority: "high",
      tier: undefined,
      is_favorite: undefined,
      file_count: 0,
    }),
  );
  ok(
    "trackStatus" in rawModel && rawModel.trackStatus === undefined,
    "library menu model preserves raw undefined track_status",
  );
  eq(rawModel.wantToWatch, false, "library menu model defaults want_to_watch");
  eq(rawModel.plannedPriority, "high", "library menu model keeps planned priority");
  eq(rawModel.tier, null, "library menu model normalizes missing tier");
  eq(rawModel.isFavorite, false, "library menu model defaults is_favorite");
  eq(rawModel.fileCount, 0, "library menu model keeps zero file count");
  eq(rawModel.discoverItem, null, "library menu model without discover item");
}

{
  const disc = discoverItem({ in_library_id: null });
  const model = mediaMenuModelFromDiscover(disc, ITEMS);
  eq(
    modelSummary(model),
    {
      libraryId: 11,
      hasRow: true,
      hasDiscover: true,
      identity: {
        tmdbId: 100,
        imdbId: "tt0100",
        mediaType: "movie",
        title: "Library Movie",
        year: 2001,
        overview: "Library overview",
      },
      director: "Lib Director",
      genres: ["Drama"],
      runtime: 120,
      trackStatus: "completed",
      wantToWatch: false,
      plannedPriority: null,
      tier: "favorite",
      isFavorite: true,
      watchStatus: "watched",
      posterLocalPath: "/posters/lib.jpg",
      fileCount: 2,
    },
    "discover item with matching row uses the row fields",
  );
  ok(model.libraryItem === movie100, "resolved discover model carries the row");
  ok(model.discoverItem === disc, "resolved discover model keeps the discover item");
}

{
  const disc = discoverItem({
    tmdb_id: 777,
    imdb_id: "tt0777",
    media_type: "tv",
    title: "Solo Show",
    year: 2020,
    director: "Solo Dir",
    genres: ["Mystery"],
    runtime: 45,
    overview: "Solo overview",
    poster_url: "https://img/solo.jpg",
    track_status: null,
    want_to_watch: false,
    planned_priority: null,
    tier: null,
  });
  const model = mediaMenuModelFromDiscover(disc, ITEMS);
  eq(
    modelSummary(model),
    {
      libraryId: null,
      hasRow: false,
      hasDiscover: true,
      identity: {
        tmdbId: 777,
        imdbId: "tt0777",
        mediaType: "tv",
        title: "Solo Show",
        year: 2020,
        overview: "Solo overview",
      },
      director: "Solo Dir",
      genres: ["Mystery"],
      runtime: 45,
      trackStatus: "none",
      wantToWatch: false,
      plannedPriority: null,
      tier: null,
      isFavorite: false,
      watchStatus: "untracked",
      posterLocalPath: null,
      fileCount: 0,
    },
    "unresolved discover model uses the old synthetic defaults",
  );
  ok(model.libraryItem === null, "unresolved discover model has no row");
  ok(model.discoverItem === disc, "unresolved discover model keeps discover item");

  const planned = mediaMenuModelFromDiscover(
    discoverItem({
      tmdb_id: 778,
      imdb_id: "tt0778",
      track_status: "planned",
      want_to_watch: false,
      planned_priority: "high",
      tier: "favorite",
    }),
    ITEMS,
  );
  eq(planned.trackStatus, "planned", "discover model keeps planned status");
  eq(planned.wantToWatch, true, "planned discover status implies want_to_watch");
  eq(planned.plannedPriority, "high", "discover model keeps planned priority");
  eq(planned.tier, "favorite", "discover model keeps tier");
  eq(planned.isFavorite, true, "favorite tier marks is_favorite");

  const loved = mediaMenuModelFromDiscover(
    discoverItem({ tmdb_id: 779, imdb_id: "tt0779", tier: "loved" }),
    ITEMS,
  );
  eq(loved.isFavorite, false, "non-favorite tier is not a favorite");
}

{
  const disc = discoverItem({
    tmdb_id: 888,
    imdb_id: "tt0888",
    in_library_id: 55,
    title: "Stale",
  });
  const model = mediaMenuModelFromDiscover(disc, ITEMS);
  eq(model.libraryId, 55, "stale explicit id is kept as libraryId");
  eq(model.libraryItem, null, "stale explicit id has no row");
  ok(model.discoverItem === disc, "stale explicit id keeps discover item");
  eq(model.identity.title, "Stale", "stale explicit id identity comes from item");
  eq(model.posterLocalPath, null, "stale explicit id has no row poster");
  eq(model.fileCount, 0, "stale explicit id has no row file count");
}

{
  const disc = discoverItem({ in_library_id: null });
  const row = mediaItem({ id: 21, title: "Direct Row" });
  const fromRow = mediaMenuModelFromRequest(
    { x: 1, y: 2, item: row, discoverItem: disc },
    ITEMS,
  );
  eq(fromRow.libraryId, 21, "request with row builds the library model");
  ok(fromRow.libraryItem === row, "request with row keeps row");
  ok(fromRow.discoverItem === disc, "request with row keeps optional discover item");

  const fromDiscover = mediaMenuModelFromRequest(
    { x: 1, y: 2, item: null, discoverItem: disc },
    ITEMS,
  );
  eq(fromDiscover.libraryId, 11, "request with discover item resolves the row");

  const unresolved = mediaMenuModelFromRequest(
    {
      x: 1,
      y: 2,
      item: null,
      discoverItem: discoverItem({ tmdb_id: 9999, imdb_id: "tt9999" }),
    },
    ITEMS,
  );
  eq(unresolved.libraryId, null, "request with unmatched discover item has no id");
  eq(unresolved.libraryItem, null, "request with unmatched discover item has no row");

  eq(
    mediaMenuModelFromRequest({ x: 1, y: 2, item: null }, ITEMS),
    null,
    "request with neither item returns null",
  );
  eq(
    mediaMenuModelFromRequest(
      { x: 1, y: 2, item: null, discoverItem: undefined },
      ITEMS,
    ),
    null,
    "request with undefined discover item returns null",
  );
}

{
  const model = mediaMenuModelFromDiscover(
    discoverItem({ tmdb_id: 777, imdb_id: "tt0777", title: "Solo" }),
    ITEMS,
  );
  eq(
    titleActionTargetFromModel(model),
    {
      libraryId: null,
      identity: {
        tmdbId: 777,
        imdbId: "tt0777",
        mediaType: "movie",
        title: "Solo",
        year: 2001,
        overview: "Discover overview",
      },
      posterLocalPath: null,
      trackStatus: "none",
      tier: null,
    },
    "title action target maps the model",
  );
  const libModel = mediaMenuModelFromLibrary(movie100);
  eq(
    titleActionTargetFromModel(libModel),
    {
      libraryId: 11,
      identity: {
        tmdbId: 100,
        imdbId: "tt0100",
        mediaType: "movie",
        title: "Library Movie",
        year: 2001,
        overview: "Library overview",
      },
      posterLocalPath: "/posters/lib.jpg",
      trackStatus: "completed",
      tier: "favorite",
    },
    "title action target maps the library model",
  );
}

// ----- track payloads -----------------------------------------------------

const IDENTITY = {
  tmdbId: 100,
  imdbId: "tt0100",
  mediaType: "movie",
  title: "Track Me",
  year: 2001,
  overview: "Track overview",
};
const BASE_PARAMS = {
  tmdbId: 100,
  imdbId: "tt0100",
  mediaType: "movie",
  title: "Track Me",
  year: 2001,
  overview: "Track overview",
};

{
  const params = discoverTrackParams(IDENTITY);
  eq(params, BASE_PARAMS, "track params include imdbId");
  eq(
    Object.keys(params),
    ["tmdbId", "imdbId", "mediaType", "title", "year", "overview"],
    "track params omit undefined seed keys",
  );
  eq(
    discoverTrackParams(IDENTITY, {
      status: "planned",
      wantToWatch: true,
      plannedPriority: undefined,
    }),
    {
      ...BASE_PARAMS,
      status: "planned",
      wantToWatch: true,
    },
    "track params include only defined seed keys",
  );
  eq(
    discoverTrackParams(IDENTITY, {
      status: "completed",
      tier: "loved",
      toggleFav: false,
    }),
    {
      ...BASE_PARAMS,
      status: "completed",
      tier: "loved",
      toggleFav: false,
    },
    "track params keep defined false and tier seed values",
  );
  eq(
    discoverTrackParams({
      tmdbId: null,
      imdbId: null,
      mediaType: "tv",
      title: "Nullable",
      year: null,
      overview: null,
    }),
    {
      tmdbId: null,
      imdbId: null,
      mediaType: "tv",
      title: "Nullable",
      year: null,
      overview: null,
    },
    "track params keep explicit null identity values",
  );
}

// ----- ensureTrackedId ----------------------------------------------------

function makeHarness(apiOverrides = {}) {
  const calls = [];
  const toasts = [];
  const state = { refreshes: 0 };
  let tierOutcome = { can_undo: false, added_episodes: [] };
  const api = {
    trackDiscoverTitle: async (params) => {
      calls.push(["trackDiscoverTitle", params]);
      return 4242;
    },
    setMediaStatus: async (id, status) => {
      calls.push(["setMediaStatus", id, status]);
      return {
        previous_status: "none",
        status,
        added_episodes: [],
        can_undo: false,
      };
    },
    setPlannedPriority: async (id, priority) => {
      calls.push(["setPlannedPriority", id, priority]);
    },
    toggleWantToWatch: async (id) => {
      calls.push(["toggleWantToWatch", id]);
      return true;
    },
    setMediaTier: async (id, tier) => {
      calls.push(["setMediaTier", id, tier]);
      return tierOutcome;
    },
    undoManualCompletion: async (id) => {
      calls.push(["undoManualCompletion", id]);
    },
    toggleFavorite: async (id) => {
      calls.push(["toggleFavorite", id]);
      return true;
    },
    clearMediaTracking: async (id) => {
      calls.push(["clearMediaTracking", id]);
    },
    ...apiOverrides,
  };
  const actions = createDiscoverTitleActions({
    api,
    refresh: async () => {
      state.refreshes += 1;
      calls.push(["refresh", state.refreshes]);
    },
    showAppToast: (input) => {
      toasts.push(input);
      calls.push(["toast", typeof input === "string" ? input : input.message]);
    },
  });
  return {
    api,
    actions,
    calls,
    toasts,
    state,
    setTierOutcome(outcome) {
      tierOutcome = outcome;
    },
    reset() {
      calls.length = 0;
      toasts.length = 0;
      state.refreshes = 0;
    },
  };
}

const LIB_TARGET = {
  libraryId: 11,
  identity: {
    tmdbId: 100,
    imdbId: "tt0100",
    mediaType: "movie",
    title: "Library Movie",
    year: 2001,
    overview: "Library overview",
  },
  posterLocalPath: "/posters/lib.jpg",
  trackStatus: "completed",
  tier: "favorite",
};
const DISC_TARGET = {
  libraryId: null,
  identity: {
    tmdbId: 777,
    imdbId: "tt0777",
    mediaType: "tv",
    title: "Solo Show",
    year: 2020,
    overview: "Solo overview",
  },
  posterLocalPath: null,
  trackStatus: "none",
  tier: null,
};
const DISC_BASE = {
  tmdbId: 777,
  imdbId: "tt0777",
  mediaType: "tv",
  title: "Solo Show",
  year: 2020,
  overview: "Solo overview",
};

{
  const h = makeHarness();
  eq(
    await ensureTrackedId(h.api, { libraryId: 11, identity: LIB_TARGET.identity }),
    11,
    "ensureTrackedId returns an existing library id",
  );
  eq(h.calls.length, 0, "ensureTrackedId does not call the backend for an existing id");

  await rejects(
    () =>
      ensureTrackedId(h.api, {
        libraryId: null,
        identity: { ...IDENTITY, tmdbId: 0, imdbId: null },
      }),
    "Missing metadata ID",
    "ensureTrackedId rejects a zero tmdb id without imdb",
  );
  await rejects(
    () =>
      ensureTrackedId(h.api, {
        libraryId: null,
        identity: { ...IDENTITY, tmdbId: null, imdbId: null },
      }),
    "Missing metadata ID",
    "ensureTrackedId rejects a null tmdb id without imdb",
  );
  eq(h.calls.length, 0, "rejected ensureTrackedId never calls the backend");

  eq(
    await ensureTrackedId(
      h.api,
      { libraryId: null, identity: IDENTITY },
      { status: "planned", wantToWatch: true },
    ),
    4242,
    "ensureTrackedId returns the tracked id",
  );
  eq(
    h.calls,
    [
      [
        "trackDiscoverTitle",
        {
          ...BASE_PARAMS,
          status: "planned",
          wantToWatch: true,
        },
      ],
    ],
    "ensureTrackedId sends the seeded track payload",
  );

  h.reset();
  eq(
    await ensureTrackedId(h.api, {
      libraryId: null,
      identity: { ...IDENTITY, tmdbId: 0, imdbId: "tt0999" },
    }),
    4242,
    "ensureTrackedId tracks an imdb-only title",
  );
  eq(
    h.calls[0][1],
    {
      tmdbId: 0,
      imdbId: "tt0999",
      mediaType: "movie",
      title: "Track Me",
      year: 2001,
      overview: "Track overview",
    },
    "ensureTrackedId without seed omits status and wantToWatch",
  );
}

// ----- action factory -----------------------------------------------------

{
  const h = makeHarness();
  await h.actions.setTrackStatus(LIB_TARGET, "in_progress");
  eq(
    h.calls,
    [
      ["setMediaStatus", 11, "in_progress"],
      ["refresh", 1],
    ],
    "library setTrackStatus calls setMediaStatus then refresh",
  );

  h.reset();
  await h.actions.setTrackStatus(DISC_TARGET, "in_progress");
  eq(
    h.calls,
    [
      [
        "trackDiscoverTitle",
        { ...DISC_BASE, status: "in_progress" },
      ],
      ["refresh", 1],
    ],
    "discover setTrackStatus tracks then refreshes",
  );
}

{
  const h = makeHarness();
  await h.actions.toggleWantToWatch(LIB_TARGET);
  eq(
    h.calls,
    [
      ["toggleWantToWatch", 11],
      ["refresh", 1],
    ],
    "library toggleWantToWatch calls toggleWantToWatch then refresh",
  );

  h.reset();
  await h.actions.toggleWantToWatch(DISC_TARGET);
  eq(
    h.calls,
    [
      [
        "trackDiscoverTitle",
        { ...DISC_BASE, status: "planned", wantToWatch: true },
      ],
      ["refresh", 1],
    ],
    "discover toggleWantToWatch tracks planned then refreshes",
  );
}

{
  const h = makeHarness();
  await h.actions.setPlannedPriority(LIB_TARGET, "high");
  eq(
    h.calls,
    [
      ["setPlannedPriority", 11, "high"],
      ["refresh", 1],
    ],
    "library setPlannedPriority calls setPlannedPriority then refresh",
  );

  h.reset();
  await h.actions.setPlannedPriority(LIB_TARGET, null);
  eq(
    h.calls,
    [
      ["setPlannedPriority", 11, null],
      ["refresh", 1],
    ],
    "library setPlannedPriority passes null priority",
  );

  h.reset();
  await h.actions.setPlannedPriority(DISC_TARGET, "high");
  eq(
    h.calls,
    [
      [
        "trackDiscoverTitle",
        {
          ...DISC_BASE,
          status: "planned",
          wantToWatch: true,
          plannedPriority: "high",
        },
      ],
      ["refresh", 1],
    ],
    "discover setPlannedPriority tracks planned with priority then refreshes",
  );

  h.reset();
  await h.actions.setPlannedPriority(DISC_TARGET, null);
  eq(
    h.calls,
    [["refresh", 1]],
    "discover setPlannedPriority with null priority only refreshes",
  );
}

{
  const h = makeHarness();
  h.setTierOutcome({
    can_undo: false,
    added_episodes: [{ season_number: 1, episode_number: 1 }],
  });
  await h.actions.setTier(LIB_TARGET, "loved");
  eq(
    h.calls,
    [
      ["setMediaTier", 11, "loved"],
      ["refresh", 1],
    ],
    "library setTier without undo refreshes once",
  );
  eq(h.toasts.length, 0, "library setTier without can_undo shows no toast");

  h.reset();
  h.setTierOutcome({
    can_undo: true,
    added_episodes: [
      { season_number: 1, episode_number: 1 },
      { season_number: 1, episode_number: 2 },
      { season_number: 1, episode_number: 3 },
    ],
  });
  await h.actions.setTier(LIB_TARGET, "loved");
  eq(
    h.calls,
    [
      ["setMediaTier", 11, "loved"],
      ["refresh", 1],
      ["toast", "Rated Loved - Marked Completed, 3 episodes ticked"],
    ],
    "library setTier with undo refreshes then shows the toast",
  );
  eq(h.toasts.length, 1, "library setTier shows one app toast");
  const toast = h.toasts[0];
  eq(toast.actionLabel, "Undo", "rate toast has the Undo action label");
  eq(toast.durationMs, 8000, "rate toast lasts 8 seconds");
  await toast.onAction();
  eq(
    h.calls.slice(3),
    [
      ["undoManualCompletion", 11],
      ["refresh", 2],
    ],
    "rate toast Undo undoes completion then refreshes",
  );

  h.reset();
  h.setTierOutcome({ can_undo: true, added_episodes: [] });
  await h.actions.setTier(LIB_TARGET, "liked");
  eq(
    h.calls[2],
    ["toast", "Rated Liked - Marked Completed, 0 episodes ticked"],
    "rate toast pluralizes zero episodes",
  );

  h.reset();
  h.setTierOutcome({
    can_undo: true,
    added_episodes: [{ season_number: 1, episode_number: 1 }],
  });
  await h.actions.setTier(LIB_TARGET, "mixed");
  eq(
    h.calls[2],
    ["toast", "Rated Mixed - Marked Completed, 1 episode ticked"],
    "rate toast uses singular for one episode",
  );

  h.reset();
  h.setTierOutcome({ can_undo: true, added_episodes: [] });
  await h.actions.setTier(LIB_TARGET, null);
  eq(h.toasts.length, 0, "library setTier with null tier shows no undo toast");

  h.reset();
  h.api.undoManualCompletion = async (id) => {
    h.calls.push(["undoManualCompletion", id]);
    throw new Error("boom");
  };
  h.setTierOutcome({
    can_undo: true,
    added_episodes: [{ season_number: 1, episode_number: 1 }],
  });
  await h.actions.setTier(LIB_TARGET, "loved");
  await h.toasts[0].onAction();
  eq(
    h.calls,
    [
      ["setMediaTier", 11, "loved"],
      ["refresh", 1],
      ["toast", "Rated Loved - Marked Completed, 1 episode ticked"],
      ["undoManualCompletion", 11],
    ],
    "rate undo swallows errors and skips its refresh",
  );

  h.reset();
  await h.actions.setTier(DISC_TARGET, "loved");
  eq(
    h.calls,
    [
      [
        "trackDiscoverTitle",
        { ...DISC_BASE, status: "completed", tier: "loved" },
      ],
      ["refresh", 1],
    ],
    "discover setTier tracks completed with tier then refreshes",
  );

  h.reset();
  await h.actions.setTier(DISC_TARGET, null);
  eq(
    h.calls,
    [["refresh", 1]],
    "discover setTier with null tier only refreshes",
  );
}

{
  const h = makeHarness();
  await h.actions.toggleFavorite(LIB_TARGET);
  eq(
    h.calls,
    [
      ["toggleFavorite", 11],
      ["refresh", 1],
    ],
    "library toggleFavorite calls toggleFavorite then refresh",
  );

  h.reset();
  await h.actions.toggleFavorite(DISC_TARGET);
  eq(h.calls, [], "discover toggleFavorite is a no-op");
  eq(h.state.refreshes, 0, "discover toggleFavorite does not refresh");
}

{
  const h = makeHarness();
  await h.actions.clearTracking(LIB_TARGET);
  eq(
    h.calls,
    [
      ["clearMediaTracking", 11],
      ["refresh", 1],
      ["toast", "Tracking cleared"],
    ],
    "library clearTracking clears, refreshes then toasts",
  );
  eq(h.toasts[0], "Tracking cleared", "clearTracking toast is a plain string");

  h.reset();
  await h.actions.clearTracking(DISC_TARGET);
  eq(h.calls, [], "discover clearTracking is a no-op");
  eq(h.state.refreshes, 0, "discover clearTracking does not refresh");
}

{
  const h = makeHarness();
  eq(
    await h.actions.logEntry(LIB_TARGET),
    {
      mediaItemId: 11,
      mediaType: "movie",
      title: "Library Movie",
      year: 2001,
      posterLocalPath: "/posters/lib.jpg",
      currentStatus: "completed",
      currentTier: "favorite",
    },
    "library logEntry returns the row snapshot without tracking",
  );
  eq(h.calls, [], "library logEntry does not call the backend or refresh");

  h.reset();
  const discoverResult = await h.actions.logEntry({
    ...DISC_TARGET,
    trackStatus: "planned",
    tier: "liked",
  });
  eq(
    h.calls,
    [
      ["trackDiscoverTitle", DISC_BASE],
      ["refresh", 1],
    ],
    "discover logEntry tracks first, then refreshes",
  );
  eq(
    discoverResult,
    {
      mediaItemId: 4242,
      mediaType: "tv",
      title: "Solo Show",
      year: 2020,
      posterLocalPath: null,
      currentStatus: "planned",
      currentTier: "liked",
    },
    "discover logEntry returns the pre-track snapshot",
  );

  h.reset();
  const rawResult = await h.actions.logEntry({
    libraryId: 30,
    identity: LIB_TARGET.identity,
    posterLocalPath: null,
    trackStatus: undefined,
    tier: null,
  });
  eq(rawResult.mediaItemId, 30, "library logEntry keeps a row id without tracking");
  ok(
    "currentStatus" in rawResult && rawResult.currentStatus === undefined,
    "library logEntry preserves raw undefined track status",
  );
  eq(h.calls, [], "library logEntry with raw status still skips tracking");
}

{
  const h = makeHarness();
  eq(
    h.actions.addToListTarget(LIB_TARGET),
    {
      items: [{ media_item_id: 11, title: "Library Movie" }],
      titleLabel: "Library Movie",
    },
    "library addToListTarget uses a media item row",
  );
  eq(
    h.actions.addToListTarget(DISC_TARGET),
    {
      items: [
        {
          tmdb_id: 777,
          media_type: "tv",
          title: "Solo Show",
          year: 2020,
          overview: "Solo overview",
        },
      ],
      titleLabel: "Solo Show",
    },
    "discover addToListTarget uses tmdb item fields",
  );
  eq(h.calls.length, 0, "addToListTarget never calls the backend");
}

console.log(`Discover title resolver checks passed (${passed}).`);
