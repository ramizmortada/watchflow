/**
 * Utility functions for Trakt.tv library export parsing and normalization
 * Supports official Trakt JSON exports (history.json, watched-movies.json, watched-shows.json, ratings.json, watchlist.json)
 * and community CSV exports (TraktRekt, etc.)
 */

import type { Tier } from "@/types";
import { tokenizeCSV } from "@/lib/letterboxd";

export interface ParsedTraktItem {
  type: "movie" | "show" | "episode";
  title: string;
  cleanTitle: string;
  year?: number;
  tmdbId?: number;
  imdbId?: string;
  traktId?: number | string;
  seasonNumber?: number;
  episodeNumber?: number;
  episodeTitle?: string;
  watchedAt?: string; // YYYY-MM-DD
  timestamp?: number; // epoch ms
  rating?: number; // 1 - 10
  tier?: Tier;
  status: "completed" | "in_progress" | "planned";
  originalType?: string;
}

export interface ParsedTraktEpisode {
  seasonNumber: number;
  episodeNumber: number;
  episodeTitle?: string;
  watchedAt?: string;
  timestamp?: number;
}

export interface ParsedTraktShowSummary {
  tmdbId?: number;
  imdbId?: string;
  title: string;
  cleanTitle: string;
  year?: number;
  status: "completed" | "in_progress" | "planned";
  rating?: number;
  tier?: Tier;
  episodes: ParsedTraktEpisode[];
  lastWatchedSeason?: number;
  lastWatchedEpisode?: number;
  maxTimestamp?: number;
}

export interface ParsedTraktFile {
  items: ParsedTraktItem[];
  movies: ParsedTraktItem[];
  shows: ParsedTraktShowSummary[];
  totalRows: number;
  movieCount: number;
  showCount: number;
  episodeCount: number;
  ratedCount: number;
}

/**
 * Normalizes Trakt 10-point scale into Musubi's 5 semantic tiers:
 * - 10 -> "favorite"
 * - 9 -> "loved"
 * - 7 - 8 -> "liked"
 * - 5 - 6 -> "mixed"
 * - 1 - 4 -> "disliked"
 */
export function mapTraktRatingToTier(rating: number): Tier | undefined {
  if (rating >= 10) return "favorite";
  if (rating >= 9) return "loved";
  if (rating >= 7) return "liked";
  if (rating >= 5) return "mixed";
  if (rating >= 1) return "disliked";
  return undefined;
}

/**
 * Strips noise from titles for improved matching
 */
export function cleanTraktTitle(raw: string): string {
  if (!raw) return "";
  return raw
    .replace(/\s*\(\d{4}\)$/, "") // e.g. "Doctor Who (2005)"
    .replace(/\s*[\(\[](US|UK|AU|NZ)[\)\]]$/i, "") // e.g. "Shameless (US)"
    .trim();
}

/**
 * Normalizes Trakt date strings (ISO, UTC, or YYYY-MM-DD) into YYYY-MM-DD
 */
export function normalizeTraktDate(raw?: string): { date?: string; timestamp?: number } {
  if (!raw) return {};
  const trimmed = String(raw).trim();
  if (!trimmed) return {};

  const parsed = new Date(trimmed);
  if (!isNaN(parsed.getTime())) {
    // Trakt uses 1970-01-01T00:00:00.000Z as a placeholder when exact watch date is untracked
    const isEpochPlaceholder = parsed.getTime() <= 86400000;
    if (isEpochPlaceholder) {
      return {};
    }
    return {
      date: parsed.toISOString().split("T")[0],
      timestamp: parsed.getTime(),
    };
  }

  const isoMatch = trimmed.match(/^(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})/);
  if (isoMatch) {
    const [, y, m, d] = isoMatch;
    if (y === "1970" && m === "01" && d === "01") {
      return {};
    }
    const dateStr = `${y}-${m.padStart(2, "0")}-${d.padStart(2, "0")}`;
    return {
      date: dateStr,
      timestamp: new Date(dateStr).getTime(),
    };
  }

  return {};
}

