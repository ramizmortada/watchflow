import { useEffect, useState, type Dispatch, type SetStateAction } from "react";
import type { TableSort, TableSortCol } from "./downloadTableColumns";
import {
  loadSavedDownloadsFilters,
  saveSavedDownloadsFilters,
  type MediaTypeFilter,
  type SavedDownloadsFilters,
  type SortOption,
  type StateFilter,
} from "./downloadsFilters";

export interface DownloadsFiltersResult {
  stateFilter: StateFilter;
  setStateFilter: Dispatch<SetStateAction<StateFilter>>;
  mediaTypeFilter: MediaTypeFilter;
  setMediaTypeFilter: Dispatch<SetStateAction<MediaTypeFilter>>;
  selectedGenres: string[];
  setSelectedGenres: Dispatch<SetStateAction<string[]>>;
  selectedYear: string;
  setSelectedYear: Dispatch<SetStateAction<string>>;
  sortBy: SortOption;
  setSortBy: Dispatch<SetStateAction<SortOption>>;
  tableSort: TableSort;
  setTableSort: Dispatch<SetStateAction<TableSort>>;
  tableColumns: TableSortCol[];
  setTableColumns: Dispatch<SetStateAction<TableSortCol[]>>;
  hiddenTableColumns: TableSortCol[];
  setHiddenTableColumns: Dispatch<SetStateAction<TableSortCol[]>>;
}

/**
 * Owns the persisted downloads filter record: loads it once, keeps the eight
 * values in state, and saves the whole record whenever any of them changes.
 */
export function useDownloadsFilters({
  typeFilter,
}: {
  typeFilter?: MediaTypeFilter;
} = {}): DownloadsFiltersResult {
  const [initialFilters] = useState<SavedDownloadsFilters>(() => loadSavedDownloadsFilters());
  const [stateFilter, setStateFilter] = useState<StateFilter>(initialFilters.stateFilter);
  const [mediaTypeFilter, setMediaTypeFilter] = useState<MediaTypeFilter>(
    typeFilter ?? initialFilters.mediaTypeFilter,
  );
  useEffect(() => {
    if (typeFilter) setMediaTypeFilter(typeFilter);
  }, [typeFilter]);
  const [selectedGenres, setSelectedGenres] = useState<string[]>(initialFilters.genres);
  const [selectedYear, setSelectedYear] = useState<string>(initialFilters.year);
  const [sortBy, setSortBy] = useState<SortOption>(initialFilters.sortBy);
  const [tableSort, setTableSort] = useState<TableSort>(initialFilters.tableSort);
  const [tableColumns, setTableColumns] = useState<TableSortCol[]>(initialFilters.tableColumns);
  const [hiddenTableColumns, setHiddenTableColumns] = useState<TableSortCol[]>(
    initialFilters.hiddenTableColumns,
  );
  useEffect(() => {
    saveSavedDownloadsFilters({
      stateFilter,
      mediaTypeFilter,
      genres: selectedGenres,
      year: selectedYear,
      sortBy,
      tableSort,
      tableColumns,
      hiddenTableColumns,
    });
  }, [
    stateFilter,
    mediaTypeFilter,
    selectedGenres,
    selectedYear,
    sortBy,
    tableSort,
    tableColumns,
    hiddenTableColumns,
  ]);
  return {
    stateFilter,
    setStateFilter,
    mediaTypeFilter,
    setMediaTypeFilter,
    selectedGenres,
    setSelectedGenres,
    selectedYear,
    setSelectedYear,
    sortBy,
    setSortBy,
    tableSort,
    setTableSort,
    tableColumns,
    setTableColumns,
    hiddenTableColumns,
    setHiddenTableColumns,
  };
}
