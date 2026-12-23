import type { TorrentItem, UnifiedTorrentOption } from "@/types";

/**
 * Pure stream-row identity and state/intent model (S6).
 *
 * Owns the row-key convention shared by MediaDetail's Active Downloads and
 * Download Options lists:
 * - qBittorrent rows use `qbt-<hash>`;
 * - option rows use `<source>-<hash|url:<url>|<index>>-<title>`, and an
 *   option matched to a qBittorrent torrent streams under the torrent's
 *   `qbt-` key.
 *
 * Alias-free at runtime (the `@/types` import is type-only) so the
 * `node --experimental-strip-types` check harness can load it directly.
 */

// ----- key convention ------------------------------------------------------

export function qbtStreamKey(hash: string): string {
  return `qbt-${hash}`;
}

export interface OptionRowIdentity {
  source: string;
  hash: string;
  direct_url?: string | null;
  title: string;
}

export function optionRowKey(opt: OptionRowIdentity, index: number): string {
  return `${opt.source}-${opt.hash || (opt.direct_url ? `url:${opt.direct_url}` : index)}-${opt.title}`;
}

export interface MatchedTorrentRef {
  hash: string;
}

export function optionStreamKey(
  rowKey: string,
  matchedTorrent: MatchedTorrentRef | null | undefined,
): string {
  return matchedTorrent ? qbtStreamKey(matchedTorrent.hash) : rowKey;
}

export function optionRowStartKeys(
  rowKey: string,
  matchedTorrent: MatchedTorrentRef | null | undefined,
): string[] {
  return matchedTorrent
    ? [rowKey, qbtStreamKey(matchedTorrent.hash)]
    : [rowKey];
}

// ----- row state snapshots ------------------------------------------------

export interface StreamRowSessionLike {
  /** Row key that started the session. */
  key?: string;
  session: { hash: string };
}

export interface StreamRowProgressLike {
  progress_pct: number;
}

export interface StreamRowContext {
  startingKey: string | null;
  session: StreamRowSessionLike | null;
  launchedHash: string | null;
  status: StreamRowProgressLike | null;
}

export interface StreamRowContextInput {
  startingKey: string | null;
  session: StreamRowSessionLike | null;
  launchedHash: string | null;
  status: StreamRowProgressLike | null;
}

export function createStreamRowContext(
  input: StreamRowContextInput,
): StreamRowContext {
  return {
    startingKey: input.startingKey,
    session: input.session,
    launchedHash: input.launchedHash,
    status: input.status,
  };
}

export const EMPTY_STREAM_ROW_CONTEXT: StreamRowContext = {
  startingKey: null,
  session: null,
  launchedHash: null,
  status: null,
};

// ----- row state and intent -----------------------------------------------

export type StreamRowAction = "start" | "reopen" | "wait";

export interface StreamRowQuery {
  /** Session/cancel key for this row. */
  key: string;
  /** Additional keys that count as a pending start for this row. */
  startKeys?: readonly string[];
}

export interface StreamRowState {
  key: string;
  isStarting: boolean;
  isStreaming: boolean;
  isLaunched: boolean;
  /** Starting or buffering (waiting for the player to launch). */
  busy: boolean;
  /** Rounded buffer progress while streaming but not launched; null otherwise. */
  progressPct: number | null;
  /** What the Stream control does if activated. */
  action: StreamRowAction;
}

export function streamRowState(
  context: StreamRowContext,
  query: StreamRowQuery,
): StreamRowState {
  const isStarting =
    context.startingKey !== null &&
    (context.startingKey === query.key ||
      (query.startKeys?.includes(context.startingKey) ?? false));
  const session = context.session;
  const isStreaming = session != null && session.key === query.key;
  const isLaunched =
    isStreaming &&
    session != null &&
    context.launchedHash === session.session.hash;
  const busy = isStarting || (isStreaming && !isLaunched);
  const progressPct =
    isStreaming && !isLaunched && context.status
      ? Math.round(context.status.progress_pct)
      : null;
  const action: StreamRowAction = isStarting
    ? "wait"
    : isStreaming
      ? isLaunched
        ? "reopen"
        : "wait"
      : "start";
  return {
    key: query.key,
    isStarting,
    isStreaming,
    isLaunched,
    busy,
    progressPct,
    action,
  };
}

// ----- shared view action shapes ------------------------------------------

export interface ActiveDownloadsStreamActions {
  cancel: (key: string, starting: boolean) => void;
  reopenLaunched: () => void;
  streamActiveTorrent: (torrent?: TorrentItem) => void;
}

export interface DownloadOptionsStreamActions
  extends ActiveDownloadsStreamActions {
  streamOption: (opt: UnifiedTorrentOption, key: string) => void;
}
