import { useEffect, useRef } from "react";
import { shouldExitSelectionOnPointerDown } from "@/lib/selectionDismiss";

interface UseSelectionDismissOptions {
  /** True while selection mode is active. */
  active: boolean;
  /** Exits selection mode and clears the current selection. */
  onExit: () => void;
  /** Suppresses dismissal while a modal overlay is open. */
  overlayOpen?: boolean;
}

/**
 * Consistent dismissal for selection mode: clicking outside selection surfaces
 * (cards, rows, toolbar select button, action bar, popovers) exits selection,
 * and Escape does the same unless a modal overlay is open.
 */
export function useSelectionDismiss({
  active,
  onExit,
  overlayOpen = false,
}: UseSelectionDismissOptions) {
  const onExitRef = useRef(onExit);
  onExitRef.current = onExit;

  useEffect(() => {
    if (!active) return;

    const handlePointerDown = (e: PointerEvent) => {
      const target = e.target as Element | null;
      if (
        !shouldExitSelectionOnPointerDown({
          selectionMode: active,
          overlayOpen,
          target: target && typeof target.closest === "function" ? target : null,
        })
      ) {
        return;
      }
      onExitRef.current();
    };

    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.defaultPrevented || overlayOpen) return;
      if (e.key !== "Escape") return;
      // An open inline popover (tag combo box, select) consumes Escape first.
      if (document.querySelector("[data-selection-popover]")) return;
      onExitRef.current();
    };

    document.addEventListener("pointerdown", handlePointerDown, true);
    window.addEventListener("keydown", handleKeyDown);
    return () => {
      document.removeEventListener("pointerdown", handlePointerDown, true);
      window.removeEventListener("keydown", handleKeyDown);
    };
  }, [active, overlayOpen]);
}
