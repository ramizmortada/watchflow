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

export type MusubiListItemType = MusubiMediaType | "person";

export interface ParsedMusubiListItem {
  title: string;
  mediaId?: string | number;
  tmdbId?: string | number;
  mediaType: MusubiListItemType;
  year?: number;
  tier?: MusubiTier;
  notes?: string;
  department?: string;
  knownFor?: string;
  posterPath?: string;
  position: number;
}

export interface ParsedMusubiListBundle {
  name: string;
  description?: string;
  listMode: "standard" | "ranked" | "tiered";
  listType: "media" | "person";
  items: ParsedMusubiListItem[];
}

const VALID_LIST_ITEM_TYPES = new Set<string>(["movie", "tv", "game", "book", "person"]);

export interface ParsedMusubiListsFile {
  lists: ParsedMusubiListBundle[];
  format: "json" | "csv";
  totalItems: number;
  skippedRows: number;
  skippedTemplateLists: number;
}

function normalizeListModeValue(raw: unknown, isRanked?: unknown): "standard" | "ranked" | "tiered" {
  const m = typeof raw === "string" ? raw.trim().toLowerCase() : "";
  if (m === "tiered") return "tiered";
  if (m === "ranked") return "ranked";
  if (m === "standard") return "standard";
  if (isRanked === false) return "standard";
  return "ranked";
}

function extractYearFromDateOrNum(rawReleaseDate: unknown, rawYear?: unknown): number | undefined {
  if (typeof rawYear === "number" && Number.isFinite(rawYear) && rawYear > 1800) {
    return Math.round(rawYear);
  }
  if (typeof rawYear === "string" && /^\d{4}$/.test(rawYear.trim())) {
    return parseInt(rawYear.trim(), 10);
  }
  if (typeof rawReleaseDate === "string") {
    const match = rawReleaseDate.trim().match(/^(\d{4})/);
    if (match) return parseInt(match[1], 10);
  }
  return undefined;
}

