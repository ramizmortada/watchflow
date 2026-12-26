/**
 * Public Letterboxd list web page parsing (pure functions, no Tauri / DOM).
 *
 * The Rust command `fetch_letterboxd_list` returns one HTML string per list
 * page (page 1, /page/2/, ...). This module turns that HTML into the same
 * `ParsedLetterboxdList` model as the CSV export parser, so the existing
 * review screen and import runner import URL lists unchanged.
 */

import type {
  ParsedLetterboxdArchive,
  ParsedLetterboxdList,
  ParsedLetterboxdListItem,
} from "./letterboxdArchive.ts";

const NAMED_ENTITIES: Record<string, string> = {
  amp: "&",
  lt: "<",
  gt: ">",
  quot: '"',
  apos: "'",
  nbsp: " ",
  lrm: "",
  rlm: "",
  hellip: "…",
  ndash: "–",
  mdash: "—",
  lsquo: "‘",
  rsquo: "’",
  ldquo: "“",
  rdquo: "”",
  bull: "•",
  middot: "·",
  copy: "©",
  reg: "®",
  trade: "™",
  eacute: "é",
  egrave: "è",
  agrave: "à",
  ccedil: "ç",
  uuml: "ü",
  ouml: "ö",
  auml: "ä",
  ntilde: "ñ",
};

/** Decodes named and numeric HTML entities (unknown names are left alone). */
export function decodeHtmlEntities(text: string): string {
  return text.replace(/&(#x[0-9a-f]+|#\d+|[a-z][a-z0-9]+);/gi, (match, body: string) => {
    if (body[0] === "#") {
      const code =
        body[1] === "x" || body[1] === "X"
          ? parseInt(body.slice(2), 16)
          : parseInt(body.slice(1), 10);
      if (!Number.isFinite(code) || code <= 0 || code > 0x10ffff) return match;
      try {
        return String.fromCodePoint(code);
      } catch {
        return match;
      }
    }
    const named = NAMED_ENTITIES[body.toLowerCase()];
    return named !== undefined ? named : match;
  });
}

/** Converts a small HTML fragment (list notes) to plain text with line breaks. */
function htmlToText(html: string): string {
  const withBreaks = html
    .replace(/<br\s*\/?>/gi, "\n")
    .replace(/<\/(p|div|li|blockquote|h[1-6])>/gi, "\n\n")
    .replace(/<li[^>]*>/gi, "• ")
    .replace(/<[^>]+>/g, "");
  return decodeHtmlEntities(withBreaks)
    .split(/\r?\n/)
    .map((line) => line.replace(/[ \t\u00a0]+/g, " ").trim())
    .join("\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

/**
 * Validates a pasted Letterboxd list URL and returns its canonical form
 * (`https://letterboxd.com/<user>/list/<slug>/`). Sub-pages like `/page/2/`,
 * `/detail/` or `/by/name/` collapse to the list itself. Mirrors the Rust
 * `canonical_letterboxd_list_url` check.
 */
export function normalizeLetterboxdListUrl(raw: string): string | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;
  // A real link never contains whitespace; reject pasted prose early.
  if (/\s/.test(trimmed)) return null;
  let candidate = trimmed;
  if (!/^[a-z][a-z0-9+.-]*:\/\//i.test(candidate)) {
    // Reject schemed URLs like javascript: or mailto: before adding https://.
    if (/^[a-z][a-z0-9+.-]*:/i.test(candidate)) return null;
    candidate = `https://${candidate.replace(/^\/+/, "")}`;
  }
  let url: URL;
  try {
    url = new URL(candidate);
  } catch {
    return null;
  }
  if (url.protocol !== "https:" && url.protocol !== "http:") return null;
  const host = url.hostname.toLowerCase().replace(/\.$/, "");
  if (host !== "letterboxd.com" && host !== "www.letterboxd.com") return null;
  const segments = url.pathname.split("/").filter(Boolean);
  if (segments.length < 3 || segments[1].toLowerCase() !== "list") return null;
  const [user, , slug] = segments;
  const safe = (part: string) => /^[A-Za-z0-9._~%-]+$/.test(part);
  if (!safe(user) || !safe(slug)) return null;
  return `https://letterboxd.com/${user}/list/${slug}/`;
}

function metaContent(html: string, key: string): string | undefined {
  const esc = key.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const patterns = [
    new RegExp(`<meta[^>]*?(?:property|name)="${esc}"[^>]*?content="([^"]*)"`, "i"),
    new RegExp(`<meta[^>]*?content="([^"]*)"[^>]*?(?:property|name)="${esc}"`, "i"),
  ];
  for (const pattern of patterns) {
    const match = html.match(pattern);
    if (match) {
      const value = htmlToText(match[1]);
      if (value) return value;
    }
  }
  return undefined;
}

function extractListName(html: string): string | undefined {
  const h1 = html.match(/<h1[^>]*class="[^"]*\btitle-1\b[^"]*"[^>]*>([\s\S]*?)<\/h1>/i);
  if (h1) {
    const value = htmlToText(h1[1]);
    if (value) return value;
  }
  const og = metaContent(html, "og:title");
  if (og) return og;
  const title = html.match(/<title>([\s\S]*?)<\/title>/i);
  if (title) {
    const raw = htmlToText(title[1])
      .replace(/,\s*a list of films by .*$/i, "")
      .replace(/\s*[•·]\s*Letterboxd\s*$/i, "")
      .trim();
    if (raw) return raw;
  }
  return undefined;
}

function extractListDescription(html: string): string | undefined {
  // The list notes block is the only `div.body-text.-prose` on the page.
  const prose = html.match(
    /<div[^>]*class="[^"]*\bbody-text\b[^"]*\b-prose\b[^"]*"[^>]*>([\s\S]*?)<\/div>/i,
  );
  const block = prose ?? html.match(/<div[^>]*class="[^"]*\bbody-text\b[^"]*"[^>]*>([\s\S]*?)<\/div>/i);
  if (!block) return undefined;
  const text = htmlToText(block[1]);
  if (!text) return undefined;
  return text.length > 5000 ? `${text.slice(0, 4997).trimEnd()}...` : text;
}

