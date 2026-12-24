import { useCallback, useEffect, useRef, useState } from "react";
import type { RefObject } from "react";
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
import type {
  ScanProgress,
  ScanResult,
  TorrentItem,
  WatchedFolder,
} from "@/types";
import type { NoticeInput } from "./noticeChannel";
import {
  LIBRARY_FS_DEBOUNCE_MS,
  entryComposerTargetFromMedia,
  libraryFacetsRefreshKeys,
  playerEpisodeDownloadRequest,
  playerOpenTitleId,
  playerSettingsSection,
  playerStreamClosedMessage,
  qbtAutoScanRefreshKeys,
  qbtLibrarySyncedRefreshKeys,
  scanProgressActions,
  type QueryKey,
  type SettingsFocusSection,
} from "./appEventPolicy";

export interface AppEventCommands {
  openTitle: (id: number) => void;
  openSettings: (section?: SettingsFocusSection) => void;
  openEntryComposer: (target: EntryComposerTarget) => void;
}

export interface AppEventListenersParams {
  folders: WatchedFolder[];
  qbtTorrents: TorrentItem[];
  handleScan: (
    mediaType?: "movie" | "tv",
    options?: { silent?: boolean },
  ) => Promise<ScanResult | null>;
  silentScanRef: RefObject<boolean>;
  queryClient: QueryClient;
  showNotice: (input: NoticeInput) => void;
  clearNotice: () => void;
  onUpdateAvailable: (update: Update) => void;
  commands: AppEventCommands;
}

export interface AppEventListenersResult {
  appVersion: string;
  downloadStats: GitHubDownloadStats | null;
  isMaximized: boolean;
  externalTorrentSource: string | null;
  dismissExternalTorrent: () => void;
  detailDownloadTarget: EpisodeDownloadTarget | null;
  clearDetailDownloadTarget: () => void;
}

function invalidateKeys(
  queryClient: QueryClient,
  keys: readonly QueryKey[],
): void {
  for (const key of keys) {
    queryClient.invalidateQueries({ queryKey: key });
  }
}

/**
 * Startup and event-listener effects for `App`: external torrent intake,
 * scan progress, startup version/update checks, state written only by those
 * events (version, download stats, maximize state, external torrent source,
 * detail download target), background scan triggers, library change
 * listeners, the qBittorrent sync bridge, and the built-in player bridge.
 * Event-driven invalidation keys and player payload parsing come from the
 * pure `appEventPolicy` module; inbound player commands go through one sink.
 */
