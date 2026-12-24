import { useEffect, useState } from "react";
import { Loader2, Search, User } from "lucide-react";
import { api } from "@/lib/api";
import type { TmdbPersonSearchItem } from "@/types";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";

interface LinkTmdbPersonDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  personId: number;
  initialQuery: string;
  onLinked: () => void | Promise<void>;
}

export function LinkTmdbPersonDialog({
  open,
  onOpenChange,
  personId,
  initialQuery,
  onLinked,
}: LinkTmdbPersonDialogProps) {
  const [query, setQuery] = useState(initialQuery);
  const [results, setResults] = useState<TmdbPersonSearchItem[]>([]);
  const [searched, setSearched] = useState(false);
  const [loading, setLoading] = useState(false);
  const [linkingId, setLinkingId] = useState<number | null>(null);
  const [error, setError] = useState<string | null>(null);

  async function runSearch(raw: string, isCancelled: () => boolean = () => false) {
    const q = raw.trim();
    if (!q) return;
    setLoading(true);
    setError(null);
    try {
      const res = await api.searchTmdbPeople(q, 1, 20);
      if (isCancelled()) return;
      setResults(res.items);
      setSearched(true);
    } catch (err) {
      if (isCancelled()) return;
      setError(String(err));
      setSearched(true);
    } finally {
      if (!isCancelled()) setLoading(false);
    }
  }

  useEffect(() => {
    if (!open) return;
    setQuery(initialQuery);
    setResults([]);
    setSearched(false);
    setError(null);
    setLinkingId(null);
    setLoading(false);
    let cancelled = false;
    void runSearch(initialQuery, () => cancelled);
    return () => {
      cancelled = true;
    };
    // Only re-run when the dialog opens; the query can be edited freely.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, initialQuery]);

  async function handleSearch(e: React.FormEvent) {
    e.preventDefault();
    await runSearch(query);
  }

  async function handleSelect(person: TmdbPersonSearchItem) {
    setLinkingId(person.tmdb_id);
    setError(null);
    try {
      await api.linkPerson(person.tmdb_id, personId);
      await onLinked();
      onOpenChange(false);
    } catch (err) {
      setError(String(err));
    } finally {
      setLinkingId(null);
    }
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent onClose={() => onOpenChange(false)} className="max-w-2xl">
        <DialogHeader>
          <DialogTitle>Link to TMDB person</DialogTitle>
          <DialogDescription>
            Pick the TMDB person for this profile. Their filmography and bio
            will be merged with the titles credited here.
          </DialogDescription>
        </DialogHeader>

        <form onSubmit={handleSearch} className="flex flex-wrap gap-2">
          <Input
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Search TMDB people..."
            className="flex-1 min-w-44"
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

        <div className="mt-4 max-h-80 space-y-2 overflow-y-auto pr-1">
          {!loading && searched && results.length === 0 && !error && (
            <p className="rounded-lg border border-[hsl(var(--border))] bg-[hsl(var(--background))] px-3 py-4 text-center text-xs text-[hsl(var(--muted-foreground))]">
              No TMDB people found. Connect a TMDB API key in Settings to
              search TMDB.
            </p>
          )}
          {results.map((person) => (
            <div
              key={person.tmdb_id}
              className="flex items-center justify-between gap-3 rounded-lg border border-[hsl(var(--border))] bg-[hsl(var(--background))] p-2.5"
            >
              <div className="flex items-center gap-3 min-w-0">
                {person.profile_url ? (
                  <img
                    src={person.profile_url}
                    alt={person.name}
                    className="h-14 w-10 rounded object-cover shrink-0"
                  />
                ) : (
                  <div className="flex h-14 w-10 shrink-0 items-center justify-center rounded bg-zinc-800 text-[hsl(var(--muted-foreground))]">
                    <User className="h-5 w-5 opacity-60" />
                  </div>
                )}
                <div className="min-w-0">
                  <div className="truncate text-sm font-medium">
                    {person.name}
                  </div>
                  <p className="text-xs text-[hsl(var(--muted-foreground))]">
                    {person.department ?? "TMDB"}
                    {person.known_for.length > 0 &&
                      ` · ${person.known_for.join(", ")}`}
                  </p>
                </div>
              </div>
              <Button
                size="sm"
                variant="secondary"
                disabled={linkingId !== null}
                onClick={() => handleSelect(person)}
              >
                {linkingId === person.tmdb_id ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                ) : (
                  "Link"
                )}
              </Button>
            </div>
          ))}
        </div>
      </DialogContent>
    </Dialog>
  );
}
