import { useSyncExternalStore } from "react";
import { useQuery, type QueryClient } from "@tanstack/react-query";
import { api } from "@/lib/api";
import type { StorageAvailability } from "@/components/ui/storage-state-badge";

interface AvailabilityCheckInput {
  tmdb_id: number;
  imdb_id?: string | null;
  media_type: "movie" | "tv";
  title: string;
  year: number | null;
}

interface PendingCheck {
  input: AvailabilityCheckInput;
  key: string;
  resolve: (available: boolean) => void;
  reject: (err: unknown) => void;
}

let pendingQueue: PendingCheck[] = [];
let flushTimer: ReturnType<typeof setTimeout> | null = null;

// Tracks keys currently being force-rechecked from the header button so cards
// immediately render the "Checking..." animation while queued.
const forceCheckingKeys = new Set<string>();
const checkingListeners = new Set<() => void>();
let checkingSnapshot = 0;

function emitCheckingChange() {
  checkingSnapshot += 1;
  for (const listener of checkingListeners) {
    listener();
  }
}

function subscribeChecking(listener: () => void) {
  checkingListeners.add(listener);
  return () => {
    checkingListeners.delete(listener);
  };
}

function useIsForceChecking(key: string): boolean {
  useSyncExternalStore(subscribeChecking, () => checkingSnapshot);
  return forceCheckingKeys.has(key);
}

/**
 * Queues a batch recheck for all unchecked cards on the active page without
 * reloading the webview. Each card shows "Checking..." immediately and updates
 * live as its batch completes.
 */
export async function runPageAvailabilityRecheck(
  targets: AvailabilityCheckInput[],
  queryClient: QueryClient,
): Promise<void> {
  if (targets.length === 0) return;

  for (const t of targets) {
    forceCheckingKeys.add(`${t.media_type}-${t.tmdb_id}`);
  }
  emitCheckingChange();

  const batchSize = 6;
  try {
    for (let i = 0; i < targets.length; i += batchSize) {
      const batch = targets.slice(i, i + batchSize);
      try {
        const result = await api.recheckDiscoverAvailability(batch);
        for (const item of batch) {
          const key = `${item.media_type}-${item.tmdb_id}`;
          queryClient.setQueryData(
            ["title-availability", item.media_type, item.tmdb_id],
            result[key] === true,
          );
        }
      } catch {
        // Keep moving through remaining batches if one fails.
      } finally {
        for (const item of batch) {
          forceCheckingKeys.delete(`${item.media_type}-${item.tmdb_id}`);
        }
        emitCheckingChange();
      }
    }
  } finally {
    for (const t of targets) {
      forceCheckingKeys.delete(`${t.media_type}-${t.tmdb_id}`);
    }
    emitCheckingChange();
  }
}

function enqueueAvailabilityCheck(input: AvailabilityCheckInput): Promise<boolean> {
  const key = `${input.media_type}-${input.tmdb_id}`;
  return new Promise<boolean>((resolve, reject) => {
    pendingQueue.push({ input, key, resolve, reject });
    if (!flushTimer) {
      flushTimer = setTimeout(flushAvailabilityQueue, 40);
    }
  });
}

async function flushAvailabilityQueue() {
  flushTimer = null;
  const batch = pendingQueue;
  pendingQueue = [];
  if (batch.length === 0) return;

  const uniqueByKey = new Map<string, AvailabilityCheckInput>();
  for (const item of batch) {
    if (!uniqueByKey.has(item.key)) {
      uniqueByKey.set(item.key, item.input);
    }
  }

  try {
    const result = await api.checkDiscoverAvailability(Array.from(uniqueByKey.values()));
    for (const item of batch) {
      item.resolve(result[item.key] === true);
    }
  } catch (err) {
    for (const item of batch) {
      item.reject(err);
    }
  }
}

export interface TitleAvailabilityOptions {
  tmdbId: number | null;
  imdbId?: string | null;
  mediaType: "movie" | "tv";
  title: string;
  year: number | null;
  /** Skip the check (e.g. already on disk, notifying, or downloading). */
  enabled?: boolean;
  /** Known availability from another source (Notifying list, YTS results). */
  override?: StorageAvailability;
}

/**
 * Shared download-availability check for a single title.
 * Every card and page uses this so the same title reports the same state
 * everywhere: Available > Checking > Upcoming (future release year) >
 * Check availability. A cached miss (data === false) is still shown as the
 * uncertain "Check availability" badge, because sources can add matches later.
 */
export function useTitleAvailability({
  tmdbId,
  imdbId,
  mediaType,
  title,
  year,
  enabled = true,
  override,
}: TitleAvailabilityOptions): StorageAvailability | undefined {
  const shouldQuery = enabled && override === undefined && tmdbId != null;
  const key = `${mediaType}-${tmdbId ?? "none"}`;
  const isForceChecking = useIsForceChecking(key);

  const query = useQuery({
    queryKey: ["title-availability", mediaType, tmdbId],
    queryFn: () =>
      enqueueAvailabilityCheck({
        tmdb_id: tmdbId as number,
        imdb_id: imdbId ?? null,
        media_type: mediaType,
        title,
        year,
      }),
    staleTime: 30 * 60 * 1000,
    gcTime: 60 * 60 * 1000,
    refetchOnWindowFocus: false,
    refetchOnMount: false,
    retry: false,
    enabled: shouldQuery,
  });

  if (override !== undefined) return override;

  const futureRelease =
    year !== null && year > new Date().getFullYear();

  if (!shouldQuery) return futureRelease ? "upcoming" : undefined;
  if (isForceChecking || query.isLoading || query.isFetching) return "checking";
  if (query.data === true) return "available";
  if (query.data === false) {
    return futureRelease ? "upcoming" : "not_available";
  }
  return futureRelease ? "upcoming" : undefined;
}
