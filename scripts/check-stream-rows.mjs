// Stream-row key + state/intent pure model check (no test runner needed).
// Usage: npm run check:stream-rows
import {
  EMPTY_STREAM_ROW_CONTEXT,
  createStreamRowContext,
  optionRowKey,
  optionRowStartKeys,
  optionStreamKey,
  qbtStreamKey,
  streamRowState,
} from "../src/components/media-detail/streamRows.ts";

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

const HASH = "ABC123";
const QBT_KEY = qbtStreamKey(HASH);

function ctx(over = {}) {
  return createStreamRowContext({
    startingKey: null,
    session: null,
    launchedHash: null,
    status: null,
    ...over,
  });
}

function session(over = {}) {
  return {
    key: QBT_KEY,
    session: { hash: HASH },
    ...over,
  };
}

// ----- key convention ------------------------------------------------------

eq(qbtStreamKey(HASH), "qbt-ABC123", "qbt key prefixes the torrent hash");
eq(qbtStreamKey(""), "qbt-", "qbt key builder is literal for empty hash");
eq(
  optionRowKey(
    { source: "torznab", hash: "H1", direct_url: null, title: "Movie 2024" },
    0,
  ),
  "torznab-H1-Movie 2024",
  "option row key uses source-hash-title",
);
eq(
  optionRowKey(
    {
      source: "akwam",
      hash: "",
      direct_url: "https://host/file.mkv",
      title: "A-B",
    },
    0,
  ),
  "akwam-url:https://host/file.mkv-A-B",
  "direct option row key uses url fallback",
);
eq(
  optionRowKey(
    { source: "src", hash: "", direct_url: null, title: "T" },
    4,
  ),
  "src-4-T",
  "option row key falls back to index when direct_url is absent",
);
eq(
  optionRowKey(
    { source: "src", hash: "", direct_url: "", title: "T" },
    2,
  ),
  "src-2-T",
  "empty direct_url still uses index fallback",
);
eq(
  optionRowKey(
    { source: "src", hash: "HASH", direct_url: "https://x/file", title: "T" },
    0,
  ),
  "src-HASH-T",
  "hash takes precedence over direct_url in row key",
);
eq(
  optionStreamKey("row-key", null),
  "row-key",
  "unmatched option streams under row key",
);
eq(
  optionStreamKey("row-key", undefined),
  "row-key",
  "missing matched torrent keeps row key",
);
eq(
  optionStreamKey("row-key", { hash: "H1" }),
  "qbt-H1",
  "matched option streams under matched qbt key",
);
eq(
  optionStreamKey("row-key", { hash: "x" }),
  "qbt-x",
  "matched option key uses the qbt builder",
);
eq(
  optionRowStartKeys("row-key", null),
  ["row-key"],
  "unmatched option start keys only include row key",
);
eq(
  optionRowStartKeys("row-key", undefined),
  ["row-key"],
  "missing matched torrent start keys only include row key",
);
eq(
  optionRowStartKeys("row-key", { hash: "H1" }),
  ["row-key", "qbt-H1"],
  "matched option start keys include row key and qbt key",
);

// ----- context snapshot ----------------------------------------------------

eq(
  EMPTY_STREAM_ROW_CONTEXT,
  { startingKey: null, session: null, launchedHash: null, status: null },
  "empty context snapshot has all null fields",
);

{
  const liveSession = session();
  const liveStatus = { progress_pct: 12 };
  const input = {
    startingKey: "row-key",
    session: liveSession,
    launchedHash: "H1",
    status: liveStatus,
  };
  const built = createStreamRowContext(input);
  eq(
    built,
    {
      startingKey: "row-key",
      session: liveSession,
      launchedHash: "H1",
      status: liveStatus,
    },
    "context exposes the snapshot fields",
  );
  eq(built === input, false, "context creation returns a new snapshot object");
}

// ----- idle rows -----------------------------------------------------------

eq(
  streamRowState(EMPTY_STREAM_ROW_CONTEXT, { key: QBT_KEY }),
  {
    key: QBT_KEY,
    isStarting: false,
    isStreaming: false,
    isLaunched: false,
    busy: false,
    progressPct: null,
    action: "start",
  },
  "empty context is an idle startable row",
);

eq(
  streamRowState(EMPTY_STREAM_ROW_CONTEXT, {
    key: QBT_KEY,
    startKeys: ["row-key"],
  }).isStarting,
  false,
  "empty starting key does not match extra start keys",
);

eq(
  streamRowState(
    ctx({ launchedHash: HASH, status: { progress_pct: 50 } }),
    { key: QBT_KEY },
  ),
  {
    key: QBT_KEY,
    isStarting: false,
    isStreaming: false,
    isLaunched: false,
    busy: false,
    progressPct: null,
    action: "start",
  },
  "launched hash and status without a session keep the row idle",
);

