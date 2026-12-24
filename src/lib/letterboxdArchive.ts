/**
 * Letterboxd export archive parsing (pure functions, no Tauri dependencies).
 *
 * A Letterboxd export contains watched.csv, diary.csv, watchlist.csv,
 * ratings.csv, reviews.csv, profile.csv, comments.csv and lists/*.csv.
 * The Rust reader returns those files as a path -> CSV text map; this module
 * turns them into a typed archive model. Every parser tolerates empty files,
 * missing optional columns, BOMs and CRLF line endings.
 */

import {
  parseLetterboxdCSV,
  tokenizeCSV,
  type ParsedImportItem,
} from "./letterboxd.ts";
import { mapRatingToTier } from "./tiers.ts";
import type { Tier } from "../types";

export interface ParsedLetterboxdDiaryItem {
  title: string;
  year?: number;
  uri?: string;
  /** Entry/log date column (`Date`). */
  entryDate?: string;
  /** Real watch date column (`Watched Date`). */
  watchedDate?: string;
  /** `watchedDate ?? entryDate`. */
  effectiveDate?: string;
  rating?: number;
  tier?: Tier;
  isRewatch: boolean;
  tags: string[];
}

export interface ParsedLetterboxdReview {
  title: string;
  year?: number;
  uri?: string;
  entryDate?: string;
  watchedDate?: string;
  effectiveDate?: string;
  rating?: number;
  tier?: Tier;
  isRewatch: boolean;
  body: string;
  tags: string[];
}

export interface ParsedLetterboxdListItem {
  title: string;
  year?: number;
  position?: number;
  uri?: string;
  notes?: string;
}

export interface ParsedLetterboxdList {
  name: string;
  description?: string;
  url?: string;
  tags: string[];
  date?: string;
  items: ParsedLetterboxdListItem[];
}

export interface ParsedLetterboxdIgnoredFile {
  path: string;
  reason: string;
}

export interface ParsedLetterboxdArchive {
  watched: ParsedImportItem[];
  diary: ParsedLetterboxdDiaryItem[];
  ratings: ParsedImportItem[];
  reviews: ParsedLetterboxdReview[];
  watchlist: ParsedImportItem[];
  lists: ParsedLetterboxdList[];
  ignored: ParsedLetterboxdIgnoredFile[];
  warnings: string[];
}

const TITLE_COLUMNS = ["name", "title", "film", "movie", "film title"];
const YEAR_COLUMNS = ["year", "release year", "release_year"];
const POSITION_COLUMNS = ["position", "rank", "order", "#", "no", "pos"];
const URI_COLUMNS = ["letterboxd uri", "letterboxd url", "uri", "url", "link"];
const RATING_COLUMNS = ["rating", "your rating", "score", "stars"];
const REWATCH_COLUMNS = ["rewatch", "rewatched"];

function normalizeHeaderCell(cell: string): string {
  return cell.replace(/^\ufeff/, "").replace(/^"|"$/g, "").trim().toLowerCase();
}

function columnIndex(headers: string[], aliases: string[]): number {
  return headers.findIndex((h) => aliases.includes(h));
}

function parseYear(raw: string | undefined): number | undefined {
  if (!raw) return undefined;
  const digits = raw.replace(/[^\d]/g, "");
  if (!digits) return undefined;
  const year = parseInt(digits, 10);
  if (Number.isNaN(year) || year < 1880 || year > 2100) return undefined;
  return year;
}

/** Accepts YYYY-MM-DD, YYYY-MM and YYYY; rejects anything else. */
export function normalizeLetterboxdDate(raw: string | undefined): string | undefined {
  if (!raw) return undefined;
  const candidate = raw.replace(/^"|"$/g, "").trim();
  if (/^\d{4}$/.test(candidate)) return candidate;
  const month = candidate.match(/^(\d{4})-(\d{2})$/);
  if (month) {
    const m = parseInt(month[2], 10);
    return m >= 1 && m <= 12 ? candidate : undefined;
  }
  const day = candidate.match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (day) {
    const m = parseInt(day[2], 10);
    const d = parseInt(day[3], 10);
    return m >= 1 && m <= 12 && d >= 1 && d <= 31 ? candidate : undefined;
  }
  return undefined;
}

