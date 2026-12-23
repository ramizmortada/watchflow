import type { QueryClient } from "@tanstack/react-query";
import { api } from "@/lib/api";
import { formatBytes } from "@/lib/utils";
import { DeleteConfirmDialog } from "@/components/DeleteConfirmDialog";
import { FixMatchDialog } from "@/components/FixMatchDialog";
import { ChangePosterDialog } from "@/components/ChangePosterDialog";
import { AddDownloadDialog } from "@/components/AddDownloadDialog";
import type { Dispatch, SetStateAction } from "react";
import { showAppToast, type ToastContent } from "@/components/ui/toast";
import type { ActiveStreamSession } from "@/lib/useStreamSession";
import type {
  MediaItem,
  TorrentItem,
  TorrentMetadataPreview,
  UnifiedTorrentOption,
  WatchedFolder,
} from "@/types";
import { getOptionDisplayName, providerLabel } from "./helpers";

export interface DetailDialogsProps {
  addError: string | null;
  changePosterOpen: boolean;
  clearStream: () => void;
  deleteLibraryOpen: boolean;
  deleteTorrentTarget: TorrentItem | null;
  deletingLibrary: boolean;
  deletingTorrent: boolean;
  diskDeleteNames: string[];
  fixMatchOpen: boolean;
  folders: WatchedFolder[];
  handleAddTorrent: (paused: boolean) => void;
  handleBrowseFolder: () => void;
  item: MediaItem | null;
  matchingTorrents: TorrentItem[];
  onBack: () => void;
  optionPreview: TorrentMetadataPreview | null;
  optionPreviewLoading: boolean;
  queryClient: QueryClient;
  refresh: () => Promise<void>;
  savePath: string;
  selectedFileIndices: number[] | null;
  selectedOption: UnifiedTorrentOption | null;
  setChangePosterOpen: Dispatch<SetStateAction<boolean>>;
  setDeleteLibraryOpen: Dispatch<SetStateAction<boolean>>;
  setDeleteTorrentTarget: Dispatch<SetStateAction<TorrentItem | null>>;
  setDeletingLibrary: Dispatch<SetStateAction<boolean>>;
  setDeletingTorrent: Dispatch<SetStateAction<boolean>>;
  setFixMatchOpen: Dispatch<SetStateAction<boolean>>;
  setSavePath: Dispatch<SetStateAction<string>>;
  setSelectedFileIndices: Dispatch<SetStateAction<number[] | null>>;
  setSelectedOption: Dispatch<SetStateAction<UnifiedTorrentOption | null>>;
  showToast: (input: ToastContent) => void;
  streamSession: ActiveStreamSession | null;
  title: string;
}

