import type { Dispatch, FormEvent, SetStateAction } from "react";
import { open as openDialog } from "@tauri-apps/plugin-dialog";
import {
  AppWindow,
  Film,
  FolderOpen,
  Gamepad2,
  Layers,
  Loader2,
  Pause,
  Play,
  Tv,
  Unlink,
} from "lucide-react";

import { api } from "@/lib/api";
import { cn } from "@/lib/utils";
import type { TmdbSearchCandidate, TorrentItem, WatchedFolder } from "@/types";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Select } from "@/components/ui/select";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import type { ToastContent } from "@/components/ui/toast";

export interface AddMagnetDialogProps {
  addingMagnet: boolean;
  folderForTorrentType: (t: "auto" | "movie" | "tv" | "game" | "program" | "other") => string;
  folders: WatchedFolder[];
  handleAddMagnetSubmit: (paused: boolean) => Promise<void>;
  handleBrowseMagnetPath: () => Promise<void>;
  isQbt: boolean;
  magnetInput: string;
  magnetOpen: boolean;
  magnetSavePath: string;
  magnetType: "auto" | "movie" | "tv" | "game" | "program" | "other";
  setMagnetInput: Dispatch<SetStateAction<string>>;
  setMagnetOpen: Dispatch<SetStateAction<boolean>>;
  setMagnetSavePath: Dispatch<SetStateAction<string>>;
  setMagnetType: Dispatch<SetStateAction<"auto" | "movie" | "tv" | "game" | "program" | "other">>;
}