// ----- starting rows -------------------------------------------------------

eq(
  streamRowState(ctx({ startingKey: QBT_KEY }), { key: QBT_KEY }),
  {
    key: QBT_KEY,
    isStarting: true,
    isStreaming: false,
    isLaunched: false,
    busy: true,
    progressPct: null,
    action: "wait",
  },
  "matching starting key disables the stream action",
);

{
  const state = streamRowState(ctx({ startingKey: "qbt-other" }), {
    key: QBT_KEY,
  });
  eq(state.isStarting, false, "different starting key is ignored");
  eq(state.action, "start", "different starting key leaves row startable");
}

eq(
  streamRowState(ctx({ startingKey: "row-key" }), {
    key: QBT_KEY,
    startKeys: ["row-key", QBT_KEY],
  }),
  {
    key: QBT_KEY,
    isStarting: true,
    isStreaming: false,
    isLaunched: false,
    busy: true,
    progressPct: null,
    action: "wait",
  },
  "extra option row start key matches while key stays the qbt cancel key",
);

eq(
  streamRowState(ctx({ startingKey: QBT_KEY }), {
    key: QBT_KEY,
    startKeys: ["row-key", QBT_KEY],
  }).isStarting,
  true,
  "matched option row also starts when the qbt key is pending",
);

eq(
  streamRowState(ctx({ startingKey: "row-key" }), {
    key: "row-key",
    startKeys: ["row-key"],
  }),
  {
    key: "row-key",
    isStarting: true,
    isStreaming: false,
    isLaunched: false,
    busy: true,
    progressPct: null,
    action: "wait",
  },
  "unmatched option row starts under its own row key",
);

eq(
  streamRowState(ctx({ startingKey: "qbt-other" }), {
    key: "row-key",
    startKeys: optionRowStartKeys("row-key", null),
  }).isStarting,
  false,
  "unmatched option row does not match a qbt start key",
);

eq(
  streamRowState(ctx({ startingKey: "" }), { key: QBT_KEY }).isStarting,
  false,
  "empty starting key never matches a row key",
);

// ----- streaming / buffering ----------------------------------------------

eq(
  streamRowState(
    ctx({
      session: session(),
      status: { progress_pct: 42.6 },
    }),
    { key: QBT_KEY },
  ),
  {
    key: QBT_KEY,
    isStarting: false,
    isStreaming: true,
    isLaunched: false,
    busy: true,
    progressPct: 43,
    action: "wait",
  },
  "buffering row is busy, rounds progress and waits on click",
);

{
  const state = streamRowState(ctx({ session: session() }), {
    key: QBT_KEY,
  });
  eq(state.busy, true, "buffering row without status is still busy");
  eq(state.progressPct, null, "buffering row without status has no progress");
  eq(state.action, "wait", "buffering row click waits");
}

eq(
  streamRowState(
    ctx({ session: session(), status: { progress_pct: 0 } }),
    { key: QBT_KEY },
  ).progressPct,
  0,
  "zero progress is kept as 0 rather than null",
);

eq(
  streamRowState(
    ctx({ session: session(), status: { progress_pct: 99.5 } }),
    { key: QBT_KEY },
  ).progressPct,
  100,
  "progress rounds to the nearest whole percent",
);

{
  const state = streamRowState(
    ctx({
      session: { session: { hash: HASH } },
      status: { progress_pct: 25 },
    }),
    { key: QBT_KEY },
  );
  eq(state.isStreaming, false, "session missing a row key is not this row");
  eq(state.busy, false, "session missing a row key does not make row busy");
  eq(state.action, "start", "session missing a row key leaves row startable");
  eq(
    state.progressPct,
    null,
    "session missing a row key hides progress even with status",
  );
}

eq(
  streamRowState(
    ctx({
      session: session({ key: "qbt-other" }),
      status: { progress_pct: 25 },
    }),
    { key: QBT_KEY },
  ),
  {
    key: QBT_KEY,
    isStarting: false,
    isStreaming: false,
    isLaunched: false,
    busy: false,
    progressPct: null,
    action: "start",
  },
  "another row's session does not leak state or progress",
);

// ----- launched rows -------------------------------------------------------

eq(
  streamRowState(
    ctx({
      session: session(),
      launchedHash: HASH,
      status: { progress_pct: 100 },
    }),
    { key: QBT_KEY },
  ),
  {
    key: QBT_KEY,
    isStarting: false,
    isStreaming: true,
    isLaunched: true,
    busy: false,
    progressPct: null,
    action: "reopen",
  },
  "launched row reopens and ignores status progress",
);

