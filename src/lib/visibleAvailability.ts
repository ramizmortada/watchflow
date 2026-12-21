export interface VisibleAvailabilityTarget {
  tmdb_id: number;
  media_type: "movie" | "tv";
  title: string;
  year: number | null;
}

/** True when the element overlaps the viewport and isn't clipped away by a scrolling/hidden ancestor. */
function isElementVisible(el: HTMLElement): boolean {
  if (typeof window === "undefined") return false;
  const rect = el.getBoundingClientRect();
  if (rect.width <= 0 || rect.height <= 0) return false;

  const vw = window.innerWidth || document.documentElement.clientWidth;
  const vh = window.innerHeight || document.documentElement.clientHeight;
  if (
    rect.bottom <= 0 ||
    rect.right <= 0 ||
    rect.top >= vh ||
    rect.left >= vw
  ) {
    return false;
  }

  let node = el.parentElement;
  while (node && node !== document.body && node !== document.documentElement) {
    const style = window.getComputedStyle(node);
    const overflow = `${style.overflow}${style.overflowX}${style.overflowY}`;
    if (/(hidden|auto|scroll|clip)/.test(overflow)) {
      const clip = node.getBoundingClientRect();
      if (
        clip.width > 0 &&
        clip.height > 0 &&
        (rect.bottom <= clip.top ||
          rect.top >= clip.bottom ||
          rect.right <= clip.left ||
          rect.left >= clip.right)
      ) {
        return false;
      }
    }
    node = node.parentElement;
  }
  return true;
}

/**
 * Collects only the on-screen cards whose badge currently reads
 * "Check availability" (data-availability-needs-check="true"), deduped by
 * media type + TMDB id.
 */
export function collectVisibleAvailabilityTargets(): VisibleAvailabilityTarget[] {
  const nodes = document.querySelectorAll<HTMLElement>(
    '[data-availability-card="true"][data-availability-needs-check="true"]',
  );
  const seen = new Set<string>();
  const out: VisibleAvailabilityTarget[] = [];

  for (const el of nodes) {
    if (!isElementVisible(el)) continue;

    const tmdbId = Number(el.dataset.availabilityTmdbId);
    const mediaType = el.dataset.availabilityMediaType;
    const title = el.dataset.availabilityTitle ?? "";
    if (!Number.isFinite(tmdbId) || tmdbId <= 0) continue;
    if (mediaType !== "movie" && mediaType !== "tv") continue;
    if (!title.trim()) continue;

    const key = `${mediaType}-${tmdbId}`;
    if (seen.has(key)) continue;
    seen.add(key);

    const yearNum = Number(el.dataset.availabilityYear);
    out.push({
      tmdb_id: tmdbId,
      media_type: mediaType,
      title,
      year: Number.isFinite(yearNum) && yearNum > 0 ? yearNum : null,
    });
  }
  return out;
}