/**
 * Fast detection whether an uploaded file content belongs to Trakt.tv (JSON or CSV)
 */
export function isTraktContent(content: string, fileName?: string): boolean {
  if (!content || typeof content !== "string") return false;
  const trimmed = content.trim();

  // JSON detection
  if (trimmed.startsWith("[") || trimmed.startsWith("{")) {
    const sample = trimmed.slice(0, 2000).toLowerCase();
    const hasTraktKeywords =
      sample.includes('"trakt"') ||
      (sample.includes('"tmdb"') && (sample.includes('"movie"') || sample.includes('"show"') || sample.includes('"episode"'))) ||
      sample.includes('"last_watched_at"') ||
      sample.includes('"watched_at"');
    if (hasTraktKeywords) return true;
    if (fileName && (fileName.toLowerCase().includes("trakt") || fileName.toLowerCase().endsWith(".json"))) {
      return (
        sample.includes('"movie"') ||
        sample.includes('"show"') ||
        sample.includes('"episode"') ||
        sample.includes('"rating"') ||
        sample.includes('"ids"')
      );
    }
    return false;
  }

  return isTraktCSV(content);
}

/**
 * Fast detection whether an uploaded CSV belongs to Trakt.tv
 */
export function isTraktCSV(csvContent: string): boolean {
  if (!csvContent || typeof csvContent !== "string") return false;
  const firstLine = csvContent.slice(0, 500).toLowerCase();

  return (
    firstLine.includes("trakt") ||
    (firstLine.includes("tmdb") && firstLine.includes("season") && firstLine.includes("episode")) ||
    (firstLine.includes("tmdb id") && firstLine.includes("watched at")) ||
    (firstLine.includes("imdb id") && firstLine.includes("watched at")) ||
    (firstLine.includes("show") && firstLine.includes("season") && firstLine.includes("episode"))
  );
}

/**
 * Aggregates a list of raw ParsedTraktItem rows into normalized movies and aggregated TV shows
 */
export function aggregateTraktItems(rawItems: ParsedTraktItem[]): ParsedTraktFile {
  const movies = rawItems.filter((it) => it.type === "movie");
  const tvRows = rawItems.filter((it) => it.type === "show" || it.type === "episode");

  // Group TV shows by unique key: tmdbId if present, else cleanTitle.toLowerCase() + year
  const showMap = new Map<string, ParsedTraktShowSummary>();

  for (const row of tvRows) {
    const key = row.tmdbId ? `tmdb:${row.tmdbId}` : `${row.cleanTitle.toLowerCase()}::${row.year || ""}`;

    let summary = showMap.get(key);
    if (!summary) {
      summary = {
        tmdbId: row.tmdbId,
        imdbId: row.imdbId,
        title: row.title,
        cleanTitle: row.cleanTitle,
        year: row.year,
        status: row.status,
        rating: row.rating,
        tier: row.tier,
        episodes: [],
        lastWatchedSeason: 0,
        lastWatchedEpisode: 0,
        maxTimestamp: 0,
      };
      showMap.set(key, summary);
    }

    // Keep highest or latest rating if present
    if (row.rating && (!summary.rating || row.rating > summary.rating)) {
      summary.rating = row.rating;
      summary.tier = row.tier;
    }

    // If episode details are present, track them
    if (row.seasonNumber !== undefined && row.episodeNumber !== undefined) {
      summary.episodes.push({
        seasonNumber: row.seasonNumber,
        episodeNumber: row.episodeNumber,
        episodeTitle: row.episodeTitle,
        watchedAt: row.watchedAt,
        timestamp: row.timestamp,
      });

      // Update max watched season & episode
      if (
        row.seasonNumber > (summary.lastWatchedSeason || 0) ||
        (row.seasonNumber === (summary.lastWatchedSeason || 0) && row.episodeNumber > (summary.lastWatchedEpisode || 0))
      ) {
        summary.lastWatchedSeason = row.seasonNumber;
        summary.lastWatchedEpisode = row.episodeNumber;
      }
    }

    if (row.timestamp && row.timestamp > (summary.maxTimestamp || 0)) {
      summary.maxTimestamp = row.timestamp;
    }
  }

  const shows = Array.from(showMap.values());

  const movieCount = movies.length;
  const showCount = shows.length;
  const episodeCount = shows.reduce((sum, s) => sum + s.episodes.length, 0);
  const ratedCount = rawItems.filter((it) => it.rating !== undefined).length;

  return {
    items: rawItems,
    movies,
    shows,
    totalRows: rawItems.length,
    movieCount,
    showCount,
    episodeCount,
    ratedCount,
  };
}

