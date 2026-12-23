/**
 * Dependency-free fuzzy search matcher (docs/fuzzy-search-plan.md).
 *
 * No imports on purpose: `scripts/check-fuzzy.mjs` loads this file directly
 * with `node --experimental-strip-types`.
 *
 * Matching model
 * - Normalize: lowercase + fold diacritics, tokenize on non letter/digit,
 *   build a compact form (tokens joined) so `Spider-Man` == `spiderman`.
 * - Every query token must match at least one field (AND semantic).
 * - Tiers per token/field: exact 90, prefix 80, substring 60, typo
 *   40 - 10 * editDistance (so 30 or 20). Whole-query title bonuses on top.
 * - Typo tolerance uses optimal string alignment (adjacent swap = 1 edit):
 *   len 1-2: none | len 3: 1 edit, transposition only | len 4-5: 1 |
 *   len 6-24: 2 (first character must match) | len > 24: none.
 *   Digit tokens never fuzz.
 */

export interface FuzzyFields {
  title: string;
  altTitles?: (string | null | undefined)[];
  director?: string | null;
  cast?: string[];
  genres?: string[];
  year?: number | null;
  /** Free-text fields: list notes, descriptions, diary/review bodies. */
  notes?: string[];
}

export interface PreparedFuzzyFields {
  titleTokens: string[];
  titleCompact: string;
  titleNormalized: string;
  altTokens: string[][];
  altCompacts: string[];
  directorTokens: string[];
  castTokens: string[];
  castCompacts: string[];
  genreTokens: string[];
  genreCompacts: string[];
  notesTokens: string[];
  notesCompacts: string[];
  year: string;
}

const FIELD_WEIGHTS = {
  title: 1.0,
  compactTitle: 0.95,
  altTitle: 0.85,
  director: 0.7,
  cast: 0.6,
  genre: 0.55,
  notes: 0.5,
  year: 0.5,
} as const;

const BONUS_WHOLE_EXACT_TITLE = 150;
const BONUS_COMPACT_EXACT_TITLE = 120;
const BONUS_TITLE_PREFIX = 40;
/** Every meaningful title word is matched by the query (`godfater` -> *The Godfather*). */
const BONUS_TITLE_ALL_TOKENS = 30;

const TITLE_ARTICLES = new Set(["the", "a", "an"]);

const TIER_EXACT = 90;
const TIER_PREFIX = 80;
const TIER_SUBSTRING = 60;
const TIER_FUZZY_BASE = 40;

const MIN_FUZZY_LEN = 3;
const TRANSPOSITION_ONLY_LEN = 3;
const MAX_FUZZY_LEN = 24;

interface QueryToken {
  raw: string;
  compact: string;
  isDigits: boolean;
  /** Max edits allowed; 0 disables fuzzy matching for this token. */
  budget: number;
}

/** Lowercase, fold diacritics (`Amélie` -> `amelie`), collapse whitespace. */
export function normalizeText(input: string): string {
  return input
    .normalize("NFKD")
    .replace(/\p{Diacritic}/gu, "")
    .toLowerCase()
    .trim()
    .replace(/\s+/g, " ");
}

/** Normalized tokens split on anything that is not a letter or digit. */
export function tokenize(input: string): string[] {
  const normalized = normalizeText(input);
  if (!normalized) return [];
  return normalized.split(/[^\p{L}\p{N}]+/u).filter(Boolean);
}

/** Tokens joined with no separators (`Spider-Man` -> `spiderman`). */
export function compactText(input: string): string {
  return tokenize(input).join("");
}

/** Optimal string alignment distance (adjacent transposition costs 1). */
export function damerauLevenshtein(a: string, b: string, max = Infinity): number {
  const al = a.length;
  const bl = b.length;
  if (Math.abs(al - bl) > max) return max + 1;
  if (al === 0) return bl;
  if (bl === 0) return al;

  let prev2: number[] | null = null;
  let prev: number[] = new Array(bl + 1);
  for (let j = 0; j <= bl; j++) prev[j] = j;

  for (let i = 1; i <= al; i++) {
    const cur: number[] = new Array(bl + 1);
    cur[0] = i;
    const ai = a[i - 1];
    const aiPrev = i > 1 ? a[i - 2] : "";
    for (let j = 1; j <= bl; j++) {
      const bj = b[j - 1];
      const cost = ai === bj ? 0 : 1;
      let v = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + cost);
      if (i > 1 && j > 1 && ai === b[j - 2] && aiPrev === bj) {
        v = Math.min(v, (prev2 as number[])[j - 2] + 1);
      }
      cur[j] = v;
    }
    prev2 = prev;
    prev = cur;
  }
  return prev[bl];
}

