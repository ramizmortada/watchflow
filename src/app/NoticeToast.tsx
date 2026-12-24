import { Loader2, X } from "lucide-react";
import type { AppNotice } from "./noticeChannel";
import {
  isCancellableStage,
  noticeProgressPercent,
  noticeShowsProgress,
  noticeTitle,
  noticeTone,
} from "./noticeChannel";

interface NoticeToastProps {
  notice: AppNotice | null;
  onDismiss: () => void;
  onCancel: () => void;
}

export function NoticeToast({ notice, onDismiss, onCancel }: NoticeToastProps) {
  return (
    <>
      {notice && (
        <div className="fixed bottom-5 right-5 z-50 w-80 rounded-2xl border border-[hsl(var(--border))] bg-[hsl(var(--card))] p-4 shadow-[0_12px_32px_rgba(0,0,0,0.5)]">
          <div className="flex items-start justify-between gap-2">
            <div className="flex items-center gap-2 text-xs font-medium">
              {noticeTone(notice.stage) === "done" ? (
                <span className="h-2 w-2 rounded-full bg-[#4cc38a]" />
              ) : noticeTone(notice.stage) === "error" ? (
                <span className="h-2 w-2 rounded-full bg-[#e5484d]" />
              ) : (
                <Loader2 className="h-3.5 w-3.5 animate-spin text-[hsl(var(--primary))]" />
              )}
              <span>{noticeTitle(notice.stage)}</span>
            </div>
            {isCancellableStage(notice.stage) ? (
              <button
                onClick={onCancel}
                className="shrink-0 rounded border border-red-500/40 bg-red-500/10 px-2 py-0.5 text-[11px] font-medium text-red-400 hover:bg-red-500/20 cursor-pointer"
              >
                Cancel
              </button>
            ) : (
              <button
                onClick={onDismiss}
                className="rounded p-0.5 text-[hsl(var(--muted-foreground))] hover:bg-[hsl(var(--accent))] hover:text-[hsl(var(--foreground))] cursor-pointer"
              >
                <X className="h-3.5 w-3.5" />
              </button>
            )}
          </div>

          <p className="mt-1.5 truncate text-xs text-[hsl(var(--muted-foreground))]">
            {notice.message}
          </p>

          {noticeShowsProgress(notice.stage, notice.total) && (
            <div className="mt-2.5 h-1.5 w-full overflow-hidden rounded-full bg-[hsl(var(--secondary))]">
              <div
                className="h-full rounded-full bg-[hsl(var(--primary))] transition-[width] duration-300 ease-[cubic-bezier(0.22,1,0.36,1)]"
                style={{
                  width: `${noticeProgressPercent(notice.current, notice.total)}%`,
                }}
              />
            </div>
          )}
        </div>
      )}
    </>
  );
}
