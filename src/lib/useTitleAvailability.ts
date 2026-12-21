import { useQuery } from "@tanstack/react-query";
import { api } from "@/lib/api";
import type { StorageAvailability } from "@/components/ui/storage-state-badge";

interface AvailabilityCheckInput {
  tmdb_id: number;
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
 * Returns undefined when availability is unknown (no TMDB id or the check
 * failed), so callers fall back to "Not on disk".
 */
export function useTitleAvailability({
  tmdbId,
  mediaType,
  title,
  year,
  enabled = true,
  override,
}: TitleAvailabilityOptions): StorageAvailability | undefined {
  const shouldQuery = enabled && override === undefined && tmdbId != null;

  const query = useQuery({
    queryKey: ["title-availability", mediaType, tmdbId],
    queryFn: () =>
      enqueueAvailabilityCheck({
        tmdb_id: tmdbId as number,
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
  if (query.data === true) return "available";
  if (query.isLoading) return "checking";
  if (query.data === false) {
    return futureRelease ? "upcoming" : "not_available";
  }
  // Unknown/error: never claim a title is unavailable without a definitive answer.
  return futureRelease ? "upcoming" : undefined;
}