function editBudgetForToken(token: string): number {
  if (/^\d+$/.test(token)) return 0;
  const len = token.length;
  if (len < MIN_FUZZY_LEN || len > MAX_FUZZY_LEN) return 0;
  if (len === TRANSPOSITION_ONLY_LEN) return 1;
  if (len <= 5) return 1;
  return 2;
}

function isAdjacentTransposition(a: string, b: string): boolean {
  if (a.length !== b.length || a.length < 2) return false;
  let diffA = -1;
  let diffB = -1;
  let diffs = 0;
  for (let i = 0; i < a.length; i++) {
    if (a[i] !== b[i]) {
      diffs += 1;
      if (diffs > 2) return false;
      if (diffA === -1) {
        diffA = i;
      } else {
        diffB = i;
      }
    }
  }
  if (diffs !== 2 || diffB !== diffA + 1) return false;
  return a[diffA] === b[diffB] && a[diffB] === b[diffA];
}

/**
 * Returns the edit distance when `target` is an acceptable typo of `query`,
 * otherwise Infinity. Applies the length, first-character and 3-char guards.
 */
function typoDistance(query: string, target: string, budget: number): number {
  if (budget <= 0 || !query || !target) return Infinity;
  if (Math.abs(query.length - target.length) > budget) return Infinity;

  // 3-character tokens only accept transpositions so unrelated short words
  // never match each other (`bad` does not match `bed`).
  if (query.length === TRANSPOSITION_ONLY_LEN) {
    return isAdjacentTransposition(query, target) ? 1 : Infinity;
  }

  // With a 1-edit budget a first-character mismatch is only accepted for a
  // transposition (`teh` -> `the`); with 2 edits the first character must match.
  if (budget >= 2 && query[0] !== target[0]) return Infinity;
  const d = damerauLevenshtein(query, target, budget);
  if (d > budget) return Infinity;
  if (budget === 1 && query[0] !== target[0]) {
    return isAdjacentTransposition(query, target) ? d : Infinity;
  }
  return d;
}

function prepareQueryToken(token: string): QueryToken {
  return {
    raw: token,
    compact: token,
    isDigits: /^\d+$/.test(token),
    budget: editBudgetForToken(token),
  };
}

/** Pre-tokenize a target item once (optional; useful for large lists). */
export function prepareFields(fields: FuzzyFields): PreparedFuzzyFields {
  const titleTokens = tokenize(fields.title);
  const altTitles = (fields.altTitles ?? []).filter(
    (s): s is string => typeof s === "string" && s.trim().length > 0,
  );
  const cast = (fields.cast ?? []).filter(Boolean);
  const genres = (fields.genres ?? []).filter(Boolean);
  const notes = (fields.notes ?? []).filter(
    (s): s is string => typeof s === "string" && s.trim().length > 0,
  );
  return {
    titleTokens,
    titleCompact: titleTokens.join(""),
    titleNormalized: normalizeText(fields.title),
    altTokens: altTitles.map((t) => tokenize(t)),
    altCompacts: altTitles.map((t) => compactText(t)),
    directorTokens: fields.director ? tokenize(fields.director) : [],
    castTokens: cast.flatMap((c) => tokenize(c)),
    castCompacts: cast.map((c) => compactText(c)),
    genreTokens: genres.flatMap((g) => tokenize(g)),
    genreCompacts: genres.map((g) => compactText(g)),
    notesTokens: notes.flatMap((n) => tokenize(n)),
    notesCompacts: notes.map((n) => compactText(n)),
    year: fields.year != null ? String(fields.year) : "",
  };
}

