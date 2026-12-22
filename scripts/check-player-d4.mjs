// D4 pure-logic check: remembered player preferences, speed presets and track
// memory (no test runner needed). Usage: npm run check:d4
import {
  PLAYER_SPEEDS,
  PLAYER_SPEED_DEFAULT,
  PLAYER_SPEED_MAX,
  PLAYER_SPEED_MIN,
  PLAYER_VOLUME_DEFAULT,
  SUB_TRACK_OFF,
  clampVolume,
  findTrackIdBySignature,
  formatSpeed,
  nextSpeed,
  normalizeSpeed,
  parseTrackSignature,
  trackSignature,
} from "../src/lib/player/prefs.ts";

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

// ----- Constants ------------------------------------------------------------
eq(PLAYER_VOLUME_DEFAULT, 80, "constants: default volume 80");
eq(PLAYER_SPEED_DEFAULT, 1, "constants: default speed 1");
eq(PLAYER_SPEED_MIN, 0.25, "constants: min speed 0.25");
eq(PLAYER_SPEED_MAX, 4, "constants: max speed 4");
eq(PLAYER_SPEEDS, [0.5, 0.75, 1, 1.25, 1.5, 1.75, 2], "constants: speed presets");
eq(SUB_TRACK_OFF, "off", "constants: subtitles-off marker");

// ----- clampVolume ----------------------------------------------------------
eq(clampVolume(0), 0, "volume: 0 stays 0");
eq(clampVolume(100), 100, "volume: 100 stays 100");
eq(clampVolume(-5), 0, "volume: negative clamps to 0");
eq(clampVolume(150), 100, "volume: above 100 clamps to 100");
eq(clampVolume(42.6), 43, "volume: rounds to whole percent");
eq(clampVolume(42.2), 42, "volume: rounds down below .5");
eq(clampVolume(Number.NaN), PLAYER_VOLUME_DEFAULT, "volume: NaN -> default");
eq(clampVolume(Number.POSITIVE_INFINITY), PLAYER_VOLUME_DEFAULT, "volume: Infinity -> default");

// ----- normalizeSpeed (mirrors Rust PlayerPrefs::sanitize) -------------------
eq(normalizeSpeed(1), 1, "speed: 1 stays 1");
eq(normalizeSpeed(0.25), 0.25, "speed: min stays 0.25");
eq(normalizeSpeed(4), 4, "speed: max stays 4");
eq(normalizeSpeed(0.1), 0.25, "speed: below min clamps to 0.25");
eq(normalizeSpeed(9), 4, "speed: above max clamps to 4");
eq(normalizeSpeed(1.333), 1.33, "speed: rounds to 2 decimals");
eq(normalizeSpeed(1.256), 1.26, "speed: rounds half up to 2 decimals");
eq(normalizeSpeed(Number.NaN), PLAYER_SPEED_DEFAULT, "speed: NaN -> default");
eq(normalizeSpeed(Number.POSITIVE_INFINITY), PLAYER_SPEED_DEFAULT, "speed: Infinity -> default (matches Rust)");
eq(normalizeSpeed(Number.NEGATIVE_INFINITY), PLAYER_SPEED_DEFAULT, "speed: -Infinity -> default (matches Rust)");

// ----- formatSpeed ----------------------------------------------------------
eq(formatSpeed(1), "1", "format: whole speed has no decimals");
eq(formatSpeed(2), "2", "format: 2");
eq(formatSpeed(0.5), "0.5", "format: 0.5");
eq(formatSpeed(0.75), "0.75", "format: 0.75");
eq(formatSpeed(1.25), "1.25", "format: 1.25");
eq(formatSpeed(1.5), "1.5", "format: 1.5 trims the trailing zero");
eq(formatSpeed(1.75), "1.75", "format: 1.75");
eq(formatSpeed(1.333), "1.33", "format: other speeds show 2 decimals");
eq(formatSpeed(Number.NaN), "1", "format: NaN -> 1");

// ----- nextSpeed ------------------------------------------------------------
eq(nextSpeed(0.5), 0.75, "next: 0.5 -> 0.75");
eq(nextSpeed(0.75), 1, "next: 0.75 -> 1");
eq(nextSpeed(1), 1.25, "next: 1 -> 1.25");
eq(nextSpeed(1.25), 1.5, "next: 1.25 -> 1.5");
eq(nextSpeed(1.5), 1.75, "next: 1.5 -> 1.75");
eq(nextSpeed(1.75), 2, "next: 1.75 -> 2");
eq(nextSpeed(2), 0.5, "next: 2 wraps to 0.5");
eq(nextSpeed(0.6), 0.75, "next: between presets goes to the next higher preset");
eq(nextSpeed(1.1), 1.25, "next: 1.1 -> 1.25");
eq(nextSpeed(1.9), 2, "next: 1.9 -> 2");
eq(nextSpeed(3), 0.5, "next: above the presets wraps to 0.5");
eq(nextSpeed(0.1), 0.5, "next: below the presets goes to 0.5");
eq(nextSpeed(Number.NaN), 1.25, "next: NaN treated as 1 -> 1.25");
// Cycling from the default visits the whole preset list and returns to it.
let speed = PLAYER_SPEED_DEFAULT;
const visited = [];
for (let i = 0; i < PLAYER_SPEEDS.length; i++) {
  speed = nextSpeed(speed);
  visited.push(speed);
}
eq(speed, PLAYER_SPEED_DEFAULT, "next: full cycle returns to the starting speed");
eq(
  visited,
  [1.25, 1.5, 1.75, 2, 0.5, 0.75, 1],
  "next: full cycle visits every non-default preset then wraps back",
);

