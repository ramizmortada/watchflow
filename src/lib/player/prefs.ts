import type { MpvTrack } from "./api";

/**
 * Pure helpers for the remembered player preferences and track memory (D4).
 * No DOM / Tauri imports, so `scripts/check-player-d4.mjs` can import this file
 * directly in Node.
 */

export const PLAYER_VOLUME_DEFAULT = 80;
export const PLAYER_SPEED_DEFAULT = 1;
export const PLAYER_SPEED_MIN = 0.25;
export const PLAYER_SPEED_MAX = 4;

/** Speeds the footer speed button cycles through. */
export const PLAYER_SPEEDS = [0.5, 0.75, 1, 1.25, 1.5, 1.75, 2] as const;

/** Stored subtitle-track value meaning "subtitles explicitly turned off". */
export const SUB_TRACK_OFF = "off";

/** Clamps a volume to a whole 0–100 value. */
export function clampVolume(volume: number): number {
  if (!Number.isFinite(volume)) return PLAYER_VOLUME_DEFAULT;
  return Math.round(Math.min(100, Math.max(0, volume)));
}

/** Clamps a speed to 0.25–4.0 and rounds it to 2 decimals (matches Rust). */
export function normalizeSpeed(speed: number): number {
  if (!Number.isFinite(speed)) return PLAYER_SPEED_DEFAULT;
  const clamped = Math.min(PLAYER_SPEED_MAX, Math.max(PLAYER_SPEED_MIN, speed));
  return Math.round(clamped * 100) / 100;
}

/** Compact speed label for buttons and toasts: "1", "1.25", "1.33". */
export function formatSpeed(speed: number): string {
  if (!Number.isFinite(speed)) return "1";
  return Number.isInteger(speed * 100)
    ? String(Math.round(speed * 100) / 100)
    : speed.toFixed(2);
}

/**
 * The next speed preset after `current` (wrapping around). A speed between
 * presets advances to the next higher preset; anything above the last preset
 * wraps back to the first.
 */
export function nextSpeed(current: number): number {
  const value = Number.isFinite(current) ? current : PLAYER_SPEED_DEFAULT;
  for (const preset of PLAYER_SPEEDS) {
    if (preset > value + 0.005) return preset;
  }
  return PLAYER_SPEEDS[0];
}

/**
 * Sanitises a title the way `sanitize_screenshot_stem` does in Rust (D8):
 * control characters and Windows-forbidden characters become spaces,
 * whitespace collapses, and the result is capped at 80 code points.
 */
function sanitizeScreenshotStem(raw: string): string {
  const cleaned = raw.replace(/[\u0000-\u001F\u007F-\u009F<>:"/\\|?*]/g, " ");
  const collapsed = cleaned.split(/\s+/).filter(Boolean).join(" ");
  const trimmed = collapsed.replace(/^[. ]+|[. ]+$/g, "");
  const capped = Array.from(trimmed).slice(0, 80).join("").replace(/[. ]+$/g, "");
  return capped.length > 0 ? capped : "Screenshot";
}

/**
 * Per-title screenshot folder name (D8): `<Title> Screenshots`, matching
 * `screenshot_folder_name` in Rust. A blank title falls back to "Screenshots".
 */
export function screenshotFolderName(title: string | null | undefined): string {
  const raw = title ?? "";
  const clean = sanitizeScreenshotStem(raw);
  if (clean === "Screenshot" && raw.trim() === "") return "Screenshots";
  return `${clean} Screenshots`;
}

/** localStorage key remembering whether screenshots include subtitles. */
export const SCREENSHOT_SUBTITLES_STORAGE_KEY = "watchflow_screenshot_subtitles";

/**
 * Reads the remembered "include subtitles in screenshots" choice. Anything
 * other than the literal "false" (missing key, old value, storage blocked)
 * keeps subtitles on, which is how screenshots were always taken before.
 */
export function screenshotSubtitlesFromPref(raw: string | null | undefined): boolean {
  return raw !== "false";
}

export interface TrackSignature {
  lang: string;
  title: string;
  codec: string;
}

function normPart(value: string | null | undefined): string {
  return (value ?? "").trim().toLowerCase();
}

/**
 * Stable descriptor of a track for remembering choices across reloads:
 * `lang|title|codec`, all lowercased and trimmed. It deliberately ignores the
 * mpv track id, which can change between sessions (external subtitles, track
 * reordering).
 */
export function trackSignature(track: {
  lang?: string | null;
  title?: string | null;
  codec?: string | null;
}): string {
  return `${normPart(track.lang)}|${normPart(track.title)}|${normPart(track.codec)}`;
}

/** Parses a stored signature back into its three parts (null when malformed). */
export function parseTrackSignature(signature: string | null | undefined): TrackSignature | null {
  if (typeof signature !== "string") return null;
  const parts = signature.split("|");
  if (parts.length !== 3) return null;
  return { lang: parts[0], title: parts[1], codec: parts[2] };
}

/**
 * Finds the mpv track id matching a stored signature among the tracks of one
 * type (`audio` | `sub`).
 *
 * 1. Exact `lang|title|codec` match.
 * 2. Otherwise the first track with the same language (when the stored
 *    signature names one) — so a chosen "English" audio track still matches
 *    when its title or codec label changed slightly between files.
 * 3. Otherwise the first track with the same non-empty title.
 */
export function findTrackIdBySignature(
  trackList: unknown,
  type: "audio" | "sub",
  signature: string | null | undefined,
): number | null {
  const wanted = parseTrackSignature(signature);
  if (!wanted || !Array.isArray(trackList)) return null;
  const tracks = (trackList as MpvTrack[]).filter(
    (track) => track && track.type === type && typeof track.id === "number",
  );
  if (tracks.length === 0) return null;

  const raw = signature as string;
  const exact = tracks.find((track) => trackSignature(track) === raw);
  if (exact) return exact.id;
  if (wanted.lang) {
    const byLang = tracks.find((track) => normPart(track.lang) === wanted.lang);
    if (byLang) return byLang.id;
  }
  if (wanted.title) {
    const byTitle = tracks.find((track) => normPart(track.title) === wanted.title);
    if (byTitle) return byTitle.id;
  }
  return null;
}
