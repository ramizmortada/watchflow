// Overlay cards + OSD chip layout check (pure layout / ASS building, no test runner).
// Usage: npm run check:overlay-cards
import {
  OVERLAY_CARD_GAP,
  OVERLAY_CARD_HEIGHT,
  OVERLAY_CARD_MARGIN,
  estimateTextWidth,
  layoutOsdToast,
  layoutOverlayCards,
  roundedRectPath,
  roundedRectPathReversed,
  truncateToWidth,
} from "../src/lib/player/overlayCards.ts";

let passed = 0;
function eq(actual, expected, label) {
  const a = JSON.stringify(actual);
  const e = JSON.stringify(expected);
  if (a !== e) {
    console.error(`FAIL ${label}\n  expected ${e}\n  actual   ${a}`);
    process.exit(1);
  }
  passed += 1;
}
function ok(value, label) {
  if (!value) {
    console.error(`FAIL ${label}`);
    process.exit(1);
  }
  passed += 1;
}
function card(overrides = {}) {
  return { id: "card", title: "Title", tone: "plain", buttons: [], ...overrides };
}
const noop = () => {};
const lines = (data) => data.split("\n");

// ----- text measurement -----------------------------------------------------

{
  eq(estimateTextWidth("", 12), 0, "width: empty text is 0");
  eq(
    estimateTextWidth("AA", 10),
    2 * estimateTextWidth("A", 10),
    "width: scales linearly with characters",
  );
  eq(
    estimateTextWidth("A", 20),
    2 * estimateTextWidth("A", 10),
    "width: scales linearly with font size",
  );
  ok(
    estimateTextWidth("A", 12, true) > estimateTextWidth("A", 12, false),
    "width: bold text is wider",
  );
  eq(Math.round(estimateTextWidth("★", 10) * 100) / 100, 5.6, "width: non-ASCII fallback regular");
  eq(
    Math.round(estimateTextWidth("★", 10, true) * 100) / 100,
    6.2,
    "width: non-ASCII fallback bold",
  );
}

// ----- truncation -----------------------------------------------------------

{
  const exactWidth = estimateTextWidth("Hello", 12);
  eq(truncateToWidth("Hello", 12, exactWidth), "Hello", "truncate: exact fit kept");
  eq(truncateToWidth("Hello", 12, 1000), "Hello", "truncate: loose fit kept");
  eq(truncateToWidth("Hello", 12, 0.001), "…", "truncate: narrower than glyph returns glyph");

  const long = "A very long title that does not fit";
  const cut = truncateToWidth(long, 12, 50, true);
  ok(cut.endsWith("…"), "truncate: long text ends with ellipsis glyph");
  ok(cut.length < long.length, "truncate: long text got shorter");
  ok(estimateTextWidth(cut, 12, true) <= 50, "truncate: result fits max width");
  ok(!/\s…$/.test(cut), "truncate: no whitespace before ellipsis glyph");
}

// ----- rounded rectangle contours -------------------------------------------

{
  const cw = roundedRectPath(0, 0, 100, 40, 10);
  const rev = roundedRectPathReversed(0, 0, 100, 40, 10);
  ok(
    cw.startsWith("m 10 0 l 90 0 b 95.5 0 100 4.5 100 10"),
    "rect: clockwise starts along the top edge",
  );
  ok(
    rev.startsWith("m 10 0 b 4.5 0 0 4.5 0 10 l 0 30"),
    "rect: reversed starts down the left edge",
  );
  eq(cw.split(" b ").length - 1, 4, "rect: clockwise has four curves");
  eq(rev.split(" b ").length - 1, 4, "rect: reversed has four curves");
  ok(cw !== rev, "rect: contours differ");
}

// ----- layoutOverlayCards: empty / zero stage -------------------------------

{
  eq(layoutOverlayCards([], 800, 600), { data: "", regions: [] }, "layout: no cards is empty");
  eq(
    layoutOverlayCards([card()], 0, 600),
    { data: "", regions: [] },
    "layout: zero width is empty",
  );
  eq(
    layoutOverlayCards([card()], 800, 0),
    { data: "", regions: [] },
    "layout: zero height is empty",
  );
  eq(
    layoutOverlayCards([card()], 800, -1),
    { data: "", regions: [] },
    "layout: negative height is empty",
  );
}

