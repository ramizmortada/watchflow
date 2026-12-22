/**
 * Bottom-right cards drawn over the native video (Round 4, redesigned in
 * Round 5). Layout B puts the mpv host above WebView2, so the completion
 * toast and the next-episode countdown cannot be DOM elements over the video.
 * Instead they are rendered as ASS events by mpv (`osd-overlay`, id 2) in the
 * stage's physical pixel space, and their buttons are reported back to Rust
 * as hit regions so the player pointer watcher can turn clicks into
 * `player://overlay-action` events instead of play/pause or a window drag.
 *
 * Round 5 layout: one row of same-height (60 px) cards sitting side by side at
 * the bottom-right, bottom-aligned, with a two-line text block (title + dim
 * meta) and one clearly primary button per card (emerald fill), quiet
 * secondary buttons and a text-only ghost Cancel. The last card in the list
 * sits closest to the corner.
 *
 * Pure layout + ASS string building so it can be checked from Node.
 */

export interface OverlayCardButton {
  /** Unique id sent back by Rust when the button is clicked. */
  id: string;
  label: string;
  onPress: () => void;
  /** `primary` = filled emerald; `secondary` = quiet bordered; `ghost` = text only. Default `secondary`. */
  kind?: "primary" | "secondary" | "ghost";
}

export interface OverlayCardSpec {
  id: string;
  /** Glyph drawn before the title (e.g. "✓" for the completion toast). */
  icon?: string;
  /** Main line of the card. */
  title: string;
  /** Optional dimmer second line (e.g. "S01E02 · Pilot"). */
  meta?: string;
  /** `toast` draws an emerald icon; `plain` is the neutral dark card. */
  tone: "toast" | "plain";
  buttons: OverlayCardButton[];
}

