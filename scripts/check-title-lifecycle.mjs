// Title lifecycle pure intents check (no test runner needed).
// Usage: npm run check:title-lifecycle
import {
  ALL_ENTRIES_KEY,
  CUSTOM_TITLE_DELETED_MESSAGE,
  DIARY_KEY,
  DISCOVER_MEDIA_KEY,
  ENTRIES_KEY,
  FILTER_OPTIONS_KEY,
  MEDIA_LIST_KEY,
  NOTIFY_REMOVED_MESSAGE,
  QBT_TORRENTS_KEY,
  REMOVED_FROM_LIBRARY_ENTRIES_MESSAGE,
  REMOVED_FROM_LIBRARY_MESSAGE,
  TITLE_AVAILABILITY_KEY,
  TORRENT_DELETE_FILES_MESSAGE,
  TORRENT_KEEP_FILES_MESSAGE,
  TRACKING_CLEARED_MESSAGE,
  UNDO_TOAST_DURATION_MS,
  UNIFIED_DIARY_KEY,
  WANT_TO_DOWNLOAD_KEY,
  clearTrackingGoneKeys,
  createTitleLifecycle,
  customTitleDeleteKeys,
  discoverTrackKeys,
  diskDeleteGoneKeys,
  diskDeleteKeys,
  diskDeleteToast,
  ensureTrackedKeys,
  errorText,
  fixMatchAppliedKeys,
  manualCompleteUndoMessage,
  markTitleAvailableIfNeeded,
  mediaDetailKey,
  notifyKeys,
  notifyToggleMessage,
  rateUndoMessage,
  removeFromLibraryKeys,
  removeFromLibraryMessage,
  shouldClearStreamForTorrent,
  shouldUpdateMood,
  titleAvailabilityKey,
  titleRefreshKeys,
  torrentRemovalMessage,
  watchedEpisodesKey,
} from "../src/components/media-detail/titleLifecycle.ts";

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
function eqIncludes(actual, expected, label) {
  if (!actual.includes(expected)) {
    console.error(`FAIL ${label}\n  expected to include ${JSON.stringify(expected)}\n  actual ${JSON.stringify(actual)}`);
    process.exit(1);
  }
  passed += 1;
}
async function rejects(fn, label) {
  let threw = false;
  try {
    await fn();
  } catch {
    threw = true;
  }
  eq(threw, true, label);
}

// ----- query keys and invalidation sets ------------------------------------
eq(MEDIA_LIST_KEY, ["media-list"], "media-list key");
eq(FILTER_OPTIONS_KEY, ["filter-options"], "filter-options key");
eq(TITLE_AVAILABILITY_KEY, ["title-availability"], "title-availability key");
eq(WANT_TO_DOWNLOAD_KEY, ["want-to-download"], "want-to-download key");
eq(DISCOVER_MEDIA_KEY, ["discover-media"], "discover-media key");
eq(QBT_TORRENTS_KEY, ["qbt-torrents"], "qbt-torrents key");
eq(DIARY_KEY, ["diary"], "diary key");
eq(ENTRIES_KEY, ["entries"], "entries key");
eq(UNIFIED_DIARY_KEY, ["unified-diary"], "unified-diary key");
eq(ALL_ENTRIES_KEY, ["all-entries"], "all-entries key");
eq(mediaDetailKey(5), ["media-detail", 5], "media-detail key");
eq(watchedEpisodesKey(5), ["watched-episodes", 5], "watched-episodes key");
eq(titleAvailabilityKey("tv", 99), ["title-availability", "tv", 99], "title-availability key tv");
eq(titleAvailabilityKey("movie", 99), ["title-availability", "movie", 99], "title-availability key movie");