export function AddMagnetDialog(props: AddMagnetDialogProps) {
  const {
    addingMagnet,
    folderForTorrentType,
    folders,
    handleAddMagnetSubmit,
    handleBrowseMagnetPath,
    isQbt,
    magnetInput,
    magnetOpen,
    magnetSavePath,
    magnetType,
    setMagnetInput,
    setMagnetOpen,
    setMagnetSavePath,
    setMagnetType,
  } = props;

  return (
    <>
      <Dialog
        open={magnetOpen}
        onOpenChange={(o) => !o && !addingMagnet && setMagnetOpen(false)}
      >
        <DialogContent
          className="max-w-lg p-6"
          onClose={() => !addingMagnet && setMagnetOpen(false)}
        >
          <DialogHeader className="mb-5">
            <DialogTitle>Add Magnet Link</DialogTitle>
            <DialogDescription>
              Paste a magnet URI, pick its type, and choose where to save it.
            </DialogDescription>
          </DialogHeader>

          <div className="space-y-5">
            <div className="space-y-2">
              <label className="block text-xs font-medium text-[hsl(var(--muted-foreground))]">
                Magnet URI
              </label>
              <Input
                value={magnetInput}
                onChange={(e) => setMagnetInput(e.target.value)}
                placeholder="magnet:?xt=urn:btih:..."
                className="font-mono text-xs"
                autoFocus
              />
            </div>

            <div className="space-y-2">
              <label className="block text-xs font-medium text-[hsl(var(--muted-foreground))]">
                Torrent Type
              </label>
              <Select
                value={magnetType}
                onChange={(e) => {
                  const nextType = e.target.value as "auto" | "movie" | "tv" | "game" | "program" | "other";
                  setMagnetType(nextType);
                  setMagnetSavePath(folderForTorrentType(nextType));
                }}
                icons={{
                  auto: <Layers className="h-3.5 w-3.5 text-[hsl(var(--muted-foreground))]" />,
                  movie: <Film className="h-3.5 w-3.5 text-amber-400" />,
                  tv: <Tv className="h-3.5 w-3.5 text-sky-400" />,
                  game: <Gamepad2 className="h-3.5 w-3.5 text-violet-400" />,
                  program: <AppWindow className="h-3.5 w-3.5 text-zinc-400" />,
                  other: <FolderOpen className="h-3.5 w-3.5 text-amber-400" />,
                }}
              >
                <option value="auto">Auto-detect</option>
                <option value="movie">Movie</option>
                <option value="tv">TV Show</option>
                <option value="game">Game</option>
                <option value="program">Program</option>
                <option value="other">Other</option>
              </Select>
            </div>

            <div className="space-y-2">
              <div className="flex items-center justify-between gap-2">
                <label className="block text-xs font-medium text-[hsl(var(--muted-foreground))]">
                  Download Location
                </label>
                {folders.length > 0 && (
                  <div className="flex flex-wrap gap-1.5">
                    {folders.map((f) => {
                      const active = magnetSavePath === f.path;
                      return (
                        <button
                          key={f.id}
                          type="button"
                          onClick={() => setMagnetSavePath(f.path)}
                          className={
                            active
                              ? "inline-flex items-center gap-1 rounded-md border border-emerald-500/40 bg-emerald-500/15 px-2 py-0.5 text-[11px] font-medium text-emerald-300 cursor-pointer"
                              : "inline-flex items-center gap-1 rounded-md border border-[hsl(var(--border))] bg-[hsl(var(--background))] px-2 py-0.5 text-[11px] text-[hsl(var(--muted-foreground))] hover:text-[hsl(var(--foreground))] cursor-pointer"
                          }
                        >
                          <FolderOpen className="h-3 w-3" />
                          <span className="max-w-[150px] truncate">{f.path}</span>
                        </button>
                      );
                    })}
                  </div>
                )}
              </div>
              <div className="flex gap-2">
                <Input
                  value={magnetSavePath}
                  onChange={(e) => setMagnetSavePath(e.target.value)}
                  placeholder={`Leave empty for ${isQbt ? "qBittorrent" : "Watchflow"} default folder...`}
                  className="font-mono text-xs"
                />
                <Button
                  type="button"
                  variant="outline"
                  onClick={handleBrowseMagnetPath}
                >
                  Browse...
                </Button>
              </div>
            </div>

            <div className="flex items-center justify-between gap-3 border-t border-[hsl(var(--border))] pt-4">
              <Button
                type="button"
                variant="ghost"
                disabled={addingMagnet}
                onClick={() => setMagnetOpen(false)}
              >
                Cancel
              </Button>
              <div className="flex items-center gap-1.5">
                <Button
                  type="button"
                  variant="outline"
                  disabled={addingMagnet || !magnetInput.trim()}
                  onClick={() => handleAddMagnetSubmit(true)}
                >
                  {addingMagnet ? (
                    <Loader2 className="h-3.5 w-3.5 animate-spin" />
                  ) : (
                    <Pause className="h-3.5 w-3.5" />
                  )}
                  Add Paused
                </Button>
                <Button
                  type="button"
                  disabled={addingMagnet || !magnetInput.trim()}
                  onClick={() => handleAddMagnetSubmit(false)}
                >
                  {addingMagnet ? (
                    <Loader2 className="h-3.5 w-3.5 animate-spin" />
                  ) : (
                    <Play className="h-3.5 w-3.5" />
                  )}
                  Add &amp; Start
                </Button>
              </div>
            </div>
          </div>
        </DialogContent>
      </Dialog>
    </>
  );
}

export interface DeleteTorrentDialogProps {
  activeDeleteTargets: TorrentItem[];
  anyDeleteInLibrary: boolean;
  closeDeleteDialog: () => void;
  deleteDialogOpen: boolean;
  deleteFiles: boolean;
  deleteTitleCount: number;
  deleting: boolean;
  engineLabel: string;
  handleConfirmDelete: () => Promise<void>;
  removeFromLibrary: boolean;
  removeFromQbt: boolean;
  setDeleteFiles: Dispatch<SetStateAction<boolean>>;
  setRemoveFromLibrary: Dispatch<SetStateAction<boolean>>;
  setRemoveFromQbt: Dispatch<SetStateAction<boolean>>;
}