/**
 * Parses Trakt official JSON exports:
 * - history.json
 * - watched-movies.json
 * - watched-shows.json (with seasons[].episodes[])
 * - ratings.json / ratings-*.json
 * - watchlist.json
 * or any container object holding these arrays
 */
export function parseTraktJSON(jsonContent: string): ParsedTraktFile {
  let parsedData: any;
  try {
    parsedData = JSON.parse(jsonContent);
  } catch (err: any) {
    throw new Error(`Invalid JSON format: ${err.message}`);
  }

  // Extract raw entries from array or wrapped object
  let rawList: any[] = [];
  if (Array.isArray(parsedData)) {
    rawList = parsedData;
  } else if (parsedData && typeof parsedData === "object") {
    // If it's a wrapped object like { history: [...] } or { movies: [...], shows: [...] }
    const possibleKeys = ["history", "watched", "ratings", "watchlist", "movies", "shows", "items"];
    for (const key of possibleKeys) {
      if (Array.isArray(parsedData[key])) {
        rawList.push(...parsedData[key]);
      }
    }
    // If no standard wrapper matched, collect any array values
    if (rawList.length === 0) {
      for (const val of Object.values(parsedData)) {
        if (Array.isArray(val)) {
          rawList.push(...val);
        }
      }
    }
  }

  const rawItems: ParsedTraktItem[] = [];

  for (const entry of rawList) {
    if (!entry || typeof entry !== "object") continue;

    // Detect if this is an episode history item, movie, or show
    const movieObj = entry.movie;
    const showObj = entry.show;
    const episodeObj = entry.episode;
    const explicitType = entry.type?.toLowerCase();

    // 1. Watched Shows format with nested seasons array:
    // { show: { title, year, ids }, seasons: [ { number: 1, episodes: [ { number: 1, last_watched_at: "..." } ] } ] }
    if (showObj && Array.isArray(entry.seasons) && entry.seasons.length > 0) {
      const showTitle = showObj.title || "";
      const cleanTitle = cleanTraktTitle(showTitle);
      const tmdbId = showObj.ids?.tmdb ? Number(showObj.ids.tmdb) : undefined;
      const imdbId = showObj.ids?.imdb ? String(showObj.ids.imdb) : undefined;
      const traktId = showObj.ids?.trakt ? String(showObj.ids.trakt) : undefined;
      const year = showObj.year ? Number(showObj.year) : undefined;

      const rawRating = entry.rating;
      let rating: number | undefined;
      let tier: Tier | undefined;
      if (typeof rawRating === "number" && rawRating >= 1 && rawRating <= 10) {
        rating = rawRating;
        tier = mapTraktRatingToTier(rawRating);
      }

      for (const season of entry.seasons) {
        const sNum = typeof season.number === "number" ? season.number : 1;
        if (Array.isArray(season.episodes)) {
          for (const ep of season.episodes) {
            const epNum = typeof ep.number === "number" ? ep.number : 1;
            const { date, timestamp } = normalizeTraktDate(ep.last_watched_at || entry.last_watched_at);
            rawItems.push({
              type: "episode",
              title: showTitle,
              cleanTitle,
              year,
              tmdbId,
              imdbId,
              traktId,
              seasonNumber: sNum,
              episodeNumber: epNum,
              watchedAt: date,
              timestamp,
              rating,
              tier,
              status: "completed",
            });
          }
        }
      }
      continue;
    }

    // 2. Regular entry (Movie, TV Show summary, or single Episode event)
    let type: "movie" | "show" | "episode" = "movie";
    if (explicitType === "episode" || (showObj && episodeObj)) {
      type = "episode";
    } else if (explicitType === "show" || showObj) {
      type = "show";
    } else if (explicitType === "movie" || movieObj) {
      type = "movie";
    } else if (entry.season !== undefined && entry.number !== undefined) {
      type = "episode";
    }

    const mediaTarget = movieObj || showObj || episodeObj || entry;
    const rawTitle = (movieObj?.title || showObj?.title || entry.title || "").trim();
    if (!rawTitle) continue;

    const cleanTitle = cleanTraktTitle(rawTitle);
    const ids = mediaTarget.ids || entry.ids || {};
    const tmdbId = ids.tmdb ? Number(ids.tmdb) : undefined;
    const imdbId = ids.imdb ? String(ids.imdb) : undefined;
    const traktId = ids.trakt ? String(ids.trakt) : undefined;
    const year = mediaTarget.year || entry.year ? Number(mediaTarget.year || entry.year) : undefined;

    // Episode details
    let seasonNumber: number | undefined;
    let episodeNumber: number | undefined;
    let episodeTitle: string | undefined;

    if (type === "episode") {
      seasonNumber = episodeObj?.season ?? entry.season;
      episodeNumber = episodeObj?.number ?? entry.number;
      episodeTitle = episodeObj?.title || entry.episode_title;
    }

    // Dates
    const rawDate = entry.watched_at || entry.last_watched_at || entry.rated_at || entry.listed_at || entry.date;
    const { date, timestamp } = normalizeTraktDate(rawDate);

    // Rating
    const rawRating = entry.rating;
    let rating: number | undefined;
    let tier: Tier | undefined;
    if (typeof rawRating === "number" && rawRating >= 1 && rawRating <= 10) {
      rating = rawRating;
      tier = mapTraktRatingToTier(rawRating);
    }

    // Status: default to completed unless listed_at (watchlist)
    const isWatchlist = Boolean(entry.listed_at && !entry.watched_at && !entry.last_watched_at);
    const status: "completed" | "in_progress" | "planned" = isWatchlist ? "planned" : "completed";

    rawItems.push({
      type,
      title: rawTitle,
      cleanTitle,
      year,
      tmdbId,
      imdbId,
      traktId,
      seasonNumber,
      episodeNumber,
      episodeTitle,
      watchedAt: date,
      timestamp,
      rating,
      tier,
      status,
      originalType: explicitType,
    });
  }

  return aggregateTraktItems(rawItems);
}

