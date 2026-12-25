import type { TorrentItem } from "@/types";
import { statusOrder, typeOrder } from "./torrentState.ts";

/**
 * Single declaration of the downloads table columns: label/alignment/header
 * classes (header), menu order and locking (column menu), comparator and
 * default direction (sorting), default order and validity (saved filters).
 *
 * Alias-free at runtime (the `@/types` import is type-only and erased) so
 * `scripts/check-table-columns.mjs` can load it directly with
 * `node --experimental-strip-types`.
 */

export type TableSortCol =
  | "title"
  | "type"
  | "status"
  | "progress"
  | "size"
  | "speed"
  | "eta"
  | "seeds"
  | "peers";

export type TableSortDir = "asc" | "desc";

export type TableSort = { col: TableSortCol; dir: TableSortDir } | null;

export interface DownloadTableColumn {
  key: TableSortCol;
  label: string;
  headerClass: string;
  align: "left" | "right";
  /** Locked columns stay visible in the column menu (title). */
  locked: boolean;
  defaultSortDir: TableSortDir;
  /** Ascending comparator; callers apply the sort direction multiplier. */
  compare: (a: TorrentItem, b: TorrentItem) => number;
}

const ETA_SENTINEL = Number.MAX_SAFE_INTEGER;

/** ETA values outside [0, 8_640_000) sort as unknown (last in ascending order). */
export function etaSortValue(eta: number): number {
  return eta >= 0 && eta < 8_640_000 ? eta : ETA_SENTINEL;
}

export const DOWNLOAD_TABLE_COLUMNS: readonly DownloadTableColumn[] = [
  {
    key: "title",
    label: "Title",
    headerClass: "px-3.5 py-2.5",
    align: "left",
    locked: true,
    defaultSortDir: "asc",
    compare: (a, b) => (a.title || a.name).localeCompare(b.title || b.name),
  },
  {
    key: "type",
    label: "Type",
    headerClass: "w-24 px-3 py-2.5",
    align: "left",
    locked: false,
    defaultSortDir: "asc",
    compare: (a, b) =>
      typeOrder(a) - typeOrder(b) || (a.title || a.name).localeCompare(b.title || b.name),
  },
  {
    key: "status",
    label: "Status",
    headerClass: "w-28 px-3 py-2.5",
    align: "left",
    locked: false,
    defaultSortDir: "asc",
    compare: (a, b) =>
      statusOrder(a) - statusOrder(b) ||
      b.added_on - a.added_on ||
      (a.title || a.name).localeCompare(b.title || b.name) ||
      a.hash.localeCompare(b.hash),
  },
  {
    key: "progress",
    label: "Progress",
    headerClass: "w-40 px-3 py-2.5",
    align: "left",
    locked: false,
    defaultSortDir: "desc",
    compare: (a, b) => a.progress - b.progress,
  },
  {
    key: "size",
    label: "Size",
    headerClass: "w-24 px-3 py-2.5 text-right",
    align: "right",
    locked: false,
    defaultSortDir: "desc",
    compare: (a, b) => a.size - b.size,
  },
  {
    key: "speed",
    label: "Speed",
    headerClass: "w-24 px-3 py-2.5 text-right",
    align: "right",
    locked: false,
    defaultSortDir: "desc",
    compare: (a, b) => a.dlspeed - b.dlspeed,
  },
  {
    key: "eta",
    label: "ETA",
    headerClass: "w-20 px-3 py-2.5 text-right",
    align: "right",
    locked: false,
    defaultSortDir: "asc",
    compare: (a, b) => etaSortValue(a.eta) - etaSortValue(b.eta),
  },
  {
    key: "seeds",
    label: "Seeds",
    headerClass: "w-16 px-3 py-2.5 text-right",
    align: "right",
    locked: false,
    defaultSortDir: "desc",
    compare: (a, b) => a.num_seeds - b.num_seeds,
  },
  {
    key: "peers",
    label: "Peers",
    headerClass: "w-16 px-3 py-2.5 text-right",
    align: "right",
    locked: false,
    defaultSortDir: "desc",
    compare: (a, b) => a.num_leechs - b.num_leechs,
  },
];

function findColumn(col: TableSortCol): DownloadTableColumn {
  const found = DOWNLOAD_TABLE_COLUMNS.find((c) => c.key === col);
  if (!found) throw new Error(`Unknown downloads table column: ${col}`);
  return found;
}

export const DEFAULT_TABLE_COLUMNS: TableSortCol[] = DOWNLOAD_TABLE_COLUMNS.map((c) => c.key);

export function tableColumnMeta(col: TableSortCol): DownloadTableColumn {
  return findColumn(col);
}

export function isTableSortCol(value: unknown): value is TableSortCol {
  return typeof value === "string" && DOWNLOAD_TABLE_COLUMNS.some((c) => c.key === value);
}

export function defaultTableSortDir(col: TableSortCol): TableSortDir {
  return findColumn(col).defaultSortDir;
}

export function compareTableColumn(col: TableSortCol, a: TorrentItem, b: TorrentItem): number {
  return findColumn(col).compare(a, b);
}

/** Toggle sort on a column: flip direction when active, else its default direction. */
export function nextTableSort(prev: TableSort, col: TableSortCol): TableSort {
  if (prev?.col === col) {
    return { col, dir: prev.dir === "asc" ? "desc" : "asc" };
  }
  return { col, dir: defaultTableSortDir(col) };
}