eq(
  titleRefreshKeys(5),
  [
    ["media-detail", 5],
    ["watched-episodes", 5],
    ["media-list"],
    ["filter-options"],
  ],
  "refresh keys with id",
);
eq(
  titleRefreshKeys(null),
  [["media-list"], ["filter-options"]],
  "refresh keys without id",
);
eq(clearTrackingGoneKeys(), [["media-list"], ["filter-options"]], "clear tracking gone keys");
eq(
  diskDeleteKeys(7),
  [
    ["media-list"],
    ["filter-options"],
    ["qbt-torrents"],
    ["media-detail", 7],
    ["diary"],
    ["entries"],
    ["unified-diary"],
    ["all-entries"],
  ],
  "disk delete keys",
);
eq(diskDeleteGoneKeys(), [["media-list"]], "disk delete gone keys");
eq(
  removeFromLibraryKeys(7),
  [
    ["media-list"],
    ["filter-options"],
    ["media-detail", 7],
    ["ignored-paths"],
    ["person"],
    ["local-people-search"],
    ["director-avatars"],
    ["media-entries", 7],
    ["diary"],
    ["entries"],
    ["unified-diary"],
    ["all-entries"],
    ["custom-lists"],
    ["custom-list-detail"],
    ["lists-for-media"],
    ["want-to-download"],
    ["title-availability"],
    ["discover-media"],
  ],
  "remove from library keys",
);
const fixMatchTail = [
  ["person"],
  ["local-people-search"],
  ["director-avatars"],
  ["diary"],
  ["entries"],
  ["unified-diary"],
  ["all-entries"],
  ["custom-lists"],
  ["custom-list-detail"],
  ["lists-for-media"],
  ["want-to-download"],
  ["title-availability"],
  ["discover-media"],
];
eq(
  fixMatchAppliedKeys(7, 7),
  [
    ["media-list"],
    ["filter-options"],
    ["media-detail", 7],
    ["watched-episodes", 7],
    ["media-entries", 7],
    ...fixMatchTail,
  ],
  "fix match keys keep id",
);
eq(
  fixMatchAppliedKeys(7),
  [
    ["media-list"],
    ["filter-options"],
    ["media-detail", 7],
    ["watched-episodes", 7],
    ["media-entries", 7],
    ...fixMatchTail,
  ],
  "fix match keys without final id",
);
eq(
  fixMatchAppliedKeys(7, 9),
  [
    ["media-list"],
    ["filter-options"],
    ["media-detail", 7],
    ["watched-episodes", 7],
    ["media-entries", 7],
    ["media-detail", 9],
    ["watched-episodes", 9],
    ["media-entries", 9],
    ...fixMatchTail,
  ],
  "fix match keys include merged target id",
);
// Entry views must refresh after a match so the renamed title shows there too.
const fixKeys = JSON.stringify(fixMatchAppliedKeys(7, 9));
for (const key of [["diary"], ["entries"], ["unified-diary"], ["all-entries"], ["media-entries", 7], ["media-entries", 9]]) {
  eq(fixKeys.includes(JSON.stringify(key)), true, `fix match refreshes ${JSON.stringify(key)}`);
}
eq(
  customTitleDeleteKeys(7),
  [
    ["media-list"],
    ["filter-options"],
    ["media-detail", 7],
    ["person"],
    ["local-people-search"],
    ["director-avatars"],
    ["diary"],
    ["entries"],
    ["unified-diary"],
    ["all-entries"],
  ],
  "custom title delete keys",
);
eq(
  discoverTrackKeys(3),
  [["media-list"], ["title-availability"], ["media-detail", 3]],
  "discover track keys",
);
eq(
  notifyKeys(),
  [["want-to-download"], ["title-availability"], ["discover-media"]],
  "notify keys",
);
eq(
  ensureTrackedKeys(),
  [["media-list"], ["title-availability"]],
  "ensure tracked keys",
);

// ----- copy, messages and outcome builders ---------------------------------
eq(TRACKING_CLEARED_MESSAGE, "Tracking cleared", "cleared copy");
eq(TORRENT_KEEP_FILES_MESSAGE, "Removed from Downloads (files kept)", "keep files copy");
eq(TORRENT_DELETE_FILES_MESSAGE, "Deleted torrent and downloaded files", "delete files copy");
eq(NOTIFY_REMOVED_MESSAGE, "Removed from Notifying", "notify removed copy");
eq(CUSTOM_TITLE_DELETED_MESSAGE, "Custom movie deleted", "custom title deleted copy");
eq(REMOVED_FROM_LIBRARY_MESSAGE, "Removed from library", "remove from library copy");
eq(
  REMOVED_FROM_LIBRARY_ENTRIES_MESSAGE,
  "Removed from library and deleted related entries",
  "remove from library with entries copy",
);
eq(removeFromLibraryMessage(false), REMOVED_FROM_LIBRARY_MESSAGE, "remove message keeps entries");
eq(removeFromLibraryMessage(true), REMOVED_FROM_LIBRARY_ENTRIES_MESSAGE, "remove message deletes entries");
eq(UNDO_TOAST_DURATION_MS, 8000, "undo toast duration");
eq(errorText(new Error("boom")), "boom", "errorText Error");
eq(errorText("plain"), "plain", "errorText string");
eq(errorText(42), "42", "errorText number");
eq(errorText(null), "null", "errorText null");
eq(manualCompleteUndoMessage(1), "Marked Completed — 1 episode ticked", "manual undo one");
eq(manualCompleteUndoMessage(3), "Marked Completed — 3 episodes ticked", "manual undo many");
eq(rateUndoMessage("Loved", 1), "Rated Loved - Marked Completed, 1 episode ticked", "rate undo one");
eq(rateUndoMessage("Favorite", 2), "Rated Favorite - Marked Completed, 2 episodes ticked", "rate undo many");
eq(torrentRemovalMessage(false), TORRENT_KEEP_FILES_MESSAGE, "torrent removal keep");
eq(torrentRemovalMessage(true), TORRENT_DELETE_FILES_MESSAGE, "torrent removal delete");
eq(notifyToggleMessage(true, "tv"), "Removed from Notifying", "notify off tv");
eq(notifyToggleMessage(true, "movie"), "Removed from Notifying", "notify off movie");
eq(
  notifyToggleMessage(false, "tv"),
  "Added to Notifying — you will be notified for new episodes",
  "notify on tv",
);
eq(
  notifyToggleMessage(false, "movie"),
  "Added to Notifying — you will be notified when available",
  "notify on movie",
);
eq(
  diskDeleteToast({ deleted_files: 1, failed: [] }),
  "Deleted 1 file from disk",
  "disk toast one file",
);
eq(
  diskDeleteToast({ deleted_files: 3, failed: [] }),
  "Deleted 3 files from disk",
  "disk toast many files",
);
eq(
  diskDeleteToast({ deleted_files: 0, failed: [] }),
  "Deleted 0 files from disk",
  "disk toast zero files",
);
eq(
  diskDeleteToast({ deleted_files: 2, failed: ["a.mkv", "b.srt"] }),
  {
    message: "Deleted files from disk, but 2 file(s) could not be deleted: a.mkv",
    variant: "error",
    durationMs: 8000,
  },
  "disk toast failure",
);

