/**
 * Per-playable restore session: owns the generation token and the markers
 * that make load-time subtitle, delay and track restores run once per playable
 * and drop stale async lookups. Pure and alias-free so the Node check runner
 * can import it directly.
 */

export interface RestoreToken {
  readonly path: string;
  readonly generation: number;
}

export interface DelayRestoreToken extends RestoreToken {
  readonly revision: number;
}

export interface RestoreSession {
  /** Clears every marker and invalidates all in-flight tokens. */
  reset(): void;
  /** Claims the once-per-load subtitle add for `path`; null when already claimed. */
  beginSubtitleAdd(path: string): RestoreToken | null;
  subtitleAddCurrent(token: RestoreToken): boolean;
  beginTrackPrefs(path: string): RestoreToken | null;
  trackPrefsCurrent(token: RestoreToken): boolean;
  isAudioRestored(path: string): boolean;
  markAudioRestored(path: string): void;
  isSubRestored(path: string): boolean;
  markSubRestored(path: string): void;
  beginDelayRestore(path: string): DelayRestoreToken | null;
  delayRestoreCurrent(token: DelayRestoreToken): boolean;
  /** A manual delay change wins over a still-pending restore lookup. */
  cancelDelayLookup(): void;
}

export function createRestoreSession(): RestoreSession {
  let generation = 0;
  let delayRevision = 0;
  let subsAddedFor: string | null = null;
  let trackPrefsFor: string | null = null;
  let audioRestoredFor: string | null = null;
  let subRestoredFor: string | null = null;
  let delayRestoredFor: string | null = null;

  return {
    reset() {
      generation += 1;
      delayRevision += 1;
      subsAddedFor = null;
      trackPrefsFor = null;
      audioRestoredFor = null;
      subRestoredFor = null;
      delayRestoredFor = null;
    },
    beginSubtitleAdd(path) {
      if (subsAddedFor === path) return null;
      subsAddedFor = path;
      return { path, generation };
    },
    subtitleAddCurrent(token) {
      return token.generation === generation && subsAddedFor === token.path;
    },
    beginTrackPrefs(path) {
      if (trackPrefsFor === path) return null;
      trackPrefsFor = path;
      return { path, generation };
    },
    trackPrefsCurrent(token) {
      return token.generation === generation && trackPrefsFor === token.path;
    },
    isAudioRestored(path) {
      return audioRestoredFor === path;
    },
    markAudioRestored(path) {
      audioRestoredFor = path;
    },
    isSubRestored(path) {
      return subRestoredFor === path;
    },
    markSubRestored(path) {
      subRestoredFor = path;
    },
    beginDelayRestore(path) {
      if (delayRestoredFor === path) return null;
      delayRestoredFor = path;
      return { path, generation, revision: delayRevision };
    },
    delayRestoreCurrent(token) {
      return (
        token.generation === generation &&
        token.revision === delayRevision &&
        delayRestoredFor === token.path
      );
    },
    cancelDelayLookup() {
      delayRevision += 1;
    },
  };
}
