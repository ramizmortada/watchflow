import { tokenizeCSV } from "./letterboxd";

export type MusubiMediaType = "movie" | "tv" | "game" | "book";
export type MusubiStatus =
  | "none"
  | "in_progress"
  | "planned"
  | "completed"
  | "on_hold"
  | "dropped";
export type MusubiTier = "favorite" | "loved" | "liked" | "mixed" | "disliked";
export type MusubiPlannedPriority = "up_next" | "high" | "normal";

export interface ParsedMusubiItem {
  title: string;
  mediaId: string | number;
  tmdbId?: string | number;
  mediaType: MusubiMediaType;
  status: MusubiStatus;
  wantToWatch: boolean;
  plannedPriority?: MusubiPlannedPriority;
  tier?: MusubiTier;
  releaseDate?: string;
  year?: number;
  voteAverage?: number;
  genres?: string[];
  posterPath?: string;
  backdropPath?: string;
  addedAt?: number;
  completedAt?: number;
  updatedAt?: number;
}

export interface ParsedMusubiFile {
  items: ParsedMusubiItem[];
  format: "json" | "csv";
  totalRows: number;
  skippedRows: number;
  byMediaType: Record<MusubiMediaType, number>;
  ratedCount: number;
  completedCount: number;
  wantToWatchCount: number;
}

const VALID_MEDIA_TYPES = new Set<string>(["movie", "tv", "game", "book"]);
const VALID_STATUSES = new Set<string>([
  "none",
  "in_progress",
  "planned",
  "completed",
  "on_hold",
  "dropped",
]);
const VALID_TIERS = new Set<string>([
  "favorite",
  "loved",
  "liked",
  "mixed",
  "disliked",
]);

function normalizeMediaId(raw: unknown): string | number | undefined {
  if (typeof raw === "number" && Number.isFinite(raw)) return raw;
  if (typeof raw !== "string") return undefined;
  const trimmed = raw.trim();
  if (!trimmed) return undefined;
  if (/^\d+$/.test(trimmed)) {
    const num = Number(trimmed);
    if (Number.isSafeInteger(num)) return num;
  }
  return trimmed;
}

function unescapeFormulaPrefix(value: string): string {
  if (value.startsWith("'") && /^[=+\-@\t\r]/.test(value.slice(1))) {
    return value.slice(1);
  }
  return value;
}

function parseTimestamp(raw: unknown): number | undefined {
  if (typeof raw === "number" && Number.isFinite(raw) && raw > 0) {
    return Math.round(raw);
  }
  if (typeof raw === "string") {
    const trimmed = raw.trim();
    if (!trimmed) return undefined;
    if (/^\d+$/.test(trimmed)) {
      const n = Number(trimmed);
      return Number.isFinite(n) && n > 0 ? Math.round(n) : undefined;
    }
    const parsed = Date.parse(trimmed);
    if (!Number.isNaN(parsed) && parsed > 0) return parsed;
  }
  return undefined;
}

function normalizeStatus(raw: unknown, wantToWatch: boolean): MusubiStatus {
  const s = typeof raw === "string" ? raw.trim().toLowerCase() : "";
  if (VALID_STATUSES.has(s)) return s as MusubiStatus;
  if (wantToWatch) return "planned";
  return "none";
}

function normalizeTier(raw: unknown): MusubiTier | undefined {
  const t = typeof raw === "string" ? raw.trim().toLowerCase() : "";
  return VALID_TIERS.has(t) ? (t as MusubiTier) : undefined;
}

function normalizePlannedPriority(raw: unknown): MusubiPlannedPriority | undefined {
  const p = typeof raw === "string" ? raw.trim().toLowerCase() : "";
  if (p === "up_next" || p === "high" || p === "normal") {
    return p;
  }
  return undefined;
}

function summarizeMusubiItems(
  items: ParsedMusubiItem[],
  format: "json" | "csv",
  totalRows: number,
  skippedRows: number
): ParsedMusubiFile {
  const byMediaType: Record<MusubiMediaType, number> = {
    movie: 0,
    tv: 0,
    game: 0,
    book: 0,
  };
  let ratedCount = 0;
  let completedCount = 0;
  let wantToWatchCount = 0;

  for (const item of items) {
    byMediaType[item.mediaType]++;
    if (item.tier) ratedCount++;
    if (item.status === "completed") completedCount++;
    if (item.wantToWatch) wantToWatchCount++;
  }

  return {
    items,
    format,
    totalRows,
    skippedRows,
    byMediaType,
    ratedCount,
    completedCount,
    wantToWatchCount,
  };
}