function parseRating(raw: string | undefined): { rating?: number; tier?: Tier } {
  if (!raw) return {};
  const cleaned = raw.replace(/[^\d.]/g, "");
  if (!cleaned) return {};
  const rating = parseFloat(cleaned);
  if (Number.isNaN(rating) || rating <= 0 || rating > 10) return {};
  return {
    rating,
    tier: mapRatingToTier(rating, rating > 5 ? 10 : 5),
  };
}

function parseRewatch(raw: string | undefined): boolean {
  if (!raw) return false;
  const value = raw.trim().toLowerCase();
  return value === "yes" || value === "true" || value === "1";
}

function parseTags(raw: string | undefined): string[] {
  if (!raw) return [];
  return raw
    .split(",")
    .map((t) => t.trim())
    .filter((t) => t.length > 0);
}

function parseUri(raw: string | undefined): string | undefined {
  if (!raw) return undefined;
  const candidate = raw.replace(/^"|"$/g, "").trim();
  return /^https?:\/\//i.test(candidate) ? candidate : undefined;
}

interface ParsedTable {
  headers: string[];
  rows: string[][];
}

/** Locates the movie table header row (skipping any list metadata preamble). */
function readMovieTable(csvText: string): ParsedTable {
  const rows = tokenizeCSV(csvText);
  if (rows.length === 0) return { headers: [], rows: [] };

  let headerIndex = -1;
  let headers: string[] = [];

  for (let r = 0; r < Math.min(rows.length, 25); r++) {
    const cols = rows[r].map(normalizeHeaderCell);
    const hasTitle = cols.some((c) => TITLE_COLUMNS.includes(c));
    const hasYear = cols.some((c) => YEAR_COLUMNS.includes(c));
    const hasPos = cols.some((c) => POSITION_COLUMNS.includes(c));
    const hasRating = cols.includes("rating");
    const isPreamble = cols.includes("tags") && !hasYear && !hasPos;
    if (isPreamble) continue;
    if (hasTitle && (hasYear || hasPos || hasRating || cols.includes("letterboxd uri"))) {
      headerIndex = r;
      headers = cols;
      break;
    }
  }

  if (headerIndex === -1) {
    headerIndex = 0;
    headers = rows[0].map(normalizeHeaderCell);
  }

  return { headers, rows: rows.slice(headerIndex + 1) };
}

function cell(row: string[], index: number): string | undefined {
  if (index < 0) return undefined;
  const value = row[index];
  return value === undefined ? undefined : value.trim();
}

function rowTitle(row: string[], titleIndex: number): string {
  const raw = cell(row, titleIndex);
  return raw ? raw.replace(/^"|"$/g, "").trim() : "";
}

