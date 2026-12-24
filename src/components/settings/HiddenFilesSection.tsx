import { useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { EyeOff, Loader2, RotateCcw } from "lucide-react";
import { api } from "@/lib/api";
import { Button } from "@/components/ui/button";
import { Tooltip } from "@/components/ui/tooltip";

interface HiddenFilesSectionProps {
  onNotify?: (msg: string) => void;
}

/** Hidden Files & Titles settings section: files skipped by library scans. */
export function HiddenFilesSection({ onNotify }: HiddenFilesSectionProps) {
  const queryClient = useQueryClient();
  const [ignoredBusy, setIgnoredBusy] = useState<string | null>(null);
  const { data: ignoredPaths = [], isLoading: ignoredLoading } = useQuery({
    queryKey: ["ignored-paths"],
    queryFn: () => api.listIgnoredPaths(),
  });

  async function handleUnignore(filePath: string) {
    setIgnoredBusy(filePath);
    try {
      await api.unignorePath(filePath);
      await queryClient.invalidateQueries({ queryKey: ["ignored-paths"] });
      onNotify?.("Shown in library - run Scan Library to add it back");
    } catch (err) {
      onNotify?.(
        `Show in library failed: ${err instanceof Error ? err.message : String(err)}`,
      );
    } finally {
      setIgnoredBusy(null);
    }
  }

  async function handleUnignoreAll() {
    setIgnoredBusy("*");
    try {
      const count = await api.unignoreAllPaths();
      await queryClient.invalidateQueries({ queryKey: ["ignored-paths"] });
      onNotify?.(
        `Shown ${count} file${count === 1 ? "" : "s"} in library - run Scan Library to add them back`,
      );
    } catch (err) {
      onNotify?.(
        `Show all failed: ${err instanceof Error ? err.message : String(err)}`,
      );
    } finally {
      setIgnoredBusy(null);
    }
  }

  return (
    <div id="settings-hidden" className="scroll-mt-6 space-y-5">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="space-y-1">
          <h2 className="flex items-center gap-2 text-xs font-semibold uppercase tracking-wider text-[hsl(var(--muted-foreground))]">
            <EyeOff className="h-3.5 w-3.5 shrink-0" strokeWidth={1.5} />
            Hidden Files &amp; Titles
          </h2>
          <p className="text-xs text-[hsl(var(--muted-foreground))]">
            Titles hidden with &ldquo;Hide from Library (Keep Files)&rdquo; stay on
            disk but are skipped by scans. Show in library to let the next scan
            pick them up again.
          </p>
        </div>
        {ignoredPaths.length > 0 && (
          <Button
            variant="outline"
            size="sm"
            onClick={() => void handleUnignoreAll()}
            disabled={ignoredBusy !== null}
            className="gap-2"
          >
            {ignoredBusy === "*" ? (
              <Loader2 className="h-3.5 w-3.5 animate-spin" />
            ) : (
              <RotateCcw className="h-3.5 w-3.5" />
            )}
            Show All in Library
          </Button>
        )}
      </div>

      {ignoredLoading ? (
        <div className="flex items-center gap-2 text-xs text-[hsl(var(--muted-foreground))]">
          <Loader2 className="h-3.5 w-3.5 animate-spin" />
          Loading hidden files...
        </div>
      ) : ignoredPaths.length === 0 ? (
        <p className="text-xs text-[hsl(var(--muted-foreground))]">
          No hidden files.
        </p>
      ) : (
        <div className="max-h-72 divide-y divide-[hsl(var(--border))] overflow-y-auto rounded-xl border border-[hsl(var(--border))] bg-[hsl(var(--background))]/60">
          {ignoredPaths.map((entry) => (
            <div
              key={entry.file_path}
              className="flex items-center justify-between gap-3 px-4 py-2.5"
            >
              <div className="min-w-0 flex-1">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="truncate text-xs font-medium text-[hsl(var(--foreground))]">
                    {entry.title ?? "Unknown title"}
                  </span>
                  <span className="font-mono text-[10px] text-[hsl(var(--muted-foreground))] tabular-nums">
                    {entry.created_at.slice(0, 10)}
                  </span>
                </div>
                <Tooltip content={entry.file_path} side="top" className="block w-full" multiline>
                  <p className="truncate font-mono text-[11px] text-[hsl(var(--muted-foreground))]">
                    {entry.file_name}
                  </p>
                </Tooltip>
              </div>
              <Button
                variant="outline"
                size="sm"
                onClick={() => void handleUnignore(entry.file_path)}
                disabled={ignoredBusy !== null}
                className="shrink-0 gap-1.5"
              >
                {ignoredBusy === entry.file_path ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                ) : (
                  <RotateCcw className="h-3.5 w-3.5" />
                )}
                Show in Library
              </Button>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