// ----- pure policies -------------------------------------------------------
eq(shouldUpdateMood("light", "heavy"), true, "mood changes");
eq(shouldUpdateMood("light", "light"), false, "mood same");
eq(shouldClearStreamForTorrent(undefined, "abc"), false, "stream hash missing");
eq(shouldClearStreamForTorrent("abc", "abc"), true, "stream hash exact");
eq(shouldClearStreamForTorrent("abc", "ABC"), true, "stream hash target lowercased");
eq(shouldClearStreamForTorrent("ABC", "abc"), false, "stream hash session compared as-is");

// markTitleAvailableIfNeeded
{
  const events = [];
  const store = new Map();
  const queryClient = {
    getQueryData(key) {
      events.push(["get", JSON.stringify(key)]);
      return store.get(JSON.stringify(key));
    },
    setQueryData(key, value) {
      events.push(["set", JSON.stringify(key), value]);
      store.set(JSON.stringify(key), value);
      return value;
    },
  };
  const api = {
    markTitleAvailable(...args) {
      events.push(["mark", ...args]);
      return Promise.resolve();
    },
  };
  markTitleAvailableIfNeeded(queryClient, api, "tv", 12);
  eq(
    events,
    [
      ["get", '["title-availability","tv",12]'],
      ["set", '["title-availability","tv",12]', true],
      ["mark", "tv", 12],
    ],
    "mark available writes cache then fires api",
  );
  eq(store.get('["title-availability","tv",12]'), true, "mark available cache value");
  eq(events.length, 3, "mark available event count");
  markTitleAvailableIfNeeded(queryClient, api, "tv", 12);
  eq(
    events.slice(3),
    [
      ["get", '["title-availability","tv",12]'],
      ["mark", "tv", 12],
    ],
    "mark available skips write when already true",
  );
  const rejectingApi = {
    markTitleAvailable() {
      return Promise.reject(new Error("offline"));
    },
  };
  markTitleAvailableIfNeeded(queryClient, rejectingApi, "movie", 13);
  await Promise.resolve();
  eq(true, true, "mark available swallows rejection");
}

// ----- lifecycle harness ---------------------------------------------------
function makeHarness(overrides = {}) {
  const calls = [];
  const invalidated = [];
  const localToasts = [];
  const appToasts = [];
  const store = new Map();
  const state = {
    streamHash: undefined,
    effectiveMediaId: 42,
    isInWishlist: false,
    identity: {
      tmdbId: 100,
      imdbId: "tt100",
      mediaType: "tv",
      title: "Show",
      year: 2020,
      overview: "Plot",
    },
    closeCount: 0,
    backCount: 0,
    clearStreamCount: 0,
    trackedIds: [],
  };

  const baseApi = {
    clearMediaTracking: async (id) => {
      calls.push(["clearMediaTracking", id]);
      return {};
    },
    getMediaDetail: async (id) => {
      calls.push(["getMediaDetail", id]);
      return {};
    },
    completeTitleManually: async (id, options) => {
      calls.push(["completeTitleManually", id, options]);
      return { added_episodes: [1, 2], can_undo: true };
    },
    undoManualCompletion: async (id) => {
      calls.push(["undoManualCompletion", id]);
      return {};
    },
    setMediaStatus: async (id, status, options) => {
      calls.push(["setMediaStatus", id, status, options]);
      return {};
    },
    toggleWantToWatch: async (id, priority) => {
      calls.push(["toggleWantToWatch", id, priority]);
      return {};
    },
    setPlannedPriority: async (id, priority) => {
      calls.push(["setPlannedPriority", id, priority]);
      return {};
    },
    setMediaTier: async (id, tier) => {
      calls.push(["setMediaTier", id, tier]);
      return { added_episodes: [1], can_undo: false };
    },
    setMood: async (id, mood) => {
      calls.push(["setMood", id, mood]);
      return {};
    },
    trackDiscoverTitle: async (params) => {
      calls.push(["trackDiscoverTitle", params]);
      return 77;
    },
    qbtDeleteTorrents: async (hashes, deleteFiles) => {
      calls.push(["qbtDeleteTorrents", hashes, deleteFiles]);
      return {};
    },
    deleteMediaFromDisk: async (ids) => {
      calls.push(["deleteMediaFromDisk", ids]);
      return { deleted_files: 2, failed: [] };
    },
    deleteCustomTitle: async (id) => {
      calls.push(["deleteCustomTitle", id]);
      return {};
    },
    removeMediaItems: async (ids, ignoreFiles, deleteEntries) => {
      calls.push(["removeMediaItems", ids, ignoreFiles, deleteEntries]);
      return {};
    },
    addWantToDownload: async (params) => {
      calls.push(["addWantToDownload", params]);
      return {};
    },
    removeWantToDownload: async (tmdbId, mediaType) => {
      calls.push(["removeWantToDownload", tmdbId, mediaType]);
      return {};
    },
    markTitleAvailable: async (mediaType, tmdbId) => {
      calls.push(["markTitleAvailable", mediaType, tmdbId]);
      return {};
    },
  };
  const api = { ...baseApi, ...(overrides.api ?? {}) };

  const queryClient = {
    invalidateQueries: async ({ queryKey }) => {
      calls.push(["invalidate", ...queryKey]);
      invalidated.push(queryKey);
    },
    getQueryData: (key) => store.get(JSON.stringify(key)),
    setQueryData: (key, value) => {
      calls.push(["setQueryData", ...key]);
      store.set(JSON.stringify(key), value);
      return value;
    },
  };

  const lifecycle = createTitleLifecycle({
    api,
    queryClient,
    showToast: (input) => {
      localToasts.push(input);
      calls.push([
        "localToast",
        typeof input === "string" ? input : input.message,
      ]);
    },
    showAppToast: (input) => {
      appToasts.push(input);
      calls.push([
        "appToast",
        typeof input === "string" ? input : input.message,
      ]);
    },
    clearStream: () => {
      state.clearStreamCount += 1;
      calls.push(["clearStream"]);
    },
    getStreamHash: () => state.streamHash,
    getEffectiveMediaId: () => state.effectiveMediaId,
    isInWishlist: state.isInWishlist,
    onBack: () => {
      state.backCount += 1;
      calls.push(["onBack"]);
    },
    setTrackedLibraryId: (id) => {
      state.trackedIds.push(id);
      calls.push(["setTrackedLibraryId", id]);
    },
    getDiscoverIdentity: () => state.identity,
    ...(overrides.deps ?? {}),
  });

  const stateRef = {
    ...state,
    localToasts,
    appToasts,
  };

  return {
    api,
    lifecycle,
    calls,
    invalidated,
    localToasts,
    appToasts,
    store,
    state,
    stateRef,
  };
}

