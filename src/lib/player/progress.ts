import { api } from "@/lib/api";
import type { PlayerSnapshot } from "@/lib/player/api";

/** Save a heartbeat every 5 s while playing (plan §1.7). */
const HEARTBEAT_MS = 5000;
/** Polls run ~5/s; a longer gap (suspended window, debugger) is not played time. */
const MAX_TICK_DELTA_MS = 2000;
const COMPLETION_MIN_DURATION_MS = 60_000;
const COMPLETION_TAIL_MS = 60_000;
const COMPLETION_TAIL_RATIO = 0.1;
const COMPLETION_RESUME_TAIL_MS = 60_000;

/**
 * Matches `is_completion` in `src-tauri/src/db.rs` (rule R3): EOF, or inside
 * the last minute (last 10 % for playables just over the 60 s minimum).
 */
export function isCompletion(
  positionMs: number | null | undefined,
  durationMs: number | null | undefined,
  eof: boolean,
): boolean {
  if (
    durationMs == null ||
    !Number.isFinite(durationMs) ||
    durationMs < COMPLETION_MIN_DURATION_MS
  ) {
    return false;
  }
  if (eof) return true;
  const tail = Math.min(COMPLETION_TAIL_MS, durationMs * COMPLETION_TAIL_RATIO);
  return (
    positionMs != null &&
    Number.isFinite(positionMs) &&
    positionMs >= durationMs - tail
  );
}

export interface ProgressToastAction {
  label: string;
  onAction: () => void;
}

export interface ProgressToast {
  message: string;
  /** Optional dim second line (episode code / title) for the over-video card. */
  meta?: string;
  actions?: ProgressToastAction[];
  durationMs?: number;
}

export interface ProgressTrackerCallbacks {
  /** Move the loaded video to `ms` (resume); does not change the pause state. */
  seekTo: (ms: number) => void;
  /** Reload the current source and park it paused at 0 (Stop after EOF). */
  reload: () => void;
  /** Seek to the beginning and pause (Stop while still loaded). */
  restart: () => void;
  notify: (toast: ProgressToast) => void;
  onLibraryChanged: () => void;
  onLogEntry: (mediaItemId: number) => void;
  /** Undo pressed on the completion toast (E5: cancels the next-episode countdown). */
  onUndoCompletion?: () => void;
}

interface Session {
  /** Playable identity (`mediaItemId:season:episode:fileId`). */
  key: string;
  mediaItemId: number;
  season: number;
  episode: number;
  fileId: number | null;
  episodeTitle: string | null;
  runtime: number | null;
  durationMs: number | null;
  /** True once the stored resume point has been fetched. */
  started: boolean;
  /** Saved position before the current playback reached completion (Undo target). */
  lastSavedPosMs: number;
  /** Most recent observed position of this session's file. */
  lastPositionMs: number;
  /** Played time (ms) not yet sent to the DB. */
  unflushedMs: number;
  /** Monotonic time of the previous playing observation (`null` while not playing). */
  lastTickAt: number | null;
  /** Monotonic time of the last save (heartbeat clock). */
  lastSaveAt: number;
  completed: boolean;
  /** Set by Undo: the user unmarked this playable, so it must not complete again this session. */
  completionDisabled: boolean;
  /** Bookmark restored by Undo (captured when this session completed). */
  restorePosMs: number;
  /** Do not persist anything when this session ends (Start over / Undo after EOF). */
  discard: boolean;
  wasPlaying: boolean;
  seekedBeforeStart: boolean;
}

function sessionKeyOf(snap: PlayerSnapshot): string | null {
  const ctx = snap.playback;
  if (!ctx || ctx.mediaItemId == null) return null;
  return `${ctx.mediaItemId}:${ctx.season ?? 0}:${ctx.episode ?? 0}:${ctx.fileId ?? "none"}`;
}

/**
 * Watches the mpv snapshot and writes playback_progress for the loaded
 * playable (plan B4): resume seek on session start, 5 s heartbeat plus saves
 * on pause / seek / track change / close, completion at 90 % or EOF with an
 * Undo toast (only when something was newly ticked), and Start over.
 *
 * All DB writes run through one promise chain, so a completion is always
 * written before the next session's `get_playback_state` reads the row.
 */
export class PlaybackTracker {
  private session: Session | null = null;
  private latestSnap: PlayerSnapshot | null = null;
  private queue: Promise<void> = Promise.resolve();

  constructor(private readonly callbacks: ProgressTrackerCallbacks) {}

  private enqueue(task: () => Promise<unknown>): Promise<void> {
    const run = this.queue.then(task).then(
      () => undefined,
      (err) => {
        console.error("Playback progress:", err);
      },
    );
    this.queue = run;
    return run;
  }

