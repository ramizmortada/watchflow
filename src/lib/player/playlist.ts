import type { MediaFile, TmdbTvEpisode, WatchedEpisode } from "@/types";

/**
 * Pure playlist logic for the built-in player (E4/E5): merges TMDB episode
 * metadata, local files and watched ticks into season rows, and resolves the
 * next / previous episode target from those rows plus the show's local files.
 */

export interface PlaybackEpisodeRef {
  season: number | null;
  episode: number | null;
}

export interface PlaylistRow {
  season: number;
  episode: number;
  /** Episode name (TMDB first, then the local file's own title). */
  name: string;
  /** Runtime in minutes when known (TMDB minutes or rounded local duration). */
  runtime: number | null;
  fileId: number | null;
  filePath: string | null;
  episodeTitle: string | null;
  downloaded: boolean;
  watched: boolean;
  current: boolean;
}

/** Minimal local-file shape the playlist / resolver needs. */
export type PlaylistFile = Pick<
  MediaFile,
  "id" | "file_path" | "season" | "episode" | "episode_title" | "duration_secs" | "watched"
>;

/** Minimal watched-tick shape (season/episode only). */
export type PlaylistWatched = Pick<WatchedEpisode, "season_number" | "episode_number">;

function episodeKey(season: number, episode: number): string {
  return `${season}:${episode}`;
}

function seasonOf(file: PlaylistFile, fallback: number): number {
  return file.season == null ? fallback : file.season;
}

function episodeOf(file: PlaylistFile): number {
  return file.episode == null ? 0 : file.episode;
}

function minutesFromFile(file: PlaylistFile | undefined): number | null {
  const secs = file?.duration_secs;
  if (secs == null || !Number.isFinite(secs) || secs <= 0) return null;
  return Math.max(1, Math.round(secs / 60));
}

function findFile(files: readonly PlaylistFile[], season: number, episode: number): PlaylistFile | undefined {
  return files.find((file) => seasonOf(file, season) === season && episodeOf(file) === episode);
}

function isWatched(
  watchedSet: Set<string>,
  file: PlaylistFile | undefined,
  season: number,
  episode: number,
): boolean {
  if (watchedSet.has(episodeKey(season, episode))) return true;
  return file?.watched === true;
}

/**
 * Builds the ordered rows of one season.
 *
 * `episodes` is the TMDB season list (may be empty when TMDB is unavailable,
 * in which case local files of that season are shown). `season` selects the
 * season; when omitted it comes from the episodes, then `current`, then the
 * first local file. Local files missing from the TMDB list are kept, so a
 * downloaded episode never disappears.
 */
export function buildPlaylistRows(
  episodes: readonly TmdbTvEpisode[] | null | undefined,
  files: readonly PlaylistFile[] | null | undefined,
  watched: readonly PlaylistWatched[] | null | undefined,
  current: PlaybackEpisodeRef | null | undefined,
  season?: number | null,
): PlaylistRow[] {
  const episodeList = Array.isArray(episodes) ? episodes : [];
  const fileList = Array.isArray(files) ? files : [];
  const watchedSet = new Set(
    (Array.isArray(watched) ? watched : []).map((item) =>
      episodeKey(item.season_number, item.episode_number),
    ),
  );

  const targetSeason =
    season ??
    episodeList[0]?.season_number ??
    current?.season ??
    (fileList[0] ? seasonOf(fileList[0], 0) : 1);

  const seasonEpisodes = episodeList
    .filter((ep) => ep.season_number === targetSeason && Number.isFinite(ep.episode_number))
    .slice()
    .sort((a, b) => a.episode_number - b.episode_number);

  const seasonFiles = fileList.filter((file) => seasonOf(file, targetSeason) === targetSeason);
  const rows = new Map<number, PlaylistRow>();

  for (const ep of seasonEpisodes) {
    const file = findFile(seasonFiles, targetSeason, ep.episode_number);
    const episode = ep.episode_number;
    const downloaded = Boolean(file && file.file_path);
    const cur =
      current != null &&
      current.season === targetSeason &&
      current.episode === episode;
    rows.set(episode, {
      season: targetSeason,
      episode,
      name:
        ep.name?.trim() ||
        file?.episode_title?.trim() ||
        `Episode ${episode}`,
      runtime: ep.runtime ?? minutesFromFile(file),
      fileId: file?.id ?? null,
      filePath: downloaded ? file!.file_path : null,
      episodeTitle: file?.episode_title ?? ep.name ?? null,
      downloaded,
      watched: isWatched(watchedSet, file, targetSeason, episode),
      current: cur,
    });
  }

  // Local files without a matching TMDB entry (or all files when TMDB failed).
  for (const file of seasonFiles) {
    const episode = episodeOf(file);
    if (rows.has(episode)) continue;
    rows.set(episode, {
      season: targetSeason,
      episode,
      name: file.episode_title?.trim() || `Episode ${episode}`,
      runtime: minutesFromFile(file),
      fileId: file.id,
      filePath: file.file_path || null,
      episodeTitle: file.episode_title ?? null,
      downloaded: Boolean(file.file_path),
      watched: isWatched(watchedSet, file, targetSeason, episode),
      current:
        current != null &&
        current.season === targetSeason &&
        current.episode === episode,
    });
  }

  return [...rows.values()].sort((a, b) => a.episode - b.episode);
}

