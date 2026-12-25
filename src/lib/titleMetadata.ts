/**
 * Pure helpers that merge URL-fetched metadata into the title form.
 *
 * Overwrite mode (the default) replaces the fields the fetched page provides,
 * even when the user already typed something. Fill mode only fills empty
 * fields. They never touch the network or the database.
 * `scripts/check-title-metadata.mjs` loads this module directly with
 * `node --experimental-strip-types`.
 */

import {
  creditInputsFromDrafts,
  makeCreditDraft,
  type CreditDraft,
  type CreditInputLike,
} from "./people.ts";
import { validatePosterUrl } from "./posterSource.ts";
import { normalizeGenreNames } from "./genres.ts";

export interface TitleMetadataForm {
  title: string;
  yearInput: string;
  runtimeInput: string;
  overview: string;
  genres: string[];
  mediaType: "movie" | "tv";
  credits: CreditDraft[];
  posterUrlInput: string;
  watchUrlInput: string;
}

/** Mirrors the backend `UrlMetadata` payload (snake_case fields). */
export interface FetchedUrlMetadata {
  title: string | null;
  description: string | null;
  poster_url: string | null;
  release_date: string | null;
  runtime: number | null;
  author_name: string | null;
  directors: string[];
  cast: string[];
  genres: string[];
  source: string;
}

export type FetchedField =
  | "title"
  | "year"
  | "runtime"
  | "overview"
  | "genres"
  | "poster"
  | "author"
  | "cast"
  | "watch";

export type FetchedApplyMode = "overwrite" | "fill";

export interface ApplyFetchedMetadataOptions {
  /** `overwrite` (default) replaces provided fields; `fill` keeps typed values. */
  mode?: FetchedApplyMode;
}

export interface AppliedMetadataResult {
  form: TitleMetadataForm;
  /**
   * Fields changed (fill mode) or replaced (overwrite mode) from the fetched
   * data. Fields that already held the fetched value are not listed.
   */
  filled: FetchedField[];
  /** Fill mode only: fetched fields skipped because the form had a value. */
  kept: FetchedField[];
  /** Valid fetched poster URL, otherwise null. */
  posterUrl: string | null;
  year: number | null;
  runtime: number | null;
}

/** Extracts a plain year (1870-2200) from a date like `2023-04-05T...`. */
export function parseReleaseYear(raw: string | null | undefined): number | null {
  const text = (raw ?? "").trim();
  if (!text) return null;
  // Scan every 4-digit token so "(1080p) 2023" still finds 2023.
  for (const match of text.matchAll(/\d{4}/g)) {
    const year = Number(match[0]);
    if (Number.isInteger(year) && year >= 1870 && year <= 2200) return year;
  }
  return null;
}

/** True for local custom titles (manual metadata, no provider id). */
export function isCustomTitle(
  item:
    | {
        metadata_source?: string | null;
        tmdb_id?: number | null;
        external_id?: string | null;
      }
    | null
    | undefined,
): boolean {
  if (!item) return false;
  return (
    item.metadata_source === "manual" &&
    item.tmdb_id == null &&
    !(item.external_id ?? "").trim()
  );
}

/** Validates an optional "where to watch" link (full http(s) URL or blank). */
export function parseOptionalWatchUrl(raw: string): {
  value: string | null;
  error: string | null;
} {
  const text = raw.trim();
  if (!text) return { value: null, error: null };
  const error = "Where to watch must be a full http(s) link, or blank.";
  let parsed: URL;
  try {
    parsed = new URL(text);
  } catch {
    return { value: null, error };
  }
  if (
    (parsed.protocol !== "http:" && parsed.protocol !== "https:") ||
    !parsed.hostname
  ) {
    return { value: null, error };
  }
  return { value: text, error: null };
}

/** Validates an optional Letterboxd link (full http(s) URL or blank). */
export function parseOptionalLetterboxdUrl(raw: string): {
  value: string | null;
  error: string | null;
} {
  const text = raw.trim();
  if (!text) return { value: null, error: null };
  const error = "Letterboxd link must be a full http(s) link, or blank.";
  let parsed: URL;
  try {
    parsed = new URL(text);
  } catch {
    return { value: null, error };
  }
  if (
    (parsed.protocol !== "http:" && parsed.protocol !== "https:") ||
    !parsed.hostname
  ) {
    return { value: null, error };
  }
  return { value: text, error: null };
}