  /** One poll's snapshot (called ~5 times a second). */
  observe(snap: PlayerSnapshot | null): void {
    this.latestSnap = snap;
    if (!snap) return;
    const now = performance.now();
    const ctx = snap.playback;
    const loadedTrackable = snap.loaded && !!snap.path && ctx?.mediaItemId != null;

    let session = this.session;
    if (session && !this.matchesSession(session, snap)) {
      this.finishSession(session, now);
      session = this.session;
    }
    if (!session && loadedTrackable) {
      this.startSession(snap);
      session = this.session;
    }
    if (!session) return;

    if (snap.durationMs != null && snap.durationMs > 0) {
      session.durationMs = snap.durationMs;
    }
    if (snap.loaded || snap.eofReached) {
      session.lastPositionMs = snap.positionMs;
    }
    if (!session.started || session.completed) return;

    const loaded = snap.loaded && !snap.error;
    const playing = loaded && !snap.paused && !snap.buffering && !snap.eofReached;
    if (playing) {
      if (session.lastTickAt == null) {
        session.lastTickAt = now;
      } else {
        const delta = Math.min(Math.max(now - session.lastTickAt, 0), MAX_TICK_DELTA_MS);
        if (delta > 0) session.unflushedMs += delta;
        session.lastTickAt = now;
      }
    } else {
      session.lastTickAt = null;
    }

    // Completion is checked before pause/heartbeat saves so the row is never
    // written with a near-end position that Undo would restore to.
    if (
      !session.completionDisabled &&
      isCompletion(
        snap.positionMs,
        snap.durationMs ?? session.durationMs,
        !!snap.eofReached,
      )
    ) {
      this.completeSession(session, snap);
      return;
    }

    // Pause edge: save immediately (position + played time).
    if (session.wasPlaying && !playing && loaded && !snap.eofReached) {
      this.saveNow(session, snap.positionMs, snap.durationMs, now);
    }
    session.wasPlaying = playing;

    // Heartbeat while playing.
    if (playing && now - session.lastSaveAt >= HEARTBEAT_MS) {
      this.saveNow(session, snap.positionMs, snap.durationMs, now);
    }
  }

  /** Called by the player's own seek controls before moving the video. */
  noteSeek(targetMs: number): void {
    const session = this.session;
    if (!session || session.completed || session.discard) return;
    const now = performance.now();
    if (session.lastTickAt != null) {
      const delta = Math.min(Math.max(now - session.lastTickAt, 0), MAX_TICK_DELTA_MS);
      if (delta > 0) session.unflushedMs += delta;
      session.lastTickAt = now;
    }
    if (!session.started) session.seekedBeforeStart = true;
    const duration = session.durationMs;
    const target =
      duration != null && duration > 0
        ? Math.max(0, Math.min(targetMs, duration))
        : Math.max(0, targetMs);
    const beforeSeek = session.lastPositionMs;
    session.lastPositionMs = target;
    if (isCompletion(target, duration, false)) {
      // The seek itself completes the playable: keep the pre-completion
      // bookmark as the Undo target and let completion write the finished row.
      // Where the user was just before the seek is the best Undo target (when
      // that position was a normal, pre-completion one).
      if (beforeSeek > 0 && !isCompletion(beforeSeek, duration, false)) {
        session.lastSavedPosMs = beforeSeek;
      }
      return;
    }
    if (!session.started) return;
    session.lastSavedPosMs = target;
    this.saveNow(session, target, duration, now);
  }

  /** Persists the current position/played time (window close, track change). */
  flush(): Promise<void> {
    const session = this.session;
    if (!session || !session.started || session.completed || session.discard) {
      return this.queue;
    }
    const now = performance.now();
    if (session.lastTickAt != null) {
      const delta = Math.min(Math.max(now - session.lastTickAt, 0), MAX_TICK_DELTA_MS);
      if (delta > 0) session.unflushedMs += delta;
      session.lastTickAt = now;
    }
    const snap = this.latestSnap;
    let position = session.lastPositionMs;
    let duration = session.durationMs;
    if (
      snap &&
      (snap.loaded || snap.eofReached) &&
      snap.playback &&
      sessionKeyOf(snap) === session.key
    ) {
      position = snap.positionMs;
      if (snap.durationMs != null && snap.durationMs > 0) duration = snap.durationMs;
    }
    session.wasPlaying = false;
    this.saveNow(session, position, duration, now);
    return this.queue;
  }

  /** Clears the bookmark and stops at 0 (paused) without touching ticks or status. */
  async startOver(): Promise<void> {
    const session = this.session;
    if (!session) return;
    const snap = this.latestSnap;
    const ended = !!snap?.eofReached && !snap.loaded && !snap.error;
    session.discard = true;
    this.session = null;
    const done = this.enqueue(async () => {
      await api.clearPlaybackState({
        mediaItemId: session.mediaItemId,
        seasonNumber: session.season,
        episodeNumber: session.episode,
      });
      this.callbacks.onLibraryChanged();
    });
    if (ended) {
      this.callbacks.reload();
    } else if (snap?.loaded) {
      this.callbacks.restart();
    }
    await done;
  }