function splitNameAndYear(raw: string): { title: string; year?: number } {
  const match = raw.match(/^(.*?)\s*\((\d{4})\)\s*$/);
  if (match && match[1].trim()) {
    const year = parseInt(match[2], 10);
    if (year >= 1880 && year <= 2100) {
      return { title: match[1].trim(), year };
    }
  }
  return { title: raw.trim() };
}

function filmUriFrom(link: string | undefined, slug: string | undefined): string | undefined {
  const raw = (link ?? (slug ? `/film/${slug}/` : "")).trim();
  if (!raw) return undefined;
  if (/^https?:\/\//i.test(raw)) return raw;
  if (raw.startsWith("/")) return `https://letterboxd.com${raw}`;
  return undefined;
}

/**
 * Pulls film entries out of one list page. Letterboxd renders each entry as a
 * `LazyPoster` React component carrying `data-item-name` ("Title (Year)"),
 * `data-item-slug` and `data-item-link` ("/film/slug/"). Entries stay in DOM
 * order, which is the list's order (ranked or manual).
 */
function extractPageItems(html: string): Array<{ title: string; year?: number; uri?: string }> {
  const items: Array<{ title: string; year?: number; uri?: string }> = [];
  const nameRe = /data-item-name="([^"]*)"/g;
  const linkRe = /data-item-link="([^"]*)"/;
  const slugRe = /data-item-slug="([^"]*)"/;
  let match: RegExpExecArray | null;

  while ((match = nameRe.exec(html)) !== null) {
    const start = match.index;
    // Only look inside this entry's `<li>` so a missing link cannot borrow
    // the next film's link.
    const closeLi = html.indexOf("</li>", start);
    const nextName = html.indexOf('data-item-name="', start + 1);
    let end = html.length;
    if (closeLi !== -1) end = Math.min(end, closeLi);
    if (nextName !== -1) end = Math.min(end, nextName);
    const block = html.slice(start, end);

    const rawName = decodeHtmlEntities(match[1]).trim();
    if (!rawName) continue;
    const { title, year } = splitNameAndYear(rawName);
    if (!title) continue;
    const link = block.match(linkRe);
    const slug = block.match(slugRe);
    const uri = filmUriFrom(
      link ? decodeHtmlEntities(link[1]) : undefined,
      slug ? decodeHtmlEntities(slug[1]) : undefined,
    );
    items.push({ title, year, uri });
  }
  return items;
}

/**
 * Parses every fetched page of a public Letterboxd list (in page order) into
 * a single list. Positions are 1-based running order across pages; list notes
 * come from the first page.
 */
export function parseLetterboxdListPages(
  pages: readonly string[],
  url?: string,
): ParsedLetterboxdList {
  const items: ParsedLetterboxdListItem[] = [];
  let name = "";
  let description: string | undefined;
  let position = 0;

  for (const html of pages) {
    if (!name) {
      name = extractListName(html) ?? "";
      description = extractListDescription(html);
    }
    for (const item of extractPageItems(html)) {
      position += 1;
      items.push({ ...item, position });
    }
  }

  return {
    name: name || "Imported List",
    description,
    url,
    tags: [],
    items,
  };
}

/** Wraps a parsed URL list in the single-list archive shape the importer expects. */
export function letterboxdListArchiveFromPages(
  pages: readonly string[],
  url?: string,
): ParsedLetterboxdArchive {
  const list = parseLetterboxdListPages(pages, url);
  return {
    watched: [],
    diary: [],
    ratings: [],
    reviews: [],
    watchlist: [],
    lists: [list],
    ignored: [],
    warnings: [],
  };
}
