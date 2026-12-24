import type { DatePrecision, DiaryEntryItem, Entry, Tier } from "@/types";
import { TIER_CONFIG } from "./tiers.ts";

/**
 * Pure helpers + canvas drawing for the Share Image dialog.
 * No DOM lookups at module scope: the dialog supplies the canvas and poster.
 */

export type ShareFormat = "portrait" | "square";

export interface ShareCardSize {
  width: number;
  height: number;
}

export const SHARE_CARD_SIZES: Record<ShareFormat, ShareCardSize> = {
  portrait: { width: 1080, height: 1350 },
  square: { width: 1080, height: 1080 },
};

export const SHARE_FORMATS: readonly { id: ShareFormat; label: string; hint: string }[] = [
  { id: "portrait", label: "Portrait", hint: "1080 × 1350" },
  { id: "square", label: "Square", hint: "1080 × 1080" },
];

export interface ShareCardData {
  title: string;
  year: number | null;
  mediaType: "movie" | "tv";
  tier: Tier | null;
  loggedDate: string | null;
  datePrecision: DatePrecision | null;
  isRewatch: boolean;
  body: string | null;
  posterLocalPath: string | null;
}

const TIER_CANVAS: Record<
  Tier,
  { fg: string; bg: string; border: string; glow: string }
> = {
  favorite: {
    fg: "#fcd34d",
    bg: "rgba(245, 158, 11, 0.16)",
    border: "rgba(245, 158, 11, 0.45)",
    glow: "rgba(245, 158, 11, 0.22)",
  },
  loved: {
    fg: "#fda4af",
    bg: "rgba(244, 63, 94, 0.16)",
    border: "rgba(244, 63, 94, 0.45)",
    glow: "rgba(244, 63, 94, 0.22)",
  },
  liked: {
    fg: "#7dd3fc",
    bg: "rgba(14, 165, 233, 0.16)",
    border: "rgba(14, 165, 233, 0.45)",
    glow: "rgba(14, 165, 233, 0.22)",
  },
  mixed: {
    fg: "#e2e8f0",
    bg: "rgba(100, 116, 139, 0.22)",
    border: "rgba(148, 163, 184, 0.42)",
    glow: "rgba(148, 163, 184, 0.18)",
  },
  disliked: {
    fg: "#fdba74",
    bg: "rgba(234, 88, 12, 0.16)",
    border: "rgba(234, 88, 12, 0.45)",
    glow: "rgba(234, 88, 12, 0.2)",
  },
};

const MONTHS = [
  "Jan",
  "Feb",
  "Mar",
  "Apr",
  "May",
  "Jun",
  "Jul",
  "Aug",
  "Sep",
  "Oct",
  "Nov",
  "Dec",
];

export function shareCardFromDiaryEntry(item: DiaryEntryItem): ShareCardData {
  return {
    title: item.title,
    year: item.year,
    mediaType: item.media_type,
    tier: item.tier,
    loggedDate: item.logged_date,
    datePrecision: item.date_precision,
    isRewatch: item.is_rewatch,
    body: item.body,
    posterLocalPath: item.poster_local_path,
  };
}

export function shareCardFromEntry(
  entry: Entry,
  meta: {
    title: string;
    year: number | null;
    mediaType: "movie" | "tv";
    posterLocalPath: string | null;
  },
): ShareCardData {
  return {
    title: meta.title,
    year: meta.year,
    mediaType: meta.mediaType,
    tier: entry.tier,
    loggedDate: entry.logged_date,
    datePrecision: entry.date_precision,
    isRewatch: entry.is_rewatch,
    body: entry.body,
    posterLocalPath: meta.posterLocalPath,
  };
}

/** "2026-03-12" + precision -> "Mar 12, 2026" / "Mar 2026" / "2026". */
export function formatShareDate(
  loggedDate: string | null | undefined,
  precision?: DatePrecision | null,
): string {
  const raw = (loggedDate ?? "").trim();
  if (!raw) return "";
  const match = /^(\d{4})-(\d{2})(?:-(\d{2}))?/.exec(raw);
  if (!match) return raw;
  const year = match[1];
  const month = MONTHS[Number(match[2]) - 1];
  if (!month) return raw;
  if (precision === "year") return year;
  if (precision === "month" || !match[3]) return `${month} ${year}`;
  return `${month} ${Number(match[3])}, ${year}`;
}

