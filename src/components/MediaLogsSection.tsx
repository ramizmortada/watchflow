import { useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import {
  Calendar,
  Edit3,
  PenSquare,
  RotateCcw,
  Trash2,
} from "lucide-react";
import { api } from "@/lib/api";
import { getStatusLabel } from "@/lib/mediaStatus";
import type { Entry, Tier, TrackStatus } from "@/types";
import { Button } from "@/components/ui/button";
import { TierBadge } from "@/components/ui/tier-badge";
import { Tooltip } from "@/components/ui/tooltip";
import { EntryComposerDialog } from "@/components/EntryComposerDialog";

interface MediaLogsSectionProps {
  mediaItemId: number;
  mediaType: "movie" | "tv";
  title: string;
  year: number | null;
  posterLocalPath: string | null;
  currentStatus?: TrackStatus;
  currentTier?: Tier | null;
  onChanged?: () => void;
}

export function MediaLogsSection({
  mediaItemId,
  mediaType,
  title,
  year,
  posterLocalPath,
  currentStatus,
  currentTier,
  onChanged,
}: MediaLogsSectionProps) {
  const queryClient = useQueryClient();
  const [editing, setEditing] = useState<Entry | null>(null);
  const [composerOpen, setComposerOpen] = useState(false);

  const { data: entries = [] } = useQuery({
    queryKey: ["media-entries", mediaItemId],
    queryFn: () => api.listEntriesForMedia(mediaItemId),
  });

  if (entries.length === 0) return null;

  async function handleDelete(entryId: number) {
    await api.deleteEntry(entryId);
    await Promise.all([
      queryClient.invalidateQueries({ queryKey: ["media-entries", mediaItemId] }),
      queryClient.invalidateQueries({ queryKey: ["diary"] }),
    ]);
    onChanged?.();
  }

  return (
    <section className="space-y-3 rounded-2xl border border-[hsl(var(--border))] bg-[hsl(var(--card))] p-5">
      <div className="flex items-center justify-between">
        <h2 className="flex items-center gap-2 text-sm font-semibold text-[hsl(var(--foreground))]">
          <Calendar className="h-4 w-4 text-emerald-400" />
          My Logs & Reviews
          <span className="font-mono text-xs font-normal text-[hsl(var(--muted-foreground))]">
            {entries.length}
          </span>
        </h2>
        <Button
          type="button"
          variant="outline"
          size="sm"
          className="h-7 gap-1.5 text-xs"
          onClick={() => {
            setEditing(null);
            setComposerOpen(true);
          }}
        >
          <PenSquare className="h-3 w-3" />
          Add Entry
        </Button>
      </div>

      <div className="divide-y divide-[hsl(var(--border))]">
        {entries.map((entry) => {
          const hasBody = Boolean(entry.body && entry.body.trim().length > 0);
          return (
            <div key={entry.id} className="group flex items-start justify-between gap-3 py-3 first:pt-1 last:pb-1">
              <div className="min-w-0 flex-1 space-y-1.5">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="font-mono text-xs text-[hsl(var(--muted-foreground))] tabular-nums">
                    {entry.logged_date ?? "No date"}
                  </span>
                  {entry.status && (
                    <span className="rounded-md border border-white/10 bg-white/5 px-1.5 py-0.5 text-[10px] font-medium text-zinc-300">
                      {getStatusLabel(entry.status, mediaType)}
                    </span>
                  )}
                  {entry.tier && <TierBadge tier={entry.tier} compact />}
                  {entry.is_rewatch && (
                    <span className="inline-flex items-center gap-1 rounded-md border border-sky-500/30 bg-sky-500/10 px-1.5 py-0.5 text-[10px] font-medium text-sky-400">
                      <RotateCcw className="h-2.5 w-2.5" />
                      Rewatch
                    </span>
                  )}
                </div>

                {hasBody && (
                  <p className="whitespace-pre-wrap text-xs leading-relaxed text-zinc-300">
                    {entry.body}
                  </p>
                )}
              </div>

              <div className="flex shrink-0 items-center gap-1 opacity-0 transition-opacity group-hover:opacity-100">
                <Tooltip content="Edit Entry" side="top">
                  <Button
                    type="button"
                    variant="ghost"
                    size="icon"
                    className="h-7 w-7"
                    onClick={() => {
                      setEditing(entry);
                      setComposerOpen(true);
                    }}
                  >
                    <Edit3 className="h-3.5 w-3.5" />
                  </Button>
                </Tooltip>
                <Tooltip content="Delete Entry" side="top">
                  <Button
                    type="button"
                    variant="ghost"
                    size="icon"
                    className="h-7 w-7 text-rose-400 hover:bg-rose-500/15 hover:text-rose-300"
                    onClick={() => handleDelete(entry.id)}
                  >
                    <Trash2 className="h-3.5 w-3.5" />
                  </Button>
                </Tooltip>
              </div>
            </div>
          );
        })}
      </div>

      <EntryComposerDialog
        open={composerOpen}
        onOpenChange={(o) => {
          setComposerOpen(o);
          if (!o) setEditing(null);
        }}
        target={{
          mediaItemId,
          mediaType,
          title,
          year,
          posterLocalPath,
          currentStatus,
          currentTier,
        }}
        initialEntry={editing}
        onSaved={onChanged}
      />
    </section>
  );
}