function parseSimpleMovieItems(csvText: string): ParsedImportItem[] {
  const { headers, rows } = readMovieTable(csvText);
  let titleIndex = columnIndex(headers, TITLE_COLUMNS);
  if (titleIndex === -1) titleIndex = headers.length >= 2 ? 1 : 0;
  const yearIndex = columnIndex(headers, YEAR_COLUMNS);
  const posIndex = columnIndex(headers, POSITION_COLUMNS);
  const dateIndex = columnIndex(headers, ["date", "logged date", "logged_date"]);
  const uriIndex = columnIndex(headers, URI_COLUMNS);
  const ratingIndex = columnIndex(headers, RATING_COLUMNS);
  const rewatchIndex = columnIndex(headers, REWATCH_COLUMNS);

  const seen = new Set<string>();
  const items: ParsedImportItem[] = [];
  for (const row of rows) {
    const title = rowTitle(row, titleIndex);
    if (!title) continue;
    const year = parseYear(cell(row, yearIndex));
    const date = normalizeLetterboxdDate(cell(row, dateIndex));
    const uri = parseUri(cell(row, uriIndex));
    const posRaw = cell(row, posIndex);
    const position = posRaw ? parseInt(posRaw.replace(/[^\d]/g, ""), 10) : NaN;
    const { rating, tier } = parseRating(cell(row, ratingIndex));
    const hasRewatchColumn = rewatchIndex !== -1;
    const isRewatch = hasRewatchColumn ? parseRewatch(cell(row, rewatchIndex)) : undefined;

    const dedupeKey = `${title.toLowerCase()}::${year ?? ""}::${date ?? ""}`;
    if (seen.has(dedupeKey)) continue;
    seen.add(dedupeKey);
    items.push({
      title,
      year,
      position: Number.isFinite(position) ? position : undefined,
      date,
      timestamp: date && /^\d{4}-\d{2}-\d{2}$/.test(date)
        ? new Date(`${date}T12:00:00Z`).getTime()
        : undefined,
      uri,
      rating,
      tier,
      isRewatch,
    });
  }
  return items;
}

/** watched.csv: Date, Name, Year, Letterboxd URI. */
export function parseWatchedCsv(csvText: string): ParsedImportItem[] {
  return parseSimpleMovieItems(csvText);
}

/** watchlist.csv: Date, Name, Year, Letterboxd URI. */
export function parseWatchlistCsv(csvText: string): ParsedImportItem[] {
  return parseSimpleMovieItems(csvText);
}

function effectiveDateFrom(
  watchedDateRaw: string | undefined,
  entryDateRaw: string | undefined,
): { entryDate?: string; watchedDate?: string; effectiveDate?: string } {
  const entryDate = normalizeLetterboxdDate(entryDateRaw);
  const watchedDate = normalizeLetterboxdDate(watchedDateRaw);
  return {
    entryDate,
    watchedDate,
    effectiveDate: watchedDate ?? entryDate,
  };
}

/**
 * diary.csv: Date, Name, Year, Letterboxd URI, Rating, Rewatch, Tags, Watched Date.
 * The watch date is `Watched Date` when present, falling back to `Date`.
 */
export function parseDiaryCsv(csvText: string): ParsedLetterboxdDiaryItem[] {
  const { headers, rows } = readMovieTable(csvText);
  let titleIndex = columnIndex(headers, TITLE_COLUMNS);
  if (titleIndex === -1) titleIndex = 0;
  const yearIndex = columnIndex(headers, YEAR_COLUMNS);
  const entryDateIndex = columnIndex(headers, ["date", "logged date", "logged_date"]);
  const watchedDateIndex = columnIndex(headers, ["watched date", "watched_date"]);
  const uriIndex = columnIndex(headers, URI_COLUMNS);
  const ratingIndex = columnIndex(headers, RATING_COLUMNS);
  const rewatchIndex = columnIndex(headers, REWATCH_COLUMNS);
  const tagsIndex = columnIndex(headers, ["tags"]);

  const seen = new Set<string>();
  const items: ParsedLetterboxdDiaryItem[] = [];
  for (const row of rows) {
    const title = rowTitle(row, titleIndex);
    if (!title) continue;
    const year = parseYear(cell(row, yearIndex));
    const uri = parseUri(cell(row, uriIndex));
    const dates = effectiveDateFrom(
      cell(row, watchedDateIndex),
      cell(row, entryDateIndex),
    );
    const { rating, tier } = parseRating(cell(row, ratingIndex));
    const isRewatch = parseRewatch(cell(row, rewatchIndex));
    const tags = parseTags(cell(row, tagsIndex));

    const dedupeKey = `${title.toLowerCase()}::${year ?? ""}::${dates.effectiveDate ?? ""}`;
    if (seen.has(dedupeKey)) continue;
    seen.add(dedupeKey);
    items.push({
      title,
      year,
      uri,
      ...dates,
      rating,
      tier,
      isRewatch,
      tags,
    });
  }
  return items;
}

