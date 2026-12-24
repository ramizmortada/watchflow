// Per-playable restore session check (pure tokens + markers, no test runner).
// Usage: npm run check:restore-session
import { createRestoreSession } from "../src/components/player/restoreSession.ts";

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

// ----- clean session --------------------------------------------------------

{
  const s = createRestoreSession();
  eq(s.isAudioRestored("a.mkv"), false, "clean: audio not restored");
  eq(s.isSubRestored("a.mkv"), false, "clean: subtitle not restored");
  const sub = s.beginSubtitleAdd("a.mkv");
  ok(sub !== null, "clean: first subtitle add claim succeeds");
  eq(sub.path, "a.mkv", "clean: subtitle token carries path");
  eq(sub.generation, 0, "clean: subtitle token starts at generation 0");
  eq(s.subtitleAddCurrent(sub), true, "clean: fresh subtitle token is current");
  const track = s.beginTrackPrefs("a.mkv");
  ok(track !== null, "clean: first track prefs claim succeeds");
  eq(s.trackPrefsCurrent(track), true, "clean: fresh track token is current");
  const delay = s.beginDelayRestore("a.mkv");
  ok(delay !== null, "clean: first delay restore claim succeeds");
  eq(s.delayRestoreCurrent(delay), true, "clean: fresh delay token is current");
  eq(delay.revision, 0, "clean: delay token starts at revision 0");
}

// ----- subtitle add claim & stale lookup ------------------------------------

{
  const s = createRestoreSession();
  const a = s.beginSubtitleAdd("a.mkv");
  eq(s.beginSubtitleAdd("a.mkv"), null, "subtitle: duplicate path claim rejected");
  eq(s.subtitleAddCurrent(a), true, "subtitle: token stays current after duplicate");

  const b = s.beginSubtitleAdd("b.mkv");
  ok(b !== null, "subtitle: different path can claim");
  eq(s.subtitleAddCurrent(a), false, "subtitle: old token stale after new path claim");
  eq(s.subtitleAddCurrent(b), true, "subtitle: new token current");

  const a2 = s.beginSubtitleAdd("a.mkv");
  ok(a2 !== null, "subtitle: switching back claims again");
  eq(s.subtitleAddCurrent(b), false, "subtitle: previous path token stale");
  eq(s.subtitleAddCurrent(a2), true, "subtitle: switched-back token current");

  s.reset();
  eq(s.subtitleAddCurrent(a2), false, "subtitle: reset invalidates token");
  const a3 = s.beginSubtitleAdd("a.mkv");
  ok(a3 !== null, "subtitle: same path reclaims after reset");
  eq(a3.generation, a2.generation + 1, "subtitle: reset bumps generation");
  eq(s.subtitleAddCurrent(a2), false, "subtitle: pre-reset token stays stale");
  eq(s.subtitleAddCurrent(a3), true, "subtitle: post-reset token current");
}

// ----- track prefs claim & stale lookup -------------------------------------

{
  const s = createRestoreSession();
  const a = s.beginTrackPrefs("a.mkv");
  eq(s.beginTrackPrefs("a.mkv"), null, "track: duplicate path claim rejected");
  eq(s.trackPrefsCurrent(a), true, "track: token stays current after duplicate");

  const b = s.beginTrackPrefs("b.mkv");
  ok(b !== null, "track: different path can claim");
  eq(s.trackPrefsCurrent(a), false, "track: old token stale after new path claim");
  eq(s.trackPrefsCurrent(b), true, "track: new token current");

  s.reset();
  eq(s.trackPrefsCurrent(b), false, "track: reset invalidates token");
  const a2 = s.beginTrackPrefs("a.mkv");
  ok(a2 !== null, "track: same path reclaims after reset");
  eq(a2.generation, b.generation + 1, "track: reset bumps generation");
  eq(s.trackPrefsCurrent(b), false, "track: pre-reset token stays stale");
  eq(s.trackPrefsCurrent(a2), true, "track: post-reset token current");
}

// ----- audio / subtitle restored markers ------------------------------------

