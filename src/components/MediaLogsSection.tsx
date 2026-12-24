import { useEffect, useMemo, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import {
  Edit3,
  RotateCcw,
  Share2,
  Trash2,
} from "lucide-react";
import { api } from "@/lib/api";
import { getStatusLabel } from "@/lib/mediaStatus";
import type { Entry, Tier, TrackStatus } from "@/types";
import { Button } from "@/components/ui/button";
import { TagList } from "@/components/ui/tag-chip";
import { TierBadge } from "@/components/ui/tier-badge";
import { Tooltip } from "@/components/ui/tooltip";
import { EntryComposerDialog } from "@/components/EntryComposerDialog";
import { DeleteConfirmDialog } from "@/components/DeleteConfirmDialog";
import { ShareImageDialog } from "@/components/ShareImageDialog";
import { shareCardFromEntry } from "@/lib/shareImage";

interface MediaLogsSectionProps {
  mediaItemId: number;
  mediaType: "movie" | "tv";
  title: string;
  year: number | null;
  posterLocalPath: string | null;
  currentStatus?: TrackStatus;
  currentTier?: Tier | null;
  targetLogId?: number | null;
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
  targetLogId,
  onChanged,
}: MediaLogsSectionProps) {
  const queryClient = useQueryClient();
  const [editing, setEditing] = useState<Entry | null>(null);
  const [composerOpen, setComposerOpen] = useState(false);
  const [deleteTarget, setDeleteTarget] = useState<Entry | null>(null);
  const [deleting, setDeleting] = useState(false);
  const [shareTarget, setShareTarget] = useState<Entry | null>(null);

  const shareCard = useMemo(
    () =>
      shareTarget
        ? shareCardFromEntry(shareTarget, {
            title,
            year,
            mediaType,
            posterLocalPath,
          })
        : null,
    [shareTarget, title, year, mediaType, posterLocalPath],
  );

  const { data: entries = [] } = useQuery({
    queryKey: ["media-entries", mediaItemId],
    queryFn: () => api.listEntriesForMedia(mediaItemId),
  });

  useEffect(() => {
    if (!targetLogId || entries.length === 0) return;
    const exists = entries.some((e) => e.id === targetLogId);
    if (!exists) return;
    const raf = requestAnimationFrame(() => {
      document.getElementById(`log-entry-${targetLogId}`)?.scrollIntoView({
        behavior: "smooth",
        block: "center",
      });
    });
    return () => {
      cancelAnimationFrame(raf);
    };
  }, [targetLogId, entries]);

  if (entries.length === 0) return null;

  async function confirmDelete() {
    if (!deleteTarget) return;
    setDeleting(true);
    try {
      await api.deleteEntry(deleteTarget.id);
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: ["media-entries", mediaItemId] }),
        queryClient.invalidateQueries({ queryKey: ["diary"] }),
        queryClient.invalidateQueries({ queryKey: ["entries"] }),
      ]);
      setDeleteTarget(null);
      onChanged?.();
    } finally {
      setDeleting(false);
    }
  }

  return (
    <div className="space-y-2.5">
      {entries.map((entry) => {
        const hasBody = Boolean(entry.body && entry.body.trim().length > 0);
        return (
          <div
            key={entry.id}
            id={`log-entry-${entry.id}`}
            className="group flex items-start justify-between gap-3 rounded-xl border border-[hsl(var(--border))] bg-[hsl(var(--card))] p-4 transition-colors hover:border-white/20"
          >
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

              <TagList tags={entry.tags} />
            </div>

            <div className="flex shrink-0 items-center gap-1 opacity-0 transition-opacity group-hover:opacity-100">
              <Tooltip content="Share Image" side="top">
                <Button
                  type="button"
                  variant="ghost"
                  size="icon"
                  className="h-7 w-7"
                  aria-label={`Share image for ${title}`}
                  onClick={() => setShareTarget(entry)}
                >
                  <Share2 className="h-3.5 w-3.5" />
                </Button>
              </Tooltip>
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
                  onClick={() => setDeleteTarget(entry)}
                >
                  <Trash2 className="h-3.5 w-3.5" />
                </Button>
              </Tooltip>
            </div>
          </div>
        );
      })}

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

      <ShareImageDialog
        open={shareTarget !== null}
        onOpenChange={(o) => {
          if (!o) setShareTarget(null);
        }}
        card={shareCard}
      />

      <DeleteConfirmDialog
        open={deleteTarget !== null}
        busy={deleting}
        title="Delete Entry?"
        description={`This will permanently remove this log for "${title}".`}
        deleteFilesLabel="Delete Entry"
        onOpenChange={(o) => {
          if (!o) setDeleteTarget(null);
        }}
        onDeleteFiles={confirmDelete}
      />
    </div>
  );
}
