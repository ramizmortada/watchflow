import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { useQuery } from "@tanstack/react-query";
import {
  Image as ImageIcon,
  Link2,
  Loader2,
  Plus,
  Save,
  TriangleAlert,
  X,
} from "lucide-react";
import { api, localImageUrl } from "@/lib/api";
import {
  creditInputsFromDrafts,
  validateCreditDrafts,
  type CreditDraft,
} from "@/lib/people";
import {
  applyFetchedMetadata,
  fetchedFieldLabel,
  letterboxdFilmUrlFrom,
  parseOptionalLetterboxdUrl,
  parseOptionalRuntime,
  parseOptionalWatchUrl,
  parseOptionalYear,
  summarizeFetchedMetadata,
  type FetchedField,
  type FetchedUrlMetadata,
} from "@/lib/titleMetadata";
import { normalizeGenreNames, officialGenreOptions } from "@/lib/genres";
import { validatePosterUrl } from "@/lib/posterSource";
import type { CreditInput, DuplicateTitleMatch } from "@/types";
import { CreditEditor } from "@/components/CreditEditor";
import { PosterSourceFields } from "@/components/PosterSourceFields";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { GenreMultiSelect } from "@/components/ui/genre-multi-select";
import { YearDecadePicker } from "@/components/ui/year-decade-picker";

export type PendingPoster =
  | { kind: "url"; value: string }
  | { kind: "file"; value: string }
  | { kind: "tmdb"; value: string };

export interface TitleFormInitialValues {
  title?: string;
  originalTitle?: string;
  year?: number | null;
  runtime?: number | null;
  overview?: string | null;
  watchUrl?: string | null;
  /** Letterboxd film page link (separate from "Where to watch"). */
  letterboxdUrl?: string | null;
  genres?: string[];
  credits?: CreditDraft[];
}

/** Validated form values handed to the page that saves the title. */
export interface TitleDetailsFormSubmit {
  title: string;
  originalTitle: string | null;
  year: number | null;
  overview: string | null;
  runtime: number | null;
  genres: string[];
  credits: CreditInput[];
  watchUrl: string | null;
  letterboxdUrl: string | null;
  poster: PendingPoster | null;
}

export interface TitleDetailsFormProps {
  /** Create shows duplicate handling and Add; edit shows Original title and Save. */
  mode: "create" | "edit";
  mediaType: "movie" | "tv";
  /** Prefix for input ids so the draft and inline editor stay unique. */
  fieldIdPrefix: string;
  initialValues?: TitleFormInitialValues;
  /** Existing poster shown in edit mode until a new one is selected. */
  initialPosterUrl?: string | null;
  /** Existing TMDB match; enables the TMDB poster tab in edit mode. */
  tmdbId?: number | null;
  submitLabel: string;
  busyLabel: string;
  /** Save the validated values; throw to show the message in the form. */
  onSubmit: (values: TitleDetailsFormSubmit) => Promise<void>;
  onCancel: () => void;
  /** Create mode only: look up an existing title with the same name/year. */
  checkDuplicates?: (
    title: string,
    year: number | null,
  ) => Promise<DuplicateTitleMatch[]>;
  /** Create mode only: open the matching existing title instead. */
  onOpenExisting?: (id: number) => void | Promise<void>;
  /** Optional heading slot above the form column (the inline editor's label). */
  intro?: ReactNode;
}

