import { useEffect, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { open as openDialog } from "@tauri-apps/plugin-dialog";
import { api } from "@/lib/api";
import { AddDownloadDialog, formatTorrentBytes } from "@/components/AddDownloadDialog";
import type { TorrentMetadataPreview } from "@/types";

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
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [preview, setPreview] = useState<TorrentMetadataPreview | null>(null);
  const [previewLoading, setPreviewLoading] = useState(false);
  const [selectedFileIndices, setSelectedFileIndices] = useState<number[] | null>(null);

  const { data: folders = [] } = useQuery({
    queryKey: ["folders"],
    queryFn: api.listFolders,
    enabled: Boolean(source),
    staleTime: 60 * 1000,
  });

  useEffect(() => {
    if (!source) {
      setPreview(null);
      setSelectedFileIndices(null);
      setPreviewLoading(false);
      return;
    }
    setError(null);
    setBusy(false);
    setPreview(null);
    setSelectedFileIndices(null);

    api
      .getDefaultDownloadDir()
      .then((dir) => setSavePath(dir || ""))
      .catch(() => setSavePath(""));

    const lower = source.trim().toLowerCase();
    if (!lower.startsWith("magnet:?")) {
      let cancelled = false;
      setPreviewLoading(true);
      api
        .ytsPreviewTorrent(source)
        .then((res) => {
          if (!cancelled) {
            setPreview(res);
            setSelectedFileIndices(res.files.map((_, i) => i));
          }
        })
        .catch(() => {
          if (!cancelled) setPreview(null);
        })
        .finally(() => {
          if (!cancelled) setPreviewLoading(false);
        });
      return () => {
        cancelled = true;
      };
    }
  }, [source]);

  if (!source) return null;

  const isMagnet = source.toLowerCase().startsWith("magnet:?");
  const displayName = preview?.name?.trim() || parseDisplayName(source);
  const metaParts = [isMagnet ? "Magnet Link" : "Torrent File"];
  if (preview?.total_size) {
    metaParts.push(formatTorrentBytes(preview.total_size));
  }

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

  async function handleSubmit(opts: { paused: boolean; streamNow: boolean }) {
    if (!source) return;
    setBusy(true);
    setError(null);
    try {
      const onlyFiles =
        preview &&
        selectedFileIndices &&
        selectedFileIndices.length < preview.files.length
          ? selectedFileIndices
          : null;
      const session = await api.addExternalTorrent({
        source,
        savePath: savePath.trim() || null,
        streamNow: opts.streamNow,
        paused: opts.paused,
        onlyFiles,
      });
      onAdded(opts.streamNow ? "stream" : "download", session?.hash);
      onClose();
    } catch (err) {
      setError(String(err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <AddDownloadDialog
      open={Boolean(source)}
      onClose={onClose}
      title={displayName}
      metaLine={metaParts.join(" · ")}
      preview={preview}
      previewLoading={previewLoading}
      isMagnet={isMagnet}
      selectedFileIndices={selectedFileIndices}
      onSelectedFileIndicesChange={setSelectedFileIndices}
      folders={folders}
      savePath={savePath}
      onSavePathChange={setSavePath}
      onBrowseFolder={handleBrowse}
      error={error}
      busy={busy}
      onStartDownload={() => handleSubmit({ paused: false, streamNow: false })}
      onAddPaused={() => handleSubmit({ paused: true, streamNow: false })}
      onStreamNow={() => handleSubmit({ paused: false, streamNow: true })}
    />
  );
}