/** Clickable / blocking rectangle in stage physical pixels (relative to stage top-left). */
export interface OverlayRegion {
  id: string;
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface OverlayLayout {
  /** ASS event lines for `osd-overlay` id 2, or "" when there are no cards. */
  data: string;
  regions: OverlayRegion[];
}

/** Distance from the stage's right / bottom edges (CSS px). */
export const OVERLAY_CARD_MARGIN = 20;
/** Horizontal gap between side-by-side cards (CSS px). */
export const OVERLAY_CARD_GAP = 12;
/** Shared card height (CSS px). */
export const OVERLAY_CARD_HEIGHT = 60;

const ICON_SIZE = 14;
const ICON_WIDTH = 14;
const ICON_GAP = 8;
const TITLE_SIZE = 14;
const META_SIZE = 12;
const TITLE_LINE = 17;
const META_LINE = 15;
const TITLE_META_GAP = 2;
const CARD_RADIUS = 12;
const CARD_PAD_X = 16;
const BUTTON_HEIGHT = 32;
const BUTTON_RADIUS = 8;
const BUTTON_PAD_X = 12;
const BUTTON_SIZE = 13;
const BUTTON_LINE = 15;
const BUTTON_MIN_WIDTH = 52;
/** Gap between the text block and the button row. */
const ACTION_GAP = 16;
const BUTTON_GAP = 8;
/** Max width of the title / dim meta (CSS px) before it is truncated. */
const TITLE_MAX_WIDTH = 260;
const META_MAX_WIDTH = 220;

// ASS colours are &HBBGGRR&. Alpha is &HAA& where 00 = opaque, FF = invisible.
const COLOR_TEXT = "F5F4F4"; // #F4F4F5 zinc-100
const COLOR_DIM = "AAA1A1"; // #A1A1AA zinc-400
const COLOR_EMERALD = "B7E76E"; // #6EE7B7 emerald-300
const COLOR_DARK_TEXT = "0E1307"; // #07130E dark text on the emerald fill
const COLOR_CARD_BG = "1B1817"; // #17181B graphite card
const COLOR_CARD_BORDER = "312C2B"; // #2B2C31 hairline
const COLOR_SECONDARY_BG = "2B2625"; // #25262B
const COLOR_SECONDARY_BORDER = "423B3A"; // #3A3B42

/** Rough Segoe UI text width at `fontSize` px, used for fixed-size card layout. */
export function estimateTextWidth(text: string, fontSize: number): number {
  let units = 0;
  for (const ch of text) {
    if (ch === " ") units += 0.3;
    else if ("ilI.,'|!:;".includes(ch)) units += 0.3;
    else if ("fjrt".includes(ch)) units += 0.38;
    else if ("mwMW".includes(ch)) units += 0.86;
    else if ("ABCDEFGHIJKLMNOPQRSTUVWXYZ".includes(ch)) units += 0.66;
    else if ("0123456789".includes(ch)) units += 0.58;
    else if ("()[]-–—/\\".includes(ch)) units += 0.4;
    else units += 0.56;
  }
  return units * fontSize;
}

/** Shortens `text` with an ellipsis so its estimated width fits `maxWidth`. */
export function truncateToWidth(text: string, fontSize: number, maxWidth: number): string {
  if (estimateTextWidth(text, fontSize) <= maxWidth) return text;
  let out = text;
  while (out.length > 1 && estimateTextWidth(`${out}…`, fontSize) > maxWidth) {
    out = out.slice(0, -1);
  }
  return `${out.trimEnd()}…`;
}

/** Rounded rectangle path for ASS vector drawings (`\p1`). */
export function roundedRectPath(
  x: number,
  y: number,
  w: number,
  h: number,
  r: number,
): string {
  const k = 0.5522847498 * r;
  const n = (v: number) => (Math.round(v * 10) / 10).toString();
  const pt = (a: number, b: number) => `${n(a)} ${n(b)}`;
  const parts: string[] = [];
  parts.push(`m ${pt(x + r, y)}`);
  parts.push(`l ${pt(x + w - r, y)}`);
  parts.push(`b ${pt(x + w - r + k, y)} ${pt(x + w, y + r - k)} ${pt(x + w, y + r)}`);
  parts.push(`l ${pt(x + w, y + h - r)}`);
  parts.push(`b ${pt(x + w, y + h - r + k)} ${pt(x + w - r + k, y + h)} ${pt(x + w - r, y + h)}`);
  parts.push(`l ${pt(x + r, y + h)}`);
  parts.push(`b ${pt(x + r - k, y + h)} ${pt(x, y + h - r + k)} ${pt(x, y + h - r)}`);
  parts.push(`l ${pt(x, y + r)}`);
  parts.push(`b ${pt(x, y + r - k)} ${pt(x + r - k, y)} ${pt(x + r, y)}`);
  return parts.join(" ");
}

function escapeAssText(text: string): string {
  return text.replace(/\r?\n/g, "\\N").replace(/\{/g, "\\{");
}

/**
 * Filled vector shape. The outline is kept fully transparent (`\3a&HFF&`):
 * mpv's OSD style is `BorderStyle=3` (opaque box), and for `\p1` drawings
 * libass draws that box at the overlay origin (top-left) instead of around
 * the shape. Borders are therefore layered filled rects (see `panelEvents`).
 */
function shapeEvent(path: string, fill: string): string {
  return `{\\an7\\pos(0,0)\\p1\\bord0\\shad0\\1c&H${fill}&\\1a&H00&\\3a&HFF&}${path}`;
}

/**
 * Rounded panel with a real border: an outer rect filled with the border
 * colour and an inset inner rect filled with the panel colour.
 */
function panelEvents(
  x: number,
  y: number,
  w: number,
  h: number,
  radius: number,
  fill: string,
  border: string,
  borderWidth: number,
): string[] {
  const b = Math.max(1, borderWidth);
  const innerW = Math.max(0, w - b * 2);
  const innerH = Math.max(0, h - b * 2);
  return [
    shapeEvent(roundedRectPath(x, y, w, h, radius), border),
    shapeEvent(
      roundedRectPath(x + b, y + b, innerW, innerH, Math.max(0, radius - b)),
      fill,
    ),
  ];
}

function textEvent(
  x: number,
  y: number,
  text: string,
  fontSize: number,
  color: string,
  bold = false,
): string {
  return `{\\an7\\pos(${Math.round(x)},${Math.round(y)})\\fnSegoe UI\\fs${fontSize}\\b${bold ? 1 : 0}\\bord0\\shad0\\1c&H${color}&\\1a&H00&\\3a&HFF&}${escapeAssText(text)}`;
}

/** Card measurements in CSS px, relative to the card's top-left. */
interface MeasuredCard {
  spec: OverlayCardSpec;
  height: number;
  width: number;
  iconX: number;
  textX: number;
  title: string;
  meta: string;
  buttons: Array<{
    id: string;
    label: string;
    kind: "primary" | "secondary" | "ghost";
    x: number;
    width: number;
    height: number;
    y: number;
  }>;
}

function measureCard(spec: OverlayCardSpec): MeasuredCard {
  const height = OVERLAY_CARD_HEIGHT;
  const pad = CARD_PAD_X;

  const iconW = spec.icon ? ICON_WIDTH + ICON_GAP : 0;
  const title = truncateToWidth(spec.title, TITLE_SIZE, TITLE_MAX_WIDTH);
  const meta = spec.meta ? truncateToWidth(spec.meta, META_SIZE, META_MAX_WIDTH) : "";
  const contentW = Math.max(
    Math.ceil(estimateTextWidth(title, TITLE_SIZE)),
    meta ? Math.ceil(estimateTextWidth(meta, META_SIZE)) : 0,
  );

  const buttons = spec.buttons.map((button) => ({
    id: button.id,
    label: button.label,
    kind: button.kind ?? "secondary",
    width: Math.max(
      BUTTON_MIN_WIDTH,
      Math.ceil(estimateTextWidth(button.label, BUTTON_SIZE) + BUTTON_PAD_X * 2),
    ),
    height: BUTTON_HEIGHT,
    x: 0,
    y: Math.round((height - BUTTON_HEIGHT) / 2),
  }));
  const buttonsW =
    buttons.reduce((sum, b) => sum + b.width, 0) + BUTTON_GAP * Math.max(0, buttons.length - 1);

  const width = Math.ceil(
    pad * 2 +
      iconW +
      contentW +
      (buttons.length > 0 ? ACTION_GAP : 0) +
      buttonsW,
  );

  // Right-align the button row inside the card.
  let buttonX = width - pad - buttonsW;
  for (const button of buttons) {
    button.x = buttonX;
    buttonX += button.width + BUTTON_GAP;
  }

  return {
    spec,
    height,
    width,
    iconX: pad,
    textX: pad + iconW,
    title,
    meta,
    buttons,
  };
}

/**
 * Lays out the cards side by side at the bottom-right of the stage. `width`
 * and `height` are the stage's physical pixel size (the mpv host size);
 * `scale` is the device pixel ratio so CSS sizes stay consistent across DPI.
 */
export function layoutOverlayCards(
  cards: OverlayCardSpec[],
  width: number,
  height: number,
  scale = 1,
): OverlayLayout {
  if (cards.length === 0 || width <= 0 || height <= 0) {
    return { data: "", regions: [] };
  }

  const px = (css: number) => Math.round(css * scale);
  const margin = px(OVERLAY_CARD_MARGIN);
  const gap = px(OVERLAY_CARD_GAP);
  const measured = cards.map(measureCard);

  // One horizontal row: the last card in the list sits closest to the
  // bottom-right corner, the others line up to its left. All edges bottom-aligned.
  let cursorRight = width - margin;
  const placed: Array<{ card: MeasuredCard; x: number; y: number; w: number; h: number }> = [];
  const rowBottom = height - margin;
  for (let i = measured.length - 1; i >= 0; i -= 1) {
    const card = measured[i];
    const w = px(card.width);
    const h = px(card.height);
    const x = Math.max(0, cursorRight - w);
    const y = Math.max(0, rowBottom - h);
    cursorRight = x - gap;
    placed.unshift({ card, x, y, w, h });
  }

  const events: string[] = [];
  const regions: OverlayRegion[] = [];
  const borderWidth = Math.max(1, px(1));

  for (const { card, x, y, w, h } of placed) {
    // The card body blocks video gestures (clicks on the text do nothing).
    regions.push({ id: `card:${card.spec.id}`, x, y, width: w, height: h });
    events.push(
      ...panelEvents(
        x,
        y,
        w,
        h,
        px(CARD_RADIUS),
        COLOR_CARD_BG,
        COLOR_CARD_BORDER,
        borderWidth,
      ),
    );

    // Two-line text block centred vertically. \an7 anchors the top of the ASS
    // line box, so the line heights below approximate Segoe UI's box.
    const blockH = card.meta ? TITLE_LINE + TITLE_META_GAP + META_LINE : TITLE_LINE;
    const blockTop = (card.height - blockH) / 2;
    if (card.spec.icon) {
      events.push(
        textEvent(
          x + px(card.iconX),
          y + px(blockTop + (TITLE_LINE - ICON_SIZE) / 2),
          card.spec.icon,
          px(ICON_SIZE),
          COLOR_EMERALD,
          true,
        ),
      );
    }
    events.push(
      textEvent(
        x + px(card.textX),
        y + px(blockTop),
        card.title,
        px(TITLE_SIZE),
        COLOR_TEXT,
        true,
      ),
    );
    if (card.meta) {
      events.push(
        textEvent(
          x + px(card.textX),
          y + px(blockTop + TITLE_LINE + TITLE_META_GAP),
          card.meta,
          px(META_SIZE),
          COLOR_DIM,
        ),
      );
    }

    const buttonY = y + px(card.height / 2 - BUTTON_HEIGHT / 2);
    for (const button of card.buttons) {
      const buttonX = x + px(button.x);
      const buttonW = px(button.width);
      if (button.kind === "primary") {
        events.push(
          shapeEvent(
            roundedRectPath(buttonX, buttonY, buttonW, px(button.height), px(BUTTON_RADIUS)),
            COLOR_EMERALD,
          ),
        );
      } else if (button.kind === "secondary") {
        events.push(
          ...panelEvents(
            buttonX,
            buttonY,
            buttonW,
            px(button.height),
            px(BUTTON_RADIUS),
            COLOR_SECONDARY_BG,
            COLOR_SECONDARY_BORDER,
            borderWidth,
          ),
        );
      }
      const labelX =
        buttonX +
        (button.kind === "ghost"
          ? px(button.width / 2) - (estimateTextWidth(button.label, BUTTON_SIZE) * scale) / 2
          : px(BUTTON_PAD_X));
      events.push(
        textEvent(
          labelX,
          buttonY + px((button.height - BUTTON_LINE) / 2),
          button.label,
          px(BUTTON_SIZE),
          button.kind === "primary"
            ? COLOR_DARK_TEXT
            : button.kind === "ghost"
              ? COLOR_DIM
              : COLOR_TEXT,
          button.kind !== "ghost",
        ),
      );
      regions.push({
        id: button.id,
        x: buttonX,
        y: buttonY,
        width: buttonW,
        height: px(button.height),
      });
    }
  }

  return { data: events.join("\n"), regions };
}
