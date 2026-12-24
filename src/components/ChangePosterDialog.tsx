import { useQueryClient } from "@tanstack/react-query";
import { api } from "@/lib/api";
import type { MediaItem } from "@/types";
import { PosterSourceFields } from "@/components/PosterSourceFields";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";

interface ChangePosterDialogProps {
  item: MediaItem;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onUpdated: () => void;
}

export function ChangePosterDialog({
  item,
  open,
  onOpenChange,
  onUpdated,
}: ChangePosterDialogProps) {
  const queryClient = useQueryClient();

  // Lists cache their own copies of `preview_posters` / item poster paths with
  // a 5-minute stale time, so invalidate them wherever a poster is changed.
  async function invalidatePosterCaches() {
    await Promise.all([
      queryClient.invalidateQueries({ queryKey: ["custom-lists"] }),
      queryClient.invalidateQueries({ queryKey: ["custom-list-detail"] }),
      queryClient.invalidateQueries({ queryKey: ["lists-for-media"] }),
      queryClient.invalidateQueries({ queryKey: ["media-list"] }),
      queryClient.invalidateQueries({ queryKey: ["media-detail", item.id] }),
      queryClient.invalidateQueries({ queryKey: ["person"] }),
    ]);
  }

  async function handleApplied() {
    await Promise.all([
      invalidatePosterCaches(),
      Promise.resolve(onUpdated()),
    ]);
    onOpenChange(false);
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent onClose={() => onOpenChange(false)} className="max-w-3xl">
        <DialogHeader>
          <DialogTitle>Choose Poster — {item.title}</DialogTitle>
          <DialogDescription>
            Pick an alternate poster from TMDB, paste an image URL, or upload a
            poster image.
          </DialogDescription>
        </DialogHeader>

        <PosterSourceFields
          resetKey={item.id}
          tmdbId={item.tmdb_id ?? null}
          mediaType={item.media_type}
          active={open}
          onApplyTmdb={async (filePath) => {
            if (item.tmdb_id == null) {
              throw new Error("This title isn't matched to TMDB yet.");
            }
            await api.setCustomPoster(
              item.id,
              item.tmdb_id,
              item.media_type,
              filePath,
            );
          }}
          onApplyUrl={async (url) => {
            await api.setMediaPosterFromUrl(item.id, url);
          }}
          onApplyFile={async (path) => {
            await api.setMediaPosterFromFile(item.id, path);
          }}
          onApplied={handleApplied}
        />
      </DialogContent>
    </Dialog>
  );
}
