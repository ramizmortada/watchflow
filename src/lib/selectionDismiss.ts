/**
 * Shared "click outside to exit selection" contract used by every page with
 * multi-select. Interactive selection surfaces opt in with the marker below;
 * dialogs, menus, tooltips and popovers never exit selection.
 */

export const SELECTION_SURFACE_ATTRS = {
  "data-selection-surface": "",
} as const;

export const SELECTION_GUARD_SELECTOR = [
  "[data-selection-surface]",
  "[data-download-selection-surface]",
  "[role='dialog']",
  "[role='menu']",
  "[role='tooltip']",
  "[role='listbox']",
  "[data-radix-popper-content-wrapper]",
].join(", ");

export interface SelectionDismissTarget {
  closest(selector: string): unknown;
}

export interface SelectionDismissInput {
  selectionMode: boolean;
  overlayOpen?: boolean;
  target: SelectionDismissTarget | null;
}

export function shouldExitSelectionOnPointerDown(
  input: SelectionDismissInput,
): boolean {
  if (!input.selectionMode || input.overlayOpen) return false;
  const target = input.target;
  if (!target || typeof target.closest !== "function") return false;
  return !target.closest(SELECTION_GUARD_SELECTOR);
}
