// D3 pure-logic check: chapters + audio track parsing (no test runner needed).
// Usage: npm run check:d3
import {
  chapterAt,
  currentChapterIndex,
  parseChapters,
} from "../src/lib/player/chapters.ts";
import { audioTracks } from "../src/lib/player/tracks.ts";
import {
  buildPlaylistRows,
  playlistRowTarget,
  resolveAdjacentTarget,
  seasonNumbers,
} from "../src/lib/player/playlist.ts";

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

// ----- Chapters -------------------------------------------------------------
eq(parseChapters(null), [], "chapters: null");
eq(parseChapters("nope"), [], "chapters: non-array");
eq(parseChapters([{}, { title: "no time" }, { time: "abc" }, null]), [], "chapters: invalid entries skipped");

const parsed = parseChapters([
  { title: " Intro ", time: 0 },
  { title: "", time: 61.5 },
  { time: 120 },
]);
eq(
  parsed,
  [
    { index: 0, title: "Intro", timeMs: 0 },
    { index: 1, title: "Chapter 2", timeMs: 61500 },
    { index: 2, title: "Chapter 3", timeMs: 120000 },
  ],
  "chapters: titles, fallback names and ms conversion",
);

const unsorted = parseChapters([
  { title: "B", time: 30 },
  { title: "A", time: 10 },
]);
eq(
  unsorted.map((c) => [c.index, c.title, c.timeMs]),
  [
    [0, "A", 10000],
    [1, "B", 30000],
  ],
  "chapters: sorted by start time",
);
// Negative / non-finite times are rejected.
eq(parseChapters([{ title: "bad", time: -5 }, { title: "nan", time: "NaN" }]), [], "chapters: rejects negative/NaN");

eq(currentChapterIndex(parsed, 0), 0, "current: at start");
eq(currentChapterIndex(parsed, 61_499), 0, "current: just before chapter 2");
eq(currentChapterIndex(parsed, 61_500), 1, "current: exactly at chapter 2");
eq(currentChapterIndex(parsed, 999_999), 2, "current: last chapter");
const lateStart = parseChapters([{ title: "After intro", time: 30 }]);
eq(currentChapterIndex(lateStart, 0), -1, "current: before first chapter is -1");
eq(chapterAt(lateStart, 0), null, "chapterAt: before first chapter");
eq(chapterAt(lateStart, 30_000)?.title, "After intro", "chapterAt: at chapter start");
eq(chapterAt([], 1000), null, "chapterAt: empty list");

// ----- Audio tracks ---------------------------------------------------------
const trackList = [
  { id: 1, type: "video", codec: "hevc", selected: true },
  { id: 2, type: "audio", lang: "eng", codec: "ac3", "demux-channels": "5.1", selected: true },
  { id: 3, type: "audio", lang: "ara", codec: "aac", "demux-channels": "stereo" },
  { id: 4, type: "audio", title: "Director commentary", lang: "eng", codec: "opus" },
  { id: 5, type: "audio", codec: "dts" },
  { id: 6, type: "sub", lang: "eng", codec: "subrip" },
  { id: "bad", type: "audio", lang: "eng" },
  null,
];
const audios = audioTracks(trackList);
eq(audios.length, 4, "audio: only audio tracks with numeric ids");
eq(
  audios[0],
  {
    id: 2,
    name: "English",
    language: "English",
    codec: "AC3",
    channels: "5.1",
    detail: "AC3 · 5.1",
  },
  "audio: language track with codec + channels",
);
eq(
  audios[1],
  {
    id: 3,
    name: "Arabic",
    language: "Arabic",
    codec: "AAC",
    channels: "Stereo",
    detail: "AAC · Stereo",
  },
  "audio: channel name capitalised",
);
eq(
  audios[2],
  {
    id: 4,
    name: "Director commentary",
    language: "English",
    codec: "Opus",
    channels: null,
    detail: "English · Opus",
  },
  "audio: titled track keeps language in detail",
);
eq(
  audios[3],
  { id: 5, name: "Track 5", language: null, codec: "DTS", channels: null, detail: "DTS" },
  "audio: untitled/unknown language fallback",
);
eq(audioTracks(undefined), [], "audio: undefined list");
eq(audioTracks("nope"), [], "audio: non-array");
// Unknown codec falls back to upper-case, unknown language stays null.
const odd = audioTracks([{ id: 9, type: "audio", lang: "xx", codec: "mystery" }]);
eq(odd[0]?.name, "Track 9", "audio: unknown language is not a name");
eq(odd[0]?.detail, "MYSTERY", "audio: unknown codec upper-cased");

