import type { MpvTrack } from "@/lib/player/api";
import type { PlayerMouseActionId } from "@/lib/player/mouse";
import { trackSignature } from "@/lib/player/prefs";
import type { PlayerActionId } from "@/lib/player/shortcuts";

export type PlayerStatus = "attaching" | "ready" | "error";

/** Every player panel is its own docked panel and shares one open slot (D3, D5, E3, E4). */
export type PlayerPanel =
  | "subtitles"
  | "playback"
  | "chapters"
  | "playlist"
  | "shortcuts"
  | null;

/** Keyboard actions plus the mouse-only action catalog (E1). */
export type RunnerAction = PlayerActionId | PlayerMouseActionId;

/** Default seconds before auto-advancing to the next episode (E5). */
export const NEXT_EPISODE_COUNTDOWN_SECONDS = 10;

export const VIDEO_EXTENSIONS = ["mkv", "mp4", "m4v", "mov", "avi", "webm", "ts", "m2ts", "wmv", "flv"];
export const SUBTITLE_EXTENSIONS = ["srt", "ass", "ssa", "vtt", "sub"];
export const CHROME_HIDE_DELAY_MS = 3000;
export const SEEK_HOLD_MS = 450;
/** How long a footer notice ("Subtitles: English") stays on screen. */
export const NOTICE_MS = 2500;
/** How long an OSD toast (volume / speed / delay / seek jump) stays on screen. */
export const OSD_MS = 1800;
/**
 * mpv `osd-overlay` id for OSD toasts over the video. Coordinates use the
 * stage's physical pixel space (the current mpv surface size), so the toast
 * keeps the same CSS size at any window size / DPI.
 */
export const OSD_OVERLAY_ID = 1;
/**
 * Fullscreen hover zones (CSS px): the top strip shows the header overlay bar,
 * the bottom strip the footer overlay bar. The OSD toast and the bottom-right
 * cards reserve these strips while fullscreen chrome is active, so a bar
 * appearing on hover never covers them (and they never have to move).
 */
export const FULLSCREEN_HEADER_ZONE = 48;
export const FULLSCREEN_FOOTER_ZONE = 72;
/**
 * Second `osd-overlay` id for the bottom-right overlay cards (completion
 * toast + next-episode countdown, Round 4). Drawn in the stage's physical
 * pixel space via `layoutOverlayCards`, with hit regions reported to Rust.
 */
export const CARDS_OVERLAY_ID = 2;

/** Mini player (D4): how long the hover bar stays up after pointer activity. */
export const MINI_BAR_HIDE_MS = 2500;
/** Debounce for saving the volume preference (speed / fullscreen save at once). */
export const PREFS_SAVE_DELAY_MS = 400;
/** Parks the native video host off-screen (clipped by the window) while a DOM panel covers the stage. */
export const HIDDEN_RECT: [number, number, number, number] = [-10, -10, 1, 1];
/** Largest subtitle delay accepted either way (matches `SUBTITLE_DELAY_MAX_MS` in Rust). */
export const SUBTITLE_DELAY_LIMIT_MS = 60_000;

/** "+1.0 s" / "−0.5 s" / "0.0 s" for notices and the delay control. */
export function formatDelay(ms: number): string {
  if (ms === 0) return "0.0 s";
  return `${ms > 0 ? "+" : "−"}${Math.abs(ms / 1000).toFixed(1)} s`;
}

export function fileName(path: string): string {
  const parts = path.split(/[\\/]/);
  return parts[parts.length - 1] || path;
}

export function dirName(path: string): string | undefined {
  const index = Math.max(path.lastIndexOf("\\"), path.lastIndexOf("/"));
  return index > 0 ? path.slice(0, index) : undefined;
}

export function isSubtitleFile(path: string): boolean {
  const dot = path.lastIndexOf(".");
  if (dot < 0) return false;
  return SUBTITLE_EXTENSIONS.includes(path.slice(dot + 1).toLowerCase());
}

export function isHttpUrl(path: string): boolean {
  return /^https?:\/\//i.test(path);
}

/** Normalizes a file path for "same file" checks (Windows is case-insensitive, either slash). */
export function normalizePath(path: string): string {
  return path.trim().replace(/\//g, "\\").replace(/\\+$/, "").toLowerCase();
}

/** Whether two playback paths are the same source (HTTP URLs exact, local files normalized). */
export function sameSourcePath(a: string, b: string): boolean {
  if (isHttpUrl(a) || isHttpUrl(b)) return a.trim() === b.trim();
  return normalizePath(a) === normalizePath(b);
}

export function errorText(err: unknown): string {
  if (typeof err === "string") return err;
  if (err instanceof Error) return err.message;
  return String(err);
}

/** D4: signature of the raw mpv track with this id and type (null when absent). */
export function signatureOfTrack(
  trackList: unknown,
  type: "audio" | "sub",
  id: number,
): string | null {
  if (!Array.isArray(trackList)) return null;
  const raw = (trackList as MpvTrack[]).find(
    (track) => track && track.type === type && track.id === id,
  );
  return raw ? trackSignature(raw) : null;
}

export function readStageRect(stage: HTMLDivElement | null): [number, number, number, number] | null {
  if (!stage) return null;
  const rect = stage.getBoundingClientRect();
  const dpr = window.devicePixelRatio || 1;
  return [
    Math.round(rect.left * dpr),
    Math.round(rect.top * dpr),
    Math.round(rect.width * dpr),
    Math.round(rect.height * dpr),
  ];
}

/**
 * Physical pixel size of the mpv overlay surface (the stage / video host),
 * read at call time so OSD toasts and cleared overlays always use the
 * current size. Falls back to the window size when the stage is not mounted.
 */
export function osdSurface(stage: HTMLDivElement | null): [number, number] {
  const rect = readStageRect(stage);
  if (rect && rect[2] > 0 && rect[3] > 0) return [rect[2], rect[3]];
  const dpr = window.devicePixelRatio || 1;
  return [Math.round(window.innerWidth * dpr), Math.round(window.innerHeight * dpr)];
}

export const primaryButton =
  "inline-flex h-9 cursor-pointer items-center gap-2 rounded-md bg-zinc-100 px-3.5 text-[13px] font-medium text-zinc-900 transition-colors hover:bg-white focus-visible:outline-none";
export const secondaryButton =
  "inline-flex h-9 cursor-pointer items-center gap-2 rounded-md border border-white/15 px-3.5 text-[13px] font-medium text-zinc-200 transition-colors hover:bg-white/10 focus-visible:outline-none";
export const iconButton =
  "inline-flex h-8 w-9 shrink-0 cursor-pointer items-center justify-center rounded text-zinc-300 transition-colors hover:bg-white/10 hover:text-white focus-visible:outline-none disabled:cursor-default disabled:opacity-40";