/** ratings.csv: Date, Name, Year, Letterboxd URI, Rating. */
export function parseRatingsCsv(csvText: string): ParsedImportItem[] {
  const items = parseSimpleMovieItems(csvText);
  return items
    .filter((item) => item.rating !== undefined)
    .map((item) => ({ ...item, isRewatch: undefined }));
}

/** reviews.csv: Date, Name, Year, Letterboxd URI, Rating, Rewatch, Review, Tags, Watched Date. */
export function parseReviewsCsv(csvText: string): ParsedLetterboxdReview[] {
  const { headers, rows } = readMovieTable(csvText);
  let titleIndex = columnIndex(headers, TITLE_COLUMNS);
  if (titleIndex === -1) titleIndex = 0;
  const yearIndex = columnIndex(headers, YEAR_COLUMNS);
  const entryDateIndex = columnIndex(headers, ["date", "logged date", "logged_date"]);
  const watchedDateIndex = columnIndex(headers, ["watched date", "watched_date"]);
  const uriIndex = columnIndex(headers, URI_COLUMNS);
  const ratingIndex = columnIndex(headers, RATING_COLUMNS);
  const rewatchIndex = columnIndex(headers, REWATCH_COLUMNS);
  const reviewIndex = columnIndex(headers, ["review", "review body", "body"]);
  const tagsIndex = columnIndex(headers, ["tags"]);

  const reviews: ParsedLetterboxdReview[] = [];
  for (const row of rows) {
    const title = rowTitle(row, titleIndex);
    if (!title) continue;
    const dates = effectiveDateFrom(
      cell(row, watchedDateIndex),
      cell(row, entryDateIndex),
    );
    const { rating, tier } = parseRating(cell(row, ratingIndex));
    const body = cell(row, reviewIndex) ?? "";
    reviews.push({
      title,
      year: parseYear(cell(row, yearIndex)),
      uri: parseUri(cell(row, uriIndex)),
      ...dates,
      rating,
      tier,
      isRewatch: parseRewatch(cell(row, rewatchIndex)),
      body,
      tags: parseTags(cell(row, tagsIndex)),
    });
  }
  return reviews;
}

function splitIgnored(entries: string[]): ParsedLetterboxdIgnoredFile[] {
  return entries.map((entry) => {
    const marker = entry.indexOf(" — ");
    if (marker === -1) return { path: entry.replace(/\/$/, ""), reason: "Not imported" };
    return {
      path: entry.slice(0, marker).trim().replace(/\/$/, ""),
      reason: entry.slice(marker + 3).trim(),
    };
  });
}

/**
 * Letterboxd list CSV: a "Letterboxd list export v7" preamble with list
 * metadata (Date, Name, Tags, URL, Description), then the ranked movie table
 * (Position, Name, Year, URL, Description).
 */
