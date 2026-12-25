// TMDB rate-limit gate checks (no test runner needed). Usage: npm run check:tmdb-gate
import {
  createTmdbGate,
  parseTmdbRateLimitError,
  tmdbIntervalMs,
  TMDB_KEY_INTERVAL_MS,
  TMDB_PROXY_INTERVAL_MS,
} from "../src/lib/tmdbRateLimit.ts";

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
function ok(cond, label) {
  if (!cond) {
    console.error(`FAIL ${label}`);
    process.exit(1);
  }
  passed += 1;
}

// ---------- error parsing ----------
const backend429 =
  "TMDB rate limit reached — retry in 60s. The shared proxy allows 120 new lookups per minute; add your own TMDB API key in Settings for faster lookups.";
eq(
  parseTmdbRateLimitError(backend429),
  { retryAfterSeconds: 60 },
  "parse: backend 60s rate-limit message",
);
eq(
  parseTmdbRateLimitError("TMDB rate limit reached — retry in 10s. Slow down."),
  { retryAfterSeconds: 10 },
  "parse: burst limiter 10s",
);
eq(
  parseTmdbRateLimitError("TMDB rate limit reached — retry after 30s"),
  { retryAfterSeconds: 30 },
  "parse: accepts retry after wording",
);
eq(
  parseTmdbRateLimitError("TMDB rate limit reached — retry in 9999s"),
  { retryAfterSeconds: 600 },
  "parse: clamps huge retry-after",
);
eq(
  parseTmdbRateLimitError("TMDB rate limit reached. Slow down."),
  { retryAfterSeconds: 60 },
  "parse: missing delay falls back to 60s",
);
eq(
  parseTmdbRateLimitError("TMDB returned status 500 Internal Server Error"),
  null,
  "parse: ordinary TMDB error is not a rate limit",
);
eq(
  parseTmdbRateLimitError("TMDB request failed: error sending request"),
  null,
  "parse: network error is not a rate limit",
);
eq(
  parseTmdbRateLimitError("Rate limit exceeded. Please slow down."),
  null,
  "parse: unrelated rate limit text is ignored",
);
eq(
  parseTmdbRateLimitError("TMDB returned status 429 Too Many Requests"),
  null,
  "parse: old bare 429 string without hint is not retried",
);

// ---------- pacing intervals ----------
eq(tmdbIntervalMs(false), TMDB_PROXY_INTERVAL_MS, "pacing: proxy interval");
eq(tmdbIntervalMs(true), TMDB_KEY_INTERVAL_MS, "pacing: own-key interval");
ok(
  TMDB_PROXY_INTERVAL_MS >= 500,
  "pacing: proxy spacing stays under 120 misses/min",
);
ok(
  TMDB_PROXY_INTERVAL_MS <= 2000,
  "pacing: proxy spacing is not needlessly slow",
);
ok(
  TMDB_KEY_INTERVAL_MS < TMDB_PROXY_INTERVAL_MS,
  "pacing: own key is paced faster than the shared proxy",
);

// Deterministic fake clock: sleeps are timers resolved by advance().
function createFakeClock() {
  let time = 0;
  let order = 0;
  const timers = [];
  async function flush() {
    for (let i = 0; i < 30; i += 1) await Promise.resolve();
  }
  return {
    now: () => time,
    sleep: (ms) =>
      new Promise((resolve) => {
        timers.push({ at: time + ms, order: order++, resolve });
      }),
    async advance(ms) {
      const target = time + ms;
      await flush();
      while (true) {
        const due = timers
          .filter((t) => t.at <= target)
          .sort((a, b) => a.at - b.at || a.order - b.order);
        if (due.length === 0) break;
        const next = due[0];
        timers.splice(timers.indexOf(next), 1);
        time = next.at;
        next.resolve();
        await flush();
      }
      time = target;
      await flush();
    },
  };
}

// ---------- sequential pacing ----------
{
  let time = 0;
  const gate = createTmdbGate({
    minIntervalMs: 600,
    now: () => time,
    sleep: async (ms) => {
      time += ms;
    },
  });
  const starts = [];
  const run = (label) =>
    gate.run(async () => {
      starts.push([label, time]);
      return label;
    });
  eq(await run("a"), "a", "sequential: result passes through");
  eq(await run("b"), "b", "sequential: second result passes through");
  eq(await run("c"), "c", "sequential: third result passes through");
  eq(
    starts,
    [
      ["a", 0],
      ["b", 600],
      ["c", 1200],
    ],
    "sequential: requests are spaced by the interval",
  );
  eq(gate.snapshot().rateLimited, false, "sequential: no cooldown set");
}

