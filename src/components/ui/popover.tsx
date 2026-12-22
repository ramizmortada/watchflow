import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type ReactNode,
  type RefObject,
} from "react";
import { createPortal } from "react-dom";
import { cn } from "@/lib/utils";
import { notePickerOpen } from "@/lib/ui/pickers";

/**
 * Anchored popover for dropdown pickers (colour, font). Rendered in a portal
 * with `position: fixed`, so it overlaps the content below instead of pushing
 * it and is never clipped by scrolling containers. Inside an element marked
 * `data-picker-bounds` (the player's docked subtitle panel) it is clamped to
 * that element, so it can never cover the native video layer beside it.
 *
 * Handles Esc (first closes only the popover) and outside pointer presses.
 */

export interface PopoverProps {
  open: boolean;
  onClose: () => void;
  anchorRef: RefObject<HTMLElement | null>;
  /** Fixed width in px, or "anchor" to follow the trigger (clamped 15–20rem). */
  width?: number | "anchor";
  /** Which edge of the anchor the popover lines up with. */
  align?: "start" | "end";
  gap?: number;
  ariaLabel?: string;
  className?: string;
  children: ReactNode;
}

const EDGE = 8;
const ANCHOR_MIN_WIDTH = 240;
const ANCHOR_MAX_WIDTH = 320;

interface Placement {
  left: number;
  top: number;
  width: number;
  maxHeight: number;
}

export function Popover({
  open,
  onClose,
  anchorRef,
  width = 248,
  align = "start",
  gap = 6,
  ariaLabel,
  className,
  children,
}: PopoverProps) {
  const popRef = useRef<HTMLDivElement | null>(null);
  const [placement, setPlacement] = useState<Placement | null>(null);
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;

  const reposition = useCallback(() => {
    const anchor = anchorRef.current;
    const pop = popRef.current;
    if (!anchor || !pop) return;
    const a = anchor.getBoundingClientRect();
    const boundsEl = anchor.closest("[data-picker-bounds]");
    const b = boundsEl
      ? boundsEl.getBoundingClientRect()
      : {
          left: 0,
          top: 0,
          right: window.innerWidth,
          bottom: window.innerHeight,
          width: window.innerWidth,
          height: window.innerHeight,
        };
    const maxWidth = Math.max(160, b.width - EDGE * 2);
    const requested =
      width === "anchor"
        ? Math.min(Math.max(a.width, ANCHOR_MIN_WIDTH), ANCHOR_MAX_WIDTH)
        : width;
    const w = Math.min(Math.max(requested, 160), maxWidth);
    const maxHeight = Math.max(120, b.height - EDGE * 2);
    const h = Math.min(pop.offsetHeight, maxHeight);

    const minLeft = b.left + EDGE;
    const maxLeft = Math.max(minLeft, b.right - EDGE - w);
    const left = Math.min(Math.max(align === "end" ? a.right - w : a.left, minLeft), maxLeft);

    let top = a.bottom + gap;
    if (top + h > b.bottom - EDGE) {
      const above = a.top - gap - h;
      if (above >= b.top + EDGE) {
        top = above;
      } else {
        top = Math.max(b.top + EDGE, b.bottom - EDGE - h);
      }
    }

    setPlacement((prev) =>
      prev &&
      prev.left === left &&
      prev.top === top &&
      prev.width === w &&
      prev.maxHeight === maxHeight
        ? prev
        : { left, top, width: w, maxHeight },
    );
  }, [anchorRef, width, align, gap]);

  // Position after mount / on open, and keep it glued to the trigger.
  useLayoutEffect(() => {
    if (!open) {
      setPlacement(null);
      return;
    }
    reposition();
  }, [open, reposition]);

  useEffect(() => {
    if (!open) return;
    const onScrollOrResize = () => reposition();
    window.addEventListener("resize", onScrollOrResize);
    window.addEventListener("scroll", onScrollOrResize, true);
    const pop = popRef.current;
    const observer = pop ? new ResizeObserver(() => reposition()) : null;
    if (pop && observer) observer.observe(pop);
    return () => {
      window.removeEventListener("resize", onScrollOrResize);
      window.removeEventListener("scroll", onScrollOrResize, true);
      observer?.disconnect();
    };
  }, [open, reposition]);

  // Esc closes the popover first (capture phase, so parent panels and the
  // player window do not also react); pointer presses outside close it too.
  useEffect(() => {
    if (!open) return;
    const release = notePickerOpen();
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      event.preventDefault();
      event.stopImmediatePropagation();
      event.stopPropagation();
      onCloseRef.current();
    };
    const onPointerDown = (event: PointerEvent) => {
      const target = event.target as Node | null;
      if (!target) return;
      if (popRef.current?.contains(target)) return;
      if (anchorRef.current?.contains(target)) return;
      onCloseRef.current();
    };
    window.addEventListener("keydown", onKeyDown, true);
    window.addEventListener("pointerdown", onPointerDown, true);
    return () => {
      window.removeEventListener("keydown", onKeyDown, true);
      window.removeEventListener("pointerdown", onPointerDown, true);
      release();
    };
  }, [open, anchorRef]);

  if (!open) return null;

  return createPortal(
    <div
      ref={popRef}
      role="dialog"
      aria-label={ariaLabel}
      style={{
        position: "fixed",
        left: placement?.left ?? 0,
        top: placement?.top ?? 0,
        width: placement?.width ?? (width === "anchor" ? ANCHOR_MIN_WIDTH : width),
        maxHeight: placement?.maxHeight,
        visibility: placement ? "visible" : "hidden",
      }}
      className={cn(
        "z-[100] overflow-y-auto overscroll-contain rounded-xl border border-white/10 bg-[#1a1a1d] p-2 text-zinc-100 shadow-[0_12px_32px_rgba(0,0,0,0.6)]",
        className,
      )}
    >
      {children}
    </div>,
    document.body,
  );
}