export function safeShareFilename(title: string): string {
  const slug = title
    .toLowerCase()
    .normalize("NFKD")
    .replace(/[^a-z0-9\s-]/g, "")
    .trim()
    .replace(/[\s]+/g, "-")
    .replace(/-+/g, "-")
    .replace(/^-|-$/g, "")
    .slice(0, 48)
    .replace(/-$/, "");
  return `watchflow-${slug || "entry"}.png`;
}

function ellipsizeLine(
  ctx: CanvasRenderingContext2D,
  line: string,
  maxWidth: number,
): string {
  const ellipsis = "\u2026";
  let cut = line;
  while (cut.length > 0 && ctx.measureText(cut.trimEnd() + ellipsis).width > maxWidth) {
    cut = cut.slice(0, -1);
  }
  return cut.trimEnd() + ellipsis;
}

/** Word-wraps text to the canvas width, limited to `maxLines` with an ellipsis. */
export function wrapCanvasText(
  ctx: CanvasRenderingContext2D,
  text: string,
  maxWidth: number,
  maxLines = Number.POSITIVE_INFINITY,
): string[] {
  const lines: string[] = [];
  const paragraphs = text.replace(/\r\n/g, "\n").split("\n");
  for (const paragraph of paragraphs) {
    const trimmed = paragraph.trim();
    if (!trimmed) {
      if (lines.length > 0 && lines[lines.length - 1] !== "") lines.push("");
      continue;
    }
    let line = "";
    for (const word of trimmed.split(/\s+/)) {
      const candidate = line ? `${line} ${word}` : word;
      if (ctx.measureText(candidate).width <= maxWidth) {
        line = candidate;
        continue;
      }
      if (line) {
        lines.push(line);
        line = "";
      }
      if (ctx.measureText(word).width <= maxWidth) {
        line = word;
        continue;
      }
      // A single word wider than the line: hard-break it by characters.
      let rest = word;
      while (rest.length > 0) {
        let take = rest.length;
        while (
          take > 1 &&
          ctx.measureText(rest.slice(0, take)).width > maxWidth
        ) {
          take -= 1;
        }
        lines.push(rest.slice(0, take));
        rest = rest.slice(take);
        if (rest.length > 0) line = "";
      }
    }
    if (line) lines.push(line);
  }
  while (lines.length > 0 && lines[lines.length - 1] === "") lines.pop();
  if (lines.length <= maxLines) return lines;
  if (maxLines <= 0) return [];
  const kept = lines.slice(0, maxLines);
  kept[maxLines - 1] = ellipsizeLine(ctx, kept[maxLines - 1], maxWidth);
  return kept;
}

function roundRectPath(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  r: number,
) {
  const radius = Math.max(0, Math.min(r, w / 2, h / 2));
  ctx.beginPath();
  ctx.moveTo(x + radius, y);
  ctx.arcTo(x + w, y, x + w, y + h, radius);
  ctx.arcTo(x + w, y + h, x, y + h, radius);
  ctx.arcTo(x, y + h, x, y, radius);
  ctx.arcTo(x, y, x + w, y, radius);
  ctx.closePath();
}

function sourceSize(source: CanvasImageSource): ShareCardSize | null {
  const s = source as unknown as {
    naturalWidth?: number;
    naturalHeight?: number;
    videoWidth?: number;
    videoHeight?: number;
    width?: number;
    height?: number;
  };
  const width = s.naturalWidth ?? s.videoWidth ?? s.width ?? 0;
  const height = s.naturalHeight ?? s.videoHeight ?? s.height ?? 0;
  return width > 0 && height > 0 ? { width, height } : null;
}

function drawPoster(
  ctx: CanvasRenderingContext2D,
  poster: CanvasImageSource | null,
  card: ShareCardData,
  x: number,
  y: number,
  w: number,
  h: number,
  radius: number,
  family: string,
) {
  ctx.save();
  roundRectPath(ctx, x, y, w, h, radius);
  ctx.clip();
  ctx.fillStyle = "#18181b";
  ctx.fillRect(x, y, w, h);
  const size = poster ? sourceSize(poster) : null;
  if (poster && size) {
    const scale = Math.max(w / size.width, h / size.height);
    const sw = w / scale;
    const sh = h / scale;
    const sx = (size.width - sw) / 2;
    const sy = (size.height - sh) / 2;
    ctx.drawImage(poster, sx, sy, sw, sh, x, y, w, h);
  } else {
    // No poster: a quiet placeholder with the title's initial.
    ctx.fillStyle = "rgba(255, 255, 255, 0.07)";
    ctx.font = `800 ${Math.round(h * 0.32)}px ${family}`;
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    const initial = (card.title.trim().slice(0, 1) || "?").toUpperCase();
    ctx.fillText(initial, x + w / 2, y + h / 2);
  }
  ctx.restore();

  ctx.save();
  roundRectPath(ctx, x + 1, y + 1, w - 2, h - 2, radius);
  ctx.lineWidth = 2;
  ctx.strokeStyle = "rgba(255, 255, 255, 0.14)";
  ctx.stroke();
  ctx.restore();
}

