import { useEffect, useState } from "react";
import {
  loadListPrefs,
  resetListFilters,
  saveListPrefs,
  type ListPrefs,
} from "./listPrefs";

export type ListPrefsUpdate = Partial<ListPrefs> | ((prev: ListPrefs) => ListPrefs);

export interface ListPrefsResult {
  prefs: ListPrefs;
  updatePrefs: (update: ListPrefsUpdate) => void;
  resetFilters: () => void;
}

/**
 * Owns one list's view prefs: loads per list id, reloads when the list
 * changes, and saves the whole record whenever it changes.
 */
export function useListPrefs(listId: number): ListPrefsResult {
  const [prefs, setPrefs] = useState<ListPrefs>(() => loadListPrefs(listId));

  useEffect(() => {
    setPrefs(loadListPrefs(listId));
  }, [listId]);

  useEffect(() => {
    saveListPrefs(listId, prefs);
  }, [listId, prefs]);

  function updatePrefs(update: ListPrefsUpdate) {
    setPrefs((prev) => (typeof update === "function" ? update(prev) : { ...prev, ...update }));
  }

  function resetFilters() {
    setPrefs((prev) => resetListFilters(prev));
  }

  return { prefs, updatePrefs, resetFilters };
}