/**
 * Returns the trimmed URL when `raw` is a Letterboxd film page link
 * (`letterboxd.com/film/...`), otherwise null. Used by the fetch-from-link
 * flow so fetching a film's Letterboxd page also remembers its link.
 */
export function letterboxdFilmUrlFrom(
  raw: string | null | undefined,
): string | null {
  const text = (raw ?? "").trim();
  if (!text) return null;
  let parsed: URL;
  try {
    parsed = new URL(text);
  } catch {
    return null;
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return null;
  const host = parsed.hostname.toLowerCase().replace(/^www\./, "");
  if (host !== "letterboxd.com") return null;
  if (!/^\/film\/[^/]+/i.test(parsed.pathname)) return null;
  return text;
}

/** Validates an optional year form field ("2024" or blank). */
export function parseOptionalYear(raw: string): {
  value: number | null;
  error: string | null;
} {
  const text = raw.trim();
  if (!text) return { value: null, error: null };
  if (!/^\d{1,4}$/.test(text)) {
    return { value: null, error: "Enter a year like 2024, or leave it blank." };
  }
  const value = Number(text);
  if (value < 1870 || value > 2200) {
    return {
      value: null,
      error: "Enter a year between 1870 and 2200, or leave it blank.",
    };
  }
  return { value, error: null };
}

/** Validates an optional runtime form field (whole minutes or blank). */
export function parseOptionalRuntime(raw: string): {
  value: number | null;
  error: string | null;
} {
  const text = raw.trim();
  if (!text) return { value: null, error: null };
  if (!/^\d{1,5}$/.test(text) || Number(text) <= 0) {
    return {
      value: null,
      error: "Enter the runtime in minutes (a whole number), or leave it blank.",
    };
  }
  return { value: Number(text), error: null };
}

/** Normalizes a fetched runtime (whole minutes) or null when unusable. */
export function metadataRuntimeMinutes(
  raw: number | null | undefined,
): number | null {
  if (raw == null || !Number.isFinite(raw)) return null;
  const minutes = Math.round(raw);
  if (minutes < 1 || minutes > 99999) return null;
  return minutes;
}

/** Author credit role for a fetched URL: TV -> Creator, everything else Director. */
export function authorRoleForMediaType(
  mediaType: "movie" | "tv" | string,
): "director" | "creator" {
  return mediaType === "tv" ? "creator" : "director";
}

export function fetchedFieldLabel(
  field: FetchedField,
  mediaType: "movie" | "tv" | string = "movie",
): string {
  switch (field) {
    case "title":
      return "Title";
    case "year":
      return "Year";
    case "runtime":
      return "Runtime";
    case "overview":
      return "Overview";
    case "genres":
      return "Genres";
    case "poster":
      return "Poster";
    case "author":
      return mediaType === "tv" ? "Creator credit" : "Director credit";
    case "cast":
      return "Cast";
    case "watch":
      return "Where to watch";
  }
}

function cleanText(raw: string | null | undefined): string {
  return (raw ?? "").trim();
}

function truncate(text: string, max: number): string {
  if (text.length <= max) return text;
  return `${text.slice(0, Math.max(0, max - 1)).trimEnd()}…`;
}

/** Trimmed, whitespace-collapsed, case-insensitively deduped names. */
function cleanNameList(raw: readonly string[] | null | undefined): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  for (const item of raw ?? []) {
    const name = (item ?? "").trim().replace(/\s+/g, " ");
    if (!name) continue;
    const key = name.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(name);
  }
  return out;
}

/** Individual director/creator names a fetch provides (falls back to author_name). */
export function fetchedAuthorNames(fetched: FetchedUrlMetadata): string[] {
  const directors = cleanNameList(fetched.directors);
  if (directors.length > 0) return directors;
  const author = cleanText(fetched.author_name);
  return author ? [author] : [];
}

/** Official genres a fetch provides, in page order. */
export function fetchedGenreNames(fetched: FetchedUrlMetadata): string[] {
  return normalizeGenreNames(cleanNameList(fetched.genres));
}