export function useAppEventListeners(
  params: AppEventListenersParams,
): AppEventListenersResult {
  const {
    folders,
    qbtTorrents,
    handleScan,
    silentScanRef,
    queryClient,
    showNotice,
    clearNotice,
    onUpdateAvailable,
    commands,
  } = params;

  const [appVersion, setAppVersion] = useState("");
  const [downloadStats, setDownloadStats] = useState<GitHubDownloadStats | null>(
    null,
  );
  const [isMaximized, setIsMaximized] = useState(false);
  const [externalTorrentSource, setExternalTorrentSource] = useState<
    string | null
  >(null);
  const [, setExternalTorrentQueue] = useState<string[]>([]);
  const [detailDownloadTarget, setDetailDownloadTarget] =
    useState<EpisodeDownloadTarget | null>(null);

  const commandsRef = useRef(commands);
  const hasAutoScannedRef = useRef(false);
  const autoScannedCompletedHashesRef = useRef<Set<string>>(new Set());
  const downloadNonceRef = useRef(0);

  const dismissExternalTorrent = useCallback(() => {
    setExternalTorrentSource(null);
    setExternalTorrentQueue((prev) => {
      if (prev.length === 0) return prev;
      const [next, ...rest] = prev;
      setExternalTorrentSource(next);
      return rest;
    });
  }, []);

  const clearDetailDownloadTarget = useCallback(() => {
    setDetailDownloadTarget(null);
  }, []);

  // Keep the player command sink current without resubscribing listeners.
  useEffect(() => {
    commandsRef.current = commands;
  }, [commands]);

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

    const unlistenPromise = listen<string[]>(
      "external-torrent-received",
      (event) => {
        enqueue(event.payload);
      },
    );

    return () => {
      void unlistenPromise.then((fn) => fn());
    };
  }, []);

  // Listen for live scan progress events across all tabs
  useEffect(() => {
    const unlistenPromise = listen<ScanProgress>("scan-progress", (event) => {
      const p = event.payload;
      for (const action of scanProgressActions(p, silentScanRef.current)) {
        if (action.type === "invalidate") {
          invalidateKeys(queryClient, action.keys);
        } else if (action.type === "show") {
          showNotice(action.notice);
        } else {
          clearNotice();
        }
      }
    });
    return () => {
      unlistenPromise.then((u) => u());
    };
  }, [queryClient, showNotice, clearNotice]);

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
          onUpdateAvailable(upd);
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
      invalidateKeys(queryClient, libraryFacetsRefreshKeys());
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
      }, LIBRARY_FS_DEBOUNCE_MS);
    });
    return () => {
      if (timer) clearTimeout(timer);
      unlistenPromise.then((u) => u());
    };
  }, [queryClient]);

  // Auto-scan silently once when a media torrent completes in qBittorrent
  useEffect(() => {
    let shouldScan = false;
    for (const t of qbtTorrents) {
      if (!t.is_media || t.progress < 1 || t.media_item_id !== null) continue;
      const hash = t.hash.toLowerCase();
      if (!autoScannedCompletedHashesRef.current.has(hash)) {
        autoScannedCompletedHashesRef.current.add(hash);
        shouldScan = true;
      }
    }
    if (shouldScan) {
      handleScan(undefined, { silent: true })
        .then(() => {
          invalidateKeys(queryClient, qbtAutoScanRefreshKeys());
        })
        .catch(() => {});
    }
  }, [qbtTorrents, queryClient]);

  // Refresh library views when qBittorrent finishes syncing the library
  useEffect(() => {
    const unlistenSync = listen("qbt-library-synced", () => {
      invalidateKeys(queryClient, qbtLibrarySyncedRefreshKeys());
    });
    return () => {
      unlistenSync.then((fn) => fn());
    };
  }, [queryClient]);

  // The built-in player writes bookmarks / completions from its own window:
  // refresh the library when it changes something, open the global entry
  // composer in this window when the completion toast asks for "Log entry",
  // open a title's page when the player header title is clicked (D7), open
  // Settings → Controls from the Shortcuts panel (E3), and pre-filter the
  // download options on the episode requested from the playlist / countdown
  // "Find download" action (E4).
  useEffect(() => {
    const unlistenChanged = listen("player://library-changed", () => {
      queryClient.invalidateQueries();
    });
    const unlistenOpenTitle = listen<{ mediaItemId?: number }>(
      "player://open-title",
      (event) => {
        const mediaItemId = playerOpenTitleId(event.payload);
        if (mediaItemId == null) return;
        commandsRef.current.openTitle(mediaItemId);
      },
    );
    const unlistenLog = listen<{ mediaItemId?: number }>(
      "player://log-entry",
      (event) => {
        const mediaItemId = playerOpenTitleId(event.payload);
        if (mediaItemId == null) return;
        api
          .getMediaDetail(mediaItemId)
          .then((detail) => {
            commandsRef.current.openEntryComposer(
              entryComposerTargetFromMedia(detail.item),
            );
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
      const request = playerEpisodeDownloadRequest(event.payload);
      if (!request) return;
      void api.focusMainWindow().catch(() => {});
      commandsRef.current.openTitle(request.mediaItemId);
      downloadNonceRef.current += 1;
      setDetailDownloadTarget({
        mediaItemId: request.mediaItemId,
        season: request.season,
        episode: request.episode,
        nonce: downloadNonceRef.current,
      });
    });
    const unlistenOpenSettings = listen<{ section?: string }>(
      "player://open-settings",
      (event) => {
        commandsRef.current.openSettings(playerSettingsSection(event.payload));
      },
    );
    // Closing the player while streaming stops playback only: the download
    // keeps going (or stays paused) in Downloads.
    const unlistenStreamClosed = listen<{ paused?: boolean }>(
      "player://stream-closed",
      (event) => {
        showAppToast(playerStreamClosedMessage(event.payload?.paused));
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
    appVersion,
    downloadStats,
    isMaximized,
    externalTorrentSource,
    dismissExternalTorrent,
    detailDownloadTarget,
    clearDetailDownloadTarget,
  };
}