export function DeleteTorrentDialog(props: DeleteTorrentDialogProps) {
  const {
    activeDeleteTargets,
    anyDeleteInLibrary,
    closeDeleteDialog,
    deleteDialogOpen,
    deleteFiles,
    deleteTitleCount,
    deleting,
    engineLabel,
    handleConfirmDelete,
    removeFromLibrary,
    removeFromQbt,
    setDeleteFiles,
    setRemoveFromLibrary,
    setRemoveFromQbt,
  } = props;

  return (
    <>
      <Dialog
        open={deleteDialogOpen}
        onOpenChange={(o) => !o && closeDeleteDialog()}
      >
        <DialogContent
          className="max-w-md p-6"
          onClose={closeDeleteDialog}
        >
          <DialogHeader className="mb-4">
            <DialogTitle>
              {activeDeleteTargets.length === 1
                ? <>Remove &ldquo;{activeDeleteTargets[0].title}&rdquo;</>
                : deleteTitleCount === activeDeleteTargets.length
                  ? `Remove ${activeDeleteTargets.length} downloads`
                  : `Remove ${activeDeleteTargets.length} downloads (${deleteTitleCount} titles)`}
            </DialogTitle>
            <DialogDescription>
              {activeDeleteTargets.length === 1 || deleteTitleCount === activeDeleteTargets.length
                ? "Choose what you want to remove."
                : `These downloads belong to ${deleteTitleCount} titles. Removing from the library affects the title, not just one version.`}
            </DialogDescription>
          </DialogHeader>

          <div className="space-y-3">
            <label className="flex items-start gap-2.5 rounded-lg border border-[hsl(var(--border))] bg-[hsl(var(--background))]/60 p-3 text-sm cursor-pointer">
              <input
                type="checkbox"
                checked={removeFromQbt}
                onChange={(e) => {
                  const checked = e.target.checked;
                  setRemoveFromQbt(checked);
                  if (!checked) setDeleteFiles(false);
                }}
                className="mt-0.5 h-4 w-4 accent-[hsl(var(--primary))]"
              />
              <div>
                <div className="font-medium">Remove from {engineLabel}</div>
                <div className="text-xs text-[hsl(var(--muted-foreground))]">
                  {activeDeleteTargets.length === 1
                    ? `Stops and removes this transfer from ${engineLabel}.`
                    : `Stops and removes ${activeDeleteTargets.length} transfers from ${engineLabel}.`}
                </div>
              </div>
            </label>

            {anyDeleteInLibrary && (
              <label className="flex items-start gap-2.5 rounded-lg border border-[hsl(var(--border))] bg-[hsl(var(--background))]/60 p-3 text-sm cursor-pointer">
                <input
                  type="checkbox"
                  checked={removeFromLibrary}
                  onChange={(e) => setRemoveFromLibrary(e.target.checked)}
                  className="mt-0.5 h-4 w-4 accent-[hsl(var(--primary))]"
                />
                <div>
                  <div className="font-medium">Remove from Watchflow Library</div>
                  <div className="text-xs text-[hsl(var(--muted-foreground))]">
                    {activeDeleteTargets.length === 1
                      ? "Removes the title from your Watchflow library."
                      : `Removes the matching ${deleteTitleCount} ${deleteTitleCount === 1 ? "title" : "titles"} from your Watchflow library.`}
                  </div>
                </div>
              </label>
            )}

            <label
              className={cn(
                "flex items-start gap-2.5 rounded-lg border border-[hsl(var(--border))] bg-[hsl(var(--background))]/60 p-3 text-sm",
                removeFromQbt ? "cursor-pointer" : "opacity-50 cursor-not-allowed",
              )}
            >
              <input
                type="checkbox"
                disabled={!removeFromQbt}
                checked={deleteFiles}
                onChange={(e) => setDeleteFiles(e.target.checked)}
                className="mt-0.5 h-4 w-4 accent-red-500"
              />
              <div>
                <div className="font-medium text-red-300">
                  Delete downloaded files from disk
                </div>
                <div className="text-xs text-[hsl(var(--muted-foreground))]">
                  Permanently deletes the downloaded content from your drive.
                </div>
              </div>
            </label>

            <div className="flex items-center justify-between gap-2 border-t border-[hsl(var(--border))] pt-4">
              <Button
                type="button"
                size="sm"
                variant="ghost"
                disabled={deleting}
                onClick={() => {
                  setRemoveFromQbt(true);
                  if (anyDeleteInLibrary) {
                    setRemoveFromLibrary(true);
                  }
                  setDeleteFiles(true);
                }}
              >
                Select All
              </Button>
              <div className="flex items-center gap-1.5">
                <Button
                  type="button"
                  variant="outline"
                  disabled={deleting}
                  onClick={closeDeleteDialog}
                >
                  Cancel
                </Button>
                <Button
                  type="button"
                  variant="destructive"
                  disabled={deleting || (!removeFromQbt && !removeFromLibrary)}
                  onClick={handleConfirmDelete}
                >
                  {deleting ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : null}
                  Remove
                </Button>
              </div>
            </div>
          </div>
        </DialogContent>
      </Dialog>
    </>
  );
}

