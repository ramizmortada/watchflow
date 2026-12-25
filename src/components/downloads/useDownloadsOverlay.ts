import { useEffect, useState } from "react";
import type { Dispatch, SetStateAction } from "react";
import type { QueryClient } from "@tanstack/react-query";

import { api } from "@/lib/api";
import type { ActiveStreamSession } from "@/lib/useStreamSession";
import type { TorrentItem } from "@/types";
import type { ToastContent } from "@/components/ui/toast";
import {
  activeDeleteTargets,
  allVisibleSelected,
  locationMovedMessage,
  nextVisibleSelection,
  relocateIntent,
  removeIntent,
  removedDownloadsMessage,
  selectAllDeleteFlags,
  selectedTorrents,
  selectionEscapeClears,
  selectionOverlayOpen,
  shouldClearSelectionOnPointerDown,
  toggleSelectedHash,
  updateDeleteFlags,
  updateLocationInput,
  updateLocationMoveFiles,
  type DeleteFlags,
  type DeleteIntent,
  type LocationIntent,
} from "./downloadsOverlay";

/**
 * Owns Downloads selection and the delete/relocate overlay intents.
 * Opening an intent sets targets, flags, open state and suppression together;
 * the Set Location API commit lives here rather than inside the dialog.
 */

export interface UseDownloadsOverlayOptions {
  torrents: TorrentItem[];
  refetchTorrents: () => Promise<unknown>;
  queryClient: QueryClient;
  setActionError: (error: string | null) => void;
  setToast: Dispatch<SetStateAction<ToastContent | null>>;
  streamSession: ActiveStreamSession | null;
  clearStream: () => void;
  fixTargetOpen: boolean;
}

