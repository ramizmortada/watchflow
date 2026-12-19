import { useEffect, useState } from "react";
import { open as openDialog } from "@tauri-apps/plugin-dialog";
import { Download, FolderOpen, Loader2, Play, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { api } from "@/lib/api";

interface AddExternalTorrentDialogProps {
  source: string | null;
  onClose: () => void;
  onAdded: (mode: "download" | "stream", hash?: string) => void;
}

function parseDisplayName(source: string): string {
  const lower = source.toLowerCase();
  if (lower.startsWith("magnet:?")) {
    try {
      const qs = source.slice("magnet:?".length);
      const params = new URLSearchParams(qs);
      const dn = params.get("dn");
      if (dn && dn.trim()) return dn.trim();
      const xt = params.get("xt");
      if (xt) return xt;
    } catch {
      // fall through
    }
    return "Magnet Link";
  }
  const parts = source.split(/[/\\]/);
  return parts[parts.length - 1] || source;
}

export function AddExternalTorrentDialog({
  source,
  onClose,
  onAdded,
}: AddExternalTorrentDialogProps) {
  const [savePath, setSavePath] = useState("");
  const [busy, setBusy] = useState<"download" | "stream" | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!source) return;
    setError(null);
    setBusy(null);
    api
      .getDefaultDownloadDir()
      .then((dir) => setSavePath(dir || ""))
      .catch(() => setSavePath(""));
  }, [source]);

  if (!source) return null;

  const isMagnet = source.toLowerCase().startsWith("magnet:?");
  const displayName = parseDisplayName(source);

  async function handleBrowse() {
    const selected = await openDialog({
      directory: true,
      multiple: false,
      defaultPath: savePath || undefined,
    });
    if (typeof selected === "string" && selected.trim()) {
      setSavePath(selected);
    }
  }

  async function handleSubmit(streamNow: boolean) {
    if (!source) return;
    setBusy(streamNow ? "stream" : "download");
    setError(null);
    try {
      const session = await api.addExternalTorrent({
        source,
        savePath: savePath.trim() || null,
        streamNow,
      });
      onAdded(streamNow ? "stream" : "download", session?.hash);
      onClose();
    } catch (err) {
      setError(String(err));
    } finally {
      setBusy(null);
    }
  }

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-4 backdrop-blur-sm">
      <div className="w-full max-w-md rounded-2xl border border-[hsl(var(--border))] bg-[hsl(var(--card))] p-5 shadow-2xl">
        <div className="flex items-start justify-between gap-3">
          <div className="min-w-0 space-y-1">
            <h3 className="text-sm font-semibold text-[hsl(var(--foreground))]">
              Add {isMagnet ? "Magnet Link" : "Torrent File"}
            </h3>
            <p
              className="truncate text-xs text-[hsl(var(--muted-foreground))]"
              title={displayName}
            >
              {displayName}
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="rounded-lg p-1 text-[hsl(var(--muted-foreground))] hover:bg-[hsl(var(--accent))] hover:text-[hsl(var(--foreground))]"
            aria-label="Close"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="mt-4 space-y-2">
          <label className="block text-xs font-medium text-[hsl(var(--muted-foreground))]">
            Save Folder
          </label>
          <div className="flex gap-2">
            <Input
              value={savePath}
              onChange={(e) => setSavePath(e.target.value)}
              placeholder="Default download folder"
            />
            <Button
              type="button"
              size="sm"
              variant="outline"
              onClick={() => void handleBrowse()}
            >
              <FolderOpen className="h-3.5 w-3.5" />
            </Button>
          </div>
        </div>

        {error && (
          <p className="mt-3 rounded-lg bg-red-500/10 px-3 py-2 text-xs text-red-400">
            {error}
          </p>
        )}

        <div className="mt-5 flex items-center justify-end gap-2">
          <Button
            type="button"
            size="sm"
            variant="ghost"
            disabled={busy !== null}
            onClick={onClose}
          >
            Cancel
          </Button>
          <Button
            type="button"
            size="sm"
            variant="outline"
            disabled={busy !== null}
            onClick={() => void handleSubmit(true)}
          >
            {busy === "stream" ? (
              <Loader2 className="h-3.5 w-3.5 animate-spin" />
            ) : (
              <Play className="h-3.5 w-3.5" />
            )}
            Stream Now
          </Button>
          <Button
            type="button"
            size="sm"
            disabled={busy !== null}
            onClick={() => void handleSubmit(false)}
          >
            {busy === "download" ? (
              <Loader2 className="h-3.5 w-3.5 animate-spin" />
            ) : (
              <Download className="h-3.5 w-3.5" />
            )}
            Download
          </Button>
        </div>
      </div>
    </div>
  );
}
