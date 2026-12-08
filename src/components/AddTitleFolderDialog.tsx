import { useState } from "react";
import { open as openDialog } from "@tauri-apps/plugin-dialog";
import { FolderOpen, Loader2, Plus, Wand2 } from "lucide-react";
import { api } from "@/lib/api";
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

interface AddTitleFolderDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  defaultType: "movie" | "tv";
  onImported: (mediaId: number) => void;
}

function extractTitleAndYearFromFolder(path: string): {
  title: string;
  year: string;
} {
  const parts = path.split(/[\\/]/).filter(Boolean);
  const raw = parts[parts.length - 1] ?? "";
  let working = raw
    .replace(/^(\[[^\]]+\]\s*[-–—]?\s*|www\.[a-z0-9.-]+\.[a-z]{2,}\s*[-–—]?\s*)+/i, "")
    .trim();

  let year = "";
  const yearMatch = working.match(/(?:^|[.\s_\-([])((?:19|20)\d{2})(?:[.\s_\-)\]]|$)/);
  if (yearMatch && yearMatch.index !== undefined) {
    year = yearMatch[1];
    if (yearMatch.index > 0) {
      working = working.slice(0, yearMatch.index);
    }
  }

  const junkMatch = working.match(
    /\b(2160p|4k|uhd|1080p|720p|480p|bluray|blu-ray|bdrip|brrip|webrip|web-dl|webdl|hdtv|dvdrip|remux|x264|x265|h264|h265|hevc|av1)\b/i,
  );
  if (junkMatch && junkMatch.index !== undefined && junkMatch.index > 0) {
    working = working.slice(0, junkMatch.index);
  }

  const cleaned = working
    .replace(/[._[\]()]/g, " ")
    .replace(/^[-\s]+|[-\s]+$/g, "")
    .replace(/\s+/g, " ");

  return { title: cleaned || raw, year };
}

export function AddTitleFolderDialog({
  open,
  onOpenChange,
  defaultType,
  onImported,
}: AddTitleFolderDialogProps) {
  const [folderPath, setFolderPath] = useState("");
  const [mediaType, setMediaType] = useState<"movie" | "tv">(defaultType);
  const [titleOrTmdb, setTitleOrTmdb] = useState("");
  const [year, setYear] = useState("");
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  function applyExtractFromFolder(path: string) {
    if (!path.trim()) return;
    const extracted = extractTitleAndYearFromFolder(path);
    setTitleOrTmdb(extracted.title);
    if (extracted.year) {
      setYear(extracted.year);
    }
  }

  async function handlePickFolder() {
    const selected = await openDialog({
      directory: true,
      multiple: false,
      title: "Select Folder for Movie or TV Show",
    });
    if (typeof selected === "string" && selected.trim()) {
      setFolderPath(selected);
      applyExtractFromFolder(selected);
    }
  }

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (!folderPath.trim()) {
      setError("Please select a folder first.");
      return;
    }
    setLoading(true);
    setError(null);
    try {
      const parsedYear = year.trim() ? Number(year.trim()) : null;
      const newId = await api.importFolderAsTitle(
        folderPath,
        mediaType,
        titleOrTmdb,
        parsedYear,
      );
      onImported(newId);
      onOpenChange(false);
      setFolderPath("");
      setTitleOrTmdb("");
      setYear("");
    } catch (err) {
      setError(String(err));
    } finally {
      setLoading(false);
    }
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent onClose={() => onOpenChange(false)} className="max-w-lg">
        <DialogHeader>
          <DialogTitle>Import Title Folder</DialogTitle>
          <DialogDescription>
            Scan a single folder as one Movie (including multi-part videos) or one TV Show without adding it as a source folder.
          </DialogDescription>
        </DialogHeader>

        <form onSubmit={handleSubmit} className="space-y-4">
          <div className="space-y-1.5">
            <label className="block text-xs font-medium text-[hsl(var(--muted-foreground))]">
              Folder Path
            </label>
            <div className="flex items-center gap-2">
              <Input
                value={folderPath}
                onChange={(e) => setFolderPath(e.target.value)}
                placeholder="Choose a movie or TV show folder..."
                readOnly
                className="flex-1 min-w-0"
              />
              <Button
                type="button"
                variant="secondary"
                onClick={handlePickFolder}
                className="shrink-0"
              >
                <FolderOpen className="h-4 w-4" />
                Browse
              </Button>
            </div>
          </div>

          <div className="grid grid-cols-2 gap-3">
            <div className="space-y-1.5">
              <label className="block text-xs font-medium text-[hsl(var(--muted-foreground))]">
                Media Type
              </label>
              <Select
                value={mediaType}
                onChange={(e) => setMediaType(e.target.value as "movie" | "tv")}
                className="w-full"
              >
                <option value="movie">Movie</option>
                <option value="tv">TV Show</option>
              </Select>
            </div>

            <div className="space-y-1.5">
              <label className="block text-xs font-medium text-[hsl(var(--muted-foreground))]">
                Release Year (optional)
              </label>
              <Input
                value={year}
                onChange={(e) => setYear(e.target.value)}
                placeholder="e.g. 2020"
              />
            </div>
          </div>

          <div className="space-y-1.5">
            <div className="flex items-center justify-between gap-2">
              <label className="text-xs font-medium text-[hsl(var(--muted-foreground))]">
                Title, TMDB ID, or TMDB URL
              </label>
              {folderPath && (
                <button
                  type="button"
                  onClick={() => applyExtractFromFolder(folderPath)}
                  className="inline-flex items-center gap-1 text-[11px] font-medium text-[hsl(var(--primary))] hover:underline cursor-pointer"
                >
                  <Wand2 className="h-3 w-3" />
                  Extract from Folder Name
                </button>
              )}
            </div>
            <Input
              value={titleOrTmdb}
              onChange={(e) => setTitleOrTmdb(e.target.value)}
              placeholder="e.g. Days, 654454, or https://www.themoviedb.org/..."
            />
          </div>

          {error && (
            <p className="rounded-lg border border-red-500/30 bg-red-500/10 px-3 py-2 text-xs text-red-400">
              {error}
            </p>
          )}

          <div className="flex justify-end gap-2 border-t border-[hsl(var(--border))] pt-4">
            <Button
              type="button"
              variant="ghost"
              onClick={() => onOpenChange(false)}
            >
              Cancel
            </Button>
            <Button type="submit" variant="secondary" disabled={loading || !folderPath}>
              {loading ? (
                <Loader2 className="h-4 w-4 animate-spin" />
              ) : (
                <Plus className="h-4 w-4" />
              )}
              {loading ? "Importing..." : "Import & Match"}
            </Button>
          </div>
        </form>
      </DialogContent>
    </Dialog>
  );
}
