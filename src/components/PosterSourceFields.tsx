import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { useQuery } from "@tanstack/react-query";
import { open as openDialog } from "@tauri-apps/plugin-dialog";
import { Film, Image as ImageIcon, Loader2, Upload } from "lucide-react";
import { api, localImageUrl } from "@/lib/api";
import {
  POSTER_IMAGE_EXTENSIONS,
  validatePosterUrl,
} from "@/lib/posterSource";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { cn } from "@/lib/utils";

type PosterSourceTab = "tmdb" | "url" | "upload";

export interface PosterSourceFieldsProps {
  /** Changes reset the active tab, inputs, selected file and error. */
  resetKey: string | number;
  /** TMDB id when the title is matched; null disables the TMDB tab. */
  tmdbId: number | null;
  mediaType: string;
  /** Whether the surrounding dialog is open (controls TMDB fetching/reset). */
  active?: boolean;
  onApplyTmdb: (filePath: string) => Promise<void>;
  onApplyUrl: (url: string) => Promise<void>;
  onApplyFile: (path: string) => Promise<void>;
  /** Called after a successful apply; the parent decides whether to close. */
  onApplied: () => void | Promise<void>;
  /** Poster URL fetched from a page; a new nonce switches to the URL tab and fills it. */
  prefillUrl?: { url: string; nonce: number } | null;
  /** Mirrors the Image URL field so the parent can avoid overwriting typed values. */
  onUrlInputChange?: (value: string) => void;
  /** Hide the built-in URL and file previews when the parent already shows one. */
  hidePreviews?: boolean;
  /** Hide the Image URL tab (the parent shows its own image URL field). */
  hideUrlTab?: boolean;
  /** Hide the TMDB tab (custom titles are local, so there is no TMDB match). */
  hideTmdbTab?: boolean;
  /**
   * Apply without an action button: a valid image URL applies as it is typed
   * and a picked upload file applies immediately. For drafts where applying
   * only updates the form and nothing is saved until the parent submits.
   */
  autoApply?: boolean;
}

function defaultTab(
  tmdbId: number | null,
  hideUrlTab: boolean,
  hideTmdbTab: boolean,
): PosterSourceTab {
  if (tmdbId != null && !hideTmdbTab) return "tmdb";
  return hideUrlTab ? "upload" : "url";
}

