import { AlertCircle, Loader2 } from "lucide-react";
import { useLetterboxdImportRunner } from "@/lib/letterboxdImportRunner";

/**
 * Global progress card for a running Letterboxd import. Rendered at the app
 * root so the import stays visible (and keeps running) on any tab after the
 * user leaves Settings.
 */
export function ImportProgressToast() {
  const { running, progress, rateLimitNotice } = useLetterboxdImportRunner();
  if (!running) return null;

  const total = Math.max(progress?.total ?? 0, 1);
  const current = Math.min(progress?.current ?? 0, total);
  const percent = Math.round((current / total) * 100);

  return (
    <div
      role="status"
      aria-live="polite"
      className="fixed bottom-5 right-5 z-50 w-80 rounded-2xl border border-[hsl(var(--border))] bg-[hsl(var(--card))] p-4 shadow-[0_12px_32px_rgba(0,0,0,0.5)]"
    >
      <div className="flex items-start justify-between gap-2">
        <div className="flex items-center gap-2 text-xs font-medium text-[hsl(var(--foreground))]">
          <Loader2 className="h-3.5 w-3.5 shrink-0 animate-spin text-[hsl(var(--primary))]" />
          <span>Importing Letterboxd</span>
        </div>
        <span className="shrink-0 font-mono text-[11px] text-[hsl(var(--muted-foreground))]">
          {percent}%
        </span>
      </div>

      <div className="mt-2.5 space-y-1.5">
        <div className="flex items-center justify-between gap-2 text-[11px] text-[hsl(var(--muted-foreground))]">
          <span className="truncate">
            {progress ? progress.label : "Starting..."}
          </span>
          <span className="shrink-0 font-mono">
            {current} / {total}
          </span>
        </div>
        <div className="h-1.5 w-full overflow-hidden rounded-full bg-[hsl(var(--background))]">
          <div
            className="h-full bg-[hsl(var(--primary))] transition-all duration-200"
            style={{ width: `${percent}%` }}
          />
        </div>
        <p className="text-[11px] text-[hsl(var(--muted-foreground))]">
          Keeps running in the background while you browse.
        </p>
        {rateLimitNotice && (
          <div className="flex items-start gap-1.5 pt-0.5 text-[11px] text-amber-400/90">
            <AlertCircle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
            <span>{rateLimitNotice}</span>
          </div>
        )}
      </div>
    </div>
  );
}
