/**
 * Official genre list shared by every title (see `src-tauri/src/db/genres.rs`).
 *
 * The 18 TMDB movie genres, in display order. Compound TV genres are expanded
 * into their official parts and non-movie genres are dropped.
 *
 * Self-contained on purpose (no imports, no React, no DOM) so
 * `scripts/check-genres.mjs` can load it with `node --experimental-strip-types`
 * and verify parity with the Rust list.
 */

export const OFFICIAL_GENRES = [
  "Action",
  "Adventure",
  "Animation",
  "Comedy",
  "Crime",
  "Documentary",
  "Drama",
  "Family",
  "Fantasy",
  "History",
  "Horror",
  "Music",
  "Mystery",
  "Romance",
  "Science Fiction",
  "Thriller",
  "War",
  "Western",
] as const;

export type OfficialGenre = (typeof OFFICIAL_GENRES)[number];

/** Extra spellings that map to an official genre (mirrors Rust aliases). */
const GENRE_ALIASES: Record<string, OfficialGenre> = {
  musical: "Music",
  "sci-fi": "Science Fiction",
  "sci fi": "Science Fiction",
  "science-fiction": "Science Fiction",
  scifi: "Science Fiction",
  sf: "Science Fiction",
};

function normalizeKey(raw: string): string {
  return raw.trim().split(/\s+/).join(" ").toLowerCase();
}

const CANONICAL_BY_KEY: Map<string, OfficialGenre> = new Map();
for (const name of OFFICIAL_GENRES) {
  CANONICAL_BY_KEY.set(normalizeKey(name), name);
  CANONICAL_BY_KEY.set(name.toLowerCase().replace(/\s+/g, "-"), name);
}
for (const [alias, name] of Object.entries(GENRE_ALIASES)) {
  CANONICAL_BY_KEY.set(alias, name);
}

/** Returns the official genre name for an exact name, slug or alias. */
export function normalizeGenreName(raw: string): OfficialGenre | null {
  const key = normalizeKey(raw);
  if (!key) return null;
  return CANONICAL_BY_KEY.get(key) ?? CANONICAL_BY_KEY.get(key.replace(/\s+/g, "-")) ?? null;
}

/** Splits compound genres ("Action & Adventure") into official parts. */
function expandGenre(raw: string): OfficialGenre[] {
  const direct = normalizeGenreName(raw);
  if (direct) return [direct];
  const out: OfficialGenre[] = [];
  for (const part of raw.split(/[&/,]/)) {
    for (const sub of part.split(" and ")) {
      const name = normalizeGenreName(sub);
      if (name && !out.includes(name)) out.push(name);
    }
  }
  return out;
}

/**
 * Normalizes a raw genre list: expands compounds, maps aliases to the
 * official name, drops non-official genres, dedupes and keeps input order.
 */
export function normalizeGenreNames(raw: readonly string[]): OfficialGenre[] {
  const out: OfficialGenre[] = [];
  for (const g of raw) {
    for (const name of expandGenre(g)) {
      if (!out.includes(name)) out.push(name);
    }
  }
  return out;
}

/** Options for `GenreMultiSelect` built from the official list. */
export function officialGenreOptions(): { name: OfficialGenre; count: number }[] {
  return OFFICIAL_GENRES.map((name) => ({ name, count: 0 }));
}
