/**
 * Utility functions for Letterboxd CSV import and library export
 */

import type { Tier } from "@/types";
import { mapRatingToTier } from "@/lib/tiers";

export interface ParsedImportItem {
  title: string;
  year?: number;
  position?: number;
  date?: string; // e.g. "2025-11-14" (absent in custom lists)
  timestamp?: number; // epoch ms
  uri?: string; // e.g. "https://boxd.it/UZPU"
  rating?: number;
  tier?: Tier;
  isRewatch?: boolean;
}

export interface ParsedLetterboxdFile {
  items: ParsedImportItem[];
  listMetadata?: {
    name?: string;
    date?: string;
    description?: string;
    url?: string;
  };
}

/**
 * Character-by-character CSV tokenizer that correctly handles:
 * - Multi-line strings inside quotes (e.g. Letterboxd list descriptions with linebreaks)
 * - Escaped double quotes ("")
 * - Commas inside quoted fields
 * - Windows (\r\n) and Unix (\n) line endings
 */
export function tokenizeCSV(text: string): string[][] {
  const rows: string[][] = [];
  let currentRow: string[] = [];
  let currentField = "";
  let inQuotes = false;

  for (let i = 0; i < text.length; i++) {
    const char = text[i];

    if (char === '"') {
      if (inQuotes && text[i + 1] === '"') {
        currentField += '"';
        i++; // skip escaped quote
      } else {
        inQuotes = !inQuotes;
      }
    } else if (char === ',' && !inQuotes) {
      currentRow.push(currentField.trim());
      currentField = "";
    } else if ((char === '\r' || char === '\n') && !inQuotes) {
      if (char === '\r' && text[i + 1] === '\n') {
        i++;
      }
      currentRow.push(currentField.trim());
      currentField = "";
      if (currentRow.some((f) => f.length > 0)) {
        rows.push(currentRow);
      }
      currentRow = [];
    } else {
      currentField += char;
    }
  }

  if (currentField.length > 0 || currentRow.length > 0) {
    currentRow.push(currentField.trim());
    if (currentRow.some((f) => f.length > 0)) {
      rows.push(currentRow);
    }
  }

  return rows;
}

/**
 * Parses any Letterboxd CSV export:
 * - Custom list exports (e.g. "Letterboxd list export v7" with metadata preamble)
 * - watched.csv, watchlist.csv, diary.csv, ratings.csv
 */
