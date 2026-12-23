import { useCallback, useEffect, useRef, useState } from "react";
import { api } from "@/lib/api";
import { openInPlayer, type PlaybackMeta } from "@/lib/playback";
import type { StreamBufferStatus, StreamSession } from "@/types";
import type { ToastContent } from "@/components/ui/toast";

export interface ActiveStreamSession {
  session: StreamSession;
  title: string;
  /** Row key that started this session (built by `media-detail/streamRows.ts`). */
  key?: string;
  /** Library context for movie streams (null / undefined = untracked). */
  playback?: PlaybackMeta | null;
}

export interface BeginStreamInfo {
  title: string;
  /** Same row key as `ActiveStreamSession.key` (see `media-detail/streamRows.ts`). */
  key?: string;
  playback?: PlaybackMeta | null;
  /** Re-run the action that started this session (used by the Retry button). */
  retry?: () => void;
}

/** How long a start/stream invoke may hang before we surface an error. */
export const STREAM_START_TIMEOUT_MS = 25000;
/** No new bytes for this long while buffering -> offer Cancel / Keep waiting. */
export const STREAM_STALL_TIMEOUT_MS = 25000;

export function withStreamTimeout<T>(
  promise: Promise<T>,
  ms = STREAM_START_TIMEOUT_MS,
  message = "The stream did not start in time. Check the download connection and try again.",
): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(message)), ms);
    promise.then(
      (value) => {
        clearTimeout(timer);
        resolve(value);
      },
      (err) => {
        clearTimeout(timer);
        reject(err);
      },
    );
  });
}

/** States after which another buffer poll cannot make progress on its own. */
function terminalMessage(st: StreamBufferStatus): string | null {
  const state = st.state.toLowerCase();
  if (state === "error") return st.error_message || "The download failed.";
  if (state === "missing") return st.error_message || "This download no longer exists.";
  if (state === "pauseddl" || state === "stoppeddl") {
    return st.error_message || "Stream paused — resume the download to continue.";
  }
  return null;
}

function formatSpeed(bytesPerSecond: number): string {
  if (!bytesPerSecond || bytesPerSecond <= 0) return "";
  const mb = bytesPerSecond / (1024 * 1024);
  if (mb >= 1) return `${mb.toFixed(1)} MB/s`;
  return `${Math.max(1, Math.round(bytesPerSecond / 1024))} KB/s`;
}

interface UseStreamSessionOptions {
  showToast: (input: ToastContent) => void;
  dismissToast: () => void;
  /** Fired after a buffered stream is handed to the player. */
  onLaunched?: () => void;
  pollIntervalMs?: number;
  stallTimeoutMs?: number;
}

/**
 * Shared "wait for buffer, then launch the player" state machine used by the
 * title page and the Downloads view. Handles start timeouts, terminal states,
 * a stall watchdog, a persistent buffering toast with Cancel, and cancelling
 * the underlying direct download via `cancel_stream`.
 */