export function PosterSourceFields({
  resetKey,
  tmdbId,
  mediaType,
  active = true,
  onApplyTmdb,
  onApplyUrl,
  onApplyFile,
  onApplied,
  prefillUrl = null,
  onUrlInputChange,
  hidePreviews = false,
  hideUrlTab = false,
  hideTmdbTab = false,
  autoApply = false,
}: PosterSourceFieldsProps) {
  const [tab, setTab] = useState<PosterSourceTab>(() =>
    defaultTab(tmdbId, hideUrlTab, hideTmdbTab),
  );
  const [applyingKey, setApplyingKey] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [urlInput, setUrlInput] = useState("");
  const [urlPreviewFailed, setUrlPreviewFailed] = useState(false);
  const [filePath, setFilePath] = useState<string | null>(null);
  const [filePreviewFailed, setFilePreviewFailed] = useState(false);
  const appliedPrefillNonceRef = useRef<number | null>(null);
  const onUrlInputChangeRef = useRef(onUrlInputChange);
  onUrlInputChangeRef.current = onUrlInputChange;
  const busy = applyingKey !== null;

  useEffect(() => {
    if (!active) return;
    setTab(defaultTab(tmdbId, hideUrlTab, hideTmdbTab));
    setApplyingKey(null);
    setError(null);
    setUrlInput("");
    onUrlInputChangeRef.current?.("");
    setUrlPreviewFailed(false);
    setFilePath(null);
    setFilePreviewFailed(false);
    appliedPrefillNonceRef.current = null;
  }, [resetKey, active, tmdbId, hideUrlTab, hideTmdbTab]);

  // Declared after the reset effect so a fetched poster URL survives a fresh
  // mount (e.g. expanding the poster section in edit mode).
  useEffect(() => {
    if (!active || !prefillUrl || hideUrlTab) return;
    if (appliedPrefillNonceRef.current === prefillUrl.nonce) return;
    appliedPrefillNonceRef.current = prefillUrl.nonce;
    setTab("url");
    setUrlInput(prefillUrl.url);
    onUrlInputChangeRef.current?.(prefillUrl.url);
    setUrlPreviewFailed(false);
    setError(null);
  }, [active, prefillUrl, hideUrlTab]);

  useEffect(() => {
    if ((tmdbId == null || hideTmdbTab) && tab === "tmdb") {
      setTab(defaultTab(tmdbId, hideUrlTab, hideTmdbTab));
    }
  }, [tmdbId, tab, hideUrlTab, hideTmdbTab]);

  const { data: posters = [], isLoading } = useQuery({
    queryKey: ["tmdb-posters", tmdbId, mediaType],
    queryFn: () => api.getTmdbPosters(tmdbId!, mediaType),
    enabled: active && tab === "tmdb" && tmdbId != null && !hideTmdbTab,
  });

  const urlCheck = useMemo(() => validatePosterUrl(urlInput), [urlInput]);
  const filePreview = useMemo(
    () => (filePath ? localImageUrl(filePath) : null),
    [filePath],
  );

  async function runApply(key: string, run: () => Promise<void>) {
    setApplyingKey(key);
    setError(null);
    try {
      await run();
      await onApplied();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setApplyingKey(null);
    }
  }

  function handleSelectTmdb(filePath: string) {
    if (tmdbId == null || busy) return;
    void runApply(`tmdb:${filePath}`, () => onApplyTmdb(filePath));
  }

  function submitUrl() {
    if (busy) return;
    const check = validatePosterUrl(urlInput);
    if (!check.url) {
      setError(check.error);
      return;
    }
    void runApply("url", () => onApplyUrl(check.url as string));
  }

  function handleUrlSubmit(e: React.FormEvent) {
    e.preventDefault();
    submitUrl();
  }

  function submitFile() {
    if (!filePath || busy) return;
    void runApply("file", () => onApplyFile(filePath));
  }

  async function handlePickFile() {
    if (busy) return;
    try {
      const selected = await openDialog({
        multiple: false,
        directory: false,
        title: "Choose Poster Image",
        filters: [
          { name: "Images", extensions: [...POSTER_IMAGE_EXTENSIONS] },
        ],
      });
      if (typeof selected === "string" && selected.trim()) {
        setFilePath(selected);
        setFilePreviewFailed(false);
        setError(null);
        if (autoApply) {
          void runApply("file", () => onApplyFile(selected));
        }
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  }

  const tabs: Array<{
    id: PosterSourceTab;
    label: string;
    icon: ReactNode;
    disabled?: boolean;
    title?: string;
  }> = [
    {
      id: "tmdb",
      label: "TMDB",
      icon: <Film className="h-3.5 w-3.5" />,
      disabled: tmdbId == null,
      title:
        tmdbId == null
          ? "Match this title on TMDB to pick TMDB posters"
          : "Pick an alternate poster from TMDB",
    },
    {
      id: "url",
      label: "Image URL",
      icon: <ImageIcon className="h-3.5 w-3.5" />,
    },
    {
      id: "upload",
      label: "Upload",
      icon: <Upload className="h-3.5 w-3.5" />,
    },
  ];

  const fileName = filePath ? filePath.split(/[\\/]/).pop() || filePath : null;
  const visibleTabs = tabs.filter(
    (t) =>
      !(hideUrlTab && t.id === "url") && !(hideTmdbTab && t.id === "tmdb"),
  );
  // One action button whose label, icon, disabled state and handler follow
  // the active tab. The TMDB tab applies by clicking a poster, so it has none.
  const activeAction =
    tab === "url" && !hideUrlTab
      ? {
          key: "url",
          label: "Apply URL",
          busyLabel: "Applying...",
          icon: <ImageIcon className="h-3.5 w-3.5" />,
          disabled: !urlCheck.url,
          run: submitUrl,
        }
      : tab === "upload"
        ? {
            key: "file",
            label: "Apply Upload",
            busyLabel: "Applying...",
            icon: <Upload className="h-3.5 w-3.5" />,
            disabled: !filePath,
            run: submitFile,
          }
        : null;

  return (
    <div>
      {visibleTabs.length > 1 && (
        <div
          role="tablist"
          aria-label="Poster source"
          className="mb-4 flex items-center gap-1 rounded-lg border border-[hsl(var(--border))] bg-[hsl(var(--background))] p-1"
        >
          {visibleTabs.map((t) => {
            const selected = tab === t.id;
            const disabled = Boolean(t.disabled) || busy;
            return (
              <button
                key={t.id}
                type="button"
                role="tab"
                aria-selected={selected}
                disabled={disabled}
                title={t.title}
                onClick={() => {
                  if (t.disabled || busy) return;
                  setTab(t.id);
                  setError(null);
                }}
                className={cn(
                  "inline-flex flex-1 items-center justify-center gap-1.5 rounded-md px-3 py-1.5 text-xs font-medium transition-colors",
                  selected
                    ? "bg-[hsl(var(--accent))] text-[hsl(var(--foreground))]"
                    : "text-[hsl(var(--muted-foreground))] hover:text-[hsl(var(--foreground))]",
                  disabled
                    ? "cursor-not-allowed opacity-40 hover:text-[hsl(var(--muted-foreground))]"
                    : "cursor-pointer",
                )}
              >
                {t.icon}
                {t.label}
              </button>
            );
          })}
        </div>
      )}

      {tmdbId == null && !hideUrlTab && !hideTmdbTab && (
        <p className="mb-4 rounded-lg border border-[hsl(var(--border))] bg-[hsl(var(--background))] px-3 py-2 text-xs text-[hsl(var(--muted-foreground))]">
          TMDB posters are available once this title is matched on TMDB. Use
          Image URL or Upload below, or match it with Fix Match first.
        </p>
      )}

      {error && (
        <p className="mb-3 rounded-lg border border-red-500/30 bg-red-500/10 px-3 py-2 text-xs text-red-400">
          {error}
        </p>
      )}

      {tab === "tmdb" && tmdbId != null && !hideTmdbTab && (
        <div role="tabpanel" aria-label="TMDB posters">
          {isLoading ? (
            <div className="flex items-center justify-center py-12 text-sm text-[hsl(var(--muted-foreground))]">
              <Loader2 className="mr-2 h-4 w-4 animate-spin" />
              Loading TMDB posters...
            </div>
          ) : posters.length === 0 ? (
            <div className="py-10 text-center text-sm text-[hsl(var(--muted-foreground))]">
              No alternate posters found on TMDB.
            </div>
          ) : (
            <div className="grid max-h-[26rem] grid-cols-3 gap-3 overflow-y-auto pr-1 sm:grid-cols-4 md:grid-cols-5">
              {posters.map((p) => {
                const applying = applyingKey === `tmdb:${p.file_path}`;
                return (
                  <button
                    key={p.file_path}
                    type="button"
                    disabled={busy}
                    onClick={() => handleSelectTmdb(p.file_path)}
                    className="group relative aspect-[2/3] overflow-hidden rounded-lg border border-[hsl(var(--border))] bg-zinc-900 transition-all hover:border-[hsl(var(--primary))] hover:scale-[1.02] cursor-pointer disabled:cursor-not-allowed"
                  >
                    <img
                      src={p.preview_url}
                      alt=""
                      loading="lazy"
                      className="h-full w-full object-cover"
                    />
                    {p.language && (
                      <span className="absolute bottom-1.5 right-1.5 rounded bg-black/75 px-1.5 py-0.5 text-[10px] font-medium uppercase text-zinc-200">
                        {p.language}
                      </span>
                    )}
                    {applying && (
                      <div className="absolute inset-0 flex items-center justify-center bg-black/70">
                        <Loader2 className="h-5 w-5 animate-spin text-[hsl(var(--primary))]" />
                      </div>
                    )}
                  </button>
                );
              })}
            </div>
          )}
        </div>
      )}

      {tab === "url" && !hideUrlTab && (
        <div role="tabpanel" aria-label="Image URL">
          <form onSubmit={handleUrlSubmit} className="space-y-3">
            <div className="space-y-1.5">
              <label
                htmlFor="poster-url-input"
                className="text-xs font-medium text-[hsl(var(--muted-foreground))]"
              >
                Image URL
              </label>
              <Input
                id="poster-url-input"
                value={urlInput}
                onChange={(e) => {
                  const next = e.target.value;
                  setUrlInput(next);
                  onUrlInputChangeRef.current?.(next);
                  setUrlPreviewFailed(false);
                  setError(null);
                  if (autoApply) {
                    const valid = validatePosterUrl(next).url;
                    if (valid) void onApplyUrl(valid);
                  }
                }}
                placeholder="https://example.com/poster.jpg"
                disabled={busy}
                autoComplete="off"
              />
              <p className="text-xs text-[hsl(var(--muted-foreground))]">
                Direct link to a JPEG, PNG, WebP or GIF image (http/https, max
                10 MB).
              </p>
            </div>

            {urlCheck.url && !hidePreviews && (
              <div className="flex items-start gap-4">
                <div className="aspect-[2/3] w-32 shrink-0 overflow-hidden rounded-lg border border-[hsl(var(--border))] bg-zinc-900">
                  {urlPreviewFailed ? (
                    <div className="flex h-full w-full items-center justify-center px-2 text-center text-[11px] text-[hsl(var(--muted-foreground))]">
                      Preview unavailable
                    </div>
                  ) : (
                    <img
                      src={urlCheck.url}
                      alt="Poster preview"
                      className="h-full w-full object-cover"
                      onError={() => setUrlPreviewFailed(true)}
                    />
                  )}
                </div>
                <p className="text-xs text-[hsl(var(--muted-foreground))]">
                  Preview of the image at this URL. It is downloaded and saved
                  only when you click Apply URL.
                </p>
              </div>
            )}

            {urlInput.trim() && urlCheck.error && (
              <p className="text-xs text-amber-400">{urlCheck.error}</p>
            )}
          </form>
        </div>
      )}

      {tab === "upload" && (
        <div role="tabpanel" aria-label="Upload image" className="space-y-3">
          <div className="flex flex-wrap items-center gap-2">
            <Button
              type="button"
              variant="secondary"
              onClick={() => void handlePickFile()}
              disabled={busy}
            >
              <Upload className="h-3.5 w-3.5" />
              Choose image...
            </Button>
            <span className="min-w-0 flex-1 truncate text-xs text-[hsl(var(--muted-foreground))]">
              {fileName ?? "No file selected"}
            </span>
          </div>
          <p className="text-xs text-[hsl(var(--muted-foreground))]">
            JPEG, PNG, WebP or GIF, up to 10 MB.
          </p>

          {filePath && filePreview && !hidePreviews && (
            <div className="aspect-[2/3] w-32 overflow-hidden rounded-lg border border-[hsl(var(--border))] bg-zinc-900">
              {filePreviewFailed ? (
                <div className="flex h-full w-full items-center justify-center px-2 text-center text-[11px] text-[hsl(var(--muted-foreground))]">
                  Preview unavailable
                </div>
              ) : (
                <img
                  src={filePreview}
                  alt="Selected poster preview"
                  className="h-full w-full object-cover"
                  onError={() => setFilePreviewFailed(true)}
                />
              )}
            </div>
          )}
        </div>
      )}

      {activeAction && !autoApply && (
        <div className="mt-3 flex justify-end">
          <Button
            type="button"
            disabled={busy || activeAction.disabled}
            onClick={activeAction.run}
          >
            {applyingKey === activeAction.key ? (
              <Loader2 className="h-3.5 w-3.5 animate-spin" />
            ) : (
              activeAction.icon
            )}
            {applyingKey === activeAction.key
              ? activeAction.busyLabel
              : activeAction.label}
          </Button>
        </div>
      )}
    </div>
  );
}