const TORRENT = {
  hash: "ABCDEF",
  name: "Show.S01",
  progress: 1,
  state: "seeding",
  save_path: "C:\\Downloads",
  size: 100,
  downloaded: 100,
  upload_speed: 0,
  download_speed: 0,
  eta: null,
  category: null,
  tags: [],
  added_on: 0,
  completion_on: 0,
  ratio: 0,
  content_path: null,
};

// ----- refresh / ensureTrackedMediaId --------------------------------------
{
  const h = makeHarness();
  await h.lifecycle.refresh();
  eq(h.invalidated, titleRefreshKeys(42), "refresh invalidates detail/watched then lists");
  h.state.effectiveMediaId = null;
  h.invalidated.length = 0;
  await h.lifecycle.refresh();
  eq(h.invalidated, [["media-list"], ["filter-options"]], "refresh without id");
}
{
  const h = makeHarness();
  eq(await h.lifecycle.ensureTrackedMediaId(), 42, "ensure returns existing id");
  eq(h.calls, [], "ensure existing makes no calls");

  h.state.effectiveMediaId = null;
  h.state.identity = { ...h.state.identity, tmdbId: 0, imdbId: null };
  eq(await h.lifecycle.ensureTrackedMediaId(), null, "ensure rejects zero tmdb without imdb");
  h.state.identity = { ...h.state.identity, tmdbId: -1, imdbId: null };
  eq(await h.lifecycle.ensureTrackedMediaId(), null, "ensure rejects negative tmdb without imdb");
  eq(h.calls, [], "ensure invalid identity makes no calls");

  h.state.identity = { ...h.state.identity, tmdbId: null, imdbId: "tt9" };
  eq(await h.lifecycle.ensureTrackedMediaId(), 77, "ensure tracks imdb-only title");
  eq(
    h.calls,
    [
      ["trackDiscoverTitle", h.state.identity],
      ["invalidate", "media-list"],
      ["invalidate", "title-availability"],
    ],
    "ensure tracks then invalidates",
  );
  eq(h.state.trackedIds, [], "ensure does not set tracked library id");
}