/**
 * Detects whether a JSON string is a Musubi library/list export.
 */
export function isMusubiJSON(content: string): boolean {
  const trimmed = content.trim();
  if (!trimmed.startsWith("[")) return false;
  try {
    const parsed = JSON.parse(trimmed);
    if (!Array.isArray(parsed) || parsed.length === 0) return false;
    const sample = parsed.find((x) => x && typeof x === "object");
    if (!sample) return false;

    const hasMediaType =
      typeof sample.mediaType === "string" &&
      VALID_MEDIA_TYPES.has(sample.mediaType.toLowerCase());
    const hasMusubiId =
      sample.mediaId !== undefined || sample.tmdbId !== undefined;
    const hasMusubiFields =
      "wantToWatch" in sample || "tier" in sample || "status" in sample;

    return hasMediaType && (hasMusubiId || hasMusubiFields);
  } catch {
    return false;
  }
}

/**
 * Detects whether a CSV string is a Musubi library/list export.
 */
export function isMusubiCSV(content: string): boolean {
  const firstLine = content
    .replace(/^\uFEFF/, "")
    .split(/\r?\n/, 1)[0]
    ?.toLowerCase() ?? "";
  return (
    firstLine.includes("title") &&
    firstLine.includes("media type") &&
    firstLine.includes("want to watch") &&
    firstLine.includes("tmdb id") &&
    firstLine.includes("tier")
  );
}

export function isMusubiContent(content: string, fileName?: string): boolean {
  if (isMusubiJSON(content) || isMusubiCSV(content)) return true;
  if (fileName) {
    const lower = fileName.toLowerCase();
    if (
      (lower.startsWith("library_export_") || lower.startsWith("list_export_")) &&
      (lower.endsWith(".json") || lower.endsWith(".csv"))
    ) {
      return true;
    }
  }
  return false;
}

/**
 * Parses a Musubi JSON export file.
 */
export function parseMusubiJSON(jsonContent: string): ParsedMusubiFile {
  const raw = JSON.parse(jsonContent.trim());
  if (!Array.isArray(raw)) {
    throw new Error("Invalid Musubi JSON export: expected an array of items.");
  }

  const items: ParsedMusubiItem[] = [];
  let skippedRows = 0;

  for (const row of raw) {
    if (!row || typeof row !== "object") {
      skippedRows++;
      continue;
    }

    const mediaTypeRaw =
      typeof row.mediaType === "string" ? row.mediaType.trim().toLowerCase() : "";
    if (!VALID_MEDIA_TYPES.has(mediaTypeRaw)) {
      skippedRows++;
      continue;
    }

    const mediaId = normalizeMediaId(row.mediaId ?? row.tmdbId);
    const title = typeof row.title === "string" ? row.title.trim() : "";
    if (!mediaId || !title) {
      skippedRows++;
      continue;
    }

    const wantToWatch = Boolean(row.wantToWatch);
    const status = normalizeStatus(row.status, wantToWatch);
    const plannedPriority = normalizePlannedPriority(
      row.plannedPriority ?? row.planned_priority ?? row.priority
    );
    const tier = normalizeTier(row.tier);
    const releaseDate =
      typeof row.releaseDate === "string" && row.releaseDate.trim()
        ? row.releaseDate.trim()
        : undefined;
    const yearMatch = releaseDate?.match(/^(\d{4})/);
    const year = yearMatch ? Number(yearMatch[1]) : undefined;
    const voteAverage =
      typeof row.voteAverage === "number" && Number.isFinite(row.voteAverage)
        ? row.voteAverage
        : undefined;
    const genres = Array.isArray(row.genres)
      ? row.genres.filter((g: unknown): g is string => typeof g === "string" && g.trim().length > 0)
      : undefined;

    items.push({
      title,
      mediaId,
      tmdbId: normalizeMediaId(row.tmdbId) ?? mediaId,
      mediaType: mediaTypeRaw as MusubiMediaType,
      status,
      wantToWatch,
      plannedPriority,
      tier,
      releaseDate,
      year,
      voteAverage,
      genres,
      posterPath:
        typeof row.posterPath === "string" && row.posterPath.trim()
          ? row.posterPath.trim()
          : undefined,
      backdropPath:
        typeof row.backdropPath === "string" && row.backdropPath.trim()
          ? row.backdropPath.trim()
          : undefined,
      addedAt: parseTimestamp(row.addedAt),
      completedAt: parseTimestamp(row.completedAt),
      updatedAt: parseTimestamp(row.updatedAt),
    });
  }

  return summarizeMusubiItems(items, "json", raw.length, skippedRows);
}