function bestTokenTier(
  qt: QueryToken,
  tokens: string[],
  compacts: string[],
  includeFuzzy: boolean,
): number {
  let best = 0;
  for (let i = 0; i < tokens.length; i++) {
    const t = tokens[i];
    if (t === qt.raw) return TIER_EXACT;
    if (t.startsWith(qt.raw)) best = Math.max(best, TIER_PREFIX);
    else if (t.includes(qt.raw)) best = Math.max(best, TIER_SUBSTRING);
  }
  for (let i = 0; i < compacts.length; i++) {
    const c = compacts[i];
    if (!c) continue;
    if (c === qt.compact) return TIER_EXACT;
    if (c.startsWith(qt.compact)) best = Math.max(best, TIER_PREFIX);
    else if (c.includes(qt.compact)) best = Math.max(best, TIER_SUBSTRING);
  }
  if (best >= TIER_SUBSTRING || !includeFuzzy || qt.budget <= 0) return best;

  let minDist = Infinity;
  for (let i = 0; i < tokens.length; i++) {
    const d = typoDistance(qt.raw, tokens[i], qt.budget);
    if (d < minDist) minDist = d;
    if (minDist === 1) break;
  }
  if (minDist > 1) {
    for (let i = 0; i < compacts.length; i++) {
      const c = compacts[i];
      if (!c || c.length > MAX_FUZZY_LEN) continue;
      const d = typoDistance(qt.compact, c, qt.budget);
      if (d < minDist) minDist = d;
    }
  }
  if (minDist <= qt.budget) {
    best = Math.max(best, TIER_FUZZY_BASE - 10 * minDist);
  }
  return best;
}

function scorePreparedToken(
  qt: QueryToken,
  fields: PreparedFuzzyFields,
  allowYearMatch: boolean,
): number {
  const includeFuzzy = !qt.isDigits;
  let best = 0;

  // Title (tokens use the title weight, compact form uses its own weight).
  const titleTier = bestTokenTier(qt, fields.titleTokens, [], includeFuzzy);
  best = Math.max(best, titleTier * FIELD_WEIGHTS.title);
  if (fields.titleCompact) {
    let compactTier = 0;
    if (fields.titleCompact === qt.compact) compactTier = TIER_EXACT;
    else if (fields.titleCompact.startsWith(qt.compact)) compactTier = TIER_PREFIX;
    else if (fields.titleCompact.includes(qt.compact)) compactTier = TIER_SUBSTRING;
    else if (includeFuzzy && qt.budget > 0 && fields.titleCompact.length <= MAX_FUZZY_LEN) {
      const d = typoDistance(qt.compact, fields.titleCompact, qt.budget);
      if (d <= qt.budget) compactTier = TIER_FUZZY_BASE - 10 * d;
    }
    best = Math.max(best, compactTier * FIELD_WEIGHTS.compactTitle);
  }
  // A token fuzzy-matched against a title token can be outranked by a compact
  // exact match; both are already compared above via `best`.

  if (fields.altTokens.length > 0) {
    const altTier = bestTokenTier(qt, fields.altTokens.flat(), fields.altCompacts, includeFuzzy);
    best = Math.max(best, altTier * FIELD_WEIGHTS.altTitle);
  }
  if (fields.directorTokens.length > 0) {
    const dirTier = bestTokenTier(qt, fields.directorTokens, [], includeFuzzy);
    best = Math.max(best, dirTier * FIELD_WEIGHTS.director);
  }
  if (fields.castTokens.length > 0 || fields.castCompacts.length > 0) {
    const castTier = bestTokenTier(qt, fields.castTokens, fields.castCompacts, includeFuzzy);
    best = Math.max(best, castTier * FIELD_WEIGHTS.cast);
  }
  if (fields.genreTokens.length > 0 || fields.genreCompacts.length > 0) {
    const genreTier = bestTokenTier(qt, fields.genreTokens, fields.genreCompacts, includeFuzzy);
    best = Math.max(best, genreTier * FIELD_WEIGHTS.genre);
  }
  if (fields.notesTokens.length > 0 || fields.notesCompacts.length > 0) {
    const notesTier = bestTokenTier(qt, fields.notesTokens, fields.notesCompacts, includeFuzzy);
    best = Math.max(best, notesTier * FIELD_WEIGHTS.notes);
  }
  if (allowYearMatch && qt.isDigits && fields.year && fields.year === qt.raw) {
    best = Math.max(best, TIER_EXACT * FIELD_WEIGHTS.year);
  }
  return best;
}

