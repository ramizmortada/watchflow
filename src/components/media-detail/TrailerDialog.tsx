import { ExternalLink } from "lucide-react";
import { openUrl } from "@tauri-apps/plugin-opener";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogTitle } from "@/components/ui/dialog";
import type { TitleTrailer } from "@/types";

interface TrailerDialogProps {
  trailer: TitleTrailer | null;
  title: string;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}

/** Embedded YouTube player for the title's TMDB trailer. */
export function TrailerDialog({
  trailer,
  title,
  open,
  onOpenChange,
}: TrailerDialogProps) {
  if (!trailer) return null;
  const embedUrl = `https://www.youtube-nocookie.com/embed/${encodeURIComponent(trailer.youtube_id)}?autoplay=1&rel=0`;
  const watchUrl = `https://www.youtube.com/watch?v=${encodeURIComponent(trailer.youtube_id)}`;

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        className="max-w-3xl overflow-hidden p-0"
        onClose={() => onOpenChange(false)}
      >
        <div className="flex items-center gap-2 px-5 py-4 pr-14">
          <DialogTitle className="min-w-0 truncate text-base">
            {title} — Trailer
          </DialogTitle>
        </div>
        <div className="aspect-video w-full bg-black">
          <iframe
            src={embedUrl}
            title={trailer.name || `${title} trailer`}
            className="h-full w-full border-0"
            allow="accelerometer; autoplay; clipboard-write; encrypted-media; gyroscope; picture-in-picture; web-share"
            allowFullScreen
            referrerPolicy="strict-origin-when-cross-origin"
          />
        </div>
        <div className="flex items-center justify-between gap-2 px-5 py-3">
          <p className="min-w-0 truncate text-xs text-[hsl(var(--muted-foreground))]">
            {trailer.name}
          </p>
          <Button
            type="button"
            variant="ghost"
            size="sm"
            className="shrink-0"
            onClick={() => void openUrl(watchUrl)}
          >
            <ExternalLink className="h-3.5 w-3.5" />
            Open on YouTube
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  );
}
