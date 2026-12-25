export interface VisibleAvailabilityTarget {
  tmdb_id: number;
  imdb_id?: string | null;
  media_type: "movie" | "tv";
  title: string;
  year: number | null;
}

/**
 * Collects all cards on the active page whose badge currently needs an
 * availability check (data-availability-needs-check="true" — automatically
 * skipping cards already on disk, available, notifying, or downloading),
 * deduped by media type + availability id (TMDB id, or a negative sentinel
 * for local custom titles).
 */
export function collectVisibleAvailabilityTargets(): VisibleAvailabilityTarget[] {
  const nodes = document.querySelectorAll<HTMLElement>(
    '[data-availability-card="true"][data-availability-needs-check="true"]',
  );
  const seen = new Set<string>();
  const out: VisibleAvailabilityTarget[] = [];

  for (const el of nodes) {
    const rect = el.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) continue;

    const tmdbId = Number(el.dataset.availabilityTmdbId);
    const imdbId = el.dataset.availabilityImdbId?.trim() || null;
    const mediaType = el.dataset.availabilityMediaType;
    const title = el.dataset.availabilityTitle ?? "";
    if (!Number.isFinite(tmdbId) || tmdbId === 0) continue;
    if (mediaType !== "movie" && mediaType !== "tv") continue;
    if (!title.trim()) continue;

    const key = `${mediaType}-${tmdbId}`;
    if (seen.has(key)) continue;
    seen.add(key);

    const yearNum = Number(el.dataset.availabilityYear);
    out.push({
      tmdb_id: tmdbId,
      imdb_id: imdbId,
      media_type: mediaType,
      title,
      year: Number.isFinite(yearNum) && yearNum > 0 ? yearNum : null,
    });
  }

  return out;
}
