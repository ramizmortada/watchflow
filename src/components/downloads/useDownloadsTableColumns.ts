import {
  useEffect,
  useRef,
  useState,
  type Dispatch,
  type PointerEvent as ReactPointerEvent,
  type RefObject,
  type SetStateAction,
} from "react";
import type { SavedDownloadsFilters, TableSortCol } from "./downloadsViewHelpers";

type TableSort = { col: TableSortCol; dir: "asc" | "desc" } | null;
type ColMenuPos = { x: number; y: number } | null;

export interface DownloadsTableColumnsResult {
  tableSort: TableSort;
  setTableSort: Dispatch<SetStateAction<TableSort>>;
  tableColumns: TableSortCol[];
  setTableColumns: Dispatch<SetStateAction<TableSortCol[]>>;
  hiddenTableColumns: TableSortCol[];
  setHiddenTableColumns: Dispatch<SetStateAction<TableSortCol[]>>;
  colMenuPos: ColMenuPos;
  setColMenuPos: Dispatch<SetStateAction<ColMenuPos>>;
  visibleTableColumns: TableSortCol[];
  toggleTableColumnVisibility: (col: TableSortCol) => void;
  dragCol: TableSortCol | null;
  setDragCol: Dispatch<SetStateAction<TableSortCol | null>>;
  dragOverCol: TableSortCol | null;
  setDragOverCol: Dispatch<SetStateAction<TableSortCol | null>>;
  suppressSortClickRef: RefObject<boolean>;
  startColumnPointerDrag: (col: TableSortCol, e: ReactPointerEvent) => void;
  toggleTableSort: (col: TableSortCol) => void;
}

export function useDownloadsTableColumns({
  initialFilters,
}: {
  initialFilters: SavedDownloadsFilters;
}): DownloadsTableColumnsResult {
  const [tableSort, setTableSort] = useState<{ col: TableSortCol; dir: "asc" | "desc" } | null>(
    initialFilters.tableSort,
  );
  const [tableColumns, setTableColumns] = useState<TableSortCol[]>(initialFilters.tableColumns);
  const [hiddenTableColumns, setHiddenTableColumns] = useState<TableSortCol[]>(
    initialFilters.hiddenTableColumns,
  );
  const [colMenuPos, setColMenuPos] = useState<{ x: number; y: number } | null>(null);
  const visibleTableColumns = tableColumns.filter(
    (c) => c === "title" || !hiddenTableColumns.includes(c),
  );
  function toggleTableColumnVisibility(col: TableSortCol) {
    if (col === "title") return;
    setHiddenTableColumns((prev) =>
      prev.includes(col) ? prev.filter((c) => c !== col) : [...prev, col],
    );
  }
  useEffect(() => {
    if (!colMenuPos) return;
    const close = () => setColMenuPos(null);
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") close();
    };
    window.addEventListener("click", close);
    window.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener("click", close);
      window.removeEventListener("keydown", onKey);
    };
  }, [colMenuPos]);
  const [dragCol, setDragCol] = useState<TableSortCol | null>(null);
  const [dragOverCol, setDragOverCol] = useState<TableSortCol | null>(null);
  const suppressSortClickRef = useRef(false);

  function startColumnPointerDrag(col: TableSortCol, e: ReactPointerEvent) {
    if (e.button !== 0) return;
    const startX = e.clientX;
    let activeDrag = false;
    let currentOver: TableSortCol | null = null;

    const onMove = (ev: PointerEvent) => {
      if (!activeDrag && Math.abs(ev.clientX - startX) > 6) {
        activeDrag = true;
        suppressSortClickRef.current = true;
        setDragCol(col);
        document.body.style.cursor = "grabbing";
      }
      if (!activeDrag) return;
      const el = document.elementFromPoint(ev.clientX, ev.clientY);
      const th = el?.closest("th[data-col]") as HTMLElement | null;
      const over = (th?.dataset.col as TableSortCol | undefined) ?? null;
      if (over !== currentOver) {
        currentOver = over;
        setDragOverCol(over && over !== col ? over : null);
      }
    };

    const onUp = () => {
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
      window.removeEventListener("pointercancel", onUp);
      document.body.style.cursor = "";
      if (activeDrag && currentOver && currentOver !== col) {
        const target = currentOver;
        setTableColumns((prev) => {
          const next = [...prev];
          const fromIdx = next.indexOf(col);
          const toIdx = next.indexOf(target);
          if (fromIdx === -1 || toIdx === -1) return prev;
          const [moved] = next.splice(fromIdx, 1);
          next.splice(toIdx, 0, moved);
          return next;
        });
      }
      setDragCol(null);
      setDragOverCol(null);
      if (activeDrag) {
        setTimeout(() => {
          suppressSortClickRef.current = false;
        }, 0);
      }
    };

    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp);
    window.addEventListener("pointercancel", onUp);
  }
  function toggleTableSort(col: TableSortCol) {
    setTableSort((prev) => {
      if (prev?.col === col) {
        return { col, dir: prev.dir === "asc" ? "desc" : "asc" };
      }
      const defaultDir: "asc" | "desc" =
        col === "title" || col === "type" || col === "status" || col === "eta" ? "asc" : "desc";
      return { col, dir: defaultDir };
    });
  }

  return {
    tableSort,
    setTableSort,
    tableColumns,
    setTableColumns,
    hiddenTableColumns,
    setHiddenTableColumns,
    colMenuPos,
    setColMenuPos,
    visibleTableColumns,
    toggleTableColumnVisibility,
    dragCol,
    setDragCol,
    dragOverCol,
    setDragOverCol,
    suppressSortClickRef,
    startColumnPointerDrag,
    toggleTableSort,
  };
}
