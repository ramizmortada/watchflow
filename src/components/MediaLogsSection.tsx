import { useEffect, useMemo, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import {
  Edit3,
  Share2,
  Trash2,
} from "lucide-react";
import { api } from "@/lib/api";
import type { DiaryEntryItem, Entry, Tier, TrackStatus } from "@/types";
import { Button } from "@/components/ui/button";
import { Tooltip } from "@/components/ui/tooltip";
import { EntryCard } from "@/components/EntryCard";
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
    // Same narrow centered column as the Entries page feed, so the cards keep
    // the same width here as they have there.
    <div className="mx-auto w-full max-w-xl space-y-4">
      {entries.map((entry) => {
        // The title page's Entries tab reuses the Entries page card, filling
        // in the title fields the membership query does not carry.
        const cardItem: DiaryEntryItem = {
          id: entry.id,
          media_item_id: entry.media_item_id,
          media_exists: true,
          media_type: mediaType,
          title,
          year,
          poster_local_path: posterLocalPath,
          status: entry.status,
          logged_date: entry.logged_date,
          date_precision: entry.date_precision,
          is_rewatch: entry.is_rewatch,
          tier: entry.tier,
          body: entry.body,
          is_review: entry.is_review,
          has_spoilers: entry.has_spoilers,
          tags: entry.tags ?? [],
          entry_kind: entry.entry_kind,
          created_at: entry.created_at,
          updated_at: entry.updated_at,
        };
        return (
          <div key={entry.id} id={`log-entry-${entry.id}`}>
            <EntryCard
              item={cardItem}
              // Already on the title page: clicking the card brings this
              // entry back into view instead of navigating away.
              onOpen={(_, entryId) => {
                if (entryId == null) return;
                document
                  .getElementById(`log-entry-${entryId}`)
                  ?.scrollIntoView({ behavior: "smooth", block: "center" });
              }}
              actions={
                <>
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
                </>
              }
            />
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