// ----- toggleNotify --------------------------------------------------------
{
  const h = makeHarness();
  h.state.identity = { ...h.state.identity, tmdbId: null };
  await h.lifecycle.toggleNotify();
  eq(h.calls, [], "notify no tmdb no calls");
}
{
  const h = makeHarness();
  h.state.identity = { ...h.state.identity, tmdbId: 0 };
  await h.lifecycle.toggleNotify();
  eq(h.calls, [], "notify falsy tmdb no calls");
}
{
  const h = makeHarness({ deps: { isInWishlist: true } });
  await h.lifecycle.toggleNotify();
  eq(h.calls[0], ["removeWantToDownload", 100, "tv"], "notify removes wishlist row");
  eq(h.localToasts, ["Removed from Notifying"], "notify removal toast");
  eq(h.appToasts, [], "notify removal uses local toast");
  eq(h.invalidated, notifyKeys(), "notify removal invalidations");
  eq(h.calls.at(-1), ["invalidate", "discover-media"], "notify removal last invalidation");
}
{
  const h = makeHarness();
  await h.lifecycle.toggleNotify();
  eq(
    h.calls[0],
    [
      "addWantToDownload",
      {
        tmdbId: 100,
        mediaType: "tv",
        title: "Show",
        year: 2020,
        overview: "Plot",
      },
    ],
    "notify adds tv row",
  );
  eq(
    h.localToasts,
    ["Added to Notifying — you will be notified for new episodes"],
    "notify added tv toast",
  );
  eq(h.invalidated, notifyKeys(), "notify added invalidations");
}
{
  const h = makeHarness();
  h.state.identity = { ...h.state.identity, mediaType: "movie" };
  await h.lifecycle.toggleNotify();
  eq(
    h.localToasts,
    ["Added to Notifying — you will be notified when available"],
    "notify added movie toast",
  );
}
{
  const h = makeHarness({
    api: {
      addWantToDownload: async () => {
        throw new Error("notify failed");
      },
    },
  });
  await h.lifecycle.toggleNotify();
  eq(h.localToasts, ["notify failed"], "notify error toast");
  eq(h.appToasts, [], "notify error local only");
  eq(h.invalidated, [], "notify error no invalidation");
}

// ----- setTitleStatus ------------------------------------------------------
{
  const h = makeHarness();
  await h.lifecycle.setTitleStatus(9, "none");
  eq(
    h.calls,
    [
      ["clearMediaTracking", 9],
      ["appToast", "Tracking cleared"],
      ["getMediaDetail", 9],
      ["invalidate", "media-detail", 42],
      ["invalidate", "watched-episodes", 42],
      ["invalidate", "media-list"],
      ["invalidate", "filter-options"],
    ],
    "clear tracking hero stays on page and refreshes",
  );
  eq(h.appToasts, ["Tracking cleared"], "clear tracking app toast");
  eq(h.localToasts, [], "clear tracking no local toast");
  eq(h.state.backCount, 0, "clear tracking existing no back");
}
{
  const h = makeHarness({
    api: {
      getMediaDetail: async () => {
        throw new Error("gone");
      },
    },
  });
  await h.lifecycle.setTitleStatus(9, "none");
  eq(
    h.calls,
    [
      ["clearMediaTracking", 9],
      ["appToast", "Tracking cleared"],
      ["invalidate", "media-list"],
      ["invalidate", "filter-options"],
      ["onBack"],
    ],
    "clear tracking hero gone invalidates and backs",
  );
  eq(h.state.backCount, 1, "clear tracking gone back");
}
{
  const h = makeHarness({
    api: {
      clearMediaTracking: async () => {
        throw new Error("clear failed");
      },
    },
  });
  await h.lifecycle.setTitleStatus(9, "none");
  eq(h.calls, [["localToast", "clear failed"]], "clear tracking error local toast");
  eq(h.appToasts, [], "clear tracking error no app toast");
  eq(h.invalidated, [], "clear tracking error no invalidation");
}
{
  const h = makeHarness();
  await h.lifecycle.setTitleStatus(9, "completed", { wantToWatch: true });
  eq(
    h.calls.slice(0, 2),
    [
      ["completeTitleManually", 9, { wantToWatch: true }],
      ["invalidate", "media-detail", 42],
    ],
    "manual complete sends options and refreshes",
  );
  eq(h.localToasts.length, 1, "manual complete one undo toast");
  const toast = h.localToasts[0];
  eq(toast.message, "Marked Completed — 2 episodes ticked", "manual complete toast message");
  eq(toast.actionLabel, "Undo", "manual complete action label");
  eq(toast.durationMs, 8000, "manual complete duration");
  eq(typeof toast.onAction, "function", "manual complete has action");
  eq(h.appToasts, [], "manual complete no app toast");
  const before = h.calls.length;
  await toast.onAction();
  eq(
    h.calls.slice(before),
    [
      ["undoManualCompletion", 9],
      ["invalidate", "media-detail", 42],
      ["invalidate", "watched-episodes", 42],
      ["invalidate", "media-list"],
      ["invalidate", "filter-options"],
    ],
    "manual complete undo calls api and refreshes",
  );
}
{
  const h = makeHarness({
    api: {
      completeTitleManually: async () => ({ added_episodes: [1], can_undo: false }),
    },
  });
  await h.lifecycle.setTitleStatus(9, "completed");
  eq(h.localToasts, [], "manual complete no undo toast when can_undo false");
  eq(h.appToasts, [], "manual complete no app toast when can_undo false");
}
{
  const h = makeHarness({
    api: {
      setMediaStatus: async () => {
        throw new Error("status failed");
      },
    },
  });
  await h.lifecycle.setTitleStatus(9, "watching", { wantToWatch: false });
  eq(h.localToasts, ["status failed"], "set status error toast");
  eq(h.invalidated, [], "set status error no invalidation");
}
{
  const h = makeHarness({
    api: {
      undoManualCompletion: async () => {
        throw new Error("undo failed");
      },
    },
  });
  await h.lifecycle.setTitleStatus(9, "completed");
  await h.localToasts[0].onAction();
  eq(
    h.localToasts.map((t) => (typeof t === "string" ? t : t.message)),
    ["Marked Completed — 2 episodes ticked", "undo failed"],
    "undo error toast",
  );
}