// ----- E4/E5: playlist rows, seasons and adjacent targets --------------------
const ep = (season_number, episode_number, name, runtime = null) => ({
  season_number,
  episode_number,
  name,
  runtime,
});
const file = (id, season, episode, path, watched = false, episode_title = null, duration_secs = null) => ({
  id,
  file_path: path,
  season,
  episode,
  episode_title,
  duration_secs,
  watched,
});

const tmdbEpisodes = [
  ep(1, 3, "Episode Three", 42),
  ep(1, 1, "Pilot", 50),
  ep(1, 2, "", 45),
  ep(2, 1, "Season Two Premiere", 40),
];
const localFiles = [
  file(1, 1, 1, "D:/shows/s01e01.mkv", false, "Pilot File", 3000),
  // Episode 2 has no TMDB name → falls back to the file's episode title.
  file(2, 1, 2, "", false, "Local Ep Two"),
  // Episode 4 is on disk but missing from TMDB: it must still show up.
  file(3, 1, 4, "D:/shows/s01e04.mkv", true, "Bonus Ep", 2450),
  file(4, 2, 1, "D:/shows/s02e01.mkv", false, "S2E1 File", 3600),
];

const rows = buildPlaylistRows(
  tmdbEpisodes,
  localFiles,
  [{ season_number: 1, episode_number: 3 }],
  { season: 1, episode: 2 },
  1,
);
eq(
  rows.map((r) => r.episode),
  [1, 2, 3, 4],
  "playlist: ordered by episode, local-only episodes kept",
);
eq(
  rows.map((r) => r.name),
  ["Pilot", "Local Ep Two", "Episode Three", "Bonus Ep"],
  "playlist: TMDB name, then file episode title, then local-only title",
);
eq(
  rows.map((r) => r.downloaded),
  [true, false, false, true],
  "playlist: downloaded requires a non-empty file path",
);
eq(
  rows.map((r) => r.watched),
  [false, false, true, true],
  "playlist: watched from ticks or the file's own watched flag",
);
eq(
  rows.map((r) => r.current),
  [false, true, false, false],
  "playlist: only the current episode is highlighted",
);
eq(
  rows.map((r) => r.runtime),
  [50, 45, 42, 41],
  "playlist: TMDB runtime first, else rounded local duration",
);
eq(
  buildPlaylistRows([], [file(9, 1, 1, "x.mkv", false, null, 10)], null, null, 1)[0]?.runtime,
  1,
  "playlist: tiny local duration rounds up to 1 minute minimum",
);
eq(
  buildPlaylistRows([], [file(9, 1, 1, "x.mkv", false, null, null)], null, null, 1)[0]?.runtime,
  null,
  "playlist: unknown duration stays null",
);
eq(rows[0].fileId, 1, "playlist: file id linked");
eq(rows[1].filePath, null, "playlist: empty path is not a file path");
eq(rows[0].filePath, "D:/shows/s01e01.mkv", "playlist: file path linked");

// Season filtering: season 2 has its own row set.
const season2Rows = buildPlaylistRows(tmdbEpisodes, localFiles, null, { season: 2, episode: 1 }, 2);
eq(
  season2Rows.map((r) => [r.season, r.episode, r.name, r.current]),
  [[2, 1, "Season Two Premiere", true]],
  "playlist: season filter picks only that season and marks current",
);

