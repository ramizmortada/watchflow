import { useEffect, useState } from "react";
import { Loader2, Search, TriangleAlert } from "lucide-react";
import { api } from "@/lib/api";
import type { MetaCandidate } from "@/types";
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
  onMatched: () => void;
}

export function FixMatchDialog({
  open,
  onOpenChange,
  mediaId,
  initialTitle,
  initialType,
  initialYear,
  isManual = false,
  onMatched,
}: FixMatchDialogProps) {
  const [query, setQuery] = useState(initialTitle);
  const [mediaType, setMediaType] = useState<"movie" | "tv">(initialType);
  const [year, setYear] = useState(initialYear ? String(initialYear) : "");
  const [results, setResults] = useState<MetaCandidate[]>([]);
  const [loading, setLoading] = useState(false);
  const [applyingKey, setApplyingKey] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [confirmCandidate, setConfirmCandidate] = useState<MetaCandidate | null>(
    null,
  );

  // A pending manual-overwrite confirmation never carries across a new search
  // or a closed dialog.
  useEffect(() => {
    setConfirmCandidate(null);
  }, [open, query, mediaType, year]);

  async function handleSearch(e: React.FormEvent) {
    e.preventDefault();
    setConfirmCandidate(null);
    setLoading(true);
    setError(null);
    try {
      const parsedYear = year.trim() ? Number(year.trim()) : null;
      const list = await api.searchMetadataCandidates(query, mediaType, parsedYear);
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

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent onClose={() => onOpenChange(false)} className="max-w-2xl">
        <DialogHeader>
          <DialogTitle>Fix Metadata Match</DialogTitle>
          <DialogDescription>
            Search by title (Cinemeta by default, or TMDB if enabled in Settings).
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
          <Button type="submit" variant="secondary" disabled={loading}>
            {loading ? (
              <Loader2 className="h-4 w-4 animate-spin" />
            ) : (
              <Search className="h-4 w-4" />
            )}
            Search
          </Button>
        </form>

        {error && (
          <p className="mt-3 rounded-lg border border-red-500/30 bg-red-500/10 px-3 py-2 text-xs text-red-400">
            {error}
          </p>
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
                disabled={applyingKey !== null}
                onClick={() => {
                  if (isManual) {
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
