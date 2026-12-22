/**
 * Lets the Settings shortcut capture (D2) temporarily take over the keyboard:
 * the capture field swallows every key, and the main window's global key
 * handlers check this flag so e.g. Alt+Left does not navigate while recording.
 */
let captureActive = false;

export function setKeyCaptureActive(active: boolean): void {
  captureActive = active;
}

export function isKeyCaptureActive(): boolean {
  return captureActive;
}
