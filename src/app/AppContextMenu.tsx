import type { Dispatch, SetStateAction } from "react";
import type { QueryClient } from "@tanstack/react-query";
import { MediaContextMenu } from "@/components/MediaContextMenu";
import type { EntryComposerTarget } from "@/components/EntryComposerDialog";
import { showAppToast } from "@/components/ui/toast";
import { api } from "@/lib/api";
import type { QuickPlayContext } from "@/lib/playback";
import { TIER_CONFIG } from "@/lib/tiers";
import type {
  AppSettings,
  DiscoverDetailTarget,
  DiscoverItem,
  ListMediaInput,
  MediaItem,
} from "@/types";
import type { NavTab } from "./appHelpers";
import type { NoticeInput } from "./noticeChannel";
import { POSTER_NOTICE_MS } from "./noticeChannel";

interface AppContextMenuProps {
  contextMenu: {
    x: number;
    y: number;
    item: MediaItem;
    discoverItem?: DiscoverItem;
  } | null;
  handleQuickPlay: (filePath: string, context?: QuickPlayContext) => void;
  setFixMatchItem: Dispatch<SetStateAction<MediaItem | null>>;
  setChangePosterItem: Dispatch<SetStateAction<MediaItem | null>>;
  handleRematchItems: (ids: number[]) => Promise<void>;
  refreshAllLists: () => Promise<void>;
  setLogTarget: Dispatch<SetStateAction<EntryComposerTarget | null>>;
  setAddToListTarget: Dispatch<
    SetStateAction<{ items: ListMediaInput[]; titleLabel?: string } | null>
  >;
  tab: NavTab;
  selectedListId: number | null;
  queryClient: QueryClient;
  selectedIds: Set<number>;
  openDiscoverDetail: (target: DiscoverDetailTarget) => void;
  openDirectorPage: (dir: string) => void;
  settings: AppSettings | undefined;
  showNotice: (input: NoticeInput) => void;
  toggleSelectId: (id: number, shiftKey?: boolean) => void;
  handleRemoveFromLibrary: (ids: number[]) => Promise<void>;
  openDiskDeleteConfirm: (
    targets: { id: number; title: string }[],
  ) => Promise<void>;
  setContextMenu: Dispatch<
    SetStateAction<{
      x: number;
      y: number;
      item: MediaItem;
      discoverItem?: DiscoverItem;
    } | null>
  >;
}

