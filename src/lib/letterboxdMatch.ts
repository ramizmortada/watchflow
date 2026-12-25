/**
 * Letterboxd import matching rules.
 *
 * A film is linked to TMDB automatically when the match is safe:
 *  - TMDB text search has exactly one same-title result in the film's year
 *    (even if same-name films exist from other years), or
 *  - TMDB has no same-title result in the film's year, but exactly one result
 *    within a small release-year tolerance (Letterboxd and TMDB often differ
 *    by a year or two because of festival premieres vs. general release), or
 *  - the Letterboxd page's TMDB link resolves AND the title agrees and the
 *    years are within the same tolerance.
 * Anything genuinely ambiguous (several same-name results in the film's year
 * or tolerance window, unknown film year, unknown candidate year) is saved as
 * a custom title and surfaced for review. No guessed match is ever written.
 */

/**
 * How many years apart a Letterboxd year and a TMDB release year may be and
 * still count as the same film. Kept small so unrelated same-name films from
 * other years never match.
 */
export const MATCH_YEAR_TOLERANCE = 2;

export interface LetterboxdMatchFilm {
  title: string;
  year: number | null;
}

export interface LetterboxdMatchCandidate {
  tmdb_id: number;
  media_type: string;
  title: string;
  original_title?: string | null;
  year: number | null;
  overview?: string | null;
  poster_url?: string | null;
}

export type FilmMatchReviewReason = "ambiguous" | "other-year";

export type FilmMatchDecision<C extends LetterboxdMatchCandidate> =
  | { kind: "match"; match: C }
  | { kind: "none" }
  | {
      kind: "review";
      reason: FilmMatchReviewReason;
      /** Same-title results, same-year first, then closest year. */
      candidates: C[];
    };

/** Lowercase, strip diacritics and punctuation, collapse whitespace. */
export function normalizeTitle(raw: string): string {
  return raw
    .normalize("NFD")
    .replace(/\p{M}+/gu, "")
    .toLowerCase()
    .replace(/&/g, " and ")
    .replace(/['’`]/g, "")
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim();
}

/** True when the TMDB title (or its original title) equals the film title. */
export function candidateHasTitle(
  candidate: Pick<LetterboxdMatchCandidate, "title" | "original_title">,
  title: string,
): boolean {
  const key = normalizeTitle(title);
  if (!key) return false;
  if (normalizeTitle(candidate.title) === key) return true;
  const original = candidate.original_title;
  return Boolean(original && normalizeTitle(original) === key);
}

function yearDistance(candidateYear: number | null, filmYear: number | null): number {
  if (candidateYear == null) return Number.MAX_SAFE_INTEGER;
  if (filmYear == null) return candidateYear;
  return Math.abs(candidateYear - filmYear);
}

function withinYearTolerance(
  candidateYear: number | null,
  filmYear: number | null,
): boolean {
  if (candidateYear == null || filmYear == null) return false;
  return Math.abs(candidateYear - filmYear) <= MATCH_YEAR_TOLERANCE;
}

function sortSameTitle<C extends LetterboxdMatchCandidate>(
  candidates: readonly C[],
  filmYear: number | null,
): C[] {
  return [...candidates].sort((a, b) => {
    const aExact = filmYear != null && a.year === filmYear ? 0 : 1;
    const bExact = filmYear != null && b.year === filmYear ? 0 : 1;
    if (aExact !== bExact) return aExact - bExact;
    const dist = yearDistance(a.year, filmYear) - yearDistance(b.year, filmYear);
    if (dist !== 0) return dist;
    return a.tmdb_id - b.tmdb_id;
  });
}

/**
 * Decide how a Letterboxd film relates to TMDB search results.
 * A unique same-title result in the film's year auto-matches; when TMDB has
 * nothing from that year, a unique same-title result within the year
 * tolerance auto-matches. Everything else is sent to review.
 */
export function decideFilmMatch<C extends LetterboxdMatchCandidate>(
  candidates: readonly C[],
  film: LetterboxdMatchFilm,
): FilmMatchDecision<C> {
  const sameTitle = candidates.filter((c) => candidateHasTitle(c, film.title));
  if (sameTitle.length === 0) return { kind: "none" };

  const sorted = sortSameTitle(sameTitle, film.year);
  if (film.year == null) {
    return { kind: "review", reason: "ambiguous", candidates: sorted };
  }

  const exact = sameTitle.filter((c) => c.year === film.year);
  // One result in the film's own year is safe even when TMDB also has
  // same-name films from other years (remakes, shorts, documentaries...).
  if (exact.length === 1) {
    return { kind: "match", match: exact[0] };
  }
  if (exact.length > 1) {
    return { kind: "review", reason: "ambiguous", candidates: sorted };
  }

  // Nothing from the film's year: accept a unique same-title result from a
  // nearby year (festival premiere vs. general release).
  const nearby = sameTitle.filter((c) => withinYearTolerance(c.year, film.year));
  if (nearby.length === 1) {
    return { kind: "match", match: nearby[0] };
  }
  if (nearby.length > 1) {
    return { kind: "review", reason: "ambiguous", candidates: sorted };
  }
  return { kind: "review", reason: "other-year", candidates: sorted };
}

/**
 * True when a fetched TMDB title agrees with the Letterboxd film's title
 * (or original title) and year. Used to verify the TMDB id linked from a
 * Letterboxd page before auto-matching it. Small year differences are
 * tolerated because Letterboxd's year can be the festival year while TMDB's
 * is the general release year.
 */
export function tmdbLinkMatchesFilm(
  detail: {
    title: string;
    original_title?: string | null;
    year: number | null;
  },
  film: LetterboxdMatchFilm,
): boolean {
  if (!candidateHasTitle(detail, film.title)) return false;
  if (film.year == null || detail.year == null) return true;
  return Math.abs(detail.year - film.year) <= MATCH_YEAR_TOLERANCE;
}

/** Short explanation shown on a "Needs review" row. */
export function reviewReasonText(
  reason: FilmMatchReviewReason,
  film: LetterboxdMatchFilm,
  candidates: readonly LetterboxdMatchCandidate[],
): string {
  const label = film.year != null ? `${film.title} (${film.year})` : film.title;
  if (reason === "other-year") {
    const years = Array.from(
      new Set(
        candidates
          .map((c) => c.year)
          .filter((y): y is number => y != null),
      ),
    ).sort((a, b) => b - a);
    if (years.length === 0) {
      return `TMDB has "${film.title}" only with an unknown year.`;
    }
    const shown = years.slice(0, 4).map(String).join(", ");
    const more = years.length > 4 ? ", …" : "";
    return `TMDB has "${film.title}" only from another year (${shown}${more}).`;
  }
  if (film.year == null) {
    return `TMDB has ${candidates.length} title${candidates.length === 1 ? "" : "s"} named "${film.title}" and the year is unknown.`;
  }
  const sameYear = candidates.filter((c) => c.year === film.year).length;
  if (sameYear > 1) {
    return `TMDB has ${sameYear} different titles named "${label}".`;
  }
  const nearby = candidates.filter((c) => withinYearTolerance(c.year, film.year));
  if (nearby.length > 1) {
    const years = Array.from(
      new Set(
        nearby
          .map((c) => c.year)
          .filter((y): y is number => y != null),
      ),
    ).sort((a, b) => a - b);
    return `TMDB has ${nearby.length} titles named "${film.title}" within ${MATCH_YEAR_TOLERANCE} years of ${film.year} (${years.join(", ")}).`;
  }
  return `TMDB has ${candidates.length} titles named "${film.title}", none matching only this year.`;
}