// When TMDB is unavailable the local files of the season are shown.
const localOnly = buildPlaylistRows([], localFiles, [], null, 1);
eq(
  localOnly.map((r) => [r.episode, r.name, r.fileId, r.downloaded]),
  [
    [1, "Pilot File", 1, true],
    [2, "Local Ep Two", 2, false],
    [4, "Bonus Ep", 3, true],
  ],
  "playlist: local fallback when TMDB list is empty (empty path is not downloaded)",
);
eq(buildPlaylistRows(null, null, null, null, 1), [], "playlist: null inputs give no rows");
// Default season: from episodes first, then current, then first local file.
eq(
  buildPlaylistRows(tmdbEpisodes, localFiles, null, { season: 2, episode: 1 }).map((r) => r.season),
  [1, 1, 1, 1],
  "playlist: default season comes from the episode list first",
);
eq(
  buildPlaylistRows([], localFiles, null, { season: 2, episode: 1 }).map((r) => [r.season, r.episode]),
  [[2, 1]],
  "playlist: default season falls back to current, then files",
);

eq(seasonNumbers([{ season_number: 2 }, { season_number: 1 }], localFiles, 3), [1, 2, 3], "seasons: union with current, sorted");
eq(seasonNumbers([], localFiles, null), [1, 2], "seasons: falls back to local file seasons");
eq(seasonNumbers(null, [], 0), [0], "seasons: current season alone");
eq(seasonNumbers(null, null, null), [], "seasons: empty when nothing known");

const rowTarget = playlistRowTarget(rows[2]);
eq(
  rowTarget,
  {
    season: 1,
    episode: 3,
    name: "Episode Three",
    runtime: 42,
    fileId: null,
    filePath: null,
    episodeTitle: "Episode Three",
  },
  "playlist: row target keeps missing filePath null",
);
eq(playlistRowTarget(rows[0]).filePath, "D:/shows/s01e01.mkv", "playlist: row target carries the path");

const current = { season: 1, episode: 2 };
const nextTarget = resolveAdjacentTarget(current, rows, localFiles, "next");
eq(
  nextTarget && [nextTarget.season, nextTarget.episode, nextTarget.name, nextTarget.filePath],
  [1, 3, "Episode Three", null],
  "adjacent next: following episode, missing file keeps a null path",
);
// Previous skips missing episodes and picks the nearest downloaded one.
const prevTarget = resolveAdjacentTarget(current, rows, localFiles, "prev");
eq(
  prevTarget && [prevTarget.season, prevTarget.episode, prevTarget.filePath],
  [1, 1, "D:/shows/s01e01.mkv"],
  "adjacent prev: nearest earlier downloaded episode",
);
// Next from the last episode of a season jumps to the next season's first file.
const seasonEnd = resolveAdjacentTarget({ season: 1, episode: 4 }, rows, localFiles, "next");
eq(
  seasonEnd && [seasonEnd.season, seasonEnd.episode, seasonEnd.fileId],
  [2, 1, 4],
  "adjacent next: crosses into the next season with local files",
);
eq(resolveAdjacentTarget({ season: 2, episode: 1 }, null, localFiles, "next"), null, "adjacent next: last episode -> null");
// Previous from the first episode of season 2 uses the last local episode of season 1.
const acrossBack = resolveAdjacentTarget({ season: 2, episode: 1 }, season2Rows, localFiles, "prev");
eq(
  acrossBack && [acrossBack.season, acrossBack.episode, acrossBack.fileId],
  [1, 4, 3],
  "adjacent prev: crosses back to the previous season's last local episode",
);
// Previous from the very first episode has no target.
eq(
  resolveAdjacentTarget({ season: 1, episode: 1 }, rows, localFiles, "prev"),
  null,
  "adjacent prev: first episode -> null",
);
// With no TMDB rows the local files of the current season are used.
const localNext = resolveAdjacentTarget({ season: 1, episode: 1 }, [], localFiles, "next");
eq(
  localNext && [localNext.season, localNext.episode, localNext.fileId, localNext.filePath],
  [1, 2, 2, null],
  "adjacent next: local rows fallback when season rows are empty (missing file keeps null path)",
);
// Missing playback context never resolves.
eq(resolveAdjacentTarget(null, rows, localFiles, "next"), null, "adjacent: null context -> null");
eq(resolveAdjacentTarget({ season: null, episode: null }, rows, localFiles, "next"), null, "adjacent: null season/episode -> null");

console.log(`player D3 check: ${passed} assertions passed`);