/** Short human-readable lines describing what a fetch found. */
export function summarizeFetchedMetadata(
  fetched: FetchedUrlMetadata,
  mediaType: "movie" | "tv" | string = "movie",
  sourceUrl?: string | null,
): string[] {
  const lines: string[] = [];

  const title = cleanText(fetched.title);
  if (title) lines.push(`Title: ${title}`);

  const year = parseReleaseYear(fetched.release_date);
  if (year != null) lines.push(`Year: ${year}`);

  const runtime = metadataRuntimeMinutes(fetched.runtime);
  if (runtime != null) lines.push(`Runtime: ${runtime} min`);

  const description = cleanText(fetched.description);
  if (description) lines.push(`Overview: ${truncate(description, 140)}`);

  if (validatePosterUrl(fetched.poster_url ?? "").url) {
    lines.push("Poster: image link found");
  }

  const authors = fetchedAuthorNames(fetched);
  if (authors.length > 0) {
    lines.push(
      `${mediaType === "tv" ? "Creator" : "Director"}: ${truncate(authors.join(", "), 100)}`,
    );
  }

  const genres = fetchedGenreNames(fetched);
  if (genres.length > 0) lines.push(`Genres: ${genres.join(", ")}`);

  const cast = cleanNameList(fetched.cast);
  if (cast.length > 0) lines.push(`Cast: ${truncate(cast.join(", "), 140)}`);

  const watchUrl = fetchedWatchUrl(fetched, sourceUrl);
  if (watchUrl) lines.push(`Where to watch: ${watchUrl}`);

  return lines;
}

/**
 * The fetched page link becomes "Where to watch" only for YouTube videos.
 * Other sources (e.g. Letterboxd film pages) never fill the watch link.
 */
function fetchedWatchUrl(
  fetched: FetchedUrlMetadata,
  sourceUrl?: string | null,
): string | null {
  if (fetched.source !== "youtube") return null;
  return parseOptionalWatchUrl(sourceUrl ?? "").value;
}

function nameKey(name: string): string {
  return name.trim().replace(/\s+/g, " ").toLowerCase();
}

/** True when a credit occupies the fetched author's role slot. */
function isAuthorSlot(credit: CreditDraft, roleId: string): boolean {
  if (credit.roleId === roleId) return true;
  if (credit.roleId !== "other") return false;
  return credit.customJob.trim().toLowerCase() === roleId;
}

function newRoleDraft(
  name: string,
  roleId: string,
  key?: string,
): CreditDraft {
  return makeCreditDraft({
    key,
    personId: null,
    tmdbPersonId: null,
    name,
    photoPath: null,
    profileUrl: null,
    unlinkTmdb: false,
    roleId,
    customJob: "",
    character: "",
  });
}

/**
 * Merge `fetched` URL metadata into `form` and return a new form object.
 *
 * - `overwrite` (default): every field the page provides replaces the current
 *   value. The author replaces the director/creator credit slot; other credits
 *   stay. A credit with the same name in another role blocks a duplicate.
 * - `fill`: only empty fields are filled; typed values are kept.
 */
