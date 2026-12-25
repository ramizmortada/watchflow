import { useQueryClient } from "@tanstack/react-query";
import { formatBytes } from "@/lib/utils";
import { DeleteConfirmDialog } from "@/components/DeleteConfirmDialog";
import { FixMatchDialog } from "@/components/FixMatchDialog";
import { ChangePosterDialog } from "@/components/ChangePosterDialog";
import { AddDownloadDialog } from "@/components/AddDownloadDialog";
import { useEffect, useState, type Dispatch, type SetStateAction } from "react";
import type {
  MediaItem,
  TorrentItem,
  TorrentMetadataPreview,
  UnifiedTorrentOption,
  WatchedFolder,
} from "@/types";
import { isCustomTitle } from "@/lib/titleMetadata";
import { getOptionDisplayName, providerLabel } from "./helpers";
import {
  fixMatchAppliedKeys,
  invalidateKeys,
  type DetailDialogsLifecycle,
} from "./titleLifecycle";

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
  /** Opens another library title (Fix Match may merge into an existing row). */
  onOpenMedia: (mediaId: number) => void;
  /** Enters inline Edit Details on the open title (after converting to custom). */
  onStartEditing: () => void;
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
  onOpenMedia,
  onStartEditing,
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
  const queryClient = useQueryClient();
  // Backend only deletes rows with no media_files as custom titles.
  const customTitle = isCustomTitle(item) && (item?.file_count ?? 0) === 0;
  const canDeleteFiles = customTitle || diskDeleteNames.length > 0;
  const [deleteEntries, setDeleteEntries] = useState(false);

  // Fresh dialog each time it opens / switches title: default to keeping entries.
  useEffect(() => {
    setDeleteEntries(false);
  }, [deleteLibraryOpen, item?.id]);

  async function refreshAfterCreditsChange() {
    await lifecycle.refresh();
    if (!item) return;
    await Promise.all([
      queryClient.invalidateQueries({ queryKey: ["media-detail", item.id] }),
      queryClient.invalidateQueries({ queryKey: ["person"] }),
      queryClient.invalidateQueries({ queryKey: ["local-people-search"] }),
      queryClient.invalidateQueries({ queryKey: ["director-avatars"] }),
      queryClient.invalidateQueries({ queryKey: ["diary"] }),
      queryClient.invalidateQueries({ queryKey: ["entries"] }),
      queryClient.invalidateQueries({ queryKey: ["unified-diary"] }),
      queryClient.invalidateQueries({ queryKey: ["all-entries"] }),
    ]);
  }

  async function handleMatched(finalMediaId: number) {
    if (!item) return;
    await invalidateKeys(
      queryClient,
      fixMatchAppliedKeys(item.id, finalMediaId),
    );
    // The chosen match may already exist in the library; the backend folds
    // this title into that row, so follow it to the surviving id.
    if (finalMediaId !== item.id) onOpenMedia(finalMediaId);
  }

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
            isManual={item.metadata_source === "manual"}
            isCustomTitle={isCustomTitle(item)}
            letterboxdUrl={item.letterboxd_url ?? null}
            watchUrl={item.watch_url ?? null}
            onMatched={handleMatched}
            onConverted={async () => {
              // Wait for the refreshed title (now a custom title) so the
              // inline editor can open on it immediately.
              await queryClient.refetchQueries({
                queryKey: ["media-detail", item.id],
              });
              onStartEditing();
              await refreshAfterCreditsChange();
            }}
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
        removeLibraryLabel="Remove from Library"
        removeLibraryDescription="Remove the title from your library and clear its tracking. Files stay on disk."
        toggleLabel="Also delete all related entries"
        toggleDescription="Permanently delete every diary entry logged for this title. Off keeps them as standalone entries."
        toggleChecked={deleteEntries}
        onToggleChange={setDeleteEntries}
        deleteFilesLabel={
          canDeleteFiles
            ? customTitle
              ? "Delete Custom Movie"
              : "Delete from Disk"
            : undefined
        }
        deleteFilesDescription={
          canDeleteFiles
            ? customTitle
              ? "Permanently delete this custom movie, its credits and tracking data."
              : `Permanently delete the ${diskDeleteNames.length} ${
                  diskDeleteNames.length === 1 ? "item" : "items"
                } below. Tracking is not changed.`
            : undefined
        }
        deleteFilesDetail={customTitle ? undefined : diskDeleteNames}
        onOpenChange={setDeleteLibraryOpen}
        onRemoveLibrary={async () => {
          if (!item) return;
          setDeletingLibrary(true);
          try {
            await lifecycle.removeFromLibrary(
              item.id,
              deleteEntries,
              () => setDeleteLibraryOpen(false),
            );
          } finally {
            setDeletingLibrary(false);
          }
        }}
        onDeleteFiles={
          canDeleteFiles
            ? async () => {
                if (!item) return;
                setDeletingLibrary(true);
                try {
                  if (customTitle) {
                    await lifecycle.deleteCustomTitle(item.id, () =>
                      setDeleteLibraryOpen(false),
                    );
                  } else {
                    await lifecycle.deleteFromDisk(
                      item.id,
                      matchingTorrents,
                      () => setDeleteLibraryOpen(false),
                    );
                  }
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
