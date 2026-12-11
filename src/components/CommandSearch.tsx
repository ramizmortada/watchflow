import { useEffect } from "react";
import { Command } from "cmdk";
import { Film, Search, Star, Tv } from "lucide-react";
import { localImageUrl } from "@/lib/api";
import type { MediaItem } from "@/types";

interface CommandSearchProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  items: MediaItem[];
  onSelect: (item: MediaItem) => void;
}

export function CommandSearch({
  open,
  onOpenChange,
  items,
  onSelect,
}: CommandSearchProps) {
  useEffect(() => {
    const down = (e: KeyboardEvent) => {
      if (e.key === "k" && (e.metaKey || e.ctrlKey)) {
        e.preventDefault();
        onOpenChange(!open);
      }
      if (e.key === "Escape" && open) {
        onOpenChange(false);
      }
    };
    window.addEventListener("keydown", down);
    return () => window.removeEventListener("keydown", down);
  }, [open, onOpenChange]);

  if (!open) return null;

  return (
    <div className="fixed inset-0 z-50 flex items-start justify-center pt-16 px-4">
      <div
        className="fixed inset-0 bg-black/70"
        onClick={() => onOpenChange(false)}
      />
      <Command className="relative z-10 w-full max-w-2xl overflow-hidden rounded-2xl border border-[hsl(var(--border))] bg-[hsl(var(--card))] shadow-[0_16px_48px_rgba(0,0,0,0.55)]">
        <div className="flex items-center border-b border-[hsl(var(--border))] px-4">
          <Search className="mr-3 h-4 w-4 shrink-0 text-[hsl(var(--muted-foreground))]" strokeWidth={1.5} />
          <Command.Input
            autoFocus
            placeholder="Search titles, cast, directors"
            className="flex h-14 w-full bg-transparent text-sm text-[hsl(var(--foreground))] placeholder:text-[hsl(var(--muted-foreground))] focus:outline-none"
          />
        </div>
        <Command.List className="max-h-[30rem] overflow-y-auto p-2.5 space-y-1">
          <Command.Empty className="py-10 text-center text-sm text-[hsl(var(--muted-foreground))]">
            No matching media found
          </Command.Empty>
          {items.map((item) => {
            const posterUrl = localImageUrl(item.poster_local_path);
            return (
              <Command.Item
                key={item.id}
                value={`${item.title} ${item.director ?? ""} ${item.genres.join(" ")} ${item.cast_members.join(" ")} ${item.year ?? ""}`}
                onSelect={() => {
                  onSelect(item);
                  onOpenChange(false);
                }}
                className="flex items-center justify-between gap-3 rounded-xl px-3 py-2 text-sm aria-selected:bg-[hsl(var(--accent))] cursor-pointer"
              >
                <div className="flex items-center gap-3.5 min-w-0">
                  <div className="h-14 w-10 shrink-0 overflow-hidden rounded-md border border-[hsl(var(--border))] bg-zinc-900 flex items-center justify-center">
                    {posterUrl ? (
                      <img
                        src={posterUrl}
                        alt={item.title}
                        className="h-full w-full object-cover"
                      />
                    ) : item.media_type === "tv" ? (
                      <Tv className="h-4 w-4 text-[hsl(var(--muted-foreground))]" strokeWidth={1.5} />
                    ) : (
                      <Film className="h-4 w-4 text-[hsl(var(--muted-foreground))]" strokeWidth={1.5} />
                    )}
                  </div>
                  <div className="min-w-0">
                    <div className="flex items-center gap-2 truncate tabular-nums">
                      <span className="font-medium truncate">{item.title}</span>
                      {item.year && (
                        <span className="text-xs text-[hsl(var(--muted-foreground))]">
                          ({item.year})
                        </span>
                      )}
                    </div>
                    <div className="mt-0.5 flex items-center gap-2 text-xs text-[hsl(var(--muted-foreground))] truncate">
                      <span>{item.media_type === "tv" ? "TV Show" : "Movie"}</span>
                      {item.director && <span>· {item.director}</span>}
                      {item.genres.length > 0 && (
                        <span className="hidden sm:inline">
                          · {item.genres.slice(0, 2).join(", ")}
                        </span>
                      )}
                    </div>
                  </div>
                </div>
                {item.rating && (
                  <span className="inline-flex shrink-0 items-center gap-1 font-mono text-xs font-medium text-[hsl(var(--muted-foreground))] tabular-nums">
                    <Star className="h-3.5 w-3.5 fill-[hsl(var(--primary))] text-[hsl(var(--primary))]" />
                    {item.rating.toFixed(1)}
                  </span>
                )}
              </Command.Item>
            );
          })}
        </Command.List>
      </Command>
    </div>
  );
}
