/**
 * Bottom-right cards drawn over the native video (Round 4, compact single-row
 * look restored in Round 5.1). Layout B puts the mpv host above WebView2, so
 * the completion toast and the next-episode countdown cannot be DOM elements
 * over the video. Instead they are rendered as ASS events by mpv
 * (`osd-overlay`, id 2) in the stage's physical pixel space, and their buttons
 * are reported back to Rust as hit regions so the player pointer watcher can
 * turn clicks into `player://overlay-action` events instead of play/pause or
 * a window drag.
 *
 * Look (matches the old DOM Toast / NextEpisodeCard):
 * - 40 px tall cards, rounded 10 px, `#141416` body at ~92% opacity.
 * - Toast: emerald-500/40 border, emerald `✓` glyph, emerald-300 title.
 * - Plain: white/10 border, zinc-200 title. Meta is dim zinc-400, inline after
 *   the title and truncated.
 * - Buttons: 24 px tall pills with emerald-400/40 border, emerald-500/15
 *   (primary) or /8 (secondary) translucent emerald fill and emerald-200 bold
 *   text; Cancel is a text-only ghost. Labels are centred with the measured
 *   Segoe UI advance width so the padding stays even (8 px each side).
 *
 * Layout: one compact row at the bottom-right (last card in the list closest
 * to the corner); if the row does not fit the stage, the cards stack upward
 * right-aligned with the last card still closest to the corner.
 *
 * libass maps `\fs` to Segoe UI's line box (ascent + descent ≈ 1.33 em), so
 * `\fs` is multiplied by `ASS_FONT_SCALE` to make glyphs render at the CSS
 * pixel size the layout is measured in.
 *
 * Pure layout + ASS string building so it can be checked from Node.
 */

export interface OverlayCardButton {
  /** Unique id sent back by Rust when the button is clicked. */
  id: string;
  label: string;
  onPress: () => void;
  /** `primary` = emerald fill 15%; `secondary` = emerald fill 8%; `ghost` = text only. Default `secondary`. */
  kind?: "primary" | "secondary" | "ghost";
}