export function applyFetchedMetadata(
  form: TitleMetadataForm,
  fetched: FetchedUrlMetadata,
  sourceUrl?: string | null,
  options: ApplyFetchedMetadataOptions = {},
): AppliedMetadataResult {
  const overwrite = (options.mode ?? "overwrite") === "overwrite";
  const filled: FetchedField[] = [];
  const kept: FetchedField[] = [];
  const roleId = authorRoleForMediaType(form.mediaType);

  let nextTitle = form.title;
  let nextYearInput = form.yearInput;
  let nextRuntimeInput = form.runtimeInput;
  let nextOverview = form.overview;
  let nextGenres = form.genres ?? [];
  let nextPosterUrlInput = form.posterUrlInput;
  let nextWatchUrlInput = form.watchUrlInput;
  let posterUrl: string | null = null;
  let nextCredits: CreditDraft[] | null = null;
  let year: number | null = null;
  let runtime: number | null = null;

  // Title
  const fetchedTitle = cleanText(fetched.title);
  if (fetchedTitle) {
    if (overwrite) {
      if (form.title !== fetchedTitle) {
        nextTitle = fetchedTitle;
        filled.push("title");
      }
    } else if (!form.title.trim()) {
      nextTitle = fetchedTitle;
      filled.push("title");
    } else {
      kept.push("title");
    }
  }

  // Year (from release_date)
  year = parseReleaseYear(fetched.release_date);
  if (year != null) {
    if (overwrite) {
      if (form.yearInput.trim() !== String(year)) {
        nextYearInput = String(year);
        filled.push("year");
      }
    } else if (!form.yearInput.trim()) {
      nextYearInput = String(year);
      filled.push("year");
    } else {
      kept.push("year");
    }
  }

  // Runtime
  runtime = metadataRuntimeMinutes(fetched.runtime);
  if (runtime != null) {
    if (overwrite) {
      if (form.runtimeInput.trim() !== String(runtime)) {
        nextRuntimeInput = String(runtime);
        filled.push("runtime");
      }
    } else if (!form.runtimeInput.trim()) {
      nextRuntimeInput = String(runtime);
      filled.push("runtime");
    } else {
      kept.push("runtime");
    }
  }

  // Overview
  const fetchedOverview = cleanText(fetched.description);
  if (fetchedOverview) {
    if (overwrite) {
      if (form.overview !== fetchedOverview) {
        nextOverview = fetchedOverview;
        filled.push("overview");
      }
    } else if (!form.overview.trim()) {
      nextOverview = fetchedOverview;
      filled.push("overview");
    } else {
      kept.push("overview");
    }
  }

  // Genres (normalized to the official list)
  const fetchedGenres = fetchedGenreNames(fetched);
  if (fetchedGenres.length > 0) {
    if (overwrite) {
      const current = normalizeGenreNames(form.genres ?? []);
      if (JSON.stringify(current) !== JSON.stringify(fetchedGenres)) {
        nextGenres = fetchedGenres;
        filled.push("genres");
      }
    } else if ((form.genres ?? []).length === 0) {
      nextGenres = fetchedGenres;
      filled.push("genres");
    } else {
      kept.push("genres");
    }
  }

  // Poster image URL
  const validPoster = validatePosterUrl(fetched.poster_url ?? "").url;
  if (validPoster) {
    if (overwrite) {
      posterUrl = validPoster;
      if (form.posterUrlInput.trim() !== validPoster) {
        nextPosterUrlInput = validPoster;
        filled.push("poster");
      }
    } else if (!form.posterUrlInput.trim()) {
      nextPosterUrlInput = validPoster;
      posterUrl = validPoster;
      filled.push("poster");
    } else {
      kept.push("poster");
    }
  }

  // Author credits (Director for movies, Creator for TV shows). Slots are
  // replaced in place in overwrite mode; the page may list several directors.
  const authors = fetchedAuthorNames(fetched);
  if (authors.length > 0) {
    if (overwrite) {
      let credits = form.credits;
      let changed = false;
      const slotIndexes = credits
        .map((credit, index) => (isAuthorSlot(credit, roleId) ? index : -1))
        .filter((index) => index >= 0);
      authors.forEach((author, position) => {
        const authorKey = nameKey(author);
        if (position < slotIndexes.length) {
          const slotIndex = slotIndexes[position];
          const current = credits[slotIndex];
          if (nameKey(current.name) === authorKey) return;
          credits = credits.map((credit, index) =>
            index === slotIndex
              ? {
                  ...credit,
                  personId: null,
                  tmdbPersonId: null,
                  profileUrl: null,
                  photoPath: null,
                  unlinkTmdb: false,
                  name: author,
                  roleId,
                  customJob: "",
                  character: "",
                }
              : credit,
          );
          changed = true;
        } else if (
          !credits.some((credit) => nameKey(credit.name) === authorKey)
        ) {
          credits = [...credits, newRoleDraft(author, roleId)];
          changed = true;
        }
      });
      if (changed) {
        nextCredits = credits;
        filled.push("author");
      }
    } else {
      const conflict = authors.some((author) => {
        const authorKey = nameKey(author);
        return form.credits.some(
          (credit) =>
            nameKey(credit.name) === authorKey || credit.roleId === roleId,
        );
      });
      if (conflict) {
        kept.push("author");
      } else {
        nextCredits = [
          ...form.credits,
          ...authors.map((name) => newRoleDraft(name, roleId)),
        ];
        filled.push("author");
      }
    }
  }

  // Cast (Actor credits). Overwrite replaces the actor rows (keeping row keys
  // where it can); fill only appends names that are not credited yet. A person
  // already credited in another role or as an author is never duplicated.
  const castNames = cleanNameList(fetched.cast).filter((name) => {
    const key = nameKey(name);
    return !authors.some((author) => nameKey(author) === key);
  });
  if (castNames.length > 0) {
    const base = nextCredits ?? form.credits;
    if (overwrite) {
      const takenKeys = new Set(
        base
          .filter((credit) => credit.roleId !== "actor")
          .map((credit) => nameKey(credit.name)),
      );
      const desired = castNames.filter((name) => !takenKeys.has(nameKey(name)));
      const nextList: CreditDraft[] = [];
      let actorPos = 0;
      for (const credit of base) {
        if (credit.roleId !== "actor") {
          nextList.push(credit);
          continue;
        }
        if (actorPos >= desired.length) continue;
        const name = desired[actorPos];
        actorPos += 1;
        nextList.push(
          nameKey(credit.name) === nameKey(name)
            ? credit
            : newRoleDraft(name, "actor", credit.key),
        );
      }
      const candidate = [
        ...nextList,
        ...desired.slice(actorPos).map((name) => newRoleDraft(name, "actor")),
      ];
      const actorNames = (credits: CreditDraft[]) =>
        JSON.stringify(
          credits
            .filter((credit) => credit.roleId === "actor")
            .map((credit) => nameKey(credit.name)),
        );
      if (actorNames(base) !== actorNames(candidate)) {
        nextCredits = candidate;
        filled.push("cast");
      }
    } else {
      const existingKeys = new Set(base.map((credit) => nameKey(credit.name)));
      const additions = castNames.filter(
        (name) => !existingKeys.has(nameKey(name)),
      );
      if (additions.length > 0) {
        nextCredits = [
          ...base,
          ...additions.map((name) => newRoleDraft(name, "actor")),
        ];
        filled.push("cast");
      } else {
        kept.push("cast");
      }
    }
  }

  // Where-to-watch link from the fetched page URL (YouTube only; other
  // pages such as Letterboxd leave the field untouched)
  const watchUrl = fetchedWatchUrl(fetched, sourceUrl);
  if (watchUrl) {
    if (overwrite) {
      if (form.watchUrlInput.trim() !== watchUrl) {
        nextWatchUrlInput = watchUrl;
        filled.push("watch");
      }
    } else if (!form.watchUrlInput.trim()) {
      nextWatchUrlInput = watchUrl;
      filled.push("watch");
    } else {
      kept.push("watch");
    }
  }

  return {
    form: {
      title: nextTitle,
      yearInput: nextYearInput,
      runtimeInput: nextRuntimeInput,
      overview: nextOverview,
      genres: [...nextGenres],
      mediaType: form.mediaType,
      credits: nextCredits ?? [...form.credits],
      posterUrlInput: nextPosterUrlInput,
      watchUrlInput: nextWatchUrlInput,
    },
    filled,
    kept,
    posterUrl,
    year,
    runtime,
  };
}