export function parseMusubiListsFile(content: string, fileName?: string): ParsedMusubiListsFile {
  const trimmed = content.trim();
  const isJson =
    trimmed.startsWith("[") ||
    trimmed.startsWith("{") ||
    Boolean(fileName?.toLowerCase().endsWith(".json"));

  if (isJson) {
    let parsed: unknown;
    try {
      parsed = JSON.parse(content);
    } catch {
      throw new Error("Invalid JSON file. Could not parse Musubi lists export.");
    }

    const rawBundles: Array<{ list: Record<string, unknown>; items: unknown[] }> = [];
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
      const obj = parsed as Record<string, unknown>;
      if (Array.isArray(obj.lists)) {
        for (const entry of obj.lists) {
          if (entry && typeof entry === "object") {
            const e = entry as Record<string, unknown>;
            const listMeta = (e.list && typeof e.list === "object" ? e.list : {}) as Record<string, unknown>;
            const items = Array.isArray(e.items) ? e.items : [];
            rawBundles.push({ list: listMeta, items });
          }
        }
      } else if (Array.isArray(obj.items)) {
        const listMeta = (obj.list && typeof obj.list === "object" ? obj.list : {}) as Record<string, unknown>;
        rawBundles.push({ list: listMeta, items: obj.items });
      }
    }

    if (rawBundles.length === 0) {
      throw new Error("JSON must contain a Musubi 'lists' array or a single list with 'items'.");
    }

    const lists: ParsedMusubiListBundle[] = [];
    let totalItems = 0;
    let skippedRows = 0;
    let skippedTemplateLists = 0;

    for (const bundle of rawBundles) {
      const rawMode =
        typeof bundle.list.listMode === "string"
          ? bundle.list.listMode.trim().toLowerCase()
          : "";
      if (rawMode === "template") {
        skippedTemplateLists++;
        continue;
      }
      const name =
        typeof bundle.list.name === "string" && bundle.list.name.trim()
          ? bundle.list.name.trim()
          : fileName?.replace(/\.[^.]+$/, "").trim() || "Imported List";
      const description =
        typeof bundle.list.description === "string" && bundle.list.description.trim()
          ? bundle.list.description.trim()
          : undefined;
      const listMode = normalizeListModeValue(bundle.list.listMode, bundle.list.isRanked);

      const items: ParsedMusubiListItem[] = [];
      bundle.items.forEach((raw, idx) => {
        if (!raw || typeof raw !== "object") {
          skippedRows++;
          return;
        }
        const r = raw as Record<string, unknown>;
        const title = typeof r.title === "string" ? r.title.trim() : "";
        const mediaTypeRaw = typeof r.mediaType === "string" ? r.mediaType.trim().toLowerCase() : "";
        if (!title || !VALID_LIST_ITEM_TYPES.has(mediaTypeRaw)) {
          skippedRows++;
          return;
        }
        const mediaId = normalizeMediaId(r.mediaId ?? r.tmdbId);
        const tmdbId = normalizeMediaId(r.tmdbId ?? r.mediaId);
        const year = extractYearFromDateOrNum(r.releaseDate, r.year);
        const tier = normalizeTier(r.tier);
        const notes = typeof r.notes === "string" && r.notes.trim() ? r.notes.trim() : undefined;
        const department = typeof r.department === "string" && r.department.trim() ? r.department.trim() : undefined;
        const knownFor = typeof r.knownFor === "string" && r.knownFor.trim() ? r.knownFor.trim() : undefined;
        const posterPath = typeof r.posterPath === "string" && r.posterPath.trim() ? r.posterPath.trim() : undefined;
        const position = typeof r.position === "number" && Number.isFinite(r.position) ? r.position : idx + 1;

        items.push({
          title,
          mediaId,
          tmdbId,
          mediaType: mediaTypeRaw as MusubiListItemType,
          year,
          tier,
          notes,
          department,
          knownFor,
          posterPath,
          position,
        });
      });

      const explicitListType =
        typeof bundle.list.listType === "string" && bundle.list.listType.trim().toLowerCase() === "person"
          ? "person"
          : items.length > 0 && items.every((i) => i.mediaType === "person")
            ? "person"
            : "media";

      totalItems += items.length;
      lists.push({ name, description, listMode, listType: explicitListType, items });
    }

    return { lists, format: "json", totalItems, skippedRows, skippedTemplateLists };
  }

  // CSV path (supports both multi-list with "List Name" and single-list CSV)
  const rows = tokenizeCSV(content);
  if (rows.length < 2) {
    throw new Error("CSV file is empty or missing data rows.");
  }

  const headers = rows[0].map((h) => h.trim().toLowerCase());
  const col = (name: string) => headers.indexOf(name.toLowerCase());

  const listNameIdx = col("List Name");
  const titleIdx = col("Title");
  const typeIdx = col("Type");
  const yearIdx = col("Year");
  const tierIdx = col("Tier");
  const notesIdx = col("Notes");
  const promptIdx = col("Prompt");
  const deptIdx = col("Department");
  const knownForIdx = col("Known For");
  const posterIdx = col("Poster Path");
  const posIdx = col("Position");
  const mediaIdIdx = col("Media ID");

  if (titleIdx === -1 || typeIdx === -1) {
    throw new Error("Invalid Musubi list CSV: missing required 'Title' or 'Type' column.");
  }

  const fallbackName = fileName?.replace(/\.[^.]+$/, "").trim() || "Imported List";
  const grouped = new Map<string, ParsedMusubiListItem[]>();
  const templateListNames = new Set<string>();
  let totalItems = 0;
  let skippedRows = 0;

  for (let i = 1; i < rows.length; i++) {
    const row = rows[i];
    if (row.length === 1 && !row[0].trim()) continue;
    const title = unescapeFormulaPrefix(row[titleIdx] ?? "").trim();
    const mediaTypeRaw = (row[typeIdx] ?? "").trim().toLowerCase();
    if (!title || !VALID_LIST_ITEM_TYPES.has(mediaTypeRaw)) {
      skippedRows++;
      continue;
    }

    const listName =
      listNameIdx >= 0
        ? unescapeFormulaPrefix(row[listNameIdx] ?? "").trim() || fallbackName
        : fallbackName;
    if (promptIdx >= 0 && (row[promptIdx] ?? "").trim().length > 0) {
      templateListNames.add(listName);
    }
    const mediaId = mediaIdIdx >= 0 ? normalizeMediaId(row[mediaIdIdx]) : undefined;
    const year = yearIdx >= 0 ? extractYearFromDateOrNum(undefined, row[yearIdx]) : undefined;
    const tier = tierIdx >= 0 ? normalizeTier(row[tierIdx]) : undefined;
    const notes =
      notesIdx >= 0
        ? unescapeFormulaPrefix(row[notesIdx] ?? "").trim() || undefined
        : undefined;
    const department =
      deptIdx >= 0
        ? unescapeFormulaPrefix(row[deptIdx] ?? "").trim() || undefined
        : undefined;
    const knownFor =
      knownForIdx >= 0
        ? unescapeFormulaPrefix(row[knownForIdx] ?? "").trim() || undefined
        : undefined;
    const posterPath =
      posterIdx >= 0
        ? unescapeFormulaPrefix(row[posterIdx] ?? "").trim() || undefined
        : undefined;
    const pos =
      posIdx >= 0 && /^\d+$/.test((row[posIdx] ?? "").trim())
        ? parseInt(row[posIdx].trim(), 10)
        : i;

    const bucket = grouped.get(listName) ?? [];
    bucket.push({
      title,
      mediaId,
      tmdbId: mediaId,
      mediaType: mediaTypeRaw as MusubiListItemType,
      year,
      tier,
      notes,
      department,
      knownFor,
      posterPath,
      position: pos,
    });
    grouped.set(listName, bucket);
    totalItems++;
  }

  let skippedTemplateLists = 0;
  const lists: ParsedMusubiListBundle[] = [];
  totalItems = 0;
  for (const [name, items] of grouped.entries()) {
    if (templateListNames.has(name)) {
      skippedTemplateLists++;
      continue;
    }
    totalItems += items.length;
    lists.push({
      name,
      listMode: items.some((it) => it.tier) ? "tiered" : "standard",
      listType:
        items.length > 0 && items.every((it) => it.mediaType === "person")
          ? "person"
          : "media",
      items: items.sort((a, b) => a.position - b.position),
    });
  }

  return { lists, format: "csv", totalItems, skippedRows, skippedTemplateLists };
}