export interface OverlayCardSpec {
  id: string;
  /** Glyph drawn before the title (e.g. "✓" for the completion toast). */
  icon?: string;
  /** Main line of the card. */
  title: string;
  /** Optional dimmer inline text after the title (e.g. "S01E02 · Pilot"). */
  meta?: string;
  /** `toast` draws an emerald icon + border; `plain` is the neutral dark card. */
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

/**
 * Space to keep clear of the stage edges (CSS px) because a fullscreen
 * overlay bar can appear there (header at the top, footer at the bottom).
 * Cards are placed above the reserved bottom strip and never under it.
 */
export interface OverlayInsets {
  top?: number;
  bottom?: number;
}

/** Top-left OSD chip (old header pill look): `rounded-full`, white/10 border, white/8 fill. */
export const OSD_CHIP_MARGIN_X = 16;
export const OSD_CHIP_MARGIN_Y = 14;
const OSD_CHIP_PAD_X = 12;
const OSD_CHIP_PAD_Y = 4;
const OSD_CHIP_BORDER = 1;
const OSD_CHIP_TEXT_SIZE = 12;
const OSD_CHIP_BG = "FFFFFF"; // white
const OSD_CHIP_BG_ALPHA = "EB"; // 8% (bg-white/[0.08])
const OSD_CHIP_BORDER_COLOR = "FFFFFF"; // white
const OSD_CHIP_BORDER_ALPHA = "E6"; // 10% (border-white/10)
const COLOR_OSD_TEXT = "F5F4F4"; // #F4F4F5 zinc-100

/** Distance from the stage's right / bottom edges (CSS px). */
export const OVERLAY_CARD_MARGIN = 16;
/** Gap between side-by-side (or stacked) cards (CSS px). */
export const OVERLAY_CARD_GAP = 8;
/** Shared card height (CSS px). */
export const OVERLAY_CARD_HEIGHT = 40;

/**
 * libass maps `\fs` to the font's line box (ascent + descent). Segoe UI's line
 * box is ≈ 1.33 em, so `\fs` must be `cssPx × 1.33` for glyphs to render at
 * the intended CSS pixel size.
 */
export const ASS_FONT_SCALE = 1.33;

const CARD_PAD_X = 12;
const CARD_RADIUS = 10;
const ICON_SIZE = 12;
const ICON_WIDTH = 13;
const ICON_GAP = 6;
const TITLE_SIZE = 12;
const META_SIZE = 11;
const TEXT_GAP = 6;
const TITLE_MAX_WIDTH = 220;
const META_MAX_WIDTH = 176;
const TITLE_MIN_WIDTH = 56;
const META_MIN_WIDTH = 44;
const ACTION_GAP = 10;
const BUTTON_HEIGHT = 24;
const BUTTON_RADIUS = 6;
const BUTTON_PAD_X = 8;
const GHOST_PAD_X = 6;
const BUTTON_GAP = 6;
const BUTTON_SIZE = 11;

// ASS colours are &HBBGGRR&. Alpha is &HAA& where 00 = opaque, FF = invisible.
const COLOR_CARD_BG = "161414"; // #141416
const CARD_BG_ALPHA = "14"; // ~92% opaque
const COLOR_TOAST_BORDER = "81B910"; // #10B981 emerald-500
const TOAST_BORDER_ALPHA = "99"; // 40%
const COLOR_PLAIN_BORDER = "FFFFFF"; // white
const PLAIN_BORDER_ALPHA = "E6"; // 10%
const COLOR_ICON = "99D334"; // #34D399 emerald-400
const COLOR_BUTTON_BORDER = "99D334"; // #34D399 emerald-400
const BUTTON_BORDER_ALPHA = "99"; // 40%
const COLOR_BUTTON_BG = "81B910"; // #10B981 emerald-500
const PRIMARY_BG_ALPHA = "D9"; // 15%
const SECONDARY_BG_ALPHA = "EB"; // 8%
const COLOR_TOAST_TITLE = "B7E76E"; // #6EE7B7 emerald-300
const COLOR_PLAIN_TITLE = "E7E4E4"; // #E4E4E7 zinc-200
const COLOR_DIM = "AAA1A1"; // #A1A1AA zinc-400
const COLOR_BUTTON_TEXT = "D0F3A7"; // #A7F3D0 emerald-200

// Segoe UI advance widths (fraction of the em) for ASCII 32..126, measured
// with GDI GenericTypographic at 100 px. Used to size cards and buttons and
// to centre labels the way CSS would.
const REGULAR_WIDTHS = [
  0.275, 0.284, 0.392, 0.591, 0.539, 0.818, 0.8, 0.23, 0.302, 0.302, 0.417, 0.684, 0.217, 0.4,
  0.217, 0.39, 0.539, 0.539, 0.539, 0.539, 0.539, 0.539, 0.539, 0.539, 0.539, 0.539, 0.217, 0.217,
  0.684, 0.684, 0.684, 0.448, 0.955, 0.645, 0.573, 0.619, 0.701, 0.506, 0.488, 0.686, 0.71, 0.266,
  0.357, 0.58, 0.471, 0.898, 0.748, 0.754, 0.56, 0.754, 0.598, 0.531, 0.524, 0.687, 0.621, 0.934,
  0.59, 0.553, 0.57, 0.302, 0.379, 0.302, 0.684, 0.415, 0.268, 0.509, 0.588, 0.462, 0.589, 0.523,
  0.313, 0.589, 0.566, 0.242, 0.242, 0.497, 0.242, 0.861, 0.566, 0.586, 0.588, 0.589, 0.348, 0.424,
  0.339, 0.566, 0.479, 0.723, 0.459, 0.484, 0.452, 0.302, 0.239, 0.302, 0.684,
];
const BOLD_WIDTHS = [
  0.275, 0.327, 0.493, 0.592, 0.575, 0.867, 0.85, 0.293, 0.369, 0.369, 0.455, 0.707, 0.271, 0.404,
  0.271, 0.443, 0.575, 0.575, 0.575, 0.575, 0.575, 0.575, 0.575, 0.575, 0.575, 0.575, 0.271, 0.271,
  0.707, 0.707, 0.707, 0.438, 0.954, 0.703, 0.641, 0.624, 0.737, 0.532, 0.52, 0.711, 0.766, 0.317,
  0.445, 0.649, 0.511, 0.957, 0.79, 0.758, 0.614, 0.758, 0.653, 0.561, 0.586, 0.723, 0.667, 1.005,
  0.655, 0.607, 0.607, 0.369, 0.436, 0.369, 0.707, 0.415, 0.314, 0.538, 0.62, 0.48, 0.619, 0.541,
  0.383, 0.619, 0.602, 0.284, 0.284, 0.559, 0.284, 0.916, 0.605, 0.611, 0.62, 0.619, 0.398, 0.44,
  0.389, 0.605, 0.542, 0.797, 0.552, 0.538, 0.479, 0.369, 0.326, 0.369, 0.707,
];

/**
 * Segoe UI advance width at `fontSize` px, used for card layout and button
 * sizing. Matches the rendered glyph widths of libass at `ASS_FONT_SCALE`.
 */
export function estimateTextWidth(text: string, fontSize: number, bold = false): number {
  const table = bold ? BOLD_WIDTHS : REGULAR_WIDTHS;
  let units = 0;
  for (const ch of text) {
    const code = ch.codePointAt(0) ?? 63;
    if (code >= 32 && code <= 126) {
      units += table[code - 32] ?? (bold ? 0.62 : 0.56);
      continue;
    }
    if (ch === "·") units += bold ? 0.271 : 0.217;
    else if (ch === "…") units += bold ? 0.912 : 0.733;
    else if (ch === "✓") units += 1.1;
    else if (ch === "–" || ch === "—") units += bold ? 0.6 : 0.55;
    else if (ch === "×") units += bold ? 0.68 : 0.63;
    else units += bold ? 0.62 : 0.56;
  }
  return units * fontSize;
}

/** Shortens `text` with an ellipsis so its estimated width fits `maxWidth`. */
export function truncateToWidth(
  text: string,
  fontSize: number,
  maxWidth: number,
  bold = false,
): string {
  if (estimateTextWidth(text, fontSize, bold) <= maxWidth) return text;
  if (estimateTextWidth("…", fontSize, bold) > maxWidth) return "…";
  let out = text;
  while (out.length > 1 && estimateTextWidth(`${out}…`, fontSize, bold) > maxWidth) {
    out = out.slice(0, -1);
  }
  return `${out.trimEnd()}…`;
}

/** Rounded rectangle path for ASS vector drawings (`\p1`), clockwise. */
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

/**
 * Same rounded rectangle drawn counter-clockwise. Combined with the clockwise
 * path in one drawing it cuts a hole (used for a real border ring, so the
 * translucent fill is only painted once and does not double-blend with the
 * border colour).
 */
export function roundedRectPathReversed(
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
  parts.push(`b ${pt(x + r - k, y)} ${pt(x, y + r - k)} ${pt(x, y + r)}`);
  parts.push(`l ${pt(x, y + h - r)}`);
  parts.push(`b ${pt(x, y + h - r + k)} ${pt(x + r - k, y + h)} ${pt(x + r, y + h)}`);
  parts.push(`l ${pt(x + w - r, y + h)}`);
  parts.push(`b ${pt(x + w - r + k, y + h)} ${pt(x + w, y + h - r + k)} ${pt(x + w, y + h - r)}`);
  parts.push(`l ${pt(x + w, y + r)}`);
  parts.push(`b ${pt(x + w, y + r - k)} ${pt(x + w - r + k, y)} ${pt(x + w - r, y)}`);
  return parts.join(" ");
}

function escapeAssText(text: string): string {
  return text.replace(/\r?\n/g, "\\N").replace(/\{/g, "\\{");
}

/** ASS `\fs` value that renders Segoe UI glyphs at `cssSize` CSS px. */
export function assFontSize(cssSize: number, scale = 1): number {
  return Math.round(cssSize * scale * ASS_FONT_SCALE * 10) / 10;
}

/**
 * Filled vector shape. The outline is kept fully transparent (`\3a&HFF&`):
 * mpv's OSD style is `BorderStyle=3` (opaque box), and for `\p1` drawings
 * libass draws that box at the overlay origin (top-left) instead of around
 * the shape. Borders are therefore layered shapes (see `panelEvents`).
 */
function shapeEvent(path: string, fill: string, alpha = "00"): string {
  return `{\\an7\\pos(0,0)\\p1\\bord0\\shad0\\1c&H${fill}&\\1a&H${alpha}&\\3a&HFF&}${path}`;
}

/**
 * Rounded panel with a real border: the body is one rounded fill and the
 * border is a ring (outer contour + reversed inner contour) drawn on top, so
 * a translucent fill blends with the video exactly once.
 */
function panelEvents(
  x: number,
  y: number,
  w: number,
  h: number,
  radius: number,
  fill: string,
  fillAlpha: string,
  border: string,
  borderAlpha: string,
  borderWidth: number,
): string[] {
  const b = Math.min(Math.max(1, borderWidth), Math.floor(Math.min(w, h) / 2));
  const innerW = w - b * 2;
  const innerH = h - b * 2;
  const outer = roundedRectPath(x, y, w, h, radius);
  const events: string[] = [shapeEvent(outer, fill, fillAlpha)];
  if (innerW > 2 && innerH > 2) {
    const inner = roundedRectPathReversed(
      x + b,
      y + b,
      innerW,
      innerH,
      Math.max(0, radius - b),
    );
    events.push(shapeEvent(`${outer} ${inner}`, border, borderAlpha));
  } else {
    events.push(shapeEvent(outer, border, borderAlpha));
  }
  return events;
}

/**
 * One ASS text line whose line box (height = `physicalCssSize × 1.33`) is
 * centred vertically in a container of `containerHeight` CSS px starting at
 * `containerTop` (both already converted to physical px by the caller).
 */
function textEvent(
  x: number,
  y: number,
  text: string,
  physicalCssSize: number,
  color: string,
  bold = false,
): string {
  const fs = Math.round(physicalCssSize * ASS_FONT_SCALE * 10) / 10;
  return `{\\an7\\pos(${Math.round(x)},${Math.round(y)})\\fnSegoe UI\\fs${fs}\\b${bold ? 1 : 0}\\bord0\\shad0\\1c&H${color}&\\1a&H00&\\3a&HFF&}${escapeAssText(text)}`;
}

/** Card measurements in CSS px, relative to the card's top-left. */
interface MeasuredCard {
  spec: OverlayCardSpec;
  height: number;
  width: number;
  iconX: number;
  titleX: number;
  metaX: number;
  title: string;
  meta: string;
  buttons: Array<{
    id: string;
    label: string;
    kind: "primary" | "secondary" | "ghost";
    x: number;
    y: number;
    width: number;
    height: number;
    /** Label offset inside the button so its measured advance is centred. */
    labelX: number;
  }>;
}

function measureCard(spec: OverlayCardSpec, maxWidth = Infinity): MeasuredCard {
  const height = OVERLAY_CARD_HEIGHT;
  const pad = CARD_PAD_X;

  const iconW = spec.icon ? ICON_WIDTH + ICON_GAP : 0;
  const buttons = spec.buttons.map((button) => ({
    id: button.id,
    label: button.label,
    kind: (button.kind ?? "secondary") as "primary" | "secondary" | "ghost",
    width: 0,
    height: BUTTON_HEIGHT,
    x: 0,
    y: Math.round((height - BUTTON_HEIGHT) / 2),
    labelX: 0,
  }));
  for (const button of buttons) {
    const bold = button.kind !== "ghost";
    const labelW = estimateTextWidth(button.label, BUTTON_SIZE, bold);
    const buttonPad = button.kind === "ghost" ? GHOST_PAD_X : BUTTON_PAD_X;
    button.width = Math.ceil(labelW + buttonPad * 2);
    button.labelX = (button.width - labelW) / 2;
  }
  const buttonsW =
    buttons.reduce((sum, b) => sum + b.width, 0) + BUTTON_GAP * Math.max(0, buttons.length - 1);

  // Space left for the inline title + meta text.
  const fixedW = pad * 2 + iconW + (buttons.length > 0 ? ACTION_GAP + buttonsW : 0);
  const rawMeta = spec.meta ?? "";
  const naturalTextW = TITLE_MAX_WIDTH + (rawMeta ? TEXT_GAP + META_MAX_WIDTH : 0);
  const budget = Math.max(24, Math.min(naturalTextW, Math.floor(maxWidth - fixedW)));

  let title = truncateToWidth(spec.title, TITLE_SIZE, Math.min(TITLE_MAX_WIDTH, budget), true);
  let titleW = estimateTextWidth(title, TITLE_SIZE, true);
  let meta = rawMeta ? truncateToWidth(rawMeta, META_SIZE, META_MAX_WIDTH) : "";
  let metaW = meta ? estimateTextWidth(meta, META_SIZE) : 0;
  if (meta && titleW + TEXT_GAP + metaW > budget) {
    const metaRoom = budget - titleW - TEXT_GAP;
    if (metaRoom >= META_MIN_WIDTH) {
      meta = truncateToWidth(rawMeta, META_SIZE, metaRoom);
      metaW = estimateTextWidth(meta, META_SIZE);
    } else {
      const titleRoom = budget - TEXT_GAP - META_MIN_WIDTH;
      if (titleRoom >= TITLE_MIN_WIDTH) {
        title = truncateToWidth(spec.title, TITLE_SIZE, titleRoom, true);
        titleW = estimateTextWidth(title, TITLE_SIZE, true);
        meta = truncateToWidth(rawMeta, META_SIZE, Math.max(0, budget - titleW - TEXT_GAP));
        metaW = meta ? estimateTextWidth(meta, META_SIZE) : 0;
      } else {
        // Not enough room for both: keep the title, drop the meta.
        meta = "";
        metaW = 0;
        title = truncateToWidth(spec.title, TITLE_SIZE, budget, true);
        titleW = estimateTextWidth(title, TITLE_SIZE, true);
      }
    }
  }

  const titleX = pad + iconW;
  const metaX = titleX + titleW + TEXT_GAP;
  const width = Math.ceil(
    pad * 2 +
      iconW +
      titleW +
      (meta ? TEXT_GAP + metaW : 0) +
      (buttons.length > 0 ? ACTION_GAP + buttonsW : 0),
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
    titleX,
    metaX,
    title,
    meta,
    buttons,
  };
}

/**
 * Lays out the cards at the bottom-right of the stage. `width` and `height`
 * are the stage's physical pixel size (the mpv host size); `scale` is the
 * device pixel ratio so CSS sizes stay consistent across DPI. One row when it
 * fits, otherwise stacked upward; the last card in the list is always closest
 * to the bottom-right corner. `insets` reserves space at the top / bottom of
 * the stage (fullscreen header / footer hover zones), so cards sit clear of a
 * bar that appears there.
 */
export function layoutOverlayCards(
  cards: OverlayCardSpec[],
  width: number,
  height: number,
  scale = 1,
  insets: OverlayInsets = {},
): OverlayLayout {
  if (cards.length === 0 || width <= 0 || height <= 0) {
    return { data: "", regions: [] };
  }

  const px = (css: number) => Math.round(css * scale);
  const margin = px(OVERLAY_CARD_MARGIN);
  const gap = px(OVERLAY_CARD_GAP);
  const topLimit = px(insets.top ?? 0);
  const bottomEdge = height - margin - px(insets.bottom ?? 0);
  const availPhysical = Math.max(1, width - margin * 2);
  const availCss = availPhysical / scale;
  const measured = cards.map((card) => measureCard(card, availCss));
  const rowWidth =
    measured.reduce((sum, card) => sum + card.width, 0) +
    OVERLAY_CARD_GAP * Math.max(0, measured.length - 1);
  const stacked = rowWidth > availCss + 0.01;

  const placed: Array<{ card: MeasuredCard; x: number; y: number; w: number; h: number }> = [];
  if (!stacked) {
    let cursorRight = width - margin;
    for (let i = measured.length - 1; i >= 0; i -= 1) {
      const card = measured[i];
      const w = px(card.width);
      const h = px(card.height);
      const x = Math.max(0, cursorRight - w);
      const y = Math.max(topLimit, bottomEdge - h);
      cursorRight = x - gap;
      placed.unshift({ card, x, y, w, h });
    }
  } else {
    let cursorBottom = bottomEdge;
    for (let i = measured.length - 1; i >= 0; i -= 1) {
      const card = measured[i];
      const w = px(card.width);
      const h = px(card.height);
      const x = Math.max(0, width - margin - w);
      const y = Math.max(topLimit, cursorBottom - h);
      cursorBottom = y - gap;
      placed.unshift({ card, x, y, w, h });
    }
  }

  const events: string[] = [];
  const regions: OverlayRegion[] = [];
  const borderWidth = Math.max(1, px(1));

  for (const { card, x, y, w, h } of placed) {
    const isToast = card.spec.tone === "toast";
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
        CARD_BG_ALPHA,
        isToast ? COLOR_TOAST_BORDER : COLOR_PLAIN_BORDER,
        isToast ? TOAST_BORDER_ALPHA : PLAIN_BORDER_ALPHA,
        borderWidth,
      ),
    );

    // Single row, vertically centred. libass anchors `\an7\pos` at the top of
    // the line box, so centring `cssSize × ASS_FONT_SCALE` centres the ink.
    if (card.spec.icon) {
      events.push(
        textEvent(
          x + px(card.iconX),
          y + px((card.height - ICON_SIZE * ASS_FONT_SCALE) / 2),
          card.spec.icon,
          px(ICON_SIZE),
          COLOR_ICON,
          true,
        ),
      );
    }
    events.push(
      textEvent(
        x + px(card.titleX),
        y + px((card.height - TITLE_SIZE * ASS_FONT_SCALE) / 2),
        card.title,
        px(TITLE_SIZE),
        isToast ? COLOR_TOAST_TITLE : COLOR_PLAIN_TITLE,
        true,
      ),
    );
    if (card.meta) {
      events.push(
        textEvent(
          x + px(card.metaX),
          y + px((card.height - META_SIZE * ASS_FONT_SCALE) / 2),
          card.meta,
          px(META_SIZE),
          COLOR_DIM,
        ),
      );
    }

    for (const button of card.buttons) {
      const buttonX = x + px(button.x);
      const buttonY = y + px(button.y);
      const buttonW = px(button.width);
      const buttonH = px(button.height);
      if (button.kind !== "ghost") {
        events.push(
          ...panelEvents(
            buttonX,
            buttonY,
            buttonW,
            buttonH,
            px(BUTTON_RADIUS),
            COLOR_BUTTON_BG,
            button.kind === "primary" ? PRIMARY_BG_ALPHA : SECONDARY_BG_ALPHA,
            COLOR_BUTTON_BORDER,
            BUTTON_BORDER_ALPHA,
            borderWidth,
          ),
        );
      }
      events.push(
        textEvent(
          buttonX + px(button.labelX),
          buttonY + px((button.height - BUTTON_SIZE * ASS_FONT_SCALE) / 2),
          button.label,
          px(BUTTON_SIZE),
          button.kind === "ghost" ? COLOR_DIM : COLOR_BUTTON_TEXT,
          button.kind !== "ghost",
        ),
      );
      regions.push({
        id: button.id,
        x: buttonX,
        y: buttonY,
        width: buttonW,
        height: buttonH,
      });
    }
  }

