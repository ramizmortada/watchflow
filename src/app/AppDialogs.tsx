import {
  Suspense,
  type Dispatch,
  type LazyExoticComponent,
  type SetStateAction,
} from "react";
import type { QueryClient } from "@tanstack/react-query";
import type { Update } from "@tauri-apps/plugin-updater";
import { Download, Loader2 } from "lucide-react";
import { AddExternalTorrentDialog } from "@/components/AddExternalTorrentDialog";
import { AddProfileDialog } from "@/components/AddProfileDialog";
import { AddTitleFolderDialog } from "@/components/AddTitleFolderDialog";
import { AddToListDialog } from "@/components/AddToListDialog";
import { ChangePosterDialog } from "@/components/ChangePosterDialog";
import { DeleteConfirmDialog } from "@/components/DeleteConfirmDialog";
import { FixMatchDialog } from "@/components/FixMatchDialog";
import { OnboardingDialog } from "@/components/OnboardingDialog";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import type { EntryComposerTarget } from "@/components/EntryComposerDialog";
import type {
  AppSettings,
  DiscoverDetailTarget,
  ListMediaInput,
  MediaItem,
  ProfileInfo,
  ScanResult,
  WatchedFolder,
} from "@/types";
import type { MediaTypeFilter, NavTab } from "./appHelpers";

type EntryComposerDialogComponent = LazyExoticComponent<
  (typeof import("@/components/EntryComposerDialog"))["EntryComposerDialog"]
>;

interface AppDialogsProps {
  fixMatchItem: MediaItem | null;
  setFixMatchItem: Dispatch<SetStateAction<MediaItem | null>>;
  refreshAllLists: () => Promise<void>;
  addFolderOpen: boolean;
  setAddFolderOpen: Dispatch<SetStateAction<boolean>>;
  tab: NavTab;
  libraryMediaTypeFilter: MediaTypeFilter;
  mediaTypeFilter: MediaTypeFilter;
  openDetail: (id: number, logId?: number) => void;
  externalTorrentSource: string | null;
  setExternalTorrentSource: Dispatch<SetStateAction<string | null>>;
  setExternalTorrentQueue: Dispatch<SetStateAction<string[]>>;
  queryClient: QueryClient;
  switchTab: (nextTab: NavTab, nextStatus?: string, nextMood?: string) => void;
  logTarget: EntryComposerTarget | null;
  globalLogOpen: boolean;
  setLogTarget: Dispatch<SetStateAction<EntryComposerTarget | null>>;
  setGlobalLogOpen: Dispatch<SetStateAction<boolean>>;
  changePosterItem: MediaItem | null;
  setChangePosterItem: Dispatch<SetStateAction<MediaItem | null>>;
  EntryComposerDialog: EntryComposerDialogComponent;
  addProfileOpen: boolean;
  setAddProfileOpen: Dispatch<SetStateAction<boolean>>;
  activeProfile: ProfileInfo | null;
  handleCreateProfile: (name: string, copyCurrent: boolean) => Promise<void>;
  onboardingOpen: boolean;
  setOnboardingOpen: Dispatch<SetStateAction<boolean>>;
  settings: AppSettings | undefined;
  folders: WatchedFolder[];
  handleScan: (
    mediaType?: "movie" | "tv",
    options?: { silent?: boolean },
  ) => Promise<ScanResult | null>;
  markOnboardingCompleted: (profileId: string) => void;
  switchingProfile: boolean;
}

interface AddToListPromptProps {
  addToListTarget: {
    items: ListMediaInput[];
    titleLabel?: string;
  } | null;
  setAddToListTarget: Dispatch<
    SetStateAction<{ items: ListMediaInput[]; titleLabel?: string } | null>
  >;
  setSelectedId: Dispatch<SetStateAction<number | null>>;
  setDiscoverDetailTarget: Dispatch<SetStateAction<DiscoverDetailTarget | null>>;
  setDirectorTarget: Dispatch<SetStateAction<string | null>>;
  setSelectedListId: Dispatch<SetStateAction<number | null>>;
  switchTab: (nextTab: NavTab, nextStatus?: string, nextMood?: string) => void;
}