export function DetailDialogs({
  addError,
  changePosterOpen,
  clearStream,
  deleteLibraryOpen,
  deleteTorrentTarget,
  deletingLibrary,
  deletingTorrent,
  diskDeleteNames,
  fixMatchOpen,
  folders,
  handleAddTorrent,
  handleBrowseFolder,
  item,
  matchingTorrents,
  onBack,
  optionPreview,
  optionPreviewLoading,
  queryClient,
  refresh,
  savePath,
  selectedFileIndices,
  selectedOption,
  setChangePosterOpen,
  setDeleteLibraryOpen,
  setDeleteTorrentTarget,
  setDeletingLibrary,
  setDeletingTorrent,
  setFixMatchOpen,
  setSavePath,
  setSelectedFileIndices,
  setSelectedOption,
  showToast,
  streamSession,
  title,
}: DetailDialogsProps) {
  return (
    <>
      {item && (
        <>
          <FixMatchDialog
            open={fixMatchOpen}
            onOpenChange={setFixMatchOpen}
            mediaId={item.id}
            initialTitle={item.title}
            initialType={item.media_type}
            initialYear={item.year}
            onMatched={refresh}
          />
          <ChangePosterDialog
            item={item}
            open={changePosterOpen}
            onOpenChange={setChangePosterOpen}
            onUpdated={refresh}
          />
        </>
      )}

      <DeleteConfirmDialog
        open={Boolean(deleteTorrentTarget)}
        busy={deletingTorrent}
        title="Remove Download"
        description={`Choose what to remove for ${deleteTorrentTarget?.name ?? "this download"}.`}
        keepFilesLabel="Remove from Downloads Only (Keep Files)"
        deleteFilesLabel="Delete Torrent & Files from Disk"
        onOpenChange={(o) => !o && setDeleteTorrentTarget(null)}
        onKeepFiles={async () => {
          if (!deleteTorrentTarget) return;
          setDeletingTorrent(true);
          try {
            await api.qbtDeleteTorrents([deleteTorrentTarget.hash], false);
            if (streamSession?.session.hash === deleteTorrentTarget.hash.toLowerCase()) {
              clearStream();
            }
            setDeleteTorrentTarget(null);
            queryClient.invalidateQueries({ queryKey: ["qbt-torrents"] });
            showToast("Removed from Downloads (files kept)");
          } catch (err) {
            showToast(err instanceof Error ? err.message : String(err));
          } finally {
            setDeletingTorrent(false);
          }
        }}
        onDeleteFiles={async () => {
          if (!deleteTorrentTarget) return;
          setDeletingTorrent(true);
          try {
            await api.qbtDeleteTorrents([deleteTorrentTarget.hash], true);
            if (streamSession?.session.hash === deleteTorrentTarget.hash.toLowerCase()) {
              clearStream();
            }
            setDeleteTorrentTarget(null);
            queryClient.invalidateQueries({ queryKey: ["qbt-torrents"] });
            showToast("Deleted torrent and downloaded files");
          } catch (err) {
            showToast(err instanceof Error ? err.message : String(err));
          } finally {
            setDeletingTorrent(false);
          }
        }}
      />

      <DeleteConfirmDialog
        open={deleteLibraryOpen}
        busy={deletingLibrary}
        title={`What should happen to "${title}"?`}
        untrackLabel="Clear Tracking"
        untrackDescription="Reset status, rating, progress and other tracking. The title and files stay in your library."
        deleteFilesLabel={
          diskDeleteNames.length > 0 ? "Delete from Disk" : undefined
        }
        deleteFilesDescription={
          diskDeleteNames.length > 0
            ? `Permanently delete the ${diskDeleteNames.length} ${
                diskDeleteNames.length === 1 ? "item" : "items"
              } below. Tracking is not changed.`
            : undefined
        }
        deleteFilesDetail={diskDeleteNames}
        onOpenChange={setDeleteLibraryOpen}
        onUntrack={async () => {
          if (!item) return;
          setDeletingLibrary(true);
          try {
            await api.clearMediaTracking(item.id);
            const stillExists = await api
              .getMediaDetail(item.id)
              .then(() => true)
              .catch(() => false);
            setDeleteLibraryOpen(false);
            showAppToast("Tracking cleared");
            if (!stillExists) {
              await queryClient.invalidateQueries({ queryKey: ["media-list"] });
              await queryClient.invalidateQueries({ queryKey: ["filter-options"] });
              onBack();
            } else {
              await refresh();
            }
          } catch (err) {
            showToast(err instanceof Error ? err.message : String(err));
          } finally {
            setDeletingLibrary(false);
          }
        }}
        onDeleteFiles={
          diskDeleteNames.length > 0
            ? async () => {
                if (!item) return;
                setDeletingLibrary(true);
                try {
                  if (matchingTorrents.length > 0) {
                    await api.qbtDeleteTorrents(
                      matchingTorrents.map((t) => t.hash),
                      true,
                    );
                  }
                  const result = await api.deleteMediaFromDisk([item.id]);
                  await queryClient.invalidateQueries({ queryKey: ["media-list"] });
                  await queryClient.invalidateQueries({ queryKey: ["filter-options"] });
                  await queryClient.invalidateQueries({ queryKey: ["qbt-torrents"] });
                  await queryClient.invalidateQueries({
                    queryKey: ["media-detail", item.id],
                  });
                  await queryClient.invalidateQueries({ queryKey: ["diary"] });
                  await queryClient.invalidateQueries({ queryKey: ["entries"] });
                  await queryClient.invalidateQueries({ queryKey: ["unified-diary"] });
                  await queryClient.invalidateQueries({ queryKey: ["all-entries"] });
                  setDeleteLibraryOpen(false);
                  if (result.failed.length > 0) {
                    showAppToast({
                      message: `Deleted files from disk, but ${result.failed.length} file(s) could not be deleted: ${result.failed[0]}`,
                      variant: "error",
                      durationMs: 8000,
                    });
                  } else {
                    showAppToast(
                      `Deleted ${result.deleted_files} file${
                        result.deleted_files === 1 ? "" : "s"
                      } from disk`,
                    );
                  }
                  // Delete from Disk is files-only: the title and its tracking
                  // stay unless it had nothing else on it.
                  const stillExists = await api
                    .getMediaDetail(item.id)
                    .then(() => true)
                    .catch(() => false);
                  if (!stillExists) {
                    await queryClient.invalidateQueries({ queryKey: ["media-list"] });
                    onBack();
                  } else {
                    await refresh();
                  }
                } catch (err) {
                  showToast(err instanceof Error ? err.message : String(err));
                } finally {
                  setDeletingLibrary(false);
                }
              }
            : undefined
        }
      />

      <AddDownloadDialog
        open={Boolean(selectedOption)}
        onClose={() => setSelectedOption(null)}
        title={
          selectedOption
            ? getOptionDisplayName(selectedOption, optionPreview?.name)
            : ""
        }
        metaLine={
          selectedOption
            ? [
                providerLabel(selectedOption.source),
                selectedOption.quality,
                selectedOption.torrent_type,
                optionPreview?.total_size
                  ? formatBytes(optionPreview.total_size)
                  : selectedOption.size,
                `${selectedOption.seeds} seeds`,
              ]
                .filter(Boolean)
                .join(" · ")
            : null
        }
        preview={optionPreview}
        previewLoading={optionPreviewLoading}
        isMagnet={!selectedOption?.torrent_url}
        selectedFileIndices={selectedFileIndices}
        onSelectedFileIndicesChange={setSelectedFileIndices}
        folders={folders}
        savePath={savePath}
        onSavePathChange={setSavePath}
        onBrowseFolder={handleBrowseFolder}
        error={addError}
        onStartDownload={() => handleAddTorrent(false)}
        onAddPaused={() => handleAddTorrent(true)}
      />
    </>
  );
}
