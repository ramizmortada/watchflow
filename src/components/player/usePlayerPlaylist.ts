import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  type Dispatch,
  type SetStateAction,
} from "react";
import { emit, listen, type UnlistenFn } from "@tauri-apps/api/event";

import { api } from "@/lib/api";
import type { PlaybackContext, PlayerSnapshot } from "@/lib/player/api";
import {
  buildPlaylistRows,
  playlistRowTarget,
  resolveAdjacentTarget,
  seasonNumbers,
  type EpisodeTarget,
  type PlaylistFile,
  type PlaylistRow,
} from "@/lib/player/playlist";
import { isCompletion, type PlaybackTracker } from "@/lib/player/progress";
import type { MediaDetail, TmdbTvEpisode, TmdbTvSeason, WatchedEpisode } from "@/types";
import { episodeCode } from "./NextEpisodeCard";
import {
  NEXT_EPISODE_COUNTDOWN_SECONDS,
  type PlayerPanel,
  type PlayerStatus,
} from "./playerWindowHelpers";

type EpisodeCache = {
  tmdbId: number;
  seasons: Record<number, TmdbTvEpisode[]>;
};

type CountdownState = {
  key: string;
  target: EpisodeTarget;
  remaining: number;
} | null;

export interface PlayerPlaylistParams {
  snap: PlayerSnapshot | null;
  status: PlayerStatus;
  panel: PlayerPanel;
  setPanel: Dispatch<SetStateAction<PlayerPanel>>;
  snapRef: { current: PlayerSnapshot | null };
  trackerRef: { current: PlaybackTracker | null };
  loadPath: (
    path: string,
    title?: string | null,
    playback?: PlaybackContext | null,
    startPaused?: boolean,
  ) => Promise<void>;
  showOsd: (text: string, overlayChrome?: boolean) => void;
  playlistDetail: MediaDetail | null;
  setPlaylistDetail: Dispatch<SetStateAction<MediaDetail | null>>;
  playlistWatched: WatchedEpisode[];
  setPlaylistWatched: Dispatch<SetStateAction<WatchedEpisode[]>>;
  playlistSeasons: TmdbTvSeason[];
  setPlaylistSeasons: Dispatch<SetStateAction<TmdbTvSeason[]>>;
  playlistSeason: number | null;
  setPlaylistSeason: Dispatch<SetStateAction<number | null>>;
  episodeCache: EpisodeCache;
  setEpisodeCache: Dispatch<SetStateAction<EpisodeCache>>;
  libraryTick: number;
  setLibraryTick: Dispatch<SetStateAction<number>>;
  countdown: CountdownState;
  setCountdown: Dispatch<SetStateAction<CountdownState>>;
  countdownRef: { current: CountdownState };
  advanceSuppressedRef: { current: string | null };
  cancelAutoAdvanceRef: { current: () => void };
}

export interface PlayerPlaylistResult {
  hasPlaylist: boolean;
  hasPlaylistRef: { current: boolean };
  playlistSeasonList: number[];
  playlistSeasonValue: number;
  playlistRows: PlaylistRow[];
  playlistLoading: boolean;
  handleSelectPlaylistRow: (row: PlaylistRow) => void;
  handleFindEpisodeDownload: (season: number, episode: number) => void;
  handleNextEpisode: () => void;
  handlePrevEpisode: () => void;
  handlePlayNextNow: () => void;
  handleCancelCountdown: () => void;
}

/**
 * Playlist (E4) and next/previous episode targets (E5) for the dedicated player
 * window. Split out of `PlayerWindow.tsx`; the caller owns the playlist and
 * countdown state so hook order there stays unchanged.
 */