// ----- layoutOverlayCards: single plain card --------------------------------

{
  const result = layoutOverlayCards(
    [{ id: "one", title: "Hello", tone: "plain", buttons: [] }],
    800,
    600,
  );
  eq(
    result.regions,
    [{ id: "card:one", x: 730, y: 544, width: 54, height: 40 }],
    "plain: card region at bottom-right margin",
  );
  const data = lines(result.data);
  eq(data.length, 3, "plain: fill, border ring and title lines");
  ok(data[0].includes("\\1c&H161414&\\1a&H14&"), "plain: card body fill/alpha");
  ok(data[1].includes("\\1c&HFFFFFF&\\1a&HE6&"), "plain: plain border colour/alpha");
  ok(data[2].includes("Hello"), "plain: title text emitted");
  ok(
    data[2].includes("\\pos(742,556)\\fnSegoe UI\\fs16\\b1"),
    "plain: title position and bold 16 px font scale",
  );
  ok(data[2].includes("\\1c&HE7E4E4&"), "plain: plain title colour");
}

// ----- layoutOverlayCards: toast + icon -------------------------------------

{
  const toast = layoutOverlayCards(
    [{ id: "t", title: "Done", icon: "✓", tone: "toast", buttons: [] }],
    800,
    600,
  );
  const noIcon = layoutOverlayCards(
    [{ id: "t", title: "Done", tone: "toast", buttons: [] }],
    800,
    600,
  );
  eq(toast.regions[0], { id: "card:t", x: 711, y: 544, width: 73, height: 40 }, "toast: region");
  ok(toast.regions[0].width > noIcon.regions[0].width, "toast: icon widens the card");

  const data = lines(toast.data);
  eq(data.length, 4, "toast: fill, border ring, icon and title lines");
  ok(data[1].includes("\\1c&H81B910&\\1a&H99&"), "toast: emerald border ring");
  ok(data[2].includes("✓"), "toast: icon text emitted");
  ok(data[2].includes("\\1c&H99D334&"), "toast: icon colour");
  ok(data[2].includes("\\b1"), "toast: icon is bold");
  ok(data[3].includes("Done"), "toast: title emitted after icon");
  ok(data[3].includes("\\1c&HB7E76E&"), "toast: emerald title colour");
}

// ----- layoutOverlayCards: meta and ASS escaping ----------------------------

{
  const meta = layoutOverlayCards(
    [{ id: "m", title: "Ep", meta: "S01E02", tone: "plain", buttons: [] }],
    800,
    600,
  );
  const data = lines(meta.data);
  eq(data.length, 4, "meta: adds a fourth text line");
  ok(data.some((line) => line.includes("S01E02")), "meta: meta text emitted");
  const metaLine = data.find((line) => line.endsWith("S01E02"));
  ok(metaLine.includes("\\fs14.6"), "meta: 11 px font scale");
  ok(metaLine.includes("\\1c&HAAA1A1&"), "meta: dim colour");
  ok(metaLine.includes("\\b0"), "meta: meta is regular weight");
  ok(data[2].includes("\\fs16"), "meta: title keeps 12 px font scale");

  const escaped = layoutOverlayCards(
    [{ id: "e", title: "A\n{B}", tone: "plain", buttons: [] }],
    800,
    600,
  );
  ok(escaped.data.includes("A\\N\\{B}"), "escape: newline and brace escaped for ASS");

  const truncated = layoutOverlayCards(
    [card({ id: "long", title: "A very long title that cannot fit in this narrow stage" })],
    200,
    600,
  );
  ok(truncated.data.includes("…"), "layout: long title gets ellipsis glyph");
  ok(
    !truncated.data.includes("A very long title that cannot fit in this narrow stage"),
    "layout: long title truncated in data",
  );
}

// ----- layoutOverlayCards: buttons ------------------------------------------

