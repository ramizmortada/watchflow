import { useCallback, useEffect, useRef, useState } from "react";
import { emit, listen, type UnlistenFn } from "@tauri-apps/api/event";
import { localImageUrl } from "@/lib/api";
import { playerApi } from "@/lib/player/api";
import { chapterAt, type Chapter } from "@/lib/player/chapters";
import type { SeekHoverInfo } from "./SeekBar";
import {
  SEEK_PREVIEW_HEIGHT_TEXT_ONLY,
  SEEK_PREVIEW_HEIGHT_WITH_THUMB,
  SEEK_PREVIEW_WIDTH,
  type SeekPreviewPayload,
} from "./SeekPreviewOverlay";

function bucketStepMs(durationMs: number): number {
  if (durationMs <= 300_000) return 1_000;
  if (durationMs <= 1_800_000) return 2_000;
  if (durationMs <= 7_200_000) return 4_000;
  return 6_000;
}

function quantizeMs(positionMs: number, durationMs: number): number {
  const step = bucketStepMs(durationMs);
  const clamped = durationMs > 0 ? Math.min(positionMs, Math.max(0, durationMs - 250)) : positionMs;
  return Math.floor(Math.max(0, clamped) / step) * step;
}

function formatPreviewTime(ms: number): string {
  if (!Number.isFinite(ms) || ms < 0) ms = 0;
  const total = Math.floor(ms / 1000);
  const hours = Math.floor(total / 3600);
  const minutes = Math.floor((total % 3600) / 60);
  const seconds = total % 60;
  const mm = hours > 0 ? String(minutes).padStart(2, "0") : String(minutes);
  const ss = String(seconds).padStart(2, "0");
  return hours > 0 ? `${hours}:${mm}:${ss}` : `${mm}:${ss}`;
}

const thumbCache = new Map<string, string>();

export interface UseSeekPreviewParams {
  hoverInfo: SeekHoverInfo | null;
  sourcePath: string | null;
  durationMs: number;
  chapters: readonly Chapter[];
  enabled: boolean;
}

/**
 * Drives the owned `player-seek-preview` overlay window using a leading+trailing
 * single-flight fetch loop (never drops/stalls while the cursor moves) and
 * `requestAnimationFrame`-throttled window positioning.
 */