export function parseLetterboxdListCsv(
  csvText: string,
  fallbackName = "Imported List",
): ParsedLetterboxdList {
  const rows = tokenizeCSV(csvText);
  const metadata: {
    name?: string;
    date?: string;
    description?: string;
    url?: string;
    tags: string[];
  } = { tags: [] };

  let headerIndex = -1;
  let headers: string[] = [];

  for (let r = 0; r < Math.min(rows.length, 25); r++) {
    const cols = rows[r].map(normalizeHeaderCell);
    const hasTitle = cols.some((c) => TITLE_COLUMNS.includes(c));
    const hasYear = cols.some((c) => YEAR_COLUMNS.includes(c));
    const hasPos = cols.some((c) => POSITION_COLUMNS.includes(c));
    const isListMetadataHeader =
      cols.includes("name") &&
      (cols.includes("tags") || cols.includes("description") || cols.includes("url")) &&
      !hasYear &&
      !hasPos;
    if (isListMetadataHeader && metadata.name === undefined) {
      const nameIdx = cols.indexOf("name");
      const dateIdx = cols.indexOf("date");
      const descIdx = cols.indexOf("description");
      const urlIdx = cols.indexOf("url");
      const tagsIdx = cols.indexOf("tags");
      // The metadata values sit on the next non-empty row.
      for (let d = r + 1; d < rows.length; d++) {
        const dataRow = rows[d];
        if (!dataRow.some((f) => f.length > 0)) continue;
        const dataCols = dataRow.map((v) => v.trim());
        if (nameIdx !== -1 && dataCols[nameIdx]) metadata.name = dataCols[nameIdx];
        if (dateIdx !== -1 && dataCols[dateIdx]) metadata.date = normalizeLetterboxdDate(dataCols[dateIdx]);
        if (descIdx !== -1 && dataCols[descIdx]) metadata.description = dataCols[descIdx];
        if (urlIdx !== -1 && dataCols[urlIdx] && /^https?:\/\//i.test(dataCols[urlIdx])) {
          metadata.url = dataCols[urlIdx];
        }
        if (tagsIdx !== -1 && dataCols[tagsIdx]) metadata.tags = parseTags(dataCols[tagsIdx]);
        break;
      }
      continue;
    }
    if (hasTitle && (hasYear || hasPos)) {
      headerIndex = r;
      headers = cols;
      break;
    }
    // A plain CSV without a list preamble starts directly with the movie table.
    if (r === 0 && hasTitle && hasYear) {
      headerIndex = r;
      headers = cols;
      break;
    }
  }

  if (headerIndex === -1) {
    // No movie table found: try the legacy generic parser as a best effort.
    const legacy = parseLetterboxdCSV(csvText);
    const hasListMeta = legacy.listMetadata?.name !== undefined;
    return {
      name: metadata.name || legacy.listMetadata?.name || fallbackName,
      description: metadata.description ?? legacy.listMetadata?.description,
      url: metadata.url ?? legacy.listMetadata?.url,
      date: metadata.date ?? legacy.listMetadata?.date,
      tags: metadata.tags,
      items: hasListMeta || legacy.items.length > 0
        ? legacy.items.map((i) => ({
            title: i.title,
            year: i.year,
            position: i.position,
            uri: i.uri,
          }))
        : [],
    };
  }

  const titleIndex = columnIndex(headers, TITLE_COLUMNS);
  const yearIndex = columnIndex(headers, YEAR_COLUMNS);
  const posIndex = columnIndex(headers, POSITION_COLUMNS);
  const uriIndex = columnIndex(headers, URI_COLUMNS);
  const notesIndex = columnIndex(headers, ["description", "notes"]);

  const items: ParsedLetterboxdListItem[] = [];
  for (const row of rows.slice(headerIndex + 1)) {
    const title = rowTitle(row, titleIndex);
    if (!title) continue;
    const posRaw = cell(row, posIndex);
    const position = posRaw ? parseInt(posRaw.replace(/[^\d]/g, ""), 10) : NaN;
    const notes = cell(row, notesIndex);
    items.push({
      title,
      year: parseYear(cell(row, yearIndex)),
      position: Number.isFinite(position) ? position : undefined,
      uri: parseUri(cell(row, uriIndex)),
      notes: notes ? notes : undefined,
    });
  }

  return {
    name: metadata.name || fallbackName,
    description: metadata.description,
    url: metadata.url,
    date: metadata.date,
    tags: metadata.tags,
    items,
  };
}

/**
 * Parses every recognised CSV from the archive file map. Unknown CSVs are
 * listed as ignored; a lone unrecognised CSV is still read with the legacy
 * generic parser (single-file import).
 */