{
  const result = layoutOverlayCards(
    [
      {
        id: "x",
        title: "Ep",
        tone: "plain",
        buttons: [
          { id: "play", label: "Play", kind: "primary", onPress: noop },
          { id: "cancel", label: "Cancel", onPress: noop },
          { id: "ghost", label: "More", kind: "ghost", onPress: noop },
        ],
      },
    ],
    800,
    600,
  );
  eq(
    result.regions,
    [
      { id: "card:x", x: 598, y: 544, width: 186, height: 40 },
      { id: "play", x: 634, y: 552, width: 38, height: 24 },
      { id: "cancel", x: 678, y: 552, width: 50, height: 24 },
      { id: "ghost", x: 734, y: 552, width: 38, height: 24 },
    ],
    "buttons: regions ordered card then spec order",
  );
  const [cardRegion, play, cancel, ghost] = result.regions;
  eq(play.height, 24, "buttons: 24 px tall");
  eq(cancel.x - (play.x + play.width), 6, "buttons: primary to secondary gap");
  eq(ghost.x - (cancel.x + cancel.width), 6, "buttons: secondary to ghost gap");
  eq(ghost.x + ghost.width, cardRegion.x + cardRegion.width - 12, "buttons: 12 px end padding");
  ok(
    play.x >= cardRegion.x &&
      cancel.x >= cardRegion.x &&
      ghost.x + ghost.width <= cardRegion.x + cardRegion.width,
    "buttons: stay inside the card",
  );

  const data = lines(result.data);
  eq(data.length, 10, "buttons: fill/border/text lines for card and three buttons");
  ok(data.some((line) => line.includes("\\1c&H81B910&\\1a&HD9&")), "buttons: primary fill");
  ok(data.some((line) => line.includes("\\1c&H81B910&\\1a&HEB&")), "buttons: secondary fill");
  const playLine = data.find((line) => line.endsWith("Play"));
  ok(playLine.includes("\\1c&HD0F3A7&"), "buttons: primary label colour");
  ok(playLine.includes("\\b1"), "buttons: primary label is bold");
  const ghostLine = data.find((line) => line.endsWith("More"));
  ok(ghostLine.includes("\\1c&HAAA1A1&"), "buttons: ghost label dim colour");
  ok(ghostLine.includes("\\b0"), "buttons: ghost label regular weight");

  const ghostOnly = layoutOverlayCards(
    [
      card({
        id: "g",
        title: "G",
        buttons: [{ id: "more", label: "More", kind: "ghost", onPress: noop }],
      }),
    ],
    800,
    600,
  );
  eq(
    ghostOnly.regions.map((r) => r.id),
    ["card:g", "more"],
    "buttons: ghost region still clickable",
  );
  eq(lines(ghostOnly.data).length, 4, "buttons: ghost draws text only (no panel shapes)");
}

// ----- layoutOverlayCards: row vs stacked -----------------------------------

{
  const row = layoutOverlayCards(
    [
      card({ id: "a", title: "A" }),
      card({ id: "b", title: "B" }),
    ],
    800,
    600,
  );
  eq(
    row.regions.map((r) => r.id),
    ["card:a", "card:b"],
    "row: card regions in spec order",
  );
  const [a, b] = row.regions;
  eq(a.y, 544, "row: first card bottom-aligned");
  eq(b.y, 544, "row: second card bottom-aligned");
  eq(a.height, 40, "row: card height");
  eq(b.x + b.width, 800 - OVERLAY_CARD_MARGIN, "row: last card flush with right margin");
  eq(b.x - (a.x + a.width), OVERLAY_CARD_GAP, "row: gap between cards");
  eq(lines(row.data).length, 6, "row: both cards drawn");

  const stacked = layoutOverlayCards(
    [
      card({ id: "a", title: "A very long title one that fills the row width" }),
      card({ id: "b", title: "A very long title two that fills the row width" }),
    ],
    400,
    600,
  );
  const [top, bottom] = stacked.regions;
  eq(
    stacked.regions.map((r) => r.id),
    ["card:a", "card:b"],
    "stack: card regions in spec order",
  );
  eq(top.y, 496, "stack: first card above");
  eq(bottom.y, 544, "stack: last card closest to bottom-right");
  eq(bottom.y - (top.y + top.height), OVERLAY_CARD_GAP, "stack: vertical gap");
  eq(top.x + top.width, 400 - OVERLAY_CARD_MARGIN, "stack: first card right-aligned");
  eq(bottom.x + bottom.width, 400 - OVERLAY_CARD_MARGIN, "stack: last card right-aligned");
}

