/**
 * Tracks inline colour/font pickers that are currently expanded so parent
 * panels (the player's subtitle panel) let Esc close the picker first instead
 * of navigating back or closing the whole panel.
 */
let openPickers = 0;

/** Marks a picker as open; call the returned function when it closes. */
export function notePickerOpen(): () => void {
  openPickers += 1;
  let released = false;
  return () => {
    if (released) return;
    released = true;
    openPickers -= 1;
  };
}

export function hasOpenPicker(): boolean {
  return openPickers > 0;
}
