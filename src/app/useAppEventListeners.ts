import { useEffect, useRef, useState } from "react";
import type { Dispatch, RefObject, SetStateAction } from "react";
import type { QueryClient } from "@tanstack/react-query";
import { getVersion } from "@tauri-apps/api/app";
import { listen } from "@tauri-apps/api/event";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { check, type Update } from "@tauri-apps/plugin-updater";

import { api } from "@/lib/api";
import { showAppToast } from "@/components/ui/toast";
import { getGitHubDownloadStats, type GitHubDownloadStats } from "@/lib/github";
import type { EpisodeDownloadTarget } from "@/components/MediaDetailView";
import type { EntryComposerTarget } from "@/components/EntryComposerDialog";
import type { ScanProgress, ScanResult, WatchedFolder } from "@/types";

type SettingsFocusSection = "torrents" | "yts" | "controls";
type Setter<T> = Dispatch<SetStateAction<T>>;

export interface AppEventListenersParams {
  folders: WatchedFolder[];
  handleScan: (
    mediaType?: "movie" | "tv",
    options?: { silent?: boolean },
  ) => Promise<ScanResult | null>;
  queryClient: QueryClient;
  setAppVersion: Setter<string>;
  setAvailableUpdate: Setter<Update | null>;
  setDownloadStats: Setter<GitHubDownloadStats | null>;
  setExternalTorrentSource: Setter<string | null>;
  setExternalTorrentQueue: Setter<string[]>;
  setGlobalLogOpen: Setter<boolean>;
  setLogTarget: Setter<EntryComposerTarget | null>;
  setIsMaximized: Setter<boolean>;
  setScanProgress: Setter<ScanProgress | null>;
  setUpdateDialogOpen: Setter<boolean>;
}

export interface AppEventListenersResult {
  silentScanRef: RefObject<boolean>;
  openTitleRef: RefObject<(id: number) => void>;
  openSettingsRef: RefObject<(section?: SettingsFocusSection) => void>;
  detailDownloadTarget: EpisodeDownloadTarget | null;
  setDetailDownloadTarget: Setter<EpisodeDownloadTarget | null>;
}

/**
 * Startup and event-listener effects for `App`: external torrent intake,
 * scan progress, startup version/update checks, library change listeners,
 * and the built-in player bridge. Hooks run unconditionally in the same
 * order as the original inline block; state stays owned by `App`.
 */