// ----- removeFromLibrary ---------------------------------------------------
{
  const h = makeHarness();
  await h.lifecycle.removeFromLibrary(9, false, () => {
    h.calls.push(["close"]);
  });
  eq(
    h.calls,
    [
      ["removeMediaItems", [9], true, false],
      ["invalidate", "media-list"],
      ["invalidate", "filter-options"],
      ["invalidate", "media-detail", 9],
      ["invalidate", "ignored-paths"],
      ["invalidate", "person"],
      ["invalidate", "local-people-search"],
      ["invalidate", "director-avatars"],
      ["invalidate", "media-entries", 9],
      ["invalidate", "diary"],
      ["invalidate", "entries"],
      ["invalidate", "unified-diary"],
      ["invalidate", "all-entries"],
      ["invalidate", "custom-lists"],
      ["invalidate", "custom-list-detail"],
      ["invalidate", "lists-for-media"],
      ["invalidate", "want-to-download"],
      ["invalidate", "title-availability"],
      ["invalidate", "discover-media"],
      ["close"],
      ["appToast", "Removed from library"],
      ["onBack"],
    ],
    "remove from library keeps entries, closes, toasts and backs",
  );
  eq(h.state.backCount, 1, "remove from library backs");
  eq(h.localToasts, [], "remove from library success no local toast");
}
{
  const h = makeHarness();
  await h.lifecycle.removeFromLibrary(9, true, () => {
    h.calls.push(["close"]);
  });
  eq(
    h.calls[0],
    ["removeMediaItems", [9], true, true],
    "remove from library forwards delete entries toggle",
  );
  eq(
    h.appToasts,
    ["Removed from library and deleted related entries"],
    "remove from library entries toast",
  );
  eq(h.state.backCount, 1, "remove from library entries backs");
  eq(h.calls.at(-1), ["onBack"], "remove from library entries backs last");
}
{
  const h = makeHarness({
    api: {
      removeMediaItems: async () => {
        throw new Error("remove failed");
      },
    },
  });
  await h.lifecycle.removeFromLibrary(9, false, () => {
    h.calls.push(["close"]);
  });
  eq(h.calls, [["localToast", "remove failed"]], "remove from library error only toast");
  eq(h.appToasts, [], "remove from library error no app toast");
  eq(h.state.backCount, 0, "remove from library error stays on page");
}

// ----- setPlannedPriority / setMood ----------------------------------------
{
  const h = makeHarness();
  await h.lifecycle.setPlannedPriority(9, null);
  eq(
    h.calls.slice(0, 2),
    [["toggleWantToWatch", 9, null], ["invalidate", "media-detail", 42]],
    "planned null toggles want-to-watch then refreshes",
  );
}
{
  const h = makeHarness();
  await h.lifecycle.setPlannedPriority(9, "high");
  eq(
    h.calls.slice(0, 2),
    [["setPlannedPriority", 9, "high"], ["invalidate", "media-detail", 42]],
    "planned priority sets then refreshes",
  );
}
{
  const h = makeHarness({
    api: {
      setPlannedPriority: async () => {
        throw new Error("planned failed");
      },
    },
  });
  await rejects(() => h.lifecycle.setPlannedPriority(9, "high"), "planned priority stays uncaught");
  eq(h.localToasts, [], "planned error no toast");
}
{
  const h = makeHarness();
  await h.lifecycle.setMood(9, "light", "light");
  eq(h.calls, [], "mood same no call");
  await h.lifecycle.setMood(9, "light", "heavy");
  eq(
    h.calls.slice(0, 2),
    [["setMood", 9, "heavy"], ["invalidate", "media-detail", 42]],
    "mood changed sets then refreshes",
  );
}
{
  const h = makeHarness({
    api: {
      setMood: async () => {
        throw new Error("mood failed");
      },
    },
  });
  await rejects(() => h.lifecycle.setMood(9, "light", "heavy"), "mood stays uncaught");
  eq(h.localToasts, [], "mood error no toast");
}

// ----- setTier -------------------------------------------------------------
{
  const h = makeHarness();
  await h.lifecycle.setTier(9, null);
  eq(h.localToasts, [], "tier null no undo toast");
  eq(h.calls[0], ["setMediaTier", 9, null], "tier null still calls api");
}
{
  const h = makeHarness({
    api: {
      setMediaTier: async () => ({ added_episodes: [1], can_undo: true }),
    },
  });
  await h.lifecycle.setTier(9, "loved");
  eq(h.localToasts.length, 1, "tier loved undo toast");
  eq(
    h.localToasts[0].message,
    "Rated Loved - Marked Completed, 1 episode ticked",
    "tier undo message uses TIER_CONFIG label",
  );
  eq(h.localToasts[0].actionLabel, "Undo", "tier undo action label");
  eq(h.localToasts[0].durationMs, 8000, "tier undo duration");
  const before = h.calls.length;
  await h.localToasts[0].onAction();
  eq(h.calls[before], ["undoManualCompletion", 9], "tier undo calls api");
}
{
  const h = makeHarness({
    api: {
      setMediaTier: async () => {
        throw new Error("tier failed");
      },
    },
  });
  await h.lifecycle.setTier(9, "favorite");
  eq(h.localToasts, ["tier failed"], "tier error toast");
  eq(h.invalidated, [], "tier error no invalidation");
}

