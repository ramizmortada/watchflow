// App event policy check (pure rules, no test runner needed).
// Usage: npm run check:app-events
import {
  FILTER_OPTIONS_KEY,
  LIBRARY_FS_DEBOUNCE_MS,
  MEDIA_DETAIL_KEY,
  MEDIA_LIST_KEY,
  QBT_TORRENTS_KEY,
  SILENT_SCAN_NOTHING_CHANGED_FRAGMENT,
  WANT_TO_DOWNLOAD_KEY,
  entryComposerTargetFromMedia,
  libraryFacetsRefreshKeys,
  playerEpisodeDownloadRequest,
  playerOpenTitleId,
  playerSettingsSection,
  playerStreamClosedMessage,
  qbtAutoScanRefreshKeys,
  qbtLibrarySyncedRefreshKeys,
  scanProgressActions,
  scanProgressRefreshKeys,
} from "../src/app/appEventPolicy.ts";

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

const LIST_KEYS = [["media-list"], ["filter-options"]];

function progress(stage, patch = {}) {
  return {
    stage,
    message: "Scan progress",
    current: 0,
    total: 0,
    ...patch,
  };
}

function actionsFor(payload, silent) {
  return scanProgressActions(payload, silent);
}

function typesFor(payload, silent) {
  return actionsFor(payload, silent).map((action) => action.type);
}

// ----- query keys and constants -------------------------------------------

{
  eq(MEDIA_LIST_KEY, ["media-list"], "media-list key");
  eq(FILTER_OPTIONS_KEY, ["filter-options"], "filter-options key");
  eq(MEDIA_DETAIL_KEY, ["media-detail"], "media-detail key");
  eq(WANT_TO_DOWNLOAD_KEY, ["want-to-download"], "want-to-download key");
  eq(QBT_TORRENTS_KEY, ["qbt-torrents"], "qbt-torrents key");
  eq(LIBRARY_FS_DEBOUNCE_MS, 2000, "library fs debounce is 2000ms");
  eq(
    SILENT_SCAN_NOTHING_CHANGED_FRAGMENT,
    "(0 new, 0 matched on TMDB)",
    "silent scan nothing-changed fragment",
  );
}

// ----- invalidation lists preserve exact order -----------------------------

{
  eq(scanProgressRefreshKeys(), LIST_KEYS, "scan progress keys");
  eq(
    libraryFacetsRefreshKeys(),
    [["media-list"], ["want-to-download"]],
    "library facets keys",
  );
  eq(
    qbtLibrarySyncedRefreshKeys(),
    [["media-list"], ["media-detail"], ["filter-options"]],
    "qbt library synced keys",
  );
  eq(
    qbtAutoScanRefreshKeys(),
    [["media-detail"], ["qbt-torrents"]],
    "qbt auto-scan keys",
  );
}

// ----- scan progress actions ----------------------------------------------

{
  eq(actionsFor(progress("scanning"), true), [], "silent scanning is ignored");
  eq(
    typesFor(progress("scanning"), false),
    ["show"],
    "non-silent scanning only shows",
  );
  eq(
    actionsFor(progress("error", { message: "boom" }), true),
    [{ type: "show", notice: progress("error", { message: "boom" }) }],
    "silent error still shows",
  );
  eq(typesFor(progress("applying_posters"), false), ["show"], "poster stage only shows");
  eq(typesFor(progress("applying_posters"), true), ["show"], "silent poster stage only shows");
}

{
  const nothingChanged = progress("done", {
    message: "Complete (0 new, 0 matched on TMDB)",
    total: 0,
  });
  eq(
    actionsFor(nothingChanged, true),
    [
      { type: "invalidate", keys: LIST_KEYS },
      { type: "clear" },
    ],
    "silent done nothing changed invalidates then clears without showing",
  );
  eq(
    typesFor(nothingChanged, false),
    ["show", "invalidate"],
    "non-silent done with nothing-changed payload still shows once",
  );
}

{
  const doneWithNew = progress("done", {
    message: "Complete (1 new, 0 matched on TMDB)",
    total: 1,
  });
  eq(
    actionsFor(doneWithNew, true),
    [
      { type: "invalidate", keys: LIST_KEYS },
      { type: "show", notice: doneWithNew },
      { type: "invalidate", keys: LIST_KEYS },
    ],
    "silent done with changes keeps pre-show and post-show invalidations",
  );
  const doneZeroTotalOtherMessage = progress("done", {
    message: "Complete",
    total: 0,
  });
  eq(
    typesFor(doneZeroTotalOtherMessage, true),
    ["invalidate", "show", "invalidate"],
    "silent done total 0 without fragment still shows",
  );
  eq(
    typesFor(doneWithNew, false),
    ["show", "invalidate"],
    "non-silent done shows then invalidates once",
  );
}