/**
 * Parse a Trakt CSV file into normalized movies and aggregated TV shows with episode history
 */
export function parseTraktCSV(csvContent: string): ParsedTraktFile {
  const rows = tokenizeCSV(csvContent);
  if (rows.length < 2) {
    return {
      items: [],
      movies: [],
      shows: [],
      totalRows: 0,
      movieCount: 0,
      showCount: 0,
      episodeCount: 0,
      ratedCount: 0,
    };
  }

  const headerTokens = rows[0].map((h) => h.toLowerCase().trim().replace(/['"]/g, ""));

  const getCol = (possibleNames: string[]): number => {
    return headerTokens.findIndex((h) => possibleNames.some((name) => h === name || h.includes(name)));
  };

  const titleCol = getCol(["title", "name", "show title", "movie title"]);
  const yearCol = getCol(["year", "release year"]);
  const typeCol = getCol(["type", "media type", "item type"]);
  const seasonCol = getCol(["season", "season number"]);
  const episodeCol = getCol(["episode", "episode number"]);
  const epTitleCol = getCol(["episode title", "ep title"]);
  const dateCol = getCol(["watched at", "watched_at", "rated at", "listed at", "date", "added at"]);
  const ratingCol = getCol(["rating", "user rating", "my rating"]);
  const tmdbCol = getCol(["tmdb id", "tmdb_id", "tmdbid", "tmdb"]);
  const imdbCol = getCol(["imdb id", "imdb_id", "imdbid", "imdb"]);
  const traktCol = getCol(["trakt id", "trakt_id", "traktid", "trakt"]);

  if (titleCol === -1) {
    throw new Error("Could not detect a 'Title' column in this Trakt CSV file.");
  }

  const rawItems: ParsedTraktItem[] = [];

  for (let i = 1; i < rows.length; i++) {
    const row = rows[i];
    if (row.length === 0 || !row[titleCol]?.trim()) continue;

    const rawTitle = row[titleCol].trim();
    const cleanTitle = cleanTraktTitle(rawTitle);

    let year: number | undefined;
    if (yearCol !== -1 && row[yearCol]) {
      const parsedYear = parseInt(row[yearCol].trim(), 10);
      if (!isNaN(parsedYear) && parsedYear > 1880 && parsedYear < 2100) {
        year = parsedYear;
      }
    }

    let tmdbId: number | undefined;
    if (tmdbCol !== -1 && row[tmdbCol]) {
      const parsedId = parseInt(row[tmdbCol].trim(), 10);
      if (!isNaN(parsedId) && parsedId > 0) {
        tmdbId = parsedId;
      }
    }

    const imdbId = imdbCol !== -1 && row[imdbCol]?.trim() ? row[imdbCol].trim() : undefined;
    const traktId = traktCol !== -1 && row[traktCol]?.trim() ? row[traktCol].trim() : undefined;

    let seasonNumber: number | undefined;
    if (seasonCol !== -1 && row[seasonCol]) {
      const s = parseInt(row[seasonCol].trim(), 10);
      if (!isNaN(s) && s >= 0) seasonNumber = s;
    }

    let episodeNumber: number | undefined;
    if (episodeCol !== -1 && row[episodeCol]) {
      const ep = parseInt(row[episodeCol].trim(), 10);
      if (!isNaN(ep) && ep > 0) episodeNumber = ep;
    }

    const episodeTitle = epTitleCol !== -1 && row[epTitleCol]?.trim() ? row[epTitleCol].trim() : undefined;

    // Determine type
    const rawType = typeCol !== -1 && row[typeCol] ? row[typeCol].toLowerCase().trim() : "";
    let type: "movie" | "show" | "episode" = "movie";
    if (rawType.includes("show") || rawType.includes("series") || rawType.includes("tv")) {
      type = seasonNumber !== undefined && episodeNumber !== undefined ? "episode" : "show";
    } else if (rawType.includes("episode")) {
      type = "episode";
    } else if (rawType.includes("movie")) {
      type = "movie";
    } else {
      if (seasonNumber !== undefined && episodeNumber !== undefined) {
        type = "episode";
      } else {
        type = "movie";
      }
    }

    // Parse date
    const rawDate = dateCol !== -1 ? row[dateCol] : undefined;
    const { date, timestamp } = normalizeTraktDate(rawDate);

    // Parse rating
    let rating: number | undefined;
    let tier: Tier | undefined;
    if (ratingCol !== -1 && row[ratingCol]) {
      const r = parseFloat(row[ratingCol].trim());
      if (!isNaN(r) && r >= 1 && r <= 10) {
        rating = r;
        tier = mapTraktRatingToTier(r);
      }
    }

    const isWatchlist = rows[0].some((h) => h.toLowerCase().includes("listed at") || h.toLowerCase().includes("watchlist"));
    const status: "completed" | "in_progress" | "planned" = isWatchlist ? "planned" : "completed";

    rawItems.push({
      type,
      title: rawTitle,
      cleanTitle,
      year,
      tmdbId,
      imdbId,
      traktId,
      seasonNumber,
      episodeNumber,
      episodeTitle,
      watchedAt: date,
      timestamp,
      rating,
      tier,
      status,
      originalType: rawType,
    });
  }

  return aggregateTraktItems(rawItems);
}

/**
 * Universal Trakt parser that automatically detects JSON or CSV
 */
export function parseTraktFile(fileContent: string): ParsedTraktFile {
  const trimmed = fileContent.trim();
  if (trimmed.startsWith("[") || trimmed.startsWith("{")) {
    return parseTraktJSON(trimmed);
  }
  return parseTraktCSV(trimmed);
}
