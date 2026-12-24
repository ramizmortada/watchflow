import { useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Loader2 } from "lucide-react";
import { api } from "@/lib/api";
import type { MediaItem } from "@/types";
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
  const [applyingPath, setApplyingPath] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  // Lists cache their own copies of `preview_posters` / item poster paths with
  // a 5-minute stale time, so invalidate them wherever a poster is changed.
  async function invalidateListPosters() {
    await Promise.all([
      queryClient.invalidateQueries({ queryKey: ["custom-lists"] }),
      queryClient.invalidateQueries({ queryKey: ["custom-list-detail"] }),
      queryClient.invalidateQueries({ queryKey: ["lists-for-media"] }),
    ]);
  }

  const { data: posters = [], isLoading } = useQuery({
    queryKey: ["tmdb-posters", item.tmdb_id, item.media_type],
    queryFn: () => api.getTmdbPosters(item.tmdb_id!, item.media_type),
    enabled: open && item.tmdb_id !== null,
  });

  async function handleSelect(filePath: string) {
    if (!item.tmdb_id) return;
    setApplyingPath(filePath);
    setError(null);
    try {
      await api.setCustomPoster(
        item.id,
        item.tmdb_id,
        item.media_type,
        filePath,
      );
      await Promise.all([invalidateListPosters(), Promise.resolve(onUpdated())]);
      onOpenChange(false);
    } catch (err) {
      setError(String(err));
    } finally {
      setApplyingPath(null);
    }
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent onClose={() => onOpenChange(false)} className="max-w-3xl">
        <DialogHeader>
          <DialogTitle>Choose Poster — {item.title}</DialogTitle>
          <DialogDescription>
            Select an alternate poster from TMDB.
          </DialogDescription>
        </DialogHeader>

        {error && (
          <p className="mb-3 rounded-lg border border-red-500/30 bg-red-500/10 px-3 py-2 text-xs text-red-400">
            {error}
          </p>
        )}

        {item.tmdb_id === null ? (
          <div className="py-10 text-center text-sm text-[hsl(var(--muted-foreground))]">
            This title isn&apos;t matched to TMDB yet. Use <strong>Fix Match</strong> first.
          </div>
        ) : isLoading ? (
          <div className="flex items-center justify-center py-12 text-sm text-[hsl(var(--muted-foreground))]">
            <Loader2 className="mr-2 h-4 w-4 animate-spin" />
            Loading TMDB posters...
          </div>
        ) : posters.length === 0 ? (
          <div className="py-10 text-center text-sm text-[hsl(var(--muted-foreground))]">
            No alternate posters found on TMDB.
          </div>
        ) : (
          <div className="grid max-h-[26rem] grid-cols-3 gap-3 overflow-y-auto pr-1 sm:grid-cols-4 md:grid-cols-5">
            {posters.map((p) => (
              <button
                key={p.file_path}
                type="button"
                disabled={applyingPath !== null}
                onClick={() => handleSelect(p.file_path)}
                className="group relative aspect-[2/3] overflow-hidden rounded-lg border border-[hsl(var(--border))] bg-zinc-900 transition-all hover:border-[hsl(var(--primary))] hover:scale-[1.02] cursor-pointer"
              >
                <img
                  src={p.preview_url}
                  alt=""
                  loading="lazy"
                  className="h-full w-full object-cover"
                />
                {p.language && (
                  <span className="absolute bottom-1.5 right-1.5 rounded bg-black/75 px-1.5 py-0.5 text-[10px] font-medium uppercase text-zinc-200">
                    {p.language}
                  </span>
                )}
                {applyingPath === p.file_path && (
                  <div className="absolute inset-0 flex items-center justify-center bg-black/70">
                    <Loader2 className="h-5 w-5 animate-spin text-[hsl(var(--primary))]" />
                  </div>
                )}
              </button>
            ))}
          </div>
        )}
      </DialogContent>
    </Dialog>
  );
}