export interface ParsedMusubiEntry {
  title: string;
  mediaId?: string | number;
  tmdbId?: string | number;
  mediaType: MusubiMediaType;
  year?: number;
  kind: "log" | "note" | "review";
  status?: MusubiStatus;
  tier?: MusubiTier;
  loggedDate?: string;
  datePrecision: "day" | "month" | "year";
  isRewatch: boolean;
  isReview: boolean;
  hasSpoilers: boolean;
  body?: string;
}

export interface ParsedMusubiEntriesFile {
  entries: ParsedMusubiEntry[];
  format: "json" | "csv";
  totalRows: number;
  skippedRows: number;
}

function normalizeEntryKind(rawKind: unknown, isReview: boolean, body?: string): "log" | "note" | "review" {
  const k = typeof rawKind === "string" ? rawKind.trim().toLowerCase() : "";
  if (k === "review" || isReview) return "review";
  if (k === "note" || k === "post") return "note";
  if (k === "log") return "log";
  return body ? "note" : "log";
}

function normalizeDatePrecision(raw: unknown): "day" | "month" | "year" {
  const p = typeof raw === "string" ? raw.trim().toLowerCase() : "";
  if (p === "month" || p === "year") return p;
  return "day";
}

export function parseMusubiEntriesFile(content: string, fileName?: string): ParsedMusubiEntriesFile {
  const trimmed = content.trim();
  const isJson =
    trimmed.startsWith("[") ||
    trimmed.startsWith("{") ||
    Boolean(fileName?.toLowerCase().endsWith(".json"));

  if (isJson) {
    let parsed: unknown;
    try {
      parsed = JSON.parse(content);
    } catch {
      throw new Error("Invalid JSON file. Could not parse Musubi entries/diary export.");
    }
    const rawArray = Array.isArray(parsed)
      ? parsed
      : parsed && typeof parsed === "object" && Array.isArray((parsed as Record<string, unknown>).entries)
        ? ((parsed as Record<string, unknown>).entries as unknown[])
        : null;
    if (!rawArray) {
      throw new Error("JSON must contain an array of Musubi entries or diary items.");
    }

    const entries: ParsedMusubiEntry[] = [];
    let skippedRows = 0;

    for (const raw of rawArray) {
      if (!raw || typeof raw !== "object") {
        skippedRows++;
        continue;
      }
      const r = raw as Record<string, unknown>;
      const title = typeof r.title === "string" ? r.title.trim() : "";
      const mediaTypeRaw = typeof r.mediaType === "string" ? r.mediaType.trim().toLowerCase() : "";
      if (!title || !VALID_MEDIA_TYPES.has(mediaTypeRaw)) {
        skippedRows++;
        continue;
      }
      const body = typeof r.body === "string" && r.body.trim() ? r.body.trim() : undefined;
      const isReview = Boolean(r.isReview) || String(r.kind ?? "").toLowerCase() === "review";
      const kind = normalizeEntryKind(r.kind, isReview, body);
      const statusRaw = typeof r.status === "string" ? r.status.trim().toLowerCase() : "";
      const status = VALID_STATUSES.has(statusRaw) ? (statusRaw as MusubiStatus) : undefined;

      entries.push({
        title,
        mediaId: normalizeMediaId(r.mediaId ?? r.tmdbId),
        tmdbId: normalizeMediaId(r.tmdbId ?? r.mediaId),
        mediaType: mediaTypeRaw as MusubiMediaType,
        year: extractYearFromDateOrNum(r.releaseDate, r.year),
        kind,
        status,
        tier: normalizeTier(r.tier),
        loggedDate: typeof r.loggedDate === "string" && r.loggedDate.trim() ? r.loggedDate.trim() : undefined,
        datePrecision: normalizeDatePrecision(r.datePrecision),
        isRewatch: Boolean(r.isRewatch),
        isReview,
        hasSpoilers: Boolean(r.hasSpoilers),
        body,
      });
    }

    return { entries, format: "json", totalRows: rawArray.length, skippedRows };
  }

  // CSV path (supports both exportEntriesToCSV and exportDiaryToCSV)
  const rows = tokenizeCSV(content);
  if (rows.length < 2) {
    throw new Error("CSV file is empty or missing data rows.");
  }

  const headers = rows[0].map((h) => h.trim().toLowerCase());
  const col = (name: string) => headers.indexOf(name.toLowerCase());

  const titleIdx = col("Title");
  const typeIdx = col("Media Type");
  const yearIdx = col("Year");
  const kindIdx = col("Kind");
  const statusIdx = col("Status");
  const tierIdx = col("Tier");
  const loggedDateIdx = col("Logged Date");
  const precisionIdx = col("Date Precision");
  const rewatchIdx = col("Rewatch");
  const spoilersIdx = col("Spoilers");
  const bodyIdx = col("Body");
  const mediaIdIdx = col("Media ID");

  if (titleIdx === -1 || typeIdx === -1) {
    throw new Error("Invalid Musubi entries/diary CSV: missing 'Title' or 'Media Type' column.");
  }

  const entries: ParsedMusubiEntry[] = [];
  let skippedRows = 0;

  for (let i = 1; i < rows.length; i++) {
    const row = rows[i];
    if (row.length === 1 && !row[0].trim()) continue;
    const title = unescapeFormulaPrefix(row[titleIdx] ?? "").trim();
    const mediaTypeRaw = (row[typeIdx] ?? "").trim().toLowerCase();
    if (!title || !VALID_MEDIA_TYPES.has(mediaTypeRaw)) {
      skippedRows++;
      continue;
    }

    const body =
      bodyIdx >= 0
        ? unescapeFormulaPrefix(row[bodyIdx] ?? "").trim() || undefined
        : undefined;
    const rawKind = kindIdx >= 0 ? row[kindIdx] : undefined;
    const isReview = String(rawKind ?? "").trim().toLowerCase() === "review";
    const kind = normalizeEntryKind(rawKind, isReview, body);
    const statusRaw = statusIdx >= 0 ? (row[statusIdx] ?? "").trim().toLowerCase() : "";
    const status = VALID_STATUSES.has(statusRaw) ? (statusRaw as MusubiStatus) : undefined;
    const mediaId = mediaIdIdx >= 0 ? normalizeMediaId(row[mediaIdIdx]) : undefined;

    entries.push({
      title,
      mediaId,
      tmdbId: mediaId,
      mediaType: mediaTypeRaw as MusubiMediaType,
      year: yearIdx >= 0 ? extractYearFromDateOrNum(undefined, row[yearIdx]) : undefined,
      kind,
      status,
      tier: tierIdx >= 0 ? normalizeTier(row[tierIdx]) : undefined,
      loggedDate:
        loggedDateIdx >= 0 && (row[loggedDateIdx] ?? "").trim()
          ? (row[loggedDateIdx] ?? "").trim()
          : undefined,
      datePrecision: precisionIdx >= 0 ? normalizeDatePrecision(row[precisionIdx]) : "day",
      isRewatch: rewatchIdx >= 0 && (row[rewatchIdx] ?? "").trim().toLowerCase() === "yes",
      isReview,
      hasSpoilers: spoilersIdx >= 0 && (row[spoilersIdx] ?? "").trim().toLowerCase() === "yes",
      body,
    });
  }

  return { entries, format: "csv", totalRows: rows.length - 1, skippedRows };
}