export function AppContextMenu({
  contextMenu,
  handleQuickPlay,
  setFixMatchItem,
  setChangePosterItem,
  handleRematchItems,
  refreshAllLists,
  setLogTarget,
  setAddToListTarget,
  tab,
  selectedListId,
  queryClient,
  selectedIds,
  openDiscoverDetail,
  openDirectorPage,
  settings,
  showNotice,
  toggleSelectId,
  handleRemoveFromLibrary,
  openDiskDeleteConfirm,
  setContextMenu,
}: AppContextMenuProps) {
  return (
    <>
      {contextMenu && (
        <MediaContextMenu
          x={contextMenu.x}
          y={contextMenu.y}
          item={contextMenu.item}
          selected={selectedIds.has(contextMenu.item.id)}
          onClose={() => setContextMenu(null)}
          onPlay={handleQuickPlay}
          onFixMatch={(it) => setFixMatchItem(it)}
          onChangePoster={(it) => setChangePosterItem(it)}
          onRematchAuto={(it) => handleRematchItems([it.id])}
          onSetStatus={async (it, status) => {
            await api.setWatchStatus(it.id, status);
            await refreshAllLists();
          }}
          onSetTrackStatus={async (it, status) => {
            if (it.id > 0) {
              await api.setMediaStatus(it.id, status);
            } else if (contextMenu.discoverItem) {
              const d = contextMenu.discoverItem;
              await api.trackDiscoverTitle({
                tmdbId: d.tmdb_id,
                mediaType: d.media_type,
                title: d.title,
                year: d.year,
                overview: d.overview,
                status,
              });
            }
            await refreshAllLists();
          }}
          onToggleWantToWatch={async (it) => {
            if (it.id > 0) {
              await api.toggleWantToWatch(it.id);
            } else if (contextMenu.discoverItem) {
              const d = contextMenu.discoverItem;
              await api.trackDiscoverTitle({
                tmdbId: d.tmdb_id,
                mediaType: d.media_type,
                title: d.title,
                year: d.year,
                overview: d.overview,
                wantToWatch: true,
                status: "planned",
              });
            }
            await refreshAllLists();
          }}
          onSetPlannedPriority={async (it, prio) => {
            if (it.id > 0) {
              await api.setPlannedPriority(it.id, prio);
            } else if (contextMenu.discoverItem && prio) {
              const d = contextMenu.discoverItem;
              await api.trackDiscoverTitle({
                tmdbId: d.tmdb_id,
                mediaType: d.media_type,
                title: d.title,
                year: d.year,
                overview: d.overview,
                wantToWatch: true,
                status: "planned",
                plannedPriority: prio,
              });
            }
            await refreshAllLists();
          }}
          onSetTier={async (it, tier) => {
            if (it.id > 0) {
              const outcome = await api.setMediaTier(it.id, tier);
              await refreshAllLists();
              if (outcome.can_undo && tier) {
                const count = outcome.added_episodes.length;
                showAppToast({
                  message: `Rated ${
                    TIER_CONFIG[tier].label
                  } - Marked Completed, ${count} ${
                    count === 1 ? "episode" : "episodes"
                  } ticked`,
                  actionLabel: "Undo",
                  durationMs: 8000,
                  onAction: async () => {
                    try {
                      await api.undoManualCompletion(it.id);
                      await refreshAllLists();
                    } catch {
                      // Toast is gone; the next refresh shows the actual state.
                    }
                  },
                });
              }
              return;
            } else if (contextMenu.discoverItem && tier) {
              const d = contextMenu.discoverItem;
              await api.trackDiscoverTitle({
                tmdbId: d.tmdb_id,
                mediaType: d.media_type,
                title: d.title,
                year: d.year,
                overview: d.overview,
                status: "completed",
                tier,
              });
            }
            await refreshAllLists();
          }}
          onToggleFavorite={async (it) => {
            if (it.id > 0) {
              await api.toggleFavorite(it.id);
              await refreshAllLists();
            }
          }}
          onClearTracking={async (it) => {
            if (it.id > 0) {
              await api.clearMediaTracking(it.id);
              await refreshAllLists();
              showAppToast("Tracking cleared");
            }
          }}
          onLogEntry={async (it) => {
            let targetId = it.id;
            if (targetId <= 0 && contextMenu.discoverItem) {
              const d = contextMenu.discoverItem;
              targetId = await api.trackDiscoverTitle({
                tmdbId: d.tmdb_id,
                mediaType: d.media_type,
                title: d.title,
                year: d.year,
                overview: d.overview,
              });
              await refreshAllLists();
            }
            setLogTarget({
              mediaItemId: targetId,
              mediaType: it.media_type === "tv" ? "tv" : "movie",
              title: it.title,
              year: it.year,
              posterLocalPath: it.poster_local_path,
              currentStatus: it.track_status,
              currentTier: it.tier,
            });
          }}
          onAddToList={(it) => {
            if (it.id > 0) {
              setAddToListTarget({
                items: [{ media_item_id: it.id, title: it.title }],
                titleLabel: it.title,
              });
            } else if (contextMenu.discoverItem) {
              const d = contextMenu.discoverItem;
              setAddToListTarget({
                items: [
                  {
                    tmdb_id: d.tmdb_id,
                    media_type: d.media_type,
                    title: d.title,
                    year: d.year,
                    overview: d.overview,
                  },
                ],
                titleLabel: d.title,
              });
            }
          }}
          onRemoveFromList={
            tab === "lists" && selectedListId !== null
              ? async (it) => {
                  await api.removeItemsFromList(selectedListId, [it.id]);
                  await Promise.all([
                    queryClient.invalidateQueries({
                      queryKey: ["custom-list-detail", selectedListId],
                    }),
                    queryClient.invalidateQueries({ queryKey: ["custom-lists"] }),
                    queryClient.invalidateQueries({ queryKey: ["lists-for-media"] }),
                  ]);
                }
              : undefined
          }
          onOpenDetail={
            contextMenu.discoverItem
              ? () => {
                  const d = contextMenu.discoverItem!;
                  openDiscoverDetail({
                    tmdbId: d.tmdb_id,
                    mediaType: d.media_type,
                    title: d.title,
                    year: d.year,
                    overview: d.overview,
                    posterSrc: d.poster_url,
                    director: d.director,
                    genres: d.genres,
                    runtime: d.runtime,
                    inLibraryId: d.in_library_id,
                  });
                }
              : undefined
          }
          onOpenDirector={(dir) => openDirectorPage(dir)}
          inWishlist={contextMenu.discoverItem?.in_wishlist}
          onToggleWishlist={
            contextMenu.discoverItem && !contextMenu.discoverItem.on_disk
              ? async () => {
                  const d = contextMenu.discoverItem!;
                  if (d.in_wishlist) {
                    await api.removeWantToDownload(d.tmdb_id, d.media_type);
                  } else {
                    await api.addWantToDownload({
                      tmdbId: d.tmdb_id,
                      mediaType: d.media_type,
                      title: d.title,
                      year: d.year,
                      overview: d.overview,
                    });
                  }
                  await queryClient.invalidateQueries({ queryKey: ["want-to-download"] });
                  await queryClient.invalidateQueries({ queryKey: ["tmdb-discover"] });
                  await queryClient.invalidateQueries({ queryKey: ["tmdb-person"] });
                }
              : undefined
          }
          showMoodFilter={Boolean(settings?.show_mood_filter)}
          onSetMood={async (it, nextMood) => {
            await api.setMood(it.id, nextMood);
            await refreshAllLists();
          }}
          onOpenExplorer={(path) => api.openInExplorer(path)}
          onApplyFolderPoster={async (it) => {
            const count = await api.applyFolderPosters([it.id]);
            showNotice({
              stage: "done",
              message:
                count > 0
                  ? `Folder icon updated for ${it.title}`
                  : `Skipped ${it.title} (no dedicated folder)`,
              current: 1,
              total: 1,
              dismissMs: POSTER_NOTICE_MS,
            });
          }}
          onResetFolderPoster={async (it) => {
            await api.resetFolderPosters([it.id]);
            showNotice({
              stage: "done",
              message: `Reset folder icon for ${it.title}`,
              current: 1,
              total: 1,
              dismissMs: POSTER_NOTICE_MS,
            });
          }}
          onToggleSelect={toggleSelectId}
          onRemoveFromLibrary={(it) => handleRemoveFromLibrary([it.id])}
          onDeleteFromDisk={(it) =>
            void openDiskDeleteConfirm([{ id: it.id, title: it.title }])
          }
        />
      )}
    </>
  );
}