  return { data: events.join("\n"), regions };
}

/**
 * Builds the top-left OSD toast (mpv `osd-overlay` id 1) as the old rounded
 * chip: a `rounded-full` pill with a white/10 border, translucent white/8
 * fill and 12 px zinc-100 text, padded 12 × 4 CSS px. `surfaceWidth` is the
 * physical width of the overlay surface; `topInsetCss` pushes the chip below
 * the fullscreen header hover zone. Returns ASS event lines.
 */
export function layoutOsdToast(
  text: string,
  surfaceWidth: number,
  scale = 1,
  topInsetCss = 0,
): string {
  const px = (css: number) => Math.round(css * scale);
  const border = Math.max(1, px(OSD_CHIP_BORDER));
  // rounded-full: the radius is half the chip height (text line box = 12 × 1.33).
  const lineH = OSD_CHIP_TEXT_SIZE * ASS_FONT_SCALE;
  const chipHCss = lineH + 2 * (OSD_CHIP_PAD_Y + OSD_CHIP_BORDER);
  const chipH = px(chipHCss);
  const padX = OSD_CHIP_PAD_X + OSD_CHIP_BORDER;

  const maxTextCss = Math.max(
    40,
    surfaceWidth / scale - OSD_CHIP_MARGIN_X * 2 - padX * 2,
  );
  const label = truncateToWidth(
    text.replace(/\r?\n/g, " "),
    OSD_CHIP_TEXT_SIZE,
    maxTextCss,
  );
  const textW = estimateTextWidth(label, OSD_CHIP_TEXT_SIZE);
  const chipW = px(textW + padX * 2);
  const chipX = px(OSD_CHIP_MARGIN_X);
  const chipY = px(OSD_CHIP_MARGIN_Y + topInsetCss);

  const events: string[] = [
    ...panelEvents(
      chipX,
      chipY,
      chipW,
      chipH,
      chipH / 2,
      OSD_CHIP_BG,
      OSD_CHIP_BG_ALPHA,
      OSD_CHIP_BORDER_COLOR,
      OSD_CHIP_BORDER_ALPHA,
      border,
    ),
    textEvent(
      chipX + px(padX),
      chipY + px((chipHCss - lineH) / 2),
      label,
      px(OSD_CHIP_TEXT_SIZE),
      COLOR_OSD_TEXT,
    ),
  ];
  return events.join("\n");
}
