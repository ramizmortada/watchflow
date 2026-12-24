import { useMemo } from "react";
import { useQuery } from "@tanstack/react-query";
import { api } from "@/lib/api";
import { collectTagOptions, type TagOption } from "@/lib/tags";

/**
 * Existing tags across diary entries and custom lists, ranked by usage.
 * Shares the same query keys as the sidebar/lists pages so mutations refresh it.
 */
export function useTagOptions(enabled = true): TagOption[] {
  const { data: entries = [] } = useQuery({
    queryKey: ["entries", "all", "all", "all", "all", "newest"],
    queryFn: () =>
      api.listAllEntries({
        media_type: "all",
        entry_type: "all",
        status: undefined,
        tier: "all",
        sort_by: "newest",
      }),
    enabled,
    staleTime: 60 * 1000,
  });

  const { data: lists = [] } = useQuery({
    queryKey: ["custom-lists"],
    queryFn: () => api.listCustomLists(),
    enabled,
    staleTime: 60 * 1000,
  });

  return useMemo(
    () =>
      collectTagOptions([
        ...entries.map((entry) => entry.tags),
        ...lists.map((list) => list.tags),
      ]),
    [entries, lists],
  );
}
