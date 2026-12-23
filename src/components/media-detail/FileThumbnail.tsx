import { useQuery } from "@tanstack/react-query";
import { Film, Play } from "lucide-react";
import { api, localImageUrl } from "@/lib/api";
import { Tooltip } from "@/components/ui/tooltip";

export function FileThumbnail({
  fileId,
  filePath,
  fallbackUrl,
  onPlay,
  playLabel,
}: {
  fileId: number;
  filePath: string;
  fallbackUrl: string | null;
  onPlay: () => void;
  /** Tooltip: Resume · time left / Play again / Play (defaults to Play Video). */
  playLabel?: string | null;
}) {
  const { data: thumbPath } = useQuery({
    queryKey: ["file-thumb", fileId],
    queryFn: () => api.getFileThumbnail(fileId, filePath),
    staleTime: Infinity,
  });

  const src = localImageUrl(thumbPath ?? null) ?? fallbackUrl;

  return (
    <Tooltip content={playLabel ?? "Play Video"} side="top" className="flex w-full">
      <button
        type="button"
        onClick={onPlay}
        className="group/thumb relative block aspect-video w-full overflow-hidden bg-zinc-900 cursor-pointer"
      >
        {src ? (
          <img
            src={src}
            alt=""
            loading="lazy"
            className="absolute inset-0 h-full w-full object-cover"
          />
        ) : (
          <Film className="h-6 w-6 text-[hsl(var(--muted-foreground))] opacity-40" strokeWidth={1.5} />
        )}
        <div className="absolute inset-0 flex items-center justify-center bg-black/30 opacity-80 transition-opacity duration-150 group-hover/thumb:bg-black/50 group-hover/thumb:opacity-100">
          <div className="flex h-10 w-10 items-center justify-center rounded-full bg-[hsl(var(--primary))] text-[hsl(var(--primary-foreground))] shadow-[inset_0_1px_0_rgba(255,255,255,0.2)] transition-transform duration-150 group-active/thumb:scale-[0.96]">
            <Play className="h-4 w-4 fill-current ml-0.5" />
          </div>
        </div>
      </button>
    </Tooltip>
  );
}