  // ----- internals ---------------------------------------------------------

  private matchesSession(session: Session, snap: PlayerSnapshot): boolean {
    if (sessionKeyOf(snap) !== session.key) return false;
    if (snap.loaded && snap.path && !snap.error) return true;
    // EOF keeps the library context but clears path/loaded; the session stays
    // alive so EOF itself can trigger completion and later replay starts fresh.
    return !!snap.eofReached && !snap.loaded && !snap.error;
  }

  private startSession(snap: PlayerSnapshot): void {
    const ctx = snap.playback!;
    const mediaItemId = ctx.mediaItemId!;
    const key = sessionKeyOf(snap)!;
    const session: Session = {
      key,
      mediaItemId,
      season: ctx.season ?? 0,
      episode: ctx.episode ?? 0,
      fileId: ctx.fileId ?? null,
      episodeTitle: ctx.episodeTitle ?? null,
      runtime: ctx.runtime ?? null,
      durationMs: snap.durationMs != null && snap.durationMs > 0 ? snap.durationMs : null,
      started: false,
      lastSavedPosMs: 0,
      lastPositionMs: snap.positionMs,
      unflushedMs: 0,
      lastTickAt: null,
      lastSaveAt: performance.now(),
      completed: false,
      completionDisabled: false,
      restorePosMs: 0,
      discard: false,
      wasPlaying: false,
      seekedBeforeStart: false,
    };
    this.session = session;
    const durationArg =
      snap.durationMs != null && snap.durationMs > 0 ? Math.round(snap.durationMs) : null;
    this.enqueue(async () => {
      if (this.session !== session) return;
      let state: Awaited<ReturnType<typeof api.getPlaybackState>> | null = null;
      try {
        state = await api.getPlaybackState({
          mediaItemId,
          seasonNumber: session.season,
          episodeNumber: session.episode,
          durationMs: durationArg,
        });
      } catch (err) {
        console.error("Playback progress:", err);
      }
      if (this.session !== session) return;
      const startPos = Math.max(0, Math.round(state?.resume_position_ms ?? 0));
      session.started = true;
      session.lastSaveAt = performance.now();
      if (session.seekedBeforeStart) return;
      session.lastSavedPosMs = startPos;
      session.lastPositionMs = startPos;
      if (startPos > 0) {
        this.callbacks.seekTo(startPos);
      }
    });
  }

  private finishSession(session: Session, now: number): void {
    this.session = null;
    if (session.discard || session.completed || !session.started) return;
    if (session.lastTickAt != null) {
      const delta = Math.min(Math.max(now - session.lastTickAt, 0), MAX_TICK_DELTA_MS);
      if (delta > 0) session.unflushedMs += delta;
      session.lastTickAt = null;
    }
    // Track change / file replaced: save the last known position and played time.
    this.saveNow(session, session.lastPositionMs, session.durationMs, now);
  }

  private takeWatchSeconds(session: Session): number {
    if (session.unflushedMs <= 0) return 0;
    const seconds = Math.floor(session.unflushedMs / 1000);
    session.unflushedMs -= seconds * 1000;
    return seconds;
  }

  private saveNow(
    session: Session,
    positionMs: number,
    durationMs: number | null,
    now: number,
  ): void {
    if (session.discard) return;
    const duration =
      durationMs != null && Number.isFinite(durationMs) && durationMs > 0
        ? Math.round(durationMs)
        : session.durationMs != null
          ? Math.round(session.durationMs)
          : null;
    let position =
      Number.isFinite(positionMs) && positionMs > 0 ? Math.round(positionMs) : 0;
    // After Undo the session keeps playing in the end tail: keep the bookmark
    // resumable (never inside the last minute) instead of overwriting the
    // restored position with a non-resumable near-end one.
    if (session.completionDisabled && duration != null) {
      position = Math.min(position, Math.max(0, duration - COMPLETION_RESUME_TAIL_MS));
    }
    const clampedDuration = duration != null && position > duration ? duration : position;
    const watchSeconds = this.takeWatchSeconds(session);
    session.lastSavedPosMs = clampedDuration;
    session.lastSaveAt = now;
    session.lastPositionMs = clampedDuration;
    const mediaItemId = session.mediaItemId;
    const seasonNumber = session.season;
    const episodeNumber = session.episode;
    this.enqueue(() =>
      api.savePlaybackProgress({
        mediaItemId,
        seasonNumber,
        episodeNumber,
        positionMs: clampedDuration,
        durationMs: duration,
        watchSeconds,
      }),
    );
  }

