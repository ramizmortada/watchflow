import { useCallback, useEffect, useRef, useState } from "react";
import type { Chapter } from "@/lib/player/chapters";

export interface SeekHoverInfo {
  ms: number;
  /** Hovered X coordinate in CSS pixels relative to the current webview. */
  anchorXCss: number;
  /** Top edge of the seek track in CSS pixels relative to the current webview. */
  anchorYCss: number;
}

interface SeekBarProps {
  /** Played position in ms (may be a local preview while dragging). */
  positionMs: number;
  durationMs: number;
  /** Buffered position in ms (>= positionMs). */
  bufferedMs: number;
  /** Chapter start times (ms) drawn as ticks on the track (D3). */
  chapters?: readonly Chapter[];
  disabled?: boolean;
  /** Reports a seek to `ms` when the pointer is released. */
  onSeek: (ms: number) => void;
  /** True while the pointer is held down on the bar. */
  onDraggingChange: (dragging: boolean) => void;
  /** Hovered time under the pointer, or null when the pointer leaves. */
  onHoverChange: (ms: number | null, info?: SeekHoverInfo | null) => void;
}

function clamp01(value: number): number {
  return Math.min(1, Math.max(0, value));
}

/**
 * Click + drag seek bar. Draws buffered and played fills; the parent decides
 * what to show for "current time" (drag preview, hover time or live position).
 */
export default function SeekBar({
  positionMs,
  durationMs,
  bufferedMs,
  chapters = [],
  disabled = false,
  onSeek,
  onDraggingChange,
  onHoverChange,
}: SeekBarProps) {
  const trackRef = useRef<HTMLDivElement | null>(null);
  const [dragMs, setDragMs] = useState<number | null>(null);
  const draggingRef = useRef(false);
  const durationRef = useRef(durationMs);
  durationRef.current = durationMs;

  const hoverInfoFromPointer = useCallback((clientX: number): SeekHoverInfo | null => {
    const el = trackRef.current;
    if (!el) return null;
    const rect = el.getBoundingClientRect();
    if (rect.width <= 0) return null;
    const clampedX = Math.min(rect.right, Math.max(rect.left, clientX));
    const ms = clamp01((clampedX - rect.left) / rect.width) * durationRef.current;
    return {
      ms,
      anchorXCss: clampedX,
      anchorYCss: rect.top,
    };
  }, []);

  const msFromPointer = useCallback((clientX: number): number => {
    const el = trackRef.current;
    if (!el) return 0;
    const rect = el.getBoundingClientRect();
    if (rect.width <= 0) return 0;
    return clamp01((clientX - rect.left) / rect.width) * durationRef.current;
  }, []);

  const finishDrag = useCallback(
    (commit: boolean, clientX?: number) => {
      if (!draggingRef.current) return;
      draggingRef.current = false;
      if (commit && clientX !== undefined) {
        const ms = msFromPointer(clientX);
        setDragMs(null);
        onHoverChange(null, null);
        onDraggingChange(false);
        onSeek(ms);
      } else {
        setDragMs(null);
        onHoverChange(null, null);
        onDraggingChange(false);
      }
    },
    [msFromPointer, onDraggingChange, onHoverChange, onSeek],
  );

  // The pointer can be released outside the bar or the window.
  useEffect(() => {
    if (dragMs === null) return;
    const handleUp = (event: PointerEvent) => finishDrag(true, event.clientX);
    const handleCancel = () => finishDrag(false);
    window.addEventListener("pointerup", handleUp);
    window.addEventListener("pointercancel", handleCancel);
    return () => {
      window.removeEventListener("pointerup", handleUp);
      window.removeEventListener("pointercancel", handleCancel);
    };
  }, [dragMs, finishDrag]);

  const displayMs = dragMs ?? positionMs;
  const playedPct = durationMs > 0 ? clamp01(displayMs / durationMs) * 100 : 0;
  const bufferedPct =
    durationMs > 0 ? clamp01(Math.max(bufferedMs, displayMs) / durationMs) * 100 : 0;

  return (
    <div
      role="slider"
      aria-label="Seek"
      aria-valuemin={0}
      aria-valuemax={Math.round(durationMs / 1000)}
      aria-valuenow={Math.round(displayMs / 1000)}
      aria-disabled={disabled || undefined}
      className={`group relative flex h-5 items-center ${disabled ? "cursor-default opacity-50" : "cursor-pointer"}`}
      onPointerDown={(event) => {
        if (disabled || durationMs <= 0 || event.button !== 0) return;
        event.preventDefault();
        const info = hoverInfoFromPointer(event.clientX);
        const ms = info?.ms ?? msFromPointer(event.clientX);
        draggingRef.current = true;
        setDragMs(ms);
        onHoverChange(ms, info);
        onDraggingChange(true);
      }}
      onPointerMove={(event) => {
        if (disabled || durationMs <= 0) return;
        const info = hoverInfoFromPointer(event.clientX);
        const ms = info?.ms ?? msFromPointer(event.clientX);
        if (draggingRef.current) {
          setDragMs(ms);
          onHoverChange(ms, info);
        } else {
          onHoverChange(ms, info);
        }
      }}
      onPointerLeave={() => {
        if (!draggingRef.current) onHoverChange(null, null);
      }}
    >
      <div ref={trackRef} className="relative h-1 w-full overflow-visible rounded-full bg-white/15">
        <div
          className="absolute inset-y-0 left-0 rounded-full bg-white/25"
          style={{ width: `${bufferedPct}%` }}
        />
        <div
          className="absolute inset-y-0 left-0 rounded-full bg-white"
          style={{ width: `${playedPct}%` }}
        />
        {/* Chapter ticks: short marks over the fills, visible on both the
            played (white) and unplayed (dim) parts of the track. */}
        {durationMs > 0 &&
          chapters.map((chapter) => {
            if (chapter.timeMs <= 0 || chapter.timeMs >= durationMs) return null;
            return (
              <span
                key={`${chapter.index}-${chapter.timeMs}`}
                aria-hidden="true"
                title={chapter.title}
                className="pointer-events-none absolute top-1/2 h-2.5 w-[2px] -translate-x-1/2 -translate-y-1/2 rounded-full bg-zinc-950/80 shadow-[0_0_0_1px_rgba(255,255,255,0.45)]"
                style={{ left: `${(chapter.timeMs / durationMs) * 100}%` }}
              />
            );
          })}
        <div
          className="absolute top-1/2 h-3 w-3 -translate-x-1/2 -translate-y-1/2 rounded-full bg-white opacity-0 shadow transition-opacity group-hover:opacity-100"
          style={{ left: `${playedPct}%`, opacity: dragMs !== null ? 1 : undefined }}
        />
      </div>
    </div>
  );
}
