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

export function formatBytes(bytes: number): string {
  if (!bytes || bytes <= 0) return "0 B";
  const units = ["B", "KB", "MB", "GB", "TB"];
  const i = Math.min(Math.floor(Math.log(bytes) / Math.log(1024)), units.length - 1);
  const val = bytes / Math.pow(1024, i);
  return `${val.toFixed(i >= 2 ? 1 : 0)} ${units[i]}`;
}

export function isTorrentPaused(state: string): boolean {
  const s = state.toLowerCase();
  return s === "pauseddl" || s === "pausedup" || s === "stoppeddl" || s === "stoppedup";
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
