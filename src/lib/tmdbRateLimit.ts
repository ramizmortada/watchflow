/**
 * Rate-limit handling for TMDB lookups during large imports (e.g. Letterboxd).
 *
 * The shared TMDB proxy allows 60 requests per 10 seconds and 120 cache
 * misses per minute per IP. Instead of firing unpaced chunks of requests,
 * import workers share one gate that spaces requests below those limits and
 * pauses everyone for the `Retry-After` delay whenever a 429 comes back.
 *
 * Self-contained (no imports, no DOM) so `scripts/check-tmdb-gate.mjs` can
 * load it with `node --experimental-strip-types`.
 */

/** Spacing for the shared proxy: 100 requests/min, under the 120/min miss limit. */
export const TMDB_PROXY_INTERVAL_MS = 600;
/** Spacing when a personal TMDB API key bypasses the shared proxy quota. */
export const TMDB_KEY_INTERVAL_MS = 60;
export const TMDB_DEFAULT_RETRY_AFTER_SECONDS = 60;
export const TMDB_MAX_RETRY_AFTER_SECONDS = 600;

export interface TmdbRateLimitInfo {
  retryAfterSeconds: number;
  /** Timestamp (ms) when the shared cooldown ends. */
  until: number;
}

export interface TmdbGateOptions {
  /** Minimum time between two request starts. */
  minIntervalMs: number;
  /** Upper bound for adaptive spacing after repeated rate limits. */
  maxSpacingMs?: number;
  /** How many times a rate-limited task is retried before failing. */
  maxRetries?: number;
  now?: () => number;
  sleep?: (ms: number) => Promise<void>;
  onRateLimit?: (info: TmdbRateLimitInfo) => void;
}

export interface TmdbGateSnapshot {
  spacingMs: number;
  cooldownRemainingMs: number;
  rateLimited: boolean;
}

export interface TmdbGate {
  /** Runs one TMDB request under the gate, retrying after rate limits. */
  run<T>(task: () => Promise<T>, options?: { maxRetries?: number }): Promise<T>;
  /** Current spacing/cooldown, for status text in the UI. */
  snapshot(): TmdbGateSnapshot;
}

/** Pacing interval for the import based on whether a personal key is active. */
export function tmdbIntervalMs(hasOwnKey: boolean): number {
  return hasOwnKey ? TMDB_KEY_INTERVAL_MS : TMDB_PROXY_INTERVAL_MS;
}

/**
 * Recognises the backend's TMDB rate-limit error and reads the `retry in Ns`
 * hint. Returns null for any other error so ordinary failures are not
 * retried.
 */
export function parseTmdbRateLimitError(
  message: string,
): { retryAfterSeconds: number } | null {
  if (!/tmdb rate limit/i.test(message)) return null;
  const match = /retry (?:after|in) (\d+)\s*s/i.exec(message);
  const parsed = match ? Number(match[1]) : Number.NaN;
  const seconds =
    Number.isFinite(parsed) && parsed > 0
      ? parsed
      : TMDB_DEFAULT_RETRY_AFTER_SECONDS;
  return {
    retryAfterSeconds: Math.min(
      Math.max(1, Math.ceil(seconds)),
      TMDB_MAX_RETRY_AFTER_SECONDS,
    ),
  };
}

function errorText(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

export function createTmdbGate(options: TmdbGateOptions): TmdbGate {
  const baseSpacing = Math.max(0, Math.floor(options.minIntervalMs));
  const maxSpacing = Math.max(
    baseSpacing,
    options.maxSpacingMs ?? Math.max(baseSpacing * 4, baseSpacing + 400),
  );
  const defaultMaxRetries = Math.max(0, options.maxRetries ?? 12);
  const now = options.now ?? (() => Date.now());
  const sleep =
    options.sleep ??
    ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)));

  let spacing = baseSpacing;
  let nextSlotAt = 0;
  let cooldownUntil = 0;
  let tail: Promise<void> = Promise.resolve();

  function noteRateLimit(retryAfterSeconds: number): TmdbRateLimitInfo {
    const seconds = Math.min(
      Math.max(1, Math.ceil(retryAfterSeconds)),
      TMDB_MAX_RETRY_AFTER_SECONDS,
    );
    cooldownUntil = Math.max(cooldownUntil, now() + seconds * 1000);
    // Widen the spacing so the next burst doesn't immediately trip the limit.
    spacing = Math.min(
      maxSpacing,
      Math.max(spacing + 100, Math.round(spacing * 1.25)),
    );
    const info = { retryAfterSeconds: seconds, until: cooldownUntil };
    options.onRateLimit?.(info);
    return info;
  }

  async function waitTurn(): Promise<void> {
    // Reserve turns one at a time so concurrent workers never pick the same slot.
    let release!: () => void;
    const previous = tail;
    tail = new Promise<void>((resolve) => {
      release = resolve;
    });
    await previous;
    try {
      while (true) {
        const current = now();
        const startAt = Math.max(nextSlotAt, cooldownUntil);
        const wait = startAt - current;
        if (wait <= 0) {
          nextSlotAt = current + spacing;
          return;
        }
        // A cooldown may be set or extended while we sleep; loop and re-check.
        await sleep(wait);
      }
    } finally {
      release();
    }
  }

  async function run<T>(
    task: () => Promise<T>,
    runOptions?: { maxRetries?: number },
  ): Promise<T> {
    const maxRetries = Math.max(0, runOptions?.maxRetries ?? defaultMaxRetries);
    let retries = 0;
    while (true) {
      await waitTurn();
      try {
        return await task();
      } catch (err) {
        const limited = parseTmdbRateLimitError(errorText(err));
        if (!limited || retries >= maxRetries) throw err;
        retries += 1;
        noteRateLimit(limited.retryAfterSeconds);
        // Next iteration's waitTurn waits out the shared cooldown.
      }
    }
  }

  return {
    run,
    snapshot() {
      const remaining = Math.max(0, cooldownUntil - now());
      return {
        spacingMs: spacing,
        cooldownRemainingMs: remaining,
        rateLimited: remaining > 0,
      };
    },
  };
}
