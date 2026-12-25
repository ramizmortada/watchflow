import { useEffect, useState } from "react";
import { Loader2, PenSquare, Search, TriangleAlert } from "lucide-react";
import { api } from "@/lib/api";
import type { MetaCandidate, TmdbSearchCandidate } from "@/types";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Select } from "@/components/ui/select";

interface FixMatchDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  mediaId: number;
  initialTitle: string;
  initialType: "movie" | "tv";
  initialYear: number | null;
  /** True when the title has custom/manually edited details that a match replaces. */
  isManual?: boolean;
  /** True when the title is already a local custom title (hides "Convert to custom title"). */
  isCustomTitle?: boolean;
  onMatched: () => void;
  /** Called after converting to a custom title; the parent should open Edit Details. */
  onConverted?: () => void;
}

function toMetaCandidate(c: TmdbSearchCandidate): MetaCandidate {
  return {
    imdb_id: null,
    tmdb_id: c.tmdb_id,
    media_type: c.media_type,
    title: c.title,
    year: c.year,
    overview: c.overview,
    poster_url: c.poster_url,
    genres: [],
    rating: null,
    source: "tmdb",
  };
}

export function FixMatchDialog({
  open,
  onOpenChange,
  mediaId,
  initialTitle,
  initialType,
  initialYear,
  isManual = false,
  isCustomTitle = false,
  onMatched,
  onConverted,
}: FixMatchDialogProps) {
  const [query, setQuery] = useState(initialTitle);
  const [mediaType, setMediaType] = useState<"movie" | "tv">(initialType);
  const [year, setYear] = useState(initialYear ? String(initialYear) : "");
  const [results, setResults] = useState<MetaCandidate[]>([]);
  const [loading, setLoading] = useState(false);
  const [applyingKey, setApplyingKey] = useState<string | null>(null);
  const [converting, setConverting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [confirmCandidate, setConfirmCandidate] = useState<MetaCandidate | null>(
    null,
  );
  const [confirmConvert, setConfirmConvert] = useState(false);

  // Pending confirmations never carry across a new search or a closed dialog.
  useEffect(() => {
    setConfirmCandidate(null);
    setConfirmConvert(false);
  }, [open, query, mediaType, year]);

  async function handleSearch(e: React.FormEvent) {
    e.preventDefault();
    setConfirmCandidate(null);
    setConfirmConvert(false);
    setLoading(true);
    setError(null);
    const parsedYear = year.trim() ? Number(year.trim()) : null;
    try {
      // TMDB first: exact title/year results are the usual fix for a wrong
      // match. Cinemeta fills in only when TMDB is unavailable or has no
      // results for the query.
      let list: MetaCandidate[] = [];
      let tmdbError: unknown = null;
      try {
        const tmdb = await api.searchTmdb(query, mediaType, parsedYear);
        list = tmdb.map(toMetaCandidate);
      } catch (err) {
        tmdbError = err;
      }
      if (list.length === 0) {
        try {
          list = await api.searchMetadataCandidates(query, mediaType, parsedYear);
        } catch (err) {
          if (tmdbError) throw tmdbError;
          throw err;
        }
      }
      setResults(list);
    } catch (err) {
      setError(String(err));
    } finally {
      setLoading(false);
    }
  }

  async function handleApply(candidate: MetaCandidate) {
    const key = candidate.imdb_id ?? String(candidate.tmdb_id ?? candidate.title);
    setApplyingKey(key);
    setError(null);
    setConfirmCandidate(null);
    try {
      await api.applyMetadataMatch(
        mediaId,
        candidate.imdb_id,
        candidate.tmdb_id,
        candidate.media_type,
      );
      onMatched();
      onOpenChange(false);
    } catch (err) {
      setError(String(err));
    } finally {
      setApplyingKey(null);
    }
  }

  async function handleConvert() {
    setConverting(true);
    setError(null);
    try {
      await api.convertMediaToCustomTitle(mediaId);
      setConfirmConvert(false);
      onConverted?.();
      onOpenChange(false);
    } catch (err) {
      setError(String(err));
    } finally {
      setConverting(false);
    }
  }

  const busy = applyingKey !== null || converting;

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent onClose={() => onOpenChange(false)} className="max-w-2xl">
        <DialogHeader>
          <DialogTitle>Fix Metadata Match</DialogTitle>
          <DialogDescription>
            Search TMDB for the right title. Cinemeta is used when TMDB has no
            results for the query.
          </DialogDescription>
        </DialogHeader>

        <form onSubmit={handleSearch} className="flex flex-wrap gap-2">
          <Input
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Title, TMDB ID, or TMDB URL..."
            className="flex-1 min-w-44"
          />
          <Select
            value={mediaType}
            onChange={(e) => setMediaType(e.target.value as "movie" | "tv")}
          >
            <option value="movie">Movie</option>
            <option value="tv">TV Show</option>
          </Select>
          <Input
            value={year}
            onChange={(e) => setYear(e.target.value)}
            placeholder="Year"
            className="w-24"
          />
          <Button type="submit" variant="secondary" disabled={loading || converting}>
            {loading ? (
              <Loader2 className="h-4 w-4 animate-spin" />
            ) : (
              <Search className="h-4 w-4" />
            )}
            Search
          </Button>
        </form>

        {!isCustomTitle && !confirmConvert && (
          <div className="mt-3 flex flex-wrap items-center justify-between gap-2 rounded-lg border border-dashed border-[hsl(var(--border))] px-3 py-2 text-[11px] text-[hsl(var(--muted-foreground))]">
            <span>
              Not the same film at all? Convert it to a custom title and edit it
              by hand.
            </span>
            <Button
              type="button"
              size="sm"
              variant="outline"
              className="h-7 shrink-0 px-2 text-[11px]"
              disabled={busy}
              onClick={() => {
                setConfirmCandidate(null);
                setConfirmConvert(true);
              }}
            >
              <PenSquare className="h-3 w-3" />
              Convert to custom title
            </Button>
          </div>
        )}

        {error && (
          <p className="mt-3 rounded-lg border border-red-500/30 bg-red-500/10 px-3 py-2 text-xs text-red-400">
            {error}
          </p>
        )}

        {confirmConvert && (
          <div
            role="alert"
            className="mt-3 rounded-lg border border-amber-500/30 bg-amber-500/10 px-3 py-2.5 text-xs text-amber-200"
          >
            <p className="flex items-center gap-1.5 font-medium">
              <TriangleAlert className="h-3.5 w-3.5" />
              Convert "{initialTitle}" to a custom title?
            </p>
            <p className="mt-1 text-amber-200/90">
              This removes the TMDB match and opens Edit Details so you can set
              the title, overview, genres, poster and credits yourself. Your
              tracking, entries, lists and files stay as they are.
            </p>
            <div className="mt-2 flex flex-wrap items-center justify-end gap-2">
              <Button
                type="button"
                size="sm"
                variant="outline"
                disabled={converting}
                onClick={() => setConfirmConvert(false)}
              >
                Cancel
              </Button>
              <Button
                type="button"
                size="sm"
                variant="secondary"
                disabled={converting}
                onClick={() => void handleConvert()}
              >
                {converting && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
                Convert to custom title
              </Button>
            </div>
          </div>
        )}

        {confirmCandidate && (
          <div
            role="alert"
            className="mt-3 rounded-lg border border-amber-500/30 bg-amber-500/10 px-3 py-2.5 text-xs text-amber-200"
          >
            <p className="flex items-center gap-1.5 font-medium">
              <TriangleAlert className="h-3.5 w-3.5" />
              Replace custom details with "{confirmCandidate.title}"?
            </p>
            <p className="mt-1 text-amber-200/90">
              This replaces the title, overview, genres, poster and credits with
              provider data and switches the title back to automatic metadata.
              Your tracking, entries and lists stay as they are.
            </p>
            <div className="mt-2 flex flex-wrap items-center justify-end gap-2">
              <Button
                type="button"
                size="sm"
                variant="outline"
                disabled={applyingKey !== null}
                onClick={() => setConfirmCandidate(null)}
              >
                Cancel
              </Button>
              <Button
                type="button"
                size="sm"
                variant="secondary"
                disabled={applyingKey !== null}
                onClick={() => {
                  const candidate = confirmCandidate;
                  setConfirmCandidate(null);
                  void handleApply(candidate);
                }}
              >
                Confirm Match
              </Button>
            </div>
          </div>
        )}

        <div className="mt-4 max-h-80 space-y-2 overflow-y-auto pr-1">
          {results.map((c) => {
            const key = `${c.media_type}-${c.imdb_id ?? c.tmdb_id ?? c.title}`;
            const applyKey = c.imdb_id ?? String(c.tmdb_id ?? c.title);
            return (
            <div
              key={key}
              className="flex items-center justify-between gap-3 rounded-lg border border-[hsl(var(--border))] bg-[hsl(var(--background))] p-2.5"
            >
              <div className="flex items-center gap-3 min-w-0">
                {c.poster_url ? (
                  <img
                    src={c.poster_url}
                    alt={c.title}
                    className="h-14 w-10 rounded object-cover shrink-0"
                  />
                ) : (
                  <div className="h-14 w-10 rounded bg-zinc-800 shrink-0" />
                )}
                <div className="min-w-0">
                  <div className="font-medium text-sm truncate">
                    {c.title}{" "}
                    {c.year && (
                      <span className="text-[hsl(var(--muted-foreground))]">
                        ({c.year})
                      </span>
                    )}
                  </div>
                  <p className="text-xs text-[hsl(var(--muted-foreground))] line-clamp-2">
                    {c.overview || "No overview available."}
                  </p>
                </div>
              </div>
              <Button
                size="sm"
                variant={
                  isManual &&
                  confirmCandidate &&
                  (confirmCandidate.imdb_id ?? String(confirmCandidate.tmdb_id ?? confirmCandidate.title)) ===
                    applyKey
                    ? "outline"
                    : "secondary"
                }
                disabled={busy}
                onClick={() => {
                  if (isManual) {
                    setConfirmConvert(false);
                    setConfirmCandidate(c);
                  } else {
                    void handleApply(c);
                  }
                }}
              >
                {applyingKey === applyKey ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                ) : (
                  "Select"
                )}
              </Button>
            </div>
            );
          })}
        </div>
      </DialogContent>
    </Dialog>
  );
}
