import { useEffect, useMemo, useRef, useState } from "react";
import {
  Check,
  Copy,
  Download,
  Image as ImageIcon,
  Loader2,
  Smartphone,
  Square,
} from "lucide-react";
import { api } from "@/lib/api";
import { cn } from "@/lib/utils";
import {
  SHARE_CARD_SIZES,
  SHARE_FORMATS,
  drawShareCard,
  safeShareFilename,
  type ShareCardData,
  type ShareFormat,
} from "@/lib/shareImage";
import { Button } from "@/components/ui/button";
import { Tooltip } from "@/components/ui/tooltip";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";

interface ShareImageDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  card: ShareCardData | null;
}

function loadHtmlImage(src: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error("Failed to load poster"));
    img.src = src;
  });
}

function canvasToPngBlob(canvas: HTMLCanvasElement): Promise<Blob> {
  return new Promise((resolve, reject) => {
    try {
      canvas.toBlob((blob) => {
        if (blob) resolve(blob);
        else reject(new Error("Could not render the image."));
      }, "image/png");
    } catch (err) {
      reject(err);
    }
  });
}

export function ShareImageDialog({
  open,
  onOpenChange,
  card,
}: ShareImageDialogProps) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const posterRef = useRef<HTMLImageElement | null>(null);
  const [format, setFormat] = useState<ShareFormat>("portrait");
  const [posterVersion, setPosterVersion] = useState(0);
  const [busy, setBusy] = useState<"download" | "copy" | null>(null);
  const [copied, setCopied] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const fileName = useMemo(
    () => safeShareFilename(card?.title ?? "entry"),
    [card?.title],
  );

  // Reset transient state whenever the dialog opens for a card.
  useEffect(() => {
    if (!open) return;
    setFormat("portrait");
    setError(null);
    setCopied(false);
    setBusy(null);
  }, [open, card]);

  // Posters are read through the backend as data URLs so drawing them on the
  // canvas never taints it (asset-protocol images can block toBlob()).
  useEffect(() => {
    let cancelled = false;
    posterRef.current = null;
    const path = card?.posterLocalPath ?? null;
    if (!open || !path) {
      setPosterVersion((v) => v + 1);
      return;
    }
    (async () => {
      try {
        const dataUrl = await api.readImageDataUrl(path);
        const img = await loadHtmlImage(dataUrl);
        if (!cancelled) posterRef.current = img;
      } catch {
        if (!cancelled) posterRef.current = null;
      } finally {
        if (!cancelled) setPosterVersion((v) => v + 1);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [open, card?.posterLocalPath]);

  useEffect(() => {
    if (!open || !card) return;
    const canvas = canvasRef.current;
    if (!canvas) return;
    const size = SHARE_CARD_SIZES[format];
    canvas.width = size.width;
    canvas.height = size.height;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;
    drawShareCard(ctx, card, { format, poster: posterRef.current });
  }, [open, card, format, posterVersion]);

  async function handleDownload() {
    if (!card || busy) return;
    setBusy("download");
    setError(null);
    try {
      const canvas = canvasRef.current;
      if (!canvas) return;
      const blob = await canvasToPngBlob(canvas);
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = fileName;
      document.body.appendChild(a);
      a.click();
      a.remove();
      window.setTimeout(() => URL.revokeObjectURL(url), 1000);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(null);
    }
  }

  async function handleCopy() {
    if (!card || busy) return;
    setBusy("copy");
    setError(null);
    try {
      const canvas = canvasRef.current;
      if (!canvas) return;
      const blob = await canvasToPngBlob(canvas);
      if (
        typeof navigator === "undefined" ||
        !navigator.clipboard ||
        typeof navigator.clipboard.write !== "function" ||
        typeof ClipboardItem === "undefined"
      ) {
        setError("Copying images isn't supported here. Use Download PNG instead.");
        return;
      }
      await navigator.clipboard.write([
        new ClipboardItem({ "image/png": blob }),
      ]);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 2000);
    } catch {
      setError("Could not copy the image to the clipboard. Use Download PNG instead.");
    } finally {
      setBusy(null);
    }
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent onClose={() => onOpenChange(false)} className="max-w-md">
        <DialogHeader>
          <DialogTitle>Share Image</DialogTitle>
          <DialogDescription>
            {card
              ? `A ready-to-post card for ${card.title}.`
              : "Choose an entry to share."}
          </DialogDescription>
        </DialogHeader>

        {card && (
          <>
            <div className="flex items-center justify-center gap-1.5 pb-3">
              {SHARE_FORMATS.map((f) => {
                const active = format === f.id;
                const Icon = f.id === "portrait" ? Smartphone : Square;
                return (
                  <Tooltip key={f.id} content={f.hint} side="top">
                    <button
                      type="button"
                      aria-pressed={active}
                      onClick={() => setFormat(f.id)}
                      className={cn(
                        "inline-flex h-8 items-center gap-1.5 rounded-lg border px-3 text-xs font-medium transition-colors cursor-pointer",
                        active
                          ? "border-white/15 bg-[hsl(var(--accent))] text-[hsl(var(--foreground))]"
                          : "border-[hsl(var(--border))] text-[hsl(var(--muted-foreground))] hover:bg-[hsl(var(--accent))]/50 hover:text-[hsl(var(--foreground))]",
                      )}
                    >
                      <Icon className="h-3.5 w-3.5" strokeWidth={1.5} />
                      {f.label}
                    </button>
                  </Tooltip>
                );
              })}
            </div>

            <div className="flex max-h-[54vh] items-center justify-center overflow-hidden rounded-xl border border-[hsl(var(--border))] bg-black/40 p-4">
              <canvas
                ref={canvasRef}
                aria-label={`Share card preview for ${card.title}`}
                className="block h-auto max-h-[48vh] w-auto max-w-full rounded-lg border border-white/10 shadow-2xl"
              />
            </div>

            {error && (
              <p className="mt-2 text-center text-xs text-rose-400">{error}</p>
            )}

            <div className="mt-4 grid grid-cols-2 gap-2">
              <Button
                type="button"
                disabled={busy !== null}
                onClick={handleDownload}
              >
                {busy === "download" ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                ) : (
                  <Download className="h-3.5 w-3.5" strokeWidth={1.5} />
                )}
                Download PNG
              </Button>
              <Button
                type="button"
                variant="outline"
                disabled={busy !== null}
                onClick={handleCopy}
              >
                {busy === "copy" ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                ) : copied ? (
                  <Check className="h-3.5 w-3.5 text-emerald-400" strokeWidth={1.5} />
                ) : (
                  <Copy className="h-3.5 w-3.5" strokeWidth={1.5} />
                )}
                {copied ? "Copied" : "Copy Image"}
              </Button>
            </div>
            <p className="mt-2 flex items-center justify-center gap-1.5 text-[11px] text-[hsl(var(--muted-foreground))]">
              <ImageIcon className="h-3 w-3" strokeWidth={1.5} />
              {fileName}
            </p>
          </>
        )}
      </DialogContent>
    </Dialog>
  );
}