function tokenHitByQuery(qt: QueryToken, token: string): boolean {
  if (token === qt.raw || token.startsWith(qt.raw) || token.includes(qt.raw)) {
    return true;
  }
  if (qt.isDigits || qt.budget <= 0) return false;
  return typoDistance(qt.raw, token, qt.budget) <= qt.budget;
}

/**
 * True when every meaningful word of the title is matched by some query token
 * (leading articles ignored). Lets *The Godfather* outrank *The Godfather Part
 * II* for `godfater`, and *The Matrix* outrank its sequels for `matrix`.
 */
function titleFullyCovered(queryTokens: QueryToken[], fields: PreparedFuzzyFields): boolean {
  if (fields.titleTokens.length === 0) return false;
  const significant = fields.titleTokens.filter((t) => !TITLE_ARTICLES.has(t));
  const target = significant.length > 0 ? significant : fields.titleTokens;
  for (let i = 0; i < target.length; i++) {
    const token = target[i];
    let hit = false;
    for (let j = 0; j < queryTokens.length; j++) {
      if (tokenHitByQuery(queryTokens[j], token)) {
        hit = true;
        break;
      }
    }
    if (!hit) return false;
  }
  return true;
}

function scorePreparedQuery(
  queryTokens: QueryToken[],
  normalizedQuery: string,
  compactQuery: string,
  fields: PreparedFuzzyFields,
): number {
  // A query that is only digits (e.g. `1917`) targets a title/number, not a
  // release year: don't let the year field pull in every film from that year
  // (`1917` should find the film 1917, not five Chaplin shorts from 1917).
  // Mixed queries such as `war 2024` may still match the year.
  const allowYearMatch = queryTokens.some((t) => !t.isDigits);
  let total = 0;
  for (let i = 0; i < queryTokens.length; i++) {
    const tokenScore = scorePreparedToken(queryTokens[i], fields, allowYearMatch);
    if (tokenScore <= 0) return 0; // AND semantic: every token must hit
    total += tokenScore;
  }

  if (fields.titleNormalized === normalizedQuery) {
    total += BONUS_WHOLE_EXACT_TITLE;
  } else if (fields.titleCompact && fields.titleCompact === compactQuery) {
    total += BONUS_COMPACT_EXACT_TITLE;
  } else if (fields.titleNormalized.startsWith(normalizedQuery)) {
    total += BONUS_TITLE_PREFIX;
  } else if (titleFullyCovered(queryTokens, fields)) {
    total += BONUS_TITLE_ALL_TOKENS;
  }
  return total;
}

/**
 * Score one item against a query. Returns 0 when the query does not match
 * (or is empty). Higher is better.
 */
export function scoreFields(
  query: string,
  fields: FuzzyFields,
  prepared?: PreparedFuzzyFields,
): number {
  const rawTokens = tokenize(query);
  if (rawTokens.length === 0) return 0;
  const queryTokens = rawTokens.map(prepareQueryToken);
  const normalizedQuery = normalizeText(query);
  const compactQuery = rawTokens.join("");
  const preparedFields = prepared ?? prepareFields(fields);
  return scorePreparedQuery(queryTokens, normalizedQuery, compactQuery, preparedFields);
}

export interface RankedItem<T> {
  item: T;
  score: number;
}

/**
 * Rank an already-ordered list by fuzzy relevance. Items that do not match
 * are dropped. Ties keep the input order (Array.prototype.sort is stable), so
 * the view's own sort remains the tie-breaker. An empty query returns the
 * input unchanged with score 0.
 */
export function rankByQuery<T>(
  items: T[],
  query: string,
  getFields: (item: T) => FuzzyFields,
  getPrepared?: (item: T) => PreparedFuzzyFields,
): RankedItem<T>[] {
  const rawTokens = tokenize(query);
  if (rawTokens.length === 0) {
    return items.map((item) => ({ item, score: 0 }));
  }
  const queryTokens = rawTokens.map(prepareQueryToken);
  const normalizedQuery = normalizeText(query);
  const compactQuery = rawTokens.join("");

  const ranked: RankedItem<T>[] = [];
  for (let i = 0; i < items.length; i++) {
    const item = items[i];
    const prepared = getPrepared ? getPrepared(item) : prepareFields(getFields(item));
    const score = scorePreparedQuery(queryTokens, normalizedQuery, compactQuery, prepared);
    if (score > 0) ranked.push({ item, score });
  }
  ranked.sort((a, b) => b.score - a.score);
  return ranked;
}