// ----- discover tracking ---------------------------------------------------
{
  const h = makeHarness();
  h.state.identity = { ...h.state.identity, tmdbId: null };
  await h.lifecycle.trackDiscoverStatus("planned", { wantToWatch: true });
  await h.lifecycle.trackDiscoverPlanned("high");
  await h.lifecycle.trackDiscoverTier("loved");
  eq(h.calls, [], "discover tracking skips without tmdb id");
}
{
  const h = makeHarness();
  await h.lifecycle.trackDiscoverStatus("none", { wantToWatch: true });
  await h.lifecycle.trackDiscoverPlanned(null);
  await h.lifecycle.trackDiscoverTier(null);
  eq(h.calls, [], "discover tracking guards none/null");
}
{
  const h = makeHarness();
  await h.lifecycle.trackDiscoverStatus("planned", { wantToWatch: true });
  eq(
    h.calls[0],
    [
      "trackDiscoverTitle",
      {
        ...h.state.identity,
        status: "planned",
        wantToWatch: true,
      },
    ],
    "discover status sends identity and options",
  );
  eq(h.calls[1], ["setTrackedLibraryId", 77], "discover status sets tracked id");
  eq(h.invalidated, discoverTrackKeys(77), "discover status invalidations");
}
{
  const h = makeHarness();
  await h.lifecycle.trackDiscoverStatus("watching");
  eq(
    h.calls[0][1],
    { ...h.state.identity, status: "watching", wantToWatch: false },
    "discover status defaults wantToWatch false",
  );
}
{
  const h = makeHarness();
  await h.lifecycle.trackDiscoverPlanned("medium");
  eq(
    h.calls[0][1],
    {
      ...h.state.identity,
      wantToWatch: true,
      status: "planned",
      plannedPriority: "medium",
    },
    "discover planned params",
  );
  eq(h.state.trackedIds, [77], "discover planned tracked id");
  eq(h.invalidated, discoverTrackKeys(77), "discover planned invalidations");
}
{
  const h = makeHarness();
  await h.lifecycle.trackDiscoverTier("favorite");
  eq(
    h.calls[0][1],
    { ...h.state.identity, status: "completed", tier: "favorite" },
    "discover tier params",
  );
  eq(h.state.trackedIds, [77], "discover tier tracked id");
  eq(h.invalidated, discoverTrackKeys(77), "discover tier invalidations");
}
{
  const h = makeHarness({
    api: {
      trackDiscoverTitle: async () => {
        throw new Error("discover failed");
      },
    },
  });
  await rejects(() => h.lifecycle.trackDiscoverTier("loved"), "discover tracking stays uncaught");
  eq(h.localToasts, [], "discover error no toast");
}

// ----- removeTorrent -------------------------------------------------------
{
  const h = makeHarness();
  h.state.streamHash = "abcdef";
  await h.lifecycle.removeTorrent(TORRENT, false, () => {
    h.calls.push(["close"]);
  });
  eq(
    h.calls,
    [
      ["qbtDeleteTorrents", ["ABCDEF"], false],
      ["clearStream"],
      ["close"],
      ["invalidate", "qbt-torrents"],
      ["localToast", "Removed from Downloads (files kept)"],
    ],
    "remove torrent keep files with matching stream hash",
  );
  eq(h.localToasts, ["Removed from Downloads (files kept)"], "remove torrent keep toast");
  eq(h.appToasts, [], "remove torrent uses local toast");
}
{
  const h = makeHarness();
  h.state.streamHash = "ABCDEF";
  await h.lifecycle.removeTorrent(TORRENT, true, () => {
    h.calls.push(["close"]);
  });
  eq(
    h.calls,
    [
      ["qbtDeleteTorrents", ["ABCDEF"], true],
      ["close"],
      ["invalidate", "qbt-torrents"],
      ["localToast", "Deleted torrent and downloaded files"],
    ],
    "remove torrent delete files without closing stream when hash case differs",
  );
  eq(h.state.clearStreamCount, 0, "remove torrent no stream clear on mismatch");
}
{
  const h = makeHarness({
    api: {
      qbtDeleteTorrents: async () => {
        throw new Error("qbt failed");
      },
    },
  });
  h.state.streamHash = "abcdef";
  await h.lifecycle.removeTorrent(TORRENT, true, () => {
    h.calls.push(["close"]);
  });
  eq(
    h.calls,
    [["localToast", "qbt failed"]],
    "remove torrent error toast without close/clear",
  );
  eq(h.state.clearStreamCount, 0, "remove torrent error no stream clear");
}