export function useDownloadsOverlay(options: UseDownloadsOverlayOptions) {
  const {
    torrents,
    refetchTorrents,
    queryClient,
    setActionError,
    setToast,
    streamSession,
    clearStream,
    fixTargetOpen,
  } = options;

  const [selectionMode, setSelectionMode] = useState(false);
  const [selectedHashes, setSelectedHashes] = useState<Set<string>>(new Set());
  const [deleteIntent, setDeleteIntent] = useState<DeleteIntent | null>(null);
  const [deleting, setDeleting] = useState(false);
  const [locationIntent, setLocationIntent] = useState<LocationIntent | null>(null);
  const [locationBusy, setLocationBusy] = useState(false);

  function clearSelection() {
    setSelectionMode(false);
    setSelectedHashes(new Set());
  }

  /** Clears selected hashes but keeps selection mode active. */
  function deselectAll() {
    setSelectedHashes(new Set());
  }

  /**
   * Keeps only selections present in the current page slice; leaves selection
   * mode when the page no longer contains any selected row.
   */
  function pruneSelection(keepHashes: Iterable<string>) {
    const keep = new Set(keepHashes);
    const next = new Set<string>();
    for (const hash of selectedHashes) {
      if (keep.has(hash)) next.add(hash);
    }
    if (next.size === selectedHashes.size) return;
    setSelectedHashes(next);
    if (next.size === 0) setSelectionMode(false);
  }

  function toggleSelectHash(hash: string) {
    setSelectedHashes((prev) => toggleSelectedHash(prev, hash));
    if (!selectionMode) setSelectionMode(true);
  }

  function selectAllVisible(visibleTorrents: TorrentItem[]) {
    setSelectedHashes((prev) => nextVisibleSelection(visibleTorrents, prev));
  }

  function requestRemove(targets: TorrentItem[], bulk: boolean) {
    const intent = removeIntent(targets, bulk);
    if (!intent) return;
    setDeleteIntent(intent);
  }

  function removeOne(item: TorrentItem) {
    requestRemove([item], false);
  }

  function removeSelected() {
    requestRemove(selectedTorrents(torrents, selectedHashes), true);
  }

  function requestLocation(targets: TorrentItem[]) {
    const intent = relocateIntent(targets);
    if (!intent) return;
    setLocationIntent(intent);
  }

  function relocateSelected() {
    requestLocation(selectedTorrents(torrents, selectedHashes));
  }

  const currentDeleteTargets = activeDeleteTargets(
    deleteIntent,
    torrents,
    selectedHashes,
  );
  const deleteDialogOpen = currentDeleteTargets.length > 0;
  const anyDeleteInLibrary = currentDeleteTargets.some(
    (torrent) => torrent.media_item_id !== null,
  );

  function setDeleteOption(patch: Partial<DeleteFlags>) {
    setDeleteIntent((prev) =>
      prev ? { ...prev, flags: updateDeleteFlags(prev.flags, patch) } : prev,
    );
  }

  function setRemoveFromQbt(checked: boolean) {
    setDeleteOption({ removeFromQbt: checked });
  }

  function setRemoveFromLibrary(checked: boolean) {
    setDeleteOption({ removeFromLibrary: checked });
  }

  function setDeleteFiles(checked: boolean) {
    setDeleteOption({ deleteFiles: checked });
  }

  function selectAllDeleteOptions() {
    setDeleteIntent((prev) =>
      prev
        ? {
            ...prev,
            flags: selectAllDeleteFlags(prev.flags, anyDeleteInLibrary),
          }
        : prev,
    );
  }

  function closeDeleteDialog() {
    if (deleting) return;
    setDeleteIntent(null);
  }

  async function handleConfirmDelete() {
    const intent = deleteIntent;
    const targets = currentDeleteTargets;
    if (!intent || targets.length === 0) return;
    if (!intent.flags.removeFromQbt && !intent.flags.removeFromLibrary) return;
    setDeleting(true);
    setActionError(null);
    try {
      if (intent.flags.removeFromLibrary) {
        const mediaIds = Array.from(
          new Set(
            targets
              .map((torrent) => torrent.media_item_id)
              .filter((id): id is number => id !== null && id !== undefined),
          ),
        );
        if (mediaIds.length > 0) {
          await api.removeMediaItems(mediaIds, false);
          queryClient.invalidateQueries({ queryKey: ["media-list"] });
          queryClient.invalidateQueries({ queryKey: ["filter-options"] });
        }
      }
      if (intent.flags.removeFromQbt) {
        const deletingHashes = targets.map((torrent) => torrent.hash.toLowerCase());
        await api.qbtDeleteTorrents(
          targets.map((torrent) => torrent.hash),
          intent.flags.deleteFiles,
        );
        if (streamSession && deletingHashes.includes(streamSession.session.hash)) {
          clearStream();
        }
      }
      const removedCount = targets.length;
      setDeleteIntent(null);
      if (intent.bulk) {
        clearSelection();
        setToast(removedDownloadsMessage(removedCount));
      }
      await refetchTorrents();
    } catch (err) {
      setActionError(String(err));
    } finally {
      setDeleting(false);
    }
  }

  const locationTargets = locationIntent?.targets ?? [];
  const locationInput = locationIntent?.input ?? "";
  const locationMoveFiles = locationIntent?.moveFiles ?? true;

  function setLocationInput(value: string) {
    setLocationIntent((prev) =>
      prev ? updateLocationInput(prev, value) : prev,
    );
  }

  function setLocationMoveFiles(checked: boolean) {
    setLocationIntent((prev) =>
      prev ? updateLocationMoveFiles(prev, checked) : prev,
    );
  }

  function closeLocationDialog() {
    if (locationBusy) return;
    setLocationIntent(null);
  }

  async function handleConfirmLocation() {
    const intent = locationIntent;
    if (!intent || intent.targets.length === 0) return;
    const destination = intent.input.trim();
    if (!destination) return;
    setLocationBusy(true);
    setActionError(null);
    try {
      for (const target of intent.targets) {
        await api.qbtSetLocation(target.hash, destination, intent.moveFiles);
      }
      const moved = intent.targets.length;
      setLocationIntent(null);
      setToast(locationMovedMessage(moved));
      setTimeout(() => {
        void refetchTorrents();
      }, 600);
    } catch (err) {
      setActionError(String(err));
    } finally {
      setLocationBusy(false);
    }
  }

  const overlayOpen = selectionOverlayOpen({
    deleteIntent,
    locationIntent,
    fixTargetOpen,
    streamOpen: !!streamSession,
  });

  // Clicking anywhere outside a marked download surface clears the selection
  // and exits select mode unless an overlay is suppressing it.
  useEffect(() => {
    if (!selectionMode) return;
    function handlePointerDown(e: PointerEvent) {
      const target = e.target as Element | null;
      if (
        !shouldClearSelectionOnPointerDown({
          selectionMode,
          overlayOpen,
          target,
        })
      ) {
        return;
      }
      clearSelection();
    }
    document.addEventListener("pointerdown", handlePointerDown, true);
    return () => document.removeEventListener("pointerdown", handlePointerDown, true);
  }, [selectionMode, overlayOpen]);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (
        e.key === "Escape" &&
        selectionEscapeClears({ selectionMode, deleteIntent })
      ) {
        clearSelection();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [selectionMode, deleteIntent]);

  const visibleAllSelected = (visibleTorrents: TorrentItem[]) =>
    allVisibleSelected(visibleTorrents, selectedHashes);

  return {
    selectionMode,
    setSelectionMode,
    selectedHashes,
    clearSelection,
    deselectAll,
    pruneSelection,
    toggleSelectHash,
    selectAllVisible,
    allVisibleSelected: visibleAllSelected,
    removeOne,
    removeTargets: requestRemove,
    removeSelected,
    relocateTargets: requestLocation,
    relocateSelected,
    deleteDialog: {
      activeDeleteTargets: currentDeleteTargets,
      anyDeleteInLibrary,
      deleteDialogOpen,
      deleting,
      removeFromQbt: deleteIntent?.flags.removeFromQbt ?? true,
      removeFromLibrary: deleteIntent?.flags.removeFromLibrary ?? false,
      deleteFiles: deleteIntent?.flags.deleteFiles ?? false,
      closeDeleteDialog,
      handleConfirmDelete,
      setRemoveFromQbt,
      setRemoveFromLibrary,
      setDeleteFiles,
      selectAllDeleteOptions,
    },
    locationDialog: {
      busy: locationBusy,
      input: locationInput,
      moveFiles: locationMoveFiles,
      targets: locationTargets,
      setInput: setLocationInput,
      setMoveFiles: setLocationMoveFiles,
      close: closeLocationDialog,
      confirm: handleConfirmLocation,
    },
  };
}
