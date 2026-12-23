import type { Modifier } from "@dnd-kit/core";
import { TIERS } from "@/lib/tiers";
import type { ListGroupBy, Tier } from "@/types";

export const TIER_BUCKET_KEYS: Array<Tier | "unranked"> = [...TIERS, "unranked"];

export const centerPosterOnCursor: Modifier = ({
  activatorEvent,
  draggingNodeRect,
  transform,
}) => {
  if (
    draggingNodeRect &&
    activatorEvent &&
    "clientX" in activatorEvent &&
    "clientY" in activatorEvent
  ) {
    const evt = activatorEvent as MouseEvent;
    const offsetX = evt.clientX - draggingNodeRect.left;
    const offsetY = evt.clientY - draggingNodeRect.top;
    // Overlay poster is w-36 (144px) x aspect-[2/3] (216px)
    return {
      ...transform,
      x: transform.x + offsetX - 72,
      y: transform.y + offsetY - 108,
    };
  }
  return transform;
};

export interface SavedListPrefs {
  search?: string;
  statusFilter?: string;
  selectedGenres?: string[];
  departmentFilter?: string;
  sortBy?: "order" | "rating" | "release" | "title" | "department";
  sortOrder?: "asc" | "desc";
  groupBy?: ListGroupBy;
  viewMode?: "grid" | "notes";
}

export function loadListPrefs(listId: number): SavedListPrefs {
  try {
    const raw = localStorage.getItem(`watchflow_list_prefs_${listId}`);
    if (!raw) return {};
    return JSON.parse(raw) as SavedListPrefs;
  } catch {
    return {};
  }
}