/** Values for saving a non-TMDB import (e.g. a Letterboxd film) as a custom title. */
export interface ImportedCustomTitleValues {
  title: string;
  year: number | null;
  overview: string | null;
  runtime: number | null;
  genres: string[];
  credits: CreditInputLike[];
  /** Valid fetched poster URL, otherwise null. */
  posterUrl: string | null;
}

/**
 * Builds the custom-title details for a non-TMDB import from the film's
 * fallback title/year plus optional fetched page metadata. The page link is
 * never used as "Where to watch": imported titles keep that field empty.
 */
export function buildImportedCustomTitle(
  fallback: { title: string; year?: number | null },
  fetched?: FetchedUrlMetadata | null,
  sourceUrl?: string | null,
): ImportedCustomTitleValues {
  const form: TitleMetadataForm = {
    title: fallback.title,
    yearInput: fallback.year != null ? String(fallback.year) : "",
    runtimeInput: "",
    overview: "",
    genres: [],
    mediaType: "movie",
    credits: [],
    posterUrlInput: "",
    watchUrlInput: "",
  };
  const applied = fetched ? applyFetchedMetadata(form, fetched, sourceUrl) : null;
  const merged = applied?.form ?? form;
  return {
    title: merged.title.trim() || fallback.title.trim(),
    year: parseOptionalYear(merged.yearInput).value ?? fallback.year ?? null,
    overview: merged.overview.trim() || null,
    runtime: parseOptionalRuntime(merged.runtimeInput).value,
    genres: merged.genres,
    credits: creditInputsFromDrafts(merged.credits),
    posterUrl: applied?.posterUrl ?? null,
  };
}
