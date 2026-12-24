import { type ClassValue, clsx } from "clsx";
import { twMerge } from "tailwind-merge";

export function cn(...inputs: ClassValue[]) {
  return twMerge(clsx(inputs));
}

export function formatDuration(minutes: number): string {
  const hrs = Math.floor(minutes / 60);
  const mins = minutes % 60;
  if (hrs === 0) return `${mins}m`;
  if (mins === 0) return `${hrs}h`;
  return `${hrs}h ${mins}m`;
}

/** Remaining time as `m:ss` or `h:mm:ss` (e.g. `12:44`, `1:05`, `1:02:03`). */
export function formatTimeLeft(remainingMs: number): string {
  const totalSec = Math.max(0, Math.round(remainingMs / 1000));
  const h = Math.floor(totalSec / 3600);
  const m = Math.floor((totalSec % 3600) / 60);
  const s = totalSec % 60;
  const ss = String(s).padStart(2, "0");
  if (h > 0) return `${h}:${String(m).padStart(2, "0")}:${ss}`;
  return `${m}:${ss}`;
}

/**
 * Short relative label for an RFC 3339 timestamp (UTC or offset-aware):
 * `just now`, `5 min ago`, `1 h ago`, `yesterday`, then a short date such as
 * `Dec 18` (with the year when it differs from `now`). Returns `""` for
 * null, empty, or invalid input.
 */
export function formatRelativeTime(
  iso: string | null | undefined,
  now: Date = new Date(),
): string {
  if (!iso) return "";
  const then = new Date(iso);
  const thenMs = then.getTime();
  if (Number.isNaN(thenMs)) return "";
  const elapsedMs = now.getTime() - thenMs;
  const mins = Math.floor(elapsedMs / 60_000);
  if (mins < 1) return "just now";
  if (mins < 60) return `${mins} min ago`;
  const hours = Math.floor(mins / 60);
  if (hours < 24) return `${hours} h ago`;
  const startOfDay = (d: Date) =>
    new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
  const dayDiff = Math.round((startOfDay(now) - startOfDay(then)) / 86_400_000);
  if (dayDiff <= 1) return "yesterday";
  const sameYear = then.getFullYear() === now.getFullYear();
  return then.toLocaleDateString(undefined, {
    month: "short",
    day: "numeric",
    ...(sameYear ? {} : { year: "numeric" }),
  });
}

/** `1:05 left` when the duration is known and ahead of the position, else null. */
export function timeLeftLabel(
  positionMs: number,
  durationMs: number | null | undefined,
): string | null {
  if (!durationMs || durationMs <= 0) return null;
  const remaining = durationMs - positionMs;
  if (remaining <= 0) return null;
  return `${formatTimeLeft(remaining)} left`;
}

/** Play-button label for a paused bookmark: `Resume · 1:05 left`. */
export function resumeLabel(
  positionMs: number,
  durationMs: number | null | undefined,
): string {
  const left = timeLeftLabel(positionMs, durationMs);
  return left ? `Resume \u00b7 ${left}` : "Resume";
}

/** Episode tag for shelf cards and labels: `S03E05`, or `Movie` for a movie. */
export function episodeTag(
  mediaType: "movie" | "tv",
  seasonNumber: number,
  episodeNumber: number,
): string {
  if (mediaType === "movie") return "Movie";
  if (episodeNumber <= 0) return "Episode";
  return `S${String(seasonNumber).padStart(2, "0")}E${String(episodeNumber).padStart(2, "0")}`;
}

export function formatBytes(bytes: number): string {
  if (!bytes || bytes <= 0) return "0 B";
  const units = ["B", "KB", "MB", "GB", "TB"];
  const i = Math.min(Math.floor(Math.log(bytes) / Math.log(1024)), units.length - 1);
  const val = bytes / Math.pow(1024, i);
  return `${val.toFixed(i >= 2 ? 1 : 0)} ${units[i]}`;
}

export function formatProfession(department?: string | null): string | null {
  if (!department) return null;
  const d = department.trim().toLowerCase();
  if (!d) return null;
  if (d === "directing" || d === "director") return "Director";
  if (d === "acting" || d === "actor" || d === "actors") return "Actor";
  if (d === "writing" || d === "writer") return "Writer";
  if (d === "production" || d === "producer") return "Producer";
  if (d === "camera" || d === "cinematography") return "Cinematographer";
  if (d === "editing" || d === "editor") return "Editor";
  if (d === "sound" || d === "music") return "Composer";
  if (d === "art") return "Production Designer";
  if (d === "costume & make-up") return "Costume & Makeup";
  if (d === "visual effects") return "VFX Artist";
  if (d === "crew") return "Crew";
  return department.trim();
}
