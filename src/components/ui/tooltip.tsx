import * as React from "react";
import { createPortal } from "react-dom";
import { cn } from "@/lib/utils";

export interface TooltipProps {
  content: React.ReactNode;
  side?: "top" | "bottom" | "left" | "right";
  delayMs?: number;
  children: React.ReactNode;
  className?: string;
  /** Inline style for the trigger wrapper (e.g. a percentage width for chart bars). */
  style?: React.CSSProperties;
  /** Let long content wrap instead of staying on one line (for paths, titles, review bodies). */
  multiline?: boolean;
  /**
   * Optional element that bounds the bubble instead of the viewport. The
   * player uses this so tooltips stay inside the header / footer bar strip
   * (the native video host above the webview would otherwise cover them).
   */
  boundaryRef?: React.RefObject<HTMLElement | null>;
  /**
   * Tight bubble for short bars (the 72 px player footer): smaller padding,
   * text and gap so the bubble fits above the trigger without covering it.
   */
  compact?: boolean;
}

export function Tooltip({
  content,
  side = "top",
  delayMs = 150,
  children,
  className,
  style,
  multiline = false,
  boundaryRef,
  compact = false,
}: TooltipProps) {
  const [open, setOpen] = React.useState(false);
  const [coords, setCoords] = React.useState<{
    top: number;
    left: number;
    ready: boolean;
  }>({ top: 0, left: 0, ready: false });
  const triggerRef = React.useRef<HTMLSpanElement>(null);
  const tooltipRef = React.useRef<HTMLDivElement>(null);
  const timerRef = React.useRef<number | null>(null);

  const clearTimer = React.useCallback(() => {
    if (timerRef.current !== null) {
      window.clearTimeout(timerRef.current);
      timerRef.current = null;
    }
  }, []);

  React.useEffect(() => () => clearTimer(), [clearTimer]);

  React.useEffect(() => {
    const hide = () => {
      clearTimer();
      setOpen(false);
    };
    const onVisibility = () => {
      if (document.hidden) hide();
    };
    window.addEventListener("blur", hide);
    document.addEventListener("visibilitychange", onVisibility);
    return () => {
      window.removeEventListener("blur", hide);
      document.removeEventListener("visibilitychange", onVisibility);
    };
  }, [clearTimer]);

  React.useLayoutEffect(() => {
    if (!open) return;
    const triggerEl = triggerRef.current;
    const tipEl = tooltipRef.current;
    if (!triggerEl || !tipEl) return;

    const triggerRect = triggerEl.getBoundingClientRect();
    const tipRect = tipEl.getBoundingClientRect();
    const gap = compact ? 4 : 6;
    const padX = compact ? 4 : 8;
    const padY = compact ? 2 : 8;

    let top = triggerRect.top - tipRect.height - gap;
    let left = triggerRect.left + (triggerRect.width - tipRect.width) / 2;

    if (side === "bottom") {
      top = triggerRect.bottom + gap;
    } else if (side === "left") {
      top = triggerRect.top + (triggerRect.height - tipRect.height) / 2;
      left = triggerRect.left - tipRect.width - gap;
    } else if (side === "right") {
      top = triggerRect.top + (triggerRect.height - tipRect.height) / 2;
      left = triggerRect.right + gap;
    }

    // Clamp cleanly inside the boundary element (when given) or the viewport
    const boundary = boundaryRef?.current;
    const rect = boundary?.getBoundingClientRect();
    const minLeft = rect ? rect.left : 0;
    const minTop = rect ? rect.top : 0;
    const maxRight = rect ? rect.right : window.innerWidth;
    const maxBottom = rect ? rect.bottom : window.innerHeight;
    const maxLeft = Math.max(minLeft + padX, maxRight - tipRect.width - padX);
    const maxTop = Math.max(minTop + padY, maxBottom - tipRect.height - padY);
    left = Math.min(Math.max(minLeft + padX, left), maxLeft);
    top = Math.min(Math.max(minTop + padY, top), maxTop);

    setCoords({ top, left, ready: true });
  }, [open, side, content, boundaryRef, compact]);

  function handleShow() {
    if (!content) return;
    clearTimer();
    timerRef.current = window.setTimeout(() => {
      setCoords((prev) => ({ ...prev, ready: false }));
      setOpen(true);
    }, delayMs);
  }

  function handleHide() {
    clearTimer();
    setOpen(false);
  }

  return (
    <span
      ref={triggerRef}
      onMouseEnter={handleShow}
      onMouseLeave={handleHide}
      onMouseDown={handleHide}
      onFocus={(e) => {
        // Only open on keyboard focus, not when restoring/focusing the window after a mouse click
        if (e.target instanceof HTMLElement && e.target.matches(":focus-visible")) {
          handleShow();
        }
      }}
      onBlur={handleHide}
      className={cn("inline-flex", className)}
      style={style}
    >
      {children}
      {open &&
        content &&
        createPortal(
          <div
            ref={tooltipRef}
            role="tooltip"
            style={{ top: coords.top, left: coords.left }}
            className={cn(
              "pointer-events-none fixed z-[100] max-w-xs rounded-md border border-[hsl(var(--border))] bg-[hsl(var(--popover))] font-medium text-[hsl(var(--foreground))] shadow-lg",
              multiline ? "whitespace-normal break-words text-left" : "whitespace-nowrap",
              compact ? "px-2 py-0.5 text-[10px] leading-tight" : "px-2.5 py-1 text-[11px]",
              !coords.ready && "opacity-0",
            )}
          >
            {content}
          </div>,
          document.body,
        )}
    </span>
  );
}
