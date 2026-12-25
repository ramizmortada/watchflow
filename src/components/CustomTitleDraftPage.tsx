import { useEffect, useRef } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { api } from "@/lib/api";
import type { CreateCustomTitleInput } from "@/types";
import {
  TitleDetailsForm,
  type TitleDetailsFormSubmit,
} from "@/components/TitleDetailsForm";
import { showAppToast } from "@/components/ui/toast";

interface CustomTitleDraftPageProps {
  /** Prefill the title from the search / log sheet query. */
  initialTitle: string;
  onCancel: () => void;
  /** Called after the title (and poster) exist and caches refresh. */
  onCreated: (id: number) => void | Promise<void>;
  /** Open an existing duplicate instead of creating a new row. */
  onOpenExisting: (id: number) => void | Promise<void>;
}

const DRAFT_MEDIA_TYPE = "movie" as const;

function errorMessage(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

/** Full-page draft for a new custom (local) movie. */
export function CustomTitleDraftPage({
  initialTitle,
  onCancel,
  onCreated,
  onOpenExisting,
}: CustomTitleDraftPageProps) {
  const queryClient = useQueryClient();
  const rootRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    rootRef.current?.scrollIntoView?.({ block: "start" });
  }, []);

  async function invalidateAfterCreate(mediaId: number) {
    await Promise.all([
      queryClient.invalidateQueries({ queryKey: ["media-list"] }),
      queryClient.invalidateQueries({ queryKey: ["filter-options"] }),
      queryClient.invalidateQueries({ queryKey: ["media-detail", mediaId] }),
      queryClient.invalidateQueries({ queryKey: ["person"] }),
      queryClient.invalidateQueries({ queryKey: ["local-people-search"] }),
      queryClient.invalidateQueries({ queryKey: ["director-avatars"] }),
      queryClient.invalidateQueries({ queryKey: ["diary"] }),
      queryClient.invalidateQueries({ queryKey: ["entries"] }),
      queryClient.invalidateQueries({ queryKey: ["unified-diary"] }),
      queryClient.invalidateQueries({ queryKey: ["all-entries"] }),
      queryClient.invalidateQueries({ queryKey: ["custom-lists"] }),
      queryClient.invalidateQueries({ queryKey: ["lists-for-media"] }),
    ]);
  }

  async function handleSubmit(values: TitleDetailsFormSubmit) {
    const input: CreateCustomTitleInput = {
      title: values.title,
      media_type: DRAFT_MEDIA_TYPE,
      year: values.year,
      overview: values.overview,
      runtime: values.runtime,
      genres: values.genres,
      credits: values.credits,
      watch_url: values.watchUrl,
      letterboxd_url: values.letterboxdUrl,
    };
    const id = await api.createCustomTitle(input);

    if (values.poster) {
      try {
        if (values.poster.kind === "url") {
          await api.setMediaPosterFromUrl(id, values.poster.value);
        } else if (values.poster.kind === "file") {
          await api.setMediaPosterFromFile(id, values.poster.value);
        } else {
          showAppToast({
            message:
              "Title created. TMDB posters need a TMDB match, so no poster was applied.",
            variant: "error",
            durationMs: 7000,
          });
        }
      } catch (posterErr) {
        showAppToast({
          message: `Title created, but the poster couldn't be saved: ${errorMessage(posterErr)}`,
          variant: "error",
          durationMs: 8000,
        });
      }
    }

    // New titles stay untracked: the user logs or sets a status later.
    await invalidateAfterCreate(id);
    await onCreated(id);
  }

  return (
    <div ref={rootRef} className="mx-auto max-w-5xl px-6 py-6 md:px-10 md:py-8">
      <TitleDetailsForm
        mode="create"
        mediaType={DRAFT_MEDIA_TYPE}
        fieldIdPrefix="custom-title"
        initialValues={{ title: initialTitle }}
        submitLabel="Add Title"
        busyLabel="Adding..."
        onSubmit={handleSubmit}
        onCancel={onCancel}
        checkDuplicates={(title, year) =>
          api.findDuplicateTitles(title, DRAFT_MEDIA_TYPE, year)
        }
        onOpenExisting={onOpenExisting}
      />
    </div>
  );
}
