// Completion rule check for progress.ts isCompletion (mirrors Rust R3).
// Usage: npm run check:progress
import { registerHooks } from "node:module";

// progress.ts keeps the Tauri api import for PlaybackTracker. isCompletion is
// pure, so stub that one specifier and load the real module; no production
// code is touched and no tracker method runs.
registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier === "@/lib/api") {
      return { url: "data:text/javascript,export const api = {};", shortCircuit: true };
    }
    return nextResolve(specifier, context);
  },
});

const { isCompletion } = await import(
  new URL("../src/lib/player/progress.ts", import.meta.url).href
);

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

// ----- invalid / too-short durations ----------------------------------------

{
  eq(isCompletion(0, null, false), false, "duration null is never complete");
  eq(isCompletion(0, null, true), false, "duration null is not complete at EOF");
  eq(isCompletion(0, undefined, true), false, "duration undefined is not complete at EOF");
  eq(isCompletion(0, 0, true), false, "duration 0 is not complete at EOF");
  eq(isCompletion(0, -100000, true), false, "negative duration is not complete at EOF");
  eq(isCompletion(0, 59999, true), false, "duration just under 60 s is not complete at EOF");
  eq(isCompletion(0, NaN, true), false, "NaN duration is not complete at EOF");
  eq(isCompletion(0, Infinity, true), false, "infinite duration is not complete at EOF");
  eq(isCompletion(0, -Infinity, true), false, "negative infinite duration is not complete at EOF");
}

// ----- EOF override ---------------------------------------------------------

{
  eq(isCompletion(null, 60000, true), true, "EOF with valid duration ignores null position");
  eq(isCompletion(0, 60000, true), true, "EOF with valid duration ignores zero position");
  eq(isCompletion(NaN, 60000, true), true, "EOF with valid duration ignores NaN position");
  eq(isCompletion(-5, 100000, true), true, "EOF with valid duration ignores negative position");
}

// ----- 60 s minimum, ratio tail (last 10 %) ---------------------------------

{
  eq(isCompletion(54000, 60000, false), true, "60 s: 54 000 is inside the 10 % tail");
  eq(isCompletion(53999, 60000, false), false, "60 s: 53 999 is before the 10 % tail");
  eq(isCompletion(54000.5, 60000, false), true, "60 s: fractional position past threshold");
  eq(isCompletion(60000, 60000, false), true, "60 s: position at duration is complete");
  eq(isCompletion(90000, 60000, false), true, "60 s: position past duration is complete");

  eq(isCompletion(270000, 300000, false), true, "300 s: 270 000 is inside the 30 s tail");
  eq(isCompletion(269999, 300000, false), false, "300 s: 269 999 is before the 30 s tail");

  eq(isCompletion(90000, 100000, false), true, "100 s: 90 000 is inside the 10 s tail");
  eq(isCompletion(89999, 100000, false), false, "100 s: 89 999 is before the 10 s tail");
}

// ----- 60 s tail cap --------------------------------------------------------

{
  eq(isCompletion(540000, 600000, false), true, "600 s: 540 000 is inside the 60 s cap");
  eq(isCompletion(539999, 600000, false), false, "600 s: 539 999 is before the 60 s cap");

  eq(isCompletion(1140000, 1200000, false), true, "1200 s: tail stays capped at 60 s (hit)");
  eq(isCompletion(1139999, 1200000, false), false, "1200 s: tail stays capped at 60 s (miss)");
}

// ----- invalid positions without EOF ----------------------------------------

{
  eq(isCompletion(null, 100000, false), false, "null position is not complete without EOF");
  eq(isCompletion(undefined, 100000, false), false, "undefined position is not complete");
  eq(isCompletion(NaN, 100000, false), false, "NaN position is not complete");
  eq(isCompletion(Infinity, 100000, false), false, "infinite position is not complete");
  eq(isCompletion(-Infinity, 100000, false), false, "negative infinite position is not complete");
  eq(isCompletion(0, 100000, false), false, "zero position is not complete");
  eq(isCompletion(-1, 100000, false), false, "negative position is not complete");
}

console.log(`progress check: ${passed} assertions passed`);