/**
 * Parses a Musubi CSV export file.
 */
export function parseMusubiCSV(csvContent: string): ParsedMusubiFile {
  const rows = tokenizeCSV(csvContent);
  if (rows.length < 2) {
    return summarizeMusubiItems([], "csv", 0, 0);
  }

  const headers = rows[0].map((h) => h.trim().toLowerCase());
  const colIdx = (name: string) => headers.indexOf(name);

  const iTitle = colIdx("title");
  const iMediaType = colIdx("media type");
  const iYear = colIdx("year");
  const iStatus = colIdx("status");
  const iWant = colIdx("want to watch");
  const iPriority =
    colIdx("planned priority") !== -1
      ? colIdx("planned priority")
      : colIdx("priority");
  const iId = colIdx("tmdb id");
  const iRating = colIdx("rating");
  const iTier = colIdx("tier");
  const iAddedDate = colIdx("added date");
  const iPoster = colIdx("poster path");

  const items: ParsedMusubiItem[] = [];
  let skippedRows = 0;

  for (let r = 1; r < rows.length; r++) {
    const row = rows[r];
    if (row.length === 1 && !row[0].trim()) continue;

    const get = (idx: number) =>
      idx >= 0 && idx < row.length ? unescapeFormulaPrefix(row[idx].trim()) : "";

    const title = get(iTitle);
    const mediaTypeRaw = get(iMediaType).toLowerCase();
    const mediaId = normalizeMediaId(get(iId));

    if (!title || !VALID_MEDIA_TYPES.has(mediaTypeRaw) || !mediaId) {
      skippedRows++;
      continue;
    }

    const wantRaw = get(iWant).toLowerCase();
    const wantToWatch = wantRaw === "yes" || wantRaw === "true" || wantRaw === "1";
    const status = normalizeStatus(get(iStatus), wantToWatch);
    const plannedPriority = normalizePlannedPriority(get(iPriority));
    const tier = normalizeTier(get(iTier));
    const yearStr = get(iYear);
    const year = /^\d{4}$/.test(yearStr) ? Number(yearStr) : undefined;
    const ratingStr = get(iRating);
    const ratingNum = ratingStr ? Number(ratingStr) : NaN;
    const voteAverage = Number.isFinite(ratingNum) ? ratingNum : undefined;
    const addedAt = parseTimestamp(get(iAddedDate));
    const posterPath = get(iPoster) || undefined;

    items.push({
      title,
      mediaId,
      tmdbId: mediaId,
      mediaType: mediaTypeRaw as MusubiMediaType,
      status,
      wantToWatch,
      plannedPriority,
      tier,
      releaseDate: year ? `${year}-01-01` : undefined,
      year,
      voteAverage,
      posterPath,
      addedAt,
      completedAt: status === "completed" ? addedAt : undefined,
      updatedAt: addedAt,
    });
  }

  return summarizeMusubiItems(items, "csv", rows.length - 1, skippedRows);
}

/**
 * Parses either a Musubi JSON or CSV export file automatically.
 */
export function parseMusubiFile(content: string, fileName?: string): ParsedMusubiFile {
  const trimmed = content.trim();
  if (trimmed.startsWith("[") || trimmed.startsWith("{") || fileName?.toLowerCase().endsWith(".json")) {
    return parseMusubiJSON(content);
  }
  return parseMusubiCSV(content);
}