// ----- layoutOverlayCards: insets, clamping and DPI scale -------------------

{
  const insetBottom = layoutOverlayCards([card({ id: "i" })], 800, 600, 1, { bottom: 60 });
  eq(insetBottom.regions[0].y, 484, "insets: bottom inset lifts the card");
  eq(
    insetBottom.regions[0].x + insetBottom.regions[0].width,
    800 - OVERLAY_CARD_MARGIN,
    "insets: right margin unchanged by bottom inset",
  );

  const insetTop = layoutOverlayCards([card({ id: "i" })], 800, 600, 1, { top: 560 });
  eq(insetTop.regions[0].y, 560, "insets: card top clamped to top inset");

  const tiny = layoutOverlayCards([card({ id: "t" })], 10, 100);
  eq(tiny.regions[0].x, 0, "clamp: tiny stage clamps card x to 0");
  eq(tiny.regions[0].y, 100 - OVERLAY_CARD_MARGIN - OVERLAY_CARD_HEIGHT, "clamp: tiny stage y");

  const scaled = layoutOverlayCards(
    [
      card({
        id: "s",
        title: "Hi",
        buttons: [{ id: "ok", label: "Ok", kind: "primary", onPress: noop }],
      }),
    ],
    1600,
    1200,
    2,
  );
  const [cardRegion, button] = scaled.regions;
  eq(
    cardRegion,
    { id: "card:s", x: 1412, y: 1088, width: 156, height: 80 },
    "scale: card region doubles margins and size",
  );
  eq(button.y, 1104, "scale: button vertically centred at scale 2");
  eq(button.height, 48, "scale: button height doubled");
  eq(button.x + button.width, cardRegion.x + cardRegion.width - 24, "scale: end padding doubled");
  ok(scaled.data.includes("\\fs31.9"), "scale: title font scale doubled");
}

// ----- layoutOsdToast -------------------------------------------------------

{
  const base = layoutOsdToast("Hello", 800);
  eq(lines(base).length, 3, "osd: fill, border ring and label lines");
  ok(base.includes("m 29 14"), "osd: chip starts at top-left margin");
  ok(base.includes("\\pos(29,19)"), "osd: label positioned inside pill");
  ok(base.includes("\\fs16\\b0"), "osd: 12 px regular font scale");
  ok(base.includes("\\1c&HF5F4F4&"), "osd: zinc text colour");
  ok(base.includes("\\1a&HEB&"), "osd: translucent white fill alpha");
  ok(base.includes("\\1a&HE6&"), "osd: white border alpha");
  ok(base.includes("Hello"), "osd: label emitted");

  const shifted = layoutOsdToast("Hello", 800, 1, 60);
  ok(shifted.includes("m 29 74"), "osd: top inset shifts chip down");
  ok(shifted.includes("\\pos(29,79)"), "osd: top inset shifts label down");

  const multiline = layoutOsdToast("hello\nworld", 800);
  ok(multiline.includes("hello world"), "osd: newline flattened to space");
  ok(!multiline.includes("\\N"), "osd: newline not emitted as ASS break");

  const narrow = layoutOsdToast("A very long toast message", 100);
  ok(!narrow.includes("A very long toast message"), "osd: narrow surface truncates label");
  ok(narrow.includes("…"), "osd: truncated label has ellipsis glyph");

  const scaled = layoutOsdToast("Hello", 1600, 2);
  ok(scaled.includes("m 58 28"), "osd: scale doubles chip margins");
  ok(scaled.includes("\\pos(58,38)"), "osd: scale doubles label position");
  ok(scaled.includes("\\fs31.9"), "osd: scale doubles font scale");
}

console.log(`overlay cards check: ${passed} assertions passed`);
