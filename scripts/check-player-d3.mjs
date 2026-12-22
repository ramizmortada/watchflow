// D3 pure-logic check: chapters + audio track parsing (no test runner needed).
// Usage: npm run check:d3
import {
  chapterAt,
  currentChapterIndex,
  parseChapters,
} from "../src/lib/player/chapters.ts";
import { audioTracks } from "../src/lib/player/tracks.ts";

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

console.log(`player D3 check: ${passed} assertions passed`);
