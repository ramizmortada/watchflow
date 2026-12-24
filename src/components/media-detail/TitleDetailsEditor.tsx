import { useEffect, useRef } from "react";
import { PenSquare } from "lucide-react";
import { api } from "@/lib/api";
import { creditDraftsFromCredits } from "@/lib/people";
import { normalizeGenreNames } from "@/lib/genres";
import type {
  MediaCredit,
  MediaItem,
  UpdateMediaDetailsInput,
} from "@/types";
import {
  TitleDetailsForm,
  type TitleDetailsFormSubmit,
} from "@/components/TitleDetailsForm";

export interface TitleDetailsEditorProps {
  item: MediaItem;
  credits: MediaCredit[];
  mediaType: "movie" | "tv";
  posterUrl: string | null;
  onCancel: () => void;
  /** Called after a successful save and cache invalidation; exit edit mode. */
  onSaved: () => void | Promise<void>;
  /** Called after a poster change applied; refresh poster caches. */
  onPosterChanged: () => void | Promise<void>;
}

function errorMessage(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

/**
 * Inline title-page editor rendered in place of the hero while editing.
 * Uses the same form as the Add Title draft page; poster and detail changes
 * are saved together when Save Changes is clicked.
 */
export function TitleDetailsEditor({
  item,
  credits,
  mediaType,
  posterUrl,
  onCancel,
  onSaved,
  onPosterChanged,
}: TitleDetailsEditorProps) {
  const rootRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    rootRef.current?.scrollIntoView?.({ block: "start", behavior: "smooth" });
  }, []);

  const isManual = item.metadata_source === "manual";

  async function handleSubmit(values: TitleDetailsFormSubmit) {
    const input: UpdateMediaDetailsInput = {
      title: values.title,
      original_title: values.originalTitle,
      year: values.year,
      overview: values.overview,
      runtime: values.runtime,
      genres: values.genres,
      credits: values.credits,
      watch_url: values.watchUrl,
    };
    await api.updateMediaDetails(item.id, input);

    if (values.poster) {
      try {
        if (values.poster.kind === "tmdb") {
          if (item.tmdb_id == null) {
            throw new Error("This title isn't matched to TMDB yet.");
          }
          await api.setCustomPoster(
            item.id,
            item.tmdb_id,
            item.media_type,
            values.poster.value,
          );
        } else if (values.poster.kind === "url") {
          await api.setMediaPosterFromUrl(item.id, values.poster.value);
        } else {
          await api.setMediaPosterFromFile(item.id, values.poster.value);
        }
      } catch (posterErr) {
        throw new Error(
          `Details saved, but the poster couldn't be saved: ${errorMessage(posterErr)}`,
        );
      }
      await onPosterChanged();
    }

    await onSaved();
  }

  return (
    <div
      ref={rootRef}
      className="relative z-20 rounded-2xl border border-[hsl(var(--border))] bg-[hsl(var(--card))]"
    >
      <div className="p-6 md:p-8">
        <TitleDetailsForm
          mode="edit"
          mediaType={mediaType}
          fieldIdPrefix={`title-inline-${item.id}`}
          initialValues={{
            title: item.title,
            originalTitle: item.original_title ?? "",
            year: item.year,
            runtime: item.runtime,
            overview: item.overview ?? "",
            watchUrl: item.watch_url ?? "",
            genres: normalizeGenreNames(item.genres ?? []),
            credits: creditDraftsFromCredits(credits ?? []),
          }}
          initialPosterUrl={posterUrl}
          tmdbId={item.tmdb_id ?? null}
          submitLabel="Save Changes"
          busyLabel="Saving..."
          onSubmit={handleSubmit}
          onCancel={onCancel}
          intro={
            <div className="space-y-1">
              <div className="flex items-center gap-2">
                <PenSquare className="h-4 w-4 text-[hsl(var(--muted-foreground))]" />
                <h1 className="text-sm font-medium text-[hsl(var(--muted-foreground))]">
                  Edit Title Details
                </h1>
                <span className="text-xs text-[hsl(var(--muted-foreground))]/70">
                  {mediaType === "tv" ? "TV Show" : "Movie"}
                  {isManual ? " · Custom" : ""}
                </span>
              </div>
              <p className="text-xs leading-relaxed text-[hsl(var(--muted-foreground))]">
                {isManual
                  ? "Custom title: automatic updates leave these details alone. Fix Match replaces them with provider data."
                  : "Saving marks these details as manual, so future automatic updates skip this title."}
              </p>
            </div>
          }
        />
      </div>
    </div>
  );
}