// ---------- concurrent callers share the schedule ----------
{
  const clock = createFakeClock();
  const gate = createTmdbGate({
    minIntervalMs: 500,
    now: clock.now,
    sleep: clock.sleep,
  });
  const starts = [];
  const run = (label) =>
    gate.run(async () => {
      starts.push([label, clock.now()]);
      return label;
    });
  const all = Promise.all([run("a"), run("b"), run("c")]);
  await clock.advance(0);
  eq(starts, [["a", 0]], "concurrent: first request starts immediately");
  await clock.advance(499);
  eq(starts, [["a", 0]], "concurrent: others wait for the next slot");
  await clock.advance(1);
  eq(
    starts,
    [
      ["a", 0],
      ["b", 500],
    ],
    "concurrent: second starts at one interval",
  );
  await clock.advance(500);
  eq(
    starts,
    [
      ["a", 0],
      ["b", 500],
      ["c", 1000],
    ],
    "concurrent: third starts at two intervals",
  );
  eq(await all, ["a", "b", "c"], "concurrent: all results resolved");
}

// ---------- 429 pauses everyone, then retries ----------
{
  const clock = createFakeClock();
  const rateLimits = [];
  const gate = createTmdbGate({
    minIntervalMs: 600,
    now: clock.now,
    sleep: clock.sleep,
    onRateLimit: (info) => rateLimits.push(info),
  });
  let attempts = 0;
  let done = false;
  const error = new Error(
    "TMDB rate limit reached — retry in 10s. The shared proxy allows 120 new lookups per minute.",
  );
  const pending = gate
    .run(async () => {
      attempts += 1;
      if (attempts === 1) throw error;
      return "ok";
    })
    .then((value) => {
      done = true;
      return value;
    });
  await clock.advance(0);
  eq(attempts, 1, "rate limit: first attempt ran");
  eq(done, false, "rate limit: not settled after 429");
  eq(rateLimits.length, 1, "rate limit: callback fired once");
  eq(rateLimits[0].retryAfterSeconds, 10, "rate limit: callback reports delay");
  eq(rateLimits[0].until, 10000, "rate limit: cooldown ends after delay");
  eq(gate.snapshot().cooldownRemainingMs, 10000, "rate limit: snapshot cooldown");
  eq(gate.snapshot().rateLimited, true, "rate limit: snapshot flagged");
  eq(gate.snapshot().spacingMs, 750, "rate limit: spacing widened adaptively");
  await clock.advance(9999);
  eq(done, false, "rate limit: still waiting just before the cooldown ends");
  await clock.advance(1);
  eq(await pending, "ok", "rate limit: retried and succeeded after cooldown");
  eq(attempts, 2, "rate limit: retried exactly once");
  eq(gate.snapshot().rateLimited, false, "rate limit: cooldown cleared");
  // The next request starts after the widened spacing, not immediately.
  const starts = [];
  const next = gate.run(async () => {
    starts.push(clock.now());
    return "next";
  });
  await clock.advance(749);
  eq(starts, [], "rate limit: next request still waits for widened spacing");
  await clock.advance(1);
  eq(await next, "next", "rate limit: next request completes");
  eq(starts, [10750], "rate limit: later request uses widened spacing");
}

// ---------- a task failing with a normal error is not retried ----------
{
  const clock = createFakeClock();
  const gate = createTmdbGate({
    minIntervalMs: 100,
    now: clock.now,
    sleep: clock.sleep,
  });
  let attempts = 0;
  let caught = null;
  const pending = gate
    .run(async () => {
      attempts += 1;
      throw new Error("TMDB returned status 500 Internal Server Error");
    })
    .catch((err) => {
      caught = err;
    });
  await clock.advance(0);
  await pending;
  eq(attempts, 1, "no retry: non-rate-limit error fails immediately");
  ok(
    caught && caught.message.includes("500"),
    "no retry: original error is rethrown",
  );
}

// ---------- retry cap ----------
{
  const clock = createFakeClock();
  const gate = createTmdbGate({
    minIntervalMs: 100,
    maxRetries: 2,
    now: clock.now,
    sleep: clock.sleep,
  });
  let attempts = 0;
  let caught = null;
  const pending = gate
    .run(async () => {
      attempts += 1;
      throw new Error("TMDB rate limit reached — retry in 5s.");
    })
    .catch((err) => {
      caught = err;
    });
  await clock.advance(0);
  await clock.advance(5000);
  await clock.advance(5000);
  await pending;
  eq(attempts, 3, "retry cap: initial attempt plus two retries");
  ok(
    caught && /rate limit/i.test(caught.message),
    "retry cap: last rate-limit error is rethrown",
  );
}

console.log(`check-tmdb-gate: ${passed} checks passed`);