function errorMessage(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

function initialYearInput(year: number | null | undefined): string {
  return year && year > 0 ? String(year) : "";
}

function initialRuntimeInput(runtime: number | null | undefined): string {
  return runtime && runtime > 0 ? String(runtime) : "";
}

/**
 * Shared add/edit title form: fetch from a link, poster, details, genres and
 * credits. Poster and metadata changes are only applied when the page saves,
 * so the draft page and the inline editor behave the same way.
 */
export function TitleDetailsForm({
  mode,
  mediaType,
  fieldIdPrefix,
  initialValues,
  initialPosterUrl = null,
  tmdbId = null,
  submitLabel,
  busyLabel,
  onSubmit,
  onCancel,
  checkDuplicates,
  onOpenExisting,
  intro,
}: TitleDetailsFormProps) {
  const fieldId = (name: string) => `${fieldIdPrefix}-${name}`;

  const [title, setTitle] = useState(initialValues?.title ?? "");
  const [originalTitle, setOriginalTitle] = useState(
    initialValues?.originalTitle ?? "",
  );
  const [yearInput, setYearInput] = useState(() =>
    initialYearInput(initialValues?.year),
  );
  const [runtimeInput, setRuntimeInput] = useState(() =>
    initialRuntimeInput(initialValues?.runtime),
  );
  const [overview, setOverview] = useState(initialValues?.overview ?? "");
  const [genres, setGenres] = useState<string[]>(() =>
    normalizeGenreNames(initialValues?.genres ?? []),
  );
  const [credits, setCredits] = useState<CreditDraft[]>(
    () => initialValues?.credits ?? [],
  );
  const [watchUrlInput, setWatchUrlInput] = useState(
    initialValues?.watchUrl ?? "",
  );
  const [letterboxdUrlInput, setLetterboxdUrlInput] = useState(
    initialValues?.letterboxdUrl ?? "",
  );

  const [pendingPoster, setPendingPoster] = useState<PendingPoster | null>(null);
  const [posterUrlInput, setPosterUrlInput] = useState("");
  const [posterPreviewFailed, setPosterPreviewFailed] = useState(false);
  const [posterSourceReset, setPosterSourceReset] = useState(0);
  const [posterPrefill, setPosterPrefill] = useState<{
    url: string;
    nonce: number;
  } | null>(null);
  const posterPrefillNonceRef = useRef(0);

  // Edit mode starts with the saved Letterboxd link so it can be fetched again.
  const [fetchUrl, setFetchUrl] = useState(initialValues?.letterboxdUrl ?? "");
  const [fetchingMeta, setFetchingMeta] = useState(false);
  const [fetchError, setFetchError] = useState<string | null>(null);
  const [fetchedMeta, setFetchedMeta] = useState<FetchedUrlMetadata | null>(
    null,
  );
  const [fetchedSourceUrl, setFetchedSourceUrl] = useState<string | null>(null);
  const [metaFilled, setMetaFilled] = useState<FetchedField[]>([]);

  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [submitDuplicates, setSubmitDuplicates] = useState<
    DuplicateTitleMatch[] | null
  >(null);
  const [dupLookup, setDupLookup] = useState<{
    title: string;
    year: number | null;
  }>({ title: "", year: null });

  const mountedRef = useRef(true);
  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  const genreOptions = useMemo(() => officialGenreOptions(), []);

  const fetchedSummary = useMemo(
    () =>
      fetchedMeta
        ? summarizeFetchedMetadata(fetchedMeta, mediaType, fetchedSourceUrl)
        : [],
    [fetchedMeta, mediaType, fetchedSourceUrl],
  );

  const yearParsed = parseOptionalYear(yearInput);
  const yearValue = yearParsed.error ? null : yearParsed.value;

  // ----- Duplicate handling (create mode) ---------------------------------
  useEffect(() => {
    setSubmitDuplicates(null);
  }, [title, yearInput]);

  useEffect(() => {
    if (!checkDuplicates) return;
    const timer = setTimeout(() => {
      setDupLookup({ title: title.trim(), year: yearValue });
    }, 350);
    return () => clearTimeout(timer);
  }, [title, yearValue, checkDuplicates]);

  const duplicatesLookupCurrent =
    dupLookup.title.toLowerCase() === title.trim().toLowerCase() &&
    dupLookup.year === yearValue &&
    !yearParsed.error;

  const duplicatesQuery = useQuery({
    queryKey: [
      "duplicate-titles",
      dupLookup.title.toLowerCase(),
      mediaType,
      dupLookup.year,
    ],
    queryFn: () => checkDuplicates!(dupLookup.title, dupLookup.year),
    enabled: Boolean(checkDuplicates) && dupLookup.title.length > 0,
    staleTime: 5_000,
  });

  const liveDuplicates =
    checkDuplicates && duplicatesLookupCurrent && duplicatesQuery.data
      ? duplicatesQuery.data
      : [];
  const duplicates =
    submitDuplicates && submitDuplicates.length > 0
      ? submitDuplicates
      : liveDuplicates;

  // ----- Poster ------------------------------------------------------------
  const pendingPosterPreviewSrc = pendingPoster
    ? pendingPoster.kind === "url"
      ? pendingPoster.value
      : pendingPoster.kind === "file"
        ? localImageUrl(pendingPoster.value)
        : null
    : null;
  const posterPreviewSrc = pendingPoster
    ? pendingPosterPreviewSrc ?? initialPosterUrl
    : initialPosterUrl;

  useEffect(() => {
    setPosterPreviewFailed(false);
  }, [posterPreviewSrc]);

  // The Poster section sits above Title and drives the poster preview, so a
  // valid image link becomes the pending poster as soon as it is typed. A
  // blank link leaves an uploaded file poster untouched.
  function handlePosterUrlChange(value: string) {
    setPosterUrlInput(value);
    const valid = validatePosterUrl(value).url;
    setPendingPoster((prev) => {
      if (valid) return { kind: "url", value: valid };
      return prev?.kind === "file" || prev?.kind === "tmdb" ? prev : null;
    });
  }

  function clearPendingPoster() {
    setPendingPoster(null);
    setPosterUrlInput("");
    setPosterPrefill(null);
    setPosterSourceReset((n) => n + 1);
  }

  function removeGenre(name: string) {
    setGenres((prev) =>
      prev.filter((g) => g.toLowerCase() !== name.toLowerCase()),
    );
  }

  // ----- Fetch from link ---------------------------------------------------
  async function handleFetchMetadata() {
    if (fetchingMeta) return;
    const url = fetchUrl.trim();
    setFetchError(null);
    if (!url) {
      setFetchError("Paste a link first.");
      return;
    }
    setFetchingMeta(true);
    setFetchedMeta(null);
    setFetchedSourceUrl(null);
    setMetaFilled([]);
    try {
      const fetched = await api.fetchUrlMetadata(url);
      if (!mountedRef.current) return;
      const result = applyFetchedMetadata(
        {
          title,
          yearInput,
          runtimeInput,
          overview,
          genres,
          mediaType,
          credits,
          posterUrlInput,
          watchUrlInput,
        },
        fetched,
        url,
      );
      setTitle(result.form.title);
      setYearInput(result.form.yearInput);
      setRuntimeInput(result.form.runtimeInput);
      setOverview(result.form.overview);
      setGenres(result.form.genres);
      setCredits(result.form.credits);
      setPosterUrlInput(result.form.posterUrlInput);
      setWatchUrlInput(result.form.watchUrlInput);
      // Fetching a Letterboxd film page also remembers that page as the
      // title's Letterboxd link (other sources leave it untouched).
      const fetchedLetterboxd = letterboxdFilmUrlFrom(url);
      if (fetchedLetterboxd) setLetterboxdUrlInput(fetchedLetterboxd);
      if (result.posterUrl) {
        setPendingPoster({ kind: "url", value: result.posterUrl });
        posterPrefillNonceRef.current += 1;
        setPosterPrefill({
          url: result.posterUrl,
          nonce: posterPrefillNonceRef.current,
        });
        setPosterSourceReset((n) => n + 1);
      }
      setFetchedMeta(fetched);
      setFetchedSourceUrl(url);
      setMetaFilled(result.filled);
    } catch (err) {
      if (!mountedRef.current) return;
      setFetchError(errorMessage(err));
    } finally {
      if (mountedRef.current) setFetchingMeta(false);
    }
  }

  // ----- Submit ------------------------------------------------------------
  async function handleSubmit() {
    if (saving) return;
    setError(null);
    const cleanTitle = title.trim();
    if (!cleanTitle) {
      setError("Title is required.");
      return;
    }
    const yearCheck = parseOptionalYear(yearInput);
    if (yearCheck.error) {
      setError(yearCheck.error);
      return;
    }
    const runtimeCheck = parseOptionalRuntime(runtimeInput);
    if (runtimeCheck.error) {
      setError(runtimeCheck.error);
      return;
    }
    const watchCheck = parseOptionalWatchUrl(watchUrlInput);
    if (watchCheck.error) {
      setError(watchCheck.error);
      return;
    }
    const letterboxdCheck = parseOptionalLetterboxdUrl(letterboxdUrlInput);
    if (letterboxdCheck.error) {
      setError(letterboxdCheck.error);
      return;
    }
    const creditsError = validateCreditDrafts(credits);
    if (creditsError) {
      setError(creditsError);
      return;
    }
    const creditInputs: CreditInput[] = creditInputsFromDrafts(credits);

    setSaving(true);
    try {
      if (checkDuplicates) {
        const dupes = await checkDuplicates(cleanTitle, yearCheck.value);
        if (dupes.length > 0) {
          setSubmitDuplicates(dupes);
          return;
        }
      }
      const values: TitleDetailsFormSubmit = {
        title: cleanTitle,
        originalTitle: originalTitle.trim() || null,
        year: yearCheck.value,
        overview: overview.trim() || null,
        runtime: runtimeCheck.value,
        genres: normalizeGenreNames(genres),
        credits: creditInputs,
        watchUrl: watchCheck.value,
        letterboxdUrl: letterboxdCheck.value,
        poster: pendingPoster,
      };
      await onSubmit(values);
    } catch (err) {
      if (mountedRef.current) setError(errorMessage(err));
    } finally {
      if (mountedRef.current) setSaving(false);
    }
  }

  const busy = saving;
  const isCreate = mode === "create";
  const showInitialPosterNote = Boolean(initialPosterUrl);
  const posterNote = pendingPoster
    ? `Poster selected. It will be downloaded and saved when you click ${submitLabel}.`
    : showInitialPosterNote && !isCreate
      ? "Current poster. Paste an image link or switch to Upload in the Poster section to change it."
      : "No poster yet. Paste an image link or upload one in the Poster section, or add it later from the title page.";

  return (
    <div className="flex flex-col gap-8 md:flex-row md:items-start">
      {/* Poster preview */}
      <aside className="w-full space-y-2 md:w-44 md:shrink-0">
        <div className="aspect-[2/3] w-44 max-w-full overflow-hidden rounded-xl border border-[hsl(var(--border))] bg-zinc-900 shadow-2xl">
          {posterPreviewSrc && !posterPreviewFailed ? (
            <img
              src={posterPreviewSrc}
              alt=""
              className="h-full w-full object-cover"
              onError={() => setPosterPreviewFailed(true)}
            />
          ) : posterPreviewFailed ? (
            <div className="flex h-full items-center justify-center px-3 text-center text-[11px] text-[hsl(var(--muted-foreground))]">
              Preview unavailable
            </div>
          ) : (
            <div className="flex h-full items-center justify-center text-[hsl(var(--muted-foreground))]">
              <ImageIcon className="h-10 w-10" />
            </div>
          )}
        </div>
        <p className="text-[11px] leading-relaxed text-[hsl(var(--muted-foreground))]">
          {posterNote}
        </p>
      </aside>

      {/* Form */}
      <div className="min-w-0 flex-1 space-y-6">
        {intro}

        {/* Fetch from link */}
        <div className="space-y-2">
          <form
            onSubmit={(e) => {
              e.preventDefault();
              void handleFetchMetadata();
            }}
            className="flex flex-wrap items-center gap-2"
          >
            <Input
              value={fetchUrl}
              onChange={(e) => {
                setFetchUrl(e.target.value);
                setFetchError(null);
              }}
              placeholder="Paste a YouTube or page link to fill details..."
              aria-label="URL to fetch details from"
              autoComplete="off"
              disabled={fetchingMeta}
              className="min-w-48 flex-1"
            />
            <Button
              type="submit"
              variant="secondary"
              size="sm"
              disabled={fetchingMeta || !fetchUrl.trim()}
            >
              {fetchingMeta ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
              ) : (
                <Link2 className="h-3.5 w-3.5" />
              )}
              {fetchingMeta ? "Fetching..." : "Fetch"}
            </Button>
          </form>
          <p className="text-xs leading-relaxed text-[hsl(var(--muted-foreground))]">
            Reads the public page for a title, overview, year, runtime, genres,
            director, cast, poster link and author. Fetched values replace what
            is in the form, including Where to watch; nothing is saved until you
            click {submitLabel}.
          </p>
          {fetchError && (
            <p
              role="alert"
              className="rounded-lg border border-red-500/30 bg-red-500/10 px-3 py-2 text-xs text-red-400"
            >
              {fetchError}
            </p>
          )}
          {fetchedMeta && !fetchingMeta && (
            <div className="space-y-1 text-xs">
              {fetchedSummary.length > 0 ? (
                <>
                  <p className="font-medium text-[hsl(var(--muted-foreground))]">
                    Found on the page
                  </p>
                  <ul className="space-y-0.5 text-[hsl(var(--muted-foreground))]">
                    {fetchedSummary.map((line) => (
                      <li key={line} className="break-words">
                        {line}
                      </li>
                    ))}
                  </ul>
                </>
              ) : (
                <p className="text-[hsl(var(--muted-foreground))]">
                  The page loaded, but no title or details were found.
                </p>
              )}
              {metaFilled.length > 0 && (
                <p className="text-emerald-400">
                  Replaced:{" "}
                  {metaFilled
                    .map((field) => fetchedFieldLabel(field, mediaType))
                    .join(", ")}
                </p>
              )}
              {fetchedSummary.length > 0 && metaFilled.length === 0 && (
                <p className="text-[hsl(var(--muted-foreground))]">
                  Nothing in the form was changed.
                </p>
              )}
            </div>
          )}
        </div>

        {/* Poster: paste a link or upload; the active tab applies on its own */}
        <div className="space-y-2">
          <div className="flex flex-wrap items-start justify-between gap-2">
            <div>
              <h2 className="text-sm font-medium">Poster</h2>
              <p className="text-xs leading-relaxed text-[hsl(var(--muted-foreground))]">
                Optional. Paste an image link, or switch to Upload to pick an
                image from your computer. The poster is saved when you click{" "}
                {submitLabel}.
              </p>
            </div>
            {pendingPoster && (
              <Button
                type="button"
                variant="ghost"
                size="sm"
                onClick={clearPendingPoster}
                title="Remove the selected poster"
              >
                <X className="h-3.5 w-3.5" />
                Remove poster
              </Button>
            )}
          </div>
          <PosterSourceFields
            resetKey={`${fieldIdPrefix}-poster-${posterSourceReset}`}
            tmdbId={tmdbId}
            mediaType={mediaType}
            active
            hidePreviews
            hideTmdbTab={tmdbId == null}
            autoApply
            prefillUrl={posterPrefill}
            onUrlInputChange={handlePosterUrlChange}
            onApplyTmdb={async (filePath) => {
              setPendingPoster({ kind: "tmdb", value: filePath });
            }}
            onApplyUrl={async (url) => {
              handlePosterUrlChange(url);
            }}
            onApplyFile={async (path) => {
              // An uploaded file replaces any image link typed before.
              setPosterUrlInput("");
              setPendingPoster({ kind: "file", value: path });
            }}
            onApplied={() => {}}
          />
        </div>

        {isCreate ? (
          <div className="space-y-1.5">
            <label
              htmlFor={fieldId("title")}
              className="text-xs font-medium text-[hsl(var(--muted-foreground))]"
            >
              Title <span className="text-red-400">*</span>
            </label>
            <Input
              id={fieldId("title")}
              value={title}
              onChange={(e) => setTitle(e.target.value)}
              placeholder="Title"
              autoComplete="off"
            />
          </div>
        ) : (
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <div className="space-y-1.5">
              <label
                htmlFor={fieldId("title")}
                className="text-xs font-medium text-[hsl(var(--muted-foreground))]"
              >
                Title <span className="text-red-400">*</span>
              </label>
              <Input
                id={fieldId("title")}
                value={title}
                onChange={(e) => setTitle(e.target.value)}
                placeholder="Title"
                autoComplete="off"
                autoFocus
              />
            </div>
            <div className="space-y-1.5">
              <label
                htmlFor={fieldId("original-title")}
                className="text-xs font-medium text-[hsl(var(--muted-foreground))]"
              >
                Original title
              </label>
              <Input
                id={fieldId("original-title")}
                value={originalTitle}
                onChange={(e) => setOriginalTitle(e.target.value)}
                placeholder="Original title (optional)"
                autoComplete="off"
              />
            </div>
          </div>
        )}

        <div className="grid grid-cols-2 gap-3">
          <div className="space-y-1.5">
            <label className="text-xs font-medium text-[hsl(var(--muted-foreground))]">
              Year
            </label>
            <YearDecadePicker
              value={yearInput}
              onChange={setYearInput}
              mode="single"
              align="left"
            />
          </div>
          <div className="space-y-1.5">
            <label
              htmlFor={fieldId("runtime")}
              className="text-xs font-medium text-[hsl(var(--muted-foreground))]"
            >
              Runtime (minutes)
            </label>
            <Input
              id={fieldId("runtime")}
              value={runtimeInput}
              onChange={(e) => setRuntimeInput(e.target.value)}
              placeholder="e.g. 95"
              inputMode="numeric"
              autoComplete="off"
            />
          </div>
        </div>

        <div className="space-y-1.5">
          <label
            htmlFor={fieldId("watch-url")}
            className="text-xs font-medium text-[hsl(var(--muted-foreground))]"
          >
            Where to watch
          </label>
          <Input
            id={fieldId("watch-url")}
            value={watchUrlInput}
            onChange={(e) => setWatchUrlInput(e.target.value)}
            placeholder="https://..."
            type="url"
            autoComplete="off"
          />
          <p className="text-xs leading-relaxed text-[hsl(var(--muted-foreground))]">
            Optional link shown as a Watch button on the title page. Fetching
            from a link replaces it.
          </p>
        </div>

        <div className="space-y-1.5">
          <label
            htmlFor={fieldId("letterboxd-url")}
            className="text-xs font-medium text-[hsl(var(--muted-foreground))]"
          >
            Letterboxd link
          </label>
          <Input
            id={fieldId("letterboxd-url")}
            value={letterboxdUrlInput}
            onChange={(e) => setLetterboxdUrlInput(e.target.value)}
            placeholder="https://letterboxd.com/film/..."
            type="url"
            autoComplete="off"
          />
          <p className="text-xs leading-relaxed text-[hsl(var(--muted-foreground))]">
            Optional link shown as a Letterboxd button on the title page. Kept
            separate from Where to watch; fetching a Letterboxd film link fills
            it.
          </p>
        </div>

        <div className="space-y-1.5">
          <label
            htmlFor={fieldId("overview")}
            className="text-xs font-medium text-[hsl(var(--muted-foreground))]"
          >
            Overview
          </label>
          <textarea
            id={fieldId("overview")}
            value={overview}
            onChange={(e) => setOverview(e.target.value)}
            placeholder="What is this title about? (optional)"
            rows={4}
            className="flex w-full rounded-lg border border-[hsl(var(--border))] bg-[hsl(var(--card))] px-3 py-2 text-sm text-[hsl(var(--foreground))] placeholder:text-[hsl(var(--muted-foreground))] transition-colors duration-150 focus:border-white/25 focus:outline-none resize-y"
          />
        </div>

        <div className="space-y-1.5">
          <span className="text-xs font-medium text-[hsl(var(--muted-foreground))]">
            Genres
          </span>
          <div className="flex flex-wrap items-center gap-2">
            <GenreMultiSelect
              selected={genres}
              onChange={(next) => setGenres(normalizeGenreNames(next))}
              options={genreOptions}
              align="left"
              title="Genres"
              allLabel="Select genres"
              hideCounts
            />
            <span className="text-xs text-[hsl(var(--muted-foreground))]">
              {genres.length > 0
                ? `${genres.length} selected`
                : "Pick one or more official genres"}
            </span>
          </div>
          {genres.length > 0 && (
            <div className="flex flex-wrap gap-1.5 pt-0.5">
              {genres.map((genre) => (
                <button
                  key={genre}
                  type="button"
                  onClick={() => removeGenre(genre)}
                  title={`Remove ${genre}`}
                  className="inline-flex items-center gap-1 rounded-md border border-[hsl(var(--border))] bg-[hsl(var(--background))]/70 px-2 py-0.5 text-[11px] hover:border-red-500/40 hover:text-red-300 cursor-pointer"
                >
                  {genre}
                  <X className="h-3 w-3" />
                </button>
              ))}
            </div>
          )}
        </div>

        <div className="space-y-2 border-t border-[hsl(var(--border))] pt-5">
          <div>
            <h2 className="text-sm font-medium">Credits</h2>
            <p className="text-xs leading-relaxed text-[hsl(var(--muted-foreground))]">
              Add directors, creators, writers, producers, actors, composers or
              other crew. Person order sets the cast order shown on the title
              page.
            </p>
          </div>
          <CreditEditor drafts={credits} onChange={setCredits} />
        </div>

        {duplicates.length > 0 && (
          <div
            role="alert"
            className="rounded-lg border border-amber-500/30 bg-amber-500/10 px-3 py-2.5 text-xs text-amber-200"
          >
            <p className="flex items-center gap-1.5 font-medium">
              <TriangleAlert className="h-3.5 w-3.5" />
              This title is already in your library.
            </p>
            <ul className="mt-1.5 space-y-1.5">
              {duplicates.map((match) => (
                <li
                  key={match.id}
                  className="flex flex-wrap items-center justify-between gap-2"
                >
                  <span className="min-w-0 truncate">
                    {match.title}
                    {match.year ? ` (${match.year})` : ""} ·{" "}
                    {match.media_type === "tv" ? "TV Show" : "Movie"}
                    <Badge variant="outline" className="ml-1.5 text-[10px]">
                      {match.metadata_source === "manual"
                        ? "Custom"
                        : "Library"}
                    </Badge>
                  </span>
                  {onOpenExisting && (
                    <Button
                      type="button"
                      size="sm"
                      variant="secondary"
                      onClick={() => void onOpenExisting(match.id)}
                    >
                      Open existing title
                    </Button>
                  )}
                </li>
              ))}
            </ul>
            <p className="mt-1.5 text-amber-200/80">
              Change the title or year to create a separate entry.
            </p>
          </div>
        )}

        {error && (
          <p
            role="alert"
            className="rounded-lg border border-red-500/30 bg-red-500/10 px-3 py-2 text-xs text-red-400"
          >
            {error}
          </p>
        )}

        <div className="flex flex-wrap items-center justify-end gap-2 border-t border-[hsl(var(--border))] pt-5">
          <Button
            type="button"
            variant="outline"
            onClick={onCancel}
            disabled={busy}
          >
            Cancel
          </Button>
          <Button
            type="button"
            onClick={() => void handleSubmit()}
            disabled={busy || !title.trim() || duplicates.length > 0}
          >
            {saving ? (
              <Loader2 className="h-4 w-4 animate-spin" />
            ) : isCreate ? (
              <Plus className="h-4 w-4" />
            ) : (
              <Save className="h-4 w-4" />
            )}
            {saving ? busyLabel : submitLabel}
          </Button>
        </div>
      </div>
    </div>
  );
}
