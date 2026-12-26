/**
 * Pure completion statistics for a list's items, used by the list header's
 * progress card. No DOM / Tauri imports, so the check script can import this
 * file directly in Node.
 */

export type CompletionStatus =
  | "none"
  | "in_progress"
  | "planned"
  | "completed"
  | "on_hold"
  | "dropped"
  | null
  | undefined;

export interface ListCompletionStats {
  total: number;
  completed: number;
  inProgress: number;
  planned: number;
  onHold: number;
  dropped: number;
  untracked: number;
  /** Whole-number share of completed titles, 0 when the list is empty. */
  percent: number;
}

export function computeListCompletion(
  statuses: CompletionStatus[],
): ListCompletionStats {
  const stats: ListCompletionStats = {
    total: statuses.length,
    completed: 0,
    inProgress: 0,
    planned: 0,
    onHold: 0,
    dropped: 0,
    untracked: 0,
    percent: 0,
  };
  for (const status of statuses) {
    switch (status) {
      case "completed":
        stats.completed += 1;
        break;
      case "in_progress":
        stats.inProgress += 1;
        break;
      case "planned":
        stats.planned += 1;
        break;
      case "on_hold":
        stats.onHold += 1;
        break;
      case "dropped":
        stats.dropped += 1;
        break;
      default:
        stats.untracked += 1;
    }
  }
  stats.percent =
    stats.total > 0 ? Math.round((stats.completed / stats.total) * 100) : 0;
  return stats;
}
