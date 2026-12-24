import { useMemo, useRef, useState } from "react";

import type { TrackPrefs } from "@/lib/player/api";
import {
  createRestoreSession,
  type DelayRestoreToken,
  type RestoreSession,
  type RestoreToken,
} from "./restoreSession";

export interface PlayerRestoreActions {
  reset: () => void;
  beginSubtitleAdd: (path: string) => RestoreToken | null;
  subtitleAddCurrent: (token: RestoreToken) => boolean;
  finishSubtitleAdd: (token: RestoreToken) => void;
  beginDelayRestore: (path: string) => DelayRestoreToken | null;
  delayRestoreCurrent: (token: DelayRestoreToken) => boolean;
  setRestoredDelay: (ms: number) => void;
  currentDelay: () => number;
  setManualDelay: (ms: number) => void;
  beginTrackPrefs: (path: string) => RestoreToken | null;
  trackPrefsCurrent: (token: RestoreToken) => boolean;
  setTrackPrefs: (path: string, prefs: TrackPrefs) => void;
  isAudioRestored: (path: string) => boolean;
  markAudioRestored: (path: string) => void;
  isSubRestored: (path: string) => boolean;
  markSubRestored: (path: string) => void;
}

export interface PlayerRestoreResult extends PlayerRestoreActions {
  loadedTrackPrefs: TrackPrefs | null;
  subsDonePath: string | null;
  subDelayMs: number;
}

/**
 * Owns the per-playable restore state and routes it through one session.
 * Call at the old restore-ref spot so consumers keep their hook order.
 */
export function usePlayerRestore(path: string | null): PlayerRestoreResult {
  const sessionRef = useRef<RestoreSession | null>(null);
  if (!sessionRef.current) sessionRef.current = createRestoreSession();
  const session = sessionRef.current;

  /** Remembered track choices of the loaded playable, tagged with its path. */
  const [trackPrefs, setTrackPrefsState] = useState<{ path: string; prefs: TrackPrefs } | null>(
    null,
  );
  /** Path whose resolved subtitle files finished being added (D4). */
  const [subsDonePath, setSubsDonePath] = useState<string | null>(null);
  /** Subtitle delay of the loaded file in milliseconds (C4); mirrored on the native side via `sub-delay`. */
  const [subDelayMs, setSubDelayMs] = useState(0);
  const subDelayRef = useRef(0);
  subDelayRef.current = subDelayMs;

  const loadedTrackPrefs = path && trackPrefs?.path === path ? trackPrefs.prefs : null;

  const actions = useMemo<PlayerRestoreActions>(
    () => ({
      reset() {
        session.reset();
        setSubsDonePath(null);
        setTrackPrefsState(null);
        setSubDelayMs(0);
      },
      beginSubtitleAdd(claimPath) {
        const token = session.beginSubtitleAdd(claimPath);
        if (token) setSubsDonePath(null);
        return token;
      },
      subtitleAddCurrent: (token) => session.subtitleAddCurrent(token),
      finishSubtitleAdd(token) {
        if (session.subtitleAddCurrent(token)) setSubsDonePath(token.path);
      },
      beginDelayRestore: (claimPath) => session.beginDelayRestore(claimPath),
      delayRestoreCurrent: (token) => session.delayRestoreCurrent(token),
      setRestoredDelay(ms) {
        setSubDelayMs(ms);
      },
      currentDelay: () => subDelayRef.current,
      setManualDelay(ms) {
        session.cancelDelayLookup();
        subDelayRef.current = ms;
        setSubDelayMs(ms);
      },
      beginTrackPrefs(claimPath) {
        const token = session.beginTrackPrefs(claimPath);
        if (token) setTrackPrefsState(null);
        return token;
      },
      trackPrefsCurrent: (token) => session.trackPrefsCurrent(token),
      setTrackPrefs(claimPath, prefs) {
        setTrackPrefsState({ path: claimPath, prefs });
      },
      isAudioRestored: (claimPath) => session.isAudioRestored(claimPath),
      markAudioRestored: (claimPath) => session.markAudioRestored(claimPath),
      isSubRestored: (claimPath) => session.isSubRestored(claimPath),
      markSubRestored: (claimPath) => session.markSubRestored(claimPath),
    }),
    [session],
  );

  return {
    ...actions,
    loadedTrackPrefs,
    subsDonePath,
    subDelayMs,
  };
}