export interface FixMatchDialogProps {
  applyFixCandidate: (c: TmdbSearchCandidate) => Promise<void>;
  applyNonMediaFix: (e: FormEvent) => Promise<void>;
  clearFixMatch: () => Promise<void>;
  fixClearing: boolean;
  fixMediaType: "movie" | "tv";
  fixNonMediaType: "game" | "program" | "other";
  fixQuery: string;
  fixResults: TmdbSearchCandidate[];
  fixSearching: boolean;
  fixTarget: TorrentItem | null;
  fixTitle: string;
  runFixSearch: (e: FormEvent) => Promise<void>;
  setFixMediaType: Dispatch<SetStateAction<"movie" | "tv">>;
  setFixNonMediaType: Dispatch<SetStateAction<"game" | "program" | "other">>;
  setFixQuery: Dispatch<SetStateAction<string>>;
  setFixTarget: Dispatch<SetStateAction<TorrentItem | null>>;
  setFixTitle: Dispatch<SetStateAction<string>>;
}

export function FixMatchDialog(props: FixMatchDialogProps) {
  const {
    applyFixCandidate,
    applyNonMediaFix,
    clearFixMatch,
    fixClearing,
    fixMediaType,
    fixNonMediaType,
    fixQuery,
    fixResults,
    fixSearching,
    fixTarget,
    fixTitle,
    runFixSearch,
    setFixMediaType,
    setFixNonMediaType,
    setFixQuery,
    setFixTarget,
    setFixTitle,
  } = props;

  return (
    <>
      <Dialog
        open={!!fixTarget}
        onOpenChange={(o) => {
          if (!o && !fixClearing) setFixTarget(null);
        }}
      >
        <DialogContent className="max-w-lg">
          <DialogHeader>
            <DialogTitle>
              {fixTarget?.is_media ? "Fix TMDB Match" : "Fix Match"}
            </DialogTitle>
            <DialogDescription className="line-clamp-1">
              {fixTarget?.name}
            </DialogDescription>
          </DialogHeader>
          {fixTarget?.is_media ? (
            <>
              <form onSubmit={runFixSearch} className="flex gap-2">
                <Input
                  value={fixQuery}
                  onChange={(e) => setFixQuery(e.target.value)}
                  placeholder="Title or TMDB ID..."
                  autoFocus
                />
                <Button
                  type="button"
                  variant="outline"
                  onClick={() => setFixMediaType((m) => (m === "movie" ? "tv" : "movie"))}
                >
                  {fixMediaType === "movie" ? "Movie" : "TV"}
                </Button>
                <Button type="submit" disabled={fixSearching}>
                  {fixSearching ? <Loader2 className="h-4 w-4 animate-spin" /> : "Search"}
                </Button>
              </form>
              <div className="max-h-72 space-y-2 overflow-y-auto">
            {fixResults.map((c) => (
              <button
                key={`${c.media_type}-${c.tmdb_id}`}
                type="button"
                onClick={() => applyFixCandidate(c)}
                className="flex w-full items-center gap-3 rounded-lg border border-[hsl(var(--border))] p-2 text-left hover:bg-[hsl(var(--accent))]/50 cursor-pointer"
              >
                {c.poster_url ? (
                  <img
                    src={c.poster_url}
                    alt={c.title}
                    className="h-14 w-10 rounded object-cover"
                  />
                ) : (
                  <div className="flex h-14 w-10 items-center justify-center rounded bg-zinc-900">
                    <Film className="h-4 w-4 opacity-40" />
                  </div>
                )}
                <div className="min-w-0 flex-1">
                  <div className="truncate text-sm font-medium">{c.title}</div>
                  <div className="text-xs text-[hsl(var(--muted-foreground))]">
                    {c.year ?? "Unknown"} · {c.media_type.toUpperCase()}
                  </div>
                </div>
              </button>
            ))}
              </div>
              <div className="flex items-center justify-between gap-2.5 border-t border-[hsl(var(--border))] pt-3">
                <p className="text-[11px] leading-tight text-[hsl(var(--muted-foreground))]">
                  Wrong title? Clear the match to unlink it from this TMDB ID and
                  let it match again.
                </p>
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  className="shrink-0 gap-1.5 text-rose-400 hover:bg-rose-500/10 hover:text-rose-300"
                  disabled={fixClearing}
                  onClick={() => void clearFixMatch()}
                >
                  {fixClearing ? (
                    <Loader2 className="h-3.5 w-3.5 animate-spin" />
                  ) : (
                    <Unlink className="h-3.5 w-3.5" />
                  )}
                  Clear Match
                </Button>
              </div>
            </>
          ) : (
            <form onSubmit={applyNonMediaFix} className="space-y-4">
              <div className="space-y-2">
                <label className="block text-xs font-medium text-[hsl(var(--muted-foreground))]">
                  Title
                </label>
                <Input
                  value={fixTitle}
                  onChange={(e) => setFixTitle(e.target.value)}
                  placeholder="Title..."
                  autoFocus
                />
              </div>
              <div className="space-y-2">
                <label className="block text-xs font-medium text-[hsl(var(--muted-foreground))]">
                  Type
                </label>
                <div className="flex flex-wrap gap-1.5">
                  {(
                    [
                      { id: "game", label: "Game", Icon: Gamepad2, color: "text-violet-400" },
                      { id: "program", label: "Program", Icon: AppWindow, color: "text-zinc-300" },
                      { id: "other", label: "Other", Icon: FolderOpen, color: "text-amber-400" },
                    ] as const
                  ).map(({ id, label, Icon, color }) => (
                    <button
                      key={id}
                      type="button"
                      onClick={() => setFixNonMediaType(id)}
                      className={cn(
                        "inline-flex h-8 items-center gap-1.5 rounded-lg border px-2.5 text-xs font-medium transition-colors cursor-pointer",
                        fixNonMediaType === id
                          ? "border-[hsl(var(--primary))]/60 bg-[hsl(var(--primary))]/15 text-[hsl(var(--foreground))]"
                          : "border-[hsl(var(--border))] bg-[hsl(var(--card))] text-[hsl(var(--muted-foreground))] hover:text-[hsl(var(--foreground))]",
                      )}
                    >
                      <Icon className={cn("h-3.5 w-3.5", color)} />
                      {label}
                    </button>
                  ))}
                </div>
              </div>
              <p className="text-[11px] leading-tight text-[hsl(var(--muted-foreground))]">
                Clear the saved match to unlink this download and let Watchflow
                re-detect its title and type from the torrent name.
              </p>
              <div className="flex items-center justify-between gap-2 border-t border-[hsl(var(--border))] pt-3">
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  className="gap-1.5 text-rose-400 hover:bg-rose-500/10 hover:text-rose-300"
                  disabled={fixClearing}
                  onClick={() => void clearFixMatch()}
                >
                  {fixClearing ? (
                    <Loader2 className="h-3.5 w-3.5 animate-spin" />
                  ) : (
                    <Unlink className="h-3.5 w-3.5" />
                  )}
                  Clear Match
                </Button>
                <Button type="submit" size="sm">
                  Save
                </Button>
              </div>
            </form>
          )}
        </DialogContent>
      </Dialog>
    </>
  );
}

