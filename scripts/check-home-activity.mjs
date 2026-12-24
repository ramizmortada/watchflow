// Home recent-activity pure selector check (no test runner needed).
// Usage: npm run check:home-activity
import {
  entryKindLabel,
  episodeCode,
  isCompletedTitle,
  recentLists,
  recentReviewItems,
  recentWatchedEpisodes,
  recentlyCompletedTitles,
  recentlyWatchedShows,
  sortByDateDesc,
} from "../src/app/homeActivityModel.ts";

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
    media_type: "movie",
    title: "Title",
    poster_local_path: null,
    track_status: "untracked",
    watch_status: null,
    watched_episodes: 0,
    completed_at: null,
    last_watched_at: null,
    updated_at: null,
    added_at: "2024-01-01T00:00:00Z",
    ...over,
  };
}

const ids = (items) => items.map((i) => i.id);

// ----- sortByDateDesc -------------------------------------------------------
{
  const rows = [
    { id: 1, at: "2024-01-01T00:00:00Z" },
    { id: 2, at: "2024-03-01 10:00:00" },
    { id: 3, at: "2024-02-01T00:00:00Z" },
    { id: 4, at: "2024-03-01 10:00:00" },
  ];
  eq(ids(sortByDateDesc(rows, (r) => r.at)), [2, 4, 3, 1], "sorts newest first, keeps tie order");
}

// ----- recentlyCompletedTitles ---------------------------------------------
{
  const items = [
    item({ id: 1, media_type: "movie", track_status: "completed", completed_at: "2024-02-01T00:00:00Z" }),
    item({ id: 2, media_type: "tv", watch_status: "watched", last_watched_at: "2024-04-01T00:00:00Z" }),
    item({ id: 3, media_type: "movie", track_status: "planned", added_at: "2024-05-01T00:00:00Z" }),
    item({ id: 4, media_type: "tv", track_status: "completed", updated_at: "2024-03-01T00:00:00Z" }),
    item({ id: 5, media_type: "movie", track_status: "completed", added_at: "2024-01-15T00:00:00Z" }),
  ];
  eq(
    ids(recentlyCompletedTitles(items)),
    [2, 4, 1, 5],
    "completed mixes movies and shows, newest completion first",
  );
  eq(ids(recentlyCompletedTitles(items, 2)), [2, 4], "completed honours the limit");
  eq(isCompletedTitle(items[0]), true, "track completed counts as completed");
  eq(isCompletedTitle(items[1]), true, "watch_status watched counts as completed");
  eq(isCompletedTitle(items[2]), false, "planned is not completed");
}

// ----- recentlyWatchedShows + recentWatchedEpisodes ------------------------
{
  const shows = [
    item({ id: 1, media_type: "tv", watched_episodes: 3, last_watched_at: "2024-01-01T00:00:00Z" }),
    item({ id: 2, media_type: "tv", watched_episodes: 0, last_watched_at: "2024-05-01T00:00:00Z" }),
    item({ id: 3, media_type: "movie", watched_episodes: 1, last_watched_at: "2024-06-01T00:00:00Z" }),
    item({ id: 4, media_type: "tv", watched_episodes: 2, last_watched_at: "2024-04-01T00:00:00Z" }),
  ];
  const picked = recentlyWatchedShows(shows, 8);
  eq(ids(picked), [4, 1], "watched shows exclude movies and untracked-episode shows");

  const episodes = recentWatchedEpisodes(
    [
      {
        media: picked[0],
        episodes: [
          { season_number: 1, episode_number: 2, episode_title: "B", watched_at: "2024-04-02T00:00:00Z" },
          { season_number: 1, episode_number: 1, episode_title: null, watched_at: "2024-04-01T00:00:00Z" },
        ],
      },
      {
        media: picked[1],
        episodes: [
          { season_number: 2, episode_number: 1, episode_title: "C", watched_at: "2024-04-05T00:00:00Z" },
        ],
      },
    ],
    10,
  );
  eq(
    episodes.map((e) => `${e.mediaItemId}:${episodeCode(e.seasonNumber, e.episodeNumber)}`),
    ["1:S02E01", "4:S01E02", "4:S01E01"],
    "episodes flatten across shows, newest first",
  );
  eq(episodes[0].key, "1-2-1", "episode key combines media and episode numbers");
  eq(recentWatchedEpisodes([], 10), [], "no history yields no episodes");
}

// ----- recentLists ----------------------------------------------------------
{
  const lists = [
    { id: 1, created_at: "2024-01-01T00:00:00Z", updated_at: "2024-02-01T00:00:00Z" },
    { id: 2, created_at: "2024-05-01T00:00:00Z", updated_at: null },
    { id: 3, created_at: "2024-01-01T00:00:00Z", updated_at: "2024-06-01T00:00:00Z" },
    { id: 4, created_at: "2024-03-01T00:00:00Z", updated_at: "2024-03-01T00:00:00Z" },
    { id: 5, created_at: "2024-04-01T00:00:00Z", updated_at: "" },
  ];
  eq(ids(recentLists(lists, 4)), [3, 2, 5, 4], "lists sort by updated_at fallback created_at");
}

// ----- recentReviewItems + labels ------------------------------------------
{
  const entries = [
    { id: 1, is_review: false, entry_kind: "log" },
    { id: 2, is_review: true, entry_kind: "log" },
    { id: 3, is_review: false, entry_kind: "note" },
    { id: 4, is_review: false, entry_kind: "review" },
    { id: 5, is_review: true, entry_kind: "review" },
  ];
  eq(ids(recentReviewItems(entries, 4)), [2, 4, 5], "reviews filter both flag and kind");
  eq(ids(recentReviewItems(entries, 2)), [2, 4], "reviews honour the limit");
  eq(entryKindLabel(entries[1]), "Review", "is_review label");
  eq(entryKindLabel(entries[2]), "Note", "note label");
  eq(entryKindLabel(entries[0]), "Log", "log label");
  eq(episodeCode(3, 7), "S03E07", "episode code pads both numbers");
}

console.log(`check:home-activity - ${passed} assertions passed`);