interface UpdateAvailableDialogProps {
  availableUpdate: Update | null;
  updateDialogOpen: boolean;
  setUpdateDialogOpen: Dispatch<SetStateAction<boolean>>;
  installingUpdate: boolean;
  setInstallingUpdate: Dispatch<SetStateAction<boolean>>;
  updateError: string | null;
  setUpdateError: Dispatch<SetStateAction<string | null>>;
}

interface DeleteDiskDialogProps {
  diskDeleteTarget: {
    ids: number[];
    title: string;
    description: string;
    fileNames: string[];
  } | null;
  setDiskDeleteTarget: Dispatch<
    SetStateAction<{
      ids: number[];
      title: string;
      description: string;
      fileNames: string[];
    } | null>
  >;
  bulkBusy: boolean;
  handleDeleteFromDisk: (ids: number[]) => Promise<void>;
}

export function AppDialogs({
  fixMatchItem,
  setFixMatchItem,
  refreshAllLists,
  addFolderOpen,
  setAddFolderOpen,
  tab,
  libraryMediaTypeFilter,
  mediaTypeFilter,
  openDetail,
  externalTorrentSource,
  setExternalTorrentSource,
  setExternalTorrentQueue,
  queryClient,
  switchTab,
  logTarget,
  globalLogOpen,
  setLogTarget,
  setGlobalLogOpen,
  changePosterItem,
  setChangePosterItem,
  EntryComposerDialog,
  addProfileOpen,
  setAddProfileOpen,
  activeProfile,
  handleCreateProfile,
  onboardingOpen,
  setOnboardingOpen,
  settings,
  folders,
  handleScan,
  markOnboardingCompleted,
  switchingProfile,
}: AppDialogsProps) {
  return (
    <>
      {/* Fix Match Modal (opened from Context Menu) */}
      {fixMatchItem && (
        <FixMatchDialog
          open={true}
          onOpenChange={(open) => {
            if (!open) setFixMatchItem(null);
          }}
          mediaId={fixMatchItem.id}
          initialTitle={fixMatchItem.title}
          initialType={fixMatchItem.media_type}
          initialYear={fixMatchItem.year}
          onMatched={refreshAllLists}
        />
      )}

      {/* Import Specific Folder as Movie / Show */}
      <AddTitleFolderDialog
        open={addFolderOpen}
        onOpenChange={setAddFolderOpen}
        defaultType={
          (tab === "library" ? libraryMediaTypeFilter : mediaTypeFilter) === "tv"
            ? "tv"
            : "movie"
        }
        onImported={async (newId) => {
          await refreshAllLists();
          openDetail(newId);
        }}
      />

      {/* Add External Magnet Link or .torrent File */}
      <AddExternalTorrentDialog
        source={externalTorrentSource}
        onClose={() => {
          setExternalTorrentSource(null);
          setExternalTorrentQueue((prev) => {
            if (prev.length === 0) return prev;
            const [next, ...rest] = prev;
            setExternalTorrentSource(next);
            return rest;
          });
        }}
        onAdded={async (mode) => {
          await queryClient.invalidateQueries({ queryKey: ["qbt-torrents"] });
          if (mode === "download" || mode === "stream") {
            switchTab("downloads");
          }
        }}
      />

      {/* Change Poster Modal (opened from Context Menu) */}
      <Suspense fallback={null}>
        <EntryComposerDialog
          open={logTarget !== null || globalLogOpen}
          onOpenChange={(o) => {
            if (!o) {
              setLogTarget(null);
              setGlobalLogOpen(false);
            }
          }}
          target={logTarget}
          onSaved={() => refreshAllLists()}
        />
      </Suspense>

      {changePosterItem && (
        <ChangePosterDialog
          item={changePosterItem}
          open={true}
          onOpenChange={(open) => {
            if (!open) setChangePosterItem(null);
          }}
          onUpdated={async () => {
            await refreshAllLists();
            await queryClient.invalidateQueries({
              queryKey: ["media-detail", changePosterItem.id],
            });
          }}
        />
      )}

      <AddProfileDialog
        open={addProfileOpen}
        onOpenChange={setAddProfileOpen}
        activeProfileName={activeProfile?.name}
        onCreate={handleCreateProfile}
      />

      <OnboardingDialog
        open={onboardingOpen}
        onOpenChange={setOnboardingOpen}
        activeProfile={activeProfile}
        settings={settings ?? null}
        folders={folders}
        onStartScan={handleScan}
        onMarkCompleted={markOnboardingCompleted}
      />

      {switchingProfile && (
        <div className="pointer-events-none fixed inset-0 z-[100] flex items-center justify-center bg-black/40 backdrop-blur-[2px] animate-in fade-in duration-150">
          <div className="flex items-center gap-2 rounded-full border border-white/15 bg-[hsl(var(--card))] px-4 py-2 text-xs font-medium text-[hsl(var(--foreground))] shadow-lg">
            <Loader2 className="h-3.5 w-3.5 animate-spin text-emerald-400" />
            Switching profile...
          </div>
        </div>
      )}
    </>
  );
}