{
  for (const silent of [false, true]) {
    const label = silent ? "silent" : "non-silent";
    eq(
      typesFor(progress("matching", { current: 0, total: 10 }), silent),
      ["show", "invalidate"],
      `${label} matching at 0 shows and invalidates`,
    );
    eq(
      typesFor(progress("matching", { current: 4, total: 10 }), silent),
      ["show", "invalidate"],
      `${label} matching at 4 shows and invalidates`,
    );
    eq(
      typesFor(progress("matching", { current: 8, total: 10 }), silent),
      ["show", "invalidate"],
      `${label} matching at 8 shows and invalidates`,
    );
    eq(
      typesFor(progress("matching", { current: 1, total: 10 }), silent),
      ["show"],
      `${label} matching at 1 only shows`,
    );
    eq(
      typesFor(progress("matching", { current: 3, total: 10 }), silent),
      ["show"],
      `${label} matching at 3 only shows`,
    );
    eq(
      typesFor(progress("matching", { current: 5, total: 10 }), silent),
      ["show"],
      `${label} matching at 5 only shows`,
    );
  }
}

{
  const matchingZero = progress("matching", { current: 0, total: 3 });
  eq(
    actionsFor(matchingZero, true),
    [
      { type: "show", notice: matchingZero },
      { type: "invalidate", keys: LIST_KEYS },
    ],
    "matching invalidation uses ordered list keys",
  );
}

// ----- player payload helpers ---------------------------------------------

{
  eq(playerOpenTitleId({ mediaItemId: 5 }), 5, "open title id present");
  eq(playerOpenTitleId({ mediaItemId: 0 }), 0, "open title id zero allowed");
  eq(playerOpenTitleId({ mediaItemId: null }), null, "open title id null rejected");
  eq(playerOpenTitleId({}), null, "open title id missing rejected");
  eq(playerOpenTitleId(undefined), null, "open title payload missing rejected");
  eq(playerOpenTitleId(null), null, "open title payload null rejected");
}

{
  eq(playerSettingsSection({ section: "torrents" }), "torrents", "settings torrents");
  eq(playerSettingsSection({ section: "yts" }), "yts", "settings yts");
  eq(playerSettingsSection({ section: "controls" }), "controls", "settings controls");
  eq(playerSettingsSection({ section: "other" }), undefined, "settings unknown");
  eq(playerSettingsSection({ section: "" }), undefined, "settings empty");
  eq(playerSettingsSection({}), undefined, "settings missing");
  eq(playerSettingsSection(undefined), undefined, "settings payload missing");
  eq(playerSettingsSection(null), undefined, "settings payload null");
}

{
  eq(
    playerEpisodeDownloadRequest({ mediaItemId: 12, season: 2, episode: 5 }),
    { mediaItemId: 12, season: 2, episode: 5 },
    "episode request complete",
  );
  eq(
    playerEpisodeDownloadRequest({ mediaItemId: 0, season: 0, episode: 0 }),
    { mediaItemId: 0, season: 0, episode: 0 },
    "episode request zero values allowed",
  );
  eq(
    playerEpisodeDownloadRequest({ mediaItemId: 12, season: 2 }),
    null,
    "episode request missing episode",
  );
  eq(
    playerEpisodeDownloadRequest({ mediaItemId: 12, episode: 5 }),
    null,
    "episode request missing season",
  );
  eq(
    playerEpisodeDownloadRequest({ season: 2, episode: 5 }),
    null,
    "episode request missing mediaItemId",
  );
  eq(
    playerEpisodeDownloadRequest({ mediaItemId: 12, season: null, episode: 5 }),
    null,
    "episode request null season rejected",
  );
  eq(playerEpisodeDownloadRequest({}), null, "episode request empty rejected");
  eq(playerEpisodeDownloadRequest(undefined), null, "episode payload missing rejected");
  eq(playerEpisodeDownloadRequest(null), null, "episode payload null rejected");
}

{
  eq(
    playerStreamClosedMessage(true),
    "Download stays paused in Downloads",
    "stream closed paused copy",
  );
  eq(
    playerStreamClosedMessage(false),
    "Download continues in Downloads",
    "stream closed continuing copy",
  );
  eq(
    playerStreamClosedMessage(undefined),
    "Download continues in Downloads",
    "stream closed undefined copies continuing",
  );
}

// ----- entry composer target from detail item -----------------------------

{
  eq(
    entryComposerTargetFromMedia({
      id: 7,
      media_type: "movie",
      title: "Arrival",
      year: 2016,
      poster_local_path: "/posters/arrival.jpg",
      track_status: "watching",
      tier: "gold",
    }),
    {
      mediaItemId: 7,
      mediaType: "movie",
      title: "Arrival",
      year: 2016,
      posterLocalPath: "/posters/arrival.jpg",
      currentStatus: "watching",
      currentTier: "gold",
    },
    "entry target maps movie fields in order",
  );
  eq(
    entryComposerTargetFromMedia({
      id: 9,
      media_type: "tv",
      title: "Severance",
      year: null,
      poster_local_path: null,
    }),
    {
      mediaItemId: 9,
      mediaType: "tv",
      title: "Severance",
      year: null,
      posterLocalPath: null,
    },
    "entry target maps tv and optional nulls",
  );
}

console.log(`check:app-events - ${passed} assertions passed`);