export function parseLetterboxdCSV(csvText: string): ParsedLetterboxdFile {
  if (!csvText || !csvText.trim()) return { items: [] };

  const rows = tokenizeCSV(csvText);
  if (rows.length < 2) return { items: [] };

  // 1. Locate the actual table header row
  let headerIndex = -1;
  let headers: string[] = [];

  for (let r = 0; r < Math.min(rows.length, 25); r++) {
    const cols = rows[r].map((c) => c.toLowerCase().replace(/['"]/g, "").trim());
    const hasTitle = cols.some((c) => ["name", "title", "film", "movie", "film title"].includes(c));
    const hasYear = cols.some((c) => ["year", "release year", "release_year"].includes(c));
    const hasPos = cols.some((c) => ["position", "rank", "order", "#", "no", "pos"].includes(c));

    // Preamble metadata headers contain tags or url/description without year and without position
    const isPreamble = cols.includes("tags") && !hasYear && !hasPos;
    if (isPreamble) continue;

    // A movie table header must contain title AND (year OR position OR rating)
    if (hasTitle && (hasYear || hasPos || cols.includes("rating"))) {
      headerIndex = r;
      headers = cols;
      break;
    }
  }

  // Fallback: If no explicit header matched, find first row with a title
  if (headerIndex === -1) {
    headerIndex = 0;
    headers = rows[0].map((c) => c.toLowerCase().replace(/['"]/g, "").trim());
  }

  // 2. Extract list metadata from preamble (for custom list exports)
  const listMetadata: ParsedLetterboxdFile["listMetadata"] = {};
  if (headerIndex > 0) {
    for (let r = 0; r < headerIndex; r++) {
      const row = rows[r];
      const rowLower = row.map((c) => c.toLowerCase().trim());
      if (rowLower.includes("date") && rowLower.includes("name") && r + 1 < headerIndex) {
        const dateIdx = rowLower.indexOf("date");
        const nameIdx = rowLower.indexOf("name");
        const descIdx = rowLower.indexOf("description");
        const urlIdx = rowLower.indexOf("url");

        const dataRow = rows[r + 1];
        if (nameIdx !== -1 && dataRow[nameIdx]) listMetadata.name = dataRow[nameIdx];
        if (dateIdx !== -1 && dataRow[dateIdx]) listMetadata.date = dataRow[dateIdx];
        if (descIdx !== -1 && dataRow[descIdx]) listMetadata.description = dataRow[descIdx];
        if (urlIdx !== -1 && dataRow[urlIdx]) listMetadata.url = dataRow[urlIdx];
        break;
      }
    }
  }

  // 3. Find column indices in table header
  let titleIndex = headers.findIndex((h) =>
    ["name", "title", "film", "movie", "film title"].includes(h)
  );
  let yearIndex = headers.findIndex((h) =>
    ["year", "release year", "release_year"].includes(h)
  );
  let posIndex = headers.findIndex((h) =>
    ["position", "rank", "order", "#", "no", "pos"].includes(h)
  );
  let dateIndex = headers.findIndex((h) =>
    ["date", "watched date", "watched_date", "logged date", "logged_date"].includes(h)
  );
  let uriIndex = headers.findIndex((h) =>
    ["letterboxd uri", "letterboxd url", "uri", "url", "link"].includes(h)
  );
  let ratingIndex = headers.findIndex((h) =>
    ["rating", "your rating", "score", "stars"].includes(h)
  );
  let rewatchIndex = headers.findIndex((h) =>
    ["rewatch", "rewatched"].includes(h)
  );

  if (titleIndex === -1) {
    titleIndex = headers.length >= 2 ? 1 : 0;
  }

  // 4. Extract movie items
  const items: ParsedImportItem[] = [];
  const seenKeys = new Set<string>();

  for (let i = headerIndex + 1; i < rows.length; i++) {
    const row = rows[i];
    if (row.length <= titleIndex) continue;

    const rawTitle = row[titleIndex]?.replace(/^"|"$/g, "").trim();
    if (!rawTitle) continue;

    let year: number | undefined = undefined;
    if (yearIndex !== -1 && row[yearIndex]) {
      const parsedYear = parseInt(row[yearIndex].replace(/[^\d]/g, ""), 10);
      if (!isNaN(parsedYear) && parsedYear > 1880 && parsedYear < 2100) {
        year = parsedYear;
      }
    }

    let position: number | undefined = undefined;
    if (posIndex !== -1 && row[posIndex]) {
      const parsedPos = parseInt(row[posIndex].replace(/[^\d]/g, ""), 10);
      if (!isNaN(parsedPos)) {
        position = parsedPos;
      }
    }

    let dateStr: string | undefined = undefined;
    let timestamp: number | undefined = undefined;
    if (dateIndex !== -1 && row[dateIndex]) {
      const candidate = row[dateIndex].replace(/^"|"$/g, "").trim();
      if (/^\d{4}-\d{2}-\d{2}$/.test(candidate)) {
        dateStr = candidate;
        const parsedTime = new Date(`${candidate}T12:00:00Z`).getTime();
        if (!isNaN(parsedTime)) {
          timestamp = parsedTime;
        }
      }
    }

    let uri: string | undefined = undefined;
    if (uriIndex !== -1 && row[uriIndex]) {
      const candidate = row[uriIndex].replace(/^"|"$/g, "").trim();
      if (candidate.startsWith("http://") || candidate.startsWith("https://")) {
        uri = candidate;
      }
    }

    let rating: number | undefined = undefined;
    let tier: Tier | undefined = undefined;
    if (ratingIndex !== -1 && row[ratingIndex]) {
      const candidate = parseFloat(row[ratingIndex].replace(/[^\d.]/g, ""));
      if (!isNaN(candidate) && candidate > 0 && candidate <= 10) {
        rating = candidate;
        tier = mapRatingToTier(candidate, candidate > 5 ? 10 : 5);
      }
    }

    let isRewatch: boolean | undefined = undefined;
    if (rewatchIndex !== -1 && row[rewatchIndex]) {
      const val = row[rewatchIndex].trim().toLowerCase();
      isRewatch = val === "yes" || val === "true" || val === "1";
    }

    const dedupeKey = `${rawTitle.toLowerCase()}::${year || ""}::${dateStr || ""}`;
    if (!seenKeys.has(dedupeKey)) {
      seenKeys.add(dedupeKey);
      items.push({
        title: rawTitle,
        year,
        position,
        date: dateStr,
        timestamp,
        uri,
        rating,
        tier,
        isRewatch,
      });
    }
  }

  return { items, listMetadata };
}

/**
 * Exports user library items to standard CSV
 */
export function exportLibraryToCSV(items: any[]): string {
  const headers = [
    "Title",
    "Media Type",
    "Year",
    "Status",
    "Want To Watch",
    "Planned Priority",
    "TMDB ID",
    "Rating",
    "Tier",
    "Added Date",
    "Poster Path",
  ];

  const escapeCSV = (str: string | number | null | undefined) => {
    if (str === null || str === undefined) return '""';
    let s = String(str);
    if (/^[=+\-@\t\r]/.test(s)) {
      s = `'${s}`;
    }
    return `"${s.replace(/"/g, '""')}"`;
  };

  const rows = items.map((item) => {
    const year = item.releaseDate ? item.releaseDate.split("-")[0] : "";
    const addedDateSource = item.addedAt || item._creationTime || item.updatedAt;
    const addedDate = addedDateSource
      ? new Date(addedDateSource).toISOString().split("T")[0]
      : "";

    return [
      escapeCSV(item.title),
      escapeCSV(item.mediaType),
      escapeCSV(year),
      escapeCSV(item.status ?? ""),
      escapeCSV(item.wantToWatch ? "Yes" : "No"),
      escapeCSV(item.plannedPriority ?? ""),
      escapeCSV(item.mediaId ?? item.tmdbId ?? ""),
      escapeCSV(item.voteAverage ?? ""),
      escapeCSV(item.tier ?? ""),
      escapeCSV(addedDate),
      escapeCSV(item.posterPath ?? ""),
    ].join(",");
  });

  return [headers.join(","), ...rows].join("\n");
}

/**
 * Exports user library items to formatted JSON
 */
export function exportLibraryToJSON(items: any[]): string {
  const cleanData = items.map((item) => ({
    title: item.title,
    mediaId: item.mediaId ?? item.tmdbId,
    tmdbId: item.tmdbId,
    mediaType: item.mediaType,
    status: item.status,
    wantToWatch: !!item.wantToWatch,
    plannedPriority: item.plannedPriority,
    tier: item.tier,
    releaseDate: item.releaseDate,
    voteAverage: item.voteAverage,
    genres: item.genres,
    posterPath: item.posterPath,
    backdropPath: item.backdropPath,
    addedAt: item.addedAt || item._creationTime || item.updatedAt,
    completedAt: item.completedAt,
    updatedAt: item.updatedAt,
  }));

  return JSON.stringify(cleanData, null, 2);
}

/**
 * Triggers a browser download for given content
 */
export function downloadFile(content: string, filename: string, mimeType: string) {
  const blob = new Blob([content], { type: mimeType });
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = filename;
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
  URL.revokeObjectURL(url);
}
