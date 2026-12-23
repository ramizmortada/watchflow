import { formatBytes } from "@/lib/utils";
import { DeleteConfirmDialog } from "@/components/DeleteConfirmDialog";
import { FixMatchDialog } from "@/components/FixMatchDialog";
import { ChangePosterDialog } from "@/components/ChangePosterDialog";
import { AddDownloadDialog } from "@/components/AddDownloadDialog";
import type { Dispatch, SetStateAction } from "react";
import type {
  MediaItem,
  TorrentItem,
  TorrentMetadataPreview,
  UnifiedTorrentOption,
  WatchedFolder,
} from "@/types";
import { getOptionDisplayName, providerLabel } from "./helpers";
import type { DetailDialogsLifecycle } from "./titleLifecycle";

export interface DetailDialogsProps {
  addError: string | null;
  changePosterOpen: boolean;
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
  lifecycle: DetailDialogsLifecycle;
  matchingTorrents: TorrentItem[];
  optionPreview: TorrentMetadataPreview | null;
  optionPreviewLoading: boolean;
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
  title: string;
}

export function DetailDialogs({
  addError,
  changePosterOpen,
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
  lifecycle,
  matchingTorrents,
  optionPreview,
  optionPreviewLoading,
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
  title,
}: DetailDialogsProps) {
  async function handleRemoveTorrent(deleteFiles: boolean) {
    if (!deleteTorrentTarget) return;
    setDeletingTorrent(true);
    try {
      await lifecycle.removeTorrent(deleteTorrentTarget, deleteFiles, () =>
        setDeleteTorrentTarget(null),
      );
    } finally {
      setDeletingTorrent(false);
    }
  }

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
            onMatched={lifecycle.refresh}
          />
          <ChangePosterDialog
            item={item}
            open={changePosterOpen}
            onOpenChange={setChangePosterOpen}
            onUpdated={lifecycle.refresh}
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
        onKeepFiles={() => handleRemoveTorrent(false)}
        onDeleteFiles={() => handleRemoveTorrent(true)}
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
            await lifecycle.clearTrackingFromDialog(item.id, () =>
              setDeleteLibraryOpen(false),
            );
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
                  await lifecycle.deleteFromDisk(
                    item.id,
                    matchingTorrents,
                    () => setDeleteLibraryOpen(false),
                  );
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