/** Builds a full season list from TMDB seasons, falling back to local seasons. */
export function seasonNumbers(
  seasons: readonly { season_number: number }[] | null | undefined,
  files: readonly PlaylistFile[] | null | undefined,
  currentSeason?: number | null,
): number[] {
  const numbers = new Set<number>();
  for (const season of seasons ?? []) {
    if (Number.isFinite(season.season_number)) numbers.add(season.season_number);
  }
  if (numbers.size === 0) {
    for (const file of files ?? []) {
      if (file.season != null) numbers.add(file.season);
    }
  }
  if (currentSeason != null) numbers.add(currentSeason);
  return [...numbers].sort((a, b) => a - b);
}

function rowToTarget(row: PlaylistRow) {
  return {
    season: row.season,
    episode: row.episode,
    name: row.name,
    runtime: row.runtime,
    fileId: row.fileId,
    filePath: row.filePath,
    episodeTitle: row.episodeTitle,
  };
}

/** A next / previous target; `filePath` is null when the episode is not on disk. */
export type EpisodeTarget = ReturnType<typeof rowToTarget>;

/** Converts a playlist row into a loadable episode target. */
export function playlistRowTarget(row: PlaylistRow): EpisodeTarget {
  return rowToTarget(row);
}

function localFileRow(file: PlaylistFile): PlaylistRow {
  const season = file.season ?? 0;
  const episode = episodeOf(file);
  return {
    season,
    episode,
    name: file.episode_title?.trim() || `Episode ${episode}`,
    runtime: minutesFromFile(file),
    fileId: file.id,
    filePath: file.file_path || null,
    episodeTitle: file.episode_title ?? null,
    downloaded: Boolean(file.file_path),
    watched: file.watched === true,
    current: false,
  };
}

/**
 * Resolves the next or previous episode from the current playback context.
 *
 * `seasonRows` is the current season's ordered list (TMDB rows when available,
 * including not-downloaded episodes; local-only otherwise). Local `files` of
 * the whole show cover season boundaries and fall back when TMDB is missing.
 *
 * - next: the following episode in the season (even when its file is missing,
 *   so the countdown card can offer Find download), else the first local
 *   episode of a later season.
 * - previous: the nearest earlier episode that is on disk (skipping missing
 *   episodes), else the last local episode of an earlier season.
 */
export function resolveAdjacentTarget(
  current: PlaybackEpisodeRef | null | undefined,
  seasonRows: readonly PlaylistRow[] | null | undefined,
  files: readonly PlaylistFile[] | null | undefined,
  direction: "next" | "prev",
): EpisodeTarget | null {
  if (!current || current.season == null || current.episode == null) return null;
  const season = current.season;
  const episode = current.episode;
  const fileList = Array.isArray(files) ? files : [];
  const rows =
    Array.isArray(seasonRows) && seasonRows.length > 0
      ? seasonRows.slice().sort((a, b) => a.episode - b.episode)
      : fileList
          .filter((file) => seasonOf(file, season) === season)
          .map(localFileRow)
          .sort((a, b) => a.episode - b.episode);

  if (direction === "next") {
    const after = rows.find((row) => row.episode > episode);
    if (after) return rowToTarget(after);
    // End of the season: the first local episode of the next season that has
    // any downloaded file.
    const later = fileList
      .filter((file) => seasonOf(file, season) > season && Boolean(file.file_path))
      .sort((a, b) => seasonOf(a, season) - seasonOf(b, season) || episodeOf(a) - episodeOf(b));
    return later.length > 0 ? rowToTarget(localFileRow(later[0])) : null;
  }

  const before = rows
    .filter((row) => row.episode < episode && row.downloaded && row.filePath)
    .sort((a, b) => b.episode - a.episode)[0];
  if (before) return rowToTarget(before);
  // Start of the season: the last local episode of the nearest earlier season.
  const earlier = fileList
    .filter((file) => seasonOf(file, season) < season && Boolean(file.file_path))
    .sort((a, b) => seasonOf(b, season) - seasonOf(a, season) || episodeOf(b) - episodeOf(a));
  return earlier.length > 0 ? rowToTarget(localFileRow(earlier[0])) : null;
}