export function AddToListPrompt({
  addToListTarget, setAddToListTarget, setSelectedId, setDiscoverDetailTarget, setDirectorTarget, setSelectedListId, switchTab,
}: AddToListPromptProps) {
  return (
    <AddToListDialog
      open={Boolean(addToListTarget)}
      onOpenChange={(o) => !o && setAddToListTarget(null)}
      items={addToListTarget?.items ?? []}
      titleLabel={addToListTarget?.titleLabel}
      onOpenList={(listId) => {
        setSelectedId(null);
        setDiscoverDetailTarget(null);
        setDirectorTarget(null);
        setSelectedListId(listId);
        switchTab("lists");
      }}
    />
  );
}

export function UpdateAvailableDialog({
  availableUpdate,
  updateDialogOpen,
  setUpdateDialogOpen,
  installingUpdate,
  setInstallingUpdate,
  updateError,
  setUpdateError,
}: UpdateAvailableDialogProps) {
  return (
    <>
      {availableUpdate && (
        <Dialog open={updateDialogOpen} onOpenChange={setUpdateDialogOpen}>
          <DialogContent onClose={() => setUpdateDialogOpen(false)}>
            <DialogHeader>
              <DialogTitle>Update Available (v{availableUpdate.version})</DialogTitle>
              <DialogDescription>
                A new version of Watchflow is ready to download and install.
              </DialogDescription>
            </DialogHeader>
            {availableUpdate.body && (
              <div className="mb-4 max-h-40 overflow-y-auto rounded-lg border border-[hsl(var(--border))] bg-[hsl(var(--background))] p-3 text-xs text-[hsl(var(--muted-foreground))] whitespace-pre-wrap">
                {availableUpdate.body}
              </div>
            )}
            {updateError && (
              <p className="mb-4 text-xs text-red-400">{updateError}</p>
            )}
            <div className="flex items-center justify-end gap-2">
              <Button
                variant="outline"
                disabled={installingUpdate}
                onClick={() => setUpdateDialogOpen(false)}
              >
                Later
              </Button>
              <Button
                disabled={installingUpdate}
                onClick={async () => {
                  setInstallingUpdate(true);
                  setUpdateError(null);
                  try {
                    const { installAppUpdate } = await import("@/lib/api");
                    await installAppUpdate(availableUpdate);
                  } catch (err) {
                    setUpdateError(`Update failed: ${String(err)}`);
                    setInstallingUpdate(false);
                  }
                }}
              >
                {installingUpdate ? (
                  <Loader2 className="h-4 w-4 animate-spin" />
                ) : (
                  <Download className="h-4 w-4" />
                )}
                {installingUpdate ? "Installing..." : "Update Now"}
              </Button>
            </div>
          </DialogContent>
        </Dialog>
      )}
    </>
  );
}

export function DeleteDiskDialog({
  diskDeleteTarget,
  setDiskDeleteTarget,
  bulkBusy,
  handleDeleteFromDisk,
}: DeleteDiskDialogProps) {
  return (
    <DeleteConfirmDialog
      open={Boolean(diskDeleteTarget)}
      busy={bulkBusy}
      title={diskDeleteTarget?.title ?? ""}
      description={diskDeleteTarget?.description ?? ""}
      deleteFilesLabel="Delete from Disk"
      deleteFilesDetail={diskDeleteTarget?.fileNames}
      onOpenChange={(open) => {
        if (!open && !bulkBusy) setDiskDeleteTarget(null);
      }}
      onDeleteFiles={() => {
        if (diskDeleteTarget) {
          void handleDeleteFromDisk(diskDeleteTarget.ids);
        }
      }}
    />
  );
}
