// Notice channel pure-rule check (no test runner needed).
// Usage: npm run check:notice-channel
import {
  AI_MOOD_NOTICE_MS,
  BULK_NOTICE_MS,
  createNotice,
  isCancellableStage,
  noticeAutoDismissMs,
  noticeProgressPercent,
  noticeShowsProgress,
  noticeTitle,
  noticeTone,
  POSTER_NOTICE_MS,
  SCAN_DONE_DISMISS_MS,
} from "../src/app/noticeChannel.ts";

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

// ----- titles -------------------------------------------------------------

{
  eq(noticeTitle("scanning"), "Scanning Folders", "scanning title");
  eq(noticeTitle("matching"), "Matching TMDB Metadata", "matching title");
  eq(
    noticeTitle("applying_posters"),
    "Applying Folder Posters",
    "applying posters title",
  );
  eq(noticeTitle("done"), "Complete", "done title");
  eq(noticeTitle("error"), "Scan Notice", "error title");
  eq(noticeTitle("unknown"), "Scan Notice", "unknown stage falls back to Scan Notice");
}

// ----- cancellable stages -------------------------------------------------

{
  eq(isCancellableStage("scanning"), true, "scanning is cancellable");
  eq(isCancellableStage("matching"), true, "matching is cancellable");
  eq(isCancellableStage("applying_posters"), false, "applying posters is not cancellable");
  eq(isCancellableStage("done"), false, "done is not cancellable");
  eq(isCancellableStage("error"), false, "error is not cancellable");
}

// ----- tone ---------------------------------------------------------------

{
  eq(noticeTone("scanning"), "busy", "scanning tone is busy");
  eq(noticeTone("matching"), "busy", "matching tone is busy");
  eq(noticeTone("applying_posters"), "busy", "applying posters tone is busy");
  eq(noticeTone("done"), "done", "done tone is done");
  eq(noticeTone("error"), "error", "error tone is error");
}

// ----- progress visibility ------------------------------------------------

{
  eq(noticeShowsProgress("scanning", 5), false, "scanning hides progress");
  eq(noticeShowsProgress("matching", 5), true, "matching with total shows progress");
  eq(noticeShowsProgress("matching", 0), false, "matching with zero total hides progress");
  eq(noticeShowsProgress("applying_posters", 1), true, "posters with total shows progress");
  eq(noticeShowsProgress("applying_posters", 0), false, "posters with zero total hides progress");
  eq(noticeShowsProgress("done", 5), false, "done hides progress");
  eq(noticeShowsProgress("error", 5), false, "error hides progress");
}

// ----- progress percent ---------------------------------------------------

{
  eq(noticeProgressPercent(0, 10), 0, "zero current percent");
  eq(noticeProgressPercent(5, 10), 50, "half percent");
  eq(noticeProgressPercent(1, 3), 33, "one third rounds down");
  eq(noticeProgressPercent(2, 3), 67, "two thirds rounds up");
  eq(noticeProgressPercent(10, 10), 100, "full percent");
  eq(noticeProgressPercent(15, 10), 100, "percent clamps at 100");
  eq(noticeProgressPercent(3, 4), 75, "three quarters percent");
  eq(noticeProgressPercent(0, 0), 0, "zero total percent");
  eq(noticeProgressPercent(5, 0), 0, "positive current with zero total percent");
  eq(noticeProgressPercent(5, -2), 0, "negative total percent");
}

// ----- auto-dismiss -------------------------------------------------------

{
  eq(noticeAutoDismissMs({ stage: "done" }), 6000, "done defaults to 6000ms");
  eq(noticeAutoDismissMs({ stage: "done", dismissMs: 3000 }), 3000, "bulk override wins");
  eq(noticeAutoDismissMs({ stage: "done", dismissMs: 4000 }), 4000, "AI override wins");
  eq(noticeAutoDismissMs({ stage: "done", dismissMs: 0 }), null, "zero override disables");
  eq(noticeAutoDismissMs({ stage: "done", dismissMs: -5 }), null, "negative override disables");
  eq(noticeAutoDismissMs({ stage: "scanning" }), null, "scanning never auto-dismisses");
  eq(noticeAutoDismissMs({ stage: "matching" }), null, "matching never auto-dismisses");
  eq(
    noticeAutoDismissMs({ stage: "applying_posters" }),
    null,
    "applying posters never auto-dismisses",
  );
  eq(noticeAutoDismissMs({ stage: "error" }), null, "error never auto-dismisses");
}

// ----- createNotice -------------------------------------------------------

{
  const input = {
    stage: "matching",
    message: "Re-matching 2 item(s)...",
    current: 1,
    total: 2,
  };
  const snapshot = JSON.stringify(input);
  const notice = createNotice(input, 7);
  eq(
    notice,
    {
      stage: "matching",
      message: "Re-matching 2 item(s)...",
      current: 1,
      total: 2,
      token: 7,
    },
    "createNotice copies fields and token",
  );
  eq(Object.prototype.hasOwnProperty.call(notice, "dismissMs"), false, "no dismissMs key when omitted");
  eq(JSON.stringify(input), snapshot, "createNotice does not mutate input");
  eq(notice !== input, true, "createNotice returns a new object");

  const withDismiss = createNotice(
    {
      stage: "done",
      message: "Saved",
      current: 1,
      total: 1,
      dismissMs: POSTER_NOTICE_MS,
    },
    8,
  );
  eq(withDismiss.dismissMs, 3500, "createNotice preserves dismissMs");
  eq(withDismiss.token, 8, "createNotice keeps the given token");
  eq(createNotice(input, 7).token === createNotice(input, 8).token, false, "tokens distinguish notices");
}

// ----- timing constants ---------------------------------------------------

{
  eq(SCAN_DONE_DISMISS_MS, 6000, "scan done dismiss is 6000");
  eq(BULK_NOTICE_MS, 3000, "bulk notice is 3000");
  eq(POSTER_NOTICE_MS, 3500, "poster notice is 3500");
  eq(AI_MOOD_NOTICE_MS, 4000, "AI mood notice is 4000");
}

console.log(`check:notice-channel - ${passed} assertions passed`);
