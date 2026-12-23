import type { PlaybackMeta } from "@/lib/playback";
import { EntryComposerDialog } from "@/components/EntryComposerDialog";
import { AddToListDialog } from "@/components/AddToListDialog";
import { FileContextMenu } from "@/components/FileContextMenu";
import type { MediaFile, MediaItem, TmdbTvEpisode } from "@/types";
import type { FileMenuState, Setter, ShowToast } from "./types";

export interface DetailOverlaysProps {
  addToListOpen: boolean;
  fileMenu: FileMenuState;
  handlePlay: (path: string, meta?: PlaybackMeta) => Promise<void>;
  handleShowFileInExplorer: (path: string) => Promise<void>;
  handleUnlinkFile: (file: MediaFile) => Promise<void>;
  item: MediaItem | null;
  localPlaybackMeta: (file: MediaFile | null, ep?: TmdbTvEpisode) => PlaybackMeta;
  logComposerOpen: boolean;
  mediaType: "movie" | "tv";
  overview: string | null;
  refresh: () => Promise<void>;
  setAddToListOpen: Setter<boolean>;
  setFileMenu: Setter<FileMenuState>;
  setLogComposerOpen: Setter<boolean>;
  showToast: ShowToast;
  title: string;
  tmdbId: number | null;
  year: number | null;
}

export function DetailOverlays({
  addToListOpen,
  fileMenu,
  handlePlay,
  handleShowFileInExplorer,
  handleUnlinkFile,
  item,
  localPlaybackMeta,
  logComposerOpen,
  mediaType,
  overview,
  refresh,
  setAddToListOpen,
  setFileMenu,
  setLogComposerOpen,
  showToast,
  title,
  tmdbId,
  year,
}: DetailOverlaysProps) {
  return (
    <>
      {item && (
        <EntryComposerDialog
          open={logComposerOpen}
          onOpenChange={setLogComposerOpen}
          target={{
            mediaItemId: item.id,
            mediaType: item.media_type === "tv" ? "tv" : "movie",
            title: item.title,
            year: item.year,
            posterLocalPath: item.poster_local_path,
            currentStatus: item.track_status,
            currentTier: item.tier,
          }}
          onSaved={(outcome) => {
            refresh();
            // A Completed TV entry shows its own Undo toast (from the
            // composer); otherwise confirm the save here.
            if (!outcome?.can_undo) showToast("Entry saved to Diary");
          }}
        />
      )}

      <AddToListDialog
        open={addToListOpen}
        onOpenChange={setAddToListOpen}
        items={
          item
            ? [{ media_item_id: item.id, title: item.title }]
            : tmdbId !== null
              ? [
                  {
                    tmdb_id: tmdbId,
                    media_type: mediaType,
                    title,
                    year,
                    overview,
                  },
                ]
              : []
        }
        titleLabel={item?.title ?? title}
        onChanged={(msg) => msg && showToast(msg)}
      />

      {fileMenu && (
        <FileContextMenu
          x={fileMenu.x}
          y={fileMenu.y}
          fileName={fileMenu.file.file_name}
          onClose={() => setFileMenu(null)}
          onPlay={() =>
            void handlePlay(
              fileMenu.file.file_path,
              localPlaybackMeta(fileMenu.file),
            )
          }
          onShowInExplorer={() =>
            void handleShowFileInExplorer(fileMenu.file.file_path)
          }
          onUnlink={() => void handleUnlinkFile(fileMenu.file)}
        />
      )}
    </>
  );
}