export function useStreamSession({
  showToast,
  dismissToast,
  onLaunched,
  pollIntervalMs = 1000,
  stallTimeoutMs = STREAM_STALL_TIMEOUT_MS,
}: UseStreamSessionOptions) {
  const [streamSession, setStreamSession] = useState<ActiveStreamSession | null>(null);
  const [streamStatus, setStreamStatus] = useState<StreamBufferStatus | null>(null);
  const [streamError, setStreamError] = useState<string | null>(null);
  const [launchedHash, setLaunchedHash] = useState<string | null>(null);

  const showToastRef = useRef(showToast);
  const dismissToastRef = useRef(dismissToast);
  const onLaunchedRef = useRef(onLaunched);
  useEffect(() => {
    showToastRef.current = showToast;
  }, [showToast]);
  useEffect(() => {
    dismissToastRef.current = dismissToast;
  }, [dismissToast]);
  useEffect(() => {
    onLaunchedRef.current = onLaunched;
  }, [onLaunched]);

  const activeRef = useRef<ActiveStreamSession | null>(null);
  const runIdRef = useRef(0);
  const launchedRef = useRef<string | null>(null);
  const retryRef = useRef<(() => void) | null>(null);
  const lastToastRef = useRef<string>("");
  const stallRef = useRef({ bytes: -1, pct10: -1, since: Date.now(), warned: false });
  const startTicketRef = useRef(0);
  const cancelRef = useRef<() => Promise<void>>(async () => {});

  // -- start-attempt tickets (lets the X button abandon a pending start) ----

  const nextStartTicket = useCallback(() => {
    startTicketRef.current += 1;
    return startTicketRef.current;
  }, []);

  const isStartCurrent = useCallback(
    (ticket: number) => startTicketRef.current === ticket,
    [],
  );

  const abandonStart = useCallback(() => {
    startTicketRef.current += 1;
  }, []);

  // -- session control -------------------------------------------------------

  const clearStream = useCallback(() => {
    runIdRef.current += 1;
    activeRef.current = null;
    retryRef.current = null;
    launchedRef.current = null;
    lastToastRef.current = "";
    setStreamSession(null);
    setStreamStatus(null);
    setLaunchedHash(null);
  }, []);

  const beginStream = useCallback((session: StreamSession, info: BeginStreamInfo) => {
    runIdRef.current += 1;
    launchedRef.current = null;
    retryRef.current = info.retry ?? null;
    lastToastRef.current = "";
    stallRef.current = { bytes: -1, pct10: -1, since: Date.now(), warned: false };
    setStreamError(null);
    setStreamStatus(null);
    setLaunchedHash(null);
    setStreamSession({
      session,
      title: info.title,
      key: info.key,
      playback: info.playback ?? null,
    });
  }, []);

  const cancelStream = useCallback(async () => {
    const active = activeRef.current;
    if (!active) return;
    const hash = active.session.hash;
    const isDirect = hash.toLowerCase().startsWith("direct-");
    clearStream();
    if (hash) {
      try {
        await api.cancelStream(hash);
      } catch {
        // The wait is already gone client-side; nothing more to do.
      }
    }
    showToastRef.current({
      message: isDirect
        ? "Stream cancelled — download paused"
        : "Stopped waiting for stream",
      variant: "info",
      durationMs: 3000,
    });
  }, [clearStream]);

  cancelRef.current = cancelStream;

  // -- polling + watchdog ----------------------------------------------------

  useEffect(() => {
    activeRef.current = streamSession;
    if (!streamSession) return;
    const session = streamSession;
    const hash = session.session.hash;
    const runId = ++runIdRef.current;
    let disposed = false;
    let timer: ReturnType<typeof setTimeout> | null = null;
    let pollFailures = 0;

    const isStale = () => disposed || runId !== runIdRef.current;

    const updateBufferingToast = (st: StreamBufferStatus) => {
      const pct = Math.round(st.progress_pct);
      const speed = formatSpeed(st.download_speed);
      const state = st.state.toLowerCase();
      let message: string;
      if (
        state === "connecting" ||
        state === "metadl" ||
        state === "queueddl" ||
        (st.downloaded_bytes === 0 && pct === 0)
      ) {
        message = `Connecting to stream for "${session.title}"...`;
      } else if (speed) {
        message = `Buffering "${session.title}" — ${pct}% · ${speed}`;
      } else if (pct > 0) {
        message = `Buffering "${session.title}" — ${pct}%`;
      } else {
        message = `Buffering "${session.title}"...`;
      }
      if (message === lastToastRef.current) return;
      lastToastRef.current = message;
      showToastRef.current({
        message,
        variant: "info",
        durationMs: 0,
        actions: [
          {
            label: "Cancel",
            onAction: () => {
              void cancelRef.current();
            },
          },
        ],
      });
    };

    const failStream = (
      message: string,
      variant: "info" | "error",
      offerRetry = true,
    ) => {
      if (isStale()) return;
      runIdRef.current += 1;
      activeRef.current = null;
      lastToastRef.current = "";
      setStreamError(message);
      setStreamSession(null);
      setStreamStatus(null);
      setLaunchedHash(null);
      const retry = offerRetry ? retryRef.current : null;
      retryRef.current = null;
      showToastRef.current({
        message,
        variant,
        dismissible: true,
        durationMs: variant === "error" ? 10000 : 6000,
        actions: retry
          ? [
              {
                label: "Retry",
                onAction: () => {
                  retry();
                },
              },
            ]
          : undefined,
      });
    };

    const poll = async () => {
      if (isStale()) return;
      let st: StreamBufferStatus;
      try {
        st = await api.getStreamBufferStatus(hash);
      } catch (e) {
        if (isStale()) return;
        pollFailures += 1;
        if (pollFailures >= 3) {
          const msg = e instanceof Error ? e.message : String(e);
          failStream(`Lost contact with the download: ${msg}`, "error");
          return;
        }
        timer = setTimeout(poll, pollIntervalMs);
        return;
      }
      pollFailures = 0;
      if (isStale()) return;
      setStreamStatus(st);

      const launched = launchedRef.current === hash;

      if (st.ready) {
        if (!launched) {
          launchedRef.current = hash;
          lastToastRef.current = "";
          setLaunchedHash(hash);
          try {
            await openInPlayer(
              {
                kind: "stream",
                url: session.session.stream_url,
                filePath: st.file_path,
                streamHash: session.session.hash || null,
              },
              { title: session.title, ...(session.playback ?? {}) },
            );
            if (isStale()) return;
            showToastRef.current({
              message: "Stream ready — launched player",
              variant: "success",
              durationMs: 3000,
            });
            onLaunchedRef.current?.();
          } catch (e) {
            if (isStale()) return;
            const msg = e instanceof Error ? e.message : String(e);
            setStreamError(msg);
            const retry = retryRef.current;
            showToastRef.current({
              message: msg,
              variant: "error",
              dismissible: true,
              durationMs: 10000,
              actions: retry
                ? [
                    {
                      label: "Retry",
                      onAction: () => {
                        retry();
                      },
                    },
                  ]
                : undefined,
            });
          }
        }
        timer = setTimeout(poll, pollIntervalMs);
        return;
      }

      const terminal = terminalMessage(st);
      if (terminal) {
        const state = st.state.toLowerCase();
        // A paused download is not a failure: plain info toast, no action button.
        const paused = state === "pauseddl" || state === "stoppeddl";
        failStream(terminal, paused ? "info" : "error", !paused);
        return;
      }

      // Not launched yet: keep the persistent toast in sync.
      updateBufferingToast(st);

      // Stall watchdog. progress_pct is the only signal for HLS downloads.
      const now = Date.now();
      const stall = stallRef.current;
      const pct10 = Math.floor(st.progress_pct * 10);
      if (st.downloaded_bytes !== stall.bytes || pct10 !== stall.pct10) {
        stall.bytes = st.downloaded_bytes;
        stall.pct10 = pct10;
        stall.since = now;
        stall.warned = false;
      }
      const state = st.state.toLowerCase();
      const waitingForMetadata =
        state === "connecting" ||
        state === "metadl" ||
        state === "queueddl" ||
        (st.downloaded_bytes === 0 && pct10 <= 0);
      const limit = waitingForMetadata ? stallTimeoutMs * 2 : stallTimeoutMs;
      if (!stall.warned && now - stall.since > limit) {
        stall.warned = true;
        showToastRef.current({
          message: `Stream stalled — no data received for "${session.title}"`,
          variant: "info",
          durationMs: 0,
          dismissible: true,
          actions: [
            {
              label: "Cancel",
              onAction: () => {
                void cancelRef.current();
              },
            },
          ],
        });
      }

      timer = setTimeout(poll, pollIntervalMs);
    };

    void poll();

    return () => {
      disposed = true;
      if (timer) clearTimeout(timer);
      if (activeRef.current === session) dismissToastRef.current();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [streamSession, pollIntervalMs, stallTimeoutMs]);

  return {
    streamSession,
    streamStatus,
    streamError,
    setStreamError,
    /** Hash of the session whose player has already been launched. */
    launchedHash,
    beginStream,
    cancelStream,
    clearStream,
    nextStartTicket,
    isStartCurrent,
    abandonStart,
  };
}