{
  const s = createRestoreSession();
  s.markAudioRestored("a.mkv");
  eq(s.isAudioRestored("a.mkv"), true, "audio: marked path restored");
  eq(s.isAudioRestored("b.mkv"), false, "audio: other path not restored");
  s.markAudioRestored("b.mkv");
  eq(s.isAudioRestored("a.mkv"), false, "audio: marker follows most recent path");
  eq(s.isAudioRestored("b.mkv"), true, "audio: latest path restored");

  s.markSubRestored("a.mkv");
  eq(s.isSubRestored("a.mkv"), true, "sub: marked path restored");
  eq(s.isSubRestored("b.mkv"), false, "sub: other path not restored");

  s.reset();
  eq(s.isAudioRestored("b.mkv"), false, "reset: clears audio marker");
  eq(s.isSubRestored("a.mkv"), false, "reset: clears sub marker");
}

// ----- delay restore claim, manual cancel, reset ----------------------------

{
  const s = createRestoreSession();
  const first = s.beginDelayRestore("a.mkv");
  ok(first !== null, "delay: first claim succeeds");
  eq(s.beginDelayRestore("a.mkv"), null, "delay: duplicate path claim rejected");

  s.cancelDelayLookup();
  eq(s.delayRestoreCurrent(first), false, "delay: manual change invalidates token");
  eq(
    s.beginDelayRestore("a.mkv"),
    null,
    "delay: manual change does not allow re-restore for same path",
  );

  const second = s.beginDelayRestore("b.mkv");
  ok(second !== null, "delay: new path can claim after manual change");
  eq(second.revision, first.revision + 1, "delay: manual change bumped revision");
  eq(s.delayRestoreCurrent(first), false, "delay: old path token stale");
  eq(s.delayRestoreCurrent(second), true, "delay: new path token current");

  s.reset();
  eq(s.delayRestoreCurrent(second), false, "delay: reset invalidates token");
  const again = s.beginDelayRestore("b.mkv");
  ok(again !== null, "delay: same path reclaims after reset");
  eq(again.generation, second.generation + 1, "delay: reset bumps generation");
  eq(again.revision, second.revision + 1, "delay: reset bumps revision");
  eq(s.delayRestoreCurrent(second), false, "delay: pre-reset token stays stale");
  eq(s.delayRestoreCurrent(again), true, "delay: post-reset token current");
}

// ----- reset clears every marker --------------------------------------------

{
  const s = createRestoreSession();
  s.markAudioRestored("a.mkv");
  s.markSubRestored("a.mkv");
  const sub = s.beginSubtitleAdd("a.mkv");
  const track = s.beginTrackPrefs("a.mkv");
  const delay = s.beginDelayRestore("a.mkv");
  s.reset();

  eq(s.subtitleAddCurrent(sub), false, "reset-all: subtitle token invalid");
  eq(s.trackPrefsCurrent(track), false, "reset-all: track token invalid");
  eq(s.delayRestoreCurrent(delay), false, "reset-all: delay token invalid");
  eq(s.isAudioRestored("a.mkv"), false, "reset-all: audio marker cleared");
  eq(s.isSubRestored("a.mkv"), false, "reset-all: sub marker cleared");
  ok(s.beginSubtitleAdd("a.mkv") !== null, "reset-all: subtitle reclaims");
  ok(s.beginTrackPrefs("a.mkv") !== null, "reset-all: track reclaims");
  ok(s.beginDelayRestore("a.mkv") !== null, "reset-all: delay reclaims");
}

// ----- independent sessions -------------------------------------------------

{
  const s1 = createRestoreSession();
  const s2 = createRestoreSession();
  const t1 = s1.beginSubtitleAdd("x.mkv");
  const t2 = s2.beginSubtitleAdd("x.mkv");
  ok(t1 !== null && t2 !== null, "sessions: each claims same path independently");
  s1.reset();
  eq(s1.subtitleAddCurrent(t1), false, "sessions: reset affects only own token");
  eq(s2.subtitleAddCurrent(t2), true, "sessions: other session token unaffected");
  s1.markAudioRestored("x.mkv");
  eq(s2.isAudioRestored("x.mkv"), false, "sessions: markers are isolated");
}

console.log(`restore session check: ${passed} assertions passed`);