/**
 * Paints the share card onto a 2D context sized to SHARE_CARD_SIZES[format].
 * `poster` is drawn cover-cropped; `null` falls back to an initial placeholder.
 */
export function drawShareCard(
  ctx: CanvasRenderingContext2D,
  card: ShareCardData,
  options: {
    format: ShareFormat;
    poster: CanvasImageSource | null;
    fontFamily?: string;
  },
): void {
  const { format, poster } = options;
  const family =
    options.fontFamily ?? '"Inter", "Segoe UI", system-ui, sans-serif';
  const { width, height } = SHARE_CARD_SIZES[format];
  const pad = format === "portrait" ? 72 : 64;
  const tierColors = card.tier ? TIER_CANVAS[card.tier] : null;

  ctx.save();
  ctx.textAlign = "left";
  ctx.textBaseline = "top";

  // Background: deep charcoal gradient + soft accent glow in the top-right.
  ctx.fillStyle = "#0b0b0e";
  ctx.fillRect(0, 0, width, height);
  const bg = ctx.createLinearGradient(0, 0, width, height);
  bg.addColorStop(0, "#1b1c24");
  bg.addColorStop(0.55, "#101116");
  bg.addColorStop(1, "#09090b");
  ctx.fillStyle = bg;
  ctx.fillRect(0, 0, width, height);
  const glow = ctx.createRadialGradient(
    width * 0.88,
    0,
    0,
    width * 0.88,
    0,
    width * 0.95,
  );
  glow.addColorStop(0, tierColors?.glow ?? "rgba(255, 255, 255, 0.07)");
  glow.addColorStop(1, "rgba(0, 0, 0, 0)");
  ctx.fillStyle = glow;
  ctx.fillRect(0, 0, width, height);

  // ----- header: brand + media type pill ----------------------------------
  const headerY = pad + 16;
  ctx.fillStyle = "#f59e0b";
  roundRectPath(ctx, pad, headerY - 7, 14, 14, 4);
  ctx.fill();
  ctx.font = `700 26px ${family}`;
  ctx.fillStyle = "#e4e4e7";
  ctx.textAlign = "left";
  ctx.textBaseline = "middle";
  ctx.fillText("WATCHFLOW", pad + 28, headerY + 1);

  const typeLabel = card.mediaType === "tv" ? "TV SERIES" : "MOVIE";
  ctx.font = `700 22px ${family}`;
  const typeTextW = ctx.measureText(typeLabel).width;
  const typePillW = typeTextW + 48;
  const typePillH = 48;
  const typePillX = width - pad - typePillW;
  roundRectPath(
    ctx,
    typePillX,
    headerY - typePillH / 2,
    typePillW,
    typePillH,
    typePillH / 2,
  );
  ctx.fillStyle = "rgba(255, 255, 255, 0.07)";
  ctx.fill();
  ctx.save();
  roundRectPath(
    ctx,
    typePillX,
    headerY - typePillH / 2,
    typePillW,
    typePillH,
    typePillH / 2,
  );
  ctx.lineWidth = 2;
  ctx.strokeStyle = "rgba(255, 255, 255, 0.16)";
  ctx.stroke();
  ctx.restore();
  ctx.fillStyle = "#d4d4d8";
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  ctx.fillText(typeLabel, typePillX + typePillW / 2, headerY + 1);

  // ----- poster + title column --------------------------------------------
  const contentY = pad + 66;
  const posterW = format === "portrait" ? 384 : 320;
  const posterH = format === "portrait" ? 576 : 480;
  const posterX = pad;
  const posterY = contentY;
  drawPoster(ctx, poster, card, posterX, posterY, posterW, posterH, 22, family);

  const colX = posterX + posterW + (format === "portrait" ? 56 : 48);
  const colW = width - colX - pad;
  const titleSize = format === "portrait" ? 58 : 54;
  const titleLineH = format === "portrait" ? 68 : 62;
  let y = contentY;

  ctx.font = `800 ${titleSize}px ${family}`;
  ctx.fillStyle = "#fafafa";
  ctx.textAlign = "left";
  ctx.textBaseline = "top";
  const titleLines = wrapCanvasText(
    ctx,
    card.title.trim() || "Untitled",
    colW,
    format === "portrait" ? 4 : 3,
  );
  for (const line of titleLines) {
    ctx.fillText(line, colX, y);
    y += titleLineH;
  }

  if (card.year) {
    y += 12;
    ctx.font = `500 32px ${family}`;
    ctx.fillStyle = "#a1a1aa";
    ctx.fillText(String(card.year), colX, y);
    y += 52;
  }

  if (card.tier && tierColors) {
    y += 14;
    const label = TIER_CONFIG[card.tier].label;
    ctx.font = `700 26px ${family}`;
    const textW = ctx.measureText(label).width;
    const pillH = 56;
    const dot = 14;
    const gap = 14;
    const pillPadX = 24;
    const pillW = pillPadX + dot + gap + textW + pillPadX;
    roundRectPath(ctx, colX, y, pillW, pillH, pillH / 2);
    ctx.fillStyle = tierColors.bg;
    ctx.fill();
    ctx.save();
    roundRectPath(ctx, colX, y, pillW, pillH, pillH / 2);
    ctx.lineWidth = 2;
    ctx.strokeStyle = tierColors.border;
    ctx.stroke();
    ctx.restore();
    ctx.beginPath();
    ctx.arc(colX + pillPadX + dot / 2, y + pillH / 2, dot / 2, 0, Math.PI * 2);
    ctx.fillStyle = tierColors.fg;
    ctx.fill();
    ctx.font = `700 26px ${family}`;
    ctx.fillStyle = tierColors.fg;
    ctx.textAlign = "left";
    ctx.textBaseline = "middle";
    ctx.fillText(label, colX + pillPadX + dot + gap, y + pillH / 2 + 1);
    ctx.textBaseline = "top";
    y += pillH + 26;
  } else {
    y += 10;
  }

  const dateLabel = formatShareDate(card.loggedDate, card.datePrecision);
  if (dateLabel) {
    ctx.font = `500 26px ${family}`;
    ctx.fillStyle = "#a1a1aa";
    ctx.textBaseline = "top";
    const dateLine = `Logged ${dateLabel}${card.isRewatch ? " \u00b7 Rewatch" : ""}`;
    const dateLines = wrapCanvasText(ctx, dateLine, colW, 2);
    for (const line of dateLines) {
      ctx.fillText(line, colX, y);
      y += 38;
    }
  }

  // ----- entry / review body ----------------------------------------------
  const bodyText = (card.body ?? "").trim();
  if (bodyText) {
    const bodySize = format === "portrait" ? 34 : 30;
    const bodyLineH = format === "portrait" ? 50 : 44;
    let bodyX: number;
    let bodyY: number;
    let bodyW: number;
    if (format === "portrait") {
      bodyX = pad;
      bodyY = posterY + posterH + 58;
      bodyW = width - pad * 2;
    } else {
      bodyX = colX;
      bodyY = y + 26;
      bodyW = colW;
    }
    const maxLines = Math.max(
      1,
      Math.floor((height - pad - bodyY) / bodyLineH),
    );
    const barGap = 30;
    ctx.font = `400 ${bodySize}px ${family}`;
    const lines = wrapCanvasText(ctx, bodyText, bodyW - barGap, maxLines);
    if (lines.length > 0) {
      const accent = tierColors?.fg ?? "#52525b";
      const blockH = Math.max(bodySize, lines.length * bodyLineH - 12);
      roundRectPath(ctx, bodyX, bodyY + 6, 6, blockH, 3);
      ctx.fillStyle = accent;
      ctx.fill();
      ctx.fillStyle = "#e4e4e7";
      ctx.textAlign = "left";
      ctx.textBaseline = "top";
      let ly = bodyY;
      for (const line of lines) {
        if (line !== "") ctx.fillText(line, bodyX + barGap, ly);
        ly += bodyLineH;
      }
    }
  } else if (card.tier && format === "portrait") {
    ctx.font = `italic 500 34px ${family}`;
    ctx.fillStyle = "#a1a1aa";
    ctx.textAlign = "left";
    ctx.textBaseline = "top";
    const desc = TIER_CONFIG[card.tier].description;
    ctx.fillText(desc, pad, posterY + posterH + 64);
  }

  // Subtle bottom hairline so the card feels framed even without body text.
  ctx.restore();
}