export function useAppEventListeners(
  params: AppEventListenersParams,
): AppEventListenersResult {
  const {
    folders,
    handleScan,
    queryClient,
    setAppVersion,
    setAvailableUpdate,
    setDownloadStats,
    setExternalTorrentSource,
    setExternalTorrentQueue,
    setGlobalLogOpen,
    setLogTarget,
    setIsMaximized,
    setScanProgress,
    setUpdateDialogOpen,
  } = params;

  // Listen for external magnet: links or .torrent files (cold start & warm launch)
  useEffect(() => {
    const enqueue = (items: string[]) => {
      if (!items || items.length === 0) return;
      setExternalTorrentSource((current) => {
        if (!current) {
          const [first, ...rest] = items;
          if (rest.length > 0) {
            setExternalTorrentQueue((prev) => [...prev, ...rest]);
          }
          return first;
        }
        setExternalTorrentQueue((prev) => [...prev, ...items]);
        return current;
      });
    };

    api
      .takePendingExternalTorrents()
      .then((pending) => enqueue(pending))
      .catch(() => {});

    const unlistenPromise = listen<string[]>("external-torrent-received", (event) => {
      enqueue(event.payload);
    });

    return () => {
      void unlistenPromise.then((fn) => fn());
    };
  }, []);

  // Listen for live scan progress events across all tabs
  useEffect(() => {
    let dismissTimer: ReturnType<typeof setTimeout> | null = null;
    const unlistenPromise = listen<ScanProgress>("scan-progress", (event) => {
      const p = event.payload;
      if (silentScanRef.current) {
        if (p.stage === "scanning") {
          return;
        }
        if (p.stage === "done") {
          queryClient.invalidateQueries({ queryKey: ["media-list"] });
          queryClient.invalidateQueries({ queryKey: ["filter-options"] });
          const nothingChanged =
            p.total === 0 && p.message.includes("(0 new, 0 matched on TMDB)");
          if (nothingChanged) {
            setScanProgress(null);
            return;
          }
        }
      }
      setScanProgress(p);
      if (p.stage === "matching" && (p.current === 0 || p.current % 4 === 0)) {
        queryClient.invalidateQueries({ queryKey: ["media-list"] });
        queryClient.invalidateQueries({ queryKey: ["filter-options"] });
      }
      if (p.stage === "done") {
        queryClient.invalidateQueries({ queryKey: ["media-list"] });
        queryClient.invalidateQueries({ queryKey: ["filter-options"] });
        if (dismissTimer) clearTimeout(dismissTimer);
        dismissTimer = setTimeout(() => {
          setScanProgress(null);
        }, 6000);
      }
    });
    return () => {
      if (dismissTimer) clearTimeout(dismissTimer);
      unlistenPromise.then((u) => u());
    };
  }, [queryClient]);

  const hasAutoScannedRef = useRef(false);
  const silentScanRef = useRef(false);

  // Fetch app version, track window maximize state, and silently check for updates once on startup
  useEffect(() => {
    const win = getCurrentWindow();
    win.isMaximized().then(setIsMaximized).catch(() => {});
    const unlistenResize = win.onResized(() => {
      win.isMaximized().then(setIsMaximized).catch(() => {});
    });

    getVersion().then(setAppVersion).catch(() => {});
    getGitHubDownloadStats().then(setDownloadStats).catch(() => {});
    check()
      .then((upd) => {
        if (upd) {
          setAvailableUpdate(upd);
          setUpdateDialogOpen(true);
        }
      })
      .catch(() => {});

    return () => {
      unlistenResize.then((u) => u()).catch(() => {});
    };
  }, []);

  // Auto-scan once on startup when watched folders are loaded
  useEffect(() => {
    if (!hasAutoScannedRef.current && folders.length > 0) {
      hasAutoScannedRef.current = true;
      handleScan(undefined, { silent: true });
    }
  }, [folders.length]);

  // Refresh when background language/country backfill finishes
  useEffect(() => {
    const unlistenPromise = listen("library-facets-updated", () => {
      queryClient.invalidateQueries({ queryKey: ["media-list"] });
      queryClient.invalidateQueries({ queryKey: ["want-to-download"] });
    });
    return () => {
      unlistenPromise.then((u) => u());
    };
  }, [queryClient]);

  // Listen for filesystem changes in watched folders
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | null = null;
    const unlistenPromise = listen("library-fs-changed", () => {
      if (timer) clearTimeout(timer);
      timer = setTimeout(() => {
        handleScan(undefined, { silent: true });
      }, 2000);
    });
    return () => {
      if (timer) clearTimeout(timer);
      unlistenPromise.then((u) => u());
    };
  }, [queryClient]);

  // The built-in player writes bookmarks / completions from its own window:
  // refresh the library when it changes something, open the global entry
  // composer in this window when the completion toast asks for "Log entry",
  // and open a title's page when the player header title is clicked (D7).
  const openTitleRef = useRef<(id: number) => void>(() => {});
  // E3: the player's Shortcuts panel asks the main window to open
  // Settings → Controls so bindings can be edited there.
  const openSettingsRef = useRef<(section?: SettingsFocusSection) => void>(() => {});
  // E4: a player playlist / countdown "Find download" request for a missing
  // episode; MediaDetailView jumps to that episode's download options once.
  const [detailDownloadTarget, setDetailDownloadTarget] =
    useState<EpisodeDownloadTarget | null>(null);
  const downloadNonceRef = useRef(0);
  useEffect(() => {
    const unlistenChanged = listen("player://library-changed", () => {
      queryClient.invalidateQueries();
    });
    const unlistenOpenTitle = listen<{ mediaItemId: number }>(
      "player://open-title",
      (event) => {
        const mediaItemId = event.payload?.mediaItemId;
        if (mediaItemId == null) return;
        openTitleRef.current(mediaItemId);
      },
    );
    const unlistenLog = listen<{ mediaItemId: number }>(
      "player://log-entry",
      (event) => {
        const mediaItemId = event.payload?.mediaItemId;
        if (mediaItemId == null) return;
        api
          .getMediaDetail(mediaItemId)
          .then((detail) => {
            const it = detail.item;
            setLogTarget({
              mediaItemId: it.id,
              mediaType: it.media_type === "tv" ? "tv" : "movie",
              title: it.title,
              year: it.year,
              posterLocalPath: it.poster_local_path,
              currentStatus: it.track_status,
              currentTier: it.tier,
            });
            setGlobalLogOpen(true);
          })
          .catch(() => {});
      },
    );
    // E4: the player's playlist / countdown "Find download" opens this title's
    // download options pre-filtered to that season and episode.
    const unlistenEpisodeDownload = listen<{
      mediaItemId?: number;
      season?: number;
      episode?: number;
    }>("player://open-episode-download", (event) => {
      const { mediaItemId, season, episode } = event.payload ?? {};
      if (mediaItemId == null || season == null || episode == null) return;
      void api.focusMainWindow().catch(() => {});
      openTitleRef.current(mediaItemId);
      downloadNonceRef.current += 1;
      setDetailDownloadTarget({
        mediaItemId,
        season,
        episode,
        nonce: downloadNonceRef.current,
      });
    });
    const unlistenOpenSettings = listen<{ section?: string }>(
      "player://open-settings",
      (event) => {
        const section = event.payload?.section;
        if (section === "torrents" || section === "yts" || section === "controls") {
          openSettingsRef.current(section);
        } else {
          openSettingsRef.current();
        }
      },
    );
    // Closing the player while streaming stops playback only: the download
    // keeps going (or stays paused) in Downloads.
    const unlistenStreamClosed = listen<{ paused?: boolean }>(
      "player://stream-closed",
      (event) => {
        showAppToast(
          event.payload?.paused
            ? "Download stays paused in Downloads"
            : "Download continues in Downloads",
        );
      },
    );
    return () => {
      unlistenChanged.then((fn) => fn());
      unlistenLog.then((fn) => fn());
      unlistenOpenTitle.then((fn) => fn());
      unlistenOpenSettings.then((fn) => fn());
      unlistenEpisodeDownload.then((fn) => fn());
      unlistenStreamClosed.then((fn) => fn());
    };
  }, [queryClient]);
  return {
    silentScanRef,
    openTitleRef,
    openSettingsRef,
    detailDownloadTarget,
    setDetailDownloadTarget,
  };
}
