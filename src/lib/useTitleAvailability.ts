import { useQuery } from "@tanstack/react-query";
import { api } from "@/lib/api";
import type { StorageAvailability } from "@/components/ui/storage-state-badge";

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
 * Not available. Returns undefined when availability is unknown (no TMDB id
 * or the check failed), so callers fall back to "Not on disk".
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
    queryFn: async () => {
      const result = await api.checkDiscoverAvailability([
        {
          tmdb_id: tmdbId as number,
          media_type: mediaType,
          title,
          year,
        },
      ]);
      return result[`${mediaType}-${tmdbId}`] === true;
    },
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
  // Unknown/error: never claim "Not available" without a definitive answer.
  return futureRelease ? "upcoming" : undefined;
}
