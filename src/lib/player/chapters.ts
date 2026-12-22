/**
 * Chapters (D3). mpv's `chapter-list` property is an array of objects like
 * `{ title: "Intro", time: 0.0 }` with times in seconds. The UI works in
 * milliseconds like the rest of the player.
 */

export interface Chapter {
  /** Position in the chapter list (0-based). */
  index: number;
  /** Chapter title, or "Chapter N" when the file has none. */
  title: string;
  /** Start time in milliseconds from the beginning of the file. */
  timeMs: number;
}

/** Parses mpv's chapter-list into sorted chapters, skipping malformed entries. */
export function parseChapters(raw: unknown): Chapter[] {
  if (!Array.isArray(raw)) return [];
  const items: { title: string; timeMs: number; order: number }[] = [];
  raw.forEach((entry, order) => {
    if (!entry || typeof entry !== "object") return;
    const record = entry as { title?: unknown; time?: unknown };
    let timeMs: number;
    if (typeof record.time === "number") timeMs = record.time * 1000;
    else if (typeof record.time === "string" && record.time.trim() !== "") {
      const parsed = Number(record.time);
      if (!Number.isFinite(parsed)) return;
      timeMs = parsed * 1000;
    } else return;
    if (!Number.isFinite(timeMs) || timeMs < 0) return;
    const rawTitle = typeof record.title === "string" ? record.title.trim() : "";
    items.push({ title: rawTitle, timeMs: Math.round(timeMs), order });
  });
  // Files normally list chapters in order; sort defensively while keeping
  // mpv's order for equal start times.
  items.sort((a, b) => a.timeMs - b.timeMs || a.order - b.order);
  return items.map((item, index) => ({
    index,
    title: item.title || `Chapter ${index + 1}`,
    timeMs: item.timeMs,
  }));
}

/** Index of the chapter that contains `positionMs` (-1 before the first one). */
export function currentChapterIndex(
  chapters: readonly Chapter[],
  positionMs: number,
): number {
  let current = -1;
  for (let i = 0; i < chapters.length; i++) {
    if (chapters[i].timeMs <= positionMs) current = i;
    else break;
  }
  return current;
}

/** The chapter starting at or before `ms`, or null when none has started yet. */
export function chapterAt(chapters: readonly Chapter[], ms: number): Chapter | null {
  const index = currentChapterIndex(chapters, ms);
  return index >= 0 ? chapters[index] : null;
}