export interface SetLocationDialogProps {
  locationBusy: boolean;
  locationInput: string;
  locationMoveFiles: boolean;
  locationTargets: TorrentItem[];
  refetchTorrents: () => Promise<unknown>;
  setActionError: Dispatch<SetStateAction<string | null>>;
  setLocationBusy: Dispatch<SetStateAction<boolean>>;
  setLocationInput: Dispatch<SetStateAction<string>>;
  setLocationMoveFiles: Dispatch<SetStateAction<boolean>>;
  setLocationTargets: Dispatch<SetStateAction<TorrentItem[]>>;
  setToast: Dispatch<SetStateAction<ToastContent | null>>;
}

export function SetLocationDialog(props: SetLocationDialogProps) {
  const {
    locationBusy,
    locationInput,
    locationMoveFiles,
    locationTargets,
    refetchTorrents,
    setActionError,
    setLocationBusy,
    setLocationInput,
    setLocationMoveFiles,
    setLocationTargets,
    setToast,
  } = props;

  return (
    <>
      <Dialog
        open={locationTargets.length > 0}
        onOpenChange={(open) => {
          if (!open && !locationBusy) setLocationTargets([]);
        }}
      >
        <DialogContent className="max-w-md">
          <DialogHeader>
            <DialogTitle>Set Location</DialogTitle>
            <DialogDescription className="truncate">
              {locationTargets.length === 1
                ? locationTargets[0].title || locationTargets[0].name
                : `Move ${locationTargets.length} downloads to one folder`}
            </DialogDescription>
          </DialogHeader>
          <div className="space-y-4 pt-2">
            <div className="space-y-2">
              <label className="block text-xs font-medium text-[hsl(var(--muted-foreground))]">
                Folder Path
              </label>
              <div className="flex gap-2">
                <Input
                  value={locationInput}
                  onChange={(e) => setLocationInput(e.target.value)}
                  placeholder="Select folder..."
                  className="font-mono text-xs"
                />
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  onClick={async () => {
                    const selected = await openDialog({
                      directory: true,
                      multiple: false,
                      defaultPath: locationInput || undefined,
                    });
                    if (typeof selected === "string" && selected.trim()) {
                      setLocationInput(selected);
                    }
                  }}
                >
                  Browse…
                </Button>
              </div>
            </div>
            <label className="flex items-center gap-2 text-xs text-[hsl(var(--foreground))] cursor-pointer select-none">
              <input
                type="checkbox"
                checked={locationMoveFiles}
                onChange={(e) => setLocationMoveFiles(e.target.checked)}
                className="h-3.5 w-3.5 accent-emerald-500"
              />
              Move existing files to the new folder
            </label>
            <div className="flex justify-end gap-2 border-t border-[hsl(var(--border))] pt-3">
              <Button
                type="button"
                size="sm"
                variant="ghost"
                disabled={locationBusy}
                onClick={() => setLocationTargets([])}
              >
                Cancel
              </Button>
              <Button
                type="button"
                size="sm"
                disabled={locationBusy || !locationInput.trim()}
                onClick={async () => {
                  if (locationTargets.length === 0) return;
                  setLocationBusy(true);
                  setActionError(null);
                  const destination = locationInput.trim();
                  try {
                    for (const target of locationTargets) {
                      await api.qbtSetLocation(
                        target.hash,
                        destination,
                        locationMoveFiles,
                      );
                    }
                    const moved = locationTargets.length;
                    setLocationTargets([]);
                    setToast(
                      `Moved ${moved} ${moved === 1 ? "download" : "downloads"}`,
                    );
                    setTimeout(() => {
                      void refetchTorrents();
                    }, 600);
                  } catch (err) {
                    setActionError(String(err));
                  } finally {
                    setLocationBusy(false);
                  }
                }}
              >
                {locationBusy ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : null}
                Save Location
              </Button>
            </div>
          </div>
        </DialogContent>
      </Dialog>
    </>
  );
}