// ----- trackSignature / parseTrackSignature ---------------------------------
eq(trackSignature({ lang: "en", title: "English 5.1", codec: "ac3" }), "en|english 5.1|ac3", "signature: lang|title|codec lowercased");
eq(trackSignature({ lang: "  EN ", title: "  Stereo ", codec: " AAC " }), "en|stereo|aac", "signature: trimmed");
eq(trackSignature({}), "||", "signature: missing fields give empty parts");
eq(trackSignature({ lang: null, title: null, codec: null }), "||", "signature: nulls give empty parts");
eq(trackSignature({ lang: "ar" }), "ar||", "signature: lang only");
eq(trackSignature({ lang: "en", codec: "dts" }), "en||dts", "signature: title skipped");

eq(parseTrackSignature("en|english 5.1|ac3"), { lang: "en", title: "english 5.1", codec: "ac3" }, "parse: valid signature");
eq(parseTrackSignature("||"), { lang: "", title: "", codec: "" }, "parse: empty parts");
eq(parseTrackSignature("en|x"), null, "parse: too few parts");
eq(parseTrackSignature("en|x|y|z"), null, "parse: too many parts");
eq(parseTrackSignature(""), null, "parse: empty string");
eq(parseTrackSignature(null), null, "parse: null");
eq(parseTrackSignature(undefined), null, "parse: undefined");

// ----- findTrackIdBySignature ------------------------------------------------
const tracks = [
  { id: 1, type: "video", lang: "eng", title: "Video", codec: "h264" },
  { id: 2, type: "audio", lang: "eng", title: "English 5.1", codec: "ac3" },
  { id: 3, type: "audio", lang: "eng", title: "English Stereo", codec: "aac" },
  { id: 4, type: "audio", lang: "ara", title: "Arabic", codec: "ac3" },
  { id: 5, type: "sub", lang: "eng", title: "English", codec: "subrip" },
  { id: 6, type: "sub", lang: "ara", title: "Arabic", codec: "subrip" },
  { id: 7, type: "sub", external: true, title: "movie.srt", codec: "subrip" },
  { type: "sub", lang: "eng" }, // no id: ignored
  null,
];

eq(findTrackIdBySignature(tracks, "audio", "eng|english 5.1|ac3"), 2, "match: exact audio track");
eq(findTrackIdBySignature(tracks, "sub", "ara|arabic|subrip"), 6, "match: exact sub track");
eq(findTrackIdBySignature(tracks, "sub", "|movie.srt|subrip"), 7, "match: external sub by title");
// Exact wins over a same-language fallback even when both share the language.
eq(findTrackIdBySignature(tracks, "audio", "eng|english stereo|aac"), 3, "match: exact preferred over lang fallback");
// Same language fallback when title/codec changed.
eq(findTrackIdBySignature(tracks, "audio", "eng|old label|eac3"), 2, "match: lang fallback (first audio in that language)");
eq(findTrackIdBySignature(tracks, "sub", "ara|old|ass"), 6, "match: lang fallback for subtitles");
// Same title fallback when the language is missing / changed.
eq(findTrackIdBySignature(tracks, "sub", "|movie.srt|vtt"), 7, "match: title fallback when language differs");
eq(findTrackIdBySignature(tracks, "audio", "|arabic|opus"), 4, "match: title fallback for audio");
// No match.
eq(findTrackIdBySignature(tracks, "sub", "ger|german|subrip"), null, "match: unknown language and title -> null");
eq(findTrackIdBySignature(tracks, "audio", "ara|arabic|ac3"), 4, "match: finds arabic audio, not its subtitle");
eq(findTrackIdBySignature(tracks, "sub", "eng|english|ac3"), 5, "match: type matters (audio codec on a sub lookup)");
eq(findTrackIdBySignature([{ id: 1, type: "audio", lang: "eng" }], "sub", "eng|english|ac3"), null, "match: no tracks of that type -> null");
// Bad input.
eq(findTrackIdBySignature(tracks, "audio", null), null, "match: null signature");
eq(findTrackIdBySignature(tracks, "audio", "garbage"), null, "match: malformed signature");
eq(findTrackIdBySignature(null, "audio", "eng|english 5.1|ac3"), null, "match: null track list");
eq(findTrackIdBySignature("nope", "audio", "eng|english 5.1|ac3"), null, "match: non-array track list");
eq(findTrackIdBySignature([], "sub", SUB_TRACK_OFF), null, "match: 'off' is not a track signature");
// A round trip: the signature saved for the selected track resolves back to it.
const saved = trackSignature(tracks[5]);
eq(findTrackIdBySignature(tracks, "sub", saved), 6, "match: saved signature round-trips");

console.log(`check:d4 - ${passed} assertions passed`);
