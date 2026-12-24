import { useEffect, useState } from "react";
import { emit, listen, type UnlistenFn } from "@tauri-apps/api/event";
import { Loader2 } from "lucide-react";

export interface SeekPreviewPayload {
  ms: number;
  timeLabel: string;
  chapterTitle: string | null;
  imageSrc: string | null;
  loading: boolean;
  hasThumbnail: boolean;
}

export const SEEK_PREVIEW_WIDTH = 220;
export const SEEK_PREVIEW_HEIGHT_WITH_THUMB = 160;
export const SEEK_PREVIEW_HEIGHT_TEXT_ONLY = 44;

export default function SeekPreviewOverlay() {
  const [state, setState] = useState<SeekPreviewPayload | null>(null);

  useEffect(() => {
    let disposed = false;
    let unlisten: UnlistenFn | undefined;
    listen<SeekPreviewPayload>("player://seek-preview", (event) => {
      if (event.payload) setState(event.payload);
    })
      .then((fn) => {
        if (disposed) fn();
        else unlisten = fn;
      })
      .catch(() => {});
    void emit("player://seek-preview-ready").catch(() => {});
    return () => {
      disposed = true;
      unlisten?.();
    };
  }, []);

  if (!state) {
    return <div className="h-screen w-screen bg-transparent" />;
  }

  return (
    <div className="pointer-events-none flex h-screen w-screen items-end justify-center p-1.5 select-none">
      <div className="flex w-full flex-col overflow-hidden rounded-lg border border-white/15 bg-[#111113]/95 shadow-[0_10px_28px_rgba(0,0,0,0.75)]">
        {state.hasThumbnail && (
          <div className="relative aspect-video w-full overflow-hidden bg-zinc-950">
            {state.imageSrc ? (
              <img
                src={state.imageSrc}
                alt=""
                draggable={false}
                className="h-full w-full object-contain"
              />
            ) : (
              <div className="flex h-full w-full items-center justify-center">
                {state.loading && (
                  <Loader2 className="h-4 w-4 animate-spin text-zinc-500" strokeWidth={1.75} />
                )}
              </div>
            )}
          </div>
        )}
        <div className="flex items-center justify-center gap-2 px-2.5 py-1.5 text-center">
          <span className="shrink-0 text-[12px] font-medium tabular-nums text-white">
            {state.timeLabel}
          </span>
          {state.chapterTitle && (
            <span className="min-w-0 truncate text-[11px] text-zinc-400">
              {state.chapterTitle}
            </span>
          )}
        </div>
      </div>
    </div>
  );
}
