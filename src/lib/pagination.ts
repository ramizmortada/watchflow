/**
 * Client-side pagination for long entry lists. The backend returns every
 * matching row so counts, month filters, tag options and fuzzy search can run
 * over the whole set; only one page is rendered at a time.
 */

export const DIARY_PAGE_SIZE = 50;
export const ENTRIES_PAGE_SIZE = 24;

export interface PageWindow<T> {
  pageSize: number;
  totalPages: number;
  /** Requested page clamped into `1..totalPages`. */
  safePage: number;
  items: T[];
}

/** A numbered page button, or a gap marker between non-adjacent pages. */
export type PageNavItem = number | "ellipsis";

const PAGE_WINDOW_TOTAL = 7;

/**
 * Build the numbered page buttons for a paginator. The first and last pages
 * are always reachable (so a long diary can jump straight to the end) and the
 * current page keeps one neighbour on either side; larger gaps collapse into
 * an ellipsis.
 */
export function buildPageItems(page: number, totalPages: number): PageNavItem[] {
  const total = Math.max(1, Math.floor(totalPages) || 1);
  const current = Math.min(Math.max(1, Math.floor(page) || 1), total);
  if (total <= PAGE_WINDOW_TOTAL) {
    return Array.from({ length: total }, (_, index) => index + 1);
  }

  const pages = new Set<number>([1, total, current - 1, current, current + 1]);
  // Near the edges the window shifts inward so it keeps four numbered buttons
  // in a row instead of shrinking to three.
  if (current <= 3) {
    pages.add(2);
    pages.add(3);
    pages.add(4);
  }
  if (current >= total - 2) {
    pages.add(total - 1);
    pages.add(total - 2);
    pages.add(total - 3);
  }

  const sorted = [...pages]
    .filter((value) => value >= 1 && value <= total)
    .sort((a, b) => a - b);
  const items: PageNavItem[] = [];
  let previous = 0;
  for (const value of sorted) {
    if (previous > 0 && value - previous > 1) {
      items.push("ellipsis");
    }
    items.push(value);
    previous = value;
  }
  return items;
}

/** Slice `items` to one page, clamping the page into range. */
export function paginateItems<T>(
  items: readonly T[],
  page: number,
  pageSize: number,
): PageWindow<T> {
  const size = Math.max(1, Math.floor(pageSize) || 1);
  const totalPages = Math.max(1, Math.ceil(items.length / size));
  const requested = Math.floor(page) || 1;
  const safePage = Math.min(Math.max(1, requested), totalPages);
  const start = (safePage - 1) * size;
  return {
    pageSize: size,
    totalPages,
    safePage,
    items: items.slice(start, start + size),
  };
}