export function useSeekPreview({
  hoverInfo,
  sourcePath,
  durationMs,
  chapters,
  enabled,
}: UseSeekPreviewParams): void {
  const isLocalFile = !!sourcePath && !/^https?:\/\//i.test(sourcePath);
  const [imageState, setImageState] = useState<{ src: string | null; loading: boolean }>({
    src: null,
    loading: false,
  });

  const lastFileRef = useRef<string | null>(null);
  const lastSrcRef = useRef<string | null>(null);
  const latestPayloadRef = useRef<SeekPreviewPayload | null>(null);
  const inFlightRef = useRef(false);
  const pendingReqRef = useRef<{ path: string; bucketMs: number; durationMs: number; key: string } | null>(null);
  const pendingPlacementRef = useRef<{
    anchorXCss: number;
    anchorYCss: number;
    widthCss: number;
    heightCss: number;
  } | null>(null);
  const rafIdRef = useRef<number | null>(null);

  if (lastFileRef.current !== sourcePath) {
    lastFileRef.current = sourcePath;
    lastSrcRef.current = null;
  }

  const pumpQueue = useCallback(() => {
    if (inFlightRef.current) return;
    const next = pendingReqRef.current;
    if (!next) return;
    pendingReqRef.current = null;
    inFlightRef.current = true;

    void playerApi
      .seekThumbnail(next.path, next.bucketMs, next.durationMs)
      .then((filePath) => {
        if (!filePath) return;
        const url = localImageUrl(filePath);
        if (!url) return;
        thumbCache.set(next.key, url);
        if (thumbCache.size > 400) {
          const first = thumbCache.keys().next().value;
          if (first !== undefined) thumbCache.delete(first);
        }
        if (lastFileRef.current === next.path) {
          lastSrcRef.current = url;
          setImageState({ src: url, loading: false });
        }
      })
      .catch(() => {})
      .finally(() => {
        inFlightRef.current = false;
        if (pendingReqRef.current) {
          pumpQueue();
        } else if (lastFileRef.current === next.path) {
          setImageState((prev) => (prev.loading ? { ...prev, loading: false } : prev));
        }
      });
  }, []);

  const bucketMs = hoverInfo && enabled ? quantizeMs(hoverInfo.ms, durationMs) : null;
  const bucketKey =
    isLocalFile && sourcePath && bucketMs !== null ? `${sourcePath}|${bucketMs}` : null;

  useEffect(() => {
    if (!bucketKey || !sourcePath || bucketMs === null) {
      pendingReqRef.current = null;
      setImageState({ src: null, loading: false });
      return;
    }

    const cached = thumbCache.get(bucketKey);
    if (cached) {
      pendingReqRef.current = null;
      lastSrcRef.current = cached;
      setImageState({ src: cached, loading: false });
      return;
    }

    setImageState({ src: lastSrcRef.current, loading: true });
    pendingReqRef.current = {
      path: sourcePath,
      bucketMs,
      durationMs,
      key: bucketKey,
    };
    pumpQueue();
  }, [bucketKey, bucketMs, durationMs, pumpQueue, sourcePath]);

  // Re-emit latest payload when the preview window finishes its first mount.
  useEffect(() => {
    let disposed = false;
    let unlisten: UnlistenFn | undefined;
    listen("player://seek-preview-ready", () => {
      if (latestPayloadRef.current) {
        void emit("player://seek-preview", latestPayloadRef.current).catch(() => {});
      }
    })
      .then((fn) => {
        if (disposed) fn();
        else unlisten = fn;
      })
      .catch(() => {});
    return () => {
      disposed = true;
      unlisten?.();
    };
  }, []);

  // Push payload and rAF-throttle window placement.
  useEffect(() => {
    if (!enabled || !hoverInfo) {
      latestPayloadRef.current = null;
      pendingPlacementRef.current = null;
      if (rafIdRef.current !== null) {
        window.cancelAnimationFrame(rafIdRef.current);
        rafIdRef.current = null;
      }
      void playerApi.setSeekPreview(null).catch(() => {});
      return;
    }

    const chapter = chapters.length > 0 ? chapterAt(chapters, hoverInfo.ms) : null;
    const payload: SeekPreviewPayload = {
      ms: hoverInfo.ms,
      timeLabel: formatPreviewTime(hoverInfo.ms),
      chapterTitle: chapter?.title ?? null,
      imageSrc: isLocalFile ? imageState.src : null,
      loading: isLocalFile ? imageState.loading : false,
      hasThumbnail: isLocalFile,
    };
    latestPayloadRef.current = payload;

    void emit("player://seek-preview", payload).catch(() => {});

    pendingPlacementRef.current = {
      anchorXCss: hoverInfo.anchorXCss,
      anchorYCss: hoverInfo.anchorYCss - 8,
      widthCss: SEEK_PREVIEW_WIDTH,
      heightCss: isLocalFile ? SEEK_PREVIEW_HEIGHT_WITH_THUMB : SEEK_PREVIEW_HEIGHT_TEXT_ONLY,
    };

    if (rafIdRef.current === null) {
      rafIdRef.current = window.requestAnimationFrame(() => {
        rafIdRef.current = null;
        const placement = pendingPlacementRef.current;
        if (placement) {
          void playerApi.setSeekPreview(placement).catch(() => {});
        }
      });
    }
  }, [chapters, enabled, hoverInfo, imageState.loading, imageState.src, isLocalFile]);

  // Hide the preview window if ControlBar unmounts (e.g. chrome auto-hides).
  useEffect(() => {
    return () => {
      latestPayloadRef.current = null;
      pendingPlacementRef.current = null;
      if (rafIdRef.current !== null) {
        window.cancelAnimationFrame(rafIdRef.current);
        rafIdRef.current = null;
      }
      void playerApi.setSeekPreview(null).catch(() => {});
    };
  }, []);
}