/**
 * Reorder a remote result list by local relevance without dropping anything:
 * matches come first by score desc, non-matches (score 0) and ties stay in
 * the source order. Used to rerank TMDB results (which may already have
 * matched via TMDB's own search) before slicing/rendering.
 */
export function rerankByQuery<T>(
  items: T[],
  query: string,
  getFields: (item: T) => FuzzyFields,
): T[] {
  if (tokenize(query).length === 0) return items;
  return items
    .map((item) => ({ item, score: scoreFields(query, getFields(item)) }))
    .sort((a, b) => b.score - a.score)
    .map((entry) => entry.item);
}

/** Convenience for plain string lists (facets, director names, list names). */
export function rankTextOptions<T>(
  items: T[],
  query: string,
  getText: (item: T) => string,
): T[] {
  if (tokenize(query).length === 0) return items;
  return rankByQuery(items, query, (item) => ({ title: getText(item) })).map(
    (r) => r.item,
  );
}

function correctionForToken(
  token: string,
  vocabularyByLength: Map<number, string[]>,
  sameLengthVocabulary: string[],
): string | null {
  const budget = editBudgetForToken(token);
  if (budget <= 0) return null;
  if (/^\d+$/.test(token)) return null;

  let best: string | null = null;
  let bestDist = Infinity;
  for (let len = token.length - budget; len <= token.length + budget; len++) {
    const bucket = len === token.length ? sameLengthVocabulary : vocabularyByLength.get(len);
    if (!bucket) continue;
    for (let i = 0; i < bucket.length; i++) {
      const candidate = bucket[i];
      const d = typoDistance(token, candidate, budget);
      if (d < bestDist) {
        bestDist = d;
        best = candidate;
        if (d === 1) break;
      }
    }
    if (bestDist === 1) break;
  }
  return best;
}

/**
 * Build a correction for a query that likely contains typos, using a
 * vocabulary of known titles / names. Returns null when nothing changes.
 * Example: `suggestCorrection("intersteller", ["Interstellar"])` ->
 * `"Interstellar"`.
 */
export function suggestCorrection(
  query: string,
  vocabulary: Iterable<string>,
): string | null {
  const queryTokens = tokenize(query);
  if (queryTokens.length === 0) return null;

  // Normalized token -> original display token (first seen wins).
  const displayByToken = new Map<string, string>();
  const byLength = new Map<number, string[]>();
  for (const entry of vocabulary) {
    for (const token of tokenize(entry)) {
      if (!displayByToken.has(token)) {
        displayByToken.set(token, entry);
        const list = byLength.get(token.length);
        if (list) list.push(token);
        else byLength.set(token.length, [token]);
      }
    }
  }
  const vocabularyTokens = Array.from(displayByToken.keys());
  if (vocabularyTokens.length === 0) return null;

  let changed = false;
  const correctedTokens = queryTokens.map((token) => {
    const replacement = correctionForToken(token, byLength, vocabularyTokens);
    if (replacement && replacement !== token) {
      changed = true;
      return replacement;
    }
    return token;
  });
  if (!changed) return null;

  // Replace matched tokens in order inside the original query text so word
  // boundaries and punctuation stay as typed (corrected tokens are normalized).
  const rawWords = query.trim().split(/\s+/);
  let tokenIndex = 0;
  const out = rawWords.map((word) => {
    const parts = normalizeText(word).split(/([^\p{L}\p{N}]+)/u);
    const replaced = parts.map((part) => {
      if (!part || /^[^\p{L}\p{N}]+$/u.test(part)) return part;
      const replacement = correctedTokens[tokenIndex];
      tokenIndex += 1;
      return replacement ?? part;
    });
    return replaced.join("");
  });
  return out.join(" ");
}
