import type { Dispatch, SetStateAction } from "react";
import type { QueryClient } from "@tanstack/react-query";
import { MediaContextMenu } from "@/components/MediaContextMenu";
import type { EntryComposerTarget } from "@/components/EntryComposerDialog";
import { showAppToast } from "@/components/ui/toast";
import { api } from "@/lib/api";
import type { QuickPlayContext } from "@/lib/playback";
import type {
  AppSettings,
  DiscoverDetailTarget,
  ListMediaInput,
  MediaItem,
} from "@/types";
import type { NavTab } from "./appHelpers";
import type { NoticeInput } from "./noticeChannel";
import { POSTER_NOTICE_MS } from "./noticeChannel";
import {
  createDiscoverTitleActions,
  discoverDetailTargetFromItem,
  mediaMenuModelFromRequest,
  titleActionTargetFromModel,
  type ContextMenuRequest,
} from "./discoverTitleActions";

interface AppContextMenuProps {
  contextMenu: ContextMenuRequest | null;
  allItems: MediaItem[];
  handleQuickPlay: (filePath: string, context?: QuickPlayContext) => void;
  setFixMatchItem: Dispatch<SetStateAction<MediaItem | null>>;
  setChangePosterItem: Dispatch<SetStateAction<MediaItem | null>>;
  /** Opens the title page and enters inline "Edit Details" mode. */
  onEditDetails: (item: MediaItem) => void;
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
  onDeleteCustomTitle: (item: { id: number; title: string }) => void;
  setContextMenu: Dispatch<SetStateAction<ContextMenuRequest | null>>;
}

export function AppContextMenu({
  contextMenu,
  allItems,
  handleQuickPlay,
  setFixMatchItem,
  setChangePosterItem,
  onEditDetails,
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
  onDeleteCustomTitle,
  setContextMenu,
}: AppContextMenuProps) {
  const model = contextMenu
    ? mediaMenuModelFromRequest(contextMenu, allItems)
    : null;
  const actions = createDiscoverTitleActions({
    api,
    refresh: refreshAllLists,
    showAppToast,
  });

  return (
    <>
      {contextMenu && model && (
        <MediaContextMenu
          x={contextMenu.x}
          y={contextMenu.y}
          target={model}
          selected={model.libraryId != null && selectedIds.has(model.libraryId)}
          onClose={() => setContextMenu(null)}
          onPlay={handleQuickPlay}
          onFixMatch={(it) => setFixMatchItem(it)}
          onEditDetails={(it) => onEditDetails(it)}
          onChangePoster={(it) => setChangePosterItem(it)}
          onRematchAuto={(it) => handleRematchItems([it.id])}
          onSetStatus={async (target, status) => {
            if (target.libraryId != null) {
              await api.setWatchStatus(target.libraryId, status);
              await refreshAllLists();
            }
          }}
          onSetTrackStatus={(target, status) =>
            actions.setTrackStatus(titleActionTargetFromModel(target), status)
          }
          onToggleWantToWatch={(target) =>
            actions.toggleWantToWatch(titleActionTargetFromModel(target))
          }
          onSetPlannedPriority={(target, prio) =>
            actions.setPlannedPriority(titleActionTargetFromModel(target), prio)
          }
          onSetTier={(target, tier) =>
            actions.setTier(titleActionTargetFromModel(target), tier)
          }
          onToggleFavorite={(target) =>
            actions.toggleFavorite(titleActionTargetFromModel(target))
          }
          onClearTracking={(target) =>
            actions.clearTracking(titleActionTargetFromModel(target))
          }
          onLogEntry={async (target) =>
            setLogTarget(
              await actions.logEntry(titleActionTargetFromModel(target)),
            )
          }
          onAddToList={(target) =>
            setAddToListTarget(
              actions.addToListTarget(titleActionTargetFromModel(target)),
            )
          }
          onRemoveFromList={
            tab === "lists" && selectedListId !== null
              ? async (target) => {
                  if (target.libraryId == null) return;
                  await api.removeItemsFromList(selectedListId, [target.libraryId]);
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
                  openDiscoverDetail(discoverDetailTargetFromItem(d));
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
                  await queryClient.invalidateQueries({ queryKey: ["person"] });
                }
              : undefined
          }
          showMoodFilter={Boolean(settings?.show_mood_filter)}
          onSetMood={async (target, nextMood) => {
            if (target.libraryId != null) {
              await api.setMood(target.libraryId, nextMood);
              await refreshAllLists();
            }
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
          onDeleteCustomTitle={(it) =>
            onDeleteCustomTitle({ id: it.id, title: it.title })
          }
        />
      )}
    </>
  );
}