export function parseLetterboxdArchive(
  files: Record<string, string>,
  ignoredPaths: string[] = [],
): ParsedLetterboxdArchive {
  const archive: ParsedLetterboxdArchive = {
    watched: [],
    diary: [],
    ratings: [],
    reviews: [],
    watchlist: [],
    lists: [],
    ignored: splitIgnored(ignoredPaths),
    warnings: [],
  };

  const normalized = new Map<string, string>();
  for (const [rawKey, text] of Object.entries(files)) {
    const key = rawKey
      .replace(/\\/g, "/")
      .replace(/^\.?\//, "")
      .replace(/^\/+/, "")
      .toLowerCase();
    if (!key) continue;
    normalized.set(key, text);
  }

  const recognisedKeys = new Set<string>();
  const unknownKeys: string[] = [];

  for (const key of Array.from(normalized.keys()).sort()) {
    const text = normalized.get(key) ?? "";
    if (key === "watched.csv") {
      recognisedKeys.add(key);
      archive.watched = parseWatchedCsv(text);
    } else if (key === "diary.csv") {
      recognisedKeys.add(key);
      archive.diary = parseDiaryCsv(text);
    } else if (key === "watchlist.csv") {
      recognisedKeys.add(key);
      archive.watchlist = parseWatchlistCsv(text);
    } else if (key === "ratings.csv") {
      recognisedKeys.add(key);
      archive.ratings = parseRatingsCsv(text);
    } else if (key === "reviews.csv") {
      recognisedKeys.add(key);
      archive.reviews = parseReviewsCsv(text);
    } else if (key === "profile.csv") {
      recognisedKeys.add(key);
      archive.ignored.push({ path: "profile.csv", reason: "Profile details are not imported" });
    } else if (key === "comments.csv") {
      recognisedKeys.add(key);
      archive.ignored.push({ path: "comments.csv", reason: "Comments are not imported" });
    } else if (key.startsWith("lists/") && key.endsWith(".csv")) {
      recognisedKeys.add(key);
      const fallbackName = key
        .slice("lists/".length)
        .replace(/\.csv$/i, "")
        .replace(/[-_]+/g, " ")
        .trim() || "Imported List";
      const list = parseLetterboxdListCsv(text, fallbackName);
      if (list.items.length > 0 || list.name) {
        archive.lists.push(list);
      }
    } else {
      unknownKeys.push(key);
    }
  }

  const hasKnownSections =
    recognisedKeys.size > 0 ||
    archive.watched.length > 0 ||
    archive.diary.length > 0 ||
    archive.watchlist.length > 0;

  if (!hasKnownSections && unknownKeys.length === 1) {
    // Single-file fallback: keep the previous generic CSV import working.
    const key = unknownKeys[0];
    const text = normalized.get(key) ?? "";
    const legacy = parseLetterboxdCSV(text);
    if (legacy.listMetadata?.name) {
      archive.lists.push({
        name: legacy.listMetadata.name,
        description: legacy.listMetadata.description,
        url: legacy.listMetadata.url,
        date: legacy.listMetadata.date,
        tags: [],
        items: legacy.items.map((i) => ({
          title: i.title,
          year: i.year,
          position: i.position,
          uri: i.uri,
        })),
      });
    } else if (legacy.items.length > 0) {
      archive.watched = legacy.items;
    }
    if (legacy.items.length > 0 || legacy.listMetadata?.name) {
      archive.warnings.push(
        `Unrecognised CSV "${key}" — read as ${legacy.listMetadata?.name ? "a list" : "watched films"}.`,
      );
    } else {
      archive.ignored.push({ path: key, reason: "Not a recognised Letterboxd export file" });
    }
    return archive;
  }

  for (const key of unknownKeys) {
    archive.ignored.push({
      path: key,
      reason: "Not a recognised Letterboxd export file",
    });
  }

  if (
    archive.watched.length === 0 &&
    archive.diary.length === 0 &&
    archive.watchlist.length === 0 &&
    archive.ratings.length === 0 &&
    archive.reviews.length === 0 &&
    archive.lists.length === 0
  ) {
    archive.warnings.push(
      "No importable rows found. Make sure this is a Letterboxd export ZIP or CSV.",
    );
  }

  return archive;
}