{
  const state = streamRowState(
    ctx({
      session: session(),
      launchedHash: "OTHER",
      status: { progress_pct: 61.2 },
    }),
    { key: QBT_KEY },
  );
  eq(state.isLaunched, false, "mismatched launched hash stays unlaunched");
  eq(state.busy, true, "mismatched launched hash stays busy");
  eq(state.progressPct, 61, "mismatched launched hash keeps progress");
  eq(state.action, "wait", "mismatched launched hash still waits");
}

eq(
  streamRowState(
    ctx({
      session: session({ key: "qbt-other" }),
      launchedHash: HASH,
    }),
    { key: QBT_KEY },
  ),
  {
    key: QBT_KEY,
    isStarting: false,
    isStreaming: false,
    isLaunched: false,
    busy: false,
    progressPct: null,
    action: "start",
  },
  "launched session for another row falls back to start",
);

// ----- starting + streaming precedence -------------------------------------

eq(
  streamRowState(
    ctx({
      startingKey: QBT_KEY,
      session: session(),
      status: { progress_pct: 10.4 },
    }),
    { key: QBT_KEY },
  ),
  {
    key: QBT_KEY,
    isStarting: true,
    isStreaming: true,
    isLaunched: false,
    busy: true,
    progressPct: 10,
    action: "wait",
  },
  "pending start while buffering stays busy and shows buffered progress",
);

eq(
  streamRowState(
    ctx({
      startingKey: QBT_KEY,
      session: session(),
      launchedHash: HASH,
      status: { progress_pct: 100 },
    }),
    { key: QBT_KEY },
  ),
  {
    key: QBT_KEY,
    isStarting: true,
    isStreaming: true,
    isLaunched: true,
    busy: true,
    progressPct: null,
    action: "wait",
  },
  "pending start keeps busy and wait precedence even if launched",
);

{
  const state = streamRowState(
    ctx({ startingKey: QBT_KEY, session: session({ key: "qbt-other" }) }),
    { key: QBT_KEY },
  );
  eq(state.isStarting, true, "pending start is still starting for another stream");
  eq(state.isStreaming, false, "pending start is not this row's stream");
  eq(state.busy, true, "pending start alone makes row busy");
  eq(state.action, "wait", "pending start waits while another stream exists");
}

// ----- option rows end-to-end ----------------------------------------------

{
  const option = {
    source: "akwam",
    hash: "",
    direct_url: "https://cdn/x.mkv",
    title: "Movie",
  };
  const rowKey = optionRowKey(option, 0);
  const matched = { hash: "H1" };
  const matchedKey = optionStreamKey(rowKey, matched);

  eq(
    streamRowState(
      ctx({
        session: {
          key: matchedKey,
          session: { hash: "H1" },
        },
        launchedHash: "H1",
      }),
      {
        key: matchedKey,
        startKeys: optionRowStartKeys(rowKey, matched),
      },
    ),
    {
      key: "qbt-H1",
      isStarting: false,
      isStreaming: true,
      isLaunched: true,
      busy: false,
      progressPct: null,
      action: "reopen",
    },
    "matched option row streams and reopens under its qbt key",
  );

  eq(
    streamRowState(
      ctx({
        session: {
          key: rowKey,
          session: { hash: "H1" },
        },
        launchedHash: "H1",
      }),
      {
        key: matchedKey,
        startKeys: optionRowStartKeys(rowKey, matched),
      },
    ).action,
    "start",
    "matched option row ignores a session keyed by the raw row key",
  );

  eq(
    streamRowState(
      ctx({
        session: {
          key: rowKey,
          session: { hash: "direct-1" },
        },
      }),
      {
        key: optionStreamKey(rowKey, null),
        startKeys: optionRowStartKeys(rowKey, null),
      },
    ),
    {
      key: rowKey,
      isStarting: false,
      isStreaming: true,
      isLaunched: false,
      busy: true,
      progressPct: null,
      action: "wait",
    },
    "unmatched option row streams under its own row key",
  );

  eq(
    streamRowState(
      ctx({ startingKey: rowKey }),
      {
        key: matchedKey,
        startKeys: optionRowStartKeys(rowKey, matched),
      },
    ),
    {
      key: "qbt-H1",
      isStarting: true,
      isStreaming: false,
      isLaunched: false,
      busy: true,
      progressPct: null,
      action: "wait",
    },
    "matched option starting by row key cancels with qbt key",
  );

  eq(
    streamRowState(
      ctx({ startingKey: "qbt-H1" }),
      {
        key: matchedKey,
        startKeys: optionRowStartKeys(rowKey, matched),
      },
    ).isStarting,
    true,
    "matched option starting by qbt key matches too",
  );
}

console.log(`check:stream-rows - ${passed} assertions passed`);