export function usePlayerPlaylist(params: PlayerPlaylistParams): PlayerPlaylistResult {
  const {
    snap,
    status,
    panel,
    setPanel,
    snapRef,
    trackerRef,
    loadPath,
    showOsd,
    playlistDetail,
    setPlaylistDetail,
    playlistWatched,
    setPlaylistWatched,
    playlistSeasons,
    setPlaylistSeasons,
    playlistSeason,
    setPlaylistSeason,
    episodeCache,
    setEpisodeCache,
    libraryTick,
    setLibraryTick,
    countdown,
    setCountdown,
    countdownRef,
    advanceSuppressedRef,
    cancelAutoAdvanceRef,
  } = params;

  // ----- Playlist (E4) & next/previous targets (E5) --------------------------
  const playbackCtx = snap?.playback ?? null;
  const playlistMediaId = playbackCtx?.mediaItemId ?? null;
  const playlistCurrentSeason = playbackCtx?.season ?? null;
  const playlistCurrentEpisode = playbackCtx?.episode ?? null;
  /** Identifies the tracked playable (null for untracked files and movies). */
  const currentPlaybackKey =
    playlistMediaId != null &&
    playlistCurrentSeason != null &&
    playlistCurrentEpisode != null &&
    playlistCurrentEpisode > 0
      ? `${playlistMediaId}:${playlistCurrentSeason}:${playlistCurrentEpisode}`
      : null;
  const playlistDetailForCurrent = useMemo(
    () =>
      playlistDetail && playlistMediaId != null && playlistDetail.item.id === playlistMediaId
        ? playlistDetail
        : null,
    [playlistDetail, playlistMediaId],
  );
  const playlistTmdbId = playlistDetailForCurrent?.item.tmdb_id ?? null;
  const playlistIsTv = playlistDetailForCurrent?.item.media_type === "tv";
  /** The Playlist panel exists only for tracked TV episodes. */
  const hasPlaylist = currentPlaybackKey !== null && playlistIsTv;
  const hasPlaylistRef = useRef(hasPlaylist);
  hasPlaylistRef.current = hasPlaylist;
  const playlistFiles = useMemo<PlaylistFile[]>(
    () =>
      (playlistDetailForCurrent?.files ?? []).map((file) => ({
        id: file.id,
        file_path: file.file_path,
        season: file.season,
        episode: file.episode,
        episode_title: file.episode_title,
        duration_secs: file.duration_secs,
        watched: file.watched,
      })),
    [playlistDetailForCurrent],
  );
  const playlistSeasonValue = playlistSeason ?? playlistCurrentSeason ?? 1;

  // Load the show's detail, watched ticks and TMDB seasons once per playable
  // and refresh them whenever the library changes.
  useEffect(() => {
    if (status !== "ready") return;
    if (
      playlistMediaId == null ||
      playlistCurrentSeason == null ||
      playlistCurrentEpisode == null ||
      playlistCurrentEpisode <= 0
    ) {
      setPlaylistDetail(null);
      setPlaylistWatched([]);
      setPlaylistSeasons([]);
      return;
    }
    let cancelled = false;
    let unlisten: UnlistenFn | undefined;
    const load = async () => {
      try {
        const [detail, watched] = await Promise.all([
          api.getMediaDetail(playlistMediaId),
          api.getWatchedEpisodes(playlistMediaId),
        ]);
        if (cancelled) return;
        setPlaylistDetail(detail);
        setPlaylistWatched(Array.isArray(watched) ? watched : []);
        const tmdbId = detail.item.tmdb_id;
        if (tmdbId != null && detail.item.media_type === "tv") {
          try {
            const seasons = await api.getTmdbTvSeasons(tmdbId);
            if (!cancelled) setPlaylistSeasons(seasons);
          } catch {
            if (!cancelled) setPlaylistSeasons([]);
          }
        } else {
          setPlaylistSeasons([]);
        }
      } catch {
        // Keep whatever we already have; the playlist falls back to local files.
      }
    };
    void load();
    listen("player://library-changed", () => {
      if (cancelled) return;
      setLibraryTick((tick) => tick + 1);
      void load();
    })
      .then((fn) => {
        if (cancelled) fn();
        else unlisten = fn;
      })
      .catch(() => {});
    return () => {
      cancelled = true;
      unlisten?.();
    };
  }, [status, playlistMediaId, playlistCurrentSeason, playlistCurrentEpisode]);

  // The season select starts on the playing episode's season.
  useEffect(() => {
    setPlaylistSeason(playlistCurrentSeason);
  }, [playlistMediaId, playlistCurrentSeason]);

  // Fetch TMDB episodes for the playing season and the selected season.
  useEffect(() => {
    if (status !== "ready" || playlistTmdbId == null || !playlistIsTv) return;
    const wanted: number[] = [];
    if (playlistCurrentSeason != null) wanted.push(playlistCurrentSeason);
    if (playlistSeasonValue != null && !wanted.includes(playlistSeasonValue)) {
      wanted.push(playlistSeasonValue);
    }
    if (wanted.length === 0) return;
    let cancelled = false;
    void (async () => {
      for (const season of wanted) {
        let episodes: TmdbTvEpisode[] = [];
        try {
          episodes = await api.getTmdbTvSeasonEpisodes(playlistTmdbId, season);
        } catch {
          // TMDB unavailable: an empty list makes buildPlaylistRows use local files.
        }
        if (cancelled) return;
        setEpisodeCache((prev) => {
          const base =
            prev.tmdbId === playlistTmdbId ? prev : { tmdbId: playlistTmdbId, seasons: {} };
          return { tmdbId: playlistTmdbId, seasons: { ...base.seasons, [season]: episodes } };
        });
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [status, playlistTmdbId, playlistIsTv, playlistCurrentSeason, playlistSeasonValue, libraryTick]);

  const cachedEpisodes =
    playlistTmdbId != null && episodeCache.tmdbId === playlistTmdbId ? episodeCache.seasons : {};
  const currentSeasonEpisodes =
    playlistCurrentSeason != null ? (cachedEpisodes[playlistCurrentSeason] ?? null) : null;
  const selectedSeasonEpisodes = cachedEpisodes[playlistSeasonValue] ?? null;
  const playlistLoading =
    hasPlaylist &&
    playlistTmdbId != null &&
    selectedSeasonEpisodes === undefined;

  const currentSeasonRows = useMemo(
    () =>
      buildPlaylistRows(
        currentSeasonEpisodes,
        playlistFiles,
        playlistWatched,
        playlistCurrentSeason != null && playlistCurrentEpisode != null
          ? { season: playlistCurrentSeason, episode: playlistCurrentEpisode }
          : null,
        playlistCurrentSeason,
      ),
    [
      currentSeasonEpisodes,
      playlistFiles,
      playlistWatched,
      playlistCurrentSeason,
      playlistCurrentEpisode,
    ],
  );
  const playlistRows = useMemo(
    () =>
      buildPlaylistRows(
        selectedSeasonEpisodes,
        playlistFiles,
        playlistWatched,
        playlistCurrentSeason != null && playlistCurrentEpisode != null
          ? { season: playlistCurrentSeason, episode: playlistCurrentEpisode }
          : null,
        playlistSeasonValue,
      ),
    [
      selectedSeasonEpisodes,
      playlistFiles,
      playlistWatched,
      playlistCurrentSeason,
      playlistCurrentEpisode,
      playlistSeasonValue,
    ],
  );
  const playlistSeasonList = useMemo(
    () => seasonNumbers(playlistSeasons, playlistFiles, playlistCurrentSeason),
    [playlistSeasons, playlistFiles, playlistCurrentSeason],
  );
  const nextEpisodeTarget = useMemo(
    () =>
      hasPlaylist
        ? resolveAdjacentTarget(
            { season: playlistCurrentSeason, episode: playlistCurrentEpisode },
            currentSeasonRows,
            playlistFiles,
            "next",
          )
        : null,
    [
      hasPlaylist,
      playlistCurrentSeason,
      playlistCurrentEpisode,
      currentSeasonRows,
      playlistFiles,
    ],
  );
  const prevEpisodeTarget = useMemo(
    () =>
      hasPlaylist
        ? resolveAdjacentTarget(
            { season: playlistCurrentSeason, episode: playlistCurrentEpisode },
            currentSeasonRows,
            playlistFiles,
            "prev",
          )
        : null,
    [
      hasPlaylist,
      playlistCurrentSeason,
      playlistCurrentEpisode,
      currentSeasonRows,
      playlistFiles,
    ],
  );

  // Close the Playlist panel if the loaded file stops being a tracked TV episode.
  useEffect(() => {
    if (panel === "playlist" && !hasPlaylist) setPanel(null);
  }, [panel, hasPlaylist]);

  /** Loads an episode target into the same window (E4/E5). Returns false if it has no file. */
  const loadEpisodeTarget = useCallback(
    (target: EpisodeTarget, osdText?: string): boolean => {
      const ctx = snapRef.current?.playback;
      const item = playlistDetailForCurrent?.item ?? null;
      if (!target.filePath || !ctx || ctx.mediaItemId == null || !item) return false;
      const nextCtx: PlaybackContext = {
        mediaItemId: ctx.mediaItemId,
        season: target.season,
        episode: target.episode,
        fileId: target.fileId ?? null,
        episodeTitle: target.episodeTitle ?? target.name,
        runtime: target.runtime,
        filePath: null,
        tmdbId: ctx.tmdbId ?? null,
        mediaType: ctx.mediaType ?? null,
      };
      if (osdText) showOsd(osdText);
      void trackerRef.current?.flush();
      void loadPath(target.filePath, item.title, nextCtx, false);
      return true;
    },
    [playlistDetailForCurrent, loadPath, showOsd],
  );

  const handleSelectPlaylistRow = useCallback(
    (row: PlaylistRow) => {
      if (row.current || !row.downloaded) return;
      loadEpisodeTarget(
        playlistRowTarget(row),
        `Episode · ${episodeCode(row.season, row.episode)}`,
      );
    },
    [loadEpisodeTarget],
  );

  const handleFindEpisodeDownload = useCallback(
    (season: number, episode: number) => {
      const mediaItemId = snapRef.current?.playback?.mediaItemId ?? playlistMediaId;
      if (mediaItemId == null) return;
      void emit("player://open-episode-download", {
        mediaItemId,
        season,
        episode,
      }).catch(() => {});
    },
    [playlistMediaId],
  );

  const handleNextEpisode = useCallback(() => {
    if (!nextEpisodeTarget || !nextEpisodeTarget.filePath) {
      showOsd("No next episode on disk");
      return;
    }
    loadEpisodeTarget(
      nextEpisodeTarget,
      `Next episode · ${episodeCode(nextEpisodeTarget.season, nextEpisodeTarget.episode)}`,
    );
  }, [nextEpisodeTarget, loadEpisodeTarget, showOsd]);

  const handlePrevEpisode = useCallback(() => {
    if (!prevEpisodeTarget || !prevEpisodeTarget.filePath) {
      showOsd("No previous episode on disk");
      return;
    }
    loadEpisodeTarget(
      prevEpisodeTarget,
      `Previous episode · ${episodeCode(prevEpisodeTarget.season, prevEpisodeTarget.episode)}`,
    );
  }, [prevEpisodeTarget, loadEpisodeTarget, showOsd]);

  /** Cancels a running countdown and suppresses auto-advance for this playable. */
  cancelAutoAdvanceRef.current = () => {
    if (currentPlaybackKey) advanceSuppressedRef.current = currentPlaybackKey;
    setCountdown(null);
  };

  // E5: start the countdown once the episode reaches its completion tail or EOF.
  useEffect(() => {
    if (status !== "ready" || !snap || !hasPlaylist || !nextEpisodeTarget || !currentPlaybackKey) {
      return;
    }
    const eof = !!snap.eofReached && !snap.loaded && !snap.error;
    if (!snap.loaded && !eof) return;
    if (advanceSuppressedRef.current === currentPlaybackKey) return;
    if (countdownRef.current?.key === currentPlaybackKey) return;
    const inTail = isCompletion(snap.positionMs, snap.durationMs, eof);
    if (!eof && !inTail) return;
    setCountdown({
      key: currentPlaybackKey,
      target: nextEpisodeTarget,
      remaining: NEXT_EPISODE_COUNTDOWN_SECONDS,
    });
  }, [status, snap, hasPlaylist, nextEpisodeTarget, currentPlaybackKey]);

  // Tick the countdown once per second while it is showing.
  const countdownKey = countdown?.key ?? null;
  useEffect(() => {
    if (countdownKey === null) return;
    const id = window.setInterval(() => {
      setCountdown((prev) =>
        prev ? { ...prev, remaining: Math.max(0, prev.remaining - 1) } : prev,
      );
    }, 1000);
    return () => window.clearInterval(id);
  }, [countdownKey]);

  // Advance when the countdown reaches zero (or suppress when the file is missing).
  useEffect(() => {
    if (!countdown || countdown.remaining > 0) return;
    const { target, key } = countdown;
    setCountdown(null);
    if (!target.filePath) {
      advanceSuppressedRef.current = key;
      return;
    }
    loadEpisodeTarget(target, `Next episode · ${episodeCode(target.season, target.episode)}`);
  }, [countdown, loadEpisodeTarget]);

  // Play now / Find download / Cancel handlers for the countdown card.
  const handlePlayNextNow = useCallback(() => {
    const cd = countdownRef.current;
    if (!cd) return;
    setCountdown(null);
    if (!cd.target.filePath) {
      advanceSuppressedRef.current = cd.key;
      handleFindEpisodeDownload(cd.target.season, cd.target.episode);
      return;
    }
    loadEpisodeTarget(
      cd.target,
      `Next episode · ${episodeCode(cd.target.season, cd.target.episode)}`,
    );
  }, [handleFindEpisodeDownload, loadEpisodeTarget]);

  const handleCancelCountdown = useCallback(() => {
    cancelAutoAdvanceRef.current();
  }, []);

  return {
    hasPlaylist,
    hasPlaylistRef,
    playlistSeasonList,
    playlistSeasonValue,
    playlistRows,
    playlistLoading,
    handleSelectPlaylistRow,
    handleFindEpisodeDownload,
    handleNextEpisode,
    handlePrevEpisode,
    handlePlayNextNow,
    handleCancelCountdown,
  };
}
