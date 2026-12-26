/**
 * Pure sorting rules for the Lists page's card grid. No DOM / Tauri imports,
 * so `scripts/check-list-sort.mjs` can import this file directly in Node.
 *
 * Lists arrive from the backend in "recently updated" order; every other
 * order is applied on the client over the already filtered cards.
 */

export type ListSortOrder =
  | "updated"
  | "created"
  | "name_asc"
  | "name_desc"
  | "items_desc"
  | "items_asc";

/** Matches the backend's default order (updated_at DESC, id DESC). */
export const DEFAULT_LIST_SORT: ListSortOrder = "updated";

export const LIST_SORT_OPTIONS: readonly { value: ListSortOrder; label: string }[] = [
  { value: "updated", label: "Recently Updated" },
  { value: "created", label: "Recently Created" },
  { value: "name_asc", label: "Name A–Z" },
  { value: "name_desc", label: "Name Z–A" },
  { value: "items_desc", label: "Most Items" },
  { value: "items_asc", label: "Fewest Items" },
];

/** The fields sorting looks at; `CustomListSummary` satisfies this. */
export interface ListSortable {
  id: number;
  name: string;
  item_count: number;
  created_at: string | null;
  updated_at: string | null;
}

/** RFC3339 timestamps (as saved by the backend); bad or missing values sort last. */
function timeValue(value: string | null | undefined): number {
  if (!value) return 0;
  const parsed = Date.parse(value);
  return Number.isFinite(parsed) ? parsed : 0;
}

/** Case-insensitive name order with a stable id tiebreak. */
function byName(a: ListSortable, b: ListSortable): number {
  return (
    a.name.localeCompare(b.name, undefined, { sensitivity: "base", numeric: true }) ||
    a.id - b.id
  );
}

/** Newest timestamp first, then newest id, so equal timestamps stay stable. */
function byRecent(
  a: ListSortable,
  b: ListSortable,
  field: "created_at" | "updated_at",
): number {
  return timeValue(b[field]) - timeValue(a[field]) || b.id - a.id;
}

/**
 * Returns a sorted copy of `lists` for `order` (the input is never mutated).
 * Tiebreaks keep the grid order deterministic between renders.
 */
export function sortLists<T extends ListSortable>(
  lists: readonly T[],
  order: ListSortOrder,
): T[] {
  const copy = [...lists];
  switch (order) {
    case "created":
      copy.sort((a, b) => byRecent(a, b, "created_at"));
      break;
    case "name_asc":
      copy.sort(byName);
      break;
    case "name_desc":
      copy.sort((a, b) => byName(b, a));
      break;
    case "items_desc":
      copy.sort((a, b) => b.item_count - a.item_count || byName(a, b));
      break;
    case "items_asc":
      copy.sort((a, b) => a.item_count - b.item_count || byName(a, b));
      break;
    case "updated":
    default:
      copy.sort((a, b) => byRecent(a, b, "updated_at"));
      break;
  }
  return copy;
}