// ----- deleteFromDisk ------------------------------------------------------
{
  const h = makeHarness();
  const torrents = [
    { ...TORRENT, hash: "h1" },
    { ...TORRENT, hash: "h2" },
  ];
  await h.lifecycle.deleteFromDisk(9, torrents, () => {
    h.calls.push(["close"]);
  });
  eq(h.calls[0], ["qbtDeleteTorrents", ["h1", "h2"], true], "disk delete removes matching torrents first");
  eq(h.calls[1], ["deleteMediaFromDisk", [9]], "disk delete deletes media files");
  eq(
    h.calls.slice(2),
    [
      ["invalidate", "media-list"],
      ["invalidate", "filter-options"],
      ["invalidate", "qbt-torrents"],
      ["invalidate", "media-detail", 9],
      ["invalidate", "diary"],
      ["invalidate", "entries"],
      ["invalidate", "unified-diary"],
      ["invalidate", "all-entries"],
      ["close"],
      ["appToast", "Deleted 2 files from disk"],
      ["getMediaDetail", 9],
      ["invalidate", "media-detail", 42],
      ["invalidate", "watched-episodes", 42],
      ["invalidate", "media-list"],
      ["invalidate", "filter-options"],
    ],
    "disk delete invalidations then refresh when title stays",
  );
  eq(h.appToasts, ["Deleted 2 files from disk"], "disk delete app toast");
  eq(h.localToasts, [], "disk delete success no local toast");
  eq(h.state.backCount, 0, "disk delete existing no back");
}
{
  const h = makeHarness();
  h.calls.push(["before"]);
  await h.lifecycle.deleteFromDisk(9, [], () => {
    h.calls.push(["close"]);
  });
  eq(
    h.calls.filter((c) => c[0] === "qbtDeleteTorrents").length,
    0,
    "disk delete skips qbt when no matching torrents",
  );
  eq(h.calls[1], ["deleteMediaFromDisk", [9]], "disk delete media without torrents");
  eqIncludes(h.calls.map((c) => c[0]), "close", "disk delete closes dialog");
}
{
  const h = makeHarness({
    api: {
      getMediaDetail: async () => {
        throw new Error("gone");
      },
      deleteMediaFromDisk: async () => ({ deleted_files: 1, failed: [] }),
    },
  });
  await h.lifecycle.deleteFromDisk(9, [], () => {
    h.calls.push(["close"]);
  });
  eq(h.appToasts, ["Deleted 1 file from disk"], "disk delete singular toast");
  eq(h.state.backCount, 1, "disk delete gone backs");
  eq(h.calls.some((c) => c[0] === "close"), true, "disk delete gone closes dialog");
  eq(
    h.calls.slice(-2),
    [["invalidate", "media-list"], ["onBack"]],
    "disk delete gone invalidates media list then backs",
  );
}
{
  const h = makeHarness({
    api: {
      deleteMediaFromDisk: async () => ({
        deleted_files: 1,
        failed: ["locked.mkv"],
      }),
    },
  });
  await h.lifecycle.deleteFromDisk(9, [], () => {});
  eq(
    h.appToasts,
    [
      {
        message:
          "Deleted files from disk, but 1 file(s) could not be deleted: locked.mkv",
        variant: "error",
        durationMs: 8000,
      },
    ],
    "disk delete failure app toast",
  );
  eq(h.state.backCount, 0, "disk delete failure still existing no back");
}
{
  const h = makeHarness({
    api: {
      deleteMediaFromDisk: async () => {
        throw new Error("disk failed");
      },
    },
  });
  await h.lifecycle.deleteFromDisk(9, [], () => {
    h.calls.push(["close"]);
  });
  eq(
    h.calls,
    [["localToast", "disk failed"]],
    "disk delete error toast without close/invalidation",
  );
  eq(h.appToasts, [], "disk delete error no app toast");
}

// ----- deleteCustomTitle ---------------------------------------------------
{
  const h = makeHarness();
  await h.lifecycle.deleteCustomTitle(9, () => {
    h.calls.push(["close"]);
  });
  eq(
    h.calls,
    [
      ["deleteCustomTitle", 9],
      ["invalidate", "media-list"],
      ["invalidate", "filter-options"],
      ["invalidate", "media-detail", 9],
      ["invalidate", "person"],
      ["invalidate", "local-people-search"],
      ["invalidate", "director-avatars"],
      ["invalidate", "diary"],
      ["invalidate", "entries"],
      ["invalidate", "unified-diary"],
      ["invalidate", "all-entries"],
      ["close"],
      ["appToast", "Custom movie deleted"],
      ["onBack"],
    ],
    "custom title delete invalidates, closes, toasts and backs",
  );
  eq(h.appToasts, ["Custom movie deleted"], "custom title delete app toast");
  eq(h.localToasts, [], "custom title delete success no local toast");
  eq(h.state.backCount, 1, "custom title delete backs");
}
{
  const h = makeHarness({
    api: {
      deleteCustomTitle: async () => {
        throw new Error("cannot delete");
      },
    },
  });
  await h.lifecycle.deleteCustomTitle(9, () => {
    h.calls.push(["close"]);
  });
  eq(
    h.calls,
    [["localToast", "cannot delete"]],
    "custom title delete error toast without close/back/invalidation",
  );
  eq(h.invalidated, [], "custom title delete error no invalidation");
  eq(h.state.backCount, 0, "custom title delete error stays on page");
}

console.log(`check:title-lifecycle - ${passed} assertions passed`);