  private completeSession(session: Session, snap: PlayerSnapshot): void {
    session.completed = true;
    session.wasPlaying = false;
    session.lastTickAt = null;
    const durationRaw = snap.durationMs ?? session.durationMs;
    const duration =
      durationRaw != null && Number.isFinite(durationRaw) && durationRaw > 0
        ? Math.round(durationRaw)
        : null;
    // Undo returns to the pre-completion bookmark, never inside the last
    // minute (which would not be resumable).
    const restorePos =
      session.lastSavedPosMs > 0
        ? Math.min(
            Math.round(session.lastSavedPosMs),
            duration != null ? Math.max(0, duration - COMPLETION_RESUME_TAIL_MS) : Math.round(session.lastSavedPosMs),
          )
        : 0;
    session.restorePosMs = restorePos;
    const position = Math.max(0, Math.round(snap.positionMs));
    const watchSeconds = this.takeWatchSeconds(session);
    const params = {
      mediaItemId: session.mediaItemId,
      seasonNumber: session.season,
      episodeNumber: session.episode,
      episodeTitle: session.episodeTitle,
      runtime: session.runtime,
      fileId: session.fileId,
      durationMs: duration,
    };
    this.enqueue(async () => {
      try {
        await api.savePlaybackProgress({
          mediaItemId: session.mediaItemId,
          seasonNumber: session.season,
          episodeNumber: session.episode,
          positionMs: position,
          durationMs: duration,
          watchSeconds,
        });
      } catch (err) {
        console.error("Playback progress:", err);
      }
      let outcome: Awaited<ReturnType<typeof api.completePlayable>>;
      try {
        outcome = await api.completePlayable(params);
      } catch (err) {
        console.error("Playback progress:", err);
        session.completed = false;
        return;
      }
      this.callbacks.onLibraryChanged();
      this.showCompletionToast(session, params, outcome);
    });
  }

  private showCompletionToast(
    session: Session,
    params: {
      mediaItemId: number;
      seasonNumber: number;
      episodeNumber: number;
      episodeTitle: string | null;
      runtime: number | null;
      fileId: number | null;
      durationMs: number | null;
    },
    outcome: { can_undo: boolean; media_type: string; series_complete: boolean },
  ): void {
    const canUndo = outcome.can_undo;
    // "Log entry" logs the title itself, so it is offered only for a movie or
    // when the final unwatched episode of a TV show was just completed.
    const canLogEntry = outcome.media_type === "movie" || outcome.series_complete;
    const actions: ProgressToastAction[] = [];
    if (canUndo) {
      actions.push({
        label: "Undo",
        onAction: () => this.undoCompletion(session),
      });
    }
    if (canLogEntry) {
      actions.push({
        label: "Log entry",
        onAction: () => this.callbacks.onLogEntry(params.mediaItemId),
      });
    }
    // Nothing meaningful to offer (already ticked regular episode): no card.
    if (actions.length === 0) return;
    const code =
      params.seasonNumber > 0 && params.episodeNumber > 0
        ? `S${String(params.seasonNumber).padStart(2, "0")}E${String(params.episodeNumber).padStart(2, "0")}`
        : "";
    const episodeMeta =
      !canLogEntry && code
        ? params.episodeTitle
          ? `${code} · ${params.episodeTitle}`
          : code
        : undefined;
    this.callbacks.notify({
      message: canUndo ? "Marked as watched" : "Finished",
      meta: episodeMeta,
      actions,
      durationMs: 8000,
    });
  }

  private undoCompletion(session: Session): void {
    // Undo now only takes tracking back; it must not move or reload the player.
    // E5: it also cancels any running next-episode countdown for this playable.
    this.callbacks.onUndoCompletion?.();
    const restorePos = session.restorePosMs;
    this.enqueue(async () => {
      await api.undoPlaybackCompletion({
        mediaItemId: session.mediaItemId,
        seasonNumber: session.season,
        episodeNumber: session.episode,
        positionMs: restorePos,
      });
      this.callbacks.onLibraryChanged();
    });

    // Undo only takes tracking back; it must not move or reload the player.
    // Whatever the player reports next, this session must never complete
    // again (a fresh session from a replay / new load can complete normally).
    session.completed = false;
    session.completionDisabled = true;
    session.lastTickAt = null;
    session.wasPlaying = false;
    if (this.session !== session) return;
    const snap = this.latestSnap;
    if (snap?.loaded && !snap.eofReached && !snap.error) {
      // Still loaded: keep the session (heartbeats keep playing time and a
      // resumable bookmark) with completion disabled.
      return;
    }
    // End of file (or mpv already idle): leave the player in its "Finished"
    // state. The restored bookmark is read by the fresh session the next time
    // the user presses Play.
    session.discard = true;
    this.session = null;
  }
}
